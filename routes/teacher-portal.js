// Co-op Teacher Portal - view-only access to the classes a member is staffed on
// (class_staff, the EXISTING teacher/assistant model routes/admin-schedule.js
// already uses), plus each class's roster. Reuses utils/classSchedule.js's
// allClassesList for the same computed fields (timeLabel, gradeLabel,
// teacherNames) the Parent Portal's own Classes tab already relies on,
// rather than re-deriving day/time formatting a second time.
const express = require('express');
const router = express.Router();
const multer = require('../utils/stagedMulter');
const db = require('../db');
const { scheduleColorKey } = require('../utils/classColorKey');
const { isClassArchived } = require('../utils/classSchedule');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { memberForAccount } = require('../utils/portalAuth');
const { byLastName } = require('../utils/members');
const emailComposer = require('../utils/emailComposer');
const textComposer = require('../utils/textComposer');
const { MAX_SMS_LENGTH } = require('../utils/smsProvider');
const {
  allClassesList,
  roomGridForDay,
  listScheduleCombos,
  hideClassesNotVisibleToMembers,
  getClass,
  classImageUrl,
  formatGradeRange,
  ensureDayRoster,
  updateClassTeacherFields,
} = require('../utils/classSchedule');
const { CLASS_DAY_LABELS_FULL } = require('../utils/classDays');
const { renderViewToPdf } = require('../utils/pdfRender');
const {
  assignmentsForClass,
  getAssignment,
  createAssignment,
  updateAssignment,
  reorderAssignments,
  gradebookForAssignment,
  saveGrade,
  contentItemsForAssignment,
  getContentItem,
  createContentItem,
  updateContentItem,
  deleteContentItem,
  reorderContentItems,
  saveLessonAttachment,
  createQuizQuestion,
  deleteQuizQuestion,
  pendingReviewAnswers,
  submissionsForContentItem,
  gradeAssignmentSubmission,
  scoreAnswer,
  lessonsForStudentView,
  nextContentItemAfter,
  submitAssignmentForApproval,
  approvalEventsForAssignment,
  deleteAssignment,
} = require('../utils/academics');
const { formatDateLabel, formatFriendlyTimestamp, todayISO, formatDateLong, ageFromBirthday } = require('../utils/dates');
const { sanitizePostBody } = require('../utils/sanitizeHtml');
const { instructorProfile, saveInstructorProfile } = require('../utils/instructorProfiles');
const { buildRosterGridData, rosterDates } = require('../utils/rosterGrid');
const { lessonAttachmentFileFilter } = require('../utils/uploads');
const notifications = require('../utils/notifications');
const announcementPolls = require('../utils/announcementPolls');
const { getActiveKioskSemesterId } = require('../utils/kioskSettings');
const { findMemberByBarcodeOrName } = require('../utils/memberLookup');
const { createRateLimiter } = require('../utils/rateLimit');
const trainingModule = require('../utils/training');
const { teacherLessonPlanBlock } = require('../utils/lessonPlans');
const { mountSubstitutePlanRoutes } = require('./substitutePlanRoutes');
const { lessonPlanSummary } = require('../utils/lessonPlanSummary');
const { submitSubstitutePlansForClass, unsubmittedSubstitutePlanCount, substitutePlansForClass } = require('../utils/substitutePlans');
const suggestedFees = require('../utils/suggestedFees');

// Same per-device throttle shape as the kiosk's own Class Check-In scan
// (routes/kiosk-class-checkin.js's own classScanLimiter) - its own
// independent counter, scoped to this Co-op Teacher Portal surface only.
const teacherScanLimiter = createRateLimiter({ windowMs: 60 * 1000, maxAttempts: 40 });

router.use(requirePortalAuth, requirePortal('teacher'));

// Every class this teacher is staffed on (teacher or assistant role) -
// re-derived from class_staff on every request rather than trusted from
// the request, the same "never trust a class id belongs to this account"
// rule Parent Portal's own childrenForAccount follows for students.
// semesterId is an optional scope-down for the Class Schedule tab's own
// semester dropdown below (allClassesList's own null/undefined semesterId
// already means "no filter, every semester" - every other call site here
// keeps calling this with just `member`, unaffected).
async function classesForTeacher(member, semesterId) {
  if (!member) return [];
  const staffRows = await db.prepare('SELECT class_id, role FROM class_staff WHERE member_id = ?').all(member.id);
  const classIds = new Set(staffRows.map((r) => r.class_id));
  if (classIds.size === 0) return [];
  const all = await allClassesList(null, semesterId);
  return all.filter((c) => classIds.has(c.id));
}

// A real request: "Teacher portal dashboard add section for my classes
// tab. Each tab after that should be each class that teacher is signed
// up for to teach." Populates partials/portal-nav.ejs's own classLinks
// prop (its "My Classes" sidebar section, classLinksTitle) for every page
// in this router, the same way req.portalRoles is populated centrally in
// middleware/portalAuth.js rather than once per route - so every
// views/teacher-*.ejs page gets it automatically just by passing
// portalTitle: 'Co-op Teacher Portal' into that partial, with no per-route
// res.render() change needed.
router.use(async (req, res, next) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  res.locals.classLinks = classes.map((c) => ({ href: `/teacher/classes/${c.id}`, icon: 'graduation-cap', label: c.class_name }));
  next();
});

// Announcements on the homepage - same site-wide + per-account
// 'announcement' notification pattern Parent Portal's own home route
// established (routes/parent-portal.js), reused as-is here since a
// personal announcement is already filtered to the right audience at
// send time (Main/Co-op Admin's own role-targeted "Send to" dropdown -
// see routes/main-admin-announcements.js/routes/admin-announcements.js).
async function announcementsForAccount(accountId) {
  const siteRows = await db
    .prepare("SELECT * FROM announcements WHERE (expires_at IS NULL OR expires_at > now_text()) ORDER BY published_at DESC LIMIT 10")
    .all();
  const personalRows = await notifications.listForAccount(accountId, { typeKey: 'announcement' });
  // Announcement polls (utils/announcementPolls.js) ride along on their card.
  return announcementPolls.attachToAnnouncements([
    ...siteRows.map((a) => ({ title: a.title, body: a.body, dateLabel: formatFriendlyTimestamp(a.published_at), sortKey: a.published_at, isNew: false })),
    ...personalRows.map((n) => ({ title: n.title, body: n.body, dateLabel: formatFriendlyTimestamp(n.created_at), sortKey: n.created_at, isNew: !n.read_at, pollLogId: announcementPolls.logIdFromLink(n.link_url) })),
  ]
    .sort((a, b) => (a.sortKey < b.sortKey ? 1 : -1))
    .slice(0, 15), accountId);
}

router.get('/', async (req, res) => {
  // announcementsForAccount only needs the account id, not `member` -
  // independent of it, so it runs alongside memberForAccount instead of
  // after it. classesForTeacher genuinely needs `member` first, so it
  // stays a separate await.
  const [member, announcements] = await Promise.all([
    memberForAccount(req.portalAccount.id),
    announcementsForAccount(req.portalAccount.id),
  ]);
  // A real request: the homepage class card's "Co-taught with" line names
  // everyone else staffed on the class (teachers and assistants), never
  // the signed-in teacher themself.
  const classes = (await classesForTeacher(member)).map((c) => ({
    ...c,
    coTeacherNames: [...c.teacherNames, ...c.assistantNames].filter((n) => !member || n !== member.name),
  }));
  res.render('teacher-home', { title: 'Co-op Teacher Portal', member, classes, announcements });
});

