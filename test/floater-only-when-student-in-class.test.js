// A real request: "Parent Floater schedules should only be assigned if
// their student is assigned for a class that hour. Currently no students
// are assigned that semester, yet some parents have a floater assignments
// on their schedule already. They are only added to floater list if they
// aren't teaching or assisting that hour AND their student is signed for
// a class that hour."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `floater-only-student-hours-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `floater-only-student-hours-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const app = require('../server');
const db = require('../db');
const { createClass, setEnrollment, addStaff, syncDayMemberRosters } = require('../utils/classSchedule');
const { getListByDay, sectionsForList } = require('../utils/volunteers');
const { getMemberSchedule } = require('../utils/schedule');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function family(name) {
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(name)).lastInsertRowid;
  const parentId = (
    await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent) VALUES (?, ?, 'parent', ?, 1)").run(`${name} Parent`, `${name}-p`, familyId)
  ).lastInsertRowid;
  const studentId = (
    await db.prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES (?, ?, 'student', ?)").run(`${name} Kid`, `${name}-k`, familyId)
  ).lastInsertRowid;
  return { familyId, parentId, studentId };
}

async function floatHours(day, memberId) {
  const list = await getListByDay(day);
  const sections = await sectionsForList(list.id);
  const rows = await db.prepare('SELECT section_id FROM volunteer_members WHERE volunteer_list_id = ? AND member_id = ?').all(list.id, memberId);
  return rows.map((r) => sections.find((s) => s.id === r.section_id).position).sort();
}

test('a parent floats only the hours their student is in class and they are not teaching or assisting', async () => {
  const { parentId, studentId } = await family('Rule Family');
  const h1 = await createClass({ day: 'monday', hourPosition: 1, className: 'Rule Hour 1' });
  const h2 = await createClass({ day: 'monday', hourPosition: 2, className: 'Rule Hour 2' });
  const h4 = await createClass({ day: 'monday', hourPosition: 4, className: 'Rule Hour 4' });
  await setEnrollment(h1, [studentId]);
  await setEnrollment(h2, [studentId]);
  await setEnrollment(h4, [studentId]);
  // Hours 1, 2 and 4 - not the gap hour 3, when the student isn't in class.
  assert.deepEqual(await floatHours('monday', parentId), [1, 2, 4]);

  await addStaff(h2, parentId, 'teacher');
  assert.deepEqual(await floatHours('monday', parentId), [1, 4], 'teaching hour 2, so not floating it');

  const schedule = await getMemberSchedule(parentId);
  const floaterHours = schedule.byDay.monday.filter((r) => r.class_name === 'Floater').map((r) => r.class_number);
  assert.deepEqual(floaterHours, [1, 4]);
});

test('a parent whose student is in no class has no floater hours, and an old assignment comes off their schedule', async () => {
  const { parentId } = await family('No Class Family');
  const list = await getListByDay('wednesday');
  const section = (await sectionsForList(list.id))[0];
  // Left over from before this rule.
  await db.prepare("INSERT INTO volunteer_members (volunteer_list_id, member_id, section_id, rank) VALUES (?, ?, ?, 'sometimes')").run(list.id, parentId, section.id);

  let schedule = await getMemberSchedule(parentId);
  assert.ok(!(schedule.byDay.wednesday || []).some((r) => r.class_name === 'Floater'), 'not shown on their schedule');

  await syncDayMemberRosters('wednesday');
  assert.deepEqual(await floatHours('wednesday', parentId), [], 'and the next sync takes them off the floater list');
  schedule = await getMemberSchedule(parentId);
  assert.ok(!(schedule.byDay.wednesday || []).some((r) => r.class_name === 'Floater'));
});
