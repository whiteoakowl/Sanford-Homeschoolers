// Security (ACC-024): nobody can raise their own role. Admin positions
// carry permissions, so only someone allowed to manage admins (or the
// master account) can change them, even with a hand-made request to the
// member edit form.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `privilege-escalation-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const { addAdminPosition, addAdminPositionForMember, setPositionPermissions } = require('../utils/adminPositions');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

async function permissionId(key) {
  return (await db.prepare('SELECT id FROM permissions WHERE key = ?').get(key)).id;
}

async function positionsOf(memberId) {
  return (await db.prepare('SELECT admin_position_id AS id FROM member_admin_positions WHERE member_id = ? ORDER BY 1').all(memberId)).map((r) => r.id);
}

async function signIn(email, password) {
  const res = await request(app).post('/login').type('form').send({ email, password });
  return res.headers['set-cookie'];
}

async function roleKeysOf(memberId) {
  return (await db.prepare('SELECT r.key FROM member_account_roles mar JOIN roles r ON r.id = mar.role_id JOIN member_accounts ma ON ma.id = mar.member_account_id WHERE ma.member_id = ? ORDER BY 1').all(memberId)).map((r) => r.key);
}

async function roleIdsFor(keys) {
  return Promise.all(keys.map(async (k) => String((await db.prepare('SELECT id FROM roles WHERE key = ?').get(k)).id)));
}

async function editMember(cookie, memberId, { positionIds, roleKeys }) {
  const page = await request(app).get(`/main-admin/members/${memberId}/edit`).set('Cookie', cookie);
  assert.equal(page.status, 200, 'the member editor opens: ' + (page.text.match(/<p[^>]*>([^<]*)<\/p>/g) || []).slice(0, 3).join(' '));
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const member = await db.prepare('SELECT name, member_type, email FROM members WHERE id = ?').get(memberId);
  return request(app).post(`/main-admin/members/${memberId}/edit`).set('Cookie', cookie).type('form')
    .send({
      _csrf: csrf, name: member.name, memberType: member.member_type, email: member.email,
      adminPositionsFormPresent: '1', adminPositionIds: (positionIds || []).map(String),
      ['roleIds_' + memberId]: await roleIdsFor(roleKeys || (await roleKeysOf(memberId))),
    });
}

function editSelf(cookie, memberId, positionIds) {
  return editMember(cookie, memberId, { positionIds });
}

test('an admin who can edit members cannot give themselves another admin position', async () => {
  const membersOnly = await addAdminPosition('Membership Helper');
  await setPositionPermissions(membersOnly, [await permissionId('manage_members')]);
  const president = await addAdminPosition('President (Escalation Test)');
  await setPositionPermissions(president, [await permissionId('manage_members'), await permissionId('manage_users'), await permissionId('manage_finances')]);

  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, email, active) VALUES ('Helper Person', 'esc-helper', 'parent', 'helper@example.com', 1) RETURNING id").get()).id;
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'helper@example.com', ?, 'active', now_text())").run(memberId, hashPassword('testpassword123'));
  await addAdminPositionForMember(memberId, membersOnly);

  const cookie = await signIn('helper@example.com', 'testpassword123');
  const res = await editSelf(cookie, memberId, [membersOnly, president]);
  assert.equal(res.status, 302);
  assert.deepEqual(await positionsOf(memberId), [membersOnly], 'the President position was not added');

  // Removing their own position that way is ignored too.
  await editSelf(cookie, memberId, []);
  assert.deepEqual(await positionsOf(memberId), [membersOnly]);

  // The master Main Admin can still change positions from the same form.
  const master = await signIn('mainadmin@coop.local', 'changeme123');
  await editSelf(master, memberId, [membersOnly, president]);
  assert.deepEqual(await positionsOf(memberId), [membersOnly, president].sort((a, b) => a - b));
});

test('an admin who can edit members cannot give admin portals to themselves or others', async () => {
  const membersOnly = await addAdminPosition('Membership Helper 2');
  await setPositionPermissions(membersOnly, [await permissionId('manage_members')]);
  const helperId = (await db.prepare("INSERT INTO members (name, barcode, member_type, email, active) VALUES ('Helper Two', 'esc-helper-2', 'parent', 'helper2@example.com', 1) RETURNING id").get()).id;
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'helper2@example.com', ?, 'active', now_text())").run(helperId, hashPassword('testpassword123'));
  await addAdminPositionForMember(helperId, membersOnly);
  const otherId = (await db.prepare("INSERT INTO members (name, barcode, member_type, email, active) VALUES ('Other Parent', 'esc-other', 'parent', 'other@example.com', 1) RETURNING id").get()).id;
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'other@example.com', ?, 'active', now_text())").run(otherId, hashPassword('testpassword123'));
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) SELECT ma.id, r.id FROM member_accounts ma, roles r WHERE ma.member_id = ? AND r.key = 'parent'").run(otherId);

  const cookie = await signIn('helper2@example.com', 'testpassword123');
  const before = await roleKeysOf(helperId);
  await editMember(cookie, helperId, { roleKeys: [...before, 'coop_admin'] });
  assert.ok(!(await roleKeysOf(helperId)).includes('coop_admin'), 'no Co-op Admin portal for themselves');
  assert.ok((await roleKeysOf(helperId)).includes('main_admin'), 'and they keep their own portal');

  // Ordinary portals for someone else still work; admin portals don't.
  await editMember(cookie, otherId, { roleKeys: ['parent', 'teacher', 'coop_admin'] });
  const other = await roleKeysOf(otherId);
  assert.ok(other.includes('teacher'), 'a normal portal can still be given');
  assert.ok(!other.includes('coop_admin'), 'the Co-op Admin portal was not given');
});