// "Class Schedule" tab - a real request: "Co-op classes should be called
// Class Schedule and simply show the class schedule. No other subpages
// are needed under this tab." Used to show the same per-class cards as
// the homepage (and before that, "Co-op Classes" with Classroom
// Dashboard/Absence-Late Form subpages); now just a day-by-day table of
// the classes this teacher teaches - the per-class cards' own "View
// Roster" links are redundant with the separate "My Classes" sidebar
// section (classLinks above) already linking straight to each class.
//
// A follow-up real request: "Should have a dropdown menu for switching
// semesters. Print button and calendar view and list view icons." The
// semester dropdown defaults to showing every semester at once (this
// page had no semester scoping at all before now, so an admin-style
// default-to-the-active-semester would have silently hidden classes a
// teacher was already used to seeing); picking one narrows classesForTeacher
// the same way allClassesList's own semesterId already supports elsewhere.
// Print is a dedicated preview page now (GET /classes/print below), this
// app's own print-button convention (see views/admin-rosters-print.ejs),
// reusing the exact same day/view/semester data this route computes so
// the preview always matches whichever view and semester is on screen -
// it used to be the plain window.print() + .no-print pattern instead.
//
// A further real request: "the class schedule page should show the
// entire classes schedule grid for the semester" - Grid view's grid was
// originally just this one teacher's own classes; it now reuses the
// exact same roomGridForDay the Co-op Admin/Parent Portal grids already
// render (every class, every room, not filtered to this teacher), so a
// teacher can see the whole co-op's schedule for context. List view
// stays this teacher's own classes only (unchanged) - the "My Classes"
// sidebar section already covers "what do I personally teach".
//
// A later real request: "Teacher portal isn't showing the class schedule
// at all" (List view defaulted this page, and a teacher with nothing
// staffed yet this semester saw nothing but "not staffed on any classes
// yet", with the actual schedule grid hidden a click away behind the
// Calendar icon) plus "teacher portal, classes, should have the same
// class schedule grid page as the parent portal" - Grid view is now the
// default (matching parent-classes.ejs) and picks ONE day at a time via
// the same day-toggle tabs as Parent Portal's own Class Registration
// page (routes/parent-portal.js's own GET /classes), instead of stacking
// every active day on one page. "Members can view whatever schedule
// grids are unlocked for members to see" - Grid view now also runs
// through hideClassesNotVisibleToMembers, the same browse-time
// visible_to_members gate Parent Portal's grid already respects (a
// teacher is a member-facing portal too, not an admin view).
//
// roomGridForDay/hoursForDay treat a semesterId of null as "untagged
// classes only" (unlike allClassesList's own null, used by List view
// above, which means "no filter") - the "All Semesters" dropdown option
// (selectedSemesterId === null) is passed through as undefined here so
// it keeps meaning "every semester", not "only untagged classes".
// A real request: "Teacher portal class schedule still has the Monday
// Wednesday pill toggle. It should have the same semester/day drop down
// menu as the other class schedule pages on all portals." One picker of
// every semester + day (listScheduleCombos, the same list Student and
// Parent Portal's own schedule pages use) replaces the old separate
// Semester dropdown + day pill toggle. Grid view shows every class on
// that semester/day; List view shows this teacher's own classes for it.
// Shared by the page, its Print preview and its PDF so all three match.
async function teacherScheduleData(req) {
  const member = await memberForAccount(req.portalAccount.id);
  const unassignedDays = new Set((await db.prepare('SELECT DISTINCT day FROM classes WHERE semester_id IS NULL').all()).map((r) => r.day));
  const combos = (await listScheduleCombos()).filter((c) => c.semesterId != null || unassignedDays.has(c.day));
  const wantedSemesterId = req.query.semesterId ? parseInt(req.query.semesterId, 10) : null;
  const selectedCombo =
    combos.find((c) => c.day === req.query.day && (c.semesterId || null) === wantedSemesterId) ||
    combos.find((c) => c.day === req.query.day) ||
    combos[0] ||
    null;
  const day = selectedCombo ? selectedCombo.day : 'monday';
  const selectedSemesterId = selectedCombo ? selectedCombo.semesterId || null : null;
  const gridSemesterId = selectedSemesterId === null ? undefined : selectedSemesterId;
  const classes = (await classesForTeacher(member, selectedSemesterId)).filter((c) => c.day === day);
  const sorted = [...classes].sort((a, b) => a.hour_position - b.hour_position);
  const byDay = sorted.length ? [{ day, dayLabel: sorted[0].dayLabel, classes: sorted }] : [];
  const view = req.query.view === 'list' ? 'list' : 'grid';
  const roomGrid = view === 'grid' ? await hideClassesNotVisibleToMembers(await roomGridForDay(day, gridSemesterId)) : null;
  return {
    classColorKey: await scheduleColorKey(),
    byDay,
    view,
    day,
    combos,
    selectedComboId: selectedCombo ? selectedCombo.id : null,
    selectedSemesterId,
    dayLabels: CLASS_DAY_LABELS_FULL,
    hours: roomGrid ? roomGrid.hours : [],
    roomGrid,
  };
}

router.get('/classes', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  res.render('teacher-classes', { title: 'Class Schedule', ...(await teacherScheduleData(req)) });
});

router.get('/classes/print', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  res.render('teacher-classes-print', { title: 'Class Schedule Print Preview', ...(await teacherScheduleData(req)) });
});

// A real request: "the download should be a pdf of exactly how it would
// also look when printing" - same data the Print preview above renders,
// now a PDF built from the exact same -print.ejs view.
router.get('/classes/download.pdf', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  const pdf = await renderViewToPdf(req, 'teacher-classes-print', { title: 'Class Schedule Print Preview', ...(await teacherScheduleData(req)) });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', 'attachment; filename="class-schedule.pdf"');
  res.send(pdf);
});

// A real request: "Teacher portal. When clicking on a class they view
// the class like a student portal or parent portal would and they can
// click through assignment and such. This way they can use the lesson
// plans in class as well for easy access." Reuses the exact same
// read-only "staff viewing their own class" mode Parent Portal's own
// Classroom Dashboard already built (routes/parent-portal.js's own
// ?viewer=parent-<id> branch of GET /classes/dashboard/:id - a teacher/
// assistant with no specific child involved never gets quiz-taking,
// Assignments/Grades/Attendance tabs, since those are per-STUDENT
// academic records), just reached natively from Co-op Teacher Portal's own
// URL/nav instead of only through a Parent Portal account that also
// happens to hold this same teacher role. The old roster/assignment-
// management page moved to its own "Edit Class" button/route below
// rather than being what clicking a class lands on first.
// A real request: "Teacher portal, when teacher clicks on class the tabs
// should be details, lessons, Attendance, chat and grades." Attendance is
// today's attendance (the same screen as Attendance > class), Grades the
// class's lessons with how many students are graded (each opening the
// lesson's own gradebook). Attendance/Grades need the same portal
// permissions as the pages they come from.
const TEACHER_CLASS_DETAIL_TABS = ['details', 'lessons', 'attendance', 'chat', 'grades'];
const TEACHER_CLASS_TAB_PERMISSIONS = { attendance: 'view_teacher_attendance', grades: 'view_teacher_assignments' };

function teacherClassTabs(req) {
  return TEACHER_CLASS_DETAIL_TABS.filter((t) => !TEACHER_CLASS_TAB_PERMISSIONS[t] || req.portalPermissions.has(TEACHER_CLASS_TAB_PERMISSIONS[t]));
}

// Today's attendance grid for one class - GET /classes/:id/attendance and
// the class page's Attendance tab.
// A real request: "Teacher portal Class attendance, dates will match what
// is on the attendance for that day of co-op, whatever day that class is
// assigned to." Same dates Co-op Admin's own class attendance tab and the
// class QR code page use: every session date on the class's own day's
// Student roster (for the class's own semester), one column each. Falls
// back to today only when that day has no dates set up yet.
// The class's own admin settings (Teachers Can Email / Text Parents) decide
// which of the Send Email / Send Text columns a teacher gets.
function classContactChannels(cls) {
  const out = [];
  if (cls.allow_teacher_email !== 0) out.push('email');
  if (cls.allow_teacher_text !== 0) out.push('text');
  return out;
}

async function todayAttendanceForClass(cls) {
  const today = todayISO();
  const empty = { dateLabel: formatDateLong(today), rows: [], dateLabels: [], summary: [], contactStudentIds: [], contactChannels: classContactChannels(cls) };
  if (!cls.roster_id) return empty;
  const roster = await db.prepare('SELECT * FROM rosters WHERE id = ?').get(cls.roster_id);
  if (!roster) return empty;
  let dates = await rosterDates(await ensureDayRoster(cls.day, 'student', cls.semester_id === undefined ? undefined : cls.semester_id));
  if (!dates.length) dates = [today];
  const grid = await buildRosterGridData(roster, dates);
  // Enrolled students: only they get the student-info link and the
  // Email/Text checkboxes (a teacher or assistant on the roster doesn't).
  const contactStudentIds = (await db.prepare('SELECT student_id FROM class_enrollments WHERE class_id = ?').all(cls.id)).map((r) => r.student_id);
  return { dateLabel: formatDateLong(today), rows: grid.rows, dateLabels: grid.dateLabels, summary: grid.summary, contactStudentIds, contactChannels: classContactChannels(cls) };
}

async function gradesForClass(classId) {
  return Promise.all(
    (await assignmentsForClass(classId)).map(async (a) => {
      const { rows } = await gradebookForAssignment(a.id);
      return {
        ...a,
        dueDateLabel: a.due_date ? formatDateLabel(a.due_date) : null,
        gradedCount: rows.filter((r) => r.points_earned != null).length,
        studentCount: rows.length,
      };
    })
  );
}

// A real request: "Teacher portal, class schedule, ... Be able to click
// on classes and see the details and read the descriptions." The Class
// Schedule page's own Grid view (views/teacher-classes.ejs) shows every
// class in the co-op, not just this teacher's own (see that view's own
// comment) - unlike GET /classes/:id below, this is a read-only info
// popup reachable for ANY class, the same way Parent Portal's own class-
// card click popup (routes/parent-portal.js's own /classes/:id/fragment)
// isn't gated to "already registered" either. No register/join/leave
// controls here at all - a teacher browsing the whole schedule isn't
// signing up for anything, just looking up what a class actually is.
router.get('/classes/:id/fragment', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  const cls = await getClass(parseInt(req.params.id, 10));
  // An archived semester's classes don't show on any portal.
  if (!cls || (await isClassArchived(cls.id))) return res.status(404).send('Not found');
  const staff = cls.staff || [];
  const enrolledCount = Number((await db.prepare('SELECT COUNT(*) AS c FROM class_enrollments WHERE class_id = ?').get(cls.id)).c);
  res.render('teacher-class-fragment', {
    cls,
    classImageUrl: classImageUrl(cls.image_key),
    dayLabels: CLASS_DAY_LABELS_FULL,
    gradeLabel: formatGradeRange(cls.age_group),
    teacherNames: staff.filter((s) => s.role === 'teacher').map((s) => s.name),
    assistantNames: staff.filter((s) => s.role === 'assistant').map((s) => s.name),
    enrolledCount,
  });
});

