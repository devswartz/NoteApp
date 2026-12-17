// Uploaded-file storage end to end over HTTP (server/storage/files.ts, server/routes/files.ts; docs/design/file-storage.md):
// upload, download, delete and dedup on the default disk store; refcounts and per-user usage; the presigned upload
// (presign → PUT → commit) through the disk store's signed URLs; files from before migration 042; the migration script's
// core; and the S3 path (redirect to a presigned GET, direct upload) against the mock S3.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { settled, storedPath } from './helpers/storage.ts';
import { startMockS3, type MockS3 } from './helpers/mockS3.ts';

let app: TestApp;
let alice: TestUser, bob: TestUser;
let db: typeof import('../server/db.ts').db;
let storage: typeof import('../server/storage/files.ts');
let objectStore: typeof import('../server/storage/objectStore.ts');
let mock: MockS3;

before(async () => {
  app = await startTestApp();
  [alice, bob] = await Promise.all([app.signUp('StoreAlice'), app.signUp('StoreBob')]);
  ({ db } = await import('../server/db.ts'));
  storage = await import('../server/storage/files.ts');
  objectStore = await import('../server/storage/objectStore.ts');
  mock = await startMockS3();
});
after(async () => {
  storage.setFileStorage(null);
  await mock.close();
  await app.close();
});

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const unique = (label = 'f') => Buffer.from(`${label} ${crypto.randomUUID()}`);

async function upload(who: TestUser, ws: string, body: Buffer, name = 'note.txt', query = '') {
  const r = await fetch(`${app.origin}/api/workspaces/${ws}/files${query}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${who.token}`, 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) },
    body: new Uint8Array(body),
  });
  const text = await r.text();
  return { status: r.status, data: (text ? JSON.parse(text) : null) as { id: string; url: string; name: string; size: number } };
}

const fileRow = (id: string) => db.prepare('SELECT * FROM files WHERE id = ?').get(id) as { sha256: string | null; size: number; created_by: string } | undefined;
const blob = (h: string) => db.prepare('SELECT refs, size FROM file_blobs WHERE sha256 = ?').get(h) as { refs: number; size: number } | undefined;
const usage = (userId: string) => (db.prepare('SELECT bytes, files FROM file_usage WHERE user_id = ?').get(userId) as { bytes: number; files: number } | undefined) ?? { bytes: 0, files: 0 };
const newWorkspace = async (who: TestUser, name: string) => (await app.call('POST', '/workspaces', who.token, { name })).data.id as string;

test('upload, download and delete on the disk store', async () => {
  const ws = await newWorkspace(alice, 'Store A');
  const body = unique('hello');
  const before = usage(alice.user.id);
  const up = await upload(alice, ws, body);
  assert.equal(up.status, 200);
  assert.equal(up.data.size, body.length);
  const row = fileRow(up.data.id)!;
  assert.equal(row.sha256, sha(body), 'the row names its content');
  assert.deepEqual(blob(row.sha256!), { refs: 1, size: body.length });
  assert.deepEqual(usage(alice.user.id), { bytes: before.bytes + body.length, files: before.files + 1 });
  const file = await storedPath(up.data.id);
  assert.ok(file.split(path.sep).join('/').endsWith(`/notivelo/sha256/${sha(body).slice(0, 2)}/${sha(body)}`), 'content-addressed under the prefix');
  assert.ok(fs.readFileSync(file).equals(body));

  const got = await app.fetchFile(up.data.url, alice);
  assert.equal(got.status, 200);
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(body));
  assert.equal((await app.fetchFile(up.data.url, bob)).status, 403, 'auth checks are kept');
  assert.equal((await app.fetchFile(up.data.url)).status, 401);

  assert.equal((await app.call('DELETE', `/workspaces/${ws}`, alice.token)).status, 200);
  await settled();
  assert.equal(fileRow(up.data.id), undefined);
  assert.equal(blob(sha(body)), undefined, 'the blob row goes');
  assert.ok(!fs.existsSync(file), 'and so does the object');
  assert.deepEqual(usage(alice.user.id), before, 'usage drops back');
});

