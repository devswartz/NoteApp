// Consent page for AI connectors (/oauth/consent?request=<id>), reached from the server's /oauth/authorize
// (server/oauth/routes.ts). Signed out: remembers the request and goes through the normal sign-in, and Home
// brings you back here (with AUTH_MODE=oidc the core's sign-in returns to this page itself). Signed in: names the app (its own, unverified, description), lists what it may do
// in plain words, and Allow / Deny sends the browser back to the app.
import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { ApiError, get, post } from '../api.ts';
import { signOut, useStore } from '../store.ts';
import { DialogHost } from '../components/shell/dialogs.tsx';
import { platform } from '../platform/index.ts';
import { Button } from '../components/ui.tsx';
import { APP_NAME } from '../../shared/config.ts';
import type { OAuthConsentInfo, OAuthScope } from '../../shared/types.ts';
import { ReconnectSteps } from '../components/ConnectorReconnect.tsx';
import { t } from '../i18n/index.ts';

const PENDING_KEY = 'noteapp.pendingOAuth';
const REQUEST_ID = /^[A-Za-z0-9_-]{16,100}$/;

/** True while a connect request waits for the user to sign in. */
export function hasPendingOAuth(): boolean {
  return !!platform.kv.get(PENDING_KEY);
}

/** The consent page of the connect request waiting for sign-in, without clearing it (null when none). */
export function pendingOAuthPath(): string | null {
  const id = platform.kv.get(PENDING_KEY);
  return id && REQUEST_ID.test(id) ? `/oauth/consent?request=${encodeURIComponent(id)}` : null;
}

/** Where to go after signing in, if an app was waiting for consent (cleared when read). */
export function takePendingOAuth(): string | null {
  const path = pendingOAuthPath();
  platform.kv.remove(PENDING_KEY);
  return path;
}

/** Plain-words descriptions of each permission. */
export const SCOPE_TEXT: Record<OAuthScope, { title: string; detail: string }> = {
  'notes:read': {
    title: 'Read your notes',
    detail: 'See the notebooks, sections and pages you can open, in every workspace you belong to.',
  },
  'notes:write': {
    title: 'Create and edit notes',
    detail: 'Add pages and change pages you’re allowed to edit. It can’t delete workspaces or change who has access.',
  },
};

const ERRORS: Record<string, string> = {
  invalid_client: 'This app isn’t registered with ' + APP_NAME + ', or its registration couldn’t be checked.',
  invalid_redirect_uri: 'This app asked to send you to an address it didn’t register, so the request was stopped.',
  invalid_request: 'The app’s request was malformed.',
};

export function OAuthConsent() {
  const [params] = useSearchParams();
  const user = useStore((s) => s.user);
  const requestId = params.get('request') ?? '';
  const error = params.get('error');
  const valid = REQUEST_ID.test(requestId);

  // Signed in here (also straight back from the core's web sign-in with AUTH_MODE=oidc, which returns to this URL):
  // the request no longer waits, so home won't send the user back to it later.
  const signedIn = !!user;
  useEffect(() => {
    if (signedIn && platform.kv.get(PENDING_KEY) === requestId) platform.kv.remove(PENDING_KEY);
  }, [signedIn, requestId]);

  if (!error && valid && !user) {
    // Remembered for the sign-in page: password sign-in comes back through home (takePendingOAuth); the core's
    // sign-in (AUTH_MODE=oidc) returns to this page directly (Login's toCore, pendingOAuthPath).
    platform.kv.set(PENDING_KEY, requestId);
    return <Navigate to="/login" replace />;
  }

  return (
    <div className="auth">
      <DialogHost /> {/* signing out may ask about unsent edits; the app shell isn’t mounted here */}
      <div className="auth-card oauth-card">
        <div className="auth-logo">
          <img className="auth-icon" src="/icon.svg" alt="" width={34} height={34} />
          <span>{APP_NAME}</span>
        </div>
        {error === 'connector_moved' ? (
          // MCP_AS=core (ADR-082): our own sign-in for AI apps is closed; the same address connects through the account sign-in.
          <>
            <h1>{t('connectorReconnect.movedTitle')}</h1>
            <p className="muted">{t('connectorReconnect.movedText', { appName: APP_NAME })}</p>
            <ReconnectSteps connectorUrl={`${location.origin}/mcp`} />
          </>
        ) : error || !valid ? (
          <>
            <h1>Can’t connect this app</h1>
            <p className="muted">{ERRORS[error ?? ''] ?? 'This link isn’t a valid connection request.'} Go back to the app and try connecting again.</p>
          </>
        ) : (
          <ConsentForm requestId={requestId} />
        )}
      </div>
    </div>
  );
}