router.get('/classes/:id', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const cls = classes.find((c) => c.id === parseInt(req.params.id, 10));
  if (!cls) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  }
  const tabs = teacherClassTabs(req);
  const tab = tabs.includes(req.query.tab) ? req.query.tab : 'details';
  const lessons = tab === 'lessons' ? await lessonsForStudentView(cls.id, null, { includeUnapproved: true }) : [];
  const chatMessages =
    tab === 'chat' && cls.allow_parent_chat
      ? (await db.prepare('SELECT * FROM class_chat_messages WHERE class_id = ? ORDER BY id ASC').all(cls.id)).map((m) => ({
          ...m,
          createdAtLabel: formatFriendlyTimestamp(m.created_at),
        }))
      : [];
  const lessonPlanId = await classLessonPlanId(cls.id);
  const subPlans = tab === 'lessons' ? await substitutePlansForClass(cls.id) : [];
  const attendance = tab === 'attendance' ? await todayAttendanceForClass(cls) : null;
  const grades = tab === 'grades' ? await gradesForClass(cls.id) : [];
  res.render('teacher-class-detail', { title: cls.class_name, cls, tab, tabs, lessons, subPlans, chatMessages, attendance, grades, lessonPlanId, notice: req.query.notice || null });
});

// A real request: "When teacher clicks on a class... Add a button that
// says print class roster. Add a button the says view class
// allergies/medical notes." Both only for a class this teacher teaches.
async function teacherClassOr403(req, res) {
  const member = await memberForAccount(req.portalAccount.id);
  const cls = (await classesForTeacher(member)).find((c) => c.id === parseInt(req.params.id, 10));
  if (!cls) res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  return cls;
}

// Enrolled (active) students, last name order, each with their parents'
// names and phone numbers and their own allergy/medical notes.
async function classRosterStudents(classId) {
  const students = await db
    .prepare(
      `SELECT m.id, m.name, m.grade_level, m.birthday, m.medical_notes, m.family_id FROM class_enrollments ce
       JOIN members m ON m.id = ce.student_id
       WHERE ce.class_id = ? AND m.active = 1`
    )
    .all(classId);
  students.sort(byLastName);
  for (const s of students) {
    const parents = s.family_id
      ? await db.prepare("SELECT name, phone FROM members WHERE family_id = ? AND member_type IN ('parent', 'admin') AND active = 1 ORDER BY is_primary_parent DESC, name").all(s.family_id)
      : [];
    s.parentNames = parents.map((p) => p.name).join(', ');
    s.parentPhones = parents.map((p) => p.phone).filter(Boolean).join(', ');
    s.age = ageFromBirthday(s.birthday);
  }
  return students;
}

router.get('/classes/:id/roster/print', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  const cls = await teacherClassOr403(req, res);
  if (!cls) return;
  res.render('teacher-class-roster-print', { title: `${cls.class_name} - Class Roster`, cls, students: await classRosterStudents(cls.id) });
});

router.get('/classes/:id/medical', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  const cls = await teacherClassOr403(req, res);
  if (!cls) return;
  const students = await classRosterStudents(cls.id);
  res.render('teacher-class-medical', {
    title: `${cls.class_name} - Allergies/Medical Notes`,
    cls,
    withNotes: students.filter((s) => s.medical_notes && String(s.medical_notes).trim()),
    studentCount: students.length,
  });
});

// A real request: "Teacher portal, viewing the class, attendance tab. Be
// able to click each student's name and view student grade level,
// student birthday, student age, parent name, parent phone number,
// parent email address, medical and allergy notes and picture of the
// student from the profile." Only for a student enrolled in a class this
// teacher teaches.
// The class page (Classes permission) and the Attendance page (Attendance
// permission) both show the roster these routes serve - either one opens them.
function requireClassesOrAttendance(req, res, next) {
  if (req.portalPermissions.has('view_teacher_classes') || req.portalPermissions.has('view_teacher_attendance')) return next();
  return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have permission to do that.", backHref: '/portal', backLabel: 'Back to My Portals' });
}

async function enrolledStudent(classId, studentId) {
  return db
    .prepare(
      `SELECT m.* FROM class_enrollments ce JOIN members m ON m.id = ce.student_id
       WHERE ce.class_id = ? AND ce.student_id = ? AND m.active = 1`
    )
    .get(classId, studentId);
}

async function parentsOfStudent(student) {
  if (!student || !student.family_id) return [];
  return db
    .prepare(
      `SELECT m.id, m.name, m.phone, COALESCE(NULLIF(TRIM(m.email), ''), ma.email) AS email, ma.id AS "accountId", ma.status AS "accountStatus"
       FROM members m LEFT JOIN member_accounts ma ON ma.member_id = m.id
       WHERE m.family_id = ? AND m.member_type IN ('parent', 'admin') AND m.active = 1
       ORDER BY m.is_primary_parent DESC, m.name`
    )
    .all(student.family_id);
}

router.get('/classes/:id/students/:studentId/info', requireClassesOrAttendance, async (req, res) => {
  const cls = await teacherClassOr403(req, res);
  if (!cls) return;
  const student = await enrolledStudent(cls.id, parseInt(req.params.studentId, 10));
  if (!student) return res.status(404).send('Not found');
  res.render('partials/teacher-student-info', {
    student,
    age: ageFromBirthday(student.birthday),
    birthdayLabel: student.birthday ? formatDateLabel(student.birthday) : null,
    parents: await parentsOfStudent(student),
  });
});

// "On the rows for each member there should be a checkbox column for
// sending individual parents an email or select the top bar check box to
// check every row to send the whole class an email... Same column for
// text with same features." Goes to the selected students' parents, the
// same way an admin's Communication email/text does (utils/emailComposer
// / textComposer: an in-app notification plus email/text per each
// parent's own notification settings), logged as sent by 'teacher'.
router.post('/classes/:id/message', requireClassesOrAttendance, async (req, res) => {
  const cls = await teacherClassOr403(req, res);
  if (!cls) return;
  const fail = (error) => res.status(422).json({ ok: false, error });
  const channel = req.body.channel === 'text' ? 'text' : 'email';
  if (!classContactChannels(cls).includes(channel)) {
    return res.status(403).json({ ok: false, error: channel === 'text' ? 'Texting parents is turned off for this class.' : 'Emailing parents is turned off for this class.' });
  }
  const subject = String(req.body.subject || '').trim();
  const body = String(req.body.body || '').trim();
  if (channel === 'email' && !subject) return fail('Please add a subject.');
  if (!body) return fail('Please write a message.');
  if (channel === 'text' && body.length > MAX_SMS_LENGTH) return fail(`A text can be at most ${MAX_SMS_LENGTH} characters.`);
  const studentIds = [...new Set([].concat(req.body.studentIds || []).map((v) => parseInt(v, 10)).filter(Boolean))];
  if (!studentIds.length) return fail('Select at least one student.');
  const accountIds = new Set();
  for (const id of studentIds) {
    const student = await enrolledStudent(cls.id, id);
    if (!student) continue;
    for (const p of await parentsOfStudent(student)) {
      if (p.accountId && p.accountStatus === 'active') accountIds.add(p.accountId);
    }
  }
  if (!accountIds.size) return fail('None of the selected students have a parent with a portal account to send to.');
  const sender = await memberForAccount(req.portalAccount.id);
  const common = { recipientAccountIds: [...accountIds], sentByAccountId: req.portalAccount.id, sentByPortal: 'teacher' };
  const result =
    channel === 'text'
      ? await textComposer.createAndSend({ ...common, body })
      : await emailComposer.createAndSend({
          ...common,
          subject,
          bodyHtml: sanitizePostBody(`<p>${escapeHtml(body).replace(/\n/g, '<br>')}</p><p>- ${escapeHtml(sender ? sender.name : 'Your teacher')}, ${escapeHtml(cls.class_name)}</p>`),
          replyTo: req.portalAccount.email || null,
        });
  const n = result.recipientCount;
  const d = result.delivery;
  const unsent = d ? d.failed + d.skipped : 0;
  const note = unsent ? ` ${unsent} email${unsent === 1 ? '' : 's'} could not be sent${d.problems.length ? ` (${d.problems.join('; ')})` : ''}.` : '';
  res.json({ ok: true, recipientCount: n, message: `${channel === 'text' ? 'Text' : 'Email'} sent to ${n} parent${n === 1 ? '' : 's'}.${note}` });
});

function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

router.post('/classes/:id/chat', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const cls = classes.find((c) => c.id === parseInt(req.params.id, 10));
  const back = `/teacher/classes/${req.params.id}?tab=chat`;
  if (!cls || !cls.allow_parent_chat) return res.status(404).render('404', { title: 'Not Found' });
  const body = (req.body.body || '').trim();
  if (!body) return res.redirect(back + '&error=' + encodeURIComponent('A message is required.'));
  await db.prepare('INSERT INTO class_chat_messages (class_id, author_name, body) VALUES (?, ?, ?)').run(cls.id, member.name, body);
  res.redirect(back);
});

