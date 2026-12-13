#!/usr/bin/env node
// Generate Notivelo's ES256 key pair for the core service client `notivelo-core` (private_key_jwt,
// docs/design/core-org-authority.md "Ops"; Church Platform core-service-tokens-contract §2, §3, §7).
//
//   node scripts/core-key-gen.mjs <private-key-path> [--kid notivelo-core-2026-12] [--force]
//   node scripts/core-key-gen.mjs <private-key-path> --print-public [--kid notivelo-core-2026-12]
//
// Writes the PRIVATE key (PKCS#8 PEM, P-256) to <private-key-path> with mode 0600 and refuses to overwrite an existing
// file unless --force is given. Prints ONLY the PUBLIC JWK (kty, crv, x, y, kid, alg, use) on stdout: that goes to the
// core's clients.json `appKeys` (UPB). The private key is never printed or logged. --print-public prints the public JWK
// of an existing key file again (nothing is written).
//
// The server reads the key from CORE_SERVICE_KEY_FILE (default /etc/notivelo/notivelo-core.key) and signs its client
// assertions with header kid = CORE_SERVICE_KEY_ID (default notivelo-core-2026-12): use the same kid here.
// A new key always gets a new kid (contract §7): never re-point a kid to other key material.
// Needs only Node.js (>= 16); no packages.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_KID = 'notivelo-core-2026-12';

function usage(msg) {
  if (msg) process.stderr.write(`core-key-gen: ${msg}\n`);
  process.stderr.write('usage: node scripts/core-key-gen.mjs <private-key-path> [--kid <kid>] [--force] [--print-public]\n');
  process.exit(2);
}

const args = process.argv.slice(2);
let file = null;
let kid = DEFAULT_KID;
let force = false;
let printOnly = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--kid') kid = args[++i] ?? usage('--kid needs a value');
  else if (a === '--force') force = true;
  else if (a === '--print-public') printOnly = true;
  else if (a === '-h' || a === '--help') usage();
  else if (a.startsWith('-')) usage(`unknown option ${a}`);
  else if (file) usage('only one key path');
  else file = a;
}
if (!file) usage('the private key path is required');
if (!/^[A-Za-z0-9._-]{1,100}$/.test(kid)) usage('kid must be 1-100 characters of A-Z a-z 0-9 . _ -');

/** The public JWK of a P-256 key, with only the public members. */
function publicJwk(key) {
  const j = crypto.createPublicKey(key).export({ format: 'jwk' });
  if (j.kty !== 'EC' || j.crv !== 'P-256') throw new Error('the key is not an EC P-256 key');
  return { kty: 'EC', crv: 'P-256', x: j.x, y: j.y, kid, alg: 'ES256', use: 'sig' };
}

if (printOnly) {
  let pem;
  try {
    pem = fs.readFileSync(file, 'utf8');
  } catch (err) {
    usage(`cannot read ${file} (${err.code ?? 'error'})`);
  }
  process.stdout.write(`${JSON.stringify(publicJwk(crypto.createPrivateKey(pem)), null, 2)}\n`);
  process.exit(0);
}

const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = privateKey.export({ format: 'pem', type: 'pkcs8' });
fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 });
let fd;
try {
  // 'wx': fail if it exists (never replace a key by accident); 'w' with --force.
  fd = fs.openSync(file, force ? 'w' : 'wx', 0o600);
} catch (err) {
  if (err.code === 'EEXIST') usage(`${file} exists; use --force to replace it (a new key needs a new --kid)`);
  usage(`cannot write ${file} (${err.code ?? 'error'})`);
}
fs.writeSync(fd, pem);
fs.closeSync(fd);
fs.chmodSync(file, 0o600); // also when --force replaced a file with other permissions
process.stdout.write(`${JSON.stringify(publicJwk(privateKey), null, 2)}\n`);
process.stderr.write(`core-key-gen: private key written to ${file} (0600). Give the app user read access (e.g. chown 1000:1000) and send only the JWK above to UPB.\n`);
