// Files handed to Suite tools (docs/design/mcp-gateway.md §File inputs). A Suite tool that takes a file lists its
// file arguments in `_meta["openai/fileParams"]` (OpenAI Apps SDK). ChatGPT then fills each such argument with the
// user's uploaded file as `{ download_url, file_id, mime_type?, file_name? }`, where download_url is a short-lived
// https link on OpenAI's file hosts.
//
// The Suite apps sit on the LAN and never fetch outside URLs. So the gateway fetches each download_url itself, with
// SSRF guards, and forwards the bytes to the app in the same object as `content_base64` (the other fields unchanged):
//   - https only, port 443, no user:password, host on the allowlist (MCP_GATEWAY_FILE_HOSTS; default OpenAI's hosts)
//   - every address the host resolves to must be public (no loopback, private, link-local, CGNAT, multicast …), checked
//     in the socket's own lookup, so a DNS answer that changes between check and connect can't slip through
//   - at most 3 redirects, each re-checked like the first URL
//   - at most MCP_GATEWAY_FILE_MAX_BYTES (default 20 MiB, Suite's limit for `file`) in total per call, 60 s per file; no cookies, no auth headers
// Neither the URL (it is a bearer link) nor the bytes are logged; a refusal logs the host and the reason.
import dns from 'node:dns';
import type { IncomingMessage, ClientRequest, RequestOptions } from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { log } from '../log.ts';

export const FILE_PARAMS_META = 'openai/fileParams';
/** Host suffixes ChatGPT's download_url may use (a host matches when it equals one or ends with "." + one). */
export const DEFAULT_FILE_HOSTS = ['oaiusercontent.com', 'openai.com', 'chatgpt.com'];
export const DEFAULT_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const FILE_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 3;

export interface FileOptions {
  /** Allowed host suffixes. */
  hosts: string[];
  /** Total bytes per tool call. */
  maxBytes: number;
  /** Per file. */
  timeoutMs?: number;
}

export type Downloaded = { ok: true; bytes: Buffer; mimeType: string | null } | { ok: false; reason: string };

// ── Checks ──

/** A host on the allowlist (exact or a subdomain of an entry). */
export function allowedFileHost(host: string, hosts: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return hosts.some((s) => {
    const x = s.toLowerCase().replace(/^\.+|\.$/g, '');
    return !!x && (h === x || h.endsWith(`.${x}`));
  });
}

/** The URL if the gateway may fetch it, else why not. */
export function checkFileUrl(raw: unknown, hosts: readonly string[]): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || !raw || raw.length > 4096) return { ok: false, reason: 'download_url is missing or too long' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'download_url is not a URL' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'download_url must be https' };
  if (url.username || url.password) return { ok: false, reason: 'download_url must not carry a user name or password' };
  if (url.port && url.port !== '443') return { ok: false, reason: 'download_url must use the standard https port' };
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) return { ok: false, reason: 'download_url must name a host, not an IP address' };
  if (!allowedFileHost(url.hostname, hosts)) return { ok: false, reason: `files from ${url.hostname} are not accepted` };
  return { ok: true, url };
}

const blocked = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(a, p, 'ipv6');

/** An address the gateway must never connect to for a file (anything not plainly public). */
export function blockedAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family !== 6) return true;
  const mapped = /^::ffff:(?:0:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1], 'ipv4');
  if (/^::ffff:/i.test(ip)) return true;
  return blocked.check(ip, 'ipv6');
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;
type LookupFn = (hostname: string, options: dns.LookupOptions, callback: LookupCallback) => void;

/** A socket `lookup` that fails when any address the name resolves to is blocked (checked at connect time). */
export function guardedLookup(base: typeof dns.lookup = dns.lookup): LookupFn {
  return (hostname, options, callback) => {
    base(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      const list = addresses as dns.LookupAddress[];
      if (!list.length || list.some((a) => blockedAddress(a.address))) {
        const e = new Error(`${hostname} resolves to an address that is not public`) as NodeJS.ErrnoException;
        e.code = 'EBLOCKEDADDRESS';
        return callback(e, '', 0);
      }
      if (options.all) callback(null, list);
      else callback(null, list[0].address, list[0].family);
    });
  };
}

// ── Download ──

type RequestFn = (url: URL, options: RequestOptions, cb: (res: IncomingMessage) => void) => ClientRequest;
export interface DownloadDeps {
  request: RequestFn;
  lookup: LookupFn;
}
const defaultDeps = (): DownloadDeps => ({ request: (url, o, cb) => https.request(url, o, cb), lookup: guardedLookup() });

/** GET one file within the guards. Never throws. */
export async function downloadFile(raw: unknown, opts: FileOptions & { maxBytes: number }, deps: DownloadDeps = defaultDeps()): Promise<Downloaded> {
  const deadline = Date.now() + (opts.timeoutMs ?? FILE_TIMEOUT_MS);
  let next: unknown = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const c = checkFileUrl(next, opts.hosts);
    if (!c.ok) return c;
    const left = deadline - Date.now();
    if (left <= 0) return { ok: false, reason: 'the file took too long to download' };
    const r = await getOnce(c.url, opts.maxBytes, left, deps);
    if ('location' in r) {
      try {
        next = new URL(r.location, c.url).toString();
      } catch {
        return { ok: false, reason: 'the file host sent a bad redirect' };
      }
      continue;
    }
    return r;
  }
  return { ok: false, reason: 'too many redirects' };
}

