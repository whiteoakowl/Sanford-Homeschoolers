// Big uploads skip Netlify's ~6MB request limit by going straight to
// Storage first; utils/stagedMulter.js swaps the real file back in.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

const testDbPath = path.join(os.tmpdir(), `staged-multer-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = process.env.MAIN_ADMIN_EMAIL || 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = process.env.MAIN_ADMIN_PASSWORD || 'changeme123';

const request = require('supertest');
const app = require('../server');
const stagedMulter = require('../utils/stagedMulter');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

function placeholder(key, fieldname = 'photo') {
  return { fieldname, originalname: 'big.mp4', mimetype: 'video/mp4', buffer: Buffer.from(stagedMulter.MARKER + key), size: 40 };
}

test('a placeholder issued to this session is swapped for the real file and the staged copy is removed', async () => {
  const real = Buffer.alloc(7 * 1024 * 1024, 1);
  const removed = [];
  const req = { file: placeholder('abc.mp4'), session: {} };
  stagedMulter.rememberStagedKey(req.session, 'abc.mp4');
  await stagedMulter.resolveStagedFiles(req, { fileSize: 20 * 1024 * 1024 }, {
    client: {},
    downloadFile: async (client, bucket, key) => { assert.equal(bucket, 'upload-staging'); assert.equal(key, 'abc.mp4'); return real; },
    deleteFile: async (client, bucket, key) => { removed.push(key); },
  });
  assert.equal(req.file.size, real.length);
  assert.equal(req.file.buffer, real);
  assert.equal(req.file.originalname, 'big.mp4');
  assert.deepEqual(removed, ['abc.mp4']);
  assert.deepEqual(req.session.stagedUploadKeys, [], 'a key can only be claimed once');
});

test('a key that was not issued to this session is refused', async () => {
  const req = { files: [placeholder('someone-elses.pdf')], session: { stagedUploadKeys: ['mine.pdf'] } };
  await assert.rejects(
    stagedMulter.resolveStagedFiles(req, {}, { client: {}, downloadFile: async () => Buffer.alloc(1), deleteFile: async () => {} }),
    /expired/,
  );
});

test("the route's own size limit still applies to the real file", async () => {
  const req = { files: { doc: [placeholder('k.pdf', 'doc')] }, session: { stagedUploadKeys: ['k.pdf'] } };
  await assert.rejects(
    stagedMulter.resolveStagedFiles(req, { fileSize: 1024 }, { client: {}, downloadFile: async () => Buffer.alloc(2048), deleteFile: async () => {} }),
    (err) => err.code === 'LIMIT_FILE_SIZE',
  );
});

test('ordinary uploads pass through untouched', async () => {
  const file = { fieldname: 'photo', buffer: Buffer.from('regular bytes'), size: 13 };
  const req = { file, session: {} };
  await stagedMulter.resolveStagedFiles(req, {}, { client: null });
  assert.equal(req.file.buffer.toString(), 'regular bytes');
});

test('POST /uploads/stage needs a signed-in user, and says so when direct upload is not set up', async () => {
  const signedOut = await request(app).post('/uploads/stage').set('Accept', 'application/json').send({ name: 'a.mp4', size: 10 });
  assert.ok([401, 403].includes(signedOut.status), `signed-out request should be refused, got ${signedOut.status}`);

  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/main-admin/announcements/email').set('Cookie', cookie);
  const csrfToken = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const res = await request(app).post('/uploads/stage').set('Cookie', cookie).set('X-CSRF-Token', csrfToken).set('Accept', 'application/json').send({ name: 'a.mp4', size: 10 });
  assert.equal(res.status, 501, 'no Storage configured in tests, so the browser falls back to a normal upload');

  const tooBig = await request(app).post('/uploads/stage').set('Cookie', cookie).set('X-CSRF-Token', csrfToken).set('Accept', 'application/json').send({ name: 'a.mp4', size: 60 * 1024 * 1024 });
  assert.equal(tooBig.status, 413);
});

test('a big file from Storage is sent as a signed link instead of through the function; small ones are sent as-is', async () => {
  const { largeResponseRedirect } = require('../utils/largeResponse');
  const express = require('express');
  const signed = [];
  const fakeClient = { storage: { from: (bucket) => ({ createSignedUrl: async (key, expires, opts) => { signed.push({ bucket, key, opts }); return { data: { signedUrl: `https://storage.example.test/${bucket}/${key}` } }; } }) } };
  const mini = express();
  mini.use(largeResponseRedirect({ createStorageClient: () => fakeClient }));
  const tagged = (size) => {
    const b = Buffer.alloc(size, 1);
    Object.defineProperty(b, 'storageSource', { value: { bucket: 'documents', key: 'k.pdf' } });
    return b;
  };
  mini.get('/big', (req, res) => { res.setHeader('Content-Disposition', 'attachment; filename="Report.pdf"'); res.send(tagged(5 * 1024 * 1024)); });
  mini.get('/small', (req, res) => res.send(tagged(1000)));

  const big = await request(mini).get('/big');
  assert.equal(big.status, 302);
  assert.equal(big.headers.location, 'https://storage.example.test/documents/k.pdf');
  assert.deepEqual(signed[0].opts, { download: 'Report.pdf' });

  const small = await request(mini).get('/small');
  assert.equal(small.status, 200);
  assert.equal(small.body.length, 1000);
});
