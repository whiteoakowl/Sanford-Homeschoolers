// A real request: "On the attendance sheets at the end of each member row
// count how many p, a and no show." A No Show is a session that has
// already happened (today or earlier) with nothing marked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `attendance-row-totals-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `attendance-row-totals-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { rowTotals } = require('../utils/rosterGrid');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('rowTotals counts P, L, A, and past blank sessions as No Show (future blanks are not)', () => {
  const cells = [
    { date: '2026-01-05', tag: 'P' },
    { date: '2026-01-12', tag: 'A' },
    { date: '2026-01-19', tag: null },
    { date: '2026-01-26', tag: 'L' },
    { date: '2026-02-02', tag: 'P' },
    { date: '2026-03-02', tag: null },
  ];
  assert.deepEqual(rowTotals(cells, '2026-02-15'), { present: 2, late: 1, absent: 1, noShow: 1, today: '2026-02-15' });
  assert.equal(rowTotals(cells, '2026-03-02').noShow, 2, 'a blank session today counts');
});

test('the Attendance grid and its print page end each member row with P, L, A and No Show totals', async () => {
  const cookie = (await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' })).headers['set-cookie'];
  await request(app).get('/admin/rosters?tab=monday-student').set('Cookie', cookie);
  const rosterId = (await db.prepare("SELECT id FROM rosters WHERE category = 'Class Schedule' AND schedule_day = 'monday' AND name LIKE '%Student%'").get()).id;
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type) VALUES ('Tally Student', 'tally-student', 'student') RETURNING id").get()).id;
  await db.prepare('INSERT INTO roster_members (roster_id, member_id) VALUES (?, ?)').run(rosterId, memberId);
  for (const d of ['2020-01-06', '2020-01-13', '2020-01-20', '2020-01-27', '2099-01-05']) {
    await db.prepare('INSERT INTO roster_dates (roster_id, session_date) VALUES (?, ?) ON CONFLICT DO NOTHING').run(rosterId, d);
  }
  await db.prepare("INSERT INTO attendance (member_id, roster_id, session_date, status) VALUES (?, ?, '2020-01-06', 'present')").run(memberId, rosterId);
  await db.prepare("INSERT INTO attendance (member_id, roster_id, session_date, status) VALUES (?, ?, '2020-01-13', 'present')").run(memberId, rosterId);
  await db.prepare("INSERT INTO attendance (member_id, roster_id, session_date, status) VALUES (?, ?, '2020-01-20', 'absent')").run(memberId, rosterId);

  const page = await request(app).get('/admin/rosters?tab=monday-student').set('Cookie', cookie);
  assert.match(page.text, /<th class="roster-row-totals-head">Totals<\/th>/);
  const row = /Tally Student[^]*?<td class="roster-row-totals"[^]*?<\/td>/.exec(page.text)[0];
  const count = (key) => new RegExp(`data-total="${key}">(\\d+)<`).exec(row)[1];
  assert.equal(count('present'), '2');
  assert.equal(count('absent'), '1');
  assert.equal(count('noShow'), '1', '2020-01-27 had nothing marked; the 2099 session has not happened yet');
  assert.match(row, /No Show/);

  const print = await request(app).get('/admin/rosters/print?tab=monday-student').set('Cookie', cookie);
  assert.equal(print.status, 200);
  assert.match(print.text, /Tally Student[^]*?data-total="noShow">1</, 'the printed sheet has the totals too');
});
