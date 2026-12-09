// New ids are UUIDv7 (RFC 9562): 48-bit Unix milliseconds, then random bits, so ids sort roughly by creation time
// and index well. Existing ids are UUIDv4 and stay valid: nothing may assume an id's version (validators accept any
// UUID). Ids are not secrets: tokens and share links use crypto.randomBytes, never these.
// Used by the server (server/db.ts newId) and by the web app where it mints ids offline (tasks). The Rust core makes
// the same format in nv-core `new_task_id` (rewrite/native).

let lastMs = 0;
let seq = 0;

/** A new UUIDv7, lower case, e.g. 019af3c2-5e1b-7c4d-9a2b-3f6e8d1c0b7a. */
export function uuidv7(nowMs: number = Date.now()): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  // Monotonic within this process: in the same millisecond (or if the clock steps back), count up in the 12-bit
  // rand_a field (RFC 9562 method 1) from a random start, moving to the next millisecond when it runs out.
  let ms = Math.max(nowMs, lastMs);
  if (ms === lastMs) {
    seq++;
    if (seq > 0xfff) {
      ms++;
      seq = b[6] & 0x07;
    }
  } else {
    seq = ((b[6] & 0x07) << 8) | b[7]; // start in the lower half so there is room to count up
  }
  lastMs = ms;
  b[0] = Math.floor(ms / 2 ** 40) & 0xff;
  b[1] = Math.floor(ms / 2 ** 32) & 0xff;
  b[2] = (ms >>> 24) & 0xff;
  b[3] = (ms >>> 16) & 0xff;
  b[4] = (ms >>> 8) & 0xff;
  b[5] = ms & 0xff;
  b[6] = 0x70 | ((seq >>> 8) & 0x0f);
  b[7] = seq & 0xff;
  b[8] = (b[8] & 0x3f) | 0x80; // variant 10
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Any UUID (v4 from before, v7 now, or another version), as the API accepts ids from clients. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
