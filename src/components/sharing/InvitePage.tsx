// Landing page for an emailed invite link (/invite/:token). Signed out: shows
// what the invite is for and sends you to sign in / sign up, remembering the
// token. Signed in: one click to join. Owner: Collaboration & Access.
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, apiUrl, beforeSignIn, get, post, sameOriginApi } from '../../api.ts';
import { loadWorkspaces, signOut, useStore } from '../../store.ts';
import { DialogHost } from '../shell/dialogs.tsx';
import { platform } from '../../platform/index.ts';
import { APP_NAME } from '../../../shared/config.ts';
import type { InviteInfo } from '../../../shared/types.ts';
import { t } from '../../i18n/index.ts';
import { coreLoginHref, coreSignupInviteOnly, loginKind, type AuthConfigView } from '../../pages/loginView.ts';

const PENDING_KEY = 'noteapp.pendingInvite';
/** `<token> <proof>`: the emailed invite link's proof (`#e=…`, server/workspaces.ts inviteEmailProof). */
const PROOF_KEY = 'noteapp.pendingInviteProof';

/**
 * Keep the proof from an emailed invite link (/invite/<token>#e=<proof>) and take it out of the address bar.
 * Copied links have no proof and change nothing. Safe to call on any page.
 */
export function captureInviteProof(): void {
  const m = /^\/invite\/([^/?#]+)/.exec(window.location.pathname);
  const e = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('e');
  if (!m || !e || !/^[0-9a-f]{32}$/.test(e)) return;
  platform.kv.set(PROOF_KEY, `${decodeURIComponent(m[1])} ${e}`);
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
}

/** The proof kept by captureInviteProof, if any (sent with sign-up, or to /auth/verify-invite). */
export function pendingInviteProof(): { token: string; proof: string } | null {
  const [token, proof] = (platform.kv.get(PROOF_KEY) ?? '').split(' ');
  return token && proof ? { token, proof } : null;
}

export function clearInviteProof(): void {
  platform.kv.remove(PROOF_KEY);
}

/** Remember an invite to finish after sign-in (Home sends the user to the workspace, or back to the invite). */
export function rememberPendingInvite(token: string, workspaceId: string, pageId?: string): void {
  platform.kv.set(PENDING_KEY, `${token} ${workspaceId}${pageId ? ` ${pageId}` : ''}`);
}

/**
 * Where to go after signing in from an invite link, if anywhere (cleared when read):
 * straight into the workspace when sign-up already joined it (invites for your
 * email are applied at sign-up), else back to the invite page to accept it.
 */
/** True when the user arrived from an invite link and hasn't used it yet (lets the login page offer sign-up). */
export function hasPendingInvite(): boolean {
  return !!platform.kv.get(PENDING_KEY);
}

export function takePendingInvite(): string | null {
  const raw = platform.kv.get(PENDING_KEY);
  if (!raw) return null;
  platform.kv.remove(PENDING_KEY);
  const [token, workspaceId, pageId] = raw.split(' ');
  // A page invite (#98): sign-up may already have turned it into a share, so the invite page falls back to the page.
  if (pageId) return `/invite/${token}?page=${encodeURIComponent(pageId)}`;
  if (workspaceId && useStore.getState().workspaces.some((w) => w.id === workspaceId)) return `/w/${workspaceId}`;
  return `/invite/${token}`;
}

export function InvitePage() {
  const { token = '' } = useParams();
  const user = useStore((s) => s.user);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // AUTH_MODE=oidc on the web (src/pages/loginView.ts): there is no password sign-up, so the invite starts the core's
  // sign-in (whose page offers "Create an account"), with the invite remembered, instead of /login?mode=register.
  const [coreOnly, setCoreOnly] = useState<{ name: string; inviteOnly: boolean } | null>(null);
  // Also asked while signed in: "Switch account" needs to know where the next sign-in is.
  useEffect(() => {
    get<AuthConfigView>('/auth/config')
      .then((c) => {
        if (loginKind(c, sameOriginApi()) === 'core') setCoreOnly({ name: c.oidc!.name, inviteOnly: coreSignupInviteOnly(c) });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    captureInviteProof();
    get<InviteInfo>(`/invites/${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch((e) => {
        // Already used (sign-up applies page invites for that address): open the page instead.
        const page = params.get('page');
        if (user && page && e instanceof ApiError && e.status === 404) return navigate(`/shared/${encodeURIComponent(page)}`, { replace: true });
        setError(e instanceof ApiError ? e.message : 'Could not load this invite');
      });
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  const accept = async () => {
    setBusy(true);
    try {
      if (info?.page) {
        await post(`/invites/${encodeURIComponent(token)}/accept`);
        navigate(`/shared/${encodeURIComponent(info.page.id)}`, { replace: true });
        return;
      }
      if (info && useStore.getState().workspaces.some((w) => w.id === info.workspaceId)) {
        navigate(`/w/${info.workspaceId}`, { replace: true }); // already a member
        return;
      }
      const r = await post<{ workspaceId: string }>(`/invites/${encodeURIComponent(token)}/accept`);
      clearInviteProof();
      await loadWorkspaces();
      navigate(`/w/${r.workspaceId}`, { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not accept the invite');
      setBusy(false);
    }
  };

  // Most people arriving here have no account yet: open sign-up with the invited address filled in (they can still
  // switch to sign-in). Signing up with that address through the emailed link needs no confirmation email.
  // Back to home afterwards: it finishes the remembered invite (App.tsx takePendingInvite).
  const coreSignIn = (fresh = false) => coreLoginHref(apiUrl('/auth/oidc/login'), { back: '/', hint: info?.email, fresh });
  const signInFirst = () => {
    rememberPendingInvite(token, info?.workspaceId ?? '', info?.page?.id);
    if (coreOnly)
      return void beforeSignIn()
        .catch(() => ({ goTo: null, fresh: false }))
        .then(({ goTo, fresh }) => window.location.assign(goTo ?? coreSignIn(fresh)));
    navigate(info ? `/login?mode=register&email=${encodeURIComponent(info.email)}` : '/login', { replace: true });
  };

  return (
    <div className="auth">
      <DialogHost /> {/* signing out may ask about unsent edits; the app shell isn’t mounted here */}
      <div className="auth-card">
        <div className="auth-logo">
          <img className="auth-icon" src="/icon.svg" alt="" width={34} height={34} />
          <span>{APP_NAME}</span>
        </div>
        {error ? (
          <>
            <h1>Invite unavailable</h1>
            <p className="muted">{error}</p>
            <button className="btn btn-primary btn-lg invite-cta" onClick={() => navigate('/', { replace: true })}>
              Go to {APP_NAME}
            </button>
          </>
        ) : !info ? (
          <p className="muted">Loading invite…</p>
        ) : info.expired ? (
          <>
            <h1>This invite has expired</h1>
            <p className="muted">Ask {info.invitedByName} to send you a new one.</p>
          </>
        ) : (
          <>
            {info.page ? (
              <>
                <h1>Open “{info.page.title}”</h1>
                <p className="muted">
                  {info.invitedByName} shared a page from {info.workspaceName} with <strong>{info.email}</strong>. You’ll be able to view this
                  page only, not the rest of the workspace.
                </p>
              </>
            ) : (
              <>
                <h1>Join {info.workspaceName}</h1>
                <p className="muted">
                  {info.invitedByName} invited <strong>{info.email}</strong> to join as {info.role === 'admin' ? 'an' : 'a'}{' '}
                  <strong>{info.role}</strong>.
                </p>
              </>
            )}
            {user && user.email.toLowerCase() !== info.email.toLowerCase() ? (
              <>
                <p className="muted small">
                  You’re signed in as {user.email}. This invite is for {info.email}, so sign in (or create an account) with
                  that address to accept it.
                </p>
                <button
                  className="btn btn-primary btn-lg invite-cta"
                  onClick={() => {
                    // Signing out loads the page afresh; where the core is the only way in, it goes straight there
                    // instead (signOut's leaveTo), not through a reload of this page.
                    const core = coreOnly ? coreSignIn : undefined;
                    void signOut({ leaveTo: core }).then((out) => {
                      if (!out) return;
                      if (core) rememberPendingInvite(token, info.workspaceId ?? '', info.page?.id);
                      else signInFirst();
                    });
                  }}
                >
                  Switch account
                </button>
              </>
            ) : user ? (
              <button className="btn btn-primary btn-lg invite-cta" disabled={busy} onClick={accept}>
                {busy ? (info.page ? 'Opening…' : 'Joining…') : info.page ? 'Open the page' : `Join ${info.workspaceName}`}
              </button>
            ) : (
              coreOnly?.inviteOnly ? (
                <>
                  <p className="muted" data-testid="invite-core-email">{t('login.core.inviteEmailHint', { appName: APP_NAME })}</p>
                  <button className="btn btn-primary btn-lg invite-cta" onClick={signInFirst}>
                    {t('login.core.signInButton', { name: coreOnly.name })}
                  </button>
                  <p className="muted small center">{t('login.core.inviteHaveAccount')}</p>
                </>
              ) : coreOnly ? (
                <>
                  <button className="btn btn-primary btn-lg invite-cta" onClick={signInFirst}>
                    {t('login.core.registerButton', { name: coreOnly.name })}
                  </button>
                  <p className="muted small center">{t('login.core.inviteHint', { name: coreOnly.name })}</p>
                </>
              ) : (
                <button className="btn btn-primary btn-lg invite-cta" onClick={signInFirst}>
                  Sign in or create an account
                </button>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}
