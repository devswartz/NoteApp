import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { bootstrap, errorToast, loadWorkspaces, markEmailUnverified, sessionLost, useStore } from './store.ts';
import { fileUrl, post, setEmailUnverifiedHandler, setUnauthorizedHandler } from './api.ts';
import { CheckEmail } from './pages/CheckEmail.tsx';
import { VerifyEmail } from './pages/VerifyEmail.tsx';
import { AppShell } from './components/AppShell.tsx';
import { Toasts } from './components/Overlays.tsx';
import { DeepLinks } from './components/DeepLinks.tsx';
import { MentionCatchUp } from './components/sharing/MentionCatchUp.tsx';
import { AppUpdates } from './components/AppUpdates.tsx';
import { SignedInAsNotice } from './components/SignedInAsNotice.tsx';
import { NewWindowsAppBanner } from './components/NewWindowsAppBanner.tsx';
import { ConnectorReconnectBanner } from './components/ConnectorReconnect.tsx';
import { Login } from './pages/Login.tsx';
import { LegalPage } from './pages/Legal.tsx';
import { InvitePage, takePendingInvite } from './components/sharing/InvitePage.tsx';
import { ShareDialogHost } from './components/sharing/ShareDialog.tsx';
import { SharedPageRedirect } from './components/sharing/SharedWithMe.tsx';
import { workspaceRoutes } from './routes.tsx';
import { ResetPassword } from './pages/ResetPassword.tsx';
import { OAuthConsent, takePendingOAuth } from './pages/OAuthConsent.tsx';
import { OpenLink, RestoreReturnHash } from './pages/OpenLink.tsx';
import { RouteBoundary } from './components/ErrorBoundary.tsx';
import { Button, useIsMobile } from './components/ui.tsx';
import { useSidebar } from './components/shell/sidebarState.ts';
import { viewTarget } from './components/shell/navState.ts';
import { viewFor, wsKey } from './components/shell/wsMemory.ts';
import { DialogHost, workspaceDialog } from './components/shell/dialogs.tsx';
import { platform } from './platform/index.ts';
import { defaultWorkspaceId, useUnified } from './store/unified.ts';
import { applyLocale, getLocale, onLocaleChange } from './i18n/index.ts';
import { LAST_NOTEBOOK_WS_KEY } from './components/Sidebar.tsx';
import { startLockWatch } from './lib/lockedNotes.ts';
import { hasPendingInvite } from './components/sharing/InvitePage.tsx';
import { hasPendingOAuth } from './pages/OAuthConsent.tsx';

// Notivelo Flow (docs/flow/DESIGN.md) is its own chunk: React Flow and elkjs never load with the notes.
const FlowApp = lazy(() => import('./flow/FlowApp.tsx'));

/** /privacy, /terms, /support: shown before the session is known (AppRoutes). */
const LEGAL_PATH = /^\/(privacy|terms|support)\/?$/;

/** Picks the language (the account's saved choice, else the browser's) and redraws everything when it changes. */
export function App() {
  const user = useStore((s) => s.user);
  const locale = useSyncExternalStore(onLocaleChange, getLocale);
  useEffect(() => applyLocale(user?.locale), [user?.locale]);
  return <AppRoutes key={locale} />;
}

