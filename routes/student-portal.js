// Student Portal - mostly a read-only view of the signed-in student's own
// class schedule/assignments/transcript. Registration was originally a
// Parent-Portal-only action (a parent registers their children); a real
// request extended this so a student can register themselves too, but
// ONLY for a class that has its own allow_student_register turned on
// (off by default - see the class_registration_rules migration's own
// comment: "teachers and class assistants will be able to register, but
// not the students until allowed"). Shares the exact same registration
// logic Parent Portal uses (utils/classRegistration.js), just gated by
// allow_student_register instead of allow_parent_register.
const express = require('express');
const router = express.Router();
const multer = require('../utils/stagedMulter');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { isClassArchived } = require('../utils/classSchedule');
const { sanitizePostBody } = require('../utils/sanitizeHtml');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { memberForAccount } = require('../utils/portalAuth');
const {
  allClassesList,
  attendanceHistoryForRoster,
  CLASS_DAY_LABELS_FULL,
  roomGridForDay,
  hideClassesNotVisibleToMembers,
  hoursForDay,
  listActiveClassDays,
  listScheduleCombos,
  parseClockMinutesLocal,
  getClass,
  classImageUrl,
  formatGradeRange,
  listSemesters,
} = require('../utils/classSchedule');
const { CLASS_DAY_ORDER } = require('../utils/classDays');
const { formatFriendlyTimestamp, formatClockTime, formatDateLabel, ageFromBirthday } = require('../utils/dates');
const {
  assignmentsForStudent,
  assignmentsForStudentInClass,
  diplomaForStudent,
  transcriptForStudent,
  lessonsForStudentView,
  isLessonLockedForStudent,
  nextContentItemAfter,
  getQuizAttempt,
  submitQuizAttempt,
  submitAssignment,
  saveSubmissionFile,
  existingSubmissionFileKey,
  contentItemsForAssignment,
  getStudentVisibleContentItem,
  markLessonItemComplete,
  generateTranscriptsForEndedClasses,
  exampleTranscript,
  TRANSCRIPT_COURSE_LEVELS,
} = require('../utils/academics');
const { renderViewToPdf } = require('../utils/pdfRender');
const { scheduleColorKey } = require('../utils/classColorKey');
const { toCsvRow, sendCsv } = require('../utils/spreadsheet');
const forums = require('../utils/forums');
const events = require('../utils/events');
const notifications = require('../utils/notifications');
const announcementPolls = require('../utils/announcementPolls');
const { documentKind, docxHtmlFor } = require('../utils/documentRender');
const { studentRules } = require('../utils/classProcedures');
const resourceLinks = require('../utils/resourceLinks');
const babysitters = require('../utils/babysitters');
const pets = require('../utils/pets');
const reading = require('../utils/reading');
const { GAMES, CATEGORY_LABELS, gameByKey } = require('../utils/gamesCatalog');
const gameLobby = require('../utils/gameLobby');
const gameStats = require('../utils/gameStats');
const natureNews = require('../utils/natureNews');
const { getFamilySchoolSettings, familySettingsForPdf } = require('../utils/familySchool');
const wordOfWeek = require('../utils/wordOfWeek');
const spellingBee = require('../utils/spellingBee');
const { imageFileFilter, lessonAttachmentFileFilter } = require('../utils/uploads');
const { createStorageClient, uploadFile, generateKey } = require('../utils/storage');
const { getTemplate, badgeDataForMembers } = require('../utils/nameTagData');
const { BADGE_WIDTH, BADGE_HEIGHT } = require('../utils/nameTagBadge');
const NameTagRenderCore = require('../public/js/name-tag-render-core');

router.use(requirePortalAuth, requirePortal('student'));

const BABYSITTER_PHOTOS_BUCKET = 'private-babysitter-photos';
const BABYSITTER_PHOTOS_DIR = path.join(__dirname, '..', 'private-uploads', 'babysitter-photos');
const babysitterStorageClient = createStorageClient();
if (!babysitterStorageClient && !fs.existsSync(BABYSITTER_PHOTOS_DIR)) {
  try {
    fs.mkdirSync(BABYSITTER_PHOTOS_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${BABYSITTER_PHOTOS_DIR}:`, err.message);
  }
}
const MAX_BABYSITTER_PHOTO_BYTES = 4 * 1024 * 1024;
const uploadBabysitterPhoto = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BABYSITTER_PHOTO_BYTES }, fileFilter: imageFileFilter });

const NATURE_NEWS_BUCKET = 'private-nature-news';
const NATURE_NEWS_DIR = path.join(__dirname, '..', 'private-uploads', 'nature-news');
const natureNewsStorageClient = createStorageClient();
if (!natureNewsStorageClient && !fs.existsSync(NATURE_NEWS_DIR)) {
  try {
    fs.mkdirSync(NATURE_NEWS_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${NATURE_NEWS_DIR}:`, err.message);
  }
}
const MAX_NATURE_NEWS_PHOTO_BYTES = 6 * 1024 * 1024;
const uploadNatureNewsPhoto = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_NATURE_NEWS_PHOTO_BYTES }, fileFilter: imageFileFilter });

// Every class this student is enrolled in - re-derived from
// class_enrollments on every request, the same "never trust a class id
// belongs to this account" rule Parent/Co-op Teacher Portal both follow.
async function classesForStudent(member) {
  if (!member) return [];
  const enrolledRows = await db.prepare('SELECT class_id FROM class_enrollments WHERE student_id = ?').all(member.id);
  const classIds = new Set(enrolledRows.map((r) => r.class_id));
  if (classIds.size === 0) return [];
  const all = await allClassesList(null);
  return all.filter((c) => classIds.has(c.id));
}

// Day · semester groups ("Monday · Spring 2026"), each in time-slot
// order - the same grouping Parent Portal's Classroom Dashboard uses
// (routes/parent-portal.js GET /classes/dashboard). A real request: "the
// student portal co-op class page and homeschool class page should look
// like the classroom dashboard page on parent portal."
async function groupClassesByDaySemester(classes) {
  const semesterTitles = new Map((await listSemesters({ includeArchived: true })).map((sem) => [sem.id, sem.title]));
  const byDay = {};
  const groupLabels = {};
  const groupOrder = {};
  classes.forEach((c) => {
    const key = `${c.day}|${c.semester_id || ''}`;
    if (!byDay[key]) {
      byDay[key] = [];
      const semTitle = c.semester_id ? semesterTitles.get(c.semester_id) : null;
      groupLabels[key] = (CLASS_DAY_LABELS_FULL[c.day] || c.day) + (semTitle ? ` · ${semTitle}` : '');
      groupOrder[key] = [CLASS_DAY_ORDER[c.day] ?? 99, c.semester_id || 0];
    }
    byDay[key].push(c);
  });
  const days = Object.keys(byDay).sort((a, b) => groupOrder[a][0] - groupOrder[b][0] || groupOrder[a][1] - groupOrder[b][1]);
  days.forEach((d) => byDay[d].sort((a, b) => a.hour_position - b.hour_position));
  return { days, byDay, groupLabels };
}

