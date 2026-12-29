// Settings → Profile → "Delete account": what is deleted and what stays, which workspaces are affected, then the
// confirmation in a dialog. Server: DELETE /auth/account (server/accounts.ts, server/identity/accountDelete.ts).
// The server says how to confirm (deletion preview `deleteConfirm`, docs/design/account-deletion-reauth.md):
//   password  re-enter the password, as always;
//   reauth    "Confirm with your <provider>": a fresh sign-in at the core (/api/auth/oidc/login?reauth=1) that comes
//             back here with ?delete=1; the dialog reopens and the deletion is one click while it counts.
//   shared    the account is on the shared login (docs/design/shared-account-delete.md): the card and the dialog say
//             that the whole account goes, in every app that uses it, and the button leaves for the core's page
//             (`sharedDeleteUrl`). Nothing is deleted from here.
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import { ApiError, api, apiUrl, get } from '../api.ts';
import { errorMessage, signOut, toast, useStore } from '../store.ts';
import { Button, Dialog, Input } from './ui.tsx';
import { APP_NAME } from '../../shared/config.ts';
import type { AccountDeletionPreview } from '../../shared/types.ts';
import { t } from '../i18n/index.ts';
import { sayAfterReload } from '../lib/freshPage.ts';

const names = (list: { name: string }[]) => list.map((w) => `“${w.name}”`).join(', ');
const DEFAULT_PROVIDER = 'Notivelo account';
const RETURN_PARAM = 'delete';

/** The same page with ?delete=1 (and without it, for `on` false). */
function withDeleteParam(pathname: string, search: string, on: boolean): string {
  const q = new URLSearchParams(search);
  if (on) q.set(RETURN_PARAM, '1');
  else q.delete(RETURN_PARAM);
  const s = q.toString();
  return `${pathname}${s ? `?${s}` : ''}`;
}