test('dedup: identical bytes are stored once, counted for each uploader, deleted with the last reference', async () => {
  const wa = await newWorkspace(alice, 'Dedup A');
  const wb = await newWorkspace(bob, 'Dedup B');
  const body = unique('same');
  const [ua, ub] = [usage(alice.user.id), usage(bob.user.id)];
  const a = await upload(alice, wa, body, 'a.txt');
  const b = await upload(bob, wb, body, 'b.txt');
  const a2 = await upload(alice, wa, body, 'again.txt');
  assert.ok([a, b, a2].every((r) => r.status === 200));
  assert.equal(new Set([a.data.id, b.data.id, a2.data.id]).size, 3, 'separate files rows');
  assert.deepEqual(blob(sha(body)), { refs: 3, size: body.length }, 'one blob, three references');
  const file = await storedPath(a.data.id);
  assert.equal(await storedPath(b.data.id), file, 'one object');
  // Metering: each upload counts in full, whoever else has the same bytes (no signal that someone does).
  assert.deepEqual(usage(alice.user.id), { bytes: ua.bytes + 2 * body.length, files: ua.files + 2 });
  assert.deepEqual(usage(bob.user.id), { bytes: ub.bytes + body.length, files: ub.files + 1 });
  // Each row keeps its own access rules.
  assert.equal((await app.fetchFile(a.data.url, bob)).status, 403);
  assert.equal((await app.fetchFile(b.data.url, bob)).status, 200);

  assert.equal((await app.call('DELETE', `/workspaces/${wa}`, alice.token)).status, 200);
  await settled();
  assert.deepEqual(blob(sha(body)), { refs: 1, size: body.length });
  assert.ok(fs.existsSync(file), 'kept while Bob still has it');
  assert.ok(Buffer.from(await (await app.fetchFile(b.data.url, bob)).arrayBuffer()).equals(body));
  assert.deepEqual(usage(alice.user.id), ua);

  assert.equal((await app.call('DELETE', `/workspaces/${wb}`, bob.token)).status, 200);
  await settled();
  assert.equal(blob(sha(body)), undefined);
  assert.ok(!fs.existsSync(file), 'gone with the last reference');
});

test('presigned upload through the disk store: presign → PUT → commit', async () => {
  const ws = await newWorkspace(alice, 'Direct');
  const info = await app.call('GET', '/files/storage', alice.token);
  assert.deepEqual(info.data, { provider: 'local', direct: false, maxBytes: 25 * 1024 * 1024 });

  const body = unique('direct');
  const p = await app.call('POST', `/workspaces/${ws}/files/presign`, alice.token, { name: 'direct.txt', size: body.length, sha256: sha(body) });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.ok(p.data.upload.url.startsWith('/api/storage/local/notivelo/uploads/'));
  // Committing before the bytes are there.
  assert.equal((await app.call('POST', '/files/commit', alice.token, { commitToken: p.data.commitToken })).status, 409);
  // Wrong bytes are refused by the signed PUT itself; the right ones accepted.
  const putUrl = app.origin + p.data.upload.url;
  assert.equal((await fetch(putUrl, { method: 'PUT', body: unique(), headers: p.data.upload.headers })).status, 400);
  assert.equal((await fetch(putUrl, { method: 'PUT', body })).status, 403, 'the checksum header is required');
  assert.equal((await fetch(putUrl, { method: 'PUT', body, headers: p.data.upload.headers })).status, 200);
  // Someone else's commit, a forged token.
  assert.equal((await app.call('POST', '/files/commit', bob.token, { commitToken: p.data.commitToken })).status, 400);
  // Forged: the last hex digit of the tag changed. (Setting the last two to '00' left 1 token in 256 unchanged, and then
  // the "forged" commit was accepted: a flake on 2026-12-17.)
  const forged = p.data.commitToken.slice(0, -1) + (p.data.commitToken.endsWith('0') ? '1' : '0');
  assert.notEqual(forged, p.data.commitToken);
  assert.equal((await app.call('POST', '/files/commit', alice.token, { commitToken: forged })).status, 400);

  const c = await app.call('POST', '/files/commit', alice.token, { commitToken: p.data.commitToken });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(c.data.id, p.data.uploadId);
  assert.equal(c.data.size, body.length);
  assert.equal(fileRow(c.data.id)!.sha256, sha(body));
  assert.equal(blob(sha(body))!.refs, 1);
  assert.ok(Buffer.from(await (await app.fetchFile(c.data.url, alice)).arrayBuffer()).equals(body));
  const disk = storage.fileStorage().store as InstanceType<typeof objectStore.DiskStore>;
  assert.equal(await disk.head(storage.stagingKey(p.data.uploadId)), null, 'staging is cleared');
  // A retried commit gives the same answer, and no second row.
  const again = await app.call('POST', '/files/commit', alice.token, { commitToken: p.data.commitToken });
  assert.deepEqual(again.data, c.data);
  assert.equal(blob(sha(body))!.refs, 1);
});

