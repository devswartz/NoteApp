// Mounts one suite module at /w/:wsId/<id>/*: lazy-loaded, inside a `.suite-module` scope (styles.css does
// not reach into it), and behind its own error boundary so a module crash never takes down Notes.
import { Suspense } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { t } from '../i18n/index.ts';
import { ErrorBoundary } from '../components/ErrorBoundary.tsx';
import { toast, useStore } from '../store.ts';
import type { SuiteModule } from './contract.ts';

export function ModuleHost({ module: m }: { module: SuiteModule }) {
  const { wsId = '' } = useParams();
  const navigate = useNavigate();
  const user = useStore((s) => s.user);
  const ws = useStore((s) => s.workspaces.find((w) => w.id === wsId));
  if (!user || !ws) return null;
  // Phase 1: modules key their data on the core org id (the same ids the session-verify answer lists,
  // docs/combined-app/session-verify.md). A workspace without a core org has no module data yet.
  if (!ws.orgId) return <div className="empty-page muted">{t('modules.noOrg', { title: m.title })}</div>;
  const Routes = m.Routes;
  return (
    <div className="suite-module" data-module={m.id}>
      <ErrorBoundary resetKey={wsId}>
        <Suspense fallback={<div className="empty-page muted">{t('modules.loading', { title: m.title })}</div>}>
          <Routes
            workspaceId={ws.orgId}
            user={user}
            navigate={(to) => navigate(to)}
            notify={(message, tone) => toast(message, tone ? { tone } : {})}
          />
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}