function AppRoutes() {
  const [ready, setReady] = useState(false);
  const user = useStore((s) => s.user);

  useEffect(() => {
    setUnauthorizedHandler(sessionLost);
    setEmailUnverifiedHandler(markEmailUnverified); // any API call answered 403 email_unverified
    bootstrap().finally(() => setReady(true));
  }, []);

  // Locked pages: relock after idle time / in the background; reset when the user changes (src/lib/lockedNotes.ts).
  const userId = user?.id ?? null;
  useEffect(() => (userId ? startLockWatch() : undefined), [userId]);

  // Still starting. The legal pages need no account, and on the web the server has already sent their text in the
  // page (server/legalPages.ts): draw them at once, so the text is never replaced by the empty splash and back.
  if (!ready)
    return LEGAL_PATH.test(window.location.pathname) ? (
      <BrowserRouter>
        <Routes>
          <Route path="/privacy" element={<LegalPage doc="privacy" />} />
          <Route path="/terms" element={<LegalPage doc="terms" />} />
          <Route path="/support" element={<LegalPage doc="support" />} />
          <Route path="*" element={<div className="splash" />} />
        </Routes>
      </BrowserRouter>
    ) : (
      <div className="splash" />
    );

  // Signed in but the email isn't confirmed: one "check your email" screen, nothing else (the server refuses the rest).
  if (user?.emailVerified === false)
    return (
      <BrowserRouter>
        <Routes>
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/reset" element={<ResetPassword />} />
          <Route path="/privacy" element={<LegalPage doc="privacy" />} />
          <Route path="/terms" element={<LegalPage doc="terms" />} />
          <Route path="/support" element={<LegalPage doc="support" />} />
          <Route path="*" element={<CheckEmail />} />
        </Routes>
        <Toasts />
        <SignedInAsNotice />
        <AppUpdates />
        <NewWindowsAppBanner />
      </BrowserRouter>
    );

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={user ? <AfterLogin /> : <Login />} />
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="/privacy" element={<LegalPage doc="privacy" />} />
        <Route path="/terms" element={<LegalPage doc="terms" />} />
          <Route path="/support" element={<LegalPage doc="support" />} />
        <Route path="/reset" element={<ResetPassword />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/oauth/consent" element={<OAuthConsent />} />
        {user ? (
          <>
            <Route path="/" element={<Home />} />
            <Route path="/open/:app/:orgId" element={<OpenLink />} />
            <Route path="/shared/:pageId" element={<SharedPageRedirect />} />
            <Route
              path="/flow/*"
              element={
                <RouteBoundary>
                  <Suspense fallback={<div className="splash" />}>
                    <FlowApp />
                  </Suspense>
                </RouteBoundary>
              }
            />
            <Route path="/open-file/:name" element={<OpenFile />} />
            <Route path="/w/:wsId" element={<AppShell />}>
              <Route index element={<WorkspaceIndex />} />
              {workspaceRoutes.map((r) => (
                <Route key={r.path} path={r.path} element={<RouteBoundary>{r.element}</RouteBoundary>} />
              ))}
              <Route path="*" element={<Navigate to="tasks/today" replace />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </>
        ) : (
          <Route path="*" element={<ToLogin />} />
        )}
      </Routes>
      <Toasts />
      {user && <RestoreReturnHash />}
      {user && <DeepLinks />}
      {user && <MentionCatchUp />}
      {user && <SignedInAsNotice />}
      <AppUpdates />
      <NewWindowsAppBanner />
      {user && <ConnectorReconnectBanner />}
      {user && <ShareDialogHost />}
    </BrowserRouter>
  );
}

/** Signed out on a page that needs an account (e.g. /flow): sign in, then come back to it. */
function ToLogin() {
  const loc = useLocation();
  return <Navigate to="/login" replace state={{ from: `${loc.pathname}${loc.search}${loc.hash}` }} />;
}

/** The sign-in page once signed in: back to the page that asked for it (a plain in-app path), else home. */
function AfterLogin() {
  const from = (useLocation().state as { from?: unknown } | null)?.from;
  const ok = typeof from === 'string' && /^\/(?!\/|login)/.test(from) && !hasPendingInvite() && !hasPendingOAuth();
  return <Navigate to={ok ? (from as string) : '/'} replace />;
}

/** Signed in with no workspace (the only one was deleted): without a way to make one this is a dead end. */
function NoWorkspace() {
  const create = async () => {
    const draft = await workspaceDialog({ title: 'New workspace', confirmLabel: 'Create' });
    if (!draft) return;
    try {
      await post<{ id: string }>('/workspaces', draft);
      await loadWorkspaces(); // Home then redirects into it
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <div className="empty-page">
      <p>You don’t belong to any workspace yet.</p>
      <Button variant="primary" onClick={() => void create()}>
        Create a workspace
      </Button>
      <DialogHost /> {/* the app shell, which normally hosts dialogs, isn't mounted here */}
    </div>
  );
}

function Home() {
  const workspaces = useStore((s) => s.workspaces);
  const unified = useUnified((s) => s.unified) === true;
  const [connect] = useState(takePendingOAuth); // signed in to connect an AI app: back to its consent page
  const [invite] = useState(() => (connect ? null : takePendingInvite())); // signed in from an invite link: finish joining
  if (connect) return <Navigate to={connect} replace />;
  if (invite) return <Navigate to={invite} replace />;
  // Unified workspaces: the workspace of the notebook last opened, else the default workspace. Older servers: the
  // workspace last switched to.
  const last = platform.kv.get(unified ? LAST_NOTEBOOK_WS_KEY : 'noteapp.lastWs');
  const ws = workspaces.find((w) => w.id === last) ?? (unified ? workspaces.find((w) => w.id === defaultWorkspaceId()) : undefined) ?? workspaces[0];
  if (!ws) return <NoWorkspace />;
  return <Navigate to={`/w/${ws.id}`} replace />;
}

/**
 * An old, unsigned upload link opened in a browser tab (the server sends it here): sign it for
 * whoever is signed in and go there. The server still checks they may see the file.
 */
function OpenFile() {
  const { name = '' } = useParams();
  const ok = /^[0-9a-f]{32}(\.[a-z0-9]{1,10})?$/.test(name);
  useEffect(() => {
    if (ok) location.replace(fileUrl(`/uploads/${name}`));
  }, [ok, name]);
  return ok ? <div className="splash" /> : <Navigate to="/" replace />;
}

/**
 * The app reopens where you left off on this device: the rail view you used last (Notes or Tasks) at the
 * place you were in it (the task view with its filters, the page). First run: desktop opens the last page you were on,
 * mobile opens Today.
 */
function WorkspaceIndex() {
  const { wsId } = useParams();
  const isMobile = useIsMobile();
  const pages = useStore((s) => s.tree.pages);
  const loaded = useStore((s) => s.treeLoaded);
  const me = useStore((s) => s.user?.id);
  const mem = useSidebar((s) => (wsId ? s.wsMem?.[wsKey(me, wsId)] : undefined));
  const deviceView = useSidebar((s) => s.lastView);
  const lastView = viewFor(mem, deviceView);
  if (lastView && wsId && (lastView !== 'notes' || loaded)) return <Navigate to={viewTarget(wsId, lastView)} replace />;
  // Notes was last: its place is known once the tree is here (a phone must not fall through to Today meanwhile).
  if (lastView === 'notes' && !loaded) return null;
  if (isMobile) return <Navigate to="tasks/today" replace />;
  if (!loaded) return null;
  const last = platform.kv.get(`noteapp.lastPage.${wsId}`);
  const page = pages.find((p) => p.id === last) ?? pages[0];
  return <Navigate to={page ? `p/${page.id}` : 'tasks/today'} replace />;
}