function getOnce(url: URL, maxBytes: number, timeoutMs: number, deps: DownloadDeps): Promise<Downloaded | { location: string }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: Downloaded | { location: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    let req: ClientRequest;
    const timer = setTimeout(() => {
      finish({ ok: false, reason: 'the file took too long to download' });
      req?.destroy();
    }, timeoutMs);
    try {
      req = deps.request(url, { method: 'GET', lookup: deps.lookup as never, agent: false, headers: { accept: '*/*', 'user-agent': 'Notivelo-MCP-Gateway' } }, (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return finish({ location: res.headers.location });
        }
        if (status !== 200) {
          res.resume();
          return finish({ ok: false, reason: `the file host answered ${status}` + (status === 403 || status === 404 || status === 410 ? ' (the link may have expired; ask the user to attach the file again)' : '') });
        }
        const len = Number(res.headers['content-length']);
        if (Number.isFinite(len) && len > maxBytes) {
          res.destroy();
          return finish({ ok: false, reason: `the file is larger than ${mb(maxBytes)}` });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            finish({ ok: false, reason: `the file is larger than ${mb(maxBytes)}` });
          } else chunks.push(chunk);
        });
        res.on('end', () => finish({ ok: true, bytes: Buffer.concat(chunks), mimeType: typeof res.headers['content-type'] === 'string' ? res.headers['content-type'] : null }));
        res.on('error', () => finish({ ok: false, reason: 'the download was interrupted' }));
      });
    } catch {
      return finish({ ok: false, reason: 'the file could not be downloaded' });
    }
    req.on('error', (e: NodeJS.ErrnoException) => finish({ ok: false, reason: e.code === 'EBLOCKEDADDRESS' ? 'the file host is not a public address' : 'the file could not be downloaded' }));
    req.end();
  });
}

const mb = (n: number) => `${Math.round((n / (1024 * 1024)) * 10) / 10} MiB`;

// ── Tool arguments ──

/** The top-level arguments a tool takes files in (its `_meta["openai/fileParams"]`). */
export function fileParamsOf(tool: Tool): string[] {
  const v = (tool._meta as Record<string, unknown> | undefined)?.[FILE_PARAMS_META];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [];
}

type Fetcher = (url: unknown, opts: FileOptions) => Promise<Downloaded>;
let fetcher: Fetcher = (url, opts) => downloadFile(url, opts);
/** Tests: replace the downloader (undefined = the real one). */
export function setFileFetcher(f: Fetcher | undefined) {
  fetcher = f ?? ((url, opts) => downloadFile(url, opts));
}

const isFileRef = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { download_url?: unknown }).download_url === 'string';

/**
 * The arguments with every file reference in the tool's file params downloaded and added as `content_base64`, or why
 * not (a message for the model). Arguments the tool doesn't list as file params, and file params without a
 * download_url (e.g. a client that sends content_base64 itself), pass through unchanged.
 */
export async function resolveFileArgs(
  tool: Tool,
  args: Record<string, unknown>,
  opts: FileOptions,
): Promise<{ ok: true; args: Record<string, unknown>; files: number; bytes: number } | { ok: false; message: string }> {
  const params = fileParamsOf(tool);
  if (!params.length) return { ok: true, args, files: 0, bytes: 0 };
  const out: Record<string, unknown> = { ...args };
  let total = 0;
  let files = 0;
  const one = async (ref: Record<string, unknown>): Promise<Record<string, unknown> | string> => {
    const left = opts.maxBytes - total;
    if (left <= 0) return `the attached files are larger than ${mb(opts.maxBytes)} together`;
    const r = await fetcher(ref.download_url, { ...opts, maxBytes: left });
    if (!r.ok) {
      let host = '';
      try {
        host = new URL(String(ref.download_url)).hostname;
      } catch {
        /* not a URL */
      }
      log.warn('mcp gateway file refused', { tool: tool.name, host, reason: r.reason });
      return r.reason;
    }
    total += r.bytes.length;
    files++;
    const { content_base64: _ignored, ...rest } = ref;
    return { ...rest, ...(typeof ref.mime_type !== 'string' && r.mimeType ? { mime_type: r.mimeType.split(';')[0].trim() } : {}), content_base64: r.bytes.toString('base64') };
  };
  for (const p of params) {
    const v = args[p];
    if (isFileRef(v)) {
      const r = await one(v);
      if (typeof r === 'string') return { ok: false, message: `Couldn't get the attached file (${p}): ${r}.` };
      out[p] = r;
    } else if (Array.isArray(v) && v.some(isFileRef)) {
      const list: unknown[] = [];
      for (const item of v) {
        if (!isFileRef(item)) {
          list.push(item);
          continue;
        }
        const r = await one(item);
        if (typeof r === 'string') return { ok: false, message: `Couldn't get the attached file (${p}): ${r}.` };
        list.push(r);
      }
      out[p] = list;
    }
  }
  return { ok: true, args: out, files, bytes: total };
}
