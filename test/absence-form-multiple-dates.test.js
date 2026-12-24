// A real request: "Be able to select more than one date on the absence
// form. It will appear on the absence log as seperate entries."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `absence-multi-date-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `absence-multi-date-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.KIOSK_OPEN_ACCESS = '1';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { formatDateLabel, formatDateShort } = require('../utils/dates');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('the form offers Add Another Date', async () => {
  const res = await request(app).get('/absence');
  assert.equal(res.status, 200);
  assert.match(res.text, /id="absence-add-date"/);
  assert.match(res.text, /name="sessionDate" type="date"/);
});

test('several dates are each recorded on their own and listed separately on the Absence/Late Log', async () => {
  const dates = ['2027-02-01', '2027-02-08', '2027-02-15'];
  const parentId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Multi Date Parent', 'mdp1', 'parent', 1)").run()).lastInsertRowid;
  const rosterId = (await db.prepare("INSERT INTO rosters (name, category, schedule_day) VALUES ('Multi Date Roster', 'Parent', 'monday')").run()).lastInsertRowid;
  await db.prepare('INSERT INTO roster_members (roster_id, member_id) VALUES (?, ?)').run(rosterId, parentId);
  // Only the first two dates are class days for this roster.
  for (const d of dates.slice(0, 2)) await db.prepare('INSERT INTO roster_dates (roster_id, session_date) VALUES (?, ?)').run(rosterId, d);

  const res = await request(app)
    .post('/absence/submit')
    .type('form')
    .send({ type: 'absence', parentId: String(parentId), studentIds: [String(parentId)], sessionDate: [dates[1], dates[0], dates[2], dates[0]], reasonCategory: 'medical', reason: 'Surgery recovery' });
  assert.equal(res.status, 200);
  assert.match(res.text, new RegExp(`Absence recorded for Multi Date Parent on ${formatDateLabel(dates[0])}\\.`));
  assert.match(res.text, new RegExp(`Absence recorded for Multi Date Parent on ${formatDateLabel(dates[1])}\\.`));
  assert.match(res.text, new RegExp(`No class meets on ${formatDateLabel(dates[2])}`));

  const rows = await db.prepare('SELECT session_date AS d FROM absence_submissions WHERE member_id = ? ORDER BY session_date').all(parentId);
  assert.deepEqual(rows.map((r) => r.d), dates.slice(0, 2), 'one entry per class date, the duplicate date only once');

  const login = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const log = await request(app).get('/admin/logs?tab=absence').set('Cookie', login.headers['set-cookie']);
  assert.equal(log.status, 200);
  // Each date is its own entry: filtering the log to one date shows it.
  for (const d of dates.slice(0, 2)) {
    const one = await request(app).get(`/admin/logs?tab=absence&date=${d}`).set('Cookie', login.headers['set-cookie']);
    assert.match(one.text, /Multi Date Parent/, `entry for ${d}`);
    assert.match(one.text, new RegExp(formatDateShort(d)));
  }
});

test('a bad date is refused', async () => {
  const parentId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Bad Date Parent', 'bdp1', 'parent', 1)").run()).lastInsertRowid;
  const res = await request(app).post('/absence/submit').type('form').send({ type: 'absence', parentId: String(parentId), studentIds: [String(parentId)], sessionDate: ['2027-02-01', 'nope'], reasonCategory: 'personal', reason: 'x' });
  assert.match(res.text, /Please choose a class date\./);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM absence_submissions WHERE member_id = ?').get(parentId)).n, 0);
});
