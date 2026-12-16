// Coverage for a real request: "Teacher portal. When clicking on a class
// they view the class like a student portal or parent portal would and
// they can click through assignment and such. This way they can use the
// lesson plans in class as well for easy access. Then teacher portal has
// an edit class button that goes to a page where they can edit their
// class information lesson plans etc." Reuses the exact same read-only
// "staff viewing their own class" page Parent Portal's own Classroom
// Dashboard already built for a teacher/assistant with no child involved
// (routes/parent-portal.js's own ?viewer=parent-<id> branch) - this is
// that same behavior natively on Co-op Teacher Portal's own GET /classes/:id,
// with the old roster/assignment-management page moved to its own
// GET /classes/:id/edit behind an "Edit Class" button.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `teacher-class-detail-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `teacher-class-detail-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');
const { createClass } = require('../utils/classSchedule');
const { createAssignment, createContentItem } = require('../utils/academics');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

let teacherCounter = 0;
async function loginTeacher(classIds) {
  teacherCounter += 1;
  const code = await generateMemberCode();
  const memberId = (
    await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES ('Class Detail Teacher', ?, ?, 'parent', 1) RETURNING id").get(code, code)
  ).id;
  for (const classId of classIds) {
    await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(classId, memberId);
  }
  const email = `class-detail-teacher-${teacherCounter}@example.com`;
  const accountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id")
      .get(memberId, email, hashPassword('testpassword123'))
  ).id;
  const teacherRole = await db.prepare("SELECT id FROM roles WHERE key = 'teacher'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, teacherRole.id);
  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/teacher' });
  return loginRes.headers['set-cookie'];
}