// A real bug report precedent (routes/parent-portal.js's own GET
// /content/:id, "it won't let me click on class lessons under classroom
// dashboard") - the teacher-side counterpart, always the no-child/no-quiz
// read-only mode (there's no specific student to complete anything for).
router.get('/content/:id', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const contentItemId = parseInt(req.params.id, 10);
  const member = await memberForAccount(req.portalAccount.id);
  const contentItem = await getContentItem(contentItemId);
  if (!contentItem) return res.status(404).render('404', { title: 'Not Found' });
  const assignment = await db.prepare('SELECT * FROM class_assignments WHERE id = ?').get(contentItem.assignment_id);
  if (!assignment) return res.status(404).render('404', { title: 'Not Found' });
  const classes = await classesForTeacher(member);
  const cls = classes.find((c) => c.id === assignment.class_id);
  if (!cls) return res.status(404).render('404', { title: 'Not Found' });

  const lessons = await lessonsForStudentView(cls.id, null, { includeUnapproved: true });
  const lesson = lessons.find((l) => l.id === assignment.id);
  const item = lesson ? lesson.contentItems.find((i) => i.id === contentItemId) : null;
  if (!lesson || !item) return res.status(404).render('404', { title: 'Not Found' });
  if (lesson.locked) return res.status(404).render('404', { title: 'Not Found' });
  // No read-only quiz preview page exists yet (same limitation Parent
  // Portal's own staff mode already has) - a quiz bar isn't even a link
  // in this mode (partials/lessons-view.ejs's own isLinkable), so this
  // only fires if the URL is typed directly.
  if (item.type === 'quiz') return res.status(404).render('404', { title: 'Not Found' });
  const nextItem = nextContentItemAfter(lessons, item.id);
  const nextItemHref = nextItem && nextItem.type !== 'quiz' ? `/teacher/content/${nextItem.id}` : null;
  // Opened from Attendance > View Lesson Plan: the back link returns there.
  const fromPlan = req.query.from === 'plan';
  res.render('teacher-lesson-content', {
    title: item.title || 'Assignment', cls, lesson, item, nextItem,
    nextItemHref: nextItemHref && fromPlan ? nextItemHref + '?from=plan' : nextItemHref,
    backHref: fromPlan ? `/teacher/classes/${cls.id}/view-lesson-plan` : `/teacher/classes/${cls.id}?tab=lessons`,
    backLabel: fromPlan ? `${cls.class_name} Lesson Plan` : `${cls.class_name} Lessons`,
  });
});

async function ownClassForTeacher(req) {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  return classes.find((c) => c.id === parseInt(req.params.id, 10)) || null;
}

function notYourClass(res) {
  return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
}

// A real request: "Edit class button shows class time, day, room, cost in
// a clean list. Allows teacher to change title, description, supply
// list." Lesson plans moved to their own Add/Edit Lesson Plan button.
router.get('/classes/:id/edit', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  const cls = await ownClassForTeacher(req);
  if (!cls) return notYourClass(res);
  res.render('teacher-class-edit', { title: `Edit ${cls.class_name}`, cls, error: req.query.error || null, notice: req.query.notice || null });
});

router.post('/classes/:id/edit', requirePortalPermission('view_teacher_classes'), async (req, res) => {
  const cls = await ownClassForTeacher(req);
  if (!cls) return notYourClass(res);
  const back = `/teacher/classes/${cls.id}/edit`;
  const className = (req.body.className || '').trim();
  if (!className) return res.redirect(back + '?error=' + encodeURIComponent('A class title is required.'));
  await updateClassTeacherFields(cls.id, {
    className,
    description: sanitizePostBody(req.body.description || ''),
    supplyList: (req.body.supplyList || '').trim(),
  });
  res.redirect(back + '?notice=' + encodeURIComponent('Class updated.'));
});

// A real request: "Add/edit lesson plan - if a lesson plan exists it will
// open the lesson plan to edit. If no lesson plan exists there will be a
// pop up that says there is no lesson plan for this class. Would you like
// to create a new one?" Then: "The page should have a button called add
// lesson... Click save and it becomes a bar on the screen. Click the bar
// and below it shows add assignments button..." A class's lesson plan is
// all of its lessons; each lesson holds its assignments. Lessons stay
// drafts until the teacher clicks Submit for Admin Approval, then show
// on the admins' Lesson Plan Approval log, and are published to the
// class once approved.
async function classLessonPlanId(classId) {
  const lessons = await assignmentsForClass(classId);
  return lessons.length ? lessons[0].id : null;
}

// "Yes" on the no-lesson-plan popup - opens the (empty) Lesson Plan page
// to add the first lesson.
router.post('/classes/:id/lesson-plan', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const cls = await ownClassForTeacher(req);
  if (!cls) return notYourClass(res);
  res.redirect(`/teacher/classes/${cls.id}/lesson-plan?notice=` + encodeURIComponent('Click Add Lesson to add the first lesson.'));
});

router.get('/classes/:id/lesson-plan{/:lessonId}', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const cls = await ownClassForTeacher(req);
  if (!cls) return notYourClass(res);
  const openLessonId = req.params.lessonId ? parseInt(req.params.lessonId, 10) : null;
  const lessons = [];
  for (const lesson of await assignmentsForClass(cls.id)) {
    const contentItems = (await contentItemsForAssignment(lesson.id, { includeAnswerKey: true })).map((item) => ({
      ...item,
      dueDateLabel: item.due_date ? formatDateLabel(item.due_date) : null,
    }));
    lessons.push({
      ...lesson,
      contentItems,
      openDateLabel: lesson.open_date ? formatDateLabel(lesson.open_date) : null,
      closeDateLabel: lesson.close_date ? formatDateLabel(lesson.close_date) : null,
      lessonPlanBlock: await teacherLessonPlanBlock(lesson),
      canDelete: teacherCanDeleteLesson(req, lesson),
    });
  }
  res.render('teacher-lesson-plan', {
    title: `${cls.class_name} Lesson Plan`,
    cls,
    lessons,
    openLessonId,
    unsubmittedSubPlans: await unsubmittedSubstitutePlanCount(cls.id),
    unsubmittedFee: await suggestedFees.hasUnsubmittedSuggestedFee(cls.id),
    canSubmit:
      lessons.some((l) => l.approval_status === 'draft' || l.approval_status === 'rejected') ||
      (await unsubmittedSubstitutePlanCount(cls.id)) > 0 ||
      (await suggestedFees.hasUnsubmittedSuggestedFee(cls.id)),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

// A real request: "Teacher is creating lesson plans they can also add a
// suggested per student fee that is submitted for approval." Saved as a
// draft here; Submit for Admin Approval sends it with the lessons.
router.post('/classes/:id/lesson-plan/suggested-fee', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const cls = await ownClassForTeacher(req);
  if (!cls) return notYourClass(res);
  const back = `/teacher/classes/${cls.id}/lesson-plan`;
  const raw = String(req.body.amount || '').replace(/[$,\s]/g, '');
  if (cls.suggested_fee_status === 'pending') return res.redirect(back + '?error=' + encodeURIComponent('Your suggested fee is waiting for admin approval and can\'t be changed right now.'));
  if (req.body.remove === '1' || raw === '') {
    await suggestedFees.saveSuggestedFee(cls.id, { cents: null });
    return res.redirect(back + '?notice=' + encodeURIComponent('Suggested fee removed.'));
  }
  const amount = Number(raw);
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || !(amount >= 0) || amount > 10000) return res.redirect(back + '?error=' + encodeURIComponent('Enter the fee as a dollar amount, like 15 or 12.50.'));
  await suggestedFees.saveSuggestedFee(cls.id, { cents: Math.round(amount * 100), note: String(req.body.note || '').trim().slice(0, 1000) });
  res.redirect(back + '?notice=' + encodeURIComponent('Suggested fee saved. Click Submit for Admin Approval to send it.'));
});

// One Submit for Admin Approval for the whole plan: every draft or
// rejected lesson goes to the admins' approval log.
router.post('/classes/:id/lesson-plan/submit', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const cls = await ownClassForTeacher(req);
  if (!cls) return notYourClass(res);
  const back = `/teacher/classes/${cls.id}/lesson-plan`;
  const lessons = await assignmentsForClass(cls.id);
  const submittedIds = [];
  for (const lesson of lessons) {
    if (lesson.approval_status === 'draft' || lesson.approval_status === 'rejected') {
      if (await submitAssignmentForApproval(lesson.id, req.portalAccount.id)) submittedIds.push(lesson.id);
    }
  }
  // A real request: "When teachers submit lessons for approval it will
  // send the entire lesson and any substitute lessons together for
  // approval." Draft/rejected substitute plans ride along with the first
  // lesson being sent - or, when no lesson needs sending, with the
  // class's most recent lesson, so Co-op Admin still reviews them on a
  // lesson's own approval page. They need a lesson to travel with.
  let subCount = 0;
  if (await unsubmittedSubstitutePlanCount(cls.id)) {
    const carrierId = submittedIds[0] || (lessons.length ? lessons[lessons.length - 1].id : null);
    if (!carrierId && !submittedIds.length) {
      return res.redirect(back + '?error=' + encodeURIComponent('Add a lesson first - substitute plans are sent for approval together with a lesson.'));
    }
    subCount = await submitSubstitutePlansForClass(cls.id, carrierId, req.portalAccount.id);
  }
  // The suggested per-student fee rides along the same way.
  let feeSent = false;
  if (await suggestedFees.hasUnsubmittedSuggestedFee(cls.id)) {
    const carrierId = submittedIds[0] || (lessons.length ? lessons[lessons.length - 1].id : null);
    if (!carrierId) return res.redirect(back + '?error=' + encodeURIComponent('Add a lesson first - the suggested fee is sent for approval together with a lesson.'));
    feeSent = await suggestedFees.submitSuggestedFee(cls.id, carrierId, req.portalAccount.id);
  }
  const count = submittedIds.length;
  if (!count && !subCount && !feeSent) return res.redirect(back + '?error=' + encodeURIComponent('There are no draft or rejected lessons, substitute plans or fees to submit.'));
  const parts = [];
  if (count) parts.push(`${count} lesson${count === 1 ? '' : 's'}`);
  if (subCount) parts.push(`${subCount} substitute plan${subCount === 1 ? '' : 's'}`);
  if (feeSent) parts.push('the suggested per-student fee');
  if (!count && !subCount) return res.redirect(back + '?notice=' + encodeURIComponent('Submitted the suggested per-student fee for admin approval.'));
  res.redirect(back + '?notice=' + encodeURIComponent(`Submitted ${parts.join(' and ')} for admin approval. ${count && subCount ? 'Students and substitutes' : count ? 'Students' : 'Substitutes'} will see ${count + subCount === 1 ? 'it' : 'them'} once approved.`));
});

