// Family School Management usage analytics (utils/featureUsage.js). A
// real request: "Show tracking on main admin portal under the family
// school management tab that shows how many people are using the
// different features, full analytics with counts and charts... Simply
// tracking usage." Counts only - never member content.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `fs-usage-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const usage = require('../utils/featureUsage');
const { todayISO } = require('../utils/dates');

test.before(() => app.ready);
test.after(() => {
  for (const s of ['', '-wal', '-shm']) fs.rmSync(`${testDbPath}${s}`, { force: true });
});

test('pages map to the right feature', () => {
  assert.equal(usage.featureForPath('/parent/family-school'), 'home');
  assert.equal(usage.featureForPath('/parent/family-school/attendance?month=2026-12'), 'attendance');
  assert.equal(usage.featureForPath('/parent/family-school/classes/5/lessons'), 'classes');
  assert.equal(usage.featureForPath('/parent/academics/diplomas'), 'diplomas');
  assert.equal(usage.featureForPath('/parent/academics'), 'transcripts');
  assert.equal(usage.featureForPath('/student/family-school/grades'), 'grades');
  assert.equal(usage.featureForPath('/parent/events'), null);
});

test('visits are counted per person and feature, and Main Admin sees counts and charts only', async () => {
  const account = await db.prepare("SELECT id FROM member_accounts WHERE email = 'mainadmin@coop.local'").get();
  await usage.recordVisit('attendance', account.id);
  await usage.recordVisit('attendance', account.id);
  await usage.recordVisit('journal', account.id, usage.isoDaysAgo(40));
  const row = await db.prepare("SELECT visits FROM feature_usage_daily WHERE feature = 'attendance' AND account_id = ? AND usage_date = ?").get(account.id, todayISO());
  assert.equal(Number(row.visits), 2);

  const r30 = await usage.usageReport(30);
  const att = r30.features.find((f) => f.key === 'attendance');
  assert.equal(att.users, 1);
  assert.equal(att.visits, 2);
  assert.equal(r30.features.find((f) => f.key === 'journal').users, 0, 'older than 30 days');
  assert.equal(r30.trend.length, 30);
  assert.equal(r30.trend[r30.trend.length - 1].users, 1);
  assert.equal((await usage.usageReport(90)).features.find((f) => f.key === 'journal').visits, 1);

  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/main-admin/family-school/usage').set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /Usage Analytics/);
  assert.match(page.text, /People Using Each Feature/);
  assert.match(page.text, /<svg viewBox/);
  assert.match(page.text, /href="\/main-admin\/family-school\/usage"/, 'nav subpage');
  assert.doesNotMatch(page.text, /mainadmin@coop\.local/, 'no member details');
});
