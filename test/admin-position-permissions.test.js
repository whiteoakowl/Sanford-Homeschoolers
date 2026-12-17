// A real request: "Main admin portal, settings, admins, clicking on an
// admin and editing roles and permissions. Make sure this is updated with
// all of the features on the site." Then: "There shouldn't be parent
// portal roles and permissions under the admin settings... Each roles
// and permissions setting should be about the admin having access to
// change those settings... managing main admin and co-op admin portal",
// and "each permissions should then also be subdivided by the pages on
// those portals with titles for the subsections."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `admin-position-perms-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `admin-position-perms-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const { generateMemberCode } = require('../utils/members');
const { coopAdminKeysForUrl } = require('../utils/portalPageCatalog');
const adminPositions = require('../utils/adminPositions');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function loginAsMainAdmin() {
  const res = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  return res.headers['set-cookie'];
}

async function createCoopAdmin() {
  const code = await generateMemberCode();
  const member = await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES ('Coop Helper', ?, ?, 'parent', 1)").run(code, code);
  const account = await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'coophelper@example.com', ?, 'active', now_text())")
    .run(member.lastInsertRowid, hashPassword('testpassword123'));
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'coop_admin'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(account.lastInsertRowid, role.id);
  const res = await request(app).post('/login').type('form').send({ email: 'coophelper@example.com', password: 'testpassword123' });
  return { cookie: res.headers['set-cookie'], memberId: member.lastInsertRowid };
}

async function permissionIds(keys) {
  const rows = await db.prepare(`SELECT id FROM permissions WHERE key IN (${keys.map(() => '?').join(',')})`).all(...keys);
  return rows.map((r) => r.id);
}

