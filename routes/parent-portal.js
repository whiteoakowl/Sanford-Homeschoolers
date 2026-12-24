// Parent Portal - the first fully-built new member-facing portal. Reuses
// the EXISTING classes/class_enrollments domain model (utils/
// classSchedule.js) rather than a parallel "course" system; the only new
// tables are class_registrations (an audit trail of a parent's own
// registration actions) and the capacity/registration_open/description
// columns classes itself gained (see the portal-platform-foundation
// migration).
const express = require('express');
const { diplomaFieldsFromBody } = require('../utils/diplomaDesign');
const { awardFromQuery, awardQuery } = require('../utils/gradeAwards');
const router = express.Router();
const coopWithdrawal = require('../utils/coopWithdrawal');
const scheduleChange = require('../utils/scheduleChange');
const multer = require('../utils/stagedMulter');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { scheduleColorKey } = require('../utils/classColorKey');
const gameLobby = require('../utils/gameLobby');
const { isClassArchived, classGlobalSettings } = require('../utils/classSchedule');
const { sanitizePostBody } = require('../utils/sanitizeHtml');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { memberForAccount, familyForAccount } = require('../utils/portalAuth');
const { COOP_STYLE, THEMES: PERSONAL_THEMES, THEME_KEYS: PERSONAL_THEME_KEYS, renderPersonalTag, schoolNameFor } = require('../utils/personalNameTags');
const {
  roomGridForDay,
  hideClassesNotVisibleToMembers,
  hoursForDay,
  ageGroupList,
  getClass,
  formatGradeRange,
  classImageUrl,
  CLASS_DAY_LABELS_FULL,
  isValidClassDay,
  listMemberClassDays,
  listSemesters,
  allClassesList,
  attendanceHistoryForRoster,
  GRADE_LEVELS,
  classScheduleIdsForClass,
  parseClockMinutesLocal,
  classesWithOpenStaffSlotsForDay,
  listScheduleCombos,
} = require('../utils/classSchedule');
const { CLASS_DAY_ORDER } = require('../utils/classDays');
const { comboSemesterId, findComboId } = require('../utils/scheduleComboLinks');
const { getActiveKioskSemesterId } = require('../utils/kioskSettings');
const { listDocumentsForRole } = require('../utils/documents');
const { documentKind, docxHtmlFor } = require('../utils/documentRender');
const { getTemplate, badgeDataForMembers } = require('../utils/nameTagData');
const { BADGE_WIDTH, BADGE_HEIGHT } = require('../utils/nameTagBadge');
const { CARD_WIDTH, CARD_HEIGHT } = require('../utils/scheduleCardBadge');
const { buildDuplexPages, SCHEDULE_CARD_SAFE_INSET } = require('../utils/duplexPrint');
const { buildCardPairs } = require('../utils/cardPairs');
const NameTagRenderCore = require('../public/js/name-tag-render-core');
const { formatFriendlyTimestamp, formatTimestamp, ageFromBirthday, todayISO, eventDateBadge, formatTimeOnly, formatDateDashed } = require('../utils/dates');
const { isRegistrationOpenForAccount, nextWindowForAccount } = require('../utils/registrationWindows');
const { familyOf, byLastName } = require('../utils/members');
const { libraryActivityForMemberIds, allItems: allLibraryItems, allLibraryTypes } = require('../utils/library');
const resourceLinks = require('../utils/resourceLinks');
const trainingModule = require('../utils/training');
const annualCalendar = require('../utils/annualCalendar');
const {
  assignmentsForStudentInClass,
  diplomaForStudent,
  issueDiploma,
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
  TRANSCRIPT_GRADE_LETTERS,
  transcriptBuilderForStudent,
  transcriptDetailsFor,
  saveTranscriptDetails,
  TRANSCRIPT_COURSE_LEVELS,
  TRANSCRIPT_GRADE_LEVELS,
  transcriptBuilderDataForStudent,
  createTranscriptEntry,
  getTranscriptEntry,
  updateTranscriptEntry,
  deleteTranscriptEntry,
  exampleTranscript,
} = require('../utils/academics');
const { renderViewToPdf } = require('../utils/pdfRender');
const {
  classesForStudent: familySchoolClassesForStudent,
  getFamilySchoolSettings,
  familySettingsForPdf,
  schoolYearOptions,
  currentSchoolYear,
} = require('../utils/familySchool');
const notifications = require('../utils/notifications');
const announcementPolls = require('../utils/announcementPolls');
const { sectionIdsForMember, classSectionIds, memberSatisfiesRestriction } = require('../utils/sections');
const { registerForClass, unregisterFromClass, joinClassAsStaff, leaveClassAsStaff, staffSignupLimit, clubSignupLimit } = require('../utils/classRegistration');
const events = require('../utils/events');
const babysitters = require('../utils/babysitters');
const { imageFileFilter, lessonAttachmentFileFilter } = require('../utils/uploads');
const { jsonScriptSafe } = require('../utils/json');
const { createStorageClient, uploadFile, generateKey } = require('../utils/storage');
const reading = require('../utils/reading');
const businessDirectory = require('../utils/directory');
const classifieds = require('../utils/classifieds');

router.use(requirePortalAuth, requirePortal('parent'));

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

// Every student in the signed-in parent's own family - the only students
// this portal ever lets them register/view, enforced here (not just
// hidden in the UI) by every route below re-deriving this same list
// rather than trusting a student id from the request.
async function childrenForAccount(account) {
  const member = await memberForAccount(account.id);
  if (!member || !member.family_id) return [];
  return (
    await db
      .prepare("SELECT * FROM members WHERE family_id = ? AND member_type = 'student' AND active = 1")
      .all(member.family_id)
  ).sort(byLastName);
}

// Every adult in this account's own family - a real request: "Classroom
// dashboard on parent portal should have Parent names in drop down menu
// to show what classes the parent is teaching or assisting in," which
// the dashboard's own original request ("a dropdown menu... with each
// family member to choose view") already called for but only ever
// implemented for students (childrenForAccount above). Same re-derive-
// from-the-account rule as childrenForAccount - never trusts a member id
// from the request.
// A real request: "if a parent is an admin it should still show them as
// a possible parent to signup for teaching and assisting in a class" -
// member_type IN ('parent', 'admin') is the established convention
// everywhere else in this app that treats "parent" and "admin" as the
// same kind of adult (utils/members.js's own parentsAndAdmins, Setup/
// Cleanup absence lookups, orientation, schedule cards, event
// visibility...) - this was the one place still checking 'parent' alone.
async function parentsForAccount(account) {
  const member = await memberForAccount(account.id);
  if (!member || !member.family_id) return [];
  return (
    await db
      .prepare("SELECT * FROM members WHERE family_id = ? AND member_type IN ('parent', 'admin') AND active = 1")
      .all(member.family_id)
  ).sort(byLastName);
}

// A real request: "under the section for registering teacher or class
// assistant it should list all parent names in that family and any
// students 15 years old or older as eligible to register for teacher or
// class assistant positions" - self-signup used to implicitly mean only
// the logged-in account's own member.
// A real bug report: "it's not showing parent names to register as
// teacher or assistant" - this originally reused parentsForAccount/
// childrenForAccount, which BOTH return [] outright when the account's
// own member has no family_id, rather than falling back to at least the
// account itself. members.family_id is nullable with ON DELETE SET NULL
// (a deleted/merged family clears it on every member who was in it,
// without touching their own active account), so a parent who got
// orphaned that way - especially one with no children, since that's the
// only path that ever called either of those two functions before - saw
// literally nobody listed here, including themselves, even though the
// OLD single-person self-signup (before this feature existed) never
// needed a family_id at all, just memberForAccount. familyForAccount
// (utils/portalAuth.js) already gets this right - self always included,
// family_id or not - so this reuses that instead of re-deriving it.
async function staffEligibleFamilyMembers(account) {
  const family = await familyForAccount(account.id);
  return family
    .filter(
      (m) =>
        m.member_type === 'parent' ||
        m.member_type === 'admin' ||
        (m.member_type === 'student' && m.birthday && ageFromBirthday(m.birthday) >= 15)
    )
    .sort(byLastName);
}

router.get('/', async (req, res) => {
  // Everything in this first batch is independent of everything else in
  // it (none reads a value another produced) - run concurrently instead
  // of one at a time. Only visibilityFlags (needs `upcoming` + `family`)
  // and trainingAssignments (needs `member`) have a real dependency, so
  // those stay in a second batch below.
  const [siteRows, personalRows, family, upcoming, businessDirectoryListingsRaw, classifiedsListingsRaw, readingLeaders, member, studentReadingLeaders] =
    await Promise.all([
      // Two real sources merged into one feed, newest first - a real
      // request: "notifications should be announcements and show up on
      // the parent portal homepage, showing current announcements and
      // past ones. main admin can send these customized notifications."
      // Site-wide announcements (the same content Main Admin > Website
      // manages, also shown to signed-out visitors on the public
      // homepage) are one source; the other is Main Admin >
      // Announcements' own per-account notifications
      // (utils/notifications.js's notify(), type_key 'announcement') -
      // unread ones get a "New" badge (isNew below), read ones just sink
      // down the list, which is what "current ones and past ones" means
      // here rather than a hard time-based cutoff.
      db.prepare("SELECT * FROM announcements WHERE (expires_at IS NULL OR expires_at > now_text()) ORDER BY published_at DESC LIMIT 10").all(),
      notifications.listForAccount(req.portalAccount.id, { typeKey: 'announcement' }),
      // A real request: "Take off the my family card and replace it with
      // upcoming events from the event calendar" - same visibility rules
      // as the shared /events calendar itself (routes/events.js), just
      // capped to a handful for the homepage card.
      familyForAccount(req.portalAccount.id),
      events.listEvents({ status: 'published', upcomingOnly: true, approvalStatus: 'approved' }),
      // A real request: "card showing business directory listing. And a
      // card showing classifieds listings" - a small preview of each,
      // same 'active' status the /directory and /classifieds pages
      // themselves use.
      businessDirectory.listListings({ status: 'active' }),
      classifieds.listListings({ status: 'active' }),
      // A real request: "card showing the rankings for Parent reading
      // challenge" - same leaderboard /parent/leaderboard already
      // renders, scoped to memberType 'parent' (utils/reading.js).
      reading.leaderboard(5, 'parent'),
      memberForAccount(req.portalAccount.id),
      // A real request: "Reading challenge should be the next row and be
      // more of a fun whimsical chart of top adult readers and top student
      // readers."
      reading.leaderboard(5, 'student'),
    ]);

  // Announcement polls (utils/announcementPolls.js) ride along on their card.
  const announcements = await announcementPolls.attachToAnnouncements([
    ...siteRows.map((a) => ({ title: a.title, body: a.body, dateLabel: formatFriendlyTimestamp(a.published_at), sortKey: a.published_at, isNew: false })),
    ...personalRows.map((n) => ({ title: n.title, body: n.body, dateLabel: formatFriendlyTimestamp(n.created_at), sortKey: n.created_at, isNew: !n.read_at, pollLogId: announcementPolls.logIdFromLink(n.link_url) })),
  ]
    .sort((a, b) => (a.sortKey < b.sortKey ? 1 : -1))
    .slice(0, 15), req.portalAccount.id);

  const classifiedsSlice = classifiedsListingsRaw.slice(0, 4);
  const classifiedsMemberIds = classifiedsSlice.map((l) => l.member_id);

  const [visibilityFlags, classifiedsPosterRows, trainingAssignments] = await Promise.all([
    Promise.all(upcoming.map((e) => events.eventVisibleToFamily(e.id, family))),
    // classifieds.listListings() never joins a poster name (routes/
    // classifieds.js's own live listing page doesn't show one either) -
    // a real request for this homepage card specifically ("Posted by
    // Jamie L.") needs one, so it's looked up here rather than widening
    // that shared function for every other caller.
    classifiedsMemberIds.length
      ? db.prepare(`SELECT id, name FROM members WHERE id IN (${classifiedsMemberIds.map(() => '?').join(',')})`).all(...classifiedsMemberIds)
      : Promise.resolve([]),
    // A real request: "Remove class registration card. Add training card
    // with assigned trainings below forms card" - same trainingModule.
    // myAssignments(member.id) the nav-shelled /parent/training page
    // itself uses (routes/parent-portal.js's own GET /training above).
    trainingModule.myAssignments(member.id),
  ]);

  const upcomingEvents = upcoming
    .filter((e, i) => visibilityFlags[i])
    .slice(0, 4)
    .map((e) => ({
      id: e.id,
      title: e.title,
      dateBadge: eventDateBadge(e.starts_at),
      timeLabel: formatTimeOnly(e.starts_at),
      endsLabel: e.ends_at ? formatTimeOnly(e.ends_at) : null,
      locationLabel: e.locationName || e.location || null,
      badgeColor: e.categoryColor || null,
    }));

  // A real request: redesign the Business Directory card with a colored
  // category icon per listing - business_directory_categories has no
  // color/icon column of its own (views/directory-list.ejs's live page
  // just shows one generic tag icon for every category today), so this
  // maps a category's own title to one of a small fixed rotation of
  // colors deterministically (same category always lands on the same
  // color, without a real column to read one from).
  const DIRECTORY_COLOR_ROTATION = ['teal', 'amber', 'green', 'purple', 'blue', 'rose'];
  function colorForCategory(title) {
    if (!title) return DIRECTORY_COLOR_ROTATION[0];
    let hash = 0;
    for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
    return DIRECTORY_COLOR_ROTATION[hash % DIRECTORY_COLOR_ROTATION.length];
  }
  const businessDirectoryListings = businessDirectoryListingsRaw.slice(0, 4).map((l) => ({
    id: l.id,
    businessName: l.business_name,
    categoryTitle: l.categoryTitle || null,
    phone: l.phone || null,
    color: colorForCategory(l.categoryTitle),
  }));

  const posterNameById = new Map(classifiedsPosterRows.map((r) => [Number(r.id), r.name]));
  const classifiedsListings = classifiedsSlice.map((l) => ({
    id: l.id,
    title: l.title,
    price: l.price || null,
    imageUrl: l.image_key ? `/uploads/classifieds/${l.image_key}` : null,
    posterName: posterNameById.get(Number(l.member_id)) || null,
    dateLabel: formatFriendlyTimestamp(l.created_at),
  }));

  // A real request: "On parent homepage above forms there should be
  // another card that shows account balance." The family's bill lives on
  // its primary parent (same as the Accounting page, routes/accounting.js).
  let accountBalanceCents = null;
  let accountCreditCents = null;
  if (member) {
    try {
      const { primaryParentForBilling } = require('../utils/members');
      const paymentsLib = require('../utils/payments');
      const billingId = await primaryParentForBilling(member.id);
      accountBalanceCents = await paymentsLib.balanceForMember(billingId);
      accountCreditCents = await paymentsLib.creditForMember(billingId);
    } catch (err) {
      console.error('Parent home balance failed:', err.message);
    }
  }

  res.render('parent-home', {
    title: 'Parent Portal',
    member,
    accountBalanceCents,
    accountCreditCents,
    announcements,
    upcomingEvents,
    businessDirectoryListings,
    classifiedsListings,
    readingLeaders,
    studentReadingLeaders,
    trainingAssignments,
    notice: req.query.notice || null,
  });
});

