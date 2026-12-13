// What the sign-in and invite pages offer per auth mode (src/pages/loginView.ts). local and both must keep the password
// forms; only AUTH_MODE=oidc changes anything. docs/design/core-auth-migration.md §6, "oidc-only sign-in pages".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coreLoginHref, coreSignupInviteOnly, loginKind, safeCoreUrl } from '../src/pages/loginView.ts';
import en from '../src/i18n/en.json' with { type: 'json' };

const local = { signupOpen: false };
const both = { signupOpen: false, oidc: { name: 'Notivelo account' }, localPasswords: true };
const oidc = { signupOpen: false, oidc: { name: 'Notivelo account' }, localPasswords: false, passwordResetUrl: 'https://id.example.com/recover' };

test('local and both keep the password forms, on the web and in the app shells', () => {
  for (const sameOrigin of [true, false]) {
    assert.equal(loginKind(null, sameOrigin), 'passwords', 'while the config loads');
    assert.equal(loginKind(local, sameOrigin), 'passwords');
    assert.equal(loginKind(both, sameOrigin), 'passwords');
    // localPasswords false without a core (never sent, but not a reason to hide the form).
    assert.equal(loginKind({ signupOpen: true, localPasswords: false }, sameOrigin), 'passwords');
  }
});

test('oidc: the web gets the core pages; an app shell not served by the server is told to update', () => {
  assert.equal(loginKind(oidc, true), 'core');
  assert.equal(loginKind(oidc, false), 'update-app');
});

test('the core sign-in link carries return and the invitee address as login_hint', () => {
  assert.equal(coreLoginHref('/api/auth/oidc/login', { back: '/' }), '/api/auth/oidc/login?return=%2F');
  assert.equal(coreLoginHref('/api/auth/oidc/login', { back: '/oauth/consent?x=1', hint: '' }), '/api/auth/oidc/login?return=%2Foauth%2Fconsent%3Fx%3D1');
  assert.equal(coreLoginHref('/api/auth/oidc/login', { back: '/', hint: 'a+b@example.com' }), '/api/auth/oidc/login?return=%2F&login_hint=a%2Bb%40example.com');
});

test('only an https (or localhost) core link is shown', () => {
  assert.equal(safeCoreUrl('https://id.example.com/recover'), 'https://id.example.com/recover');
  assert.equal(safeCoreUrl('http://localhost:4000/recover'), 'http://localhost:4000/recover');
  for (const bad of [undefined, null, '', 'javascript:alert(1)', 'http://id.example.com/reset', '/recover', 42, `https://x.example/${'a'.repeat(600)}`])
    assert.equal(safeCoreUrl(bad), null, String(bad));
});

test('the new sentences are in the catalog, with the wording the brief asks for', () => {
  const t = (k: keyof typeof en, vars: Record<string, string>) => en[k].replace(/\{(\w+)\}/g, (_m, n: string) => vars[n]);
  assert.equal(t('login.updateApp.message', { name: 'Notivelo account', appName: 'Notivelo' }), 'Sign-in has moved to your Notivelo account. Update the Notivelo app to continue.');
  assert.equal(t('login.core.registerButton', { name: 'Notivelo account' }), 'Create your Notivelo account');
  assert.match(t('login.core.registerText', { name: 'Notivelo account', appName: 'Notivelo' }), /choose “Create an account”/);
  assert.ok(!('login.core.registerTextNoSignup' in en));
  for (const k of Object.keys(en).filter((k) => k.startsWith('login.'))) assert.ok(en[k as keyof typeof en].trim(), k);
});

test('core sign-up: invite-only only when the server says so; an older server (nothing sent) and open keep today\'s page', () => {
  assert.equal(coreSignupInviteOnly({ ...oidc, signup: 'invite' }), true);
  assert.equal(coreSignupInviteOnly({ ...oidc, signup: 'open' }), false);
  assert.equal(coreSignupInviteOnly(oidc), false);
  assert.equal(coreSignupInviteOnly(null), false);
  const t = (k: keyof typeof en, vars: Record<string, string>) => en[k].replace(/\{(\w+)\}/g, (_m, n: string) => vars[n]);
  assert.equal(
    t('login.core.inviteOnlyText', { appName: 'Notivelo' }),
    'Notivelo is invite-only right now. Ask a workspace owner to invite you; the invitation email lets you create your account.',
  );
  assert.equal(t('login.core.inviteEmailHint', { appName: 'Notivelo' }), 'Check your email for an invitation from Notivelo ID to create your account.');
});