function ConsentForm({ requestId }: { requestId: string }) {
  const user = useStore((s) => s.user!);
  const [info, setInfo] = useState<OAuthConsentInfo | null>(null);
  const [error, setError] = useState('');
  const [write, setWrite] = useState(true);
  // One-step consent: the Suite apps the user unticked. To start with every app is ticked, or, single screen with a
  // connection already, the apps it covers (the ticked set replaces it).
  const [suiteOff, setSuiteOff] = useState<Set<string>>(new Set());
  const [toSuite, setToSuite] = useState(false);
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    get<OAuthConsentInfo>(`/oauth/requests/${encodeURIComponent(requestId)}`)
      .then((i) => {
        setInfo(i);
        if (i.suite?.mode === 'single' && i.suite.connected) setSuiteOff(new Set(i.suite.apps.filter((a) => a.granted === false).map((a) => a.id)));
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this request'));
  }, [requestId]);

  const decide = async (allow: boolean) => {
    if (!info) return;
    setBusy(allow ? 'allow' : 'deny');
    setError('');
    try {
      const scopes = info.scopes.filter((s) => s !== 'notes:write' || write);
      const suiteApps = info.suite && suiteChoosable(info.suite) ? info.suite.apps.map((a) => a.id).filter((id) => !suiteOff.has(id)) : [];
      const r = await post<{ redirect: string; suite?: boolean }>(`/oauth/requests/${encodeURIComponent(requestId)}`, { allow, scopes, suiteApps });
      setToSuite(!!r.suite);
      setLeaving(true);
      location.assign(r.redirect);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
      setBusy(null);
    }
  };

  if (error && !info)
    return (
      <>
        <h1>Can’t connect this app</h1>
        <p className="muted">{error}</p>
      </>
    );
  if (!info) return <p className="muted">Loading…</p>;
  if (leaving)
    return (
      <>
        <h1>{toSuite ? t('oauthConsent.suiteConnectingTitle') : t('oauthConsent.returningTitle')}</h1>
        <p className="muted">
          {toSuite
            ? info.suite?.mode === 'single'
              ? t('oauthConsent.suiteConnectingSingle', { host: info.redirectHost })
              : t('oauthConsent.suiteConnectingTwoScreen', { host: info.redirectHost })
            : t('oauthConsent.returningText', { host: info.redirectHost })}
        </p>
      </>
    );

  const canWrite = info.scopes.includes('notes:write');
  return (
    <>
      <h1>Allow “{info.client.verifiedName ?? info.client.name}” to use your {APP_NAME} account?</h1>
      <p className="muted small oauth-claim">
        {info.client.verifiedName ? (
          <>
            <strong>{t('oauthConsent.verifiedLabel')}</strong> {t('oauthConsent.verifiedText', { app: APP_NAME, name: info.client.verifiedName })}
          </>
        ) : (
          <>
            The name “{info.client.name}” is provided by the app itself; {APP_NAME} hasn’t verified it.
          </>
        )}
        {info.client.idHost ? ` The app is identified by ${info.client.idHost}.` : ''} After you choose, you’ll go back to <strong>{info.redirectHost}</strong>.
      </p>
      <p className="small">
        Signed in as <strong>{user.name || user.email}</strong>
        {user.name ? ` (${user.email})` : ''}.{' '}
        <button type="button" className="link small auth-inline-link" onClick={() => void signOut()}>
          Not you?
        </button>
      </p>
      <div className="oauth-scopes" role="group" aria-label="What this app can do">
        <div className="oauth-scope">
          <div className="setting-title">{SCOPE_TEXT['notes:read'].title}</div>
          <div className="muted small">{SCOPE_TEXT['notes:read'].detail}</div>
        </div>
        {canWrite && (
          <label className="oauth-scope oauth-scope-toggle">
            <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />
            <span>
              <span className="setting-title">{SCOPE_TEXT['notes:write'].title}</span>
              <span className="muted small"> {SCOPE_TEXT['notes:write'].detail} Untick to allow reading only.</span>
            </span>
          </label>
        )}
      </div>
      {info.suite && <SuiteSection suite={info.suite} off={suiteOff} setOff={setSuiteOff} />}
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      <div className="oauth-actions">
        <Button onClick={() => void decide(false)} loading={busy === 'deny'} disabled={!!busy}>
          Deny
        </Button>
        <Button variant="primary" onClick={() => void decide(true)} loading={busy === 'allow'} disabled={!!busy}>
          Allow
        </Button>
      </div>
      <p className="muted small center">You can disconnect it at any time in Settings → Connected apps.</p>
    </>
  );
}