// Redirect target for the register/unregister POSTs below - back to the
// day grid the dialog was opened from, so registering/cancelling from
// inside the popup lands the parent right back where they were instead
// of resetting to Monday. Returns a URL already ending in `?` or `&` so a
// caller can always just tack `error=`/`notice=` straight on, regardless
// of whether a `day` param made it in.
// A real request: "When you register for a class it should still stay on
// that class view. And show the withdraw button now." Back to the same
// semester/day grid with that class's popup reopened (public/js/parent-
// class-view.js's ?openClass=), so the child shows as Registered with
// its Withdraw button.
async function classViewBackUrl(day, classId) {
  const cls = await db.prepare('SELECT day, semester_id FROM classes WHERE id = ?').get(classId);
  const d = isValidClassDay(day) ? day : cls ? cls.day : null;
  const params = [];
  if (d) params.push(`day=${d}`);
  if (cls && cls.semester_id) params.push(`semesterId=${cls.semester_id}`);
  if (cls) params.push(`openClass=${classId}`);
  return `/parent/classes?${params.join('&')}${params.length ? '&' : ''}`;
}

// The room x hour grid, day-tabbed exactly like Co-op Admin's own Class
// Schedules page (utils/classSchedule.js's roomGridForDay - same data,
// same visual grid, just read-only and with each card opening a
// registration popup instead of an edit form). A real request: "the
// class grid on parent portal should look like [the Co-op Admin one] -
// when members click on the class it will show a popup with further
// information... and list the appropriate age/grade students from your
// family that you can sign up." Every class for the day shows here
// regardless of registration_open - closed classes are still worth
// seeing on the grid (and still show an already-enrolled child, added
// straight through Co-op Admin's own roster tools) - only the fragment
// dialog's own register controls actually gate on it.
// A real request: "add icons at the top for grid view vs list view of
// classes like co-op class portal" - the room/hour grid (default) is
// hard to scan on a narrow phone since every class card still has to
// fit inside one grid cell; List view flattens the same day's classes,
// sorted by actual start time, into one simple top-to-bottom stack
// instead - the Filter panel's own client-side grade filtering (public/
// js/parent-class-filters.js, matching on each card's own data-class-
// grade-list attribute) still works unchanged since it's the identical
// .class-card markup either way.
// A real request: "Parent portal, class registration add pdf and print
// icons side by side on the same row." ?pdf=1 renders this same page
// (current semester/day and grid or list view) as a PDF download.
function classesPdf(req, res, next) {
  const url = req.originalUrl.replace(/([?&])(pdf|print)=1(&|$)/g, '$1').replace(/[?&]$/, '');
  res.locals.accountingPdfHref = url + (url.includes('?') ? '&' : '?') + 'pdf=1';
  res.locals.accountingPrintHref = url + (url.includes('?') ? '&' : '?') + 'print=1';
  res.locals.printPreview = req.query.print === '1';
  if (req.query.pdf !== '1') return next();
  res.render = (view, locals = {}) => {
    renderViewToPdf(req, view, { ...res.app.locals, ...res.locals, ...locals, pdfMode: true })
      .then((pdf) => {
        res.set('Content-Type', 'application/pdf');
        res.set('Content-Disposition', 'attachment; filename="class-registration.pdf"');
        res.send(pdf);
      })
      .catch(next);
  };
  next();
}

