// Shown instead of the app to a signed-in user whose email isn't confirmed yet (the server refuses everything
// else with 403 `email_unverified`). The email has a 6-digit code (typed here) and a link; Resend has a cooldown;
// "I've confirmed" re-checks with the server. Opening the emailed invite link while on this screen
// (/invite/<token>#e=<proof>) confirms the address and joins the workspace in one step (POST /auth/verify-invite).
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, post } from '../api.ts';
import { recheckEmailVerified, signOut, useStore } from '../store.ts';
import { DialogHost } from '../components/shell/dialogs.tsx';
import { APP_NAME } from '../../shared/config.ts';
import { t } from '../i18n/index.ts';
import { Button } from '../components/ui.tsx';
import { captureInviteProof, clearInviteProof, pendingInviteProof, rememberPendingInvite } from '../components/sharing/InvitePage.tsx';

const COOLDOWN_S = 60;

export function CheckEmail() {
  const user = useStore((s) => s.user)!;
  const navigate = useNavigate();
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [code, setCode] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [info, setInfo] = useState('');
  const [error, setError] = useState('');
  const triedProof = useRef(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  // The emailed invite link proves this address: confirm and join without the confirmation email.
  useEffect(() => {
    if (triedProof.current) return;
    triedProof.current = true;
    captureInviteProof();
    const p = pendingInviteProof();
    if (!p) return;
    void post<{ workspaceId?: string }>('/auth/verify-invite', p)
      .then(async (r) => {
        clearInviteProof();
        if (r.workspaceId) {
          rememberPendingInvite(p.token, r.workspaceId);
          navigate('/', { replace: true }); // Home opens the workspace once the app loads
        }
        await recheckEmailVerified();
      })
      .catch(() => clearInviteProof()); // not for this address (or used): the code and link still work
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const resend = async () => {
    setSending(true);
    setError('');
    setInfo('');
    try {
      const r = await post<{ alreadyVerified: boolean }>('/auth/resend-verification');
      if (r.alreadyVerified) {
        await recheckEmailVerified(); // confirmed meanwhile: the app takes over
        return;
      }
      setInfo(`We sent a new code and link to ${user.email}. Older ones no longer work.`);
      setCode('');
      setCooldown(COOLDOWN_S);
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) setCooldown(COOLDOWN_S);
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setSending(false);
    }
  };

  const check = async () => {
    setChecking(true);
    setError('');
    setInfo('');
    try {
      if (!(await recheckEmailVerified())) setInfo('Not confirmed yet. Type the code from the email, or open its link, then try again.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setChecking(false);
    }
  };

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setConfirming(true);
    setError('');
    setInfo('');
    try {
      await post('/auth/verify-code', { code });
      if (!(await recheckEmailVerified())) setError('Something went wrong. Try again.');
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'code_too_many' || err.code === 'code_expired')) setCode('');
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className="auth">
      <DialogHost /> {/* signing out may ask about unsent edits; the app shell isn’t mounted here */}
      <div className="auth-card">
        <div className="auth-logo">
          <img className="auth-icon" src="/icon.svg" alt="" width={34} height={34} />
          <span>{APP_NAME}</span>
        </div>
        <h1>Check your email</h1>
        <p className="muted">
          We sent a 6-digit code and a link to <strong>{user.email}</strong>. Type the code here, or open the link, to start using {APP_NAME}.
        </p>
        <form onSubmit={(e) => void submitCode(e)}>
          <label>
            {t('verify.codeLabel')}
            <input
              className="input auth-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              placeholder={t('verify.codePlaceholder')}
              required
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
          </label>
          <Button type="submit" variant="primary" size="lg" loading={confirming} disabled={code.length !== 6}>
            {t('verify.confirm')}
          </Button>
        </form>
        {info && (
          <div className="muted small" role="status">
            {info}
          </div>
        )}
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <div className="auth-actions">
          <Button size="lg" loading={checking} onClick={() => void check()}>
            I've verified, continue
          </Button>
          <Button size="lg" loading={sending} disabled={cooldown > 0} onClick={() => void resend()}>
            {cooldown > 0 ? `Resend email (${cooldown}s)` : 'Resend email'}
          </Button>
        </div>
        <p className="muted small center">
          The code works for 30 minutes, the link for 24 hours. Wrong address?{' '}
          <button className="link auth-inline-link" onClick={() => void signOut()}>
            Sign out
          </button>
        </p>
      </div>
    </div>
  );
}
