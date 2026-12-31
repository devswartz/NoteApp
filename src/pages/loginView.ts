// What the sign-in page (and the invite page) offer, from the server's /auth/config. Pure, so tests can check every mode
// without a browser (tests/login-view.test.ts). docs/design/core-auth-migration.md §6, "oidc-only sign-in pages".

/** The parts of GET /auth/config these pages read. */
export interface AuthConfigView {
  signupOpen?: boolean;
  oidc?: { name: string };
  localPasswords?: boolean;
  /** AUTH_MODE=oidc only: the core's hosted reset page (CORE_PASSWORD_RESET_URL, default <issuer>/recover), absent when off. */
  passwordResetUrl?: string;
  /** AUTH_MODE=oidc only (CORE_SIGNUP): "invite" = the core only lets invitees create an account; absent/"open" = anyone. */
  signup?: 'invite' | 'open';
  /** AUTH_MODE=oidc with open sign-up only: the core opens straight on its sign-up page (`prompt=create`). */
  signupDirect?: boolean;
}

/**
 * - `passwords`: the password forms, as always (AUTH_MODE local and both, and while the config is loading).
 * - `core`: AUTH_MODE=oidc on the web served by the server itself: the core is the only way in, through its button.
 * - `update-app`: AUTH_MODE=oidc inside an app shell (Tauri, Capacitor) whose page isn't served by the server: the
 *   core's cookie sign-in can't work there, so the person is told to update the app.
 */
export type LoginKind = 'passwords' | 'core' | 'update-app';

export function loginKind(c: AuthConfigView | null, sameOrigin: boolean): LoginKind {
  if (!c || !c.oidc || c.localPasswords !== false) return 'passwords';
  return sameOrigin ? 'core' : 'update-app';
}

/** Core sign-up is invite-only unless the server says `open` (an older server sends nothing: keep today's page). */
export function coreSignupInviteOnly(c: AuthConfigView | null): boolean {
  return c?.signup === 'invite';
}

/**
 * What "Create account" on the first screen does when the core is the only way in:
 * - `direct`: straight to the core's sign-up page, back here signed in (the core understands `prompt=create`).
 * - `explain`: the "Create your account" page first, whose button starts the core sign-in (an older core).
 * - `invite`: no button, the invitation sentence (CORE_SIGNUP=invite: nothing here opens a closed sign-up).
 */
export type CoreSignupEntry = 'direct' | 'explain' | 'invite';

export function coreSignupEntry(c: AuthConfigView | null): CoreSignupEntry {
  if (coreSignupInviteOnly(c)) return 'invite';
  return c?.signupDirect === true ? 'direct' : 'explain';
}

/** Only a plain https link to a core page is followed (the server already checks it; this keeps a bad value off the page). */
export function safeCoreUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(u.hostname)) ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The core sign-in URL (server/identity/routes.ts beginLogin): back to `back` afterwards, `login_hint` an invitee's
 * address. `signup`: open the core on its sign-up page (the server sends it only when the core understands it).
 * `fresh`: the last sign-out could not be confirmed, so the core is to ask who signs in (src/api.ts beforeSignIn).
 */
export function coreLoginHref(loginUrl: string, o: { back: string; hint?: string; signup?: boolean; fresh?: boolean }): string {
  return `${loginUrl}?return=${encodeURIComponent(o.back)}${o.hint ? `&login_hint=${encodeURIComponent(o.hint)}` : ''}${o.signup ? '&signup=1' : ''}${o.fresh ? '&fresh=1' : ''}`;
}
