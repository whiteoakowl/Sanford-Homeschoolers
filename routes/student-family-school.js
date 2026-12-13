// Family School Management (Student Portal side) - a real request:
// "These classes will then appear under the students portal to work ok
// and complete." Read-only (plus Mark Complete/Upload actions) - every
// route here re-derives the signed-in student's own assigned classes
// from scratch before trusting any class/content item id in the URL,
// same rule routes/student-portal.js's own content routes already
// document. See utils/familySchool.js's own header comment for the
// schema/scope rationale (no quiz type, no lesson locking).
const express = require('express');
const router = express.Router();
const multer = require('../utils/stagedMulter');
const db = require('../db');
const { sanitizePostBody } = require('../utils/sanitizeHtml');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { memberForAccount } = require('../utils/portalAuth');
const { lessonAttachmentFileFilter } = require('../utils/uploads');
const { formatDateLabel, formatTime } = require('../utils/dates');
const { avatarColorFor } = require('../utils/members');
const {
  classesForStudent,
  lessonsForStudentView,
  getContentItem,
  getLesson,
  nextContentItemAfter,
  markLessonItemComplete,
  submitAssignment,
  saveAttachment,
  gradesForStudent,
  weeksForOwner,
  weekGrid,
  subjectBreakdownForGrid,
  attendanceForSchoolYear,
  currentSchoolYear,
  portfolioForStudent,
  volunteerHoursForStudent,
} = require('../utils/familySchool');

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

router.use(requirePortalAuth, requirePortal('student'));

// Co-op attendance (kiosk check-in/check-out, taken by a teacher/admin -
// never something a student marks themselves) for the Attendance page's
// own "Co-op Attendance" view below - a real request: "Dropdown menu to
// choose co-op attendance or family homeschool attendance." Student
// Portal never had a standalone Co-op Attendance view of its own before
// this (only a per-class Attendance tab, already read-only, on each
// class's own detail page - routes/student-portal.js's own GET
// /classes/:id). Same shape/queries as Member Profile's own Attendance
// tab (routes/main-admin-members.js's own attendanceHistoryForMember/
// groupAttendanceByRoster, kept as a per-route-file copy by that file's
// own established convention), reusing the exact same read-only
// accordion partial (views/partials/member-attendance-rosters.ejs) that
// already renders it there - grouped by class/roster, nothing to add or
// edit, same as the Family Homeschool view right beside it.
async function attendanceHistoryForMember(memberId) {
  return db
    .prepare(
      `SELECT r.name AS "rosterName", a.session_date AS date, a.status,
              a.check_in_time AS "checkInTime", c.check_out_time AS "checkOutTime"
       FROM attendance a
       JOIN rosters r ON r.id = a.roster_id
       LEFT JOIN checkouts c ON c.member_id = a.member_id AND c.roster_id = a.roster_id AND c.session_date = a.session_date
       WHERE a.member_id = ?
       ORDER BY a.session_date DESC
       LIMIT 25`
    )
    .all(memberId);
}

function formatAttendanceHistory(rows) {
  return rows.map((r) => ({
    rosterName: r.rosterName,
    dateLabel: formatDateLabel(r.date),
    statusLabel: r.status === 'present' ? 'Present' : r.status === 'late' ? 'Late' : 'Absent',
    status: r.status,
    checkInTime: r.checkInTime ? formatTime(r.checkInTime) : null,
    checkOutTime: r.checkOutTime ? formatTime(r.checkOutTime) : null,
  }));
}

function groupAttendanceByRoster(history) {
  const order = [];
  const byRoster = new Map();
  history.forEach((h) => {
    if (!byRoster.has(h.rosterName)) {
      byRoster.set(h.rosterName, []);
      order.push(h.rosterName);
    }
    byRoster.get(h.rosterName).push(h);
  });
  return order.map((rosterName) => ({ rosterName, rows: byRoster.get(rosterName) }));
}

router.get('/family-school', async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  res.render('student-family-school-classes', {
    title: 'Homeschool Classes',
    classes: await classesForStudent(member.id),
  });
});

router.get('/family-school/grades', requirePortalPermission('view_student_grades'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  res.render('student-family-school-grades', { title: 'Homeschool Grades', grades: await gradesForStudent(member.id) });
});