// Announcements on the homepage - same site-wide + per-account
// 'announcement' notification pattern Parent/Co-op Teacher Portal's own home
// routes already established (routes/parent-portal.js, routes/teacher-
// portal.js) - a personal announcement is already filtered to the right
// audience at send time (Main/Co-op Admin's own role-targeted "Send to"
// dropdown - see routes/main-admin-announcements.js/routes/admin-
// announcements.js). Replaces this route's own earlier site-only,
// LIMIT-5 query with the same richer feed Parent/Co-op Teacher Portal show.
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

// A real request: "Student portal homepage. Add three cards each a
// solid color matching the kiosk page. Orange, blue and green. First
// says group dashboard, 2nd says classroom dashboard. 3rd says fun
// dashboard. When you click on each of these page it shows all the
// other pages under that category in card style, two columns, solid
// colors matching the website." Groups the existing nav's own pages
// (STUDENT_NAV_LINKS/STUDENT_ACTIVITY_LINKS, views/partials/portal-
// nav.ejs) into these three categories rather than adding new pages -
// every href/icon/label below matches that nav exactly. Every card on
// a category page shares that category's own color, same as the
// category card itself on the homepage.
const STUDENT_DASHBOARD_CATEGORIES = {
  // A real request: "my event registrations shouldn't be a card" -
  // events-list.ejs's own "My Event Registrations" toolbar button
  // (Parent AND Student Portal) is the only way there now, same as it
  // already was the only way into portal-nav.ejs's own Events tab (see
  // that file's comment on dropping this same link back out of its
  // subpages array). A later real request moved Resources in here from
  // the classroom category below ("Resources should be under group
  // dashboard").
  group: {
    title: 'Group Dashboard',
    color: 'orange',
    icon: 'icon-users',
    links: [
      { href: '/events?view=calendar&portal=student', icon: 'icon-calendar-check', label: 'Events Calendar' },
      { href: '/forums?portal=student', icon: 'icon-users', label: 'Chat' },
      { href: '/photos?portal=student', icon: 'icon-camera', label: 'Photos/Yearbook' },
      { href: '/student/resources', icon: 'icon-book', label: 'Resources' },
      { href: '/student/babysitter', icon: 'icon-user', label: 'Babysitter Profile' },
    ],
  },
  classroom: {
    title: 'Classroom Dashboard',
    color: 'blue',
    icon: 'icon-graduation-cap',
    links: [
      { href: '/student/classes/dashboard', icon: 'icon-graduation-cap', label: 'Classes' },
      { href: '/student/family-school/grades', icon: 'icon-file-text', label: 'Grades' },
      { href: '/student/family-school/attendance', icon: 'icon-calendar-check', label: 'Attendance' },
      { href: '/student/family-school/weekly-planner', icon: 'icon-calendar-check', label: 'Weekly Planner' },
      { href: '/student/family-school/portfolio', icon: 'icon-home-heart', label: 'Portfolio' },
      { href: '/student/transcript', icon: 'icon-file-text', label: 'Transcripts' },
    ],
  },
  fun: {
    title: 'Fun Dashboard',
    color: 'green',
    icon: 'icon-gamepad',
    links: [
      { href: '/student/games', icon: 'icon-gamepad', label: 'Games' },
      { href: '/student/pets', icon: 'icon-paw', label: 'Pet' },
      { href: '/student/reading', icon: 'icon-book', label: 'Reading Challenge' },
      { href: '/student/achievements', icon: 'icon-star', label: 'Achievements' },
      { href: '/student/leaderboard', icon: 'icon-trophy', label: 'Leaderboard' },
      { href: '/student/nature-news', icon: 'icon-sprout', label: 'Nature News' },
      // Vocabulary is hidden until the game is finished (a real request).
      // { href: '/student/vocabulary', icon: 'icon-type', label: 'Vocabulary' },
    ],
  },
};

router.get('/dashboard/:category', (req, res) => {
  const category = STUDENT_DASHBOARD_CATEGORIES[req.params.category];
  if (!category) return res.status(404).send('Not found');
  res.render('student-dashboard-category', { title: category.title, category });
});

router.get('/', async (req, res) => {
  // announcementsForAccount/natureNews only need the account id, not
  // `member` - independent of it and of each other, so they run
  // alongside memberForAccount instead of after it. classesForStudent
  // genuinely needs `member` first, so it stays a separate await.
  const [member, announcements, natureNewsLatest] = await Promise.all([
    memberForAccount(req.portalAccount.id),
    announcementsForAccount(req.portalAccount.id),
    natureNews.listApproved(3),
  ]);
  const classes = await classesForStudent(member);
  const words = wordOfWeek.wordsOfTheWeek();
  const wordOfWeekDateLabel = wordOfWeek.currentWeekDateLabel();
  res.render('student-home', {
    title: 'Student Portal',
    member,
    classes,
    announcements,
    natureNewsLatest,
    words,
    wordOfWeekDateLabel,
    dashboardCategories: Object.entries(STUDENT_DASHBOARD_CATEGORIES).map(([key, c]) => ({ key, title: c.title, color: c.color, icon: c.icon })),
  });
});

