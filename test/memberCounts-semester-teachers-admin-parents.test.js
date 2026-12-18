// Real requests: "Member count on all admin portals only count teachers
// for the default semester set in co-op admin portal" and "Even if a
// parent is listed as an admin. They are still included in all parent
// and/or primary parent settings."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `member-counts-semester-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `member-counts-semester-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const app = require('../server');
const db = require('../db');
const { memberCounts } = require('../utils/memberCounts');
const { createClass, addStaff } = require('../utils/classSchedule');
const { setActiveKioskSemesterId } = require('../utils/kioskSettings');
const { activeParentOptions, teacherMemberIds } = require('../utils/members');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

async function member(name, type) {
  return (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES (?, ?, ?, 1)").run(name, name, type)).lastInsertRowid;
}

test('teachers count only for the default semester; an admin parent counts as a parent', async () => {
  const before = await memberCounts();
  const { lastInsertRowid: fall } = await db.prepare("INSERT INTO semesters (title) VALUES ('Count Fall')").run();
  const { lastInsertRowid: spring } = await db.prepare("INSERT INTO semesters (title) VALUES ('Count Spring')").run();
  const fallTeacher = await member('Fall Teacher', 'parent');
  const springTeacher = await member('Spring Teacher', 'parent');
  const adminParent = await member('Admin Parent', 'admin');
  await addStaff(await createClass({ day: 'monday', hourPosition: 1, className: 'Fall Art', semesterId: fall }), fallTeacher, 'teacher');
  await addStaff(await createClass({ day: 'monday', hourPosition: 1, className: 'Spring Art', semesterId: spring }), springTeacher, 'teacher');

  await setActiveKioskSemesterId(spring);
  const after = await memberCounts();
  assert.equal(after.teacherCount, 1, 'only the Spring (default) teacher');
  assert.equal(after.parentCount - before.parentCount, 3, 'both parents plus the admin parent');

  assert.deepEqual([...(await teacherMemberIds(spring))], [springTeacher]);
  assert.ok((await activeParentOptions()).some((p) => p.id === adminParent), 'parent pickers list the admin parent');
});
