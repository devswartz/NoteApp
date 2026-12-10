// The app's FTS5 query text, shared by the search route, the MCP tools and the Postgres cutover verifier
// (scripts/pg-cutover/search-parity.ts). Pure: no database here.

/** Turn user input into a safe FTS5 query: every term quoted and prefix-matched, ANDed together. */
export function ftsQuery(q: string): string {
  return q
    .split(/\s+/)
    // A NUL ends the quoted string early ("unterminated string"), which was a 500.
    .map((t) => t.replace(/["«»\u0000]/g, '').trim())
    .filter(Boolean)
    .slice(0, 12)
    .map((t) => `"${t}"*`)
    .join(' ');
}
