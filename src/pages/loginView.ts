// What the sign-in page (and the invite page) offer, from the server's /auth/config. Pure, so tests can check every mode
// without a browser (tests/login-view.test.ts). docs/design/core-auth-migration.md §6, "oidc-only sign-in pages".

/** The parts of GET /auth/config these pages read. */
export interface AuthConfigView {
  signupOpen?: boolean;
  oidc?: { name: string };
  localPasswords?: boolean;
  /** AUTH_MODE=oidc only: the core's hosted sign-up page (CORE_SIGNUP_URL, default <issuer>/signup), absent when off. */
  signupUrl?: string;
  /** AUTH_MODE=oidc only: the core's hosted reset page (CORE_PASSWORD_RESET_URL, default <issuer>/recover), absent when off. */
  passwordResetUrl?: string;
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
 * address.
 */
export function coreLoginHref(loginUrl: string, o: { back: string; hint?: string }): string {
  return `${loginUrl}?return=${encodeURIComponent(o.back)}${o.hint ? `&login_hint=${encodeURIComponent(o.hint)}` : ''}`;
}

/**
 * The core's hosted sign-up page with `return_to`: the absolute Notivelo page to come back to (the sign-in page or the
 * invite). `return_to` is what the core team expects; to be confirmed. No email is passed: the sign-up page isn't known
 * to take one.
 */
export function coreSignupHref(signupUrl: string, returnTo: string): string {
  const u = new URL(signupUrl);
  u.searchParams.set('return_to', returnTo);
  return u.toString();
}
