// Security (ACC-011): deleting members and accounting records is its own
// permission. Everyone who could delete before still can (it starts on
// every position that had the related permission); a position without
// it can still edit and archive, but not delete.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `delete-permissions-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const { addAdminPosition, setPositionPermissions, addAdminPositionForMember } = require('../utils/adminPositions');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const permissionId = async (key) => (await db.prepare('SELECT id FROM permissions WHERE key = ?').get(key)).id;

test('the delete permissions exist and the Main Admin role holds them', async () => {
  for (const key of ['delete_members', 'delete_accounting_records', 'delete_coop_members']) {
    const held = await db.prepare("SELECT 1 FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.key = 'main_admin' AND rp.permission_id = ?").get(await permissionId(key));
    assert.ok(held, key);
  }
});

test('a members helper without Delete Members can archive-level edit but not delete', async () => {
  const pos = await addAdminPosition('Roster Helper');
  await setPositionPermissions(pos, [await permissionId('manage_members')]);
  const helperId = (await db.prepare("INSERT INTO members (name, barcode, member_type, email, active) VALUES ('Roster Helper Person', 'del-helper', 'parent', 'roster@example.com', 1) RETURNING id").get()).id;
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'roster@example.com', ?, 'active', now_text())").run(helperId, hashPassword('testpassword123'));
  await addAdminPositionForMember(helperId, pos);
  const victimId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Keep Me', 'del-victim', 'parent', 1) RETURNING id").get()).id;

  const login = await request(app).post('/login').type('form').send({ email: 'roster@example.com', password: 'testpassword123' });
  const cookie = login.headers['set-cookie'];
  const page = await request(app).get('/main-admin/members').set('Cookie', cookie);
  assert.equal(page.status, 200, 'they can still use the Members page');
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];

  const del = await request(app).post(`/main-admin/members/${victimId}/delete`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.equal(del.status, 403);
  const bulk = await request(app).post('/main-admin/members/bulk-delete').set('Cookie', cookie).type('form').send({ _csrf: csrf, memberIds: [String(victimId)] });
  assert.equal(bulk.status, 403);
  assert.ok(await db.prepare('SELECT id FROM members WHERE id = ?').get(victimId), 'the member was not deleted');

  // Given the permission, the same person can delete.
  await setPositionPermissions(pos, [await permissionId('manage_members'), await permissionId('delete_members')]);
  const ok = await request(app).post(`/main-admin/members/${victimId}/delete`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.equal(ok.status, 302);
  assert.equal(await db.prepare('SELECT id FROM members WHERE id = ?').get(victimId), undefined);
});
