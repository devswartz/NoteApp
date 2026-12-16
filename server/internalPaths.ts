// /x/<app>/internal/* must never be reachable through the public host.
//
// The suite apps serve LAN-only endpoints under /x/<app>/internal/ (e.g. /internal/mcp). In production the Cloudflare
// tunnel routes /x/<app>/* by path to each app's BFF, so a request normally never reaches this server; the tunnel's
// ingress rules and the BFFs' own LAN-only listeners are the first line (docs/combined-app/suite-packages.md). This
// is the host's line: any request this server sees whose path, once normalised the way a back end might read it,
// lies under /x/<app>/internal is answered 404 here and never handed on (not to a route, a proxy or the SPA shell).
//
// Normalising defeats the usual tricks: percent-encoding (also double-encoded, %2f, %5c, %u…), backslashes, `//`,
// `.` and `..` segments, `;params` on a segment, trailing dots or spaces, NUL bytes, and upper case.

import type { NextFunction, Request, Response } from 'express';

const MAX_DECODE_ROUNDS = 6;

/** Decode %XX (and IIS-style %uXXXX) without ever throwing on malformed sequences; repeat until stable. */
function decodeAll(s: string): string {
  for (let i = 0; i < MAX_DECODE_ROUNDS; i++) {
    const next = s
      .replace(/%u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    if (next === s) return s;
    s = next;
  }
  return s;
}

/** The request target's path only: no query or fragment, no scheme://authority for absolute-form targets. */
function rawPath(target: string): string {
  let p = target;
  const abs = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(p);
  if (abs) p = p.slice(abs[0].length);
  const cut = p.search(/[?#]/);
  return cut === -1 ? p : p.slice(0, cut);
}

/**
 * The path segments a lenient back end could take `target` to mean: fully decoded, `\` as `/`, empty and `.`
 * segments dropped, `..` resolved (never above the root), `;params` and trailing dots/spaces cut, lower case.
 */
export function normalisedSegments(target: string): string[] {
  const decoded = decodeAll(rawPath(target)).replace(/\0/g, '').replace(/\\/g, '/').toLowerCase();
  const out: string[] = [];
  for (const raw of decoded.split('/')) {
    const base = raw.split(';')[0];
    const seg = base === '.' || base === '..' ? base : base.replace(/[.\s]+$/, '');
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out;
}

/** Whether a request target lies under /x/<app>/internal (any app, any spelling of the path). */
export function isSuiteInternalPath(target: string): boolean {
  const s = normalisedSegments(target);
  return s.length >= 3 && s[0] === 'x' && s[2] === 'internal';
}

/** Express middleware: 404 for /x/<app>/internal/*, before anything else can handle or forward it. */
export function refuseSuiteInternal(req: Request, res: Response, next: NextFunction): void {
  if (!isSuiteInternalPath(req.originalUrl || req.url || '/')) return next();
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).type('text/plain').end('Not found');
}