type Suite = NonNullable<OAuthConsentInfo['suite']>;

/** Whether the Suite apps can be chosen here: not connected yet, or single screen (the choice replaces the connection). */
const suiteChoosable = (suite: Suite) => !suite.connected || suite.mode === 'single';

function AccountAppsLink({ url }: { url: string | null }) {
  const label = t('oauthConsent.suiteAccountApps', { appName: APP_NAME });
  if (!url) return <>{label}</>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}

/** One-step consent: the Suite apps (docs/design/one-step-suite-consent.md). */
function SuiteSection({ suite, off, setOff }: { suite: Suite; off: Set<string>; setOff: (f: (prev: Set<string>) => Set<string>) => void }) {
  const choosable = suiteChoosable(suite);
  return (
    <div className="oauth-scopes" role="group" aria-label={t('oauthConsent.suiteTitle', { appName: APP_NAME })}>
      <div className="setting-title">{t('oauthConsent.suiteTitle', { appName: APP_NAME })}</div>
      {!choosable ? (
        <div className="muted small">
          {t('oauthConsent.suiteAlreadyConnected')} <AccountAppsLink url={suite.accountAppsUrl} />.
        </div>
      ) : (
        <>
          {suite.apps.map((a) => (
            <label key={a.id} className="oauth-scope oauth-scope-toggle">
              <input
                type="checkbox"
                checked={!off.has(a.id)}
                onChange={(e) =>
                  setOff((prev) => {
                    const next = new Set(prev);
                    if (e.target.checked) next.delete(a.id);
                    else next.add(a.id);
                    return next;
                  })
                }
              />
              <span>
                <span className="setting-title">{a.name}</span>
                <span className="muted small">
                  {' '}
                  {a.access === 'write' ? t('oauthConsent.suiteAppWrite', { app: a.name }) : t('oauthConsent.suiteAppRead', { app: a.name })}
                </span>
              </span>
            </label>
          ))}
          {suite.mode === 'single' ? (
            <div className="muted small">
              {suite.connected ? t('oauthConsent.suiteSingleHintConnected') : t('oauthConsent.suiteSingleHint')} <AccountAppsLink url={suite.accountAppsUrl} />.
            </div>
          ) : (
            <div className="muted small">
              {t('oauthConsent.suiteTwoScreenHint')} <AccountAppsLink url={suite.accountAppsUrl} />.
            </div>
          )}
        </>
      )}
    </div>
  );
}
