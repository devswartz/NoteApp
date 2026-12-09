// Worker thread for the synchronous Postgres connection (server/platform/db/pg/compat.ts). Plain JavaScript so it
// runs without a TypeScript loader. One `pg` Client, one connection: every statement of the app runs on it in order,
// the same single-writer model as better-sqlite3.
//
// Protocol: the main thread posts { sql, params, mode, name } on `port` and blocks on `flag` (Atomics.wait). We run
// the query, post the result back, then set the flag and notify. `mode`:
//   'query'  one statement (extended protocol, parameters bound; `name` = a prepared statement kept on the server)
//   'simple' a script of statements, no parameters (simple protocol)
//   'wrap'   one statement inside the open transaction, guarded by a savepoint so that a failure leaves the
//            transaction usable (better-sqlite3: a failed statement doesn't abort the transaction it is in).
//            SAVEPOINT, the statement (values inlined as quoted literals) and RELEASE go in one round trip.
//   'close'  end the connection
import fs from 'node:fs';
import { workerData } from 'node:worker_threads';
import pg from 'pg';

const { port, flag, connectionString, searchPath, statementTimeoutMs, applicationName } = workerData ?? {};
const signal = flag ? new Int32Array(flag) : null;

// Values come back as better-sqlite3 returns them: integers as numbers, booleans as 1/0, dates and JSON as text.
const types = {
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

let client = null;
let connecting = null;

async function connect() {
  const c = new pg.Client({ ...connectionConfig(connectionString), types, application_name: applicationName || 'notivelo' });
  c.on('error', () => {
    // A dropped connection: the next query reconnects.
    if (client === c) client = null;
  });
  await c.connect();
  if (searchPath) await c.query(`SET search_path TO ${searchPath}`);
  if (statementTimeoutMs) await c.query(`SET statement_timeout = ${Number(statementTimeoutMs)}`);
  await c.query('SET standard_conforming_strings = on');
  client = c;
}

async function getClient() {
  if (client) return client;
  if (!connecting) connecting = connect().finally(() => (connecting = null));
  await connecting;
  return client;
}

function errorOf(e) {
  return {
    message: e?.message ?? String(e),
    code: e?.code,
    detail: e?.detail,
    constraint: e?.constraint,
    table: e?.table,
    column: e?.column,
    hint: e?.hint,
    position: e?.position,
  };
}

const toResult = (r) => ({ rows: r?.rows ?? [], fields: (r?.fields ?? []).map((f) => f.name), rowCount: r?.rowCount ?? 0, command: r?.command });

const NUL = String.fromCharCode(0);

// A value as a SQL literal of unknown type (quoted, like a bound parameter), for the one-round-trip savepoint path.
function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (v instanceof Uint8Array) return "'\\x" + Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex') + "'::bytea";
  const s = typeof v === 'string' ? v : String(v);
  if (s.includes(NUL)) throw Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), { code: '22021' });
  return "'" + s.replaceAll("'", "''") + "'";
}

// Replace $n with literals, outside string literals, quoted names and comments.
function inline(sql, params) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    let end = -1;
    if (ch === '-' && sql[i + 1] === '-') {
      end = sql.indexOf(String.fromCharCode(10), i);
      if (end < 0) end = sql.length;
    } else if (ch === '/' && sql[i + 1] === '*') {
      end = sql.indexOf('*/', i + 2);
      end = end < 0 ? sql.length : end + 2;
    } else if (ch === "'" || ch === '"') {
      end = i + 1;
      for (;;) {
        const j = sql.indexOf(ch, end);
        if (j < 0) {
          end = sql.length;
          break;
        }
        if (sql[j + 1] === ch) {
          end = j + 2;
          continue;
        }
        end = j + 1;
        break;
      }
    } else if (ch === '$' && /[0-9]/.test(sql[i + 1] ?? '')) {
      let j = i + 1;
      while (/[0-9]/.test(sql[j] ?? '')) j++;
      out += literal(params[Number(sql.slice(i + 1, j)) - 1]);
      i = j;
      continue;
    }
    if (end >= 0) {
      out += sql.slice(i, end);
      i = end;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

let sp = 0;
async function handle(req) {
  const c = await getClient();
  if (req.mode === 'simple') {
    const r = await c.query(req.sql);
    return toResult(Array.isArray(r) ? r[r.length - 1] : r);
  }
  if (req.mode === 'wrap') {
    const name = `nv_stmt_${++sp}`;
    const nl = String.fromCharCode(10);
    try {
      const r = await c.query(`SAVEPOINT ${name};${nl}${inline(req.sql, req.params ?? [])}${nl};RELEASE SAVEPOINT ${name}`);
      return toResult(Array.isArray(r) ? r[1] : r);
    } catch (e) {
      try {
        await c.query(`ROLLBACK TO SAVEPOINT ${name}; RELEASE SAVEPOINT ${name}`);
      } catch {
        // The connection is gone; the error below is what matters.
      }
      throw e;
    }
  }
  const r = await c.query(req.name ? { name: req.name, text: req.sql, values: req.params } : { text: req.sql, values: req.params });
  return toResult(r);
}

if (port) {
  port.on('message', async (req) => {
    let msg;
    try {
      if (req.mode === 'close') {
        if (client) await client.end().catch(() => {});
        client = null;
        msg = { ok: true, result: { rows: [], fields: [], rowCount: 0 } };
      } else {
        msg = { ok: true, result: await handle(req) };
      }
    } catch (e) {
      msg = { ok: false, error: errorOf(e) };
    }
    msg.id = req.id;
    port.postMessage(msg);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  });
}