test('clicking a class lands on the read-only view page (Details/Lessons/Attendance/Chat/Grades tabs), with an Edit Class button', async () => {
  const classId = await createClass({ day: 'monday', hourPosition: 1, className: 'Nature Study', room: 'Room 2' });
  const cookie = await loginTeacher([classId]);

  const page = await request(app).get(`/teacher/classes/${classId}`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, />Nature Study<\/h1>/);
  assert.match(page.text, /class="roster-action-btn[^"]*" href="\/teacher\/classes\/\d+\/edit">Edit Class</);
  assert.match(page.text, /class="view-tab active" href="\?tab=details">Details/);
  assert.match(page.text, /href="\?tab=lessons">Lessons/);
  // A later real request: "the tabs should be details, lessons,
  // Attendance, chat and grades" - in that order. Scoped to this page's
  // own .view-tabs row, not the sidebar.
  const viewTabsSection = /<div class="view-tabs no-print">[\s\S]*?<\/div>/.exec(page.text)[0];
  const tabLabels = [...viewTabsSection.matchAll(/class="view-tab[^"]*" href="\?tab=\w+">(\w+)</g)].map((m) => m[1]);
  assert.deepEqual(tabLabels, ['Details', 'Lessons', 'Attendance', 'Chat', 'Grades']);
  assert.doesNotMatch(viewTabsSection, />Assignments</);
  // The old page's own content (roster table, New Assignment form) should
  // not be what clicking the class shows any more.
  assert.doesNotMatch(page.text, /No students enrolled yet\./);
});

test('the Details tab shows the same class-info fields the student/parent view already does', async () => {
  const classId = await createClass({
    day: 'wednesday', hourPosition: 2, className: 'Pottery', room: 'Studio B',
    startDate: '2026-09-01', endDate: '2026-12-01', description: 'Hands-on pottery.',
  });
  const cookie = await loginTeacher([classId]);
  const page = await request(app).get(`/teacher/classes/${classId}?tab=details`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /Studio B/);
  assert.match(page.text, /9-1-2026/);
  assert.match(page.text, /12-1-2026/);
  assert.match(page.text, /Hands-on pottery\./);
});

test('the Lessons tab shows the class\'s own lessons and lets the teacher click through a content item, read-only', async () => {
  const classId = await createClass({ day: 'monday', hourPosition: 3, className: 'Lessons Class' });
  const cookie = await loginTeacher([classId]);
  const assignmentId = await createAssignment({ classId, className: 'Lessons Class', title: 'Week One', createdByAccountId: null });
  const contentItemId = await createContentItem({ assignmentId, type: 'text', title: 'Reading', body: 'Some text content.' });

  const lessonsTab = await request(app).get(`/teacher/classes/${classId}?tab=lessons`).set('Cookie', cookie);
  assert.equal(lessonsTab.status, 200);
  assert.match(lessonsTab.text, /Week One/);
  assert.match(lessonsTab.text, new RegExp(`href="/teacher/content/${contentItemId}"`));

  const detail = await request(app).get(`/teacher/content/${contentItemId}`).set('Cookie', cookie);
  assert.equal(detail.status, 200);
  assert.match(detail.text, /Some text content\./);
  assert.match(detail.text, new RegExp(`href="/teacher/classes/${classId}\\?tab=lessons"`), 'expected a back link to the Lessons tab');
  // Read-only: no Mark Complete / submission controls (canTakeQuiz is
  // always false in this staff view - no student to complete this for).
  assert.doesNotMatch(detail.text, /Mark Complete/);
});

test('GET /teacher/content/:id 404s for a content item outside this teacher\'s own classes', async () => {
  const outsiderClassId = await createClass({ day: 'monday', hourPosition: 4, className: 'Not My Class' });
  const assignmentId = await createAssignment({ classId: outsiderClassId, className: 'Not My Class', title: 'Secret Lesson', createdByAccountId: null });
  const contentItemId = await createContentItem({ assignmentId, type: 'text', title: 'Secret', body: 'nope' });

  const myClassId = await createClass({ day: 'wednesday', hourPosition: 1, className: 'My Own Class' });
  const cookie = await loginTeacher([myClassId]);

  const res = await request(app).get(`/teacher/content/${contentItemId}`).set('Cookie', cookie);
  assert.equal(res.status, 404);
});

// A real request: "Edit class button shows class time, day, room, cost
// in a clean list. Allows teacher to change title, description, supply
// list." And "a button called add/edit lesson plan next to edit class".
test('Edit Class saves only title, description and supply list (no Class Info list)', async () => {
  const classId = await createClass({ day: 'wednesday', hourPosition: 3, className: 'Edit Me Class', room: 'Room 12', startTime: '10:00 AM', endTime: '10:50 AM', priceCents: 1500 });
  const cookie = await loginTeacher([classId]);
  const page = await request(app).get(`/teacher/classes/${classId}/edit`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Edit Edit Me Class<\/h1>/);
  assert.doesNotMatch(page.text, /Class Info/);
  assert.match(page.text, new RegExp(`href="/teacher/classes/${classId}">`), 'expected a back link to the class page');

  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const save = await request(app).post(`/teacher/classes/${classId}/edit`).set('Cookie', cookie).type('form')
    .send({ _csrf: csrf, className: 'Renamed Class', description: '<p>New words</p>', supplyList: 'Glue', room: 'Hacked Room' });
  assert.equal(save.status, 302);
  const row = await db.prepare('SELECT class_name, description, supply_list, room, price_cents FROM classes WHERE id = ?').get(classId);
  assert.equal(row.class_name, 'Renamed Class');
  assert.match(row.description, /New words/);
  assert.equal(row.supply_list, 'Glue');
  assert.equal(row.room, 'Room 12', 'room stays admin-only');
  assert.equal(row.price_cents, 1500);
});

// A real request: Add/Edit Lesson Plan opens the class's Lesson Plan page
// (or a "no lesson plan yet" popup first). "Add Lesson" saves a lesson
// that shows as a bar; opening a bar shows that lesson's own Add
// Assignments and its assignments. Submit for Admin Approval sends every
// draft lesson to the admins' approval log.
test('Lesson Plan page: Add Lesson makes a bar, each lesson has its own assignments, Submit sends drafts for approval', async () => {
  const classId = await createClass({ day: 'wednesday', hourPosition: 2, className: 'Plan Me Class' });
  const cookie = await loginTeacher([classId]);
  const page = await request(app).get(`/teacher/classes/${classId}`).set('Cookie', cookie);
  assert.match(page.text, /There is no lesson plan for this class\. Would you like to create a new one\?/);
  assert.match(page.text, />Yes<\/button>/);
  assert.match(page.text, />Cancel<\/button>/);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];

  const yes = await request(app).post(`/teacher/classes/${classId}/lesson-plan`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.match(yes.headers.location, new RegExp(`^/teacher/classes/${classId}/lesson-plan\\?`));
  const empty = await request(app).get(`/teacher/classes/${classId}/lesson-plan`).set('Cookie', cookie);
  assert.equal(empty.status, 200);
  assert.match(empty.text, /\+ Add Lesson/);
  assert.match(empty.text, /id="add-lesson-dialog"/);

  const add = async (title) => {
    const res = await request(app).post(`/teacher/classes/${classId}/assignments`).set('Cookie', cookie).type('form')
      .send({ _csrf: csrf, title, description: `${title} notes`, openDate: '2027-01-04', closeDate: '2027-01-29' });
    assert.equal(res.status, 302);
    return res;
  };
  const r1 = await add('Week 1: Trees');
  const lesson1 = await db.prepare('SELECT * FROM class_assignments WHERE class_id = ? AND title = ?').get(classId, 'Week 1: Trees');
  assert.equal(lesson1.approval_status, 'draft');
  assert.equal(lesson1.close_date, '2027-01-29');
  assert.match(r1.headers.location, new RegExp(`^/teacher/classes/${classId}/lesson-plan/${lesson1.id}\\?`));
  await add('Week 2: Birds');
  const lesson2 = await db.prepare('SELECT * FROM class_assignments WHERE class_id = ? AND title = ?').get(classId, 'Week 2: Birds');

  // Assignments added from lesson 2's bar land on lesson 2 and come back to its open bar.
  const returnTo = `/teacher/classes/${classId}/lesson-plan/${lesson2.id}`;
  const content = await request(app).post(`/teacher/assignments/${lesson2.id}/content`).set('Cookie', cookie).type('form')
    .send({ _csrf: csrf, type: 'text', title: 'Bird Watch', body: 'Spot three birds.', returnTo });
  assert.match(content.headers.location, new RegExp(`^${returnTo}\\?notice=`));
  const { contentItemsForAssignment } = require('../utils/academics');
  assert.equal((await contentItemsForAssignment(lesson1.id)).length, 0);
  assert.deepEqual((await contentItemsForAssignment(lesson2.id)).map((i) => i.title), ['Bird Watch']);

  const plan = await request(app).get(returnTo).set('Cookie', cookie);
  assert.match(plan.text, new RegExp(`<details class="lesson-plan-bar" id="lesson-${lesson2.id}" open>`));
  assert.match(plan.text, new RegExp(`<details class="lesson-plan-bar" id="lesson-${lesson1.id}" >`));
  assert.match(plan.text, new RegExp(`id="add-content-dialog-${lesson1.id}"`));
  assert.match(plan.text, new RegExp(`id="add-content-dialog-${lesson2.id}"`));
  assert.match(plan.text, /Bird Watch/);
  assert.match(plan.text, /Submit for Admin Approval/);
  // A posted returnTo that isn't a Lesson Plan page is ignored.
  const evil = await request(app).post(`/teacher/assignments/${lesson2.id}/content`).set('Cookie', cookie).type('form')
    .send({ _csrf: csrf, type: 'text', title: 'X', body: 'x', returnTo: 'https://evil.example.com' });
  assert.match(evil.headers.location, new RegExp(`^/teacher/assignments/${lesson2.id}\\?`));

  const classPage = await request(app).get(`/teacher/classes/${classId}`).set('Cookie', cookie);
  assert.match(classPage.text, new RegExp(`href="/teacher/classes/${classId}/lesson-plan">Add/Edit Lesson Plan<`));

  const submit = await request(app).post(`/teacher/classes/${classId}/lesson-plan/submit`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.match(decodeURIComponent(submit.headers.location), /Submitted 2 lessons for admin approval/);
  const statuses = await db.prepare('SELECT approval_status FROM class_assignments WHERE class_id = ? ORDER BY id').all(classId);
  assert.deepEqual(statuses.map((r) => r.approval_status), ['pending', 'pending']);
  assert.doesNotMatch((await request(app).get(`/teacher/classes/${classId}/lesson-plan`).set('Cookie', cookie)).text, /<button type="submit" class="roster-action-btn">Submit for Admin Approval/);
});

test('Chat tab is always there - with chat off it says so instead - and posting a message works', async () => {
  const classId = await createClass({ day: 'wednesday', hourPosition: 4, className: 'Chat Class', allowParentChat: true });
  const cookie = await loginTeacher([classId]);

  const page = await request(app).get(`/teacher/classes/${classId}`).set('Cookie', cookie);
  assert.match(page.text, /href="\?tab=chat">Chat/);

  const noChatClassId = await createClass({ day: 'monday', hourPosition: 2, className: 'No Chat Class', allowParentChat: false });
  const cookie2 = await loginTeacher([noChatClassId]);
  const page2 = await request(app).get(`/teacher/classes/${noChatClassId}`).set('Cookie', cookie2);
  assert.match(page2.text, /href="\?tab=chat">Chat/);
  const offTab = await request(app).get(`/teacher/classes/${noChatClassId}?tab=chat`).set('Cookie', cookie2);
  assert.match(offTab.text, /Chat is turned off for this class/);

  const csrfMatch = /name="csrf-token" content="([^"]*)"/.exec(page.text);
  await request(app)
    .post(`/teacher/classes/${classId}/chat`)
    .set('Cookie', cookie)
    .type('form')
    .send({ body: 'Hello class', _csrf: csrfMatch[1] });
  const chatTab = await request(app).get(`/teacher/classes/${classId}?tab=chat`).set('Cookie', cookie);
  assert.match(chatTab.text, /Hello class/);
});