router.get('/classes', requirePortalPermission('view_parent_classes'), classesPdf, async (req, res) => {
  const view = req.query.view === 'list' ? 'list' : 'grid';
  // A real request: "Parent portal should have a semester dropdown picker
  // too" - same All Semesters/one-semester select as Co-op Teacher Portal's own
  // Class Schedule page (routes/teacher-portal.js's own GET /classes).
  // null (All Semesters) becomes undefined for roomGridForDay/
  // classesForDaySemester, same leniency every other caller of that
  // function already gets - the grid's prior, pre-dropdown behavior.
  // A real request: "remove [the] Monday/Wednesday toggle. Have the drop
  // down for semester show each semester/day" - one picker of every
  // current (not archived) semester + day grid members can see.
  // A no-semester grid (the built-in Monday/Wednesday fallback) only
  // counts when it really has classes of its own - otherwise a day removed
  // from every semester would linger here.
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
  const children = await childrenForAccount(req.portalAccount);
  const childIds = children.map((c) => c.id);

  // Just enough to badge a card "Registered" at a glance - the fragment
  // dialog (fetched on click) does the real per-child eligibility and
  // register/cancel work below.
  const enrolledClassIds = childIds.length
    ? (
        await db
          .prepare(`SELECT DISTINCT class_id FROM class_enrollments WHERE student_id IN (${childIds.map(() => '?').join(',')})`)
          .all(...childIds)
      ).map((r) => r.class_id)
    : [];

  const windowOpen = await isRegistrationOpenForAccount(req.portalRoles, { actionType: 'parent_register_student' });
  const nextWindow = windowOpen ? null : await nextWindowForAccount(req.portalRoles, { actionType: 'parent_register_student' });

  // A real request: "Check box to lock grid to be viewable to members...
  // if these boxes aren't checked then members... can't register" -
  // members shouldn't see a class whose grid is locked away from them at
  // all, not just be blocked once they try to register for it.
  const roomGrid = await hideClassesNotVisibleToMembers(await roomGridForDay(day, gridSemesterId));
  const classList =
    view === 'list'
      ? roomGrid.rows
          .flatMap((row) => row.cells.flatMap((cell) => cell.classes))
          .sort((a, b) => (parseClockMinutesLocal(a.start_time) ?? 0) - (parseClockMinutesLocal(b.start_time) ?? 0) || a.class_name.localeCompare(b.class_name))
      : [];

  res.render('parent-classes', {
    title: 'Class Registration',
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
    hasChildren: children.length > 0,
    children,
    gradeLevels: GRADE_LEVELS,
    enrolledClassIds,
    windowOpen,
    nextWindowLabel: nextWindow ? formatTimestamp(nextWindow.opens_at) : null,
    staffSignup: await (async () => {
      const st = await require('../utils/registrationWindows').staffSignupStatus();
      return st ? { ...st, opensLabel: formatTimestamp(st.opensAt), closesLabel: st.closesAt ? formatTimestamp(st.closesAt) : null } : null;
    })(),
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

// A real request: a button on the Class Registration page leading to a
// standing "classes needing a teacher or assistant" list - every class on
// a day/semester with an open teacher and/or assistant seat
// (classesWithOpenStaffSlotsForDay, utils/classSchedule.js), listed by hour, so
// a parent browsing for somewhere to volunteer doesn't have to open every
// single class's own popup to find one that still needs someone. A class
// drops off the instant both roles are filled, and reappears the moment
// a roster count dips back below its cap (e.g. a withdrawal) - always
// computed live, nothing here is stored.
// Same Semester/Day combo picker (partials/schedule-combo-picker.ejs) the
// Co-op Admin side of this app already uses everywhere this same
// "which semester/day" question comes up - resolveSemesterId below
// mirrors routes/admin-schedule.js's own helper of the same name (kept
// as a per-route-file copy by established convention here, not a shared
// export - see that file's own comment on why).
async function resolveSemesterId(semesterId) {
  return semesterId !== undefined ? semesterId : await getActiveKioskSemesterId();
}

router.get('/classes/needing-staff', requirePortalPermission('view_parent_classes'), async (req, res) => {
  const activeDays = await listMemberClassDays();
  const day = activeDays.includes(req.query.day) ? req.query.day : (activeDays[0] || 'monday');
  const combos = await listScheduleCombos();
  const resolvedSemesterId = await resolveSemesterId(comboSemesterId(req));

  res.render('parent-classes-needing-staff', {
    title: 'Classes Needing a Teacher or Assistant',
    day,
    dayLabels: CLASS_DAY_LABELS_FULL,
    combos,
    selectedComboId: findComboId(combos, day, resolvedSemesterId),
    hours: await classesWithOpenStaffSlotsForDay(day, resolvedSemesterId),
  });
});

// Powers the click-a-class-card popup: class info (day/time/room/
// teacher/price/seats/public description) plus, per child in the
// signed-in parent's own family, either their current registration
// status (Cancel, or their waitlist position) or a Register control -
// shown only for a child who is BOTH the right age/grade for this class
// (classes.age_group, same GRADE_LEVELS vocabulary as the create/edit
// class form) AND, if the class is section-restricted, in an allowed
// section. A child already enrolled/waitlisted always shows regardless
// of either check - added straight through Co-op Admin (or since aged
// out of the grade range) shouldn't make their existing spot vanish from
// view. Fetched as an HTML fragment (no <html>/<body>) into the shared
// dialog, same pattern as the Co-op Admin grid's own View popup - see
// public/js/fragment-dialog.js and public/js/class-schedule-view.js.
// "Scheduled to open 1-5-2027" when a registration window for this
// person/action hasn't opened yet; "Registration Closed" otherwise.
async function scheduledLabel(portalRoles, windowArgs) {
  const next = await nextWindowForAccount(portalRoles, windowArgs);
  const nowText = (await db.prepare('SELECT now_text() AS now').get()).now;
  if (next && nowText < next.opens_at) return 'Scheduled to open ' + formatDateDashed(next.opens_at);
  return 'Registration Closed';
}

router.get('/classes/:id/fragment', requirePortalPermission('view_parent_classes'), async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const cls = await getClass(classId);
  // An archived semester's classes don't show on any portal.
  if (!cls || (await isClassArchived(cls.id))) return res.status(404).send('Not found');

  const children = await childrenForAccount(req.portalAccount);
  const childIds = children.map((c) => c.id);

  const enrolledRows = childIds.length
    ? await db
        .prepare(`SELECT student_id FROM class_enrollments WHERE class_id = ? AND student_id IN (${childIds.map(() => '?').join(',')})`)
        .all(classId, ...childIds)
    : [];
  const enrolledIds = new Set(enrolledRows.map((r) => r.student_id));

  const waitlistRows = childIds.length
    ? await db
        .prepare(
          `SELECT student_id, waitlist_position FROM class_registrations
           WHERE class_id = ? AND status = 'waitlisted' AND student_id IN (${childIds.map(() => '?').join(',')})`
        )
        .all(classId, ...childIds)
    : [];
  const waitlistPositionByStudentId = {};
  waitlistRows.forEach((r) => {
    waitlistPositionByStudentId[r.student_id] = r.waitlist_position;
  });

  const allowedGrades = ageGroupList(cls.age_group);
  const allowedAges = ageGroupList(cls.numeric_ages);
  // restriction is the CLASS's own lock-by-section setting (eligibility -
  // can this child register for this class at all), separate from and
  // unaffected by the per-child registration-window check right below it.
  const restriction = await classSectionIds(classId);
  const classScheduleIds = await classScheduleIdsForClass(cls);
  const eligibleChildren = [];
  // A real request: "individual or multiple sections for members" - a
  // registration window's own Section scoping now asks which Section(s)
  // the CHILD actually being registered belongs to, so this has to be
  // computed per child (two siblings can be in different Sections) rather
  // than once for the whole class view the way it used to be. Computed
  // for every child that ends up in eligibleChildren, including an
  // already-registered one - registerControl() below renders a HIDDEN
  // fallback for them too (swapped visible by public/js/parent-class-
  // register-withdraw.js right after a successful Withdraw), which needs
  // this same answer ready at render time, not just a not-yet-registered
  // child's own real Register button.
  const windowOpenByChild = {};
  // Co-op Class Settings' "Lock all classes by grade/age" overrides.
  const lockAllSettings = await classGlobalSettings();
  // A real request: "Next to student names if registration is not open
  // for them yet but it is scheduled it will say scheduled to open and
  // the date. Not eligible is for when they aren't the right age/grade
  // etc." - a wrong-age/grade/section child is now listed (with Not
  // Eligible) instead of hidden, and every other blocked reason gets its
  // own label (blockedLabelByChild) rather than sharing Not Eligible.
  const blockedLabelByChild = {};
  for (const child of children) {
    const isCurrentlyRegistered = enrolledIds.has(child.id) || waitlistPositionByStudentId[child.id] != null;
    const childSectionIds = await sectionIdsForMember(child.id);
    let ineligible = false;
    if (!isCurrentlyRegistered) {
      if ((cls.lock_by_grade || lockAllSettings.defaultLockByGrade) && allowedGrades.length && !allowedGrades.includes(child.grade_level)) ineligible = true;
      if ((cls.lock_by_age || lockAllSettings.defaultLockByAge) && allowedAges.length && !allowedAges.includes(String(ageFromBirthday(child.birthday)))) ineligible = true;
      if (restriction.length && !memberSatisfiesRestriction(childSectionIds, restriction)) ineligible = true;
    }
    eligibleChildren.push(child);
    const windowArgs = { classScheduleIds, sectionIds: [...childSectionIds], actionType: 'parent_register_student' };
    windowOpenByChild[child.id] = !ineligible && (await isRegistrationOpenForAccount(req.portalRoles, windowArgs));
    if (ineligible) blockedLabelByChild[child.id] = 'Not Eligible';
    else if (!cls.registration_open || !cls.allow_parent_register) blockedLabelByChild[child.id] = 'Registration Closed';
    else if (!windowOpenByChild[child.id]) blockedLabelByChild[child.id] = await scheduledLabel(req.portalRoles, windowArgs);
    // Co-op Class Settings' "Clubs" signup limit (already-registered
    // children aren't affected - this only blocks a new signup).
    else if (!isCurrentlyRegistered && (await clubSignupLimit(child.id, cls, lockAllSettings)).reached) blockedLabelByChild[child.id] = 'Club Limit Reached';
  }

  const enrolledCount = Number((await db.prepare('SELECT COUNT(*) AS c FROM class_enrollments WHERE class_id = ?').get(classId)).c);
  const staff = cls.staff || [];
  const teacherCount = staff.filter((s) => s.role === 'teacher').length;
  const assistantCount = staff.filter((s) => s.role === 'assistant').length;
  // A real request: the class card should show how many students/
  // assistants can sign up and how many of each already have, plus the
  // class's own waitlist total - not just "Full"/"X seats left" for
  // students alone, and not scoped to the signed-in family the way
  // waitlistPositionByStudentId below already is.
  const waitlistCount = Number((await db.prepare("SELECT COUNT(*) AS c FROM class_registrations WHERE class_id = ? AND status = 'waitlisted'").get(classId)).c);

  // A real request: a parent looking at a class that still needs a
  // teacher/assistant should be able to register a FAMILY MEMBER for it
  // right here, not need a separate 'teacher' portal role - see POST
  // /classes/:id/join below and utils/classRegistration.js's own
  // joinClassAsStaff. This is now the ONLY self-signup path - a follow-up
  // request ("they should be able to signup under parent portal not
  // teacher portal. Teacher portal should not have that feature at
  // all") removed Co-op Teacher Portal's own former "Sign Up to Teach" page
  // and its /browse-classes, /classes/:id/join, /classes/:id/leave
  // routes outright, rather than keeping both.
  // A later real request: "it should list all parent names in that
  // family and any students 15 years old or older as eligible to
  // register for teacher or class assistant positions" - this used to be
  // a single implicit member (the signed-in account's own row); now it's
  // every staffEligibleFamilyMembers() result, each with their own
  // current role (if already staffed) and their own per-person window
  // check, same per-person pattern windowOpenByChild above already uses
  // for the children section instead of one window shared by everyone.
  const staffEligibleMembers = await staffEligibleFamilyMembers(req.portalAccount);
  const staffRoleByMemberId = {};
  staff.forEach((s) => {
    staffRoleByMemberId[s.id] = s.role;
  });
  const staffMembers = [];
  for (const person of staffEligibleMembers) {
    const personSectionIds = [...(await sectionIdsForMember(person.id))];
    staffMembers.push({
      id: person.id,
      name: person.name,
      role: staffRoleByMemberId[person.id] || null,
      teacherWindowOpen: await isRegistrationOpenForAccount(req.portalRoles, { classScheduleIds, sectionIds: personSectionIds, actionType: 'parent_teacher' }),
      assistantWindowOpen: await isRegistrationOpenForAccount(req.portalRoles, { classScheduleIds, sectionIds: personSectionIds, actionType: 'parent_assistant' }),
      teacherLimitReached: (await staffSignupLimit(person.id, 'teacher', cls, lockAllSettings)).reached,
      assistantLimitReached: (await staffSignupLimit(person.id, 'assistant', cls, lockAllSettings)).reached,
      teacherScheduled: await scheduledLabel(req.portalRoles, { classScheduleIds, sectionIds: personSectionIds, actionType: 'parent_teacher' }),
      assistantScheduled: await scheduledLabel(req.portalRoles, { classScheduleIds, sectionIds: personSectionIds, actionType: 'parent_assistant' }),
    });
  }

  res.render('parent-class-fragment', {
    cls,
    classImageUrl: classImageUrl(cls.image_key),
    day: req.query.day || cls.day,
    dayLabels: CLASS_DAY_LABELS_FULL,
    gradeLabel: formatGradeRange(cls.age_group),
    teacherNames: staff.filter((s) => s.role === 'teacher').map((s) => s.name),
    assistantNames: staff.filter((s) => s.role === 'assistant').map((s) => s.name),
    enrolledCount,
    teacherCount,
    assistantCount,
    waitlistCount,
    seatsLeft: cls.capacity == null ? null : Math.max(0, cls.capacity - enrolledCount),
    isFull: cls.capacity != null && enrolledCount >= cls.capacity,
    children: eligibleChildren,
    hasChildren: children.length > 0,
    enrolledIds: [...enrolledIds],
    waitlistPositionByStudentId,
    windowOpenByChild,
    blockedLabelByChild,
    staffMembers,
  });
});

router.post('/classes/:id/join', requirePortalPermission('view_parent_classes'), async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const role = req.body.role === 'assistant' ? 'assistant' : 'teacher';
  const back = await classViewBackUrl(req.body.day, classId);
  // A real request opened this up from "always the signed-in account's
  // own member" to any eligible family member - memberId is request-
  // supplied now, so it MUST be checked against staffEligibleFamilyMembers
  // (never trusted outright) the same way /classes/:id/register already
  // re-derives childrenForAccount instead of trusting a studentId alone.
  const eligible = await staffEligibleFamilyMembers(req.portalAccount);
  const member = eligible.find((m) => m.id === parseInt(req.body.memberId, 10));
  if (!member) return res.redirect(back + 'error=' + encodeURIComponent('You can only register eligible members of your own family.'));
  const result = await joinClassAsStaff({ classId, member, accountId: req.portalAccount.id, portalRoles: req.portalRoles, role });
  if (!result.ok) return res.redirect(back + (result.code === 'time_conflict' ? 'popup=1&' : '') + 'error=' + encodeURIComponent(result.error));
  res.redirect(back + 'notice=' + encodeURIComponent(result.notice));
});

router.post('/classes/:id/leave', requirePortalPermission('view_parent_classes'), async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const back = await classViewBackUrl(req.body.day, classId);
  const eligible = await staffEligibleFamilyMembers(req.portalAccount);
  const member = eligible.find((m) => m.id === parseInt(req.body.memberId, 10));
  if (!member) return res.redirect(back + 'error=' + encodeURIComponent('You can only manage eligible members of your own family.'));
  const result = await leaveClassAsStaff({ classId, member, accountId: req.portalAccount.id });
  if (!result.ok) return res.redirect(back + 'error=' + encodeURIComponent(result.error));
  res.redirect(back + 'notice=' + encodeURIComponent(result.notice));
});

router.post('/classes/:id/register', requirePortalPermission('view_parent_classes'), async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const studentId = parseInt(req.body.studentId, 10);
  const back = await classViewBackUrl(req.body.day, classId);

  const children = await childrenForAccount(req.portalAccount);
  if (!children.some((c) => c.id === studentId)) {
    const message = 'You can only register your own children.';
    if (isFetch(req)) return res.status(403).json({ error: message });
    return res.redirect(back + 'error=' + encodeURIComponent(message));
  }

  const result = await registerForClass({
    classId,
    studentId,
    accountId: req.portalAccount.id,
    portalRoles: req.portalRoles,
    registrantType: 'parent',
  });
  // A real request: "When registering for a class that page should not
  // refresh at all. It should simply turn the register button into
  // withdraw." public/js/parent-class-register-withdraw.js sends this
  // with fetch() and swaps the button in place.
  if (isFetch(req)) {
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.json({ ok: true, notice: result.notice, status: result.status, waitlistPosition: result.waitlistPosition });
  }
  if (!result.ok) return res.redirect(back + (result.code === 'time_conflict' ? 'popup=1&' : '') + 'error=' + encodeURIComponent(result.error));
  res.redirect(back + 'notice=' + encodeURIComponent(result.notice));
});

// A fetch() caller (public/js/classroom-dashboard-withdraw.js's instant-
// delete Delete button) gets JSON back instead of a redirect, so
// withdrawing from a class on the Classroom Dashboard never navigates the
// page - same isFetch convention routes/main-admin-members.js and
// routes/admin-members.js already use for their own no-reload row
// actions.
function isFetch(req) {
  return req.get('X-Requested-With') === 'fetch';
}

router.post('/classes/:id/unregister', requirePortalPermission('view_parent_classes'), async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const studentId = parseInt(req.body.studentId, 10);
  const back = await classViewBackUrl(req.body.day, classId);

  const children = await childrenForAccount(req.portalAccount);
  if (!children.some((c) => c.id === studentId)) {
    const message = 'You can only manage registrations for your own children.';
    if (isFetch(req)) return res.status(403).json({ error: message });
    return res.redirect(back + 'error=' + encodeURIComponent(message));
  }

  const result = await unregisterFromClass({ classId, studentId, accountId: req.portalAccount.id });
  if (!result.ok) {
    if (isFetch(req)) return res.status(400).json({ error: result.error });
    return res.redirect(back + 'error=' + encodeURIComponent(result.error));
  }
  if (isFetch(req)) return res.json({ ok: true });
  res.redirect(back + 'notice=' + encodeURIComponent('Registration cancelled.'));
});