// A real request: "Classroom dashboard subpages. Classes, grades,
// attendance, chat, portfolio, transcripts." Read-only, current school
// year only - the colored present/absent calendar Parent Portal's own
// identical page shows, minus the click-to-toggle and Filter/Export/
// Print/PDF controls (a parent marks attendance; a student just looks
// at it), same simplification this file's own Grades/Overview pages
// above already apply to their own Parent Portal counterparts.
//
// A later real request: "Dropdown menu to choose co-op attendance or
// family homeschool attendance. Students can't add present and absent
// dates to the family homeschool management attendance. They can only
// view this and only parents can edit it." The Family Homeschool view
// above was already exactly that (no add/edit controls ever rendered to
// a student, and no POST route in this whole file touches attendance) -
// nothing to fix there, just a view=coop|family toggle added on top
// (same page, same /family-school/attendance URL, same nav entry) so a
// student can switch to the brand-new read-only Co-op Attendance view
// beside it (see attendanceHistoryForMember/groupAttendanceByRoster
// above). Only ever this account's own member - never a passed id, same
// rule every other route in this file follows.
router.get('/family-school/attendance', requirePortalPermission('view_student_attendance'), async (req, res) => {
  // A real request: "we need to separate homeschool family management
  // from co-op class information." Co-op Attendance moved to its own
  // Co-op Classes subpage (/student/co-op/attendance below); the old
  // ?view=coop link still lands there.
  if (req.query.view === 'coop') return res.redirect('/student/co-op/attendance');
  const member = await memberForAccount(req.portalAccount.id);
  const schoolYear = currentSchoolYear();
  const months = await attendanceForSchoolYear(member.id, parseInt(schoolYear.slice(0, 4), 10));
  res.render('student-family-school-attendance', { title: 'Homeschool Attendance', view: 'family', schoolYear, MONTH_NAMES, months, coopGroups: [] });
});

// Co-op Attendance - the Co-op Classes tab's own subpage. Read-only,
// grouped by class/roster, this account's own member only.
router.get('/co-op/attendance', requirePortalPermission('view_student_attendance'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const coopGroups = groupAttendanceByRoster(formatAttendanceHistory(await attendanceHistoryForMember(member.id)));
  res.render('student-family-school-attendance', { title: 'Co-op Attendance', view: 'coop', schoolYear: currentSchoolYear(), MONTH_NAMES, months: [], coopGroups });
});

// Volunteer Hours - a real request: "Family Homeschool tab will have...
// volunteer hours." Read-only: the student's own entries from the log
// their parent keeps in Family School Management (routes/parent-family-
// school.js's own /family-school/volunteer-hours). Nothing to add here.
router.get('/family-school/volunteer-hours', requirePortalPermission('view_student_volunteer_hours'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const entries = (await volunteerHoursForStudent(member.id)).map((e) => ({ ...e, dateLabel: e.hour_date ? formatDateLabel(e.hour_date) : '' }));
  const totalHours = entries.reduce((sum, e) => sum + Number(e.hours || 0), 0);
  res.render('student-family-school-volunteer-hours', { title: 'Volunteer Hours', entries, totalHours });
});

// Same "summarize all family school management features... visual
// profile" page Parent Portal's own Portfolio gives a parent, scoped to
// just the signed-in student (no student/school-year picker - there's
// only ever one student and this file's own convention is "all-time,
// no filter" for Grades too) and reusing that exact same partials/
// family-school-portfolio-body.ejs so the two never drift. A later real
// request ("Overview and portfolio should also be the same page and
// called portfolio") retired the separate Homeschool Overview page
// (GPA/attendance/classes, a plain subset of what this page already
// shows) in favor of this one.
router.get('/family-school/portfolio', requirePortalPermission('view_student_portfolio'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const portfolio = await portfolioForStudent(member.id, null);
  res.render('student-family-school-portfolio', { title: 'Portfolio', portfolio, avatarColorFor });
});

// Read-only, same as every other route in this file - a student sees
// their own weeks (owner_type='student', this student's own id) and
// every Whole Family week (owner_type='family'), but never a "Parent"
// week (routes/parent-family-school.js's own 'parent' owner type) -
// that's a parent's own personal planning, not something to show a
// student. Picking a week shows its grid; nothing here can add,
// delete, or print one of those - only the parent who created it can.
router.get('/family-school/weekly-planner', requirePortalPermission('view_student_weekly_planner'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const ownWeeks = await weeksForOwner(member.family_id, 'student', member.id);
  const familyWeeks = await weeksForOwner(member.family_id, 'family', null);
  const weeks = [...ownWeeks, ...familyWeeks];
  const selectedWeekId = req.query.weekId ? parseInt(req.query.weekId, 10) : null;
  const selectedWeek = selectedWeekId ? weeks.find((w) => w.id === selectedWeekId) : null;
  let grid = null;
  let subjectBreakdown = null;
  if (selectedWeek) {
    grid = await weekGrid(selectedWeek.id);
    grid.forEach((d) => { d.dateLabel = formatDateLabel(d.date); });
    subjectBreakdown = subjectBreakdownForGrid(grid);
  }
  res.render('student-family-school-weekly-planner', {
    title: 'Weekly Planner',
    weeks,
    selectedWeek,
    grid,
    subjectBreakdown,
  });
});