// A real request: "Registration is added to event registration log on
// parent and student portals" - a student's own event registrations, same
// shape as Parent Portal's own /parent/events, just for a single member
// instead of the whole family (utils/events.js's own
// eventRegistrationsForMembers).
router.get('/events', requirePortalPermission('view_student_event_registrations'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const registrations = member ? await events.eventRegistrationsForMembers([member.id]) : [];
  res.render('student-event-registrations', {
    title: 'My Event Registrations',
    registrations: registrations.map((r) => ({ ...r, startsLabel: formatFriendlyTimestamp(r.starts_at) })),
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

// A real request: "This page should show the entire schedules that are
// listed on parent portal... those class grids should appear on this
// page. This is not the page to view the classes the student is
// registered for. It is for viewing the current class schedules of
// classes available." This used to be this student's own "My Classes"
// list plus a "Register for a Class" table (students don't self-register
// from here) - now the exact same read-only Room x Hour schedule grid
// Parent Portal's own Class Registration page shows (same data-fetching
// functions, same views/partials/member-class-schedule-grid.ejs this
// page now shares with that one), minus anything registration-specific:
// no Register/Cancel actions, no Filter-by-grade/student panel (parent-
// specific family filtering), no "Classes Needing a Teacher or
// Assistant" button. clickable: false on the shared grid partial below -
// a student browsing has nothing to open by clicking a class card here.
// enrolledClassIds (this student's own enrollment, not a family's) still
// badges a class "Registered" purely for their own information - a
// passive badge, not a registration action.
// A real request: "Student portal, we need to separate homeschool family
// management from co-op class information... Student co-op information
// will be the first subpage." The signed-in student's own co-op facts
// (photo, grade, birthday) and the co-op classes they
// are enrolled in. Only ever this account's own member.
// A later real request: "Student portal, co-op information page should
// say Student co-op information. Instead of having the classes listed on
// that page it should list the student rules and policies." The rules
// are written by a Co-op Admin under Settings > Student Rules & Policies
// (utils/classProcedures.js studentRules): rich text plus an optional
// PDF/Word file shown right on the page, with print and download icons.
async function studentRulesFileView() {
  const file = await studentRules.getFile();
  if (!file) return { file: null, kind: null, docxHtml: null };
  const asDoc = { original_name: file.originalName, file_path: file.key, mime_type: file.mimeType };
  const kind = documentKind(asDoc);
  return { file, kind, docxHtml: kind === 'docx' ? await docxHtmlFor(asDoc) : null };
}

router.get('/co-op', requirePortalPermission('view_student_classes'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const view = await studentRulesFileView();
  res.render('student-coop-info', {
    title: 'Student Co-op Information',
    member,
    age: member && member.birthday ? ageFromBirthday(member.birthday) : null,
    birthdayLabel: member && member.birthday ? formatDateLabel(member.birthday) : null,
    rulesHtml: await studentRules.getHtml(),
    rulesFile: view.file,
    fileKind: view.kind,
    docxHtml: view.docxHtml,
  });
});

router.get('/co-op/rules/file', requirePortalPermission('view_student_classes'), async (req, res) => {
  if (!(await studentRules.sendFile(res, { download: req.query.download === '1' }))) res.status(404).render('404', { title: 'Not Found' });
});

router.get('/co-op/rules/print', requirePortalPermission('view_student_classes'), async (req, res) => {
  const view = await studentRulesFileView();
  if (!view.file) return res.redirect('/student/co-op');
  res.render('document-print', {
    title: 'Print Student Rules & Policies',
    doc: { title: 'Student Rules & Policies', public_token: null },
    kind: view.kind,
    docxHtml: view.docxHtml,
    fileUrl: '/student/co-op/rules/file',
    downloadUrl: '/student/co-op/rules/file?download=1',
  });
});

// Co-op Grades - every graded (or still ungraded) co-op class assignment
// for this student, the same rows the old Assignments page listed.
// Homeschool grades stay on /student/family-school/grades.
router.get('/co-op/grades', requirePortalPermission('view_student_grades'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForStudent(member);
  const assignments = member ? await assignmentsForStudent(member.id, classes.map((c) => c.id)) : [];
  res.render('student-coop-grades', { title: 'Co-op Grades', assignments });
});

router.get('/classes', requirePortalPermission('view_student_classes'), async (req, res) => {
  const view = req.query.view === 'list' ? 'list' : 'grid';
  // A real request: "Student portal the co-op schedule. Get rid of the
  // Monday/Wednesday pill toggle. It should just be a dropdown menu
  // showing semester and day." Same single semester/day picker as Parent
  // Portal's own Class Registration (routes/parent-portal.js GET
  // /classes): every current semester + day grid members can see, plus a
  // no-semester day grid only when it really has classes of its own.
  const unassignedDays = new Set((await db.prepare('SELECT DISTINCT day FROM classes WHERE semester_id IS NULL').all()).map((r) => r.day));
  const combos = (await listScheduleCombos()).filter((c) => c.visibleToMembers && (c.semesterId != null || unassignedDays.has(c.day)));
  const wantedSemesterId = req.query.semesterId ? parseInt(req.query.semesterId, 10) : null;
  const selectedCombo =
    combos.find((c) => c.day === req.query.day && (c.semesterId || null) === wantedSemesterId) ||
    combos.find((c) => c.day === req.query.day) ||
    combos[0] ||
    null;
  const day = selectedCombo ? selectedCombo.day : 'monday';
  const selectedSemesterId = selectedCombo ? selectedCombo.semesterId || null : null;
  const gridSemesterId = selectedSemesterId === null ? undefined : selectedSemesterId;

  const member = await memberForAccount(req.portalAccount.id);
  const enrolledClassIds = member ? (await classesForStudent(member)).map((c) => c.id) : [];

  const roomGrid = await hideClassesNotVisibleToMembers(await roomGridForDay(day, gridSemesterId));
  const classList =
    view === 'list'
      ? roomGrid.rows
          .flatMap((row) => row.cells.flatMap((cell) => cell.classes))
          .sort((a, b) => (parseClockMinutesLocal(a.start_time) ?? 0) - (parseClockMinutesLocal(b.start_time) ?? 0) || a.class_name.localeCompare(b.class_name))
      : [];

  res.render('student-classes', {
    title: 'Co-op Class Schedule',
    classColorKey: await scheduleColorKey(),
    day,
    view,
    combos,
    selectedComboId: selectedCombo ? selectedCombo.id : null,
    dayLabels: CLASS_DAY_LABELS_FULL,
    hours: roomGrid ? roomGrid.hours : await hoursForDay(day, gridSemesterId),
    roomGrid,
    classList,
    selectedSemesterId,
    enrolledClassIds,
  });
});

// A real request: "Student portal, co-op class schedule... Add export,
// print and pdf icons." Same three-icon convention as every other
// schedule-shaped page in the app (e.g. Co-op Teacher Portal's own
// /teacher/classes/print and download.pdf below, Main Admin's own
// /admin/class-schedule/:day/export.csv) - this day's own roomGrid,
// already filtered through hideClassesNotVisibleToMembers the same way
// the page itself is, flattened the same way the page's own List view
// classList already is (member-class-schedule-grid.ejs), so the export
// only ever shows what the signed-in student can actually see on screen.
async function studentDayClassList(req) {
  const activeDays = await listActiveClassDays();
  const day = activeDays.includes(req.query.day) ? req.query.day : (activeDays[0] || 'monday');
  const selectedSemesterId = req.query.semesterId ? parseInt(req.query.semesterId, 10) : null;
  const gridSemesterId = selectedSemesterId === null ? undefined : selectedSemesterId;
  const roomGrid = await hideClassesNotVisibleToMembers(await roomGridForDay(day, gridSemesterId));
  const classList = roomGrid.rows
    .flatMap((row) => row.cells.flatMap((cell) => cell.classes))
    .sort((a, b) => (parseClockMinutesLocal(a.start_time) ?? 0) - (parseClockMinutesLocal(b.start_time) ?? 0) || a.class_name.localeCompare(b.class_name));
  return { day, classList };
}

router.get('/classes/export.csv', requirePortalPermission('view_student_classes'), async (req, res) => {
  const { day, classList } = await studentDayClassList(req);
  const lines = [toCsvRow(['Class Name', 'Time', 'Room', 'Grade Level', 'Teachers', 'Assistants'])];
  classList.forEach((cls) => {
    lines.push(toCsvRow([
      cls.class_name,
      `${formatClockTime(cls.start_time) || ''}-${formatClockTime(cls.end_time) || ''}`,
      cls.room || '',
      cls.gradeLabel || '',
      cls.teacherNames.join('; '),
      cls.assistantNames.join('; '),
    ]));
  });
  sendCsv(res, `${day}-co-op-schedule.csv`, lines);
});

router.get('/classes/print', requirePortalPermission('view_student_classes'), async (req, res) => {
  const { day, classList } = await studentDayClassList(req);
  res.render('student-classes-print', {
    title: 'Co-op Schedule Print Preview',
    classColorKey: await scheduleColorKey(),
    dayLabel: CLASS_DAY_LABELS_FULL[day],
    classList,
  });
});

// A real request: "the download should be a pdf of exactly how it would
// also look when printing" - same data the Print preview above renders,
// now a PDF built from the exact same -print.ejs view.
router.get('/classes/download.pdf', requirePortalPermission('view_student_classes'), async (req, res) => {
  const { day, classList } = await studentDayClassList(req);
  const pdf = await renderViewToPdf(req, 'student-classes-print', {
    title: 'Co-op Schedule Print Preview',
    classColorKey: await scheduleColorKey(),
    dayLabel: CLASS_DAY_LABELS_FULL[day],
    classList,
  });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${day}-co-op-schedule.pdf"`);
  res.send(pdf);
});

// A real request: "Student portal, co-op schedule, should be able to
// click on each class and view the information, student is not able to
// register for classes." Same read-only info popup as Co-op Teacher
// Portal's own identical /classes/:id/fragment (routes/teacher-
// portal.js, which this mirrors) - reachable for ANY class on the
// schedule, no register/join controls, unlike GET /classes/:id below
// (Classroom Dashboard's own detail page, scoped to this student's own
// enrolled classes only).
router.get('/classes/:id/fragment', requirePortalPermission('view_student_classes'), async (req, res) => {
  const cls = await getClass(parseInt(req.params.id, 10));
  // An archived semester's classes don't show on any portal.
  if (!cls || (await isClassArchived(cls.id))) return res.status(404).send('Not found');
  const staff = cls.staff || [];
  const enrolledCount = Number((await db.prepare('SELECT COUNT(*) AS c FROM class_enrollments WHERE class_id = ?').get(cls.id)).c);
  res.render('student-class-fragment', {
    cls,
    classImageUrl: classImageUrl(cls.image_key),
    dayLabels: CLASS_DAY_LABELS_FULL,
    gradeLabel: formatGradeRange(cls.age_group),
    teacherNames: staff.filter((s) => s.role === 'teacher').map((s) => s.name),
    assistantNames: staff.filter((s) => s.role === 'assistant').map((s) => s.name),
    enrolledCount,
  });
});

// A real request: "Classes tab should have a few subpages: class
// schedule, classroom dashboard..." - Class Schedule (above) is this
// student's own class list plus the minor self-registration table;
// Classroom Dashboard is the enrolled-classes-only view, Monday/Wednesday
// grouped the same way Parent Portal's own /parent/classes/dashboard
// groups a child's classes (routes/parent-portal.js's own byHourPosition
// comment), each card linking into the exact same /student/classes/:id
// detail page (Details/Assignments/Lessons/Forum/etc. tabs) - satisfies
// the same request's "Assignments should not be a dashboard tab, it's
// all under classroom dashboard page": there's no separate Assignments
// nav tab any more (still reachable at its own /student/assignments URL,
// same "dropped from the nav, not from the route table" precedent as
// /student/name-tag), and a class's own Assignments tab already lives one
// click away from every card here.
// A real request: "Classroom dashboard has all family school management
// classes and co-op classes together, but categorized and filters, for
// easier viewing for students." Co-op classes keep their existing day-
// grouped shape; Homeschool Family Classes (utils/familySchool.js's own
// classesForStudent - a flat list, this feature has no day/time schedule
// of its own, see that table's own migration comment) get their own
// section below it. The Filter narrows to just one category instead of
// hiding either section's own markup conditionally in the view.
router.get('/classes/dashboard', requirePortalPermission('view_student_classes_dashboard'), async (req, res) => {
  // A real request: "we need to separate homeschool family management
  // from co-op class information." Co-op classes only now - homeschool
  // classes live on the Homeschool Classes tab (/student/family-school).
  // The old ?type=family pill link sends the student there.
  if (req.query.type === 'family') return res.redirect('/student/family-school');
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForStudent(member);
  res.render('student-class-dashboard', {
    title: 'Classroom Dashboard',
    ...(await groupClassesByDaySemester(classes)),
  });
});

// A real request: "Students will not be able to register for classes.
// Only parents through parent portal and admins of course." The old
// student self-register/unregister routes (POST /classes/:id/register
// and /unregister) were removed.

// A real request: "Parent and student portal. On classroom dashboard
// when you click on a Class card it take you to that class. Details
// should have teachers, assistants, room number, start and end dates,
// start and end time, day of the week, class description, supply
// list." - Details is now the default landing tab here, matching Parent
// Portal's own class detail page (routes/parent-portal.js's own
// CLASS_DASHBOARD_TABS, which already defaults to 'details').
const CLASS_DETAIL_TABS = ['details', 'assignments', 'lessons', 'forum', 'resources', 'attendance', 'assessments', 'grades'];

// One class's own detail page - card-clicked from /student/classes. Read-
// only for this first pass: Assignments/Grades reuse the real academics
// data (utils/academics.js) already shown on this student's own
// /student/assignments page, just scoped to this one class; Attendance
// reuses the class's own auto-roster the same way admin/kiosk attendance
// already does. Lessons/Assessments have no data model yet (a real
// per-class content feature, not yet built) so they render a simple
// "coming soon" placeholder rather than fabricating content. Class Forum
// links out to this class's own /forums/:id category when a Main Admin
// has created one (most classes have none yet) instead of building a
// second, class-scoped forum viewer next to the one that already exists
// at /forums. Only ever shows a class this student is actually enrolled
// in - re-derived from classesForStudent on every request, same
// never-trust-a-passed-id rule every other route in this file follows.
// A real bug report: "on this page it switches back to co-op schedule
// tab. It should stay under classroom dashboard tab." This page used to
// live at the bare /classes/:id, a literal URL prefix of Co-op
// Schedule's own /classes - public/js/admin-nav.js's own longest-prefix
// nav-highlighting picked Co-op Schedule every time, since Classroom
// Dashboard's own top-level link (/student/family-school/portfolio)
// never matched that path at all. Nested under /classes/dashboard/:id
// instead - the exact same shape Parent Portal's own identical class
// detail page already uses (routes/parent-portal.js's own GET /classes/
// dashboard/:id) - lets portal-nav.ejs's STUDENT_NAV_LINKS give
// Classroom Dashboard's own link a data-match covering this whole
// /classes/dashboard/* namespace, so it - and not Co-op Schedule - wins.
router.get('/classes/dashboard/:id', requirePortalPermission('view_student_classes'), async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForStudent(member);
  const cls = classes.find((c) => c.id === classId);
  if (!cls) return res.status(404).render('404', { title: 'Not Found' });

  const tab = CLASS_DETAIL_TABS.includes(req.query.tab) ? req.query.tab : 'details';
  const assignments = ['assignments', 'grades'].includes(tab) ? await assignmentsForStudentInClass(member.id, classId) : [];
  const lessons = tab === 'lessons' ? await lessonsForStudentView(classId, member.id) : [];
  const attendance = tab === 'attendance' ? await attendanceHistoryForRoster(member.id, cls.roster_id) : [];
  const forumCategory = tab === 'forum' ? await forums.categoryForClass(classId) : null;

  res.render('student-class-detail', { title: cls.class_name, cls, tab, assignments, lessons, attendance, forumCategory, notice: req.query.notice || null });
});

// A real request: "Each assignment should be another sub bar under the
// assignment title... When you click on the assignment it opens it to
// another page with a back button link to view the assignment and
// complete it." The generic (non-quiz - that already has its own GET
// /content/:id/quiz page below) content item detail page. Reuses
// lessonsForStudentView's own already-computed per-item completion
// state (dueDateLabel/completed/submission/attempt) instead of
// re-deriving it here, so this page can never show a different
// "complete" answer than the Lessons tab it was reached from.
router.get('/content/:id', requirePortalPermission('view_student_classes_dashboard'), async (req, res) => {
  const contentItemId = parseInt(req.params.id, 10);
  const member = await memberForAccount(req.portalAccount.id);
  const contentItem = await getStudentVisibleContentItem(contentItemId);
  if (!contentItem) return res.status(404).render('404', { title: 'Not Found' });
  const assignment = await db.prepare('SELECT * FROM class_assignments WHERE id = ?').get(contentItem.assignment_id);
  const classes = await classesForStudent(member);
  const cls = assignment ? classes.find((c) => c.id === assignment.class_id) : null;
  if (!cls) return res.status(404).render('404', { title: 'Not Found' });
  const lessons = await lessonsForStudentView(cls.id, member.id);
  const lesson = lessons.find((l) => l.id === assignment.id);
  const item = lesson ? lesson.contentItems.find((i) => i.id === contentItemId) : null;
  if (!lesson || !item) return res.status(404).render('404', { title: 'Not Found' });
  // A real request: "If no dates are added, it still won't let you go to
  // the next lesson until the first one is complete" - lesson.locked
  // already covers both that and the open_date gate (see
  // lessonsForStudentView's own comment), so a locked lesson's content
  // 404s the same way an unopened one already did, not just link to it.
  if (lesson.locked) return res.status(404).render('404', { title: 'Not Found' });
  // A quiz already has its own dedicated take/review page - redirect
  // there instead of rendering a body this page's own partial has no
  // quiz branch for (reachable only by typing the URL directly; every
  // real link to a quiz item already points straight at it).
  if (item.type === 'quiz') return res.redirect(`/student/content/${item.id}/quiz`);
  const nextItem = nextContentItemAfter(lessons, item.id);
  const nextItemHref = nextItem ? `/student/content/${nextItem.id}${nextItem.type === 'quiz' ? '/quiz' : ''}` : null;
  res.render('student-lesson-content', { title: item.title || 'Assignment', cls, lesson, item, nextItem, nextItemHref });
});

// Quiz-taking - student-only, per the confirmed access model (a parent
// can view a child's own attempt on the same Lessons tab, but never
// submit one - see routes/parent-portal.js's own Lessons tab, which has
// no equivalent POST route at all). Re-derives the student's own classes
// from scratch (never trusts the content item id alone) so a student
// can't take a quiz that isn't even in one of their own classes.
async function contentItemForStudent(req, contentItemId) {
  const member = await memberForAccount(req.portalAccount.id);
  const contentItem = await getStudentVisibleContentItem(contentItemId);
  if (!contentItem || contentItem.type !== 'quiz') return null;
  const assignment = await db.prepare('SELECT * FROM class_assignments WHERE id = ?').get(contentItem.assignment_id);
  const classes = await classesForStudent(member);
  const cls = assignment ? classes.find((c) => c.id === assignment.class_id) : null;
  if (!cls) return null;
  return { member, contentItem, assignment, cls };
}

router.get('/content/:id/quiz', requirePortalPermission('view_student_classes_dashboard'), async (req, res) => {
  const found = await contentItemForStudent(req, parseInt(req.params.id, 10));
  if (!found) return res.status(404).render('404', { title: 'Not Found' });
  const { member, contentItem, assignment, cls } = found;
  if (await isLessonLockedForStudent(cls.id, member.id, assignment.id)) return res.status(404).render('404', { title: 'Not Found' });
  const attempt = await getQuizAttempt(contentItem.id, member.id);
  const items = await contentItemsForAssignment(assignment.id, { includeAnswerKey: false });
  const questions = items.find((i) => i.id === contentItem.id).questions;
  res.render('student-quiz-take', { title: contentItem.title || 'Quiz', cls, assignment, contentItem, questions, attempt: attempt || null });
});

router.post('/content/:id/quiz', requirePortalPermission('view_student_classes_dashboard'), async (req, res) => {
  const found = await contentItemForStudent(req, parseInt(req.params.id, 10));
  if (!found) return res.status(404).render('404', { title: 'Not Found' });
  const { member, contentItem, assignment, cls } = found;
  if (await isLessonLockedForStudent(cls.id, member.id, assignment.id)) return res.status(404).render('404', { title: 'Not Found' });
  const items = await contentItemsForAssignment(assignment.id, { includeAnswerKey: false });
  const questions = items.find((i) => i.id === contentItem.id).questions;
  const answers = questions.map((q) => {
    if (q.type === 'multiple_choice') return { questionId: q.id, choiceId: req.body[`choice_${q.id}`] ? parseInt(req.body[`choice_${q.id}`], 10) : null };
    return { questionId: q.id, answerText: req.body[`answer_${q.id}`] || '' };
  });
  await submitQuizAttempt({ contentItemId: contentItem.id, studentId: member.id, answers });
  res.redirect(`/student/classes/dashboard/${assignment.class_id}?tab=lessons&notice=` + encodeURIComponent('Quiz submitted.'));
});

// "Mark Complete" for a video/text/file/assignment_upload content item -
// a real request: "Student and parent portal you can't click on class
// lessons to complete them" - these types had no completion action at
// all before this (only a quiz did, by submitting it). Re-derives the
// student's own classes from scratch same as the quiz routes above, so a
// student can't mark complete a lesson that isn't even in one of their
// own classes.
router.post('/content/:id/complete', requirePortalPermission('view_student_classes_dashboard'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const contentItem = await getStudentVisibleContentItem(parseInt(req.params.id, 10));
  if (!contentItem || contentItem.type === 'quiz') return res.status(404).render('404', { title: 'Not Found' });
  const assignment = await db.prepare('SELECT * FROM class_assignments WHERE id = ?').get(contentItem.assignment_id);
  const classes = await classesForStudent(member);
  const cls = assignment ? classes.find((c) => c.id === assignment.class_id) : null;
  if (!cls) return res.status(404).render('404', { title: 'Not Found' });
  if (await isLessonLockedForStudent(cls.id, member.id, assignment.id)) return res.status(404).render('404', { title: 'Not Found' });
  await markLessonItemComplete(contentItem.id, member.id);
  res.redirect(`/student/classes/dashboard/${assignment.class_id}?tab=lessons`);
});

// Assignment Submission upload - a real request: "there should be a
// assignment submit option... the student will see an upload link."
// Re-uploading replaces the file and resets grading (see
// utils/academics.js's own submitAssignment comment).
const MAX_ASSIGNMENT_SUBMISSION_BYTES = 10 * 1024 * 1024;
const uploadAssignmentSubmission = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ASSIGNMENT_SUBMISSION_BYTES }, fileFilter: lessonAttachmentFileFilter });