// A real request: "Registration is added to event registration log on
// parent and student portals" - the family-wide equivalent of the
// Classroom Dashboard's own per-class enrollment view, but for event
// registrations (utils/events.js's own eventRegistrationsForMembers),
// reachable as a subpage of the existing Events nav link (views/
// partials/portal-nav.ejs's PARENT_NAV_LINKS).
router.get('/events', requirePortalPermission('view_parent_events'), async (req, res) => {
  const family = await familyForAccount(req.portalAccount.id);
  const registrations = await events.eventRegistrationsForMembers(family.map((m) => m.id));
  const groups = family
    .map((m) => ({
      member: m,
      items: registrations.filter((r) => r.member_id === m.id).map((r) => ({ ...r, startsLabel: formatFriendlyTimestamp(r.starts_at) })),
    }))
    .filter((g) => g.items.length > 0);
  res.render('parent-event-registrations', {
    title: 'My Event Registrations',
    hasChildren: family.length > 0,
    groups,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

// Every class one specific child is actually enrolled in (not waitlisted
// - there's nothing to show a "classroom" for until a seat is
// confirmed), re-derived from class_enrollments the same never-trust-a-
// passed-id way childrenForAccount already is. Mirrors routes/student-
// portal.js's own classesForStudent, just keyed off a family member the
// signed-in parent picked rather than the signed-in student themselves.
async function classesForChild(childId) {
  const enrolledRows = await db.prepare('SELECT class_id FROM class_enrollments WHERE student_id = ?').all(childId);
  const classIds = new Set(enrolledRows.map((r) => r.class_id));
  if (classIds.size === 0) return [];
  const all = await allClassesList(null);
  return all.filter((c) => classIds.has(c.id));
}

// Every class one specific parent is staffing (teacher or assistant role)
// - the parent-facing twin of classesForChild above, same class_staff
// table Co-op Teacher Portal's own classesForTeacher (routes/teacher-portal.js)
// already reads.
async function classesStaffedByMember(memberId) {
  const staffRows = await db.prepare('SELECT class_id FROM class_staff WHERE member_id = ?').all(memberId);
  const classIds = new Set(staffRows.map((r) => r.class_id));
  if (classIds.size === 0) return [];
  const all = await allClassesList(null);
  return all.filter((c) => classIds.has(c.id));
}

// A real request: "Add subpage class dashboard... Its already created on
// admin portal i think. Find all those features. They should look like
// real online classes. Parent portal there is a dropdown menu at the top
// of classroom dashboard with each family member to choose view.
// Classroom dashboard homepage for each member shows class cards. Monday
// 1st row, Wednesday 2nd row. Click ok the card and you go to all the
// class information." The "already created" feature is Student Portal's
// own /student/classes/:id (routes/student-portal.js) - this landing page
// is the new piece: a family-member picker over the same per-day class
// grouping, with each card linking into the shared read-only class detail
// route below.
router.get('/classes/dashboard', requirePortalPermission('view_parent_classroom_dashboard'), async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const parents = await parentsForAccount(req.portalAccount);

  // `viewer` is the new unified picker value ("student-<id>"/"parent-<id>")
  // a real request added: "Classroom dashboard on parent portal should
  // have Parent names in drop down menu to show what classes the parent
  // is teaching or assisting in" - the dashboard's original request ("a
  // dropdown menu... with each family member to choose view") already
  // called for every family member, but only students ever got wired up.
  // `studentId` alone still works unqualified - the one other page that
  // links here (views/parent-class-dashboard-detail.ejs's own back link)
  // still uses it, and that page only ever shows a child's own view.
  // A real request: "For viewing classes drop down, be able to select
  // all" - viewer=all shows every child's and parent's classes, one
  // section per person.
  const viewAll = req.query.viewer === 'all';
  const viewerMatch = /^(student|parent)-(\d+)$/.exec(req.query.viewer || '');
  let viewerKind = viewerMatch ? viewerMatch[1] : 'student';
  const viewerId = viewerMatch ? parseInt(viewerMatch[2], 10) : parseInt(req.query.studentId, 10);

  let selectedChild = !viewAll && viewerKind === 'student' ? children.find((c) => c.id === viewerId) || null : null;
  let selectedParent = !viewAll && viewerKind === 'parent' ? parents.find((p) => p.id === viewerId) || null : null;
  if (!viewAll && !selectedChild && !selectedParent) {
    selectedChild = children[0] || null;
    selectedParent = selectedChild ? null : parents[0] || null;
    viewerKind = selectedChild ? 'student' : 'parent';
  }

  // A real request: "classes should be categorized as Monday or
  // Wednesday and in time order" - allClassesList's own default order is
  // alphabetical by class name (used elsewhere for a plain lookup list),
  // so each day's own cards are re-sorted by hour_position (the class's
  // actual time slot) here instead. Grouped by whichever days this
  // person's own classes actually fall on (not just the currently-active
  // Day Settings days), sorted calendar-order, so a class on a since-
  // deactivated day doesn't just vanish from someone already enrolled.
  // A real request: "Next to Monday or Wednesday it should say the
  // semester" - one heading per day + semester ("Monday · Spring 2026").
  const semesterTitles = new Map((await listSemesters({ includeArchived: true })).map((sem) => [sem.id, sem.title]));
  const byHourPosition = (a, b) => a.hour_position - b.hour_position;
  function groupByDay(classes) {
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
    days.forEach((d) => byDay[d].sort(byHourPosition));
    return { days, byDay, groupLabels };
  }

  // One section per person shown: just the picked person, or everyone
  // (children first, then parents) for All.
  const people = viewAll
    ? [...children.map((c) => ({ kind: 'student', person: c })), ...parents.map((p) => ({ kind: 'parent', person: p }))]
    : selectedChild
      ? [{ kind: 'student', person: selectedChild }]
      : selectedParent
        ? [{ kind: 'parent', person: selectedParent }]
        : [];
  const sections = [];
  for (const entry of people) {
    const classes = entry.kind === 'student' ? await classesForChild(entry.person.id) : await classesStaffedByMember(entry.person.id);
    sections.push({ ...entry, ...groupByDay(classes) });
  }
  // Print/PDF: the same member schedule print the admin side uses
  // (routes/portal-auth.js's /portal/profile/schedules/print|download.pdf,
  // scoped to this family) - one person, or the whole family for All.
  const scheduleQuery = viewAll || !people.length ? '' : `?memberId=${people[0].person.id}`;

  const withdrawMember = await memberForAccount(req.portalAccount.id);
  // A real request: "schedule change request form shouldn't be a subpage
  // it should be a button on the classroom dashboard. It should say
  // schedule changes/withdraw." Everything the popup needs: each child's
  // current classes (to delete) and classes with room (to replace them).
  // A real request: "the classes should be in day and time order for easy
  // reading... Clear division between days" - sorted by day, then start
  // time (hour slot when there's no time), and grouped by day in the view.
  const dayTimeOrder = (a, b) =>
    (CLASS_DAY_ORDER[a.day] ?? 99) - (CLASS_DAY_ORDER[b.day] ?? 99) ||
    (a.semester_id || 0) - (b.semester_id || 0) ||
    String(a.start_time || '').localeCompare(String(b.start_time || '')) ||
    (a.hour_position || 0) - (b.hour_position || 0) ||
    String(a.class_name).localeCompare(String(b.class_name));
  const changeKids = [];
  for (const child of children) {
    // "Schedule changes/withdraw should show semester next to the days."
    const withSem = (list) => list.map((c) => ({ ...c, semesterTitle: c.semester_id ? semesterTitles.get(c.semester_id) || '' : '' })).sort(dayTimeOrder);
    const current = withSem(await classesForChild(child.id));
    const available = withSem(await scheduleChange.availableClassesFor(child.id));
    changeKids.push({ child, current, available });
  }
  res.render('parent-class-dashboard', {
    title: 'Class Dashboard',
    pendingWithdrawal: withdrawMember ? await coopWithdrawal.pendingForFamily(withdrawMember.family_id) : null,
    withdrawNotice: req.query.notice || null,
    changeError: req.query.error || null,
    openChanges: req.query.changes === '1',
    changeKids,
    changeHistory: withdrawMember ? await scheduleChange.requestsForFamily(withdrawMember.family_id, withdrawMember.id) : [],
    children,
    parents,
    selectedChild,
    selectedParent,
    viewerKind,
    viewAll,
    sections,
    scheduleQuery,
    dayLabels: CLASS_DAY_LABELS_FULL,
  });
});

// A real request: "Parent portal, classroom dashboard. At the top add a
// button that says Withdraw from co-op classes... Option to add a note to
// admins." Only a request - Co-op Admin confirms or rejects it on
// Classes > Co-op Withdraw (utils/coopWithdrawal.js).
router.post('/classes/withdraw', requirePortalPermission('view_parent_classroom_dashboard'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/parent/classes/dashboard');
  await coopWithdrawal.requestWithdrawal({ member, accountId: req.portalAccount.id, note: req.body.note });
  res.redirect('/parent/classes/dashboard?notice=' + encodeURIComponent('Your request to withdraw from co-op classes was sent to the co-op admins.'));
});

// Schedule Change Request (utils/scheduleChange.js) - each child's
// current classes with Cancel boxes, then classes with room to add, and a
// note; a Co-op Admin approves it on Classes > Schedule Change Requests.
// The old Schedule Change Request page now lives in the Classroom
// Dashboard's Schedule Changes/Withdraw popup - old links open it there.
router.get('/classes/schedule-change', requirePortalPermission('view_parent_classes'), (req, res) => {
  res.redirect('/parent/classes/dashboard?changes=1');
});

router.post('/classes/schedule-change', requirePortalPermission('view_parent_classes'), async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/parent/classes/dashboard');
  const result = await scheduleChange.submitRequest({ member, accountId: req.portalAccount.id, children, body: req.body });
  if (!result.ok) return res.redirect('/parent/classes/dashboard?changes=1&error=' + encodeURIComponent(result.error));
  res.redirect('/parent/classes/dashboard?notice=' + encodeURIComponent('Your schedule change request was sent to the co-op admins. Nothing changes until they approve it.'));
});

// A real request: "Remove assignment tab from classroom dashboard" -
// Grades (its own tab, kept) already covers the one thing that mattered
// about a scored assignment; this was the un-scored duplicate list.
const CLASS_DASHBOARD_TABS = ['details', 'grades', 'lessons', 'attendance', 'chat'];
// A real bug report: "it won't let me click on class lessons under
// classroom dashboard" - traced to views/partials/class-dash-card.ejs:
// a parent's own TEACHING/ASSISTING card (picked via the "Parents"
// option in the dashboard's viewer dropdown, not a child) rendered with
// no link at all - its own comment said so outright ("has nowhere to
// click through to at all yet... that detail route is student-
// enrollment-only"). assignments/grades/attendance are per-STUDENT
// academic records that make no sense for a teacher looking at their own
// class, so the staff view only ever gets these three.
const STAFF_DASHBOARD_TABS = ['details', 'lessons', 'chat'];

// One class's own read-only info page for one child - details/
// assignments/grades/lessons/attendance, the same academics data (and,
// for Attendance, the same class roster; for Lessons, the same
// lessonsForStudentView content-item view) Student Portal's own class
// detail page already shows that student, just viewed by a parent on the
// child's behalf instead of the student themselves. Lessons started out
// READ-ONLY here (quiz-taking was student-only, full stop) - a follow-up
// request made that a per-class choice instead: "allow parents to
// complete lessons for student... turned on or off for different
// classes." views/partials/lessons-view.ejs now gets canTakeQuiz: !!cls.
// allow_parent_complete_lessons, so the "Take Quiz" link (and the actual
// GET/POST /content/:id/quiz routes below) only ever appear/work for a
// class that's deliberately opted in. Only ever shows a class + child
// pairing this account's own family actually has (never trusts either id
// from the request).
// A later real request added a second mode: ?viewer=parent-<id> shows
// the SAME page for a class this account's own family member TEACHES or
// ASSISTS (never a request-supplied member id - re-derived from
// parentsForAccount the same never-trust rule as the student mode
// above), read-only and with no child/grade context since there isn't
// one. viewerQuery is the one query-string fragment (studentId=X or
// viewer=parent-X) every link on the rendered page reuses, so the
// template never has to branch on which mode it's in just to build a URL.
router.get('/classes/dashboard/:id', requirePortalPermission('view_parent_classroom_dashboard'), async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const staffViewerMatch = /^parent-(\d+)$/.exec(req.query.viewer || '');

  if (staffViewerMatch) {
    const parents = await parentsForAccount(req.portalAccount);
    const selectedParent = parents.find((p) => p.id === parseInt(staffViewerMatch[1], 10));
    if (!selectedParent) return res.status(404).render('404', { title: 'Not Found' });

    const staffedClasses = await classesStaffedByMember(selectedParent.id);
    const cls = staffedClasses.find((c) => c.id === classId);
    if (!cls) return res.status(404).render('404', { title: 'Not Found' });

    let tab = STAFF_DASHBOARD_TABS.includes(req.query.tab) ? req.query.tab : 'details';
    if (tab === 'chat' && !cls.allow_parent_chat) tab = 'details';
    const lessons = tab === 'lessons' ? await lessonsForStudentView(classId, null) : [];
    const chatMessages =
      tab === 'chat'
        ? (await db.prepare('SELECT * FROM class_chat_messages WHERE class_id = ? ORDER BY id ASC').all(classId)).map((m) => ({
            ...m,
            createdAtLabel: formatFriendlyTimestamp(m.created_at),
          }))
        : [];

    return res.render('parent-class-dashboard-detail', {
      title: cls.class_name,
      cls,
      selectedChild: null,
      selectedParent,
      viewerQuery: `viewer=parent-${selectedParent.id}`,
      tab,
      assignments: [],
      lessons,
      attendance: [],
      chatMessages,
    });
  }

  const children = await childrenForAccount(req.portalAccount);
  const selectedId = parseInt(req.query.studentId, 10);
  const selectedChild = children.find((c) => c.id === selectedId) || children[0] || null;
  if (!selectedChild) return res.status(404).render('404', { title: 'Not Found' });

  const classes = await classesForChild(selectedChild.id);
  const cls = classes.find((c) => c.id === classId);
  if (!cls) return res.status(404).render('404', { title: 'Not Found' });

  let tab = CLASS_DASHBOARD_TABS.includes(req.query.tab) ? req.query.tab : 'details';
  if (tab === 'chat' && !cls.allow_parent_chat) tab = 'details';
  const assignments = tab === 'grades' ? await assignmentsForStudentInClass(selectedChild.id, classId) : [];
  const lessons = tab === 'lessons' ? await lessonsForStudentView(classId, selectedChild.id) : [];
  const attendance = tab === 'attendance' ? await attendanceHistoryForRoster(selectedChild.id, cls.roster_id) : [];
  const chatMessages =
    tab === 'chat'
      ? (await db.prepare('SELECT * FROM class_chat_messages WHERE class_id = ? ORDER BY id ASC').all(classId)).map((m) => ({
          ...m,
          createdAtLabel: formatFriendlyTimestamp(m.created_at),
        }))
      : [];

  res.render('parent-class-dashboard-detail', {
    title: cls.class_name,
    cls,
    selectedChild,
    selectedParent: null,
    viewerQuery: `studentId=${selectedChild.id}`,
    tab,
    assignments,
    lessons,
    attendance,
    chatMessages,
  });
});

// A real request: "allow parent to interact in the class chat... turned
// on or off for different classes" - posts into the exact same
// class_chat_messages log Co-op Admin's own Chat tab already reads/writes
// (views/partials/class-chat.ejs, shared by both), gated by the class's
// own allow_parent_chat setting the same way the GET route above hides
// the tab entirely when it's off. Mirrors that same GET route's two
// modes (a child's enrollment, or this account's own family member's
// teaching/assisting role) for the same reason - a teacher posting in
// their own class's chat is just as real as a parent posting in their
// child's.
router.post('/classes/dashboard/:id/chat', requirePortalPermission('view_parent_classroom_dashboard'), async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const staffViewerMatch = /^parent-(\d+)$/.exec(req.query.viewer || '');
  const body = (req.body.body || '').trim();

  let cls;
  let back;
  if (staffViewerMatch) {
    const parents = await parentsForAccount(req.portalAccount);
    const selectedParent = parents.find((p) => p.id === parseInt(staffViewerMatch[1], 10));
    if (!selectedParent) return res.status(404).render('404', { title: 'Not Found' });
    const staffedClasses = await classesStaffedByMember(selectedParent.id);
    cls = staffedClasses.find((c) => c.id === classId);
    back = `/parent/classes/dashboard/${classId}?tab=chat&viewer=parent-${selectedParent.id}`;
  } else {
    const children = await childrenForAccount(req.portalAccount);
    const selectedId = parseInt(req.query.studentId, 10);
    const selectedChild = children.find((c) => c.id === selectedId) || children[0] || null;
    if (!selectedChild) return res.status(404).render('404', { title: 'Not Found' });
    const classes = await classesForChild(selectedChild.id);
    cls = classes.find((c) => c.id === classId);
    back = `/parent/classes/dashboard/${classId}?tab=chat&studentId=${selectedChild.id}`;
  }
  if (!cls || !cls.allow_parent_chat) return res.status(404).render('404', { title: 'Not Found' });

  if (!body) return res.redirect(back + '&error=' + encodeURIComponent('A message is required.'));
  const member = await memberForAccount(req.portalAccount.id);
  await db.prepare('INSERT INTO class_chat_messages (class_id, author_name, body) VALUES (?, ?, ?)').run(classId, member.name, body);
  res.redirect(back);
});