router.post('/classes/:id/assignments', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const cls = classes.find((c) => c.id === parseInt(req.params.id, 10));
  // A real request: the Lesson Plan page's "Add Lesson" popup saves here
  // and the new lesson shows as an open bar on that page.
  const back = `/teacher/classes/${req.params.id}/lesson-plan`;
  if (!cls) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  }
  const title = (req.body.title || '').trim();
  if (!title) return res.redirect(back + '?error=' + encodeURIComponent('A lesson title is required.'));
  const id = await createAssignment({
    classId: cls.id,
    className: cls.class_name,
    title,
    description: (req.body.description || '').trim(),
    dueDate: req.body.dueDate || null,
    openDate: req.body.openDate || null,
    closeDate: req.body.closeDate || null,
    pointsPossible: req.body.pointsPossible ? parseInt(req.body.pointsPossible, 10) : null,
    createdByAccountId: req.portalAccount.id,
    approvalStatus: 'draft',
  });
  res.redirect(`${back}/${id}?notice=` + encodeURIComponent(`"${title}" added. Click Add Assignments to build it.`));
});

router.post('/classes/:id/assignments/reorder', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const classId = parseInt(req.params.id, 10);
  if (!classes.find((c) => c.id === classId)) return res.status(403).json({ error: 'not your class' });
  const assignmentIds = [].concat(req.body.assignmentIds || []).map((v) => parseInt(v, 10));
  await reorderAssignments(classId, assignmentIds);
  res.json({ ok: true });
});

router.get('/assignments/:id', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const assignment = await getAssignment(parseInt(req.params.id, 10));
  const cls = assignment ? classes.find((c) => c.id === assignment.class_id) : null;
  if (!cls) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  }
  const { rows } = await gradebookForAssignment(assignment.id);
  // Same fix as routes/admin-class-schedule.js's own identical route -
  // "the text is formatted row wise should be how it is displayed for
  // parent/student portal view," which already shows each item's own
  // due date.
  const contentItems = (await contentItemsForAssignment(assignment.id, { includeAnswerKey: true })).map((item) => ({
    ...item,
    dueDateLabel: item.due_date ? formatDateLabel(item.due_date) : null,
  }));
  const approvalEvents = await approvalEventsForAssignment(assignment.id);
  const lessonPlanBlock = await teacherLessonPlanBlock(assignment);
  res.render('teacher-gradebook', { title: assignment.title, cls, assignment, rows, contentItems, approvalEvents, lessonPlanBlock, notice: req.query.notice || null, error: req.query.error || null });
});

router.post('/assignments/:id/edit', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const assignmentId = parseInt(req.params.id, 10);
  const assignment = await getAssignment(assignmentId);
  const cls = assignment ? classes.find((c) => c.id === assignment.class_id) : null;
  if (!cls) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  }
  if (await blockLessonPlanEdit(res, assignment, req)) return;
  const back = lessonBack(req, assignmentId);
  const title = (req.body.title || '').trim();
  if (!title) return res.redirect(back + '?error=' + encodeURIComponent('A lesson title is required.'));
  await updateAssignment(assignmentId, {
    title,
    description: (req.body.description || '').trim(),
    dueDate: req.body.dueDate || null,
    openDate: req.body.openDate || null,
    closeDate: req.body.closeDate || null,
    pointsPossible: req.body.pointsPossible ? parseInt(req.body.pointsPossible, 10) : null,
  });
  res.redirect(back + '?notice=' + encodeURIComponent('Lesson details saved.'));
});

// A real request: "Teachers can create lesson plans in their teacher
// portal for a class and click submit for approval button, and then it
// will send a request for approval to the co-op admin portal lesson plan
// approval subpage." Only this teacher's own classes (assignmentForTeacher)
// and only a draft/rejected lesson (submitAssignmentForApproval no-ops
// otherwise).
router.post('/assignments/:id/submit-approval', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const found = await assignmentForTeacher(req, assignmentId);
  if (!found) return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  const back = `/teacher/assignments/${assignmentId}`;
  const submitted = await submitAssignmentForApproval(assignmentId, req.portalAccount.id);
  if (!submitted) return res.redirect(back + '?error=' + encodeURIComponent('Only a draft or rejected lesson can be submitted for approval.'));
  res.redirect(back + '?notice=' + encodeURIComponent('Submitted for approval. A Co-op Admin will review it before students can see it.'));
});

// A real request: "Teachers should be able to delete lessons or
// assignments they have created in draft." A lesson this teacher created
// on their own class, still a draft (or sent back as rejected) - never
// one waiting on an admin or already approved. Its assignments go with it.
function teacherCanDeleteLesson(req, assignment) {
  return !!assignment && assignment.created_by_account_id === req.portalAccount.id && (assignment.approval_status === 'draft' || assignment.approval_status === 'rejected');
}

router.post('/assignments/:id/delete', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const found = await assignmentForTeacher(req, assignmentId);
  if (!found) return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  const planPage = `/teacher/classes/${found.cls.id}/lesson-plan`;
  if (!teacherCanDeleteLesson(req, found.assignment)) {
    return res.redirect(planPage + '?error=' + encodeURIComponent('Only a draft lesson you created can be deleted.'));
  }
  await deleteAssignment(assignmentId);
  res.redirect(planPage + '?notice=' + encodeURIComponent(`Deleted the lesson "${found.assignment.title}".`));
});

// --- Lesson content items + quiz questions (same "video/text/file/quiz,
// drop down of the different links and activities" model Co-op Admin's
// own routes/admin-class-schedule.js uses, scoped here to classes this
// teacher actually teaches). ---

async function assignmentForTeacher(req, assignmentId) {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const assignment = await getAssignment(assignmentId);
  const cls = assignment ? classes.find((c) => c.id === assignment.class_id) : null;
  return cls ? { assignment, cls } : null;
}

// A real request: a lesson that came from an admin's lesson plan can only
// be edited on this class (never the shared plan) and only when that plan
// allows teacher edits and isn't locked - see utils/lessonPlans.js's own
// teacherLessonPlanBlock. Redirects back with the reason and returns true
// when the edit isn't allowed.
async function blockLessonPlanEdit(res, assignment, req) {
  const reason = await teacherLessonPlanBlock(assignment);
  if (!reason) return false;
  res.redirect(lessonBack(req, assignment.id) + '?error=' + encodeURIComponent(reason));
  return true;
}

// Where a lesson/assignment form goes back to: the class Lesson Plan page
// (with that lesson's bar open) when it was submitted from there, else the
// lesson's own page. Only ever a Lesson Plan page path - never an
// arbitrary posted URL.
function lessonBack(req, assignmentId) {
  const returnTo = req && req.body ? String(req.body.returnTo || '') : '';
  return /^\/teacher\/classes\/\d+\/lesson-plan(\/\d+)?$/.test(returnTo) ? returnTo : `/teacher/assignments/${assignmentId}`;
}

async function contentItemForTeacher(req, contentItemId) {
  const contentItem = await getContentItem(contentItemId);
  if (!contentItem) return null;
  const found = await assignmentForTeacher(req, contentItem.assignment_id);
  return found ? { contentItem, ...found } : null;
}

// lessonAttachmentFileFilter (utils/uploads.js) - shared with
// routes/admin-class-schedule.js (and now student/parent-portal.js's own
// Assignment Submission upload) since they all post to/accept the same
// file types.
const MAX_LESSON_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const lessonAttachmentUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_LESSON_ATTACHMENT_BYTES }, fileFilter: lessonAttachmentFileFilter });
function uploadLessonAttachment(req, res, next) {
  lessonAttachmentUpload.single('attachment')(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.redirect(
        `/teacher/assignments/${req.params.id}?error=` +
          encodeURIComponent(`That file is too large - assignment attachments are limited to ${MAX_LESSON_ATTACHMENT_BYTES / (1024 * 1024)}MB.`)
      );
    }
    next(err);
  });
}
const LESSON_CONTENT_TYPES = ['video', 'text', 'file', 'quiz', 'assignment_upload', 'assignment_submission'];