test('Edit Admin Position lists only Main Admin and Co-op Admin portals, each page titled, every row worded "Manage"', async () => {
  const cookie = await loginAsMainAdmin();
  const first = await request(app).get('/main-admin/admins').set('Cookie', cookie);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(first.text)[1];
  await request(app).post('/main-admin/admins/positions/bulk-save').set('Cookie', cookie).type('form').send({ newPositionTitle: 'Treasurer', _csrf: csrf });
  const page = await request(app).get('/main-admin/admins').set('Cookie', cookie);
  assert.equal(page.status, 200);
  const dialog = /<dialog id="edit-position-dialog-[\s\S]*?<\/dialog>/.exec(page.text);
  assert.ok(dialog, 'expected an Edit Admin Position dialog');
  const html = dialog[0];

  const sectionTitles = [...html.matchAll(/<p class="permission-section-title">([^<]*)<\/p>/g)].map((m) => m[1]);
  assert.deepEqual(sectionTitles, ['Main Admin Portal', 'Co-op Admin Portal']);

  const pageTitles = [...html.matchAll(/<p class="permission-page-title">([^<]*)<\/p>/g)].map((m) => m[1].trim());
  for (const title of ['Members', 'Accounting', 'Events', 'Support', 'Membership Pricing', 'Text/Email Notifications', 'Attendance', 'Floater Assignments', 'Classes', 'Teachers/Assistants', 'Logs', 'Library', 'Orientation']) {
    assert.ok(pageTitles.includes(title), `expected a "${title}" page title`);
  }

  // A real request: "delete the - and bullet points next to each line item."
  assert.doesNotMatch(html, /permission-marker|&bull;|&ndash;/);
  // "Make sure this list is updated with permissions for all pages,
  // subpages and features."
  for (const text of ['Membership Renewal', 'Photo Submissions', 'Website Settings', 'Social Media', 'Email Setup', 'Setup Check', 'Guests', 'Student Rules &amp; Policies', 'Quick Links', 'Install App']) {
    assert.ok(html.includes(text), `expected a "${text}" permission row`);
  }
  const rows = [...html.matchAll(/<span class="permission-text">([^<]*)<\/span>/g)].map((m) => m[1].trim());
  assert.ok(rows.length > 60);
  rows.forEach((text) => assert.match(text, /^Manage /, `"${text}" should start with Manage`));
  for (const text of ['Manage Member Delete Requests', 'Manage Pending Refunds', 'Manage Yearbook', 'Manage Contact Messages', 'Manage Rewards Certificates', 'Manage Schedule Change Requests', 'Manage Lesson Plan Approval']) {
    assert.ok(rows.includes(text), `expected "${text}"`);
  }
  assert.doesNotMatch(html, /permission-section-title">(Parent Portal|Student Portal|Co-op Teacher Portal|Family School Management)|View the /);
});

test('Co-op Admin page URLs map to their page and subpage permission keys', () => {
  assert.deepEqual(coopAdminKeysForUrl('/admin/rosters?tab=guests').sort(), ['manage_coop_attendance', 'manage_coop_attendance_guests']);
  assert.deepEqual(coopAdminKeysForUrl('/admin/settings/website-settings').sort(), ['manage_coop_settings', 'manage_coop_website_settings']);
  assert.deepEqual(coopAdminKeysForUrl('/admin/settings?tab=quicklinks').sort(), ['manage_coop_quick_links', 'manage_coop_settings']);
  assert.deepEqual(coopAdminKeysForUrl('/admin/logs?tab=allergies'), ['manage_coop_logs', 'manage_coop_log_allergies']);
  assert.deepEqual(coopAdminKeysForUrl('/admin/schedule'), ['manage_coop_classes']);
  assert.deepEqual(coopAdminKeysForUrl('/admin/schedule-changes'), ['manage_coop_classes', 'manage_coop_schedule_changes']);
  assert.deepEqual(coopAdminKeysForUrl('/admin/volunteers/monday/teams'), ['manage_coop_floaters', 'manage_coop_floater_teams']);
  assert.deepEqual(coopAdminKeysForUrl('/admin'), []);
});

test('holding the Co-op Admin role alone grants no pages - only the boxes checked on the admin\'s position do', async () => {
  const { cookie, memberId } = await createCoopAdmin();
  assert.equal((await request(app).get('/admin/logs').set('Cookie', cookie)).status, 403);
  assert.equal((await request(app).get('/admin/rosters').set('Cookie', cookie)).status, 403);

  const positionId = await adminPositions.addAdminPosition('Attendance Lead');
  await adminPositions.setPositionPermissions(positionId, await permissionIds(['manage_coop_attendance', 'manage_coop_attendance_class_rosters']));
  await adminPositions.addAdminPositionForMember(memberId, positionId);

  const rosters = await request(app).get('/admin/rosters').set('Cookie', cookie);
  assert.equal(rosters.status, 200);
  assert.match(rosters.text, /href="\/admin\/rosters\?tab=classes"/);
  assert.doesNotMatch(rosters.text, /href="\/admin\/rosters\?tab=playground"/);
  assert.doesNotMatch(rosters.text, /href="\/admin\/logs\?tab=checkinout"/);
  assert.equal((await request(app).get('/admin/rosters?tab=playground').set('Cookie', cookie)).status, 403);
  assert.equal((await request(app).get('/admin/logs').set('Cookie', cookie)).status, 403);
});

test('a Main Admin role holder without a position gets no Main Admin pages; the master account keeps everything', async () => {
  const code = await generateMemberCode();
  const member = await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES ('Main Helper', ?, ?, 'parent', 1)").run(code, code);
  const account = await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'mainhelper@example.com', ?, 'active', now_text())")
    .run(member.lastInsertRowid, hashPassword('testpassword123'));
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'main_admin'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(account.lastInsertRowid, role.id);
  const login = await request(app).post('/login').type('form').send({ email: 'mainhelper@example.com', password: 'testpassword123' });
  const cookie = login.headers['set-cookie'];
  assert.equal((await request(app).get('/main-admin/members').set('Cookie', cookie)).status, 403);

  const positionId = await adminPositions.addAdminPosition('Membership');
  await adminPositions.setPositionPermissions(positionId, await permissionIds(['manage_members']));
  await adminPositions.addAdminPositionForMember(member.lastInsertRowid, positionId);
  assert.equal((await request(app).get('/main-admin/members').set('Cookie', cookie)).status, 200);
  assert.equal((await request(app).get('/main-admin/accounting').set('Cookie', cookie)).status, 403);

  const master = await loginAsMainAdmin();
  assert.equal((await request(app).get('/main-admin/accounting').set('Cookie', master)).status, 200);
  assert.equal((await request(app).get('/admin/logs').set('Cookie', master)).status, 200);
});
