// A real request: "The message on each public class that says you must
// sign in to register for this class. Add student registration opens x x
// use the first date in the registration schedule for students."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `public-reg-opens-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `public-reg-opens-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const app = require('../server');
const db = require('../db');
const SiteRender = require('../public/js/site-render');
const registrationWindows = require('../utils/registrationWindows');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('the first student window in the Registration Schedule is the date shown', async () => {
  const sem = (await db.prepare("INSERT INTO semesters (title) VALUES ('Fall 2027') RETURNING id").get()).id;
  const grid = (await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Fall Monday', 'monday', ?) RETURNING id").get(sem)).id;
  const otherGrid = (await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id) VALUES ('Fall Tuesday', 'tuesday', ?) RETURNING id").get(sem)).id;
  assert.equal(await registrationWindows.firstStudentRegistrationOpens(grid), null);
  // Earlier, but only for teacher signups - not students.
  await registrationWindows.createWindow({ label: 'Teachers', opensAt: '2027-06-01T09:00', actionTypes: ['parent_teacher'] });
  // Earlier, but only for another grid.
  await registrationWindows.createWindow({ label: 'Tuesday', opensAt: '2027-06-15T09:00', classScheduleIds: [otherGrid], actionTypes: ['parent_register_student'] });
  await registrationWindows.createWindow({ label: 'Students later', opensAt: '2027-08-01T09:00', actionTypes: ['student_register_self'] });
  await registrationWindows.createWindow({ label: 'Families', opensAt: '2027-07-10T09:00', classScheduleIds: [grid], actionTypes: ['parent_register_student'] });
  assert.match(String(await registrationWindows.firstStudentRegistrationOpens(grid)), /^2027-07-10/);
  assert.match(String(await registrationWindows.firstStudentRegistrationOpens(otherGrid)), /^2027-06-15/);
});

test('each public class card and popup says when student registration opens', () => {
  const classes = [{ id: 1, className: 'Art', day: 'monday', dayLabel: 'Monday', hourPosition: 1, studentRegistrationOpensLabel: '7-10-2027' }, { id: 2, className: 'Choir', day: 'monday', dayLabel: 'Monday', hourPosition: 2 }];
  const classGrids = [{ day: 'monday', title: 'Monday', hours: [{ position: 1, label: 'Hour 1' }, { position: 2, label: 'Hour 2' }], rows: [{ room: 'Room 5', cells: [{ span: 1, classIds: [1] }, { span: 1, classIds: [2] }] }] }];
  const html = SiteRender.renderInner({ id: 'c1', type: 'classes', props: {} }, { data: { classes, classGrids }, editor: false });
  const card = html.slice(html.indexOf('popovertarget="wxc-c1-1"'), html.indexOf('</button>', html.indexOf('popovertarget="wxc-c1-1"')));
  assert.match(card, /must be signed in as a member\. Student registration opens 7\u201110\u20112027\.<\/p>/);
  const pop = html.slice(html.indexOf('id="wxc-c1-1" popover'));
  assert.match(pop, /Student registration opens 7\u201110\u20112027\./);
  const card2 = html.slice(html.indexOf('popovertarget="wxc-c1-2"'), html.indexOf('</button>', html.indexOf('popovertarget="wxc-c1-2"')));
  assert.doesNotMatch(card2, /Student registration opens/);
});

test('the public footer shows the Facebook symbol on Facebook blue', () => {
  const html = SiteRender.renderFooter({ site: { orgName: 'Co-op' }, footer: { facebook: 'https://facebook.com/coop', instagram: 'https://instagram.com/coop' } }, { year: 2027 });
  assert.match(html, /<a class="pf-social-facebook" href="https:\/\/facebook\.com\/coop"[^>]*aria-label="Facebook"><svg viewBox="0 0 24 24"[^>]*><path fill="#fff"/);
  assert.match(html, /<a class="pf-social-instagram"/);
  const css = fs.readFileSync(path.join(__dirname, '../public/css/public-footer.css'), 'utf8');
  assert.match(css, /\.pf-social a\.pf-social-facebook \{ background: #1877f2; \}/);
  assert.doesNotMatch(css.slice(css.indexOf('.pf-card {'), css.indexOf('}', css.indexOf('.pf-card {'))), /border-radius/, 'the footer is a full-width band, not a card');
});

test('public class times saved as "9:00 AM" read "9:00am", and a class with no limit says Unlimited spots', async () => {
  const sem = (await db.prepare("INSERT INTO semesters (title) VALUES ('Spring 2028') RETURNING id").get()).id;
  await db.prepare("INSERT INTO class_schedules (title, day_of_week, semester_id, visible_to_public) VALUES ('Spring Wednesday', 'wednesday', ?, 1)").run(sem);
  await db.prepare("INSERT INTO classes (day, hour_position, class_name, semester_id, start_time, end_time) VALUES ('wednesday', 1, 'Book Club', ?, '9:00 AM', '11:00 AM')").run(sem);
  const list = await require('../utils/classSchedule').publicShowcaseClasses();
  const club = list.find((c) => c.className === 'Book Club');
  assert.equal(club.timeText, '9:00am - 11:00am');
  assert.equal(club.spotsLabel, 'Unlimited spots');
  const html = SiteRender.renderInner({ id: 'c2', type: 'classes', props: {} }, { data: { classes: [club] }, editor: false });
  assert.doesNotMatch(html, /null/);
  assert.match(html, /<p class="wx-cc-line wx-class-seats is-open">Unlimited spots<\/p>/);
});