router.post('/content/:id/submit', requirePortalPermission('view_student_classes_dashboard'), uploadAssignmentSubmission.single('submissionFile'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const contentItem = await getStudentVisibleContentItem(parseInt(req.params.id, 10));
  // A real request: students hand in an "Assignment Upload" or
  // "Assignment (student uploads work)" item by typing a response in the
  // full editor, uploading a file (Word, PDF, ...), or both.
  if (!contentItem || !['assignment_submission', 'assignment_upload'].includes(contentItem.type)) return res.status(404).render('404', { title: 'Not Found' });
  const assignment = await db.prepare('SELECT * FROM class_assignments WHERE id = ?').get(contentItem.assignment_id);
  const classes = await classesForStudent(member);
  const cls = assignment ? classes.find((c) => c.id === assignment.class_id) : null;
  if (!cls) return res.status(404).render('404', { title: 'Not Found' });
  if (await isLessonLockedForStudent(cls.id, member.id, assignment.id)) return res.status(404).render('404', { title: 'Not Found' });
  const responseBody = sanitizePostBody(req.body.responseBody || '').trim();
  if (!req.file && !responseBody) return res.redirect(`/student/classes/dashboard/${assignment.class_id}?tab=lessons&error=` + encodeURIComponent('Type your response or choose a file to upload.'));
  const fileKey = req.file ? await saveSubmissionFile(req.file, await existingSubmissionFileKey(contentItem.id, member.id)) : null;
  await submitAssignment({ contentItemId: contentItem.id, studentId: member.id, fileUrl: fileKey, fileName: req.file ? req.file.originalname : null, responseBody });
  if (contentItem.type === 'assignment_upload') await markLessonItemComplete(contentItem.id, member.id);
  res.redirect(`/student/classes/dashboard/${assignment.class_id}?tab=lessons&notice=` + encodeURIComponent('Assignment submitted.'));
});

