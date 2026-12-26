// /.well-known files that let https links open the native apps (Owner: Mobile).
//
//   /.well-known/apple-app-site-association   iOS universal links  (needs APNS_TEAM_ID or APPLE_TEAM_ID)
//   /.well-known/assetlinks.json              Android app links    (needs ANDROID_CERT_SHA256)
//
//   /.well-known/windows-app-web-link         Windows apps-for-websites (always served: the PFN is a constant below)
//
// All are public (no auth), served as application/json without redirects, and
// 404 until configured. Only in-app paths are claimed (AASA_PATHS), so login and
// API URLs always stay in the browser. See docs/MOBILE.md.
//
// Also the OAuth metadata for AI connectors (always public, CORS *):
//   /.well-known/oauth-authorization-server            RFC 8414
//   /.well-known/oauth-protected-resource[/mcp]        RFC 9728, resource = <origin>/mcp
//
// And OpenAI's domain verification for the ChatGPT plugin directory
// (https://developers.openai.com/plugins/deploy/submission, "Connect the MCP server"):
//   /.well-known/openai-apps-challenge   the token from OPENAI_APPS_CHALLENGE, as text/plain and nothing else
//
// Any other /.well-known path is a plain 404, never the web app's HTML. Served on every host,
// REDIRECT_HOSTS included (server/redirectHosts.ts never redirects /.well-known).
import crypto from 'node:crypto';
import { Router } from 'express';
import { oauthWellKnownRoutes } from './oauth/routes.ts';
import { notiveloAuthWellKnown } from './identity/routes.ts';

export const DEFAULT_APP_ID = 'com.devswartz.notivelo';

// Windows app identity: the ONE place the package family name lives. Name and Publisher are the values in the
// Windows app's Package.appxmanifest <Identity>; the PFN is derived from them (docs/rewrite/status/notes/windows-store-identity.md).
// Confirmed against Partner Center > Product identity on 2026-12-06: PFN DevonSwartzentruber.Notivelo_1vp57cdxtr902 (Store ID 9P4N50QX0D51).
// Only the Store package carries this identity; the Windows test builds use Notivelo.Test and are deliberately not listed.
export const WINDOWS_PACKAGE_NAME = 'DevonSwartzentruber.Notivelo';
export const WINDOWS_PUBLISHER = 'CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C';

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';
/** Publisher id: SHA-256 of the UTF-16LE publisher string, first 8 bytes, base32 (Crockford, lowercase), 13 chars. */
export function windowsPublisherId(publisher: string): string {
  const h = crypto.createHash('sha256').update(Buffer.from(publisher, 'utf16le')).digest().subarray(0, 8);
  let bits = '';
  for (const b of h) bits += b.toString(2).padStart(8, '0');
  bits = bits.padEnd(65, '0'); // 64 bits -> 13 groups of 5
  let out = '';
  for (let i = 0; i < 65; i += 5) out += CROCKFORD[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
export const windowsPfn = (name: string, publisher: string) => `${name}_${windowsPublisherId(publisher)}`;
export const WINDOWS_PFN = windowsPfn(WINDOWS_PACKAGE_NAME, WINDOWS_PUBLISHER);

export interface WellKnownConfig {
  teamId: string | null;
  bundleId: string;
  androidPackage: string;
  /** SHA-256 fingerprints of the Android signing certificates (upload key and/or Play app signing key). */
  androidCerts: string[];
}

/** "aa:bb…" / "AABB…" → "AA:BB:…" (32 bytes); anything else is dropped. */
export function normalizeFingerprint(raw: string): string | null {
  const hex = raw.replace(/[\s:]/g, '').toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) return null;
  return hex.match(/../g)!.join(':');
}

export function wellKnownConfig(env: NodeJS.ProcessEnv = process.env): WellKnownConfig {
  const teamId = (env.APPLE_TEAM_ID || env.APNS_TEAM_ID || '').trim();
  return {
    teamId: /^[A-Z0-9]{10}$/.test(teamId) ? teamId : null,
    bundleId: env.APNS_BUNDLE_ID?.trim() || DEFAULT_APP_ID,
    androidPackage: env.ANDROID_PACKAGE?.trim() || DEFAULT_APP_ID,
    androidCerts: (env.ANDROID_CERT_SHA256 ?? '')
      .split(',')
      .map((s) => normalizeFingerprint(s))
      .filter((s): s is string => !!s),
  };
}

/**
 * iOS universal-link paths. The old Capacitor app (iOS 1.5.13) opens /w/* and /page/<id> but ignores /invite/* and
 * /shared/*, so those two are added only with the 2.0.0 App Store release (docs/rewrite/final-release-plan.md §7).
 * Android app links take their paths from the app's manifest, not from assetlinks.json.
 */
export const AASA_PATHS = [
  { '/': '/w/*', comment: 'Workspace pages and tasks' },
  { '/': '/page/*', comment: 'A page by id' },
];

export function appleAppSiteAssociation(c: WellKnownConfig) {
  if (!c.teamId) return null;
  return {
    applinks: {
      details: [{ appIDs: [`${c.teamId}.${c.bundleId}`], components: AASA_PATHS }],
    },
  };
}

/** Windows apps-for-websites file: https://learn.microsoft.com/en-us/windows/apps/develop/launch/web-to-app-linking */
export function windowsAppWebLink(pfn = WINDOWS_PFN) {
  return [{ packageFamilyName: pfn, paths: ['/w/*'], excludePaths: [] as string[] }];
}

export function assetLinks(c: WellKnownConfig) {
  if (!c.androidCerts.length) return null;
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: c.androidPackage, sha256_cert_fingerprints: c.androidCerts },
    },
  ];
}

/** OPENAI_APPS_CHALLENGE, trimmed; null when unset or not a single printable token (read per request). */
export function openaiAppsChallenge(env: NodeJS.ProcessEnv = process.env): string | null {
  const t = (env.OPENAI_APPS_CHALLENGE ?? '').trim();
  return t && /^[\x21-\x7e]{1,512}$/.test(t) ? t : null;
}

export function wellKnownRoutes(config: () => WellKnownConfig = wellKnownConfig) {
  const r = Router();
  const send = (body: unknown, res: import('express').Response) => {
    if (!body) return res.status(404).type('text/plain').send('Not configured');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.type('application/json').send(JSON.stringify(body));
  };
  // Where the native apps learn the Universal Core's issuer and their client id (server/identity/routes.ts). Public, no user data.
  r.get('/notivelo-auth', notiveloAuthWellKnown);
  r.get('/apple-app-site-association', (_req, res) => void send(appleAppSiteAssociation(config()), res));
  r.get('/windows-app-web-link', (_req, res) => void send(windowsAppWebLink(), res)); // no .json suffix, per Microsoft
  r.get('/assetlinks.json', (_req, res) => void send(assetLinks(config()), res));
  r.get('/openai-apps-challenge', (_req, res) => {
    const token = openaiAppsChallenge();
    res.setHeader('Cache-Control', 'no-store');
    if (!token) return void res.status(404).type('text/plain').send('Not configured');
    res.type('text/plain').send(token); // exactly the token: no newline, no markup
  });
  r.use(oauthWellKnownRoutes()); // oauth-authorization-server, oauth-protected-resource[/mcp] (server/oauth/routes.ts)
  // Nothing else lives here: a 404, not the web app's index.html.
  r.get(/.*/, (_req, res) => void res.status(404).type('text/plain').send('Not found'));
  return r;
}
