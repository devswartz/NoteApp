// Mounts one suite module at /w/:wsId/<id>/*: lazy-loaded, inside a `.suite-module` scope (styles.css does
// not reach into it), and behind its own error boundary so a module crash never takes down Notes.
// Switching workspace re-renders the same mounted module with new props (no key; the route element is the same).
// Props: `@suite/contracts` ModuleProps, all of them, so the module never has to read location or guess its mounts.
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { ModuleProps, SuiteModule } from '@suite/contracts';
import { t } from '../i18n/index.ts';
import { get, migrateToWebSession, migrationPending } from '../api.ts';
import { ErrorBoundary } from '../components/ErrorBoundary.tsx';
import { toast, useStore } from '../store.ts';
import { modulePath } from './registry.ts';
import { useModuleAvailable } from './useModules.ts';
import { DEFAULT_ACCENT, useAccent, useTheme } from '../store/ui.ts';
import { moduleWorkspaces, workspaceTarget } from './workspaces.ts';
import { moduleMounted, modulesClosed, onModulesClosed } from './lifecycle.ts';
import { guardHostTheme, type HostAttrs } from './hostTheme.ts';

/** The host's own <html> theme attributes, as src/store/ui.ts applies them. */
const hostAttrs = (): HostAttrs => {
  const accent = useAccent.getState().accent;
  return { 'data-theme': useTheme.getState().resolved, 'data-accent': accent === DEFAULT_ACCENT ? null : accent, 'data-contrast': null };
};

/** While a module is mounted, Notivelo's theme on <html> stays Notivelo's, and is back as it was when it leaves (hostTheme.ts). */
function useHostThemeGuard(id: string) {
  useLayoutEffect(() => guardHostTheme(document.documentElement, hostAttrs, typeof MutationObserver === 'undefined' ? undefined : MutationObserver), [id]);
}

/** Tells lifecycle.ts while a module is on the page; its cleanup runs in the commit that takes the module off it. */
function Mounted() {
  useEffect(() => moduleMounted(), []);
  return null;
}

let checking: Promise<unknown> | null = null;
/**
 * A module's back end answered 401. Ask our own API who is signed in: api() refreshes the session if it can and
 * otherwise runs the host's sign-out (onUnauthorized), the same as a 401 anywhere in Notes. A live session also
 * gets a fresh CSRF cookie this way. One check at a time, however many module requests failed together.
 *
 * A tab still on a local sign-in from before AUTH_MODE=oidc has no web session cookie, which is what the module's
 * BFF verifies, so /me passing doesn't help it: then move it onto a web session (a silent core sign-in back to this
 * page; src/api.ts migrateToWebSession, at most once a minute).
 */
export function sessionExpired(): void {
  checking ??= get('/me')
    .then(() => (migrationPending() ? migrateToWebSession('module') : false))
    .catch(() => {})
    .finally(() => {
      checking = null;
    });
}

export function ModuleHost({ module: m }: { module: SuiteModule }) {
  const { wsId = '' } = useParams();
  const { pathname } = useLocation();
  const routerNavigate = useNavigate();
  const user = useStore((s) => s.user);
  const ws = useStore((s) => s.workspaces.find((w) => w.id === wsId));
  const basePath = `/w/${wsId}/${m.id}`;
  const navigate = useCallback((to: string) => routerNavigate(to), [routerNavigate]);
  const notify = useCallback<ModuleProps['notify']>((message, tone) => toast(message, tone ? { tone } : {}), []);
  const sessionUser = useMemo(() => (user ? { id: user.id, name: user.name, email: user.email } : null), [user]);
  const available = useModuleAvailable(m.id);
  const allWorkspaces = useStore((s) => s.workspaces);
  // Derived from the same wsId as workspaceId, so `workspaces[].current` and `workspaceId` always change together.
  const workspaces = useMemo(() => moduleWorkspaces(allWorkspaces, wsId), [allWorkspaces, wsId]);
  const onSelectWorkspace = useCallback(
    (id: string) => {
      const target = allWorkspaces.find((w) => w.id === id);
      const { to, module } = workspaceTarget(target, m.id, available, wsId);
      if (!module && target) toast(t('modules.switchHome', { title: m.title, name: target.name }));
      routerNavigate(to);
    },
    [allWorkspaces, available, m.id, m.title, wsId, routerNavigate],
  );
  useHostThemeGuard(m.id);
  // The session is ending or the page is going (lifecycle.ts endModules): the module leaves the page and stays off it.
  const closed = useSyncExternalStore(onModulesClosed, modulesClosed);
  if (closed || !sessionUser || !ws) return null;
  // The server has no back end for this module (prod, local workspace authority): the route doesn't exist here.
  if (available === false) return <Navigate to={`/w/${wsId}`} replace />;
  // Not known yet (/api/health still loading). Already inside the module's wrapper, so the host's plain-key shortcuts
  // keep quiet from the first moment (useShortcuts.ts); no <Mounted />: nothing of the module is on the page yet.
  if (available === null)
    return (
      <div className="suite-module" data-module={m.id}>
        <div className="empty-page muted">{t('modules.loading', { title: m.title })}</div>
      </div>
    );
  // Phase 1: modules key their data on the core org id (the same ids the session-verify answer lists,
  // docs/combined-app/session-verify.md). A workspace without a core org has no module data yet.
  if (!ws.orgId) return <div className="empty-page muted">{t('modules.noOrg', { title: m.title })}</div>;
  const Routes = m.Routes;
  return (
    <div className="suite-module" data-module={m.id}>
      <Mounted />
      <ErrorBoundary resetKey={wsId}>
        <Suspense fallback={<div className="empty-page muted">{t('modules.loading', { title: m.title })}</div>}>
          <Routes
            workspaceId={ws.orgId}
            user={sessionUser}
            navigate={navigate}
            notify={notify}
            apiBase={m.apiBase}
            basePath={basePath}
            path={modulePath(pathname, basePath)}
            onSessionExpired={sessionExpired}
            workspaces={workspaces}
            onSelectWorkspace={onSelectWorkspace}
          />
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}