router.get('/assignments', async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const classes = await classesForStudent(member);
  const assignments = member ? await assignmentsForStudent(member.id, classes.map((c) => c.id)) : [];
  res.render('student-assignments', { title: 'Assignments', assignments });
});

// A real request: "Main admin portal, remove academics tab and
// features. Only parent portal has those pages and admin doesn't need
// to control them with any settings." Main Admin's own /academics page
// (the only place that ever called generateTranscriptsForEndedClasses)
// is gone - this student-facing transcript view is untouched by that
// request, so the lazy backfill moves here instead, the same "run it on
// whichever read route actually needs fresh data" pattern Main Admin's
// own route used.
router.get('/transcript', requirePortalPermission('view_student_transcript'), async (req, res) => {
  await generateTranscriptsForEndedClasses();
  const member = await memberForAccount(req.portalAccount.id);
  const { current, history } = member ? await transcriptForStudent(member.id) : { current: [], history: [] };
  res.render('student-transcript', { title: 'Transcript', member, current, history, dayLabels: CLASS_DAY_LABELS_FULL });
});

// A real request: "Add a button to all transcript pages that says example
// transcript" - mock four-year transcript on the family transcript
// template with this student's family header, marked EXAMPLE.
async function studentExampleLocals(req, forPdf) {
  const member = await memberForAccount(req.portalAccount.id);
  let familySettings = member ? await getFamilySchoolSettings(member.family_id) : null;
  if (forPdf) familySettings = await familySettingsForPdf(familySettings);
  return {
    title: 'Example Transcript',
    ...exampleTranscript(familySettings),
    courseLevels: TRANSCRIPT_COURSE_LEVELS,
    familySettings,
    exampleMode: true,
    portalTitle: 'Student Portal',
    backHref: '/student/transcript',
    pdfHref: '/student/transcript/example/download.pdf',
  };
}
router.get('/transcript/example/print', requirePortalPermission('view_student_transcript'), async (req, res) => {
  res.render('parent-academics-transcript-print', await studentExampleLocals(req, false));
});
router.get('/transcript/example/download.pdf', requirePortalPermission('view_student_transcript'), async (req, res) => {
  const pdf = await renderViewToPdf(req, 'parent-academics-transcript-print', await studentExampleLocals(req, true));
  sendPdf(res, 'example-transcript.pdf', pdf);
});