test('Attendance tab shows today\'s attendance with Check In/Out, and Grades tab lists lessons with graded counts', async () => {
  const classId = await createClass({ day: 'monday', hourPosition: 5, className: 'Tabs Class', room: 'Room 11' });
  const cookie = await loginTeacher([classId]);
  await createAssignment({ classId, className: 'Tabs Class', title: 'Pond Life', approvalStatus: 'draft' });

  const attendance = await request(app).get(`/teacher/classes/${classId}?tab=attendance`).set('Cookie', cookie);
  assert.equal(attendance.status, 200);
  assert.match(attendance.text, /class="view-tab active" href="\?tab=attendance">Attendance/);
  assert.match(attendance.text, new RegExp(`href="/teacher/classes/${classId}/scan\\?mode=checkin"`));
  assert.match(attendance.text, new RegExp(`href="/teacher/classes/${classId}/scan\\?mode=checkout"`));

  const grades = await request(app).get(`/teacher/classes/${classId}?tab=grades`).set('Cookie', cookie);
  assert.equal(grades.status, 200);
  assert.match(grades.text, /class="view-tab active" href="\?tab=grades">Grades/);
  assert.match(grades.text, /Pond Life/);
  assert.match(grades.text, /0 \/ 0/);
  assert.match(grades.text, /href="\/teacher\/assignments\/\d+">Grade</);
});