// A real request: "Each assignment should be another sub bar under the
// assignment title... When you click on the assignment it opens it to
// another page with a back button link to view the assignment and
// complete it." The parent-side counterpart to routes/student-portal.js's
// own GET /content/:id above - same two viewer modes as /classes/
// dashboard/:id above (a child's enrollment via ?studentId=, or this
// account's own teaching/assisting role via ?viewer=parent-<id>, read-
// only since there's no specific child to complete anything for in that
// mode - lessons-view.ejs's own canTakeQuiz: !selectedParent && ...
// already keeps the completion controls here working out to the same
// read-only result via partials/lesson-content-detail).
router.get('/content/:id', requirePortalPermission('view_parent_classroom_dashboard'), async (req, res) => {
  const contentItemId = parseInt(req.params.id, 10);
  const contentItem = await getStudentVisibleContentItem(contentItemId);
  if (!contentItem) return res.status(404).render('404', { title: 'Not Found' });
  const assignment = await db.prepare('SELECT * FROM class_assignments WHERE id = ?').get(contentItem.assignment_id);
  if (!assignment) return res.status(404).render('404', { title: 'Not Found' });
  const staffViewerMatch = /^parent-(\d+)$/.exec(req.query.viewer || '');

  let cls;
  let selectedChild = null;
  let viewerQuery;
  let canTakeQuiz;
  if (staffViewerMatch) {
    const parents = await parentsForAccount(req.portalAccount);
    const selectedParent = parents.find((p) => p.id === parseInt(staffViewerMatch[1], 10));
    if (!selectedParent) return res.status(404).render('404', { title: 'Not Found' });
    const staffedClasses = await classesStaffedByMember(selectedParent.id);
    cls = staffedClasses.find((c) => c.id === assignment.class_id);
    viewerQuery = `viewer=parent-${selectedParent.id}`;
    canTakeQuiz = false;
  } else {
    const children = await childrenForAccount(req.portalAccount);
    const selectedId = parseInt(req.query.studentId, 10);
    selectedChild = children.find((c) => c.id === selectedId) || children[0] || null;
    if (!selectedChild) return res.status(404).render('404', { title: 'Not Found' });
    const classes = await classesForChild(selectedChild.id);
    cls = classes.find((c) => c.id === assignment.class_id);
    viewerQuery = `studentId=${selectedChild.id}`;
    canTakeQuiz = !!cls && !!cls.allow_parent_complete_lessons;
  }
  if (!cls) return res.status(404).render('404', { title: 'Not Found' });

  const lessons = await lessonsForStudentView(cls.id, selectedChild ? selectedChild.id : null);
  const lesson = lessons.find((l) => l.id === assignment.id);
  const item = lesson ? lesson.contentItems.find((i) => i.id === contentItemId) : null;
  if (!lesson || !item) return res.status(404).render('404', { title: 'Not Found' });
  // Same "complete lessons in order" gate as routes/student-portal.js's
  // own GET /content/:id. lesson.locked is always false in the staff-
  // viewer mode (selectedChild null - see lessonsForStudentView's own
  // comment), so that read-only review mode is unaffected.
  if (lesson.locked) return res.status(404).render('404', { title: 'Not Found' });
  // Same quiz redirect as routes/student-portal.js's own GET /content/:id.
  if (item.type === 'quiz') return res.redirect(`/parent/content/${item.id}/quiz?${viewerQuery}`);
  const nextItem = nextContentItemAfter(lessons, item.id);
  const nextItemHref = nextItem ? `/parent/content/${nextItem.id}${nextItem.type === 'quiz' ? '/quiz' : ''}?${viewerQuery}` : null;
  res.render('parent-lesson-content', { title: item.title || 'Assignment', cls, lesson, item, selectedChild, viewerQuery, canTakeQuiz, nextItem, nextItemHref });
});

// A real request: "allow parents to complete lessons for student...
// turned on or off for different classes" - the parent-side counterpart
// to routes/student-portal.js's own quiz-taking routes, submitting on
// behalf of whichever child ?studentId= names (defaulting to the first,
// same convention as the class dashboard route above). Re-derives
// everything from scratch rather than trusting the content item id alone:
// the quiz has to actually belong to a class one of this account's own
// children is enrolled in, AND that class has to have allow_parent_
// complete_lessons on - either failing gets the same 404 a nonexistent
// quiz would, so this route can't be used to probe which classes exist.
async function contentItemForParent(req, contentItemId, { requireQuiz = true } = {}) {
  const contentItem = await getStudentVisibleContentItem(contentItemId);
  if (!contentItem) return null;
  if (requireQuiz && contentItem.type !== 'quiz') return null;
  if (!requireQuiz && contentItem.type === 'quiz') return null;
  const assignment = await db.prepare('SELECT * FROM class_assignments WHERE id = ?').get(contentItem.assignment_id);
  if (!assignment) return null;
  const children = await childrenForAccount(req.portalAccount);
  const selectedId = parseInt(req.query.studentId, 10);
  const selectedChild = children.find((c) => c.id === selectedId) || children[0] || null;
  if (!selectedChild) return null;
  const classes = await classesForChild(selectedChild.id);
  const cls = classes.find((c) => c.id === assignment.class_id);
  if (!cls || !cls.allow_parent_complete_lessons) return null;
  return { contentItem, assignment, cls, selectedChild };
}

router.get('/content/:id/quiz', requirePortalPermission('view_parent_classroom_dashboard'), async (req, res) => {
  const found = await contentItemForParent(req, parseInt(req.params.id, 10));
  if (!found) return res.status(404).render('404', { title: 'Not Found' });
  const { contentItem, assignment, cls, selectedChild } = found;
  if (await isLessonLockedForStudent(cls.id, selectedChild.id, assignment.id)) return res.status(404).render('404', { title: 'Not Found' });
  const attempt = await getQuizAttempt(contentItem.id, selectedChild.id);
  const items = await contentItemsForAssignment(assignment.id, { includeAnswerKey: false });
  const questions = items.find((i) => i.id === contentItem.id).questions;
  res.render('parent-quiz-take', { title: contentItem.title || 'Quiz', cls, assignment, contentItem, questions, attempt: attempt || null, selectedChild });
});

router.post('/content/:id/quiz', requirePortalPermission('view_parent_classroom_dashboard'), async (req, res) => {
  const found = await contentItemForParent(req, parseInt(req.params.id, 10));
  if (!found) return res.status(404).render('404', { title: 'Not Found' });
  const { contentItem, assignment, cls, selectedChild } = found;
  if (await isLessonLockedForStudent(cls.id, selectedChild.id, assignment.id)) return res.status(404).render('404', { title: 'Not Found' });
  const items = await contentItemsForAssignment(assignment.id, { includeAnswerKey: false });
  const questions = items.find((i) => i.id === contentItem.id).questions;
  const answers = questions.map((q) => {
    if (q.type === 'multiple_choice') return { questionId: q.id, choiceId: req.body[`choice_${q.id}`] ? parseInt(req.body[`choice_${q.id}`], 10) : null };
    return { questionId: q.id, answerText: req.body[`answer_${q.id}`] || '' };
  });
  await submitQuizAttempt({ contentItemId: contentItem.id, studentId: selectedChild.id, answers });
  res.redirect(`/parent/classes/dashboard/${assignment.class_id}?tab=lessons&studentId=${selectedChild.id}&notice=` + encodeURIComponent('Quiz submitted.'));
});

// "Mark Complete" for a video/text/file/assignment_upload content item -
// the parent-side counterpart to routes/student-portal.js's own
// /content/:id/complete, same allow_parent_complete_lessons gate the
// quiz routes above already use.
router.post('/content/:id/complete', requirePortalPermission('view_parent_classroom_dashboard'), async (req, res) => {
  const found = await contentItemForParent(req, parseInt(req.params.id, 10), { requireQuiz: false });
  if (!found) return res.status(404).render('404', { title: 'Not Found' });
  const { contentItem, assignment, cls, selectedChild } = found;
  if (await isLessonLockedForStudent(cls.id, selectedChild.id, assignment.id)) return res.status(404).render('404', { title: 'Not Found' });
  await markLessonItemComplete(contentItem.id, selectedChild.id);
  res.redirect(`/parent/classes/dashboard/${assignment.class_id}?tab=lessons&studentId=${selectedChild.id}`);
});

// Assignment Submission upload, on behalf of a gated child - the parent-
// side counterpart to routes/student-portal.js's own /content/:id/submit,
// same allow_parent_complete_lessons gate contentItemForParent already
// enforces for the complete/quiz routes above.
const MAX_ASSIGNMENT_SUBMISSION_BYTES = 10 * 1024 * 1024;
const uploadAssignmentSubmission = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ASSIGNMENT_SUBMISSION_BYTES }, fileFilter: lessonAttachmentFileFilter });

router.post('/content/:id/submit', requirePortalPermission('view_parent_classroom_dashboard'), uploadAssignmentSubmission.single('submissionFile'), async (req, res) => {
  const found = await contentItemForParent(req, parseInt(req.params.id, 10), { requireQuiz: false });
  // A real request: students hand in an "Assignment Upload" or
  // "Assignment (student uploads work)" item by typing a response in the
  // full editor, uploading a file (Word, PDF, ...), or both.
  if (!found || !['assignment_submission', 'assignment_upload'].includes(found.contentItem.type)) return res.status(404).render('404', { title: 'Not Found' });
  const { contentItem, assignment, cls, selectedChild } = found;
  if (await isLessonLockedForStudent(cls.id, selectedChild.id, assignment.id)) return res.status(404).render('404', { title: 'Not Found' });
  const responseBody = sanitizePostBody(req.body.responseBody || '').trim();
  if (!req.file && !responseBody) return res.redirect(`/parent/classes/dashboard/${assignment.class_id}?tab=lessons&studentId=${selectedChild.id}&error=` + encodeURIComponent('Type a response or choose a file to upload.'));
  const fileKey = req.file ? await saveSubmissionFile(req.file, await existingSubmissionFileKey(contentItem.id, selectedChild.id)) : null;
  await submitAssignment({ contentItemId: contentItem.id, studentId: selectedChild.id, fileUrl: fileKey, fileName: req.file ? req.file.originalname : null, responseBody });
  if (contentItem.type === 'assignment_upload') await markLessonItemComplete(contentItem.id, selectedChild.id);
  res.redirect(`/parent/classes/dashboard/${assignment.class_id}?tab=lessons&studentId=${selectedChild.id}&notice=` + encodeURIComponent('Assignment submitted.'));
});

