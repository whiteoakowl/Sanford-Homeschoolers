// Coverage for the Main Admin homepage's Families/Parents/Students
// counters and the settings gear - real requests: "should show a counter
// of how many families, how many parents and how many students," "roles
// and permissions, website settings, and co-op admin portal links should
// all be under the main admin settings gear icon," and later "clicking
// on the settings tab should not show subpages. instead all subpages
// should be rows of cards for each setting category" (the gear used to
// open a dropdown of these same destinations right in the sidebar - it's
// now a plain link to /main-admin/settings, which renders that card grid
// instead - see test/routes-main-admin-settings-hub.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `main-admin-home-counters-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `main-admin-home-counters-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.ADMIN_USERNAME = 'testadmin';
process.env.ADMIN_PASSWORD = 'testpassword123';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const { generateMemberCode } = require('../utils/members');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function loginAsMainAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  return loginRes.headers['set-cookie'];
}

test('GET /main-admin shows Families/Parents/Students counters and a plain settings-gear link, without the relocated dashboard cards', async () => {
  const familyId = (await db.prepare("INSERT INTO families (name) VALUES ('HomeCounterFamily') RETURNING id").get()).id;
  await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Counter Parent', 'counter-parent-1', 'parent', ?, 1)").run(familyId);
  await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Counter Kid One', 'counter-kid-1', 'student', ?, 1)").run(familyId);
  await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Counter Kid Two', 'counter-kid-2', 'student', ?, 1)").run(familyId);
  // An archived (active=0) member must not count.
  await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Archived Kid', 'counter-kid-archived', 'student', ?, 0)").run(familyId);

  const cookie = await loginAsMainAdmin();
  const res = await request(app).get('/main-admin').set('Cookie', cookie);
  assert.equal(res.status, 200);

  // A later request: "should be called homepage, remove the description,
  // people title should say members."
  assert.match(res.text, /<h1 class="portal-hello" data-home-banner-title>Hello/);
  assert.doesNotMatch(res.text, /control center for the whole platform/);
  assert.match(res.text, /<h2>Members<\/h2>/);
  assert.doesNotMatch(res.text, /<h2>People<\/h2>/);

  // A later request: "main admin, homepage, member count. should look
  // like the member count on co-op admin portal homepage" - reuses that
  // page's own .family-student-counts-card/-row markup (views/admin-
  // dashboard.ejs) instead of the plain .totals-card/stat-value grid this
  // used to render.
  assert.match(res.text, /<span class="mah-member-value">1<\/span>\s*<span class="mah-member-label">Parents<\/span>/);
  assert.match(res.text, /<span class="mah-member-value">2<\/span>\s*<span class="mah-member-label">Students<\/span>/);
  assert.match(res.text, /<span class="mah-member-value">1<\/span>\s*<span class="mah-member-label">Families<\/span>/);
  assert.match(res.text, /<span class="mah-member-label">Teachers<\/span>/);
  assert.match(res.text, /<span class="mah-member-label">Admins<\/span>/);

  // A real request: "family count should be first" - Families' own row
  // now renders ahead of Parents/Students/Teachers/Admins in document
  // order (previously 3rd).
  assert.match(res.text, /Families<\/span>[\s\S]*?Parents<\/span>[\s\S]*?Students<\/span>[\s\S]*?Teachers<\/span>[\s\S]*?Admins<\/span>/);

  // Pending-requests counters (item 6) each link straight to their own
  // request page. A later request added Membership Requests to this same
  // "Pending Requests" section, reusing the account-approval count/link
  // ("pending requests should also include membership requests and link").
  // Once every member got their own portal account and the standalone
  // Users tab was removed, this link was repointed at Members > Approvals
  // (the same underlying pending member_accounts queue - see
  // utils/membershipApprovals.js's own header comment).
  assert.match(res.text, /class="pr-card-item" href="\/main-admin\/members\?tab=approvals"[^]*?Membership Requests/);
  assert.match(res.text, /href="\/main-admin\/events\?tab=requests"[^]*?Event<br \/>Requests/);
  assert.match(res.text, /href="\/main-admin\/babysitters\?tab=approvals"[^]*?Babysitter Approvals/);
  assert.match(res.text, /href="\/main-admin\/photos\?tab=submissions"[^]*?Photo Submissions/);
  assert.match(res.text, /href="\/main-admin\/directory\?tab=requests"[^]*?Business Directory Requests/);
  assert.match(res.text, /href="\/main-admin\/classifieds\?tab=requests"[^]*?Classifieds Requests/);

  // Roles & Permissions/Website/Co-op Admin Portal/Users cards are all
  // gone from the homepage grid - they moved to the gear dropdown below
  // (item 6: "remove user settings - user settings should be under the
  // gear setting icon").
  assert.doesNotMatch(res.text, /Manage Roles/);
  assert.doesNotMatch(res.text, /Manage Website/);
  assert.doesNotMatch(res.text, /Open Co-op Admin/);
  assert.doesNotMatch(res.text, /Manage Users/);

  // The gear itself is now a plain link straight to the settings hub
  // (test/routes-main-admin-settings-hub.test.js covers the card grid of
  // destinations that page renders) - not a dropdown listing them here in
  // the sidebar. A later request ("Switch portal, profile icon, settings
  // icon should all be top right of screen") moved this link out of the
  // sidebar and into the top-right .admin-page-corner-actions header.
  assert.doesNotMatch(res.text, />Settings<\/summary>/);
  assert.match(res.text, /class="admin-corner-link" href="\/main-admin\/settings">\s*<svg class="icon"><use href="#icon-gear"\/><\/svg>\s*Settings/);
});