// A real request: "Add a button that says print class roster. Add a button
// the says view class allergies/medical notes. Edit class button and print
// buttons should be on the same row. Add lesson plan and add sub plan
// buttons should be on the same row."
test('class page: Edit Class, Print Class Roster and Allergies/Medical on one row; lesson plan and sub plan on the next', async () => {
  const classId = await createClass({ day: 'monday', hourPosition: 3, className: 'Roster Class', room: 'Room 5' });
  const otherClassId = await createClass({ day: 'monday', hourPosition: 4, className: 'Not Mine', room: 'Room 6' });
  const cookie = await loginTeacher([classId]);
  const familyId = (await db.prepare("INSERT INTO families (name) VALUES ('Roster Fam') RETURNING id").get()).id;
  const add = async (name, type, extra) => {
    const code = await generateMemberCode();
    return (await db.prepare('INSERT INTO members (name, barcode, member_code, member_type, family_id, grade_level, medical_notes, phone, is_primary_parent, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1) RETURNING id')
      .get(name, code, code, type, familyId, extra.grade || null, extra.notes || null, extra.phone || null, extra.primary ? 1 : 0)).id;
  };
  await add('Pam Zeller', 'parent', { phone: '555-0101', primary: true });
  const kid1 = await add('Ada Zeller', 'student', { grade: '4th', notes: 'Peanut allergy - EpiPen in backpack' });
  const kid2 = await add('Ben Abbott', 'student', { grade: '5th' });
  for (const k of [kid1, kid2]) await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(classId, k);

  const page = await request(app).get(`/teacher/classes/${classId}`).set('Cookie', cookie);
  const label = (cls) => [...page.text.matchAll(new RegExp(`class="roster-action-btn ${cls}"[^>]*>([^<]+(?:<wbr>[^<]+)?)<`, "g"))].map((x) => x[1].replace("<wbr>", "").trim());
  assert.deepEqual(label('teacher-class-btn-top'), ['Edit Class', 'Print Class Roster', 'View Class Allergies/Medical Notes']);
  assert.deepEqual(label('teacher-class-btn-bottom'), ['Add/Edit Lesson Plan', 'Add/Edit Substitute Plan']);

  const roster = await request(app).get(`/teacher/classes/${classId}/roster/print`).set('Cookie', cookie);
  assert.equal(roster.status, 200);
  assert.ok(roster.text.indexOf('Ben Abbott') < roster.text.indexOf('Ada Zeller'), 'last-name order');
  assert.match(roster.text, /Pam Zeller/);
  assert.match(roster.text, /555-0101/);
  assert.doesNotMatch(roster.text, /Peanut allergy/, 'the roster only flags notes, it does not print them');

  const medical = await request(app).get(`/teacher/classes/${classId}/medical`).set('Cookie', cookie);
  assert.equal(medical.status, 200);
  assert.match(medical.text, /Peanut allergy - EpiPen in backpack/);
  assert.match(medical.text, /1 of 2 students/);
  assert.doesNotMatch(medical.text, /<td>Ben Abbott<\/td>/);

  // Not a class this teacher teaches.
  assert.equal((await request(app).get(`/teacher/classes/${otherClassId}/roster/print`).set('Cookie', cookie)).status, 403);
  assert.equal((await request(app).get(`/teacher/classes/${otherClassId}/medical`).set('Cookie', cookie)).status, 403);
});