// A real request: "Policy Handbook" as one of the Classes tab's
// subpages - reuses the same admin-edited handbook content the pre-
// account membership application already shows (views/portal-
// register.ejs), just as a plain read-only page for an already-signed-in
// parent rather than the scroll-to-agree checkbox flow that page needs.
// A real request: "Parent portal co-op classes. There should be a
// subpage called parent information. Here there is a button for floater
// assignments and a button for setup/cleanup assignments and a button for
// policy handbook. Listed below are steps for participating in co-op
// classes." Floater/Setup-Cleanup open the same member-facing day pages
// the Quick Links use (routes/volunteers.js, routes/setup.js).
router.get('/classes/info', requirePortalPermission('view_parent_classes'), (req, res) => {
  res.render('parent-classes-info', { title: 'Parent Information' });
});

// A real request: "When viewing co-op class procedures on parent portal
// there is a download button. All of the pdfs should be viewable on that
// page too. Then they have an icon for download and icon for print." The
// uploaded file shows right on the page - a PDF as page images
// (views/partials/pdf-pages.ejs), a .docx as its converted text - with a
// Download icon and a Print icon (the shared document print preview).
async function proceduresFileView() {
  const procedures = require('../utils/classProcedures');
  const file = await procedures.getProceduresFile();
  if (!file) return { file: null, kind: null, docxHtml: null };
  const asDoc = { original_name: file.originalName, file_path: file.key, mime_type: file.mimeType };
  const kind = documentKind(asDoc);
  return { file, kind, docxHtml: kind === 'docx' ? await docxHtmlFor(asDoc) : null };
}

router.get('/classes/procedures', requirePortalPermission('view_parent_handbook'), async (req, res) => {
  const procedures = require('../utils/classProcedures');
  const view = await proceduresFileView();
  res.render('parent-class-procedures', {
    title: 'Co-op Class Procedures',
    proceduresHtml: await procedures.getProceduresHtml(),
    proceduresFile: view.file,
    fileKind: view.kind,
    docxHtml: view.docxHtml,
  });
});

router.get('/classes/procedures/file', requirePortalPermission('view_parent_handbook'), async (req, res) => {
  const download = req.query.download === '1';
  if (!(await require('../utils/classProcedures').sendProceduresFile(res, { download }))) res.status(404).render('404', { title: 'Not Found' });
});

router.get('/classes/procedures/print', requirePortalPermission('view_parent_handbook'), async (req, res) => {
  const view = await proceduresFileView();
  if (!view.file) return res.redirect('/parent/classes/procedures');
  res.render('document-print', {
    title: 'Print Co-op Class Procedures',
    doc: { title: 'Co-op Class Procedures', public_token: null },
    kind: view.kind,
    docxHtml: view.docxHtml,
    fileUrl: '/parent/classes/procedures/file',
    downloadUrl: '/parent/classes/procedures/file?download=1',
  });
});

// The Policy Handbook subpage became Co-op Class Procedures (a real
// request) - old links land there.
router.get('/handbook', requirePortalPermission('view_parent_handbook'), (req, res) => {
  res.redirect('/parent/classes/procedures');
});

// Library - a real request: "Page should show a list of all the library
// items broken down into categories. Filter button to filter the
// category. Button that says my library log... Library search bar."
// Reuses the EXISTING library_items/library_checkouts tables the Co-op
// Admin Portal's own scan-based Library tools already write to - this is
// a read-only catalog browse (checkout itself stays a barcode-scan-only
// action, same as everywhere else in the app), not a second checkout
// system.
router.get('/library', requirePortalPermission('view_parent_library'), async (req, res) => {
  const typeFilter = (req.query.type || '').trim();
  const q = (req.query.q || '').trim().toLowerCase();
  const types = await allLibraryTypes();
  let items = await allLibraryItems(typeFilter || undefined);
  if (q) items = items.filter((i) => i.title.toLowerCase().includes(q));

  const itemsByType = {};
  for (const item of items) {
    const key = item.type || 'Uncategorized';
    if (!itemsByType[key]) itemsByType[key] = [];
    itemsByType[key].push(item);
  }
  const categories = Object.keys(itemsByType).sort((a, b) => a.localeCompare(b));

  res.render('parent-library', { title: 'Library', types, typeFilter, q, categories, itemsByType });
});

// My Library Log - what this family currently has checked out (and when
// it's due), plus their history of past checkouts/returns. This is the
// exact page the bare /library route used to render before it became the
// catalog browse above.
router.get('/library/log', requirePortalPermission('view_parent_library'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const family = member ? [member, ...(await familyOf(member.id))] : [];
  const memberIds = family.map((m) => m.id);
  const { active, recentReturns } = await libraryActivityForMemberIds(memberIds);
  res.render('parent-library-log', { title: 'My Library Log', active, recentReturns });
});

// Training - a real request: "training should be a tab on their dashboard
// panel after chat tab." The existing Training module (routes/training.js)
// has its own, entirely separate "pick your name from a public link"
// trust model (req.session.trainingMemberId) for members with no portal
// account at all - not the portalAccount/portalRoles model this whole
// file uses. Rather than duplicate its lesson player/quiz-taking/video-
// progress code, this bridges the two: a signed-in parent's own member id
// (already re-derived server-side, never trusted from the request, same
// as everywhere else here) is written into that SAME session key, so the
// existing /training/:id/play etc. routes work for them exactly as they
// already do for anyone else - only this list page itself needed its own
// portal-nav-shelled view instead of training-mine.ejs's public/kiosk one.
router.get('/training', requirePortalPermission('view_parent_training'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.render('parent-training', { title: 'Training', assignments: [] });
  req.session.trainingMemberId = member.id;
  res.render('parent-training', { title: 'Training', assignments: await trainingModule.myAssignments(member.id) });
});