// A real request: "When you click on a family class it has the same
// tabs as the co-op classes. Details, lessons, grades." Same ?tab=
// convention and .view-tabs/.view-tab-panel shell as the co-op's own
// student-class-detail.ejs - Grades reuses gradesForStudent (already
// built for the flat Homeschool Grades page) filtered down to this one
// class rather than a second, class-scoped query.
const FAMILY_CLASS_DETAIL_TABS = ['details', 'lessons', 'grades'];

router.get('/family-school/classes/:id', requirePortalPermission('view_student_classes_dashboard'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classId = parseInt(req.params.id, 10);
  const classes = await classesForStudent(member.id);
  const cls = classes.find((c) => c.id === classId);
  if (!cls) return res.status(404).render('404', { title: 'Not Found' });
  const tab = FAMILY_CLASS_DETAIL_TABS.includes(req.query.tab) ? req.query.tab : 'details';
  const grades = tab === 'grades' ? (await gradesForStudent(member.id)).filter((g) => g.class_id === cls.id) : [];
  res.render('student-family-school-class', {
    title: cls.class_name,
    cls,
    tab,
    lessons: tab === 'lessons' ? await lessonsForStudentView(cls.id, member.id) : [],
    grades,
  });
});

router.get('/family-school/content/:id', requirePortalPermission('view_student_classes_dashboard'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const contentItemId = parseInt(req.params.id, 10);
  const contentItem = await getContentItem(contentItemId);
  if (!contentItem) return res.status(404).render('404', { title: 'Not Found' });
  const lesson404 = await getLesson(contentItem.lesson_id);
  const classes = await classesForStudent(member.id);
  const cls = lesson404 ? classes.find((c) => c.id === lesson404.class_id) : null;
  if (!cls) return res.status(404).render('404', { title: 'Not Found' });
  const lessons = await lessonsForStudentView(cls.id, member.id);
  const lesson = lessons.find((l) => l.id === lesson404.id);
  const item = lesson ? lesson.contentItems.find((i) => i.id === contentItemId) : null;
  if (!lesson || !item) return res.status(404).render('404', { title: 'Not Found' });
  const nextItem = nextContentItemAfter(lessons, item.id);
  const nextItemHref = nextItem ? `/student/family-school/content/${nextItem.id}` : null;
  res.render('student-family-school-content', { title: item.title || 'Assignment', cls, lesson, item, nextItemHref });
});

async function ownContentItem(req, contentItemId) {
  const member = await memberForAccount(req.portalAccount.id);
  const contentItem = await getContentItem(contentItemId);
  if (!contentItem) return null;
  const lesson = await getLesson(contentItem.lesson_id);
  const classes = await classesForStudent(member.id);
  const cls = lesson ? classes.find((c) => c.id === lesson.class_id) : null;
  if (!cls) return null;
  return { member, contentItem, lesson, cls };
}

router.post('/family-school/content/:id/complete', requirePortalPermission('view_student_classes_dashboard'), async (req, res) => {
  const found = await ownContentItem(req, parseInt(req.params.id, 10));
  if (!found || found.contentItem.type === 'assignment_submission') return res.status(404).render('404', { title: 'Not Found' });
  await markLessonItemComplete(found.contentItem.id, found.member.id);
  res.redirect(`/student/family-school/classes/${found.cls.id}`);
});

const MAX_SUBMISSION_BYTES = 10 * 1024 * 1024;
const uploadSubmission = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_SUBMISSION_BYTES }, fileFilter: lessonAttachmentFileFilter });

router.post('/family-school/content/:id/submit', requirePortalPermission('view_student_classes_dashboard'), uploadSubmission.single('submissionFile'), async (req, res) => {
  const found = await ownContentItem(req, parseInt(req.params.id, 10));
  // A real request: students hand in an "Assignment Upload" or
  // "Assignment (student uploads work)" item by typing a response in the
  // full editor, uploading a file (Word, PDF, ...), or both.
  if (!found || !['assignment_submission', 'assignment_upload'].includes(found.contentItem.type)) return res.status(404).render('404', { title: 'Not Found' });
  const responseBody = sanitizePostBody(req.body.responseBody || '').trim();
  if (!req.file && !responseBody) return res.redirect(`/student/family-school/classes/${found.cls.id}?error=` + encodeURIComponent('Type your response or choose a file to upload.'));
  const fileKey = req.file ? await saveAttachment(req.file) : null;
  await submitAssignment({
    contentItemId: found.contentItem.id,
    studentId: found.member.id,
    fileUrl: fileKey,
    fileName: req.file ? req.file.originalname : null,
    fileMime: req.file ? req.file.mimetype : null,
    responseBody,
  });
  if (found.contentItem.type === 'assignment_upload') await markLessonItemComplete(found.contentItem.id, found.member.id);
  res.redirect(`/student/family-school/classes/${found.cls.id}?notice=` + encodeURIComponent('Assignment submitted.'));
});

module.exports = router;
