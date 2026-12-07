// Real requests: "Photos tab should be Photos/Yearbook. There should be a
// subpage for photos and subpage for yearbook. Yearbook has a description
// and link to order yearbook. Photo albums link for family photos for
// yearbook." and "Photos, be able to add multiple photos at one time. Be
// able to download the entire album or individual photos."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `photos-yearbook-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `photos-yearbook-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const photos = require('../utils/photos');
const { hashPassword } = require('../utils/portalAuth');

const PHOTOS_DIR = path.join(__dirname, '..', 'private-uploads', 'photos');
const KEY = `yearbook-test-${process.pid}.jpg`;

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(path.join(PHOTOS_DIR, KEY), { force: true });
});

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('Main Admin sets the yearbook; members see Photos/Yearbook with the order link and family photo album; photos download one at a time', async () => {
  const admin = request.agent(app);
  await admin.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const albumId = await photos.createAlbum({ title: 'Yearbook Family Photos', description: '', visibility: 'members', allowMemberUploads: true }, null);

  const tab = await admin.get('/main-admin/photos?tab=yearbook');
  assert.equal(tab.status, 200);
  assert.match(tab.text, /<h1>Yearbook<\/h1>/);
  assert.match(tab.text, new RegExp(`<option value="${albumId}" >Yearbook Family Photos</option>`));
  await admin.post('/main-admin/photos/yearbook').type('form').send({ _csrf: csrfOf(tab.text), description: 'Our 2026-27 yearbook!', orderUrl: 'shop.example.com/yearbook', albumId: String(albumId) });

  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, is_primary_parent, active) VALUES ('Yb Parent', 'yb-p', 'parent', 1, 1) RETURNING id").get()).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'yb@example.com', ?, 'active', now_text()) RETURNING id").get(memberId, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const parent = request.agent(app);
  await parent.post('/login').type('form').send({ email: 'yb@example.com', password: 'testpassword123' });

  const list = await parent.get('/photos?portal=parent');
  assert.match(list.text, /Photos\/Yearbook <svg/, 'the tab is Photos/Yearbook');
  assert.match(list.text, /href="\/photos\/yearbook\?portal=parent"/, 'with a Yearbook subpage');

  const yb = await parent.get('/photos/yearbook?portal=parent');
  assert.equal(yb.status, 200);
  assert.match(yb.text, /<h1>Yearbook<\/h1>/);
  assert.match(yb.text, /Our 2026-27 yearbook!/);
  assert.match(yb.text, /<a class="primary-btn" href="https:\/\/shop\.example\.com\/yearbook" target="_blank" rel="noopener">Order the Yearbook<\/a>/);
  assert.match(yb.text, new RegExp(`href="/photos/${albumId}"`));
  assert.match(yb.text, /Family Photos for the Yearbook/);

  fs.mkdirSync(PHOTOS_DIR, { recursive: true });
  fs.writeFileSync(path.join(PHOTOS_DIR, KEY), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const photoId = await photos.addPhoto(albumId, KEY, 'Picnic', null, 'approved');
  const album = await parent.get(`/photos/${albumId}`);
  assert.match(album.text, /name="images" accept="image\/\*" multiple required/, 'many photos at once');
  // A later real request: Download/Export opens a page to download the
  // whole album or check off individual photos.
  assert.match(album.text, new RegExp(`href="/photos/${albumId}/export"`), 'album export page');
  const exportPage = await parent.get(`/photos/${albumId}/export`);
  assert.equal(exportPage.status, 200);
  assert.match(exportPage.text, new RegExp(`href="/photos/${albumId}/download">Download Entire Album \\(1\\)`));
  assert.match(exportPage.text, new RegExp(`name="photo" value="${photoId}"`));
  const selected = await parent.get(`/photos/${albumId}/download?photo=${photoId}`);
  assert.equal(selected.status, 200);
  assert.match(selected.headers['content-disposition'], /selected\.zip/);
  assert.match(album.text, new RegExp(`href="/photos/${albumId}/image/${photoId}\\?download=1" download`), 'single photo download');
  const one = await parent.get(`/photos/${albumId}/image/${photoId}?download=1`);
  assert.equal(one.status, 200);
  assert.match(one.headers['content-disposition'], /^attachment; filename="Picnic\.jpg"/);
});