router.post('/assignments/:id/content', requirePortalPermission('view_teacher_assignments'), uploadLessonAttachment, async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const found = await assignmentForTeacher(req, assignmentId);
  if (!found) return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  if (await blockLessonPlanEdit(res, found.assignment, req)) return;
  const back = lessonBack(req, assignmentId);
  const type = req.body.type;
  if (!LESSON_CONTENT_TYPES.includes(type)) return res.redirect(back + '?error=' + encodeURIComponent('Choose a content type.'));

  let attachmentUrl = null;
  let attachmentName = null;
  if (type === 'assignment_upload' && req.file) {
    attachmentUrl = await saveLessonAttachment(req.file);
    attachmentName = req.file.originalname;
  }

  // A real bug report: "if I add an assignment to a class when I save it
  // says something went wrong" - views/partials/lesson-content-manage.ejs
  // (shared with Co-op Admin's own identical route) keeps every content-
  // type section's fields in the DOM at once (just CSS-hidden, not
  // removed), and two pairs of them used to share a name (video/file's
  // "description", text/assignment_upload's "body"), so a real form
  // submit always sent both as a 2-element array - .trim() or
  // sanitizePostBody() on that array threw regardless of which type was
  // actually selected. Each field now has its own unique name.
  // A real bug report: "Class edit, assignments. When adding a text
  // description assignment. It should appear the way it was typed." Same
  // fix as routes/admin-class-schedule.js's own identical route - a
  // Text Description's body is a plain <textarea>, not the rich-text
  // editor assignment_upload/assignment_submission use, so sanitizing it
  // as HTML could silently eat anything typed that looked like a tag.
  await createContentItem({
    assignmentId,
    type,
    title: (req.body.title || '').trim(),
    videoUrl: type === 'video' ? (req.body.videoUrl || '').trim() : null,
    body:
      type === 'text'
        ? (req.body.body || '').trim()
        : type === 'assignment_upload'
        ? sanitizePostBody(req.body.assignmentBody || '')
        : type === 'assignment_submission'
        ? sanitizePostBody(req.body.submissionBody || '')
        : null,
    fileUrl: type === 'file' ? (req.body.fileUrl || '').trim() : null,
    description: type === 'video' ? (req.body.description || '').trim() : type === 'file' ? (req.body.fileDescription || '').trim() : null,
    attachmentUrl,
    attachmentName,
    pointsPossible: type === 'assignment_submission' && req.body.submissionPointsPossible ? parseInt(req.body.submissionPointsPossible, 10) : null,
    dueDate: (req.body.contentDueDate || '').trim() || null,
    // A real request: "mark them teacher only" - hidden from students and parents.
    teacherOnly: req.body.teacherOnly === '1',
  });
  res.redirect(back + '?notice=' + encodeURIComponent('Assignment added.'));
});

// Mirrors routes/admin-class-schedule.js's own content/:id/edit route - a
// real bug report: "I have zero way of managing the quizzes or any other
// created assignments" applied here too, since this page shares the same
// views/partials/lesson-content-manage.ejs form.
router.post('/content/:id/edit', requirePortalPermission('view_teacher_assignments'), uploadLessonAttachment, async (req, res) => {
  const found = await contentItemForTeacher(req, parseInt(req.params.id, 10));
  if (!found) return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  if (await blockLessonPlanEdit(res, found.assignment, req)) return;
  const contentItem = found.contentItem;
  const back = lessonBack(req, found.assignment.id);
  const type = contentItem.type;

  let attachmentUrl = contentItem.attachment_url;
  let attachmentName = contentItem.attachment_name;
  if (type === 'assignment_upload' && req.file) {
    attachmentUrl = await saveLessonAttachment(req.file);
    attachmentName = req.file.originalname;
  }

  await updateContentItem(contentItem.id, {
    title: (req.body.title || '').trim(),
    videoUrl: type === 'video' ? (req.body.videoUrl || '').trim() : contentItem.video_url,
    body:
      type === 'text'
        ? (req.body.body || '').trim()
        : type === 'assignment_upload'
        ? sanitizePostBody(req.body.assignmentBody || '')
        : type === 'assignment_submission'
        ? sanitizePostBody(req.body.submissionBody || '')
        : contentItem.body,
    fileUrl: type === 'file' ? (req.body.fileUrl || '').trim() : contentItem.file_url,
    description: type === 'video' ? (req.body.description || '').trim() : type === 'file' ? (req.body.fileDescription || '').trim() : contentItem.description,
    attachmentUrl,
    attachmentName,
    pointsPossible: type === 'assignment_submission' && req.body.submissionPointsPossible ? parseInt(req.body.submissionPointsPossible, 10) : null,
    dueDate: (req.body.contentDueDate || '').trim() || null,
    // A real request: "mark them teacher only" - hidden from students and parents.
    teacherOnly: req.body.teacherOnly === '1',
  });
  res.redirect(back + '?notice=' + encodeURIComponent('Assignment updated.'));
});

router.post('/content/:id/delete', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const found = await contentItemForTeacher(req, parseInt(req.params.id, 10));
  if (!found) return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  if (await blockLessonPlanEdit(res, found.assignment, req)) return;
  await deleteContentItem(found.contentItem.id);
  res.redirect(lessonBack(req, found.assignment.id) + '?notice=' + encodeURIComponent('Content removed.'));
});

// Mirrors routes/admin-class-schedule.js's own content/:id/submissions
// pair - a real request: "the student will see an upload link," which
// needs somewhere for a teacher to see what was uploaded and enter
// points + a letter/percentage grade + feedback.
router.get('/content/:id/submissions', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const found = await contentItemForTeacher(req, parseInt(req.params.id, 10));
  if (!found || !['assignment_submission', 'assignment_upload'].includes(found.contentItem.type)) return res.status(404).send('Not found');
  const submissions = await submissionsForContentItem(found.contentItem.id);
  res.render('teacher-assignment-submissions', {
    title: found.contentItem.title || 'Assignment Submission',
    cls: found.cls,
    contentItem: found.contentItem,
    assignment: found.assignment,
    rows: submissions.rows,
    notice: req.query.notice || null,
  });
});

router.post('/content/:id/submissions', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const contentItemId = parseInt(req.params.id, 10);
  const found = await contentItemForTeacher(req, contentItemId);
  if (!found || !['assignment_submission', 'assignment_upload'].includes(found.contentItem.type)) return res.status(404).send('Not found');
  const submissions = await submissionsForContentItem(contentItemId);
  for (const row of submissions.rows) {
    if (!row.submission_id) continue;
    const pointsField = req.body[`points_${row.student_id}`];
    await gradeAssignmentSubmission({
      contentItemId,
      studentId: row.student_id,
      pointsEarned: pointsField ? parseFloat(pointsField) : null,
      gradeLetter: (req.body[`grade_${row.student_id}`] || '').trim(),
      feedback: (req.body[`feedback_${row.student_id}`] || '').trim(),
    });
  }
  res.redirect(`/teacher/content/${contentItemId}/submissions?notice=` + encodeURIComponent('Grades saved.'));
});

router.post('/assignments/:id/content/reorder', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const found = await assignmentForTeacher(req, assignmentId);
  if (!found) return res.status(403).json({ error: 'not your class' });
  const blocked = await teacherLessonPlanBlock(found.assignment);
  if (blocked) return res.status(403).json({ error: blocked });
  const contentItemIds = [].concat(req.body.contentItemIds || []).map((v) => parseInt(v, 10));
  await reorderContentItems(assignmentId, contentItemIds);
  res.json({ ok: true });
});

router.get('/content/:id/questions', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const found = await contentItemForTeacher(req, parseInt(req.params.id, 10));
  if (!found || found.contentItem.type !== 'quiz') return res.status(404).send('Not found');
  const items = await contentItemsForAssignment(found.assignment.id, { includeAnswerKey: true });
  const questions = items.find((i) => i.id === found.contentItem.id).questions;
  res.render('teacher-quiz-questions', {
    title: `Questions - ${found.contentItem.title || 'Quiz'}`,
    basePath: '/teacher',
    assignment: found.assignment,
    contentItem: found.contentItem,
    questions,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

router.post('/content/:id/questions', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const found = await contentItemForTeacher(req, parseInt(req.params.id, 10));
  if (!found) return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  if (await blockLessonPlanEdit(res, found.assignment, req)) return;
  const back = `/teacher/assignments/${found.assignment.id}`;
  const type = req.body.type === 'short_answer' ? 'short_answer' : 'multiple_choice';
  const prompt = (req.body.prompt || '').trim();
  if (!prompt) return res.redirect(back + '?error=' + encodeURIComponent('A question prompt is required.'));
  const correctIndex = req.body.correctChoice;
  const choices = [1, 2, 3, 4].map((n) => ({
    label: (req.body[`choice${n}`] || '').trim(),
    isCorrect: String(correctIndex) === String(n),
  }));
  await createQuizQuestion({
    contentItemId: found.contentItem.id,
    type,
    prompt,
    pointsPossible: req.body.pointsPossible ? Number(req.body.pointsPossible) : 1,
    choices: type === 'multiple_choice' ? choices : [],
  });
  res.redirect(back + '?notice=' + encodeURIComponent('Question added.'));
});

router.post('/questions/:id/delete', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const questionId = parseInt(req.params.id, 10);
  const question = await db.prepare('SELECT q.*, lci.assignment_id FROM quiz_questions q JOIN lesson_content_items lci ON lci.id = q.content_item_id WHERE q.id = ?').get(questionId);
  if (!question) return res.status(404).send('Not found');
  const found = await assignmentForTeacher(req, question.assignment_id);
  if (!found) return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  if (await blockLessonPlanEdit(res, found.assignment, req)) return;
  await deleteQuizQuestion(questionId);
  res.redirect(`/teacher/assignments/${found.assignment.id}?notice=` + encodeURIComponent('Question removed.'));
});

router.get('/quiz-review', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const pending = await pendingReviewAnswers(classes.map((c) => c.id));
  res.render('teacher-quiz-review', { title: 'Quiz Review', pending, notice: req.query.notice || null });
});

