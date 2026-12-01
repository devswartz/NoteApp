// Windows Push Notification Service channel (the Windows app). Enabled only when all of these are set:
//   WNS_TENANT_ID      Entra directory (tenant) id of the app registration
//   WNS_CLIENT_ID      its Application (client) id (the "Azure AppId")
//   WNS_CLIENT_SECRET  a client secret for it
// With none set, Windows sending is off and that is logged once. Nothing else changes.
//
// Flow (https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/push-quickstart):
//   1. POST https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token, client_credentials, scope https://wns.windows.com/.default
//   2. POST the toast XML to the device's channel URI (https://*.notify.windows.com/?token=...) with
//      Authorization: Bearer <token>, X-WNS-Type: wns/toast, Content-Type: text/xml.
//   404 / 410 = the channel expired or the app was removed: the device is dropped. 401 = the token expired or was
//   rejected: it is refreshed once and the send retried.
//
// The toast carries the same snooze actions as the iOS and Android notifications. Each action's `arguments` is a
// query string the Windows app parses (background activation, no window):
//   action=snooze&option=10m|1h|tomorrow&snoozeToken=<token>   -> POST /api/reminders/snooze { token, option } (no session)
// and the toast's own `launch` is  action=open&url=<in-app path>&taskId=<id>  (what a click on the body opens).
import { TargetGoneError, type DeliveryChannel, type Notice } from './channels.ts';
import { deviceTokens, forgetDeviceToken, isWnsChannelUri, markDeviceSuccess } from './devices.ts';

export interface WnsConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}

export function wnsConfig(env: NodeJS.ProcessEnv = process.env): WnsConfig | null {
  const tenantId = env.WNS_TENANT_ID?.trim();
  const clientId = env.WNS_CLIENT_ID?.trim();
  const clientSecret = env.WNS_CLIENT_SECRET?.trim();
  if (!tenantId || !clientId || !clientSecret) return null;
  // The tenant id goes into a URL path: only a GUID or a domain name, never anything with a slash.
  if (!/^[A-Za-z0-9.\-]{1,128}$/.test(tenantId)) return null;
  return { tenantId, clientId, clientSecret };
}

type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal; redirect?: 'manual' },
) => Promise<{ status: number; text(): Promise<string> }>;

/** A hung WNS or login connection must not stall the reminder loop. */
export const WNS_TIMEOUT_MS = 15_000;

/** Characters XML 1.0 forbids (control codes, U+FFFE/U+FFFF, lone surrogates): WNS answers 400 to them, which would lose the reminder. */
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** At most `max` code points (never half a surrogate pair). WNS caps a payload at about 5 KB. */
const clip = (s: string, max: number) => {
  const cps = Array.from(s.replace(XML_ILLEGAL, ''));
  return cps.length > max ? cps.slice(0, max - 1).join('') + '…' : cps.join('');
};
export const WNS_TITLE_MAX = 200;
export const WNS_BODY_MAX = 500;

const xml = (s: string) => s.replace(XML_ILLEGAL, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const args = (o: Record<string, string>) => xml(new URLSearchParams(o).toString());

export const SNOOZE_ACTIONS: { option: string; label: string }[] = [
  { option: '10m', label: 'Snooze 10 minutes' },
  { option: '1h', label: 'Snooze 1 hour' },
  { option: 'tomorrow', label: 'Tomorrow morning' },
];

/** The toast XML for one notice. Exported for tests and for the manual toast test in the docs. */
export function wnsToast(n: Notice): string {
  const launch: Record<string, string> = { action: 'open', url: n.path };
  if (n.taskId) launch.taskId = n.taskId;
  const actions = n.snoozeToken
    ? `<actions>${SNOOZE_ACTIONS.map(
        (a) =>
          `<action content="${xml(a.label)}" arguments="${args({ action: 'snooze', option: a.option, snoozeToken: n.snoozeToken! })}" activationType="background"/>`,
      ).join('')}</actions>`
    : '';
  return (
    `<toast launch="${args(launch)}" activationType="foreground">` +
    `<visual><binding template="ToastGeneric"><text>${xml(clip(n.title, WNS_TITLE_MAX))}</text><text>${xml(clip(n.body, WNS_BODY_MAX))}</text></binding></visual>` +
    actions +
    `</toast>`
  );
}

let loggedOff = false;

export function wnsChannel(doFetch: Fetch = fetch as unknown as Fetch, config: () => WnsConfig | null = wnsConfig): DeliveryChannel {
  let access: { token: string; expires: number; key: string } | null = null;
  let inflight: Promise<string> | null = null;
  const fetchToken = async (c: WnsConfig, key: string) => {
    const res = await doFetch(`https://login.microsoftonline.com/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      signal: AbortSignal.timeout(WNS_TIMEOUT_MS),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: c.clientId,
        client_secret: c.clientSecret,
        scope: 'https://wns.windows.com/.default',
      }).toString(),
    });
    let body: { access_token?: string; expires_in?: string | number } = {};
    try {
      body = JSON.parse(await res.text());
    } catch {
      /* fall through to the error below */
    }
    if (res.status !== 200 || !body.access_token) throw new Error(`WNS auth failed (${res.status})`);
    access = { token: body.access_token, expires: Date.now() + (Number(body.expires_in) || 3600) * 1000, key };
    return access.token;
  };
  /** The cached token, or a new one. `rejected` is a token WNS answered 401 to: it is replaced (once, however many sends share it). */
  const accessToken = async (c: WnsConfig, rejected?: string) => {
    const key = `${c.tenantId}|${c.clientId}`;
    if (access && access.key === key && access.expires > Date.now() + 60_000 && access.token !== rejected) return access.token;
    inflight ??= fetchToken(c, key).finally(() => (inflight = null));
    return inflight;
  };
  return {
    name: 'wns',
    available: () => {
      const on = config() !== null;
      if (!on && !loggedOff) {
        loggedOff = true;
        console.info('WNS not configured (WNS_TENANT_ID / WNS_CLIENT_ID / WNS_CLIENT_SECRET): Windows push reminders are off');
      }
      return on;
    },
    targets: (userId) => deviceTokens(userId, 'windows'),
    async send(channelUri, n) {
      const c = config();
      if (!c) throw new Error('WNS not configured');
      if (!isWnsChannelUri(channelUri)) throw new TargetGoneError('Not a WNS channel URI'); // never POST anywhere else
      const post = async (rejected?: string) =>
        doFetch(channelUri, {
          method: 'POST',
          signal: AbortSignal.timeout(WNS_TIMEOUT_MS),
          redirect: 'manual', // a redirect is an error, never followed (the bearer token must not leave WNS)
          headers: {
            authorization: `Bearer ${await accessToken(c, rejected)}`,
            'content-type': 'text/xml',
            'x-wns-type': 'wns/toast',
            'x-wns-ttl': String(12 * 3600),
          },
          body: wnsToast(n),
        });
      const used = (await accessToken(c)) as string;
      let res = await post();
      if (res.status === 401) res = await post(used); // token expired or revoked: refresh once
      if (res.status === 200) return markDeviceSuccess(channelUri);
      if (res.status === 404 || res.status === 410) throw new TargetGoneError(`WNS: ${res.status}`);
      throw new Error(`WNS ${res.status} ${(await res.text()).slice(0, 200)}`);
    },
    forget: forgetDeviceToken,
  };
}
