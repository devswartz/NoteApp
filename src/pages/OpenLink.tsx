// /open/<app>/<coreOrgId>#<item route>: the link the Suite apps' AI tools return (docs/combined-app/suite-packages.md).
// Signed in: the workspace whose core org id matches, then /w/<wsId>/<app> with the same hash. Signed out: App.tsx sends
// the visitor to /login with this whole URL (hash included) as the way back.
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useStore } from '../store.ts';
import { useModuleAvailable } from '../modules/useModules.ts';
import { resolveOpen, takeReturnHash } from '../openLink.ts';
import { APP_NAME } from '../../shared/config.ts';
import { t } from '../i18n/index.ts';

export function OpenLink() {
  const { app = '', orgId = '' } = useParams();
  const { pathname, search, hash } = useLocation();
  const workspaces = useStore((s) => s.workspaces);
  // Back from the core sign-in the hash is gone from the URL: it was kept in this tab (src/openLink.ts).
  const [restored] = useState(() => (hash ? null : takeReturnHash(pathname + search)));
  const available = useModuleAvailable(app);
  const target = resolveOpen(app, orgId, hash || restored || '', workspaces);
  if (target.kind === 'unknown-app') return <Unavailable kind="unavailable" />;
  if (target.kind === 'no-access') return <Unavailable kind="noAccess" />;
  if (available === null) return <div className="splash" />;
  if (available === false) return <Unavailable kind="unavailable" />;
  return <Navigate to={target.to} replace />;
}

function Unavailable({ kind }: { kind: 'unavailable' | 'noAccess' }) {
  const na = kind === 'noAccess';
  return (
    <div className="empty-page" data-testid="open-unavailable">
      <h1>{na ? t('open.noAccess.title') : t('open.unavailable.title', { appName: APP_NAME })}</h1>
      <p className="muted">{na ? t('open.noAccess.text') : t('open.unavailable.text')}</p>
      <Link className="btn btn-primary" to="/">
        {t('open.home', { appName: APP_NAME })}
      </Link>
    </div>
  );
}

/** Back from the core sign-in to a /w/… page: puts the #hash the server could not carry back on the URL. */
export function RestoreReturnHash() {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (hash) return;
    const h = takeReturnHash(pathname + search);
    if (h) navigate(`${pathname}${search}${h}`, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