// A real request: "Teacher portal, viewing the class, attendance tab. Be
// able to click each student's name and view... On the rows for each
// member there should be a checkbox column for sending individual parents
// an email or select the top bar check box to check every row... Same
// column for text with same features."
test('Attendance tab: student names open their info; Email and Text columns message the selected students\' parents', async () => {
  const { setEnrollment } = require('../utils/classSchedule');
  const classId = await createClass({ day: 'wednesday', hourPosition: 6, className: 'Contact Class', room: 'Room 9' });
  const otherClassId = await createClass({ day: 'wednesday', hourPosition: 7, className: 'Other Contact Class', room: 'Room 10' });
  const cookie = await loginTeacher([classId]);
  const familyId = (await db.prepare("INSERT INTO families (name) VALUES ('Contact Fam') RETURNING id").get()).id;
  const code = async () => generateMemberCode();
  const c1 = await code();
  const parentId = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, phone, email, is_primary_parent, active) VALUES ('Carla Contact', ?, ?, 'parent', ?, '555-0199', 'carla@example.com', 1, 1) RETURNING id").get(c1, c1, familyId)).id;
  const parentAccount = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'carla-login@example.com', ?, 'active', now_text()) RETURNING id").get(parentId, hashPassword('testpassword123'))).id;
  const c2 = await code();
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, grade_level, birthday, medical_notes, active) VALUES ('Cody Contact', ?, ?, 'student', ?, '3rd', '2017-04-09', 'Bee sting allergy', 1) RETURNING id").get(c2, c2, familyId)).id;
  const c3 = await code();
  const stranger = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, grade_level, active) VALUES ('Not In Class', ?, ?, 'student', '3rd', 1) RETURNING id").get(c3, c3)).id;
  await setEnrollment(classId, [kid]);
  await setEnrollment(otherClassId, [stranger]);

  const tab = await request(app).get(`/teacher/classes/${classId}?tab=attendance`).set('Cookie', cookie);
  assert.equal(tab.status, 200);
  assert.match(tab.text, new RegExp(`data-student-info="${kid}">Cody Contact<`));
  // Icon-only, narrow Email/Text columns.
  assert.match(tab.text, /data-contact-send="email" aria-label="Send Email" title="Send Email"><svg class="icon"><use href="#icon-mail"\/><\/svg><\/button>/);
  assert.match(tab.text, /data-contact-send="text" aria-label="Send Text" title="Send Text"><svg class="icon"><use href="#icon-message-square"\/><\/svg><\/button>/);
  assert.doesNotMatch(tab.text, /data-contact-send="[a-z]+"[^>]*>[^<]/, 'no button text, icon only');
  assert.doesNotMatch(tab.text, /\/> All<\/label>/);
  assert.match(tab.text, /data-contact-all="email"/);
  assert.match(tab.text, new RegExp(`data-contact-pick="email" value="${kid}"`));
  assert.match(tab.text, new RegExp(`data-contact-pick="text" value="${kid}"`));
  // The teacher on the roster gets no info link or checkboxes - only enrolled students.
  assert.equal([...tab.text.matchAll(/data-contact-pick="email"/g)].length, 1);
  // The teacher menu's Attendance page has the same columns.
  const page2 = await request(app).get(`/teacher/classes/${classId}/attendance`).set('Cookie', cookie);
  assert.equal(page2.status, 200);
  assert.match(page2.text, /data-contact-send="email" aria-label="Send Email"/);
  assert.match(page2.text, new RegExp(`data-contact-pick="text" value="${kid}"`));
  assert.match(page2.text, /id="class-message-dialog"/);

  const info = await request(app).get(`/teacher/classes/${classId}/students/${kid}/info`).set('Cookie', cookie);
  assert.equal(info.status, 200);
  for (const want of ['Cody Contact', '3rd', 'Bee sting allergy', 'Carla Contact', '555-0199', 'carla@example.com']) assert.ok(info.text.includes(want), want);
  assert.match(info.text, /Birthday<\/dt><dd>[^<]*2017/);
  assert.equal((await request(app).get(`/teacher/classes/${classId}/students/${stranger}/info`).set('Cookie', cookie)).status, 404);
  assert.equal((await request(app).get(`/teacher/classes/${otherClassId}/students/${stranger}/info`).set('Cookie', cookie)).status, 403);

  const csrf = /name="csrf-token" content="([^"]*)"/.exec(tab.text)[1];
  const send = (body) => request(app).post(`/teacher/classes/${classId}/message`).set('Cookie', cookie).set('Accept', 'application/json').set('X-CSRF-Token', csrf).type('form').send(body);
  const email = await send({ channel: 'email', subject: 'Field trip', body: 'Bring a lunch Wednesday.', studentIds: [String(kid)] });
  assert.equal(email.status, 200, JSON.stringify(email.body));
  assert.equal(email.body.recipientCount, 1);
  const campaign = await db.prepare("SELECT * FROM email_campaigns WHERE subject = 'Field trip'").get();
  assert.equal(campaign.sent_by_portal, 'teacher');
  assert.deepEqual(JSON.parse(campaign.recipient_account_ids), [parentAccount]);
  assert.match(campaign.body_html, /Bring a lunch Wednesday\./);

  const text = await send({ channel: 'text', body: 'Class starts 10 min late today.', studentIds: [String(kid)] });
  assert.equal(text.status, 200);
  assert.equal((await db.prepare("SELECT sent_by_portal FROM text_campaigns WHERE body = 'Class starts 10 min late today.'").get()).sent_by_portal, 'teacher');

  // A student not in this class is never messaged; checks still apply.
  assert.equal((await send({ channel: 'email', subject: 'x', body: 'y', studentIds: [String(stranger)] })).status, 422);
  assert.equal((await send({ channel: 'email', subject: '', body: 'y', studentIds: [String(kid)] })).status, 422);
  assert.equal((await send({ channel: 'text', body: 'z'.repeat(161), studentIds: [String(kid)] })).status, 422);
});

