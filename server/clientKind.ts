// Which app a sign-in or token refresh came from, so the instance admin can see when the old Tauri desktop app
// (apps/desktop, retired in favour of the native apps) is no longer used. Owner: Foundation.
//
// Told apart by the request's Origin (the shells' web views use fixed origins) and User-Agent:
//   tauri-windows  Origin http(s)://tauri.localhost (WebView2), the old Tauri app on Windows
//   tauri-mac      Origin tauri://localhost (WKWebView), the old Tauri app on macOS
//   native         User-Agent notivelo-core/<version> (crates/nv-api: the native Windows, Apple and Android apps)
//   capacitor      Origin capacitor://localhost or https://localhost (the Capacitor mobile app)
//   web            anything else (a browser on the site itself)
//
// The kind is stored at the front of refresh_tokens.user_agent ("[tauri-windows] Mozilla/5.0 ..."): every sign-in
// and every refresh writes a row, so GET /api/admin/stats can count recent use per kind without a new column.
import type { Request } from 'express';
import { log } from './log.ts';

export const CLIENT_KINDS = ['tauri-windows', 'tauri-mac', 'native', 'capacitor', 'web'] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

export function clientKind(origin: string | undefined, userAgent: string | undefined): ClientKind {
  const o = (origin ?? '').toLowerCase();
  if (o === 'http://tauri.localhost' || o === 'https://tauri.localhost') return 'tauri-windows';
  if (o === 'tauri://localhost') return 'tauri-mac';
  if (/^notivelo-core\//i.test(userAgent ?? '')) return 'native';
  if (o === 'capacitor://localhost' || o === 'https://localhost') return 'capacitor';
  return 'web';
}

/** The value stored as refresh_tokens.user_agent: "[kind] <User-Agent>". */
export function sessionClient(req: Request): string {
  const ua = req.get('user-agent') ?? '';
  return `[${clientKind(req.get('origin'), ua)}] ${ua}`.trim();
}

/**
 * One log line per sign-in or refresh from the old Tauri app ("legacy desktop client"), so its use also shows in the
 * server log: `docker compose logs app | grep 'legacy desktop client'`.
 */
export function logLegacyClient(req: Request, event: 'sign-in' | 'refresh', userId: string): void {
  const kind = clientKind(req.get('origin'), req.get('user-agent'));
  if (kind === 'tauri-windows' || kind === 'tauri-mac') log.info('legacy desktop client', { kind, event, userId });
}

/** The kind in a stored client tag ("[kind] <User-Agent>"); null for rows from before tagging or unknown kinds. */
export function kindOfTag(tag: string | null | undefined): ClientKind | null {
  const m = /^\[([a-z-]+)\]/.exec(tag ?? '');
  return m && (CLIENT_KINDS as readonly string[]).includes(m[1]) ? (m[1] as ClientKind) : null;
}

/** The LIKE pattern that matches refresh_tokens.user_agent values of one kind. */
export const clientKindPattern = (kind: ClientKind) => `[${kind}]%`;
