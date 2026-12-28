// After "Create account" (src/pages/Login.tsx): says which account this browser is now signed in as. A core that
// already had a session in this browser continues as that account without showing its sign-up page, so on a shared
// computer the person must see whose account they are in, with a way out.
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { signOut, toast, useStore } from '../store.ts';
import { takeCreateAccount } from '../openLink.ts';
import { t } from '../i18n/index.ts';

export function SignedInAsNotice() {
  const email = useStore((s) => s.user?.email);
  const navigate = useNavigate();
  useEffect(() => {
    if (!email || !takeCreateAccount()) return;
    toast(t('login.signedInAs', { email }), {
      sticky: true,
      action: { label: t('login.signedInAs.signOut'), run: () => void signOut().then((out) => out && navigate('/login')) },
    });
  }, [email]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
