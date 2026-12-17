// Connection settings shared by the synchronous connection's worker (worker.mjs) and the asynchronous read pool
// (compat.ts, PgCompatDatabase.readAsync): the same TLS handling, value parsing and session settings, so a row reads
// the same on both. Plain JavaScript: the worker runs without a TypeScript loader.
import fs from 'node:fs';
import pg from 'pg';

// Values come back as better-sqlite3 returns them: integers as numbers, booleans as 1/0, dates and JSON as text.
export const types = {
  getTypeParser(oid, format) {
    switch (oid) {
      case 20: // int8
      case 1700: // numeric
        return (v) => (v === null ? null : Number(v));
      case 16: // bool
        return (v) => (v === null ? null : v === 't' || v === 'true' ? 1 : 0);
      case 1082: // date
      case 1114: // timestamp
      case 1184: // timestamptz
      case 114: // json
      case 3802: // jsonb
        return (v) => v;
      default:
        return pg.types.getTypeParser(oid, format);
    }
  },
};

/**
 * TLS from the URL, explicitly: sslmode=verify-full (or verify-ca) with sslrootcert=<file> → verify the server
 * certificate against that CA (and, for verify-full, the host name); sslmode=require → encrypted, not verified
 * (libpq's meaning); disable / absent → no TLS. The ssl* parameters are taken out of the URL so node-postgres's
 * own parsing of them (which differs from libpq's between versions) doesn't apply.
 */
export function connectionConfig(urlText) {
  const url = new URL(urlText);
  const mode = url.searchParams.get('sslmode');
  const rootcert = url.searchParams.get('sslrootcert');
  for (const k of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'ssl', 'uselibpqcompat']) url.searchParams.delete(k);
  let ssl = false;
  if (mode === 'verify-full' || mode === 'verify-ca') {
    ssl = { rejectUnauthorized: true };
    if (rootcert) ssl.ca = fs.readFileSync(rootcert, 'utf8');
    // verify-ca: the chain is checked, the host name isn't.
    if (mode === 'verify-ca') ssl.checkServerIdentity = () => undefined;
  } else if (mode === 'require' || mode === 'prefer' || mode === 'allow') {
    ssl = rootcert
      ? { rejectUnauthorized: true, ca: fs.readFileSync(rootcert, 'utf8'), checkServerIdentity: () => undefined }
      : { rejectUnauthorized: false };
  }
  return { connectionString: url.toString(), ssl };
}

/** The session settings every connection gets once connected (in order). */
export function sessionSetup({ searchPath, statementTimeoutMs, readOnly } = {}) {
  const out = [];
  if (searchPath) out.push(`SET search_path TO ${searchPath}`);
  if (statementTimeoutMs) out.push(`SET statement_timeout = ${Number(statementTimeoutMs)}`);
  out.push('SET standard_conforming_strings = on');
  // The read pool: Postgres itself refuses any write sent there.
  if (readOnly) out.push('SET default_transaction_read_only = on');
  return out;
}