router.post('/quiz-answers/:id/score', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const answerId = parseInt(req.params.id, 10);
  const answer = await db
    .prepare(
      `SELECT lci.assignment_id FROM quiz_answers qa
       JOIN quiz_attempts qat ON qat.id = qa.attempt_id
       JOIN lesson_content_items lci ON lci.id = qat.content_item_id
       WHERE qa.id = ?`
    )
    .get(answerId);
  if (!answer) return res.status(404).send('Not found');
  const found = await assignmentForTeacher(req, answer.assignment_id);
  if (!found) return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  const pointsEarned = req.body.pointsEarned === '' || req.body.pointsEarned == null ? 0 : Number(req.body.pointsEarned);
  await scoreAnswer({ answerId, isCorrect: pointsEarned > 0, pointsEarned, gradedByAccountId: req.portalAccount.id });
  res.redirect('/teacher/quiz-review?notice=' + encodeURIComponent('Answer scored.'));
});

router.post('/assignments/:id/grades', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const assignmentId = parseInt(req.params.id, 10);
  const assignment = await getAssignment(assignmentId);
  const cls = assignment ? classes.find((c) => c.id === assignment.class_id) : null;
  if (!cls) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  }

  const { rows } = await gradebookForAssignment(assignmentId);
  for (const row of rows) {
    const rawPoints = req.body[`points_${row.student_id}`];
    const pointsEarned = rawPoints === '' || rawPoints == null ? null : Number(rawPoints);
    const feedback = (req.body[`feedback_${row.student_id}`] || '').trim();
    await saveGrade({ assignmentId, studentId: row.student_id, pointsEarned, feedback, gradedByAccountId: req.portalAccount.id });
  }
  res.redirect(`/teacher/assignments/${assignmentId}?notice=` + encodeURIComponent('Grades saved.'));
});

// --- Attendance tab ---
// A real request: teacher portal gets its own Attendance tab. Reuses the
// exact same buildRosterGridData/attendance-grid.js auto-save pattern the
// kiosk Class Check-In attendance screen already established
// (routes/kiosk-class-checkin.js) - a teacher marking their own class's
// attendance for today is the same trust level as a staff member running
// that class at the kiosk, just reached through the portal instead.

router.get('/attendance', requirePortalPermission('view_teacher_attendance'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  res.render('teacher-attendance', { title: 'Attendance', classes });
});

router.get('/classes/:id/attendance', requirePortalPermission('view_teacher_attendance'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const cls = classes.find((c) => c.id === parseInt(req.params.id, 10));
  if (!cls) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher/attendance', backLabel: 'Back to Attendance' });
  }
  res.render('teacher-class-attendance', { title: `${cls.class_name} Attendance`, cls, ...(await todayAttendanceForClass(cls)) });
});

// A real request: the sidebar Attendance page "should only have check in,
// check out, view lesson plan and view substitute plan" - read-only views
// of this teacher's own class (every status, with its badge), same
// content as the class QR code's pages.
router.get('/classes/:id/view-lesson-plan', requirePortalPermission('view_teacher_attendance'), async (req, res) => {
  const cls = await ownClassForTeacher(req);
  if (!cls) return notYourClass(res);
  res.render('teacher-class-view-lesson-plan', { title: `${cls.class_name} Lesson Plan`, cls, lessons: await lessonPlanSummary(cls.id, { approvedOnly: false }) });
});

router.get('/classes/:id/view-substitute-plan', requirePortalPermission('view_teacher_attendance'), async (req, res) => {
  const cls = await ownClassForTeacher(req);
  if (!cls) return notYourClass(res);
  res.render('teacher-class-view-substitute-plan', { title: `${cls.class_name} Substitute Plan`, cls, plans: await substitutePlansForClass(cls.id) });
});

// Same status:<memberId>:<date> body-key convention as every other
// attendance-grid.js consumer (admin-rosters.js, kiosk-class-checkin.js) -
// public/js/attendance-grid.js drives this endpoint unmodified, just
// pointed here via data-endpoint.
router.post('/classes/:id/attendance', requirePortalPermission('view_teacher_attendance'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const cls = classes.find((c) => c.id === parseInt(req.params.id, 10));
  if (!cls || !cls.roster_id) return res.status(403).send('Not authorized');
  const roster = await db.prepare('SELECT * FROM rosters WHERE id = ?').get(cls.roster_id);
  if (!roster) return res.status(404).send('Not found');

  const upsert = db.prepare(
    `INSERT INTO attendance (member_id, roster_id, session_date, status, source)
     VALUES (?, ?, ?, ?, 'manual')
     ON CONFLICT(member_id, roster_id, session_date) DO UPDATE SET
       status = excluded.status,
       source = 'manual'`
  );
  const clear = db.prepare('DELETE FROM attendance WHERE member_id = ? AND roster_id = ? AND session_date = ?');

  for (const key of Object.keys(req.body)) {
    const match = /^status:(\d+):(\d{4}-\d{2}-\d{2})$/.exec(key);
    if (!match) continue;
    const [, memberId, date] = match;
    const value = (req.body[key] || '').trim();
    if (value === 'present' || value === 'late' || value === 'absent') {
      await upsert.run(parseInt(memberId, 10), roster.id, date, value);
    } else {
      await clear.run(parseInt(memberId, 10), roster.id, date);
    }
  }

  if (req.get('X-Requested-With') === 'fetch') return res.json({ ok: true });
  res.redirect(`/teacher/classes/${cls.id}/attendance`);
});

// A real request: "Teacher portal. Attendance, click on a class to take
// Attendance, you can click on each block to add Attendance manually.
// There should also be the purple check in and out buttons for barcode
// scanning." The manual click-a-block marking above already exists
// (each cell's own colored .roster-cell-select, same convention every
// other attendance grid in this app uses); this is the SAME barcode-scan
// flow the Kiosk's own Class Check-In surface already has (routes/kiosk-
// class-checkin.js's own GET /classes/:id/scan + POST .../scan/checkin|
// checkout, reusing its exact same views/kiosk-class-checkin-scan.ejs -
// that view/its own script are already fully generic, driven by
// scanBaseUrl/completeUrl/mode body data attributes, not hardcoded kiosk
// paths), just gated by this teacher's own portal login + class
// ownership (classesForTeacher) instead of the kiosk's shared PIN. A
// teacher marking attendance for their OWN class is already trusted with
// manual present/late/absent above; scanning barcodes for that same
// class is the same trust level, reached without re-entering a PIN that
// isn't theirs to begin with.
const SCAN_MODES = ['checkin', 'checkout'];

router.get('/classes/:id/scan', requirePortalPermission('view_teacher_attendance'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const cls = classes.find((c) => c.id === parseInt(req.params.id, 10));
  if (!cls) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't teach that class.", backHref: '/teacher/attendance', backLabel: 'Back to Attendance' });
  }
  const mode = SCAN_MODES.includes(req.query.mode) ? req.query.mode : 'checkin';
  res.render('kiosk-class-checkin-scan', {
    title: `${mode === 'checkout' ? 'Check Out' : 'Check In'} - ${cls.class_name}`,
    mode,
    dateLabel: formatDateLong(todayISO()),
    heading: cls.class_name,
    scanBaseUrl: `/teacher/classes/${cls.id}`,
    completeUrl: `/teacher/classes/${cls.id}/attendance`,
  });
});

// Shared setup for both scan actions below - same resolve-the-member/
// is-the-class-in-session-today shape as routes/kiosk-class-checkin.js's
// own resolveScan, just re-deriving this teacher's own staffed classes
// instead of trusting req.session.classCheckinUnlocked. Returns null
// (having already sent a JSON error response) on any failure, same
// `const ctx = await resolveTeacherScan(...); if (!ctx) return;` shape.
async function resolveTeacherScan(req, res, member) {
  const classId = parseInt(req.params.id, 10);
  const classes = await classesForTeacher(member);
  const cls = classes.find((c) => c.id === classId);
  if (!cls || !cls.roster_id) {
    res.json({ ok: false, message: 'Class not found.' });
    return null;
  }
  const activeSemesterId = await getActiveKioskSemesterId();
  if (activeSemesterId != null && cls.semester_id !== activeSemesterId) {
    res.json({ ok: false, message: `${cls.class_name} is not part of the Kiosk's current semester.` });
    return null;
  }

  const { member: scannedMember, ambiguous } = await findMemberByBarcodeOrName(req.body.barcode);
  if (ambiguous) {
    res.json({ ok: false, message: 'More than one member has that name - please scan a barcode instead.' });
    return null;
  }
  if (!scannedMember) {
    res.json({ ok: false, message: 'Not recognized. Please see an attendant.' });
    return null;
  }

  const today = todayISO();
  // A class roster has no session dates of its own - it borrows them
  // from the day's Student roster (same reasoning kiosk-class-
  // checkin.js's own resolveScan documents), so "is this class in
  // session today" has to check the day's Student roster's own
  // roster_dates, not cls.roster_id.
  const studentRosterId = await ensureDayRoster(cls.day, 'student');
  const inSessionToday = await db.prepare('SELECT 1 FROM roster_dates WHERE roster_id = ? AND session_date = ?').get(studentRosterId, today);
  if (!inSessionToday) {
    res.json({ ok: false, message: `${cls.class_name} isn't in session today.` });
    return null;
  }

  const enrolled = await db.prepare('SELECT 1 FROM roster_members WHERE roster_id = ? AND member_id = ?').get(cls.roster_id, scannedMember.id);
  if (!enrolled) {
    res.json({ ok: false, message: `${scannedMember.name} is not enrolled in ${cls.class_name}.` });
    return null;
  }

  return { cls, member: scannedMember, today };
}