test('presign: validation and permissions; commit: the server re-checks size and SHA-256', async () => {
  const ws = await newWorkspace(alice, 'Direct checks');
  const presign = (who: TestUser, b: object) => app.call('POST', `/workspaces/${ws}/files/presign`, who.token, b);
  const h = sha('x');
  assert.equal((await presign(alice, { name: 'a', size: 0, sha256: h })).status, 400);
  assert.equal((await presign(alice, { name: 'a', size: 1, sha256: 'nothex' })).status, 400);
  assert.equal((await presign(alice, { name: 'a', size: 26 * 1024 * 1024, sha256: h })).status, 413);
  assert.equal((await presign(bob, { name: 'a', size: 1, sha256: h })).status, 404, 'not a member');
  await app.call('POST', `/workspaces/${ws}/members`, alice.token, { email: bob.user.email, role: 'viewer' });
  assert.equal((await presign(bob, { name: 'a', size: 1, sha256: h })).status, 403, 'viewers can’t upload');

  // Bytes that differ from what was presigned (a backend that didn't check): 422, and staging is removed.
  const body = unique('claimed');
  const p = await presign(alice, { name: 'x.txt', size: body.length, sha256: sha(body) });
  const disk = storage.fileStorage().store as InstanceType<typeof objectStore.DiskStore>;
  await disk.put(storage.stagingKey(p.data.uploadId), unique('swapped'));
  assert.equal((await app.call('POST', '/files/commit', alice.token, { commitToken: p.data.commitToken })).status, 422);
  assert.equal(await disk.head(storage.stagingKey(p.data.uploadId)), null);
  assert.equal(fileRow(p.data.uploadId), undefined);
});

test('files from before migration 042 are still served, and the migration moves them into the store', async () => {
  const ws = await newWorkspace(alice, 'Legacy');
  const body = unique('legacy');
  const id = crypto.randomBytes(16).toString('hex');
  db.prepare("INSERT INTO files (id, workspace_id, page_id, name, ext, mime, size, created_by, created_at) VALUES (?, ?, NULL, 'old.txt', '.txt', 'text/plain', ?, ?, ?)").run(
    id,
    ws,
    body.length,
    alice.user.id,
    new Date().toISOString(),
  );
  const legacy = storage.legacyPath({ id, ext: '.txt' });
  fs.writeFileSync(legacy, body);
  const missing = crypto.randomBytes(16).toString('hex');
  db.prepare("INSERT INTO files (id, workspace_id, page_id, name, ext, mime, size, created_by, created_at) VALUES (?, ?, NULL, 'gone.txt', '.txt', 'text/plain', 3, ?, ?)").run(
    missing,
    ws,
    alice.user.id,
    new Date().toISOString(),
  );
  assert.ok(Buffer.from(await (await app.fetchFile(`/uploads/${id}.txt`, alice)).arrayBuffer()).equals(body), 'served from the legacy path');

  const { migrateLegacyFiles } = await import('../server/storage/migrate.ts');
  const dry = await migrateLegacyFiles({ dryRun: true, verify: false });
  assert.ok(dry.migrated >= 1 && dry.missing.includes(missing));
  assert.equal(fileRow(id)!.sha256, null, 'a dry run changes nothing');
  assert.equal(blob(sha(body)), undefined);

  const run = await migrateLegacyFiles();
  assert.ok(run.migrated >= 1);
  assert.ok(run.missing.includes(missing));
  assert.deepEqual(run.failed, []);
  assert.deepEqual(run.unverified, []);
  assert.equal(fileRow(id)!.sha256, sha(body));
  assert.equal(blob(sha(body))!.refs, 1);
  assert.ok(fs.existsSync(legacy), 'the source is left in place');
  assert.ok(fs.readFileSync(await storedPath(id)).equals(body));
  assert.ok(Buffer.from(await (await app.fetchFile(`/uploads/${id}.txt`, alice)).arrayBuffer()).equals(body), 'served from the store');

  const twice = await migrateLegacyFiles();
  assert.equal(twice.migrated, 0, 'idempotent');
  assert.equal(blob(sha(body))!.refs, 1);
  // The verify pass notices an object that went missing.
  fs.rmSync(await storedPath(id));
  assert.ok((await migrateLegacyFiles()).unverified.includes(id));
  db.prepare('DELETE FROM files WHERE id IN (?, ?)').run(id, missing);
});