test('a non-Main-Admin portal keeps its own Settings link, no gear dropdown', async () => {
  const familyId = (await db.prepare("INSERT INTO families (name) VALUES ('PlainSettingsFamily') RETURNING id").get()).id;
  const code = await generateMemberCode();
  const parentInfo = await db
    .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES ('Plain Settings Parent', ?, ?, 'parent', ?, 1, 1) RETURNING id")
    .get(code, code, familyId);
  const email = 'plain-settings-parent@example.com';
  const accountInfo = await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id")
    .get(parentInfo.id, email, hashPassword('testpassword123'));
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountInfo.id, parentRole.id);

  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/parent' });
  const cookie = loginRes.headers['set-cookie'];
  const res = await request(app).get('/parent').set('Cookie', cookie);
  assert.equal(res.status, 200);
  // A real request ("Homeschool family management tab on parent
  // portal. It needs to become its own portal") made the 'parent' role
  // reach TWO portals now (Parent + Family School Management - see
  // routes/portal-auth.js's own expandPortalRoles), so a parent-only
  // account sees the Switch Portal link too, even with one real role -
  // the Settings link below stays a plain link regardless (a later real
  // request made Switch Portal itself a plain link too, not a dropdown
  // - see this file's own test on the corner-link styling further
  // down).
  assert.match(res.text, /<a class="admin-corner-link" href="\/portal">/);
  // A later real request moved Parent Portal's own gear to the same
  // card-view settings hub Family School Management uses (test/family-
  // school-settings.test.js's own "Settings gear" test covers that hub
  // in full) - carries the same ?portal=parent tag (portal-nav.ejs's
  // own cornerPortalQuery comment) so a dual-role account's Settings
  // link stays on whichever portal it's currently viewing.
  assert.match(res.text, /href="\/parent\/family-school\/settings-hub\?portal=parent"/);
});

