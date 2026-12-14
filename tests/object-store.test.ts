// The object store backends (server/storage/objectStore.ts): the SigV4 signer against AWS's published examples, the
// disk store, and the S3 store against an in-process mock S3 (tests/helpers/mockS3.ts). docs/design/file-storage.md.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import {
  DiskStore,
  S3Store,
  contentKey,
  sha256Hex,
  hexToBase64,
  signV4,
  storageOrigin,
  storagePrefix,
  storageProvider,
  storeFromEnv,
  type ObjectStore,
} from '../server/storage/objectStore.ts';
import { startMockS3, type MockS3 } from './helpers/mockS3.ts';

// AWS Signature Version 4 examples (S3 API reference, "Authenticating Requests": header and query-string auth).
const AWS = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 's3' };
const AWS_DATE = new Date('2013-05-24T00:00:00Z');

describe('SigV4', () => {
  test('header auth: GET Object with Range (AWS example)', () => {
    const r = signV4({
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      headers: { Range: 'bytes=0-9' },
      payloadHash: sha256Hex(''),
      credentials: AWS,
      date: AWS_DATE,
    });
    assert.equal(
      r.headers.authorization,
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
    assert.equal(r.headers['x-amz-date'], '20130524T000000Z');
  });

  test('presigned GET, 24 hours (AWS example)', () => {
    const r = signV4({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', credentials: AWS, date: AWS_DATE, presign: { expiresIn: 86400 } });
    const u = new URL(r.url);
    assert.equal(u.searchParams.get('X-Amz-Signature'), 'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
    assert.equal(u.searchParams.get('X-Amz-Credential'), 'AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request');
    assert.equal(u.searchParams.get('X-Amz-SignedHeaders'), 'host');
  });

  test('object URLs: virtual-host or path style, keys RFC 3986-encoded', () => {
    const s3 = new S3Store({ endpoint: 'https://acc.r2.cloudflarestorage.com', bucket: 'b', accessKeyId: 'a', secretAccessKey: 's' });
    assert.equal(s3.urlOf("notivelo/a(1)*'.txt"), 'https://b.acc.r2.cloudflarestorage.com/notivelo/a%281%29%2A%27.txt');
    assert.throws(() => s3.urlOf('notivelo/a b'), 'keys are limited to safe characters');
    const path = new S3Store({ endpoint: 'http://minio:9000/', bucket: 'b', accessKeyId: 'a', secretAccessKey: 's', forcePathStyle: true });
    assert.equal(path.urlOf('k/x'), 'http://minio:9000/b/k/x');
  });
});

describe('keys and environment', () => {
  test('content keys and key safety', () => {
    const h = sha256Hex('hello');
    assert.equal(contentKey('notivelo/', h), `notivelo/sha256/${h.slice(0, 2)}/${h}`);
    assert.throws(() => contentKey('notivelo/', 'nothex'));
    const d = new DiskStore(os.tmpdir());
    for (const bad of ['../x', 'a/../../x', '/abs', 'a//b', 'a/./b', 'a\\b', '']) assert.throws(() => d.pathOf(bad), bad);
  });

  test('provider, prefix, origin and credentials from the environment', () => {
    assert.equal(storageProvider({}), 'local');
    assert.equal(storageProvider({ STORAGE_PROVIDER: 'R2' }), 'r2');
    assert.throws(() => storageProvider({ STORAGE_PROVIDER: 'ftp' }));
    assert.equal(storagePrefix({}, 'notivelo/'), 'notivelo/');
    assert.equal(storagePrefix({ S3_PREFIX: '' }, 'notivelo/'), '');
    assert.throws(() => storagePrefix({ S3_PREFIX: 'notivelo' }, ''));
    assert.throws(() => storagePrefix({ S3_PREFIX: '/notivelo/' }, ''));
    assert.equal(storageOrigin({}), null);
    assert.equal(storageOrigin({ STORAGE_PROVIDER: 'r2', S3_ENDPOINT: 'https://acc.r2.cloudflarestorage.com', S3_BUCKET: 'prod' }), 'https://prod.acc.r2.cloudflarestorage.com');
    assert.equal(storageOrigin({ STORAGE_PROVIDER: 's3', S3_ENDPOINT: 'http://minio:9000', S3_BUCKET: 'b', S3_FORCE_PATH_STYLE: 'true' }), 'http://minio:9000');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-env-'));
    fs.writeFileSync(path.join(dir, 'id'), 'AKID\n');
    fs.writeFileSync(path.join(dir, 'secret'), 'SECRET\n');
    const env = { STORAGE_PROVIDER: 'r2', S3_ENDPOINT: 'https://acc.r2.cloudflarestorage.com', S3_BUCKET: 'prod', S3_ACCESS_KEY_ID_FILE: path.join(dir, 'id'), S3_SECRET_ACCESS_KEY_FILE: path.join(dir, 'secret') };
    const s = storeFromEnv(env, { root: dir, defaultPrefix: 'notivelo/' });
    assert.equal(s.store.kind, 's3');
    assert.equal(s.prefix, 'notivelo/');
    assert.throws(() => storeFromEnv({ ...env, S3_SECRET_ACCESS_KEY_FILE: undefined }, { root: dir }), /S3_SECRET_ACCESS_KEY_FILE/);
    assert.throws(() => storeFromEnv({ ...env, S3_BUCKET: '' }, { root: dir }), /S3_BUCKET/);
    assert.equal(storeFromEnv({}, { root: dir }).store.kind, 'local');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

/** The same contract, run against each backend. */
function contract(name: string, make: () => ObjectStore) {
  describe(`${name}: ObjectStore contract`, () => {
    test('put, head (with checksum), get, copy, delete', async () => {
      const s = make();
      const body = crypto.randomBytes(1000);
      const sha = sha256Hex(body);
      const key = contentKey('notivelo/', sha);
      assert.equal(await s.head(key), null);
      assert.equal(await s.get(key), null);
      await s.put(key, body, { sha256: sha });
      assert.deepEqual(await s.head(key, { checksum: true }), { size: 1000, sha256: sha });
      assert.equal((await s.head(key))?.size, 1000);
      assert.ok((await s.get(key))?.equals(body));
      await s.copy(key, 'notivelo/copy/x');
      assert.ok((await s.get('notivelo/copy/x'))?.equals(body));
      await s.delete(key);
      await s.delete(key); // already gone: fine
      assert.equal(await s.head(key), null);
      await assert.rejects(s.copy(key, 'notivelo/copy/y'));
    });

    test('put refuses bytes that do not match the checksum', async () => {
      const s = make();
      await assert.rejects(s.put('notivelo/bad', Buffer.from('abc'), { sha256: sha256Hex('xyz') }));
      assert.equal(await s.head('notivelo/bad'), null);
    });

    test('presigned PUT and GET', async () => {
      const s = make();
      const body = Buffer.from(`direct ${crypto.randomUUID()}`);
      const sha = sha256Hex(body);
      const put = await s.presignPut('notivelo/uploads/u1', { sha256: sha, expiresIn: 60 });
      assert.equal(put.method, 'PUT');
      assert.equal(put.headers['x-amz-checksum-sha256'], hexToBase64(sha));
      assert.ok(put.expiresAt > Date.now() / 1000);
      const get = await s.presignGet('notivelo/uploads/u1', { contentType: 'text/plain', contentDisposition: 'attachment; filename="a.txt"' });
      assert.equal(get.method, 'GET');
      assert.match(get.url, /notivelo\/uploads\/u1/);
    });
  });
}

// ── Disk ──

const diskRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'diskstore-'));
after(() => fs.rmSync(diskRoot, { recursive: true, force: true }));
const disk = new DiskStore(diskRoot, { publicBase: '/api/storage/local', secret: 'k' });
contract('DiskStore', () => disk);

describe('DiskStore', () => {
  const req = (body: Buffer, headers: Record<string, string>) => Object.assign(Readable.from([body]), { headers }) as unknown as IncomingMessage;
  const query = (url: string) => Object.fromEntries(new URL(url, 'http://x').searchParams);

  test('objects live at root/<key>; writes are atomic (no temp files left)', async () => {
    const body = Buffer.from('layout');
    const key = contentKey('notivelo/', sha256Hex(body));
    await disk.put(key, body);
    assert.equal(disk.pathOf(key), path.join(diskRoot, 'notivelo', 'sha256', key.split('/')[2], sha256Hex(body)));
    assert.deepEqual(fs.readdirSync(path.dirname(disk.pathOf(key))).filter((f) => f.endsWith('.tmp')), []);
  });

  test('signed PUT: checks signature, expiry, size and SHA-256', async () => {
    const body = Buffer.from('presigned bytes');
    const sha = sha256Hex(body);
    const p = await disk.presignPut('notivelo/uploads/a', { sha256: sha });
    assert.ok(p.url.startsWith('/api/storage/local/notivelo/uploads/a?'));
    const q = query(p.url);
    // Wrong bytes: refused, nothing stored.
    assert.equal((await disk.acceptSignedPut('notivelo/uploads/a', q, req(Buffer.from('other'), p.headers), 1000)).status, 400);
    assert.equal(await disk.head('notivelo/uploads/a'), null);
    // Too big.
    assert.equal((await disk.acceptSignedPut('notivelo/uploads/a', q, req(body, p.headers), 4)).status, 413);
    // Another key, a forged signature, an expired link, a missing checksum header.
    assert.equal((await disk.acceptSignedPut('notivelo/uploads/b', q, req(body, p.headers), 1000)).status, 403);
    assert.equal((await disk.acceptSignedPut('notivelo/uploads/a', { ...q, sig: '0'.repeat(64) }, req(body, p.headers), 1000)).status, 403);
    assert.equal((await disk.acceptSignedPut('notivelo/uploads/a', { ...q, exp: '1000' }, req(body, p.headers), 1000)).status, 403);
    assert.equal((await disk.acceptSignedPut('notivelo/uploads/a', q, req(body, {}), 1000)).status, 403);
    assert.equal((await disk.acceptSignedPut('../x', q, req(body, p.headers), 1000)).status, 400);
    // Right bytes.
    assert.equal((await disk.acceptSignedPut('notivelo/uploads/a', q, req(body, p.headers), 1000)).status, 200);
    assert.deepEqual(await disk.head('notivelo/uploads/a', { checksum: true }), { size: body.length, sha256: sha });
  });

  test('signed GET: overrides are part of the signature', async () => {
    const g = await disk.presignGet('notivelo/x', { contentType: 'image/png', contentDisposition: 'inline' });
    const q = query(g.url);
    assert.deepEqual(disk.verifySignedGet('notivelo/x', q), { 'response-content-type': 'image/png', 'response-content-disposition': 'inline' });
    assert.equal(disk.verifySignedGet('notivelo/x', { ...q, 'response-content-type': 'text/html' }), null);
    assert.equal(disk.verifySignedGet('notivelo/y', q), null);
    assert.equal(disk.verifySignedGet('notivelo/x', { ...q, exp: '1000' }), null);
    await assert.rejects(new DiskStore(diskRoot).presignGet('notivelo/x'), 'no secret, no signed URLs');
  });

  test('expire removes old staging files only', async () => {
    await disk.put('notivelo/uploads/old', Buffer.from('o'));
    await disk.put('notivelo/uploads/new', Buffer.from('n'));
    const old = Date.now() / 1000 - 2 * 86400;
    fs.utimesSync(disk.pathOf('notivelo/uploads/old'), old, old);
    assert.equal(await disk.expire('notivelo/uploads/', 86400_000), 1);
    assert.equal(await disk.head('notivelo/uploads/old'), null);
    assert.ok(await disk.head('notivelo/uploads/new'));
  });
});

// ── S3 (mock) ──

let mock: MockS3;
let s3: S3Store;
before(async () => {
  mock = await startMockS3();
  s3 = new S3Store({ endpoint: mock.endpoint, bucket: mock.bucket, accessKeyId: mock.accessKeyId, secretAccessKey: mock.secretAccessKey, forcePathStyle: true });
});
after(() => mock.close());
contract('S3Store', () => s3);

describe('S3Store', () => {
  test('every request is signed, and the mock checks the signatures', async () => {
    const n0 = mock.requests.length;
    await s3.put('notivelo/sig', Buffer.from('x'));
    const wrong = new S3Store({ endpoint: mock.endpoint, bucket: mock.bucket, accessKeyId: mock.accessKeyId, secretAccessKey: 'nope', forcePathStyle: true });
    await assert.rejects(wrong.get('notivelo/sig'), (e: Error & { status?: number; code?: string }) => e.status === 403 && e.code === 'SignatureDoesNotMatch');
    assert.ok(mock.requests.slice(n0).some((r) => r.auth === 'header' && r.status === 200));
  });

  test('presigned PUT: the browser sends the bytes with the signed checksum header; other bytes are refused', async () => {
    const body = Buffer.from(`from the browser ${crypto.randomUUID()}`);
    const sha = sha256Hex(body);
    const p = await s3.presignPut('notivelo/uploads/u2', { sha256: sha, expiresIn: 60 });
    assert.ok(p.url.startsWith(`${mock.endpoint}/${mock.bucket}/notivelo/uploads/u2?`));
    assert.match(new URL(p.url).searchParams.get('X-Amz-SignedHeaders')!, /x-amz-checksum-sha256/);
    // Without the checksum header the signature doesn't match; with other bytes the checksum doesn't.
    assert.equal((await fetch(p.url, { method: 'PUT', body })).status, 403);
    assert.equal((await fetch(p.url, { method: 'PUT', body: Buffer.from('evil'), headers: p.headers })).status, 400);
    assert.equal((await fetch(p.url, { method: 'PUT', body, headers: p.headers })).status, 200);
    assert.deepEqual(await s3.head('notivelo/uploads/u2', { checksum: true }), { size: body.length, sha256: sha });
    assert.equal(mock.requests.find((r) => r.method === 'PUT' && r.key === 'notivelo/uploads/u2' && r.status === 200)?.auth, 'presigned');
  });

  test('presigned GET with response overrides', async () => {
    await s3.put('notivelo/g', Buffer.from('get me'));
    const g = await s3.presignGet('notivelo/g', { contentType: 'text/plain', contentDisposition: 'attachment; filename="g.txt"', cacheControl: 'private, max-age=300', expiresIn: 60 });
    const r = await fetch(g.url);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), 'get me');
    assert.equal(r.headers.get('content-type'), 'text/plain');
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="g.txt"');
    // Changing an override breaks the signature.
    const tampered = new URL(g.url);
    tampered.searchParams.set('response-content-type', 'text/html');
    assert.equal((await fetch(tampered)).status, 403);
  });

  test('a multipart checksum is not taken for the content hash', async () => {
    await s3.put('notivelo/mp', Buffer.from('m'));
    mock.objects.get('notivelo/mp')!.sha256 = 'AAAA-3';
    assert.deepEqual(await s3.head('notivelo/mp', { checksum: true }), { size: 1 });
  });
});
