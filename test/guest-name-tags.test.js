// Design > Print > Guest Name Tags (utils/guestBadge.js): pick the family a
// guest is with, type their name, and the printed tag carries that
// family's setup/cleanup jobs and a parent's class schedule.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `guest-name-tags-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `guest-name-tags-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { createClass, addStaff } = require('../utils/classSchedule');
const { cleanGuestNames } = require('../utils/guestBadge');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function login() {
  const res = await request(app)
    .post('/login')
    .type('form')
    .send({ email: process.env.MAIN_ADMIN_EMAIL || 'mainadmin@coop.local', password: process.env.MAIN_ADMIN_PASSWORD || 'changeme123' });
  return res.headers['set-cookie'];
}

async function insertMember(fields) {
  const cols = Object.keys(fields);
  const info = await db.prepare(`INSERT INTO members (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => fields[c]));
  return info.lastInsertRowid;
}

let familyId;
let primaryId;
let secondId;

test('setup: a family with two parents, a setup/cleanup job and a class', async () => {
  familyId = (await db.prepare("INSERT INTO families (name) VALUES ('Guestly Family')").run()).lastInsertRowid;
  primaryId = await insertMember({ name: 'Pat Guestly', barcode: 'guestly-pat', member_type: 'parent', family_id: familyId, is_primary_parent: 1 });
  secondId = await insertMember({ name: 'Sam Guestly', barcode: 'guestly-sam', member_type: 'parent', family_id: familyId });
  const teamId = (await db.prepare("INSERT INTO setup_teams (day, title) VALUES ('monday', 'Chairs Crew')").run()).lastInsertRowid;
  await db.prepare('INSERT INTO setup_team_members (team_id, member_id) VALUES (?, ?)').run(teamId, secondId);

  const cookie = await login();
  const page = await request(app).get('/admin/schedule?tab=monday').set('Cookie', cookie);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  await request(app)
    .post('/admin/class-schedule/monday/edit')
    .set('Cookie', cookie)
    .type('form')
    .send({ labels: ['Hour 1', 'Hour 2', 'Hour 3', 'Hour 4'], startTimes: ['9:00 AM', '', '', ''], endTimes: ['9:45 AM', '', '', ''], _csrf: csrf });
  await addStaff(await createClass({ day: 'monday', hourPosition: 1, className: 'Pottery Basics', room: 'Room 7' }), primaryId, 'teacher');
  await addStaff(await createClass({ day: 'monday', hourPosition: 2, className: 'Chess Club', room: 'Room 9' }), secondId, 'teacher');
});

for (const [page, action] of [['/main-admin/name-tags?tab=print', '/main-admin/name-tags/print-guest'], ['/admin/design?tab=print', '/admin/design/print-guest']]) {
  test(`${page} offers Guest Name Tags with the family picker`, async () => {
    const cookie = await login();
    const res = await request(app).get(page).set('Cookie', cookie);
    assert.equal(res.status, 200);
    assert.match(res.text, /<option value="guestNameTags"[^>]*>Guest Name Tags<\/option>/);
    assert.match(res.text, new RegExp(`action="${action.replace(/\//g, '\\/')}"`));
    assert.match(res.text, new RegExp(`<option value="${familyId}">Guestly Family</option>`));
    const parents = JSON.parse(/<script id="guest-family-parents" type="application\/json">([\s\S]*?)<\/script>/.exec(res.text)[1]);
    assert.deepEqual(parents[familyId].map((p) => p.name), ['Pat Guestly', 'Sam Guestly'], 'primary parent listed first');
  });

  test(`${action} prints the guest with the family's jobs and the primary parent's schedule`, async () => {
    const cookie = await login();
    const page2 = await request(app).get('/main-admin/name-tags?tab=print').set('Cookie', cookie);
    const csrf = /name="csrf-token" content="([^"]*)"/.exec(page2.text)[1];
    const res = await request(app)
      .post(action)
      .set('Cookie', cookie)
      .type('form')
      .send({ familyId: String(familyId), guestNames: 'Grandma Rose Guestly', what: 'both', _csrf: csrf });
    assert.equal(res.status, 200);
    assert.match(res.text, />Grandma<\/span>/);
    assert.match(res.text, /Rose Guestly/);
    assert.match(res.text, /Monday - Chairs Crew/, "the family's setup/cleanup job copies over");
    const code = /data-barcode-value="(\d{6})"/.exec(res.text);
    assert.ok(code, 'the guest tag has its own 6-digit barcode, like a member tag');
    assert.match(res.text, new RegExp(`>ID#${code[1]}<`), 'and the matching ID#, like a member tag');
    assert.doesNotMatch(res.text, />Guest</);
    assert.match(res.text, /Pottery Basics/, "the primary parent's schedule copies over");
    assert.doesNotMatch(res.text, /Chess Club/);
    assert.doesNotMatch(res.text, /data-barcode-value="guestly-/, "never a parent's own barcode");
  });
}