// A real request: "the teacher count on main admin portal homepage should
// show how many members are signed up for a teacher position on classes.
// If a member is teaching more than one class they are only counted
// once." Replaces the old count of distinct portal accounts holding the
// 'teacher' role, which had nothing to do with whether a member is
// actually assigned to teach a class at all.
test('Teacher count: distinct members assigned as teacher on class_staff, teaching 2+ classes counted once, assistants and teacher-role-only accounts excluded', async () => {
  const classId1 = (await db.prepare("INSERT INTO classes (day, hour_position, class_name) VALUES ('monday', 1, 'Art') RETURNING id").get()).id;
  const classId2 = (await db.prepare("INSERT INTO classes (day, hour_position, class_name) VALUES ('wednesday', 2, 'Science') RETURNING id").get()).id;

  const twoClassTeacherId = (await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Two Class Teacher', 'two-class-teacher-1', 'admin') RETURNING id").get()).id;
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(classId1, twoClassTeacherId);
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(classId2, twoClassTeacherId);

  const assistantId = (await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Just An Assistant', 'just-assistant-1', 'admin') RETURNING id").get()).id;
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'assistant')").run(classId1, assistantId);

  // Holds the Co-op Teacher Portal role but isn't assigned to teach any actual
  // class - should NOT count, unlike the old member_account_roles query.
  const portalOnlyId = (await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Portal Role Only', 'portal-role-only-1', 'admin') RETURNING id").get()).id;
  const portalAccountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'portal-role-only@example.com', ?, 'active', now_text()) RETURNING id")
      .get(portalOnlyId, hashPassword('testpassword123'))
  ).id;
  const teacherRole = await db.prepare("SELECT id FROM roles WHERE key = 'teacher'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(portalAccountId, teacherRole.id);

  const cookie = await loginAsMainAdmin();
  const res = await request(app).get('/main-admin').set('Cookie', cookie);
  assert.equal(res.status, 200);
  assert.match(res.text, /<span class="mah-member-value">1<\/span>\s*<span class="mah-member-label">Teachers<\/span>/);
});

// A real request: "admin count should be based off how many members are
// admins under the settings gear" - Settings > Admins
// (routes/main-admin.js's own /admins route) assigns members to Admin
// Positions (member_admin_positions), a completely different thing from
// holding the 'coop_admin'/'main_admin' PORTAL role (a login capability)
// the count used to read instead - a member can easily have one without
// the other.
test('Admin count: distinct active members holding an Admin Position (Settings > Admins), not accounts with a coop_admin/main_admin portal role', async () => {
  const positionId = (await db.prepare("INSERT INTO admin_positions (title, position) VALUES ('Treasurer', 0) RETURNING id").get()).id;
  const secondPositionId = (await db.prepare("INSERT INTO admin_positions (title, position) VALUES ('Secretary', 1) RETURNING id").get()).id;

  // Holds 2 admin positions - counted once.
  const twoPositionMemberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Two Position Admin', 'two-position-admin-1', 'admin', 1) RETURNING id").get()).id;
  await db.prepare('INSERT INTO member_admin_positions (member_id, admin_position_id) VALUES (?, ?)').run(twoPositionMemberId, positionId);
  await db.prepare('INSERT INTO member_admin_positions (member_id, admin_position_id) VALUES (?, ?)').run(twoPositionMemberId, secondPositionId);

  // Holds the Main Admin PORTAL role but no Admin Position - should NOT
  // count, unlike the old member_account_roles query.
  const portalOnlyId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Portal Role Only Admin', 'portal-only-admin-1', 'admin', 1) RETURNING id").get()).id;
  const portalAccountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'portal-only-admin@example.com', ?, 'active', now_text()) RETURNING id")
      .get(portalOnlyId, hashPassword('testpassword123'))
  ).id;
  const mainAdminRole = await db.prepare("SELECT id FROM roles WHERE key = 'main_admin'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(portalAccountId, mainAdminRole.id);

  const cookie = await loginAsMainAdmin();
  const res = await request(app).get('/main-admin').set('Cookie', cookie);
  assert.equal(res.status, 200);
  assert.match(res.text, /<span class="mah-member-value">1<\/span>\s*<span class="mah-member-label">Admins<\/span>/);
});