// Resources - a real request added this as a standing Parent Portal nav
// tab ("Parent portal is not divided into sections. Tabs are in this
// order... resources..."). Read-only, reuses the exact same role-scoped
// utils/resourceLinks.js list Student Portal already reads (routes/
// student-portal.js's own /resources) - just for the 'parent' role.
router.get('/resources', requirePortalPermission('view_parent_resources'), async (req, res) => {
  const links = await resourceLinks.listResourceLinksForRole('parent');
  res.render('parent-resources', {
    title: 'Resource Links',
    links,
    categories: await resourceLinks.listCategories(),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

router.post('/resources/submit', requirePortalPermission('view_parent_resources'), async (req, res) => {
  const title = (req.body.title || '').trim();
  const url = (req.body.url || '').trim();
  if (!title || !url) return res.redirect('/parent/resources?error=' + encodeURIComponent('Title and website are required.'));

  const member = await memberForAccount(req.portalAccount.id);
  await resourceLinks.submitResourceLink({
    title,
    url,
    description: (req.body.description || '').trim(),
    city: (req.body.city || '').trim(),
    state: (req.body.state || '').trim(),
    categoryId: parseInt(req.body.categoryId, 10) || null,
    submittedByMemberId: member ? member.id : null,
  });
  res.redirect('/parent/resources?notice=' + encodeURIComponent('Thanks! Your resource was submitted for admin approval.'));
});

// Documents - another new standing nav tab from that same request. Every
// document Co-op Admin manages (routes/admin-documents.js) is already
// meant to be shareable (each one has its own genuinely-public Copy Link
// - see routes/documents.js), so this is just a read-only card grid of
// the same `documents` table, no separate parent-facing storage/serving
// code - each card link goes straight to the existing public
// /documents/<token> page rather than duplicating its file-streaming.
router.get('/documents', requirePortalPermission('view_parent_documents'), async (req, res) => {
  // A real request: "when clicking edit icon you can control which
  // portals can view the documents" - a document scoped away from
  // 'parent' (utils/documents.js's own document_roles) simply never
  // shows up here, same empty-means-everyone convention as every other
  // role-scoped list in this app.
  const documents = await listDocumentsForRole('parent');
  documents.forEach((d) => {
    d.kind = documentKind(d);
  });
  res.render('parent-documents', { title: 'Documents', documents });
});

// A real request: "Same with document on parent portal. Currently you
// click on the document and it shows another button that says download
// pdf. The document should already be an image view." Opens inside
// Parent Portal (not the bare public /documents/<token> page), with the
// PDF drawn as page images (views/partials/pdf-pages.ejs) and the same
// Print/Download icons as the list.
router.get('/documents/:token', requirePortalPermission('view_parent_documents'), async (req, res) => {
  // The role-scoped list decides access; the full row has the file type.
  const listed = (await listDocumentsForRole('parent')).find((d) => d.public_token === req.params.token);
  const doc = listed ? await db.prepare('SELECT * FROM documents WHERE id = ?').get(listed.id) : null;
  if (!doc) return res.status(404).render('404', { title: 'Not Found' });
  const kind = documentKind(doc);
  res.render('parent-document-view', { title: doc.title, doc, kind, docxHtml: await docxHtmlFor(doc) });
});

// A real request: "the download should be a pdf of exactly how it
// would also look when printing" - sends a headless-Chromium-rendered
// PDF of viewName (one of this router's own *-print.ejs views), same
// helper shape as routes/parent-family-school.js's own sendPdf.
function sendPdf(res, filename, pdfBuffer) {
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(pdfBuffer);
}

// Academics - a real request: "sub pages should be transcripts,
// diplomas, name tags." Originally purely read-only (current
// enrollments + student_academic_history, grades/assignments left out
// since those are already viewable per-class in Classroom Dashboard's
// own Lessons tab). A later real request turned Transcripts into a full
// editable builder: "On transcripts you can create and print a
// transcript for each student. You can add classes from co-op classes
// or family management classes or manually add an entirely new class.
// Then calculate the GPA per school year and for the entire 4 years.
// Print full page view of transcript." See utils/academics.js's own
// parent_transcript_entries migration comment for the schema behind
// this - transcriptForStudent/student_academic_history above are still
// used elsewhere (generateTranscriptsForEndedClasses's own backfill),
// just no longer this page's own data source.
// A later real request reworked the Add Class dialog: "Add class
// should have dropdown or year choices. Choose year and semester,
// then it will have three buttons saying, add co-op class, add family
// class, add manual class. If choosing co-op class it will then show
// a list of that students co-op classes for that school year. Choose
// family class and it will show you the family classes that were
// assigned to that student to choose from. Manual class allows you to
// add class name, credits and grade." Semester only ever narrows
// WHICH co-op classes the dialog offers to pick from - it isn't
// itself stored on the saved transcript entry (parent_transcript_
// entries has no semester column of its own, only school_year).
router.get('/academics', requirePortalPermission('view_fsm_transcripts'), async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const semesters = await listSemesters();
  const yearOptions = schoolYearOptions(currentSchoolYear());
  const transcripts = [];
  for (const child of children) {
    // builder/coopClassesBySemester come from the same
    // transcriptBuilderDataForStudent (utils/academics.js) Main Admin's
    // own Family School Management > Transcripts page calls for
    // whichever student it has picked - this is the only piece of that
    // Parent-vs-Main-Admin split that's purely "which student(s)", not a
    // different builder.
    const { builder, coopClassesBySemester } = await transcriptBuilderDataForStudent(child.id, semesters);
    transcripts.push({
      child,
      builder,
      details: await transcriptDetailsFor(child),
      // "Add classes from co-op classes or family management classes
      // or manually add" - precomputed per child here (each list is
      // small - a family's own classes) rather than a second fetch()
      // round trip from the Add Entry dialog.
      coopClassesBySemester,
      familyClasses: (await familySchoolClassesForStudent(child.id)).map((c) => c.class_name),
    });
  }
  res.render('parent-academics', {
    title: 'Transcripts',
    transcripts,
    semesters,
    yearOptions,
    currentSchoolYearValue: currentSchoolYear(),
    gradeLetters: TRANSCRIPT_GRADE_LETTERS,
    courseLevels: TRANSCRIPT_COURSE_LEVELS,
    gradeLevels: TRANSCRIPT_GRADE_LEVELS,
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

async function requireOwnChild(req, studentId) {
  const children = await childrenForAccount(req.portalAccount);
  return children.some((c) => c.id === studentId);
}

router.post('/academics/transcripts', requirePortalPermission('view_fsm_transcripts'), async (req, res) => {
  const studentId = parseInt(req.body.studentId, 10);
  if (!(await requireOwnChild(req, studentId))) return res.status(404).send('Not found');
  const schoolYear = (req.body.schoolYear || '').trim();
  const className = (req.body.className || '').trim();
  if (!schoolYear || !className) {
    return res.redirect('/parent/academics?error=' + encodeURIComponent('A school year and class name are required.'));
  }
  const creditHours = parseFloat(req.body.creditHours);
  const gradeLetter = TRANSCRIPT_GRADE_LETTERS.includes(req.body.gradeLetter) ? req.body.gradeLetter : null;
  await createTranscriptEntry({
    studentId,
    schoolYear,
    className,
    creditHours: Number.isFinite(creditHours) && creditHours > 0 ? creditHours : 1,
    gradeLetter,
    courseLevel: req.body.courseLevel,
    createdByAccountId: req.portalAccount.id,
  });
  res.redirect('/parent/academics?notice=' + encodeURIComponent('Class added to transcript.'));
});

// The transcript's Student/School Information, Grade Level per school
// year, attendance, test scores and activities (Transcript Details).
router.post('/academics/transcripts/:studentId/details', requirePortalPermission('view_fsm_transcripts'), async (req, res) => {
  const studentId = parseInt(req.params.studentId, 10);
  if (!(await requireOwnChild(req, studentId))) return res.status(404).send('Not found');
  const child = (await childrenForAccount(req.portalAccount)).find((c) => c.id === studentId);
  await saveTranscriptDetails(child, req.body);
  res.redirect('/parent/academics?notice=' + encodeURIComponent('Transcript details saved.'));
});

router.post('/academics/transcripts/:id/edit', requirePortalPermission('view_fsm_transcripts'), async (req, res) => {
  const entry = await getTranscriptEntry(parseInt(req.params.id, 10));
  if (!entry || !(await requireOwnChild(req, entry.student_id))) return res.status(404).send('Not found');
  const schoolYear = (req.body.schoolYear || '').trim();
  const className = (req.body.className || '').trim();
  if (!schoolYear || !className) {
    return res.redirect('/parent/academics?error=' + encodeURIComponent('A school year and class name are required.'));
  }
  const creditHours = parseFloat(req.body.creditHours);
  const gradeLetter = TRANSCRIPT_GRADE_LETTERS.includes(req.body.gradeLetter) ? req.body.gradeLetter : null;
  await updateTranscriptEntry(entry.id, { schoolYear, className, creditHours: Number.isFinite(creditHours) && creditHours > 0 ? creditHours : 1, gradeLetter, courseLevel: req.body.courseLevel });
  res.redirect('/parent/academics?notice=' + encodeURIComponent('Transcript entry updated.'));
});

router.post('/academics/transcripts/:id/delete', requirePortalPermission('view_fsm_transcripts'), async (req, res) => {
  const entry = await getTranscriptEntry(parseInt(req.params.id, 10));
  if (!entry || !(await requireOwnChild(req, entry.student_id))) return res.status(404).send('Not found');
  await deleteTranscriptEntry(entry.id);
  res.redirect('/parent/academics?notice=' + encodeURIComponent('Entry removed.'));
});

// A real request: "Header for pdf and print should be the family
// school management settings for header/school information." Same
// school name/logo/colors header every other Family School Management
// print page shows (partials/family-school-print-header.ejs) - this
// router has no equivalent of routes/parent-family-school.js's own
// router.use() that stashes it on res.locals, so it's fetched fresh
// here off this account's own family_id.
async function familySettingsForAccount(account) {
  const member = await memberForAccount(account.id);
  return getFamilySchoolSettings(member ? member.family_id : null);
}

// A real request: "Add a button to all transcript pages that says example
// transcript" - mock four-year transcript on the real template with this
// family's own saved header, as a print preview with print/PDF icons.
async function exampleTranscriptLocals(familySettings, extra) {
  const ex = exampleTranscript(familySettings);
  return { title: 'Example Transcript', ...ex, courseLevels: TRANSCRIPT_COURSE_LEVELS, familySettings, exampleMode: true, ...extra };
}
router.get('/academics/transcripts/example/print', requirePortalPermission('view_fsm_transcripts'), async (req, res) => {
  res.render('parent-academics-transcript-print', await exampleTranscriptLocals(await familySettingsForAccount(req.portalAccount), { backHref: '/parent/academics', pdfHref: '/parent/academics/transcripts/example/download.pdf' }));
});
router.get('/academics/transcripts/example/download.pdf', requirePortalPermission('view_fsm_transcripts'), async (req, res) => {
  const pdf = await renderViewToPdf(req, 'parent-academics-transcript-print', await exampleTranscriptLocals(await familySettingsForPdf(await familySettingsForAccount(req.portalAccount)), {}));
  sendPdf(res, 'example-transcript.pdf', pdf);
});

// "Print full page view of transcript" - a dedicated full-page print
// route, same no-nav/no-chrome/window.print() shape the Diploma print
// page below already uses.
router.get('/academics/transcripts/:studentId/print', requirePortalPermission('view_fsm_transcripts'), async (req, res) => {
  const studentId = parseInt(req.params.studentId, 10);
  if (!(await requireOwnChild(req, studentId))) return res.status(404).send('Not found');
  const children = await childrenForAccount(req.portalAccount);
  const child = children.find((c) => c.id === studentId);
  res.render('parent-academics-transcript-print', {
    title: 'Transcript',
    member: child,
    builder: await transcriptBuilderForStudent(studentId),
    details: await transcriptDetailsFor(child),
    courseLevels: TRANSCRIPT_COURSE_LEVELS,
    familySettings: await familySettingsForAccount(req.portalAccount),
  });
});

// A real request: "the download should be a pdf of exactly how it
// would also look when printing" - this child's own transcript, scoped
// by requireOwnChild exactly like the Print preview above, now a PDF
// built from that same -print.ejs view.
router.get('/academics/transcripts/:studentId/download.pdf', requirePortalPermission('view_fsm_transcripts'), async (req, res) => {
  const studentId = parseInt(req.params.studentId, 10);
  if (!(await requireOwnChild(req, studentId))) return res.status(404).send('Not found');
  const children = await childrenForAccount(req.portalAccount);
  const child = children.find((c) => c.id === studentId);
  const pdf = await renderViewToPdf(req, 'parent-academics-transcript-print', {
    title: 'Transcript',
    member: child,
    builder: await transcriptBuilderForStudent(studentId),
    details: await transcriptDetailsFor(child),
    courseLevels: TRANSCRIPT_COURSE_LEVELS,
    familySettings: await familySettingsForPdf(await familySettingsForAccount(req.portalAccount)),
  });
  sendPdf(res, `${child.name.replace(/[^a-z0-9]+/gi, '-')}-transcript.pdf`, pdf);
});

// Diplomas - a real request: "Diplomas allows parents to design and print
// a diploma for their students." A parent can create/edit (never issue
// on someone else's behalf) their own child's diploma design/wording and
// print it. Main Admin used to have its own parallel issue-a-diploma
// control panel writing the same table - removed per a later real
// request ("Main admin portal, remove academics tab and features. Only
// parent portal has those pages and admin doesn't need to control them
// with any settings."), so this is the only way a diploma gets made now.
router.get('/academics/diplomas', requirePortalPermission('view_fsm_diplomas'), async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const wanted = parseInt(req.query.studentId, 10);
  const child = children.find((c) => c.id === wanted) || children[0] || null;
  res.render('parent-academics-diplomas', {
    title: 'Diplomas',
    children,
    rec: child ? { child, diploma: await diplomaForStudent(child.id) } : null,
    familySettings: await familySettingsForAccount(req.portalAccount),
    todayISO: todayISO(),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

// A real request: the diploma builder's "Update Preview" saves and shows
// the changes; its "Print" saves and opens the print page.
router.post('/academics/diplomas', requirePortalPermission('view_fsm_diplomas'), async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const studentId = parseInt(req.body.studentId, 10);
  if (!children.some((c) => c.id === studentId)) {
    return res.redirect('/parent/academics/diplomas?error=' + encodeURIComponent('Select one of your own children.'));
  }
  const fields = diplomaFieldsFromBody(req.body);
  await issueDiploma({ ...fields, studentId, issuedDate: fields.issuedDate || todayISO(), issuedByAccountId: req.portalAccount.id });
  if (req.body.next === 'print') return res.redirect(`/parent/academics/diplomas/${studentId}/print`);
  res.redirect(`/parent/academics/diplomas?studentId=${studentId}&notice=` + encodeURIComponent('Diploma saved - preview updated.') + '#diploma-preview');
});

router.get('/academics/diplomas/:studentId/print', requirePortalPermission('view_fsm_diplomas'), async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const child = children.find((c) => c.id === parseInt(req.params.studentId, 10));
  if (!child) return res.status(404).render('404', { title: 'Not Found' });
  const diploma = await diplomaForStudent(child.id);
  if (!diploma) return res.redirect('/parent/academics/diplomas?error=' + encodeURIComponent('Design a diploma for this child first.'));
  res.render('parent-academics-diploma-print', { title: 'Diploma', member: child, diploma, familySettings: await familySettingsForAccount(req.portalAccount), backHref: `/parent/academics/diplomas?studentId=${child.id}` });
});

// A real request: "the download should be a pdf of exactly how it
// would also look when printing" - this child's own diploma, scoped to
// one's own family exactly like the Print preview above, now a PDF
// built from that same -print.ejs view.
router.get('/academics/diplomas/:studentId/download.pdf', requirePortalPermission('view_fsm_diplomas'), async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const child = children.find((c) => c.id === parseInt(req.params.studentId, 10));
  if (!child) return res.status(404).render('404', { title: 'Not Found' });
  const diploma = await diplomaForStudent(child.id);
  if (!diploma) return res.redirect('/parent/academics/diplomas?error=' + encodeURIComponent('Design a diploma for this child first.'));
  const pdf = await renderViewToPdf(req, 'parent-academics-diploma-print', {
    title: 'Diploma', member: child, diploma, familySettings: await familySettingsForPdf(await familySettingsForAccount(req.portalAccount)),
  });
  sendPdf(res, `${child.name.replace(/[^a-z0-9]+/gi, '-')}-diploma.pdf`, pdf);
});

// Grade Level Awards - a real request: "Under diplomas/transcripts tab
// on all portals. Add a subpage called grade level awards." Nothing is
// saved (utils/gradeAwards.js) - the form's own fields are the award.
router.get('/academics/awards', requirePortalPermission('view_fsm_certificates'), async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  res.render('grade-awards', {
    title: 'Rewards Certificates',
    portalTitle: 'Family School Management',
    award: awardFromQuery(req.query),
    basePath: '/parent/academics/awards',
    studentNames: children.map((c) => c.name),
  });
});

router.get('/academics/awards/print', requirePortalPermission('view_fsm_certificates'), (req, res) => {
  const award = awardFromQuery(req.query);
  res.render('grade-award-print', { title: 'Rewards Certificate', award, backHref: '/parent/academics/awards?' + awardQuery(award) });
});

// Name Tags - a real request: parents should be able to print name tags
// for themselves/their own family, without the design or bulk-print-
// everyone capability (those stay Main Admin/Co-op Admin only - see
// routes/main-admin-name-tags.js's own comment on why the underlying
// template data is shared across all three). Scoped to familyForAccount
// (self + every other active member sharing this account's family_id),
// enforced server-side the same way every other parent-portal route
// re-derives its own family list rather than trusting a posted id.
// Personal name tags (utils/personalNameTags.js): the same page offers a
// "Name tag style" dropdown - "Co-op Name Tag" (the co-op's own design,
// below) or one of the themed personal tags titled with this family's
// Family School Management school name.
async function personalTagContext(account, family) {
  const settings = await familySettingsForAccount(account);
  const familyId = family.find((m) => m.family_id != null)?.family_id || null;
  const familyRow = familyId ? await db.prepare('SELECT name FROM families WHERE id = ?').get(familyId) : null;
  return { schoolName: schoolNameFor(settings, familyRow && familyRow.name), logoUrl: settings && settings.logoUrl ? settings.logoUrl : null, hasSchoolName: !!(settings && settings.school_name && settings.school_name.trim()) };
}

router.get('/name-tags', requirePortalPermission('view_parent_name_tags'), async (req, res) => {
  const family = await familyForAccount(req.portalAccount.id);
  const self = (await memberForAccount(req.portalAccount.id)) || family[0] || null;
  const context = await personalTagContext(req.portalAccount, family);
  const previews = {};
  if (self) {
    const templates = { student: await getTemplate('student'), parent: await getTemplate('parent'), admin: await getTemplate('admin') };
    const layout = templates[self.member_type] || templates.parent;
    const data = (await badgeDataForMembers([self]))[self.id];
    previews[COOP_STYLE] = { html: NameTagRenderCore.renderBadgeLayout(layout, data), bgCss: NameTagRenderCore.backgroundCss(layout.background, layout.backgroundOpacity, layout.backgroundGradient) };
    for (const t of PERSONAL_THEMES) previews[t.key] = renderPersonalTag(t.key, self, context);
  }
  res.render('parent-name-tags', {
    title: 'Name Tags',
    family,
    styles: [{ key: COOP_STYLE, label: 'Co-op Name Tag' }].concat(PERSONAL_THEMES.map((t) => ({ key: t.key, label: `${t.label} (personal)` }))),
    previews,
    schoolName: context.schoolName,
    hasSchoolName: context.hasSchoolName,
    badgeWidth: BADGE_WIDTH,
    badgeHeight: BADGE_HEIGHT,
    error: req.query.error || null,
  });
});

router.post('/name-tags/print', requirePortalPermission('view_parent_name_tags'), async (req, res) => {
  const family = await familyForAccount(req.portalAccount.id);
  const familyIds = new Set(family.map((m) => m.id));
  const memberIds = [].concat(req.body.memberIds || []).map((id) => parseInt(id, 10)).filter((id) => familyIds.has(id));
  if (memberIds.length === 0) {
    return res.redirect('/parent/name-tags?error=' + encodeURIComponent('Select at least one family member to print.'));
  }

  const members = family.filter((m) => memberIds.includes(m.id));

  // A personal themed tag instead of the co-op design (see the GET route).
  if (PERSONAL_THEME_KEYS.includes(req.body.style)) {
    const context = await personalTagContext(req.portalAccount, family);
    const tags = members.map((m) => renderPersonalTag(req.body.style, m, context));
    if (req.body.includeSchedule) {
      const pairs = (await buildCardPairs(members)).map((p, i) => ({ ...p, nameTag: tags[i] }));
      const { frontPages, backPages } = buildDuplexPages(pairs);
      return res.render('main-admin-cards-duplex-print', {
        title: 'Print Name Tags + Schedule Cards (Front & Back)',
        frontPages,
        backPages,
        badgeWidth: BADGE_WIDTH,
        badgeHeight: BADGE_HEIGHT,
        cardWidth: CARD_WIDTH,
        cardHeight: CARD_HEIGHT,
        SCHEDULE_CARD_SAFE_INSET,
        portalTitle: 'Parent Portal',
        backHref: '/parent/name-tags',
      });
    }
    return res.render('main-admin-name-tag-bulk-print', {
      title: 'Print Name Tags',
      badges: tags,
      badgeWidth: BADGE_WIDTH,
      badgeHeight: BADGE_HEIGHT,
      portalTitle: 'Parent Portal',
      backHref: '/parent/name-tags',
    });
  }

  // A real request: "Name tags allows them to print their name tag with
  // or without their schedule on the back." Reuses Main Admin's own
  // exact front/back duplex sheet (buildCardPairs/buildDuplexPages, same
  // as its own /print-duplex route) rather than inventing a second,
  // simpler schedule-back layout - it's already portal-agnostic (no nav)
  // and this is the same badge+schedule-card data every print flow here
  // already shares.
  if (req.body.includeSchedule) {
    const { frontPages, backPages } = buildDuplexPages(await buildCardPairs(members));
    return res.render('main-admin-cards-duplex-print', {
      title: 'Print Name Tags + Schedule Cards (Front & Back)',
      frontPages,
      backPages,
      badgeWidth: BADGE_WIDTH,
      badgeHeight: BADGE_HEIGHT,
      cardWidth: CARD_WIDTH,
      cardHeight: CARD_HEIGHT,
      SCHEDULE_CARD_SAFE_INSET,
      portalTitle: 'Parent Portal',
      backHref: '/parent/name-tags',
    });
  }

  const templates = { student: await getTemplate('student'), parent: await getTemplate('parent'), admin: await getTemplate('admin') };
  const dataByMember = await badgeDataForMembers(members);
  const badges = members.map((m) => {
    const layout = templates[m.member_type] || templates.student;
    return {
      html: NameTagRenderCore.renderBadgeLayout(layout, dataByMember[m.id]),
      bgCss: NameTagRenderCore.backgroundCss(layout.background, layout.backgroundOpacity, layout.backgroundGradient),
    };
  });

  // Reuses the exact same print template Main Admin's own bulk print
  // renders (views/main-admin-name-tag-bulk-print.ejs) - it's already
  // portal-agnostic (no nav, just the badge sheet + Print button), so a
  // third near-identical copy here would only add drift risk for zero
  // real difference.
  res.render('main-admin-name-tag-bulk-print', {
    title: 'Print Name Tags',
    badges,
    badgeWidth: BADGE_WIDTH,
    badgeHeight: BADGE_HEIGHT,
    portalTitle: 'Parent Portal',
    backHref: '/parent/name-tags',
  });
});

// Babysitter Directory - a real request: "should not show list of
// members students, just a directory of babysitters, button at the top
// of the page that says add/edit babysitters. Button is clicked and form
// pops up. Name selection is a drop down menu showing the parents
// students names only." One combined dialog (not one accordion form per
// child) whose Student dropdown is scoped to childrenForAccount - the
// same "never trust a member id from the request" rule this whole file
// already follows for class registration - with each child's own
// existing profile fields embedded as JSON (profileDataJson) so
// public/js/parent-babysitter-form.js can repopulate the form's fields
// on selection change without a page reload.
router.get('/babysitters', requirePortalPermission('view_parent_babysitters'), async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const profileByChildId = {};
  for (const child of children) profileByChildId[child.id] = await babysitters.profileForMember(child.id);
  const directory = await babysitters.listApprovedProfiles();
  res.render('parent-babysitters', {
    title: 'Babysitter Directory',
    children,
    profileByChildId,
    profileDataJson: jsonScriptSafe(profileByChildId),
    directory,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

router.post('/babysitters/:memberId', requirePortalPermission('view_parent_babysitters'), uploadBabysitterPhoto.single('photo'), async (req, res) => {
  const memberId = parseInt(req.params.memberId, 10);
  const children = await childrenForAccount(req.portalAccount);
  if (!children.some((c) => c.id === memberId)) {
    return res.redirect('/parent/babysitters?error=' + encodeURIComponent('You can only manage a babysitter profile for your own children.'));
  }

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
    memberId,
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
  res.redirect('/parent/babysitters?notice=' + encodeURIComponent('Submitted for Main Admin review.'));
});

// Reading Challenge - a real request: "mimic the same reading challenge
// tabs and pages for parent portal. their reading challenge will work
// across all a parents" - a SEPARATE reading challenge among parents
// themselves (not a view into their children's reading), reusing
// utils/reading.js exactly the way Student Portal's own /student/reading
// does, just keyed off the signed-in parent's own member row instead of
// a student's. leaderboard()'s memberType param scopes ranking to
// 'parent' members only, so parents compete with parents.
router.get('/reading', requirePortalPermission('view_parent_reading'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const dashboard = member ? await reading.dashboardForMember(member.id) : null;
  res.render('parent-reading', {
    title: 'Reading Challenge',
    dashboard,
    reading,
    today: new Date().toISOString().slice(0, 10),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

router.get('/achievements', requirePortalPermission('view_parent_reading'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const dashboard = member ? await reading.dashboardForMember(member.id) : null;
  res.render('parent-achievements', { title: 'Achievements', dashboard });
});

router.get('/leaderboard', requirePortalPermission('view_parent_reading'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  const readingLeaders = await reading.leaderboard(5, 'parent');
  res.render('parent-leaderboard', {
    title: 'Leaderboard',
    readingLeaders,
    memberId: member ? member.id : null,
  });
});

// A real request: "log reading time should include minutes, not just
// hours" (and the same for the goal below) - reading.addLog/setWeeklyGoal
// both still just take one decimal hours number (shared with Student
// Portal's identical reading challenge, unaffected by this Parent-Portal-
// only request), so the two fields are combined into that one decimal
// right here rather than changing either function's own signature.
router.post('/reading/log', requirePortalPermission('view_parent_reading'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/parent/reading?error=' + encodeURIComponent('No parent profile found for your account.'));
  const hours = (Number(req.body.hours) || 0) + (Number(req.body.minutes) || 0) / 60;
  const result = await reading.addLog(member.id, {
    bookTitle: req.body.book_title,
    hours,
    notes: req.body.notes,
    logDate: req.body.log_date,
  });
  if (!result.ok) return res.redirect('/parent/reading?error=' + encodeURIComponent(result.error));
  res.redirect('/parent/reading?notice=' + encodeURIComponent(`Logged! You earned ${result.points} points.`));
});

router.post('/reading/goal', requirePortalPermission('view_parent_reading'), async (req, res) => {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/parent/reading?error=' + encodeURIComponent('No parent profile found for your account.'));
  const hours = (Number(req.body.weekly_goal_hours) || 0) + (Number(req.body.weekly_goal_minutes) || 0) / 60;
  const result = await reading.setWeeklyGoal(member.id, hours);
  if (!result.ok) return res.redirect('/parent/reading?error=' + encodeURIComponent(result.error));
  res.redirect('/parent/reading?notice=' + encodeURIComponent(`Weekly goal updated to ${result.hours} hours.`));
});

// A real request: "This will also be a quick links on parent portal" -
// a read-only view of whichever fiscal-year calendar Main Admin built
// (routes/main-admin-annual-calendar.js). No click-to-color here, just
// the same 12-month grid + key legend a parent can look at.
// A later real request: "Parent portal should have view only annual
// calendar from main admin portal dropdown to choose the fiscal year
// calendar" - its own tab now, and the dropdown lists only the years
// Main Admin has a calendar for, labelled the same way (2026-2027),
// opening on the current school year when there is one.
async function loadParentAnnualCalendar(req) {
  // Only years with at least one marked date - Main Admin's page quietly
  // creates an empty calendar for any year it merely opens.
  const calendarYearIds = new Set(
    (await db.prepare('SELECT DISTINCT c.fiscal_year_id FROM annual_calendars c JOIN annual_calendar_days d ON d.calendar_id = c.id').all()).map((r) => r.fiscal_year_id)
  );
  const fiscalYears = (await annualCalendar.listFiscalYears())
    .filter((fy) => calendarYearIds.has(fy.id))
    .map((fy) => ({ ...fy, label: annualCalendar.fiscalYearSchoolYearLabel(fy) }));
  const currentStart = `${annualCalendar.currentSchoolYearStartYear()}-08-01`;
  const currentFy = fiscalYears.find((fy) => fy.start_date === currentStart);
  const requestedId = req.query.fiscalYearId ? parseInt(req.query.fiscalYearId, 10) : null;
  const selectedFiscalYearId = fiscalYears.some((fy) => fy.id === requestedId) ? requestedId : currentFy ? currentFy.id : fiscalYears[0] ? fiscalYears[0].id : null;
  const selectedFiscalYear = fiscalYears.find((fy) => fy.id === selectedFiscalYearId) || null;
  const calendar = selectedFiscalYear ? await annualCalendar.calendarForFiscalYear(selectedFiscalYear.id) : null;
  const keys = calendar ? await annualCalendar.keysForCalendar(calendar.id) : [];
  const keyByDate = calendar ? await annualCalendar.keyByDateForCalendar(calendar.id) : {};
  const months = selectedFiscalYear ? annualCalendar.monthsForFiscalYear(selectedFiscalYear, keyByDate) : [];
  return {
    MONTH_NAMES: annualCalendar.MONTH_NAMES,
    fiscalYears,
    selectedFiscalYearId,
    selectedFiscalYear,
    schoolYearLabel: selectedFiscalYear ? selectedFiscalYear.label : '',
    calendar,
    keys,
    months,
  };
}

router.get('/annual-calendar', requirePortalPermission('view_parent_annual_calendar'), async (req, res) => {
  res.render('parent-annual-calendar', { title: 'Annual Calendar', ...(await loadParentAnnualCalendar(req)) });
});

// A real request: "Parent portal annual calendar add a pdf and print
// icon." The same one-page print layout Main Admin's own Print/PDF use.
router.get('/annual-calendar/print', requirePortalPermission('view_parent_annual_calendar'), async (req, res) => {
  res.render('main-admin-annual-calendar-print', { title: 'Annual Calendar', navPortalTitle: 'Parent Portal', ...(await loadParentAnnualCalendar(req)) });
});

router.get('/annual-calendar/download.pdf', requirePortalPermission('view_parent_annual_calendar'), async (req, res) => {
  const data = await loadParentAnnualCalendar(req);
  const pdf = await renderViewToPdf(req, 'main-admin-annual-calendar-print', { title: 'Annual Calendar', navPortalTitle: 'Parent Portal', ...data });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="annual-calendar${data.schoolYearLabel ? '-' + data.schoolYearLabel : ''}.pdf"`);
  res.send(pdf);
});

// Game invites per child. A real request had Student Portal games show
// other students online and let them invite each other to play (see
// utils/gameLobby.js); the site owner chose "students can hide
// themselves, and parents can turn it off for a child". Turning it off
// here hides the child from the online list and stops them sending or
// getting invites, and the child can't turn it back on.
router.get('/game-invites', async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const rows = [];
  for (const child of children) {
    const settings = await gameLobby.settingsForMember(child.id);
    rows.push({ id: child.id, name: child.name, allowed: !settings.parentBlocked, hidden: settings.studentHidden });
  }
  res.render('parent-game-invites', { title: 'Game Invites', children: rows, saved: req.query.saved === '1' });
});

router.post('/game-invites', async (req, res) => {
  const children = await childrenForAccount(req.portalAccount);
  const allowed = new Set([].concat(req.body.allowed || []).map(String));
  for (const child of children) {
    await gameLobby.setParentBlocked(child.id, !allowed.has(String(child.id)));
  }
  res.redirect('/parent/game-invites?saved=1');
});

module.exports = router;
