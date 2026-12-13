// Missed Duty / No-Show > Warning Email Settings (utils/missedDutyWarnings.js):
// thresholds for no-shows and personal absences, a rich-text email with a
// preview, sent the day after a co-op day the family is registered for.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `missed-duty-warnings-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `missed-duty-warnings-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const emailProvider = require('../utils/emailProvider');
const warnings = require('../utils/missedDutyWarnings');
const { ensureDayMemberRosters } = require('../utils/classSchedule');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

const sent = [];
emailProvider.send = async (to, subject, body) => {
  sent.push({ to, subject, body });
  return { status: 'sent' };
};

async function loginAsAdmin() {
  const res = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  return res.headers['set-cookie'];
}

test('settings page has the thresholds, editor and preview, and saves', async () => {
  const cookie = await loginAsAdmin();
  const log = await request(app).get('/admin/logs?tab=missedduty').set('Cookie', cookie);
  assert.match(log.text, /href="\/admin\/logs\/missedduty\/warning-settings">Warning Email Settings</);
  const page = await request(app).get('/admin/logs/missedduty/warning-settings').set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /Send email after how many no-shows\?/);
  assert.match(page.text, /Send email after how many personal absences\?/);
  assert.match(page.text, /data-forum-editor/);
  assert.match(page.text, /Email Preview/);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const save = await request(app)
    .post('/admin/logs/missedduty/warning-settings')
    .set('Cookie', cookie)
    .type('form')
    .send({ _csrf: csrf, enabled: '1', noShowThreshold: '2', personalAbsenceThreshold: '3', subject: 'Heads up, {family_name}', body: '<p>You have {no_show_count} no-shows.</p><script>x</script>' });
  assert.equal(save.status, 302);
  const s = await warnings.getSettings();
  assert.equal(s.enabled, true);
  assert.equal(s.noShowThreshold, 2);
  assert.equal(s.personalAbsenceThreshold, 3);
  assert.doesNotMatch(s.bodyHtml, /script/);
});

test('emails a registered family once they reach the no-show number, only once per new incident', async () => {
  await warnings.saveSettings({ enabled: true, noShowThreshold: 2, personalAbsenceThreshold: 0, subject: 'Heads up, {family_name}', bodyHtml: '<p>{no_show_count} no-shows as of {date}</p>' });
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Warn Family') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Warn Parent', 'warn-p', 'parent', ?, 1) RETURNING id").get(fam)).id;
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, 'warn@example.com', ?, 'active')").run(parent, hashPassword('x-password-123'));
  const rosterId = (await ensureDayMemberRosters()).monday.parent;
  await db.prepare('INSERT INTO roster_members (roster_id, member_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(rosterId, parent);
  // Two Mondays with no check-in and no absence form.
  for (const d of ['2026-11-02', '2026-11-09']) await db.prepare('INSERT INTO roster_dates (roster_id, session_date) VALUES (?, ?) ON CONFLICT DO NOTHING').run(rosterId, d);

  sent.length = 0;
  // After the first Monday: only 1 no-show so far.
  assert.equal((await warnings.sendForSessionDate('2026-11-02')).sent, 0);
  const second = await warnings.sendForSessionDate('2026-11-09');
  assert.equal(second.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'warn@example.com');
  assert.equal(sent[0].subject, 'Heads up, Warn Family');
  assert.match(sent[0].body, /2 no-shows as of 11-9-2026/);

  // Same day again, or a later week with nothing new: no repeat.
  assert.equal((await warnings.sendForSessionDate('2026-11-09')).sent, 0);
  assert.equal((await warnings.sendForSessionDate('2026-11-16')).sent, 0);
  // A non-co-op day sends nothing.
  assert.equal((await warnings.sendForSessionDate('2026-11-10')).sent, 0);
});

// A real request: "Warning email for missed duty should also include
// missed setup/cleanup assignment."
test('a missed setup/cleanup assignment can trigger the warning, with its own count', async () => {
  await warnings.saveSettings({ enabled: true, noShowThreshold: 0, personalAbsenceThreshold: 0, missedSetupThreshold: 1, subject: 'Setup reminder', bodyHtml: '<p>{missed_setup_count} missed setup/cleanup</p>' });
  const page = await request(app).get('/admin/logs/missedduty/warning-settings').set('Cookie', await loginAsAdmin());
  assert.match(page.text, /Send email after how many missed setup\/cleanup assignments\?/);

  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Setup Warn Family') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Setup Warn Parent', 'setup-warn-p', 'parent', ?, 1) RETURNING id").get(fam)).id;
  await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, 'setupwarn@example.com', ?, 'active')").run(parent, hashPassword('x-password-123'));
  const rosterId = (await ensureDayMemberRosters()).monday.parent;
  await db.prepare('INSERT INTO roster_members (roster_id, member_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(rosterId, parent);
  const section = (await db.prepare("INSERT INTO task_list_sections (day, title) VALUES ('monday', 'Setup Team') RETURNING id").get()).id;
  const item = (await db.prepare("INSERT INTO task_list_items (section_id, description) VALUES (?, 'Set up chairs') RETURNING id").get(section)).id;
  // Assigned a setup job on 11-23, checked in for the day but never scanned the badge.
  await db.prepare("INSERT INTO setup_task_assignments (day, member_id, session_date, task_item_id) VALUES ('monday', ?, '2026-11-23', ?)").run(parent, item);
  await db.prepare("INSERT INTO attendance (member_id, roster_id, session_date, status, check_in_time) VALUES (?, ?, '2026-11-23', 'present', 1)").run(parent, rosterId);

  sent.length = 0;
  assert.equal((await warnings.sendForSessionDate('2026-11-23')).sent, 1);
  const mine = sent.find((m) => m.to === 'setupwarn@example.com');
  assert.ok(mine);
  assert.match(mine.body, /1 missed setup\/cleanup/);
});