// A real request: "On desktop the blue buttons at the top for settings,
// portals and profile. The blue should also match the background blue
// of the app." Static CSS-content check (no inline color is ever set on
// these - the color lives purely in the stylesheet), same pattern as
// admin-mobile-topbar-compositing.test.js's own note on why.
test('The top-right My Profile/Settings/Switch Portal buttons use the app\'s own background blue, not the lighter logo blue', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'styles.css'), 'utf8');
  // Switch Portal is now a plain .admin-corner-link too (no more
  // .portal-switcher-details summary of its own - see this file's
  // earlier test), so one shared selector covers all three buttons.
  const match = /\.admin-page-corner-actions \.admin-corner-link \{([^}]*)\}/.exec(css);
  assert.ok(match, 'expected the .admin-page-corner-actions blue-buttons rule');
  assert.match(match[1], /background:\s*var\(--bg\)/, 'should reuse var(--bg), not var(--brand)');
});

// A real request: "Member count should be on member page as well. Make
// sure it's truly updated - it's showing 137 families and there are 134
// families." Empty families (no active member left) aren't counted, and
// the Members page shows the same numbers as the Homepage.
test('Families counts only families with an active member, and the Members page shows the same counts card', async () => {
  const { memberCounts } = require('../utils/memberCounts');
  const before = await memberCounts();
  await db.prepare("INSERT INTO families (name) VALUES ('Empty Count Family')").run();
  const archivedFam = (await db.prepare("INSERT INTO families (name) VALUES ('Archived Count Family') RETURNING id").get()).id;
  await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Gone Parent', 'gone-count-1', 'parent', ?, 0)").run(archivedFam);
  const liveFam = (await db.prepare("INSERT INTO families (name) VALUES ('Live Count Family') RETURNING id").get()).id;
  await db.prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES ('Live Parent', 'live-count-1', 'parent', ?)").run(liveFam);
  await db.prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES ('Live Kid', 'live-count-2', 'student', ?)").run(liveFam);

  const after = await memberCounts();
  assert.equal(after.familyCount, before.familyCount + 1, 'only the family with active members counts');
  assert.equal(after.parentCount, before.parentCount + 1);
  assert.equal(after.studentCount, before.studentCount + 1);

  const cookie = await loginAsMainAdmin();
  const card = (html) => html.slice(html.indexOf('member-counts-card'), html.indexOf('</section>', html.indexOf('member-counts-card')));
  const home = await request(app).get('/main-admin').set('Cookie', cookie);
  const members = await request(app).get('/main-admin/members').set('Cookie', cookie);
  assert.equal(members.status, 200);
  const familiesRe = new RegExp(`<span class="mah-member-value">${after.familyCount}</span>\\s*<span class="mah-member-label">Families</span>`);
  assert.match(card(home.text), familiesRe);
  assert.match(card(members.text), familiesRe);
  const values = (html) => [...card(html).matchAll(/mah-member-value">(\d+)</g)].map((m) => m[1]);
  assert.deepEqual(values(members.text), values(home.text), 'both pages show the same five numbers');
});

// A real request: "Pending requests on main admin homepage some of the
// grid lines are missing." The last row of the 3-across grid is filled
// out with blank cells so every grid line is drawn.
test('Pending Requests grid: the last row is always filled out to 3 cells', async () => {
  const cookie = await loginAsMainAdmin();
  const res = await request(app).get('/main-admin').set('Cookie', cookie);
  const grid = res.text.slice(res.text.indexOf('class="pr-card-grid"'), res.text.indexOf('</section>', res.text.indexOf('class="pr-card-grid"')));
  const cells = (grid.match(/class="pr-card-item[ "]/g) || []).length;
  assert.ok(cells > 0);
  assert.equal(cells % 3, 0, 'every row of the grid has 3 cells');
  assert.match(grid, /pr-card-filler/);
});