// A real request: "In admin class settings there should be check box
// settings for allowing teacher to email students and allow teachers to
// text students. This can be unchecked and teachers won't be able to use
// those features."
test('class settings Teachers Can Email / Text Parents turn the teacher\'s columns and sending on and off', async () => {
  const { setEnrollment } = require('../utils/classSchedule');
  const classId = await createClass({ day: 'wednesday', hourPosition: 3, className: 'Settings Class', room: 'Room 12' });
  const cookie = await loginTeacher([classId]);
  const c = await generateMemberCode();
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES ('Sett Kid', ?, ?, 'student', 1) RETURNING id").get(c, c)).id;
  await setEnrollment(classId, [kid]);
  const tabUrl = `/teacher/classes/${classId}?tab=attendance`;

  // On by default.
  let tab = await request(app).get(tabUrl).set('Cookie', cookie);
  assert.match(tab.text, /data-contact-send="email"/);
  assert.match(tab.text, /data-contact-send="text"/);

  // Admin unticks "Teachers Can Text Parents" on Class Details.
  const adminLogin = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const adminCookie = adminLogin.headers['set-cookie'];
  const manage = await request(app).get(`/admin/class-schedule/classes/${classId}/manage`).set('Cookie', adminCookie);
  assert.match(manage.text, /name="allowTeacherEmail" value="1" checked/);
  assert.match(manage.text, /name="allowTeacherText" value="1" checked/);
  const cls = await db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(manage.text)[1];
  const form = /<form[^>]*action="([^"]*)"[^>]*>(?:(?!<\/form>)[\s\S])*name="allowTeacherText"/.exec(manage.text);
  assert.ok(form, 'Class Details form found');
  const save = await request(app).post(form[1]).set('Cookie', adminCookie).type('form').send({
    _csrf: csrf, className: cls.class_name, day: cls.day, hourPosition: String(cls.hour_position), room: cls.room || '', allowTeacherEmail: '1',
  });
  assert.ok([200, 302].includes(save.status), String(save.status));
  const after = await db.prepare('SELECT allow_teacher_email, allow_teacher_text FROM classes WHERE id = ?').get(classId);
  assert.equal(after.allow_teacher_email, 1);
  assert.equal(after.allow_teacher_text, 0);

  tab = await request(app).get(tabUrl).set('Cookie', cookie);
  assert.match(tab.text, /data-contact-send="email"/);
  assert.doesNotMatch(tab.text, /data-contact-send="text"|data-contact-pick="text"/);
  const tcsrf = /name="csrf-token" content="([^"]*)"/.exec(tab.text)[1];
  const blocked = await request(app).post(`/teacher/classes/${classId}/message`).set('Cookie', cookie).set('Accept', 'application/json').set('X-CSRF-Token', tcsrf).type('form').send({ channel: 'text', body: 'hi', studentIds: [String(kid)] });
  assert.equal(blocked.status, 403);

  // Both off: no columns at all.
  await db.prepare('UPDATE classes SET allow_teacher_email = 0 WHERE id = ?').run(classId);
  tab = await request(app).get(tabUrl).set('Cookie', cookie);
  assert.doesNotMatch(tab.text, /data-contact-send=/);
});
