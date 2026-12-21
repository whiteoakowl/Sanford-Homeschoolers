// A real request: "For the setup/cleanup assignments shown to the members
// include the task they are assigned to. If they are not assigned to a
// task it should say please see your team leader."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `setup-public-tasks-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `setup-public-tasks-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.KIOSK_OPEN_ACCESS = '1';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { setTaskAssignment } = require('../utils/setup');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('the Setup/Cleanup quick link shows each member\'s task, or "Please see your team leader"', async () => {
  const future = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await db.prepare("INSERT INTO setup_dates (day, session_date) VALUES ('monday', ?)").run(future);
  const teamId = (await db.prepare("INSERT INTO setup_teams (day, title) VALUES ('monday', 'Tables Team')").run()).lastInsertRowid;
  const assigned = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Tasked Parent', 'tp1', 'parent', 1)").run()).lastInsertRowid;
  const unassigned = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Untasked Parent', 'up1', 'parent', 1)").run()).lastInsertRowid;
  for (const id of [assigned, unassigned]) await db.prepare('INSERT INTO setup_team_members (team_id, member_id) VALUES (?, ?)').run(teamId, id);
  const sectionId = (await db.prepare("INSERT INTO task_list_sections (day, title, team_id, position) VALUES ('monday', 'Tables Tasks', ?, 0)").run(teamId)).lastInsertRowid;
  await db.prepare("INSERT INTO task_list_items (section_id, description, position) VALUES (?, 'Fold chairs', 0)").run(sectionId);
  const wipeId = (await db.prepare("INSERT INTO task_list_items (section_id, description, position) VALUES (?, 'Wipe tables', 1)").run(sectionId)).lastInsertRowid;
  await setTaskAssignment('monday', assigned, future, 1, wipeId);

  const res = await request(app).get('/setup/monday');
  assert.equal(res.status, 200);
  const row = (name) => {
    const start = res.text.indexOf(`>${name}<`);
    return res.text.slice(start, res.text.indexOf('</div>', start));
  };
  assert.match(row('Tasked Parent'), /Task 2<\/strong> &middot; Wipe tables/);
  assert.doesNotMatch(row('Tasked Parent'), /Please see your team leader/);
  assert.match(row('Untasked Parent'), /Please see your team leader/);
});