test('copying the schedule from another parent, several guests, name tag only', async () => {
  const cookie = await login();
  const page = await request(app).get('/main-admin/name-tags?tab=print').set('Cookie', cookie);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const both = await request(app)
    .post('/main-admin/name-tags/print-guest')
    .set('Cookie', cookie)
    .type('form')
    .send({ familyId: String(familyId), guestNames: 'Aunt Mae\nUncle Bo', scheduleFromId: String(secondId), what: 'both', _csrf: csrf });
  assert.match(both.text, /Chess Club/);
  assert.doesNotMatch(both.text, /Pottery Basics/);
  assert.match(both.text, />Mae</);
  assert.match(both.text, />Bo</);

  const tagOnly = await request(app)
    .post('/main-admin/name-tags/print-guest')
    .set('Cookie', cookie)
    .type('form')
    .send({ familyId: String(familyId), guestNames: 'Aunt Mae', what: 'nameTag', _csrf: csrf });
  assert.equal(tagOnly.status, 200);
  assert.match(tagOnly.text, /Monday - Chairs Crew/);
  assert.doesNotMatch(tagOnly.text, /Pottery Basics/, 'no schedule card when printing the name tag only');

  const pdf = await request(app)
    .post('/main-admin/name-tags/print-guest/download.pdf')
    .set('Cookie', cookie)
    .type('form')
    .send({ familyId: String(familyId), guestNames: 'Aunt Mae', _csrf: csrf });
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers['content-type'], /pdf/);
});

test('missing family or name sends you back to the form with a message', async () => {
  const cookie = await login();
  const page = await request(app).get('/main-admin/name-tags?tab=print').set('Cookie', cookie);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const noFamily = await request(app).post('/main-admin/name-tags/print-guest').set('Cookie', cookie).type('form').send({ guestNames: 'Someone', _csrf: csrf });
  assert.equal(noFamily.status, 302);
  assert.match(noFamily.headers.location, /print=guestNameTags&error=Choose%20the%20family/);
  const noName = await request(app).post('/admin/design/print-guest').set('Cookie', cookie).type('form').send({ familyId: String(familyId), guestNames: '  ', _csrf: csrf });
  assert.equal(noName.status, 302);
  assert.match(noName.headers.location, /\/admin\/design\?tab=print&print=guestNameTags&error=/);
  assert.deepEqual(cleanGuestNames('  Ann   Lee \n\n Bo '), ['Ann Lee', 'Bo']);
});

test('a guest barcode checks in once and out once at the kiosk, and shows on the Guest Check Log', async () => {
  const cookie = await login();
  const page = await request(app).get('/main-admin/name-tags?tab=print').set('Cookie', cookie);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const printed = await request(app)
    .post('/main-admin/name-tags/print-guest')
    .set('Cookie', cookie)
    .type('form')
    .send({ familyId: String(familyId), guestNames: 'Cousin Kit', what: 'nameTag', _csrf: csrf });
  const code = /data-barcode-value="(\d{6})"/.exec(printed.text)[1];
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS n FROM members WHERE barcode = ? OR member_code = ?').get(code, code)).n, 0, 'no member shares the code');

  const unlock = await request(app).post('/kiosk/unlock').type('form').send({ pin: '0000', next: '/kiosk' });
  const kiosk = unlock.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
  const scan = (url) => request(app).post(url).set('Cookie', kiosk).type('form').send({ barcode: code });

  const outFirst = await scan('/kiosk/checkout/scan');
  assert.equal(outFirst.body.ok, false);
  assert.match(outFirst.body.message, /hasn't checked in yet/);

  const inRes = await scan('/kiosk/checkin/scan');
  assert.equal(inRes.body.ok, true);
  assert.match(inRes.body.message, /Welcome, Cousin Kit/);
  assert.equal((await scan('/kiosk/checkin/scan')).body.alreadyChecked, true);

  const outRes = await scan('/kiosk/checkout/scan');
  assert.equal(outRes.body.ok, true);
  assert.equal(outRes.body.memberType, 'guest');
  assert.match(outRes.body.message, /Thanks for visiting, Cousin Kit/);

  for (const url of ['/kiosk/checkin/scan', '/kiosk/checkout/scan']) {
    const again = await scan(url);
    assert.equal(again.body.ok, false, url);
    assert.match(again.body.message, /already been used/, url);
  }

  const log = await request(app).get('/admin/rosters?tab=guests').set('Cookie', cookie);
  assert.equal(log.status, 200);
  assert.match(log.text, /<h1>Guest Check Log<\/h1>/);
  assert.match(log.text, /Cousin Kit/);
  assert.match(log.text, new RegExp(`>${code}<`));
  assert.match(log.text, /Guestly Family/);
  const row = log.text.slice(log.text.indexOf('Cousin Kit'));
  assert.doesNotMatch(row.slice(0, row.indexOf('</tr>')), /<td data-label="Checked out">—<\/td>/, 'check-out time is logged');
  assert.match(log.text, /href="\/admin\/rosters\?tab=guests"/, 'the Attendance menu links to it');
});