router.post('/classes/:id/scan/checkin', requirePortalPermission('view_teacher_attendance'), async (req, res) => {
  if (teacherScanLimiter.isLimited(req.ip)) {
    return res.json({ ok: false, message: 'Too many check-ins from this device right now. Please wait a moment and try again.' });
  }
  teacherScanLimiter.recordAttempt(req.ip);

  const member = await memberForAccount(req.portalAccount.id);
  const ctx = await resolveTeacherScan(req, res, member);
  if (!ctx) return;
  const { cls, member: scannedMember, today } = ctx;

  const existing = await db
    .prepare('SELECT status FROM attendance WHERE member_id = ? AND roster_id = ? AND session_date = ?')
    .get(scannedMember.id, cls.roster_id, today);
  if (existing && existing.status === 'present') {
    return res.json({ ok: true, alreadyChecked: true, name: scannedMember.name, message: `${scannedMember.name} is already checked in to ${cls.class_name}.` });
  }

  await db
    .prepare(
      `INSERT INTO attendance (member_id, roster_id, session_date, status, check_in_time, source)
       VALUES (?, ?, ?, 'present', ?, 'teacher_portal_checkin')
       ON CONFLICT(member_id, roster_id, session_date)
       DO UPDATE SET status = 'present', check_in_time = excluded.check_in_time, source = 'teacher_portal_checkin', recorded_at = now_text()`
    )
    .run(scannedMember.id, cls.roster_id, today, Date.now());

  res.json({ ok: true, name: scannedMember.name, message: `Welcome, ${scannedMember.name}!` });
});

router.post('/classes/:id/scan/checkout', requirePortalPermission('view_teacher_attendance'), async (req, res) => {
  if (teacherScanLimiter.isLimited(req.ip)) {
    return res.json({ ok: false, message: 'Too many check-outs from this device right now. Please wait a moment and try again.' });
  }
  teacherScanLimiter.recordAttempt(req.ip);

  const member = await memberForAccount(req.portalAccount.id);
  const ctx = await resolveTeacherScan(req, res, member);
  if (!ctx) return;
  const { cls, member: scannedMember, today } = ctx;

  const existing = await db
    .prepare('SELECT check_out_time FROM checkouts WHERE member_id = ? AND roster_id = ? AND session_date = ?')
    .get(scannedMember.id, cls.roster_id, today);
  if (existing) {
    return res.json({ ok: true, alreadyChecked: true, name: scannedMember.name, message: `${scannedMember.name} is already checked out of ${cls.class_name}.` });
  }

  await db
    .prepare(
      `INSERT INTO checkouts (member_id, roster_id, session_date, number, check_out_time)
       VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT(member_id, roster_id, session_date)
       DO UPDATE SET check_out_time = excluded.check_out_time, recorded_at = now_text()`
    )
    .run(scannedMember.id, cls.roster_id, today, Date.now());

  res.json({ ok: true, name: scannedMember.name, message: `${scannedMember.name} checked out of ${cls.class_name}.` });
});

// --- Assignments tab (across every class this teacher is staffed on) ---

router.get('/assignments', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const assignmentsByClass = [];
  for (const cls of classes) {
    const assignments = (await assignmentsForClass(cls.id)).map((a) => ({ ...a, dueDateLabel: a.due_date ? formatDateLabel(a.due_date) : null }));
    assignmentsByClass.push({ cls, assignments });
  }
  res.render('teacher-assignments', { title: 'Assignments', assignmentsByClass });
});

// "Approved by Admins" - a real request: "When the admin approves the
// lesson plan, it will show on the teacher side on the lesson plan
// approved by admins." Every approved lesson across this teacher's own
// classes (including ones approved by default - admin-assigned or
// pre-existing - since those are just as visible to students).
router.get('/lesson-plans/approved', requirePortalPermission('view_teacher_assignments'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const approvedByClass = [];
  for (const cls of classes) {
    const lessons = (await assignmentsForClass(cls.id))
      .filter((a) => a.approval_status === 'approved')
      .map((a) => ({ ...a, reviewedAtLabel: a.reviewed_at ? formatFriendlyTimestamp(a.reviewed_at) : null }));
    approvedByClass.push({ cls, lessons });
  }
  res.render('teacher-approved-lesson-plans', { title: 'Approved by Admins', approvedByClass });
});

// --- Reports tab: a simple per-class grade summary ---

router.get('/reports', async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForTeacher(member);
  const reports = [];
  for (const cls of classes) {
    const assignments = await assignmentsForClass(cls.id);
    const assignmentReports = [];
    for (const a of assignments) {
      const { rows } = await gradebookForAssignment(a.id);
      const graded = rows.filter((r) => r.points_earned != null);
      const avgPercent = graded.length && a.points_possible ? Math.round((graded.reduce((sum, r) => sum + Number(r.points_earned), 0) / graded.length / a.points_possible) * 100) : null;
      assignmentReports.push({ assignment: a, gradedCount: graded.length, totalCount: rows.length, avgPercent });
    }
    reports.push({ cls, assignmentReports });
  }
  res.render('teacher-reports', { title: 'Reports', reports });
});

// --- Instructor Profile: a teacher's own self-editable bio ---
//
// A real request: "Teachers can edit their instructor profile on the
// teacher portal if they are given permission to view that portal and
// if their profile has been enabled." Being inside this router at all
// already proves the first half (router.use(requirePortalAuth,
// requirePortal('teacher')) above - no page here is reachable without
// the 'teacher' role); the second half (profile.enabled, admin-only -
// see routes/admin-teachers.js's own setInstructorProfileEnabled) is
// checked here on every request rather than trusted from a stale page
// render, same as every other "is this actually still allowed" check
// elsewhere in this app.
router.get('/instructor-profile', requirePortalPermission('view_teacher_instructor_profile'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const profile = await instructorProfile(member.id);
  res.render('teacher-instructor-profile', {
    title: 'Instructor Profile',
    enabled: !!(profile && profile.enabled),
    profile: profile || {},
    notice: req.query.notice || null,
  });
});

router.post('/instructor-profile', requirePortalPermission('view_teacher_instructor_profile'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const profile = await instructorProfile(member.id);
  // A direct POST replay after an admin disables the profile mid-session
  // shouldn't still be able to write - re-checked here, not just hidden
  // on the GET form.
  if (!profile || !profile.enabled) return res.redirect('/teacher/instructor-profile');
  await saveInstructorProfile(member.id, {
    email: (req.body.email || '').trim(),
    phone: (req.body.phone || '').trim(),
    aboutMe: (req.body.aboutMe || '').trim(),
    qualifications: (req.body.qualifications || '').trim(),
    qualificationsVisible: !!req.body.qualificationsVisible,
  });
  res.redirect('/teacher/instructor-profile?notice=' + encodeURIComponent('Instructor profile saved.'));
});

// A real bug report: "Teacher portal. When clicking on training tab it
// goes to parent portal. It should stay in teacher portal." Mirrors
// routes/parent-portal.js's own GET /training exactly - the shared,
// originally-anonymous-only Training module (routes/training.js) has no
// Co-op Teacher Portal equivalent of Parent Portal's own nav-shelled bridging
// page, so Co-op Teacher Portal's own nav link fell straight through to the
// bare "pick your name" picker (effectively landing on no portal shell
// at all, perceived as "goes to parent portal" since that's the other
// shell these shared Training routes DO already special-case via
// routes/training.js's own signedInPortalTitle). This auto-resolves the
// signed-in teacher's own member id and writes it straight into
// req.session.trainingMemberId, skipping the picker entirely, the same
// way the parent one does - the shared /training/:id/play etc. routes
// then keep working unchanged afterward.
router.get('/training', requirePortalPermission('view_teacher_training'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.render('teacher-training', { title: 'Training', assignments: [] });
  req.session.trainingMemberId = member.id;
  res.render('teacher-training', { title: 'Training', assignments: await trainingModule.myAssignments(member.id) });
});

// A real request: "Next to add a lesson plan button should be the add a
// substitute plan button" - a teacher's own classes only.
mountSubstitutePlanRoutes(router, {
  pathPrefix: '/classes',
  middleware: [requirePortalPermission('view_teacher_assignments')],
  pathFor: (classId) => `/teacher/classes/${classId}/substitute-plan`,
  loadClass: ownClassForTeacher,
  onForbidden: notYourClass,
  view: 'teacher-substitute-plan',
  newPlanStatus: 'draft',
  // A real request: "Teachers should be able to delete their sub plan as
  // well" - same rule as lessons: a draft (or rejected) plan they created.
  canDelete: (req, plan) => teacherCanDeleteLesson(req, plan),
});

module.exports = router;