// A real request: "the download should be a pdf of exactly how it
// would also look when printing" - sends a headless-Chromium-rendered
// PDF of viewName (this router's own *-print.ejs view), same helper
// shape as routes/parent-family-school.js's own sendPdf.
function sendPdf(res, filename, pdfBuffer) {
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(pdfBuffer);
}

router.get('/diploma', async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const diploma = member ? await diplomaForStudent(member.id) : null;
  res.render('student-diploma', { title: 'Diploma', member, diploma, familySettings: member ? await getFamilySchoolSettings(member.family_id) : null });
});

// A real request: "All print button should show a print preview full
// real page on a page with a print button." This page's own Print
// button used to call window.print() directly on itself - lands on a
// dedicated read-only preview page instead, same pattern as every other
// print button site-wide, reusing the exact same partials/diploma-
// certificate.ejs markup Parent Portal's own diploma print page
// (routes/parent-portal.js's /academics/diplomas/:studentId/print) already
// renders.
router.get('/diploma/print', async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const diploma = member ? await diplomaForStudent(member.id) : null;
  res.render('student-diploma-print', { title: 'Diploma', member, diploma, familySettings: member ? await getFamilySchoolSettings(member.family_id) : null });
});

// A real request: "the download should be a pdf of exactly how it
// would also look when printing" - this signed-in student's own
// diploma (memberForAccount already scopes it, same as the Print
// preview above), now a PDF built from that same -print.ejs view.
router.get('/diploma/download.pdf', async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const diploma = member ? await diplomaForStudent(member.id) : null;
  const pdf = await renderViewToPdf(req, 'student-diploma-print', { title: 'Diploma', member, diploma, familySettings: member ? await familySettingsForPdf(await getFamilySchoolSettings(member.family_id)) : null });
  sendPdf(res, `${(member ? member.name : 'diploma').replace(/[^a-z0-9]+/gi, '-')}-diploma.pdf`, pdf);
});

