// Calls to a Suite app's /mcp over the LAN (docs/design/mcp-gateway.md §Proxy): stateless Streamable HTTP, one
// JSON-RPC request per POST, the user's access token for that app as the bearer, and X-Trace-Id so the app's audit
// line matches ours. The app may answer application/json or text/event-stream.

export interface AppReply {
  /** HTTP status; 0 = no answer (network error or timeout). */
  status: number;
  /** The JSON-RPC response with our id (null when there was none). */
  message: { result?: unknown; error?: { code?: number; message?: string } } | null;
  /** Retry-After seconds on a 429. */
  retryAfter?: number;
  /** WWW-Authenticate on a 401/403 (insufficient_scope tells a read-only grant apart). */
  wwwAuthenticate?: string;
}

const TIMEOUT_MS = 30_000;
const MAX_BYTES = 8 * 1024 * 1024;

/** The JSON-RPC message with id `id` in an SSE body (`data:` lines, events split by a blank line). */
export function messageFromSse(text: string, id: number): AppReply['message'] {
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    try {
      const m = JSON.parse(data) as { id?: unknown };
      if (m && m.id === id) return m as AppReply['message'];
    } catch {
      /* not JSON: skip */
    }
  }
  return null;
}

let seq = 0;

/** One JSON-RPC request to an app's /mcp. Never throws. */
export async function callApp(url: string, token: string, method: string, params: unknown, traceId: string, timeoutMs = TIMEOUT_MS): Promise<AppReply> {
  const id = ++seq;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-trace-id': traceId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
  } catch {
    return { status: 0, message: null };
  }
  const out: AppReply = { status: res.status, message: null };
  const wa = res.headers.get('www-authenticate');
  if (wa) out.wwwAuthenticate = wa;
  const ra = Number(res.headers.get('retry-after'));
  if (Number.isFinite(ra) && ra > 0) out.retryAfter = Math.ceil(ra);
  let text: string;
  try {
    const len = Number(res.headers.get('content-length'));
    if (len > MAX_BYTES) {
      await res.body?.cancel();
      return { ...out, status: 502 };
    }
    text = await res.text();
    if (text.length > MAX_BYTES) return { ...out, status: 502 };
  } catch {
    return { status: 0, message: null };
  }
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  if (type.includes('text/event-stream')) out.message = messageFromSse(text, id);
  else {
    try {
      const m = JSON.parse(text) as unknown;
      const one = Array.isArray(m) ? m.find((x) => (x as { id?: unknown })?.id === id) : m;
      if (one && typeof one === 'object') out.message = one as AppReply['message'];
    } catch {
      /* not JSON */
    }
  }
  return out;
}
