// A real request: "The setup/cleanup task list should be the same each
// semester and it edits across all semesters." A day has one shared
// task list (task_list_sections.semester_id NULL) that every semester's
// Task List page shows and edits; a new semester makes no copy; each
// semester's own team with the same name finds the same tasks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `setup-task-list-shared-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `setup-task-list-shared-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { taskListSectionsForDay, taskSectionForTeam } = require('../utils/taskList');
const { assignMissingSemesterData } = require('../utils/semesterAssignment');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('one task list per day, shown and edited the same from every semester', async () => {
  const cookie = (await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' })).headers['set-cookie'];
  const settings = await request(app).get('/admin/schedule?tab=settings').set('Cookie', cookie);
  const csrf = csrfOf(settings.text);
  await request(app).post('/admin/schedule/semesters').set('Cookie', cookie).type('form').send({ _csrf: csrf, title: 'Fall 2026 Shared' });
  const fall = (await db.prepare("SELECT id FROM semesters WHERE title = 'Fall 2026 Shared'").get()).id;
  const fallTeam = (await db.prepare("INSERT INTO setup_teams (day, title, semester_id) VALUES ('wednesday', 'Team 1', ?) RETURNING id").get(fall)).id;

  // Created while viewing Fall.
  await request(app).post(`/admin/setup/wednesday/tasks/new?semesterId=${fall}`).set('Cookie', cookie).type('form').send({ _csrf: csrf, title: 'Kitchen', teamId: fallTeam });
  const section = (await taskListSectionsForDay('wednesday', fall)).find((s) => s.title === 'Kitchen');
  assert.ok(section);
  assert.equal(section.semester_id, null, 'stored as the shared list');
  await request(app).post(`/admin/setup/wednesday/tasks/add-item?semesterId=${fall}`).set('Cookie', cookie).type('form').send({ _csrf: csrf, sectionId: section.id, description: 'Wipe counters' });

  // A new semester makes no copy and shows the same list.
  await request(app).post('/admin/schedule/semesters').set('Cookie', cookie).type('form').send({ _csrf: csrf, title: 'Spring 2027 Shared' });
  const spring = (await db.prepare("SELECT id FROM semesters WHERE title = 'Spring 2027 Shared'").get()).id;
  assert.equal(Number((await db.prepare("SELECT COUNT(*) AS c FROM task_list_sections WHERE title = 'Kitchen'").get()).c), 1, 'no per-semester copy');
  const springView = (await taskListSectionsForDay('wednesday', spring)).find((s) => s.title === 'Kitchen');
  assert.equal(springView.id, section.id);
  assert.deepEqual(springView.items.map((i) => i.description), ['Wipe counters']);

  // Editing from Spring shows up in Fall.
  await request(app).post(`/admin/setup/wednesday/tasks/add-item?semesterId=${spring}`).set('Cookie', cookie).type('form').send({ _csrf: csrf, sectionId: section.id, description: 'Mop floor' });
  const fallView = (await taskListSectionsForDay('wednesday', fall)).find((s) => s.title === 'Kitchen');
  assert.deepEqual(fallView.items.map((i) => i.description), ['Wipe counters', 'Mop floor']);
  const page = await request(app).get(`/admin/setup/wednesday/tasks?semesterId=${spring}`).set('Cookie', cookie);
  assert.match(page.text, /Mop floor/);

  // Spring's own "Team 1" shows as the linked team and finds the same tasks.
  const springTeam = (await db.prepare("INSERT INTO setup_teams (day, title, semester_id) VALUES ('wednesday', 'Team 1', ?) RETURNING id").get(spring)).id;
  const springLinked = (await taskListSectionsForDay('wednesday', spring)).find((s) => s.title === 'Kitchen');
  assert.equal(springLinked.team_id, springTeam);
  assert.equal((await taskSectionForTeam(springTeam)).id, section.id);
  assert.equal((await taskSectionForTeam(fallTeam)).id, section.id);

  // "Connect missing data to a semester" leaves the shared list alone.
  await assignMissingSemesterData(spring);
  assert.equal((await db.prepare('SELECT semester_id FROM task_list_sections WHERE id = ?').get(section.id)).semester_id, null);
});

test('the one-time migration keeps the active semester\'s copy as the shared list and hides the others', async () => {
  const a = (await db.prepare("INSERT INTO semesters (title) VALUES ('Old A') RETURNING id").get()).id;
  const b = (await db.prepare("INSERT INTO semesters (title) VALUES ('Old B') RETURNING id").get()).id;
  const secA = (await db.prepare("INSERT INTO task_list_sections (day, title, position, semester_id) VALUES ('friday', 'Copy A', 0, ?) RETURNING id").get(a)).id;
  const secB = (await db.prepare("INSERT INTO task_list_sections (day, title, position, semester_id) VALUES ('friday', 'Copy B', 0, ?) RETURNING id").get(b)).id;
  const itemA = (await db.prepare("INSERT INTO task_list_items (section_id, description, position, barcode) VALUES (?, 'A task', 0, '900001') RETURNING id").get(secA)).id;
  await db.prepare("INSERT INTO misc_badges (badge_type, badge_number, title, barcode, task_item_id, semester_id) VALUES ('setupCleanup', '900001', 'A', '900001', ?, ?)").run(itemA, a);
  await db.prepare("INSERT INTO app_settings (key, value) VALUES ('kiosk_active_semester_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(b));

  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261231320000_shared_task_list.sql'), 'utf8');
  await db.prepare(sql).run();

  assert.equal((await db.prepare('SELECT semester_id FROM task_list_sections WHERE id = ?').get(secB)).semester_id, null, 'the active semester\'s copy is shared');
  assert.equal((await db.prepare('SELECT semester_id FROM task_list_sections WHERE id = ?').get(secA)).semester_id, a, 'the other copy stays, hidden');
  assert.deepEqual((await taskListSectionsForDay('friday', a)).map((s) => s.title), ['Copy B']);
  assert.equal(await db.prepare('SELECT 1 FROM misc_badges WHERE task_item_id = ?').get(itemA), undefined, 'the hidden copy\'s badge is gone');
});
