import { useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { markCreateAccount, splitReturn, stashReturnHash } from '../openLink.ts';
import { signIn } from '../store.ts';
import { apiUrl, beforeSignIn, get, post, sameOriginApi } from '../api.ts';
import { clearInviteProof, hasPendingInvite, pendingInviteProof } from '../components/sharing/InvitePage.tsx';
import { hasPendingOAuth, pendingOAuthPath } from './OAuthConsent.tsx';
import { syncThemePref } from '../store/ui.ts';
import { APP_NAME, DOWNLOAD_PAGE_URL } from '../../shared/config.ts';
import { platform } from '../platform/index.ts';
import { t } from '../i18n/index.ts';
import { coreLoginHref, coreSignupEntry, loginKind, safeCoreUrl, type AuthConfigView, type CoreSignupEntry } from './loginView.ts';
import { Button } from '../components/ui.tsx';
import { LegalLinks } from './Legal.tsx';

type Mode = 'login' | 'register' | 'forgot';

/** /login?error=… after a Universal Core sign-in that didn't work (server/identity/routes.ts). */
const CORE_ERRORS: Record<string, string> = {
  login_expired: 'That sign-in took too long or was opened in another browser. Try again.',
  // The person went back from the sign-in or sign-up page themselves: no message. The server no longer sends this
  // code here; an old link with it shows the plain start screen too.
  access_denied: '',
  account_not_linked: 'We couldn’t match that sign-in to an account. Check that your email address is verified, then try again.',
  account_link_conflict: 'This email address is already linked to a different sign-in. Contact support.',
  login_failed: 'Sign-in didn’t work. Try again in a moment.',
};

/** Links from the marketing site (notiveloapp.com) can open a form directly: /login?mode=register&email=… */
function modeFromUrl(v: string | null): Mode {
  return v === 'register' || v === 'forgot' ? v : 'login';
}
/** Prefill only, never auto-submit. Anything that doesn't look like an address is ignored. */
function emailFromUrl(v: string | null): string {
  const e = (v ?? '').trim();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

export function Login() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const [urlMode] = useState(() => modeFromUrl(params.get('mode')));
  const [mode, setMode] = useState<Mode>(urlMode);
  const [sent, setSent] = useState(false);
  const [form, setForm] = useState(() => ({ name: '', email: emailFromUrl(params.get('email')), password: '' }));
  // Take the email out of the address bar (and history) once it's in the form.
  useEffect(() => {
    if (!params.has('mode') && !params.has('email')) return;
    const next = new URLSearchParams(params);
    next.delete('mode');
    next.delete('email');
    setParams(next, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(syncThemePref, []); // the shell's storage is ready now (see store/ui.ts)
  // Sign-up is invite-only unless the server says otherwise; arriving from an invite link always allows it.
  const [signupOpen, setSignupOpen] = useState(() => hasPendingInvite());
  // Universal Core sign-in (docs/design/core-auth-migration.md §6). The core can't create accounts, so while passwords
  // work (AUTH_MODE=both) its button is hidden here: it only confused new people. With passwords off (AUTH_MODE=oidc)
  // it is the only way in and shows again. The server's OIDC endpoints stay as they are (apps, /auth/fork).
  const [core, setCore] = useState<{ name: string } | null>(null);
  const [passwords, setPasswords] = useState(true);
  // AUTH_MODE=oidc only (src/pages/loginView.ts): 'core' turns sign-up and reset into the core's pages; 'update-app'
  // (an app shell whose page the server doesn't serve) asks for the new app. 'passwords' (local, both) is unchanged.
  const [view, setView] = useState<{ kind: 'core' | 'update-app'; name: string; resetUrl: string | null; inviteOnly: boolean; signup: CoreSignupEntry } | null>(null);
  const [coreError] = useState(() => CORE_ERRORS[params.get('error') ?? ''] ?? (params.get('error') ? CORE_ERRORS.login_failed : ''));
  useEffect(() => {
    get<AuthConfigView & { signupOpen: boolean }>('/auth/config')
      .then((c) => {
        const kind = loginKind(c, sameOriginApi());
        if (kind !== 'passwords') setView({ kind, name: c.oidc!.name, resetUrl: safeCoreUrl(c.passwordResetUrl), inviteOnly: coreSignupEntry(c) === 'invite', signup: coreSignupEntry(c) });
        if (c.oidc && sameOriginApi()) setCore({ name: c.oidc.name });
        if (c.localPasswords === false && c.oidc) setPasswords(false);
        if (hasPendingInvite()) return;
        setSignupOpen(c.signupOpen);
        // A sign-up link to a server with invite-only sign-up: show sign-in, as the register form would be refused.
        if (!c.signupOpen && urlMode === 'register') setMode((m) => (m === 'register' ? 'login' : m));
      })
      .catch(() => {});
  }, []);
  /** Full-page navigation to the core's sign-in (`signup`: its sign-up page), back to where sign-in was needed afterwards. */
  const toCore = (o: { signup?: boolean; create?: boolean } = {}) => {
    // Back to where sign-in was needed, else home. An AI app waiting for consent (/oauth/authorize → consent page →
    // here): straight back to its consent page, so the connection finishes after the core sign-in (MCP_AS=own).
    // The page that sent us to /login (router state.from, path+search+hash: /open links, /w/... links), else this page.
    // The server takes path+search only (safeReturn); the #hash stays here and comes back via src/openLink.ts.
    const ret = splitReturn((location.state as { from?: unknown } | null)?.from);
    const here = window.location.pathname + window.location.search;
    const pending = pendingOAuthPath();
    const back = pending ?? ret?.back ?? (here.startsWith('/login') ? '/' : here);
    stashReturnHash(back, pending ? '' : ret?.hash ?? '');
    // From "Create account": the app says afterwards which account is signed in (SignedInAsNotice).
    if (o.signup || o.create) markCreateAccount();
    // An invitee's address (pre-filled from the invite) is offered to the core as login_hint.
    const hint = emailFromUrl(form.email);
    // A sign-out that has not reached the server is finished first (src/api.ts beforeSignIn); the sign-in goes ahead
    // either way.
    void beforeSignIn()
      .catch(() => ({ goTo: null, fresh: false }))
      .then(({ goTo, fresh }) => window.location.assign(goTo ?? coreLoginHref(apiUrl('/auth/oidc/login'), { back, hint, signup: o.signup, fresh })));
  };
  const backToSignIn = (
    <p className="muted small center">
      <button className="link" onClick={() => (setMode('login'), setError(''))}>
        {t('login.core.backToSignIn')}
      </button>
    </p>
  );
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="auth">
      <div className="auth-card">
        <div className="auth-logo">
          <img className="auth-icon" src="/icon.svg" alt="" width={34} height={34} />
          <span>{APP_NAME}</span>
        </div>
        <h1>{mode === 'login' ? 'Welcome back' : mode === 'register' ? 'Create your account' : 'Reset your password'}</h1>
        {view && mode === 'forgot' ? null : (
        <p className="muted">
          {mode === 'forgot'
            ? sent
              ? 'If that email has an account, a reset link is on its way. It works for an hour.'
              : "Enter your email and we'll send you a link to choose a new password."
            : hasPendingOAuth()
              ? 'Sign in to finish connecting an app to your account.'
              : 'Notes and tasks, connected — for you and your team.'}
        </p>
        )}
        {view?.kind === 'update-app' && (
          <div className="auth-moved" data-testid="login-update-app">
            <p>{t('login.updateApp.message', { name: view.name, appName: APP_NAME })}</p>
            <Button variant="primary" size="lg" className="auth-core" onClick={() => void platform.openExternal(DOWNLOAD_PAGE_URL)}>
              {t('login.updateApp.download', { appName: APP_NAME })}
            </Button>
          </div>
        )}
        {view?.kind === 'core' && mode === 'register' && view.inviteOnly && (
          <div data-testid="login-core-invite-only">
            <p className="muted">{t('login.core.inviteOnlyText', { appName: APP_NAME })}</p>
            <p className="muted small center">
              {t('login.core.haveAccount')}{' '}
              <button className="link" onClick={() => toCore()}>
                {t('login.core.signInButton', { name: view.name })}
              </button>
            </p>
          </div>
        )}
        {view?.kind === 'core' && mode === 'register' && !view.inviteOnly && (
          <div data-testid="login-core-register">
            <p className="muted">{t(view.signup === 'direct' ? 'login.core.registerTextDirect' : 'login.core.registerText')}</p>
            {/* `direct`: the core opens on its sign-up page. Otherwise this starts the normal sign-in, whose page offers "Create an account". */}
            <Button variant="primary" size="lg" className="auth-core" onClick={() => toCore({ signup: view.signup === 'direct', create: true })}>
              {t('login.core.registerButton', { name: view.name })}
            </Button>
            {backToSignIn}
          </div>
        )}
        {view?.kind === 'core' && mode === 'forgot' && (
          <div data-testid="login-core-forgot">
            <p className="muted">{t(view.resetUrl ? 'login.core.forgotText' : 'login.core.forgotTextNoLink', { name: view.name })}</p>
            {view.resetUrl ? (
              <a className="btn btn-primary btn-lg auth-core" href={view.resetUrl} rel="noopener noreferrer">
                {t('login.core.resetButton', { name: view.name })}
              </a>
            ) : null}
            <Button variant={view.resetUrl ? 'secondary' : 'primary'} size="lg" className="auth-core" onClick={() => toCore()}>
              {t('login.core.signInButton', { name: view.name })}
            </Button>
            {backToSignIn}
          </div>
        )}
        {core && !passwords && mode === 'login' && (
          <>
            <Button
              variant="primary"
              size="lg"
              className="auth-core"
              onClick={() => toCore()}
            >
              Sign in with {core.name}
            </Button>
            {/* Someone without an account: the same card offers it, next to sign-in. Only on the web the server serves
                (an app shell is told to update instead), and never when sign-up is by invitation. */}
            {view?.kind === 'core' && !view.inviteOnly && (
              <Button
                variant="secondary"
                size="lg"
                className="auth-core"
                data-testid="login-core-create"
                onClick={() => (view.signup === 'direct' ? toCore({ signup: true }) : (setMode('register'), setError('')))}
              >
                {t('login.core.createAccount')}
              </Button>
            )}
            {coreError && (
              <div className="form-error" role="alert">
                {coreError}
              </div>
            )}
            {passwords && <p className="muted small center">or use your {APP_NAME} password</p>}
            {view?.kind === 'core' && view.inviteOnly && (
              <p className="muted small center" data-testid="login-core-invite-hint">
                {t('login.core.inviteOnlyHint')}
              </p>
            )}
          </>
        )}
        {passwords && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              if (mode === 'forgot') {
                await post('/auth/forgot', { email: form.email });
                setSent(true);
                return;
              }
              // Sign-up from an emailed invite link sends its proof: for the invited address the server then skips
              // the confirmation email and joins the workspace at once (any other address is confirmed as usual).
              const proof = mode === 'register' ? pendingInviteProof() : null;
              await signIn(mode, mode === 'login' ? { email: form.email, password: form.password } : proof ? { ...form, invite: proof } : form);
              if (proof) clearInviteProof();
              // The /login route redirects to / once the user is set.
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Something went wrong');
            } finally {
              setBusy(false);
            }
          }}
        >
          {mode === 'register' && (
            <label>
              Name
              <input className="input" autoComplete="name" required value={form.name} onChange={set('name')} autoFocus />
            </label>
          )}
          <label>
            Email
            <input className="input" type="email" autoComplete="email" required value={form.email} onChange={set('email')} autoFocus={mode !== 'register'} />
          </label>
          {mode !== 'forgot' && (
          <label>
            Password
            <input
              className="input"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={mode === 'register' ? 8 : undefined}
              maxLength={mode === 'register' ? 72 : undefined}
              value={form.password}
              onChange={set('password')}
            />
          </label>
          )}
          {mode === 'login' && (
            <button type="button" className="link small auth-forgot" onClick={() => (setMode('forgot'), setSent(false), setError(''))}>
              Forgot password?
            </button>
          )}
          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={mode === 'forgot' && sent}>
            {mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : 'Send reset link'}
          </Button>
          {mode === 'register' && (
            <p className="muted small center" style={{ margin: 0 }}>
              By creating an account you agree to the <Link to="/terms">Terms</Link> and <Link to="/privacy">Privacy Policy</Link>.
            </p>
          )}
        </form>
        )}
        {!passwords ? null : mode === 'login' && !signupOpen ? (
          <p className="muted small center">New here? Sign-up is by invitation: open the invite link from your email.</p>
        ) : (
          <p className="muted small center">
            {mode === 'login' ? 'New here?' : mode === 'forgot' ? 'Remembered it?' : 'Already have an account?'}{' '}
            <button className="link" onClick={() => (setMode(mode === 'login' ? 'register' : 'login'), setError(''))}>
              {mode === 'login' ? 'Create an account' : 'Sign in'}
            </button>
          </p>
        )}
        <LegalLinks />
      </div>
    </div>
  );
}