test('S3/R2: uploads go to the bucket, downloads redirect to a short-lived presigned GET, direct uploads commit', async () => {
  const s3 = new objectStore.S3Store({ endpoint: mock.endpoint, bucket: mock.bucket, accessKeyId: mock.accessKeyId, secretAccessKey: mock.secretAccessKey, forcePathStyle: true });
  storage.setFileStorage({ store: s3, prefix: 'notivelo/', provider: 'r2' });
  try {
    const ws = await newWorkspace(alice, 'Bucket');
    const body = unique('to the bucket');
    const up = await upload(alice, ws, body, 'pic.png');
    assert.equal(up.status, 200);
    const key = `notivelo/sha256/${sha(body).slice(0, 2)}/${sha(body)}`;
    assert.ok(mock.objects.get(key)?.body.equals(body), 'stored in the bucket under the prefix');

    const r = await app.fetchFile(up.data.url, alice, { redirect: 'manual' });
    assert.equal(r.status, 302);
    const loc = new URL(r.headers.get('location')!);
    assert.equal(loc.origin, mock.endpoint);
    assert.ok(Number(loc.searchParams.get('X-Amz-Expires')) <= 300, 'short-lived');
    assert.equal(loc.searchParams.get('response-content-type'), 'image/png');
    assert.match(loc.searchParams.get('response-content-disposition') ?? '', /filename="pic.png"/);
    const got = await fetch(loc);
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(body));
    assert.equal((await app.fetchFile(up.data.url, bob, { redirect: 'manual' })).status, 403, 'no redirect without access');

    assert.deepEqual((await app.call('GET', '/files/storage', alice.token)).data.direct, true);
    const direct = unique('direct to the bucket');
    const p = await app.call('POST', `/workspaces/${ws}/files/presign`, alice.token, { name: 'd.txt', size: direct.length, sha256: sha(direct) });
    assert.ok(p.data.upload.url.startsWith(`${mock.endpoint}/${mock.bucket}/notivelo/uploads/`));
    assert.equal((await fetch(p.data.upload.url, { method: 'PUT', body: direct, headers: p.data.upload.headers })).status, 200);
    const c = await app.call('POST', '/files/commit', alice.token, { commitToken: p.data.commitToken });
    assert.equal(c.status, 200, JSON.stringify(c.data));
    assert.ok(mock.objects.has(`notivelo/sha256/${sha(direct).slice(0, 2)}/${sha(direct)}`));
    assert.ok(!mock.objects.has(`notivelo/uploads/${p.data.uploadId}`), 'staging removed');

    // A bucket that let other bytes through: the commit's own check refuses them.
    mock.skipChecksum = true;
    const claimed = unique('claimed');
    const p2 = await app.call('POST', `/workspaces/${ws}/files/presign`, alice.token, { name: 'e.txt', size: claimed.length, sha256: sha(claimed) });
    await fetch(p2.data.upload.url, { method: 'PUT', body: unique('swapped'), headers: p2.data.upload.headers });
    mock.skipChecksum = false;
    assert.equal((await app.call('POST', '/files/commit', alice.token, { commitToken: p2.data.commitToken })).status, 422);

    // Erasure: deleting the workspace deletes its objects from the bucket.
    assert.equal((await app.call('DELETE', `/workspaces/${ws}`, alice.token)).status, 200);
    await settled();
    assert.ok(!mock.objects.has(key));
    assert.ok(!mock.objects.has(`notivelo/sha256/${sha(direct).slice(0, 2)}/${sha(direct)}`));
  } finally {
    storage.setFileStorage(null);
  }
});