export function DeleteAccountCard() {
  const navigate = useNavigate();
  const location = useLocation();
  const email = useStore((s) => s.user?.email ?? '');
  const returned = new URLSearchParams(location.search).get(RETURN_PARAM) === '1';
  const [preview, setPreview] = useState<AccountDeletionPreview | null>(null);
  const [provider, setProvider] = useState(DEFAULT_PROVIDER);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Back from the core, but the server doesn't count it (cancelled, or too long ago). */
  const [reauthFailed, setReauthFailed] = useState(false);

  useEffect(() => {
    get<AccountDeletionPreview>('/auth/account/deletion-preview')
      .then((p) => {
        setPreview(p);
        if (p.deleteConfirm === 'reauth' || p.deleteConfirm === 'shared') {
          get<{ oidc?: { name?: string } }>('/auth/config')
            .then((c) => c.oidc?.name && setProvider(c.oidc.name))
            .catch(() => {});
        }
        if (p.deleteConfirm === 'reauth') {
          // Back from the core: reopen the dialog to finish.
          if (returned) {
            setOpen(true);
            if (!p.reauthValidUntil) setReauthFailed(true);
          }
        }
      })
      .catch(() => setPreview(null));
    // Once per mount: `returned` is read on the way back from the core.
  }, []);

  const reauth = preview?.deleteConfirm === 'reauth';
  const shared = preview?.deleteConfirm === 'shared' && !!preview.sharedDeleteUrl;
  const confirmed = reauth && !!preview?.reauthValidUntil && returned && Date.parse(preview.reauthValidUntil) > Date.now();

  // Only workspaces nobody else is in are deleted: one others use is handed over or stays (planOwned).
  const deletedAlone = preview?.deletedWorkspaces ?? [];

  const close = () => {
    if (busy) return;
    setOpen(false);
    setPassword('');
    setError(null);
    setReauthFailed(false);
    if (returned) navigate(withDeleteParam(location.pathname, location.search, false), { replace: true });
  };

  /** Full-page navigation to the core's sign-in (max_age=0); it comes back to this page with ?delete=1. */
  const startReauth = () => {
    const back = withDeleteParam(location.pathname, location.search, true);
    const base = apiUrl(`${(preview?.reauthUrl ?? '/api/auth/oidc/login?reauth=1').replace(/^\/api/, '')}`);
    window.location.assign(`${base}&return=${encodeURIComponent(back)}${email ? `&login_hint=${encodeURIComponent(email)}` : ''}`);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/auth/account', { method: 'DELETE', json: reauth ? {} : { password } });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
      // The re-authentication no longer counts: offer it again.
      if (e instanceof ApiError && e.code === 'delete_reauth_required') setPreview((p) => (p ? { ...p, reauthValidUntil: null } : p));
      return;
    }
    await signOut({ discard: true });
    navigate('/login');
    sayAfterReload(t('account.delete.done', { app: APP_NAME }), toast); // the page reloads after a sign-out
  };

  /** Full-page navigation to the core's "delete your account" page; the way back is a link on that page. */
  const leaveForShared = () => {
    if (preview?.sharedDeleteUrl) window.location.assign(preview.sharedDeleteUrl);
  };

  const description = shared
    ? t('account.delete.dialogShared', { app: APP_NAME, provider })
    : reauth
    ? confirmed
      ? t('account.delete.dialogConfirmed', { app: APP_NAME, provider })
      : t('account.delete.dialogReauth', { app: APP_NAME, provider })
    : t('account.delete.dialogPassword', { app: APP_NAME });

  return (
    <section className="card danger-zone" aria-labelledby="delete-account-title" style={{ marginTop: 24 }}>
      <h3 className="card-title" id="delete-account-title">
        {t('account.delete.title')}
      </h3>
      <p className="muted small card-desc">{shared ? t('account.delete.introShared', { app: APP_NAME, provider }) : t('account.delete.intro', { app: APP_NAME })}</p>
      <div className="small" style={{ display: 'grid', gap: 8, marginBottom: 12 }}>
        <div>
          <strong>{t('account.delete.deletedLabel')}</strong> {t('account.delete.deletedText')}
        </div>
        <div>
          <strong>{t('account.delete.staysLabel')}</strong> {t('account.delete.staysText')}
        </div>
        {shared && (
          <>
            <div data-testid="delete-shared-how">
              <strong>{t('account.delete.sharedHowLabel')}</strong> {t('account.delete.sharedHowText', { provider })}
            </div>
            <div>
              <strong>{t('account.delete.sharedOwnerLabel')}</strong> {t('account.delete.sharedOwnerText')}
              {!!preview?.blockedWorkspaces?.length && (
                <span data-testid="delete-shared-refused"> {t('account.delete.sharedOwnerNames', { names: names(preview.blockedWorkspaces) })}</span>
              )}
            </div>
          </>
        )}
        {preview && (
          <>
            {!shared && !!preview.blockedWorkspaces?.length && (
              <div data-testid="blocked-ws-list">{t('account.deleteBlocked', { names: names(preview.blockedWorkspaces) })}</div>
            )}
            {deletedAlone.length > 0 && (
              <div data-testid="delete-ws-alone-list">
                <strong>{t('account.delete.wsDeletedAloneLabel')}</strong> {t('account.delete.wsDeletedAloneText', { names: names(deletedAlone) })}
              </div>
            )}
            {!!preview.closingWorkspaces?.length && (
              <div data-testid="closing-ws-list">
                <strong>{t('account.delete.wsClosingLabel')}</strong> {t('account.delete.wsClosingText', { names: names(preview.closingWorkspaces) })}
              </div>
            )}
            {!!preview.keptNotebooks && (
              <div data-testid="kept-notebooks">
                <strong>{t('account.delete.nbKeptLabel')}</strong> {t('account.delete.nbKeptText', { count: preview.keptNotebooks })}
              </div>
            )}
            {!!preview.sharedPagesDeleted && (
              <div data-testid="shared-pages-deleted">
                <strong>{t('account.delete.pagesGoLabel')}</strong> {t('account.delete.pagesGoText', { count: preview.sharedPagesDeleted })}
              </div>
            )}
            {preview.transferredWorkspaces.length > 0 && (
              <div data-testid="transfer-ws-list">
                <strong>{t('account.delete.wsHandedOverLabel')}</strong>{' '}
                {preview.transferredWorkspaces.map((w) => t('account.delete.wsHandedOverItem', { name: w.name, owner: w.newOwnerName })).join(', ')}.
              </div>
            )}
            {preview.sharedOwnership.length > 0 && (
              <div>
                <strong>{t('account.delete.wsSharedLabel')}</strong> {names(preview.sharedOwnership)}.
              </div>
            )}
            {preview.leftWorkspaces.length > 0 && (
              <div>
                <strong>{t('account.delete.wsLeftLabel')}</strong> {names(preview.leftWorkspaces)}.
              </div>
            )}
          </>
        )}
      </div>
      <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => setOpen(true)}>
        {t('account.delete.open')}
      </Button>
      <Dialog
        open={open}
        onClose={close}
        title={shared ? t('account.delete.dialogTitleShared') : t('account.delete.dialogTitle')}
        size="sm"
        description={description}
        footer={
          <>
            <Button onClick={close} disabled={busy}>
              {t('account.delete.cancel')}
            </Button>
            {shared ? (
              <Button variant="danger" onClick={leaveForShared}>
                {t('account.delete.sharedButton', { provider })}
              </Button>
            ) : reauth && !confirmed ? (
              <Button variant="danger" onClick={startReauth}>
                {t('account.delete.reauthButton', { provider })}
              </Button>
            ) : (
              <Button variant="danger" form="delete-account-form" type="submit" loading={busy} disabled={!reauth && !password}>
                {t('account.delete.confirm')}
              </Button>
            )}
          </>
        }
      >
        <form
          id="delete-account-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (shared) return;
            if ((reauth ? confirmed : !!password) && !busy) void submit();
          }}
        >
          {shared ? null : reauth ? (
            (error || reauthFailed) && (
              <p className="small" role="alert" style={{ color: 'var(--danger, #c62828)', margin: 0 }}>
                {error ?? t('account.delete.reauthFailed', { provider })}
              </p>
            )
          ) : (
            <Input
              label={t('account.delete.passwordLabel')}
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              error={error ?? undefined}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
        </form>
      </Dialog>
    </section>
  );
}