// Resource Links - a real request: Student Portal should have "resource
// links". Read-only: reuses utils/resourceLinks.js's role-scoped list
// exactly as Main/Co-op Admin curate it, no student-side editing.
router.get('/resources', requirePortalPermission('view_student_resources'), async (req, res) => {
  const links = await resourceLinks.listResourceLinksForRole('student');
  res.render('student-resources', {
    title: 'Resource Links',
    links,
    categories: await resourceLinks.listCategories(),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

// A real request: "Students should not be able to add a resource." The
// student Submit a Resource button and its route are gone (Parent Portal
// keeps its own).

// Name Tag - a real request: Student Portal should have a "name Tag"
// tab. Scoped to the signed-in student's own member record only (not
// their whole family, unlike Parent Portal's own /parent/name-tags),
// using the exact same template/print pipeline (utils/nameTagData.js,
// views/main-admin-name-tag-bulk-print.ejs) so the printed tag matches
// whatever Main/Co-op Admin has designed.
router.get('/name-tag', async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  res.render('student-name-tag', { title: 'Name Tag Form', member, error: req.query.error || null });
});

router.post('/name-tag/print', async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/student/name-tag?error=' + encodeURIComponent('No student profile found for your account.'));

  const templates = { student: await getTemplate('student') };
  const dataByMember = await badgeDataForMembers([member]);
  const layout = templates.student;
  const badges = [
    {
      html: NameTagRenderCore.renderBadgeElements(layout.elements, dataByMember[member.id]),
      bgCss: NameTagRenderCore.backgroundCss(layout.background, layout.backgroundOpacity, layout.backgroundGradient),
    },
  ];

  res.render('main-admin-name-tag-bulk-print', {
    title: 'Print Name Tag',
    badges,
    badgeWidth: BADGE_WIDTH,
    badgeHeight: BADGE_HEIGHT,
  });
});

// Babysitter Profile - a real request: "Students can also create their
// own baby sitter profile on the student portal, submit for approval for
// any changes or submissions." Own member record only - no picker, since
// a student portal account has exactly one member to submit for.
router.get('/babysitter', requirePortalPermission('view_student_babysitter_profile'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const profile = member ? await babysitters.profileForMember(member.id) : null;
  res.render('student-babysitter', { title: 'Babysitter Profile', member, profile, error: req.query.error || null, notice: req.query.notice || null });
});

router.post('/babysitter', requirePortalPermission('view_student_babysitter_profile'), uploadBabysitterPhoto.single('photo'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/student/babysitter?error=' + encodeURIComponent('No student profile found for your account.'));

  let photoKey = null;
  if (req.file) {
    if (babysitterStorageClient) {
      photoKey = await uploadFile(babysitterStorageClient, BABYSITTER_PHOTOS_BUCKET, req.file.buffer, req.file.originalname, req.file.mimetype);
    } else {
      photoKey = generateKey(req.file.originalname);
      fs.writeFileSync(path.join(BABYSITTER_PHOTOS_DIR, photoKey), req.file.buffer);
    }
  }

  await babysitters.submitProfile(
    member.id,
    {
      ageGrade: (req.body.ageGrade || '').trim(),
      availability: (req.body.availability || '').trim(),
      experience: (req.body.experience || '').trim(),
      certifications: (req.body.certifications || '').trim(),
      hourlyRate: (req.body.hourlyRate || '').trim(),
      contactMethod: (req.body.contactMethod || '').trim(),
      email: (req.body.email || '').trim(),
      contactText: req.body.contactText === '1',
      contactCall: req.body.contactCall === '1',
      contactEmail: req.body.contactEmail === '1',
      photoKey,
    },
    req.portalAccount.id
  );
  res.redirect('/student/babysitter?notice=' + encodeURIComponent('Submitted for Main Admin review.'));
});

// Nature News - a real request: "students can submit descriptions and
// one image of something they discovered in nature... main admin must
// approve. then it will appear on student portal homepage." See
// utils/natureNews.js's own header comment for the pending/approved/
// rejected review shape; routes/nature-news-image.js proxies the actual
// photo file (mounted separately at /nature-news since it needs to be
// reachable from Main Admin's own portal too, not just this
// student-only router).
router.get('/nature-news', requirePortalPermission('view_student_nature_news'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const posts = member ? await natureNews.postsForMember(member.id) : [];
  res.render('student-nature-news', { title: 'Nature News', posts, error: req.query.error || null, notice: req.query.notice || null });
});

router.post('/nature-news', requirePortalPermission('view_student_nature_news'), uploadNatureNewsPhoto.single('image'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/student/nature-news?error=' + encodeURIComponent('No student profile found for your account.'));
  if (!req.file) return res.redirect('/student/nature-news?error=' + encodeURIComponent('Please attach a photo.'));

  let imageKey;
  if (natureNewsStorageClient) {
    imageKey = await uploadFile(natureNewsStorageClient, NATURE_NEWS_BUCKET, req.file.buffer, req.file.originalname, req.file.mimetype);
  } else {
    imageKey = generateKey(req.file.originalname);
    fs.writeFileSync(path.join(NATURE_NEWS_DIR, imageKey), req.file.buffer);
  }

  const result = await natureNews.submitPost(member.id, req.body.description, imageKey);
  if (!result.ok) return res.redirect('/student/nature-news?error=' + encodeURIComponent(result.error));
  res.redirect('/student/nature-news?notice=' + encodeURIComponent('Submitted for approval!'));
});

// Pets - a real request: "create a personal pet activity for students.
// They can choose a pet, choose a few features and save. Then they can
// name their pet, feed it, play with it, bathe it." Own member record
// only, same scoping as every other Student Portal route (never a
// client-supplied member/pet id). No pet yet -> the chooser/customize
// screen; a saved pet -> the dashboard.
const PET_CARE_ACTIONS = new Set(['feed', 'play', 'bathe']);

router.get('/pets', requirePortalPermission('view_student_pets'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const pet = member ? await pets.getPetForMember(member.id) : null;
  if (!pet) return res.redirect('/student/pets/customize');
  res.render('student-pets', {
    title: 'My Pet',
    pet,
    look: pets.lookByKey(pet.look),
    stats: pets.careStats(pet),
    levelInfo: pets.levelInfo(pet.xp),
    notice: req.query.notice || null,
    error: req.query.error || null,
    // Which care button was just pressed (if any) - a real request: "the
    // image as a whole moves again how do we make this more animated."
    // Lets the view play a distinct reaction (nibble/bounce/wobble +
    // floating icon burst) per action instead of one generic bounce for
    // all three. Whitelisted since it flows straight into a CSS class.
    careAction: PET_CARE_ACTIONS.has(req.query.action) ? req.query.action : null,
  });
});

router.get('/pets/customize', requirePortalPermission('view_student_pets'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const existing = member ? await pets.getPetForMember(member.id) : null;
  res.render('student-pets-customize', {
    title: existing ? 'Edit Pet' : 'Choose Your Pet',
    isNew: !existing,
    currentLook: existing ? existing.look : pets.defaultLook(),
    petName: existing ? existing.name : '',
    looks: pets.PET_LOOKS,
  });
});

router.post('/pets/customize', requirePortalPermission('view_student_pets'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/student/pets/customize?error=' + encodeURIComponent('No student profile found for your account.'));
  await pets.savePet(member.id, {
    name: req.body.name,
    look: req.body.look,
  });
  res.redirect('/student/pets?notice=' + encodeURIComponent('Pet saved!'));
});

router.post('/pets/name', requirePortalPermission('view_student_pets'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/student/pets?error=' + encodeURIComponent('No student profile found for your account.'));
  await pets.renamePet(member.id, req.body.name);
  res.redirect('/student/pets?notice=' + encodeURIComponent('Name updated.'));
});

async function careAction(kind, notice, req, res) {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/student/pets?error=' + encodeURIComponent('No student profile found for your account.'));
  const result = await pets.performCareAction(member.id, kind);
  if (!result.ok) return res.redirect('/student/pets?error=' + encodeURIComponent(result.error));
  res.redirect('/student/pets?notice=' + encodeURIComponent(notice) + '&action=' + kind);
}

router.post('/pets/feed', requirePortalPermission('view_student_pets'), (req, res) => careAction('feed', 'Yum! Your pet is happily fed.', req, res));
router.post('/pets/play', requirePortalPermission('view_student_pets'), (req, res) => careAction('play', 'You played with your pet!', req, res));
router.post('/pets/bathe', requirePortalPermission('view_student_pets'), (req, res) => careAction('bathe', 'Squeaky clean!', req, res));

// Reading Competition - a real request: "there will be a reading log on
// this page for students to fill out and earn points. students will be
// compete with other students." See utils/reading.js's own header
// comment for how points/streak/level/achievements/leaderboard are all
// derived from the raw reading_logs rows.
router.get('/reading', requirePortalPermission('view_student_reading'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const dashboard = member ? await reading.dashboardForMember(member.id) : null;
  res.render('student-reading', {
    title: 'Reading Challenge',
    dashboard,
    reading,
    today: new Date().toISOString().slice(0, 10),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

// Achievements and Leaderboard used to be sections embedded inside this
// same Reading Challenge page - a real request to list them as their
// own tabs in the Activities nav section (views/partials/portal-nav.ejs's
// own STUDENT_ACTIVITY_LINKS) split them into their own routes/views.
router.get('/achievements', requirePortalPermission('view_student_achievements'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const dashboard = member ? await reading.dashboardForMember(member.id) : null;
  res.render('student-achievements', { title: 'Achievements', dashboard });
});

// A real request: "leaderboard should show top 5 ranking for reading
// hours amongst all student portals. top 5 ranking for reading points.
// top player for each game. top 5 highest spelling bee points winners."
// Reading hours and points share one query (reading.js's own
// leaderboard() already orders by hours, and points is a strict
// multiple of hours, so the two rankings are always identical order -
// just a different displayed unit per section).
router.get('/leaderboard', requirePortalPermission('view_student_leaderboard'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const readingLeaders = await reading.leaderboard(5);
  const gameLeaders = await gameStats.topScorePerGame();
  const spellingLeaders = await spellingBee.topPlayers(5);
  res.render('student-leaderboard', {
    title: 'Leaderboard',
    readingLeaders,
    gameLeaders,
    spellingLeaders,
    memberId: member ? member.id : null,
  });
});

router.post('/reading/log', requirePortalPermission('view_student_reading'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/student/reading?error=' + encodeURIComponent('No student profile found for your account.'));
  const result = await reading.addLog(member.id, {
    bookTitle: req.body.book_title,
    hours: req.body.hours,
    notes: req.body.notes,
    logDate: req.body.log_date,
  });
  if (!result.ok) return res.redirect('/student/reading?error=' + encodeURIComponent(result.error));
  res.redirect('/student/reading?notice=' + encodeURIComponent(`Logged! You earned ${result.points} points.`));
});

router.post('/reading/goal', requirePortalPermission('view_student_reading'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/student/reading?error=' + encodeURIComponent('No student profile found for your account.'));
  const result = await reading.setWeeklyGoal(member.id, req.body.weekly_goal_hours);
  if (!result.ok) return res.redirect('/student/reading?error=' + encodeURIComponent(result.error));
  res.redirect('/student/reading?notice=' + encodeURIComponent(`Weekly goal updated to ${result.hours} hours.`));
});

// Games - a real request: "create a game tab on student portal with tic
// tac toe, hangman, checkers, chess, connect 4. games will be card
// choices on the page when you click the games tab." Grew to 15 games
// (a real follow-up: "let's add more games"); the grid itself only shows
// a small preview tile per game (another real request: "game page should
// just show a small image of the game and play button. when you click
// play then it opens the full game to play on a new page") - the actual
// interactive markup lives in views/partials/games/<key>.ejs and is only
// ever rendered on the /play/:key route. All games are client-side,
// local pass-and-play or vs-a-simple-computer-AI (no server state to
// persist), so these routes just render the page; see
// public/js/games/*.js for the actual game logic and utils/gamesCatalog.js
// for the single source of truth on what games exist.
// A single deterministic "game of the day," the same for every student
// and stable all day (changes at UTC midnight) - what the Daily
// Challenge banner's "Start Challenge" button links to.
function gameOfTheDay() {
  const dayNumber = Math.floor(Date.now() / 86400000);
  return GAMES[dayNumber % GAMES.length];
}

// Games for the lobby's invite picker: the four real two-player online
// games first, then everything else (an accepted invite just opens the
// same game for both students).
function lobbyGameChoices() {
  const withFlag = GAMES.map((g) => ({ key: g.key, title: g.title, online: gameLobby.isMultiplayer(g.key) }));
  return [...withFlag.filter((g) => g.online), ...withFlag.filter((g) => !g.online)];
}

router.get('/games', requirePortalPermission('view_student_games'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const stats = member ? await gameStats.statsForMember(member.id) : { gamesPlayed: 0, streak: 0, highScore: null };
  res.render('student-games', { title: 'Games', games: GAMES, categoryLabels: CATEGORY_LABELS, stats, dailyGame: gameOfTheDay(), lobbyGames: lobbyGameChoices() });
});

router.get('/games/play/:key', requirePortalPermission('view_student_games'), async (req, res) => {
  const game = gameByKey(req.params.key);
  if (!game) return res.redirect('/student/games');
  const member = await memberForAccount(req.portalAccount.id);
  if (member) await gameStats.logPlay(member.id, game.key);
  // ?match=ID: an online two-player game (public/js/games/game-online.js
  // takes over); otherwise the usual solo/pass-and-play game plus the
  // "Students online" panel to invite someone.
  const matchId = gameLobby.isMultiplayer(game.key) && /^\d+$/.test(String(req.query.match || '')) ? Number(req.query.match) : null;
  res.render('student-game-play', {
    title: game.title,
    game,
    categoryLabels: CATEGORY_LABELS,
    matchId,
    lobbyGame: { key: game.key, title: game.title, online: gameLobby.isMultiplayer(game.key) },
  });
});

// Fire-and-forget call from snake.js/avoid-obstacles.js/trivia.js/
// typing-race.js/riddle-rush.js/word-scramble.js when a round ends - only
// the games with a genuinely comparable numeric result (see
// utils/gameStats.js's own SCORING_GAMES comment for why the rest never
// call this).
router.post('/games/score', requirePortalPermission('view_student_games'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.status(401).json({ ok: false });
  const result = await gameStats.logScore(member.id, req.body.key, req.body.score);
  res.json(result);
});

// Vocabulary - a real request: "this page will have a spelling game
// with vocabulary words for every grade level. grade level on students
// member profile determines their vocabulary level for the spelling
// game." A later real request ("Student portal change spelling game to
// vocabulary game") renamed this from "Spelling Bee" - the underlying
// word list/clue mechanic (type the word matching a definition clue) was
// already a vocabulary exercise, so only the route/view/branding moved;
// utils/spellingBee.js's own module/function names are left as internal
// implementation detail (see that file's own header comment for how
// members.grade_level maps to elementary/middle/high).
function shuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

router.get('/vocabulary', requirePortalPermission('view_student_vocabulary'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const level = spellingBee.levelForMember(member);
  const round = shuffle(spellingBee.wordsForLevel(level)).slice(0, 8);
  const topPlayers = await spellingBee.topPlayers(5);
  res.render('student-vocabulary', {
    title: 'Vocabulary',
    level,
    levelLabel: spellingBee.LEVEL_LABELS[level],
    round,
    topPlayers,
  });
});

router.post('/vocabulary/score', requirePortalPermission('view_student_vocabulary'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.status(401).json({ ok: false });
  const correctCount = Math.max(0, Math.min(50, parseInt(req.body.correctCount, 10) || 0));
  const roundTotal = Math.max(1, Math.min(50, parseInt(req.body.roundTotal, 10) || 1));
  const level = spellingBee.levelForMember(member);
  await spellingBee.logRound(member.id, correctCount, roundTotal, level);
  res.json({ ok: true });
});

module.exports = router;
