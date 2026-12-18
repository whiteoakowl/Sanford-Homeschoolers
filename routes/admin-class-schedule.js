const express = require('express');
const router = express.Router();

// A real request: "Be able to simply view anything from an archived
// semester." A class in an archived semester (Settings > Semesters) is
// view-only: any change to it - its details, staff, roster, lessons,
// content, chat, substitute plans - is refused here, before the route
// runs. Duplicating it (into an active semester) is still allowed.
const ARCHIVED_CLASS_MESSAGE = 'This class is in an archived semester, so it is view-only. Unarchive the semester (Settings > Semesters) to make changes.';
const ARCHIVED_ONLY_CLASS_MESSAGE = 'This class is archived, so it is view-only. Unarchive it (Class Schedules > Archived Classes) to make changes.';
async function archivedClassMessage(classId) {
  const row = await db.prepare('SELECT archived_at FROM classes WHERE id = ?').get(classId);
  return row && row.archived_at ? ARCHIVED_ONLY_CLASS_MESSAGE : ARCHIVED_CLASS_MESSAGE;
}
async function classIdForArchiveCheck(kind, id) {
  if (kind === 'classes') return id;
  if (kind === 'assignments') {
    const row = await db.prepare('SELECT class_id FROM class_assignments WHERE id = ?').get(id);
    return row ? row.class_id : null;
  }
  const row = await db.prepare('SELECT ca.class_id FROM lesson_content_items i JOIN class_assignments ca ON ca.id = i.assignment_id WHERE i.id = ?').get(id);
  return row ? row.class_id : null;
}

// A real request: "Have the option to choose if a class is a class or
// club" - Club counts toward Co-op Class Settings' "Clubs" signup limit.
async function setClassKind(classId, kind) {
  await db.prepare('UPDATE classes SET class_kind = ? WHERE id = ?').run(kind === 'club' ? 'club' : 'class', classId);
}

router.post(/^\/class-schedule\/(classes|assignments|content)\/(\d+)(\/.*)?$/, async (req, res, next) => {
  const [kind, id, rest] = [req.params[0], parseInt(req.params[1], 10), req.params[2] || ''];
  if (kind === 'classes' && (rest === '/duplicate' || rest === '/unarchive')) return next();
  const classId = await classIdForArchiveCheck(kind, id);
  if (!classId || !(await isClassArchived(classId))) return next();
  const wantsJson = (req.headers.accept && req.headers.accept.includes('application/json')) || req.get('X-Requested-With') === 'fetch';
  const message = await archivedClassMessage(classId);
  if (wantsJson) return res.status(409).json({ ok: false, error: message });
  res.redirect(`/admin/class-schedule/classes/${classId}/manage?error=` + encodeURIComponent(message));
});
const multer = require('../utils/stagedMulter');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const requireAdmin = require('../middleware/requireAdmin');
const requireFullAdmin = require('../middleware/requireFullAdmin');
const { colorKeyEntries, saveColorKey } = require('../utils/classColorKey');
const { memberForAccount } = require('../utils/portalAuth');
const { ageFromBirthday, formatFriendlyTimestamp, formatDateNumeric, formatDateLabel, isValidISODate, formatClockTime } = require('../utils/dates');
const { qsSemester, comboSemesterId } = require('../utils/scheduleComboLinks');
const { getActiveKioskSemesterId } = require('../utils/kioskSettings');
const {
  assignmentsForClass,
  getAssignment,
  createAssignment,
  updateAssignment,
  deleteAssignment,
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
  completionStatsForAssignments,
  createQuizQuestion,
  deleteQuizQuestion,
  pendingReviewAnswers,
  scoreAnswer,
  submissionsForContentItem,
  gradeAssignmentSubmission,
} = require('../utils/academics');
const { primaryParentsFor } = require('../utils/scheduleCardData');
const { paginate, parsePage, parsePageSize, DEFAULT_PAGE_SIZE } = require('../utils/pagination');
// A real request: "after charge per add a dropdown choice for account
// category" - reuses Events' own admin-managed accounting category list
// (utils/events.js) rather than standing up a second, parallel list.
const { listAccountingCategories } = require('../utils/events');
const { adminRemoveStudentFromClass, waitlistForClass, adminPromoteWaitlisted } = require('../utils/classRegistration');
const { renderViewToPdf } = require('../utils/pdfRender');
const { toCsvRow, sendCsv, buildTemplateWorkbook, readRowsFromFile } = require('../utils/spreadsheet');
const { spreadsheetFileFilter, imageFileFilter, lessonAttachmentFileFilter } = require('../utils/uploads');
const { createStorageClient, uploadFile, deleteFile, generateKey } = require('../utils/storage');
const { sanitizePostBody } = require('../utils/sanitizeHtml');
const { mountSubstitutePlanRoutes } = require('./substitutePlanRoutes');
const { buildRosterGridData, rosterDates } = require('../utils/rosterGrid');
const {
  CLASS_DAY_LABELS_FULL,
  CLASS_DAYS,
  ensureDayRoster,
  isClassArchived,
  setClassesArchived,
  listArchivedClasses,
  classGlobalSettings,
  saveColumnOrder,
  HOUR_POSITIONS,
  COLOR_PALETTE,
  GRADE_LEVELS,
  AGE_OPTIONS,
  ageGroupList,
  listActiveClassDays,
  hoursForClass,
  saveHourLabels,
  syncMemberSchedulesForDay,
  syncDayMemberRosters,
  gridForDay,
  roomGridForDay,
  renameRoom,
  saveRoomOrder,
  saveRoomsForGrid,
  declaredRoomsForGrid,
  UNASSIGNED_ROOM,
  roomsForDay,
  listClassSchedules,
  semesterScheduleVisibility,
  createClassSchedule,
  updateClassSchedule,
  getClass,
  createClass,
  colorForClassName,
  updateClass,
  bulkUpdateClasses,
  setClassImage,
  classImageUrl,
  CLASS_IMAGES_BUCKET,
  setClassSemester,
  listSemesters,
  listScheduleCombos,
  updateClassSlots,
  deleteClass,
  setEnrollment,
  addStaff,
  removeStaff,
  activeStudents,
  activeMembersForStaff,
  isValidClassDay,
  requireClassDay,
  parseClassDayValue,
} = require('../utils/classSchedule');
const { classSectionIds } = require('../utils/sections');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 }, fileFilter: spreadsheetFileFilter });

// A real request: "sql editor copy paste should be for event photo,
// class photo and shop photo" - a class's own optional photo, same
// public-bucket-or-local-disk shape as routes/admin-events.js's own
// EVENT_IMAGES_BUCKET (shown to parents browsing classes, not gated
// behind a login). CLASS_IMAGES_BUCKET/classImageUrl live in utils/
// classSchedule.js (not local to this file the way events' own are),
// since every portal's own "view a class" fragment needs to resolve the
// same photo URL, not just this admin-only save route.
const CLASS_IMAGE_DIR = path.join(__dirname, '..', 'public', 'uploads', 'classes');
if (!createStorageClient() && !fs.existsSync(CLASS_IMAGE_DIR)) {
  try {
    fs.mkdirSync(CLASS_IMAGE_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${CLASS_IMAGE_DIR}:`, err.message);
  }
}

const MAX_CLASS_IMAGE_BYTES = 5 * 1024 * 1024;
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_CLASS_IMAGE_BYTES }, fileFilter: imageFileFilter });

async function saveClassImage(file, existingKey) {
  const client = createStorageClient();
  let key;
  if (client) {
    key = await uploadFile(client, CLASS_IMAGES_BUCKET, file.buffer, file.originalname, file.mimetype);
  } else {
    key = generateKey(file.originalname);
    fs.writeFileSync(path.join(CLASS_IMAGE_DIR, key), file.buffer);
  }
  if (existingKey) {
    if (client) await deleteFile(client, CLASS_IMAGES_BUCKET, existingKey);
    else {
      const oldPath = path.join(CLASS_IMAGE_DIR, existingKey);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
  }
  return key;
}

// A real request: "on class rosters each student member line should have
// registration date/time, birthday, grade, allergy symbol, mail icon
// button to email, and phone number, parent name." Students rarely have
// their own email/phone on file, so "parent name"/"phone"/"mail icon" all
// mean the family's primary parent - same primaryParentsFor lookup
// Schedule Cards already use for their own "Primary Parent Phone" line
// (utils/scheduleCardData.js), batched once per roster rather than once
// per student.
async function enrichRosterStudents(students) {
  const parentsByStudentId = await primaryParentsFor(students);
  return students.map((s) => {
    const parent = parentsByStudentId[s.id] || null;
    return {
      ...s,
      age: ageFromBirthday(s.birthday),
      birthdayLabel: s.birthday ? formatDateNumeric(s.birthday) : null,
      enrolledAtLabel: s.enrolled_at ? formatFriendlyTimestamp(s.enrolled_at) : null,
      parentName: parent ? parent.name : null,
      parentPhone: parent ? parent.phone : null,
      parentEmail: parent ? parent.email : null,
    };
  });
}

// The class registration-rules fields (who can register, teacher/
// assistant seat caps, min enrollment, cancel/refund policy, pricing) -
// shared between the Create and Edit class forms/routes below, since
// both post the exact same field set. A checkbox absent from req.body
// means "unchecked", which is why allow_parent_register/allow_teacher_
// register/allow_cancel (default-on) are read as `!== 'off'` (a hidden
// companion input carries 'off' when the visible checkbox is unchecked -
// see the view's own comment) while allow_student_register/auto_refund_
// on_cancel (default-off) are read as plain presence checks.
//
// A real request moved allowParentRegister/allowTeacherRegister/
// allowStudentRegister/allowCancel/autoRefundOnCancel (and
// registrationOpen, read separately below) OFF the Create/Edit Class
// forms onto their own Schedules > Settings tab - the Create route below
// still relies on this function's defaults (a brand new class with none
// of those inputs on its form correctly falls back to the same defaults
// the old checked/unchecked markup used to bake in), but the Edit route
// now overrides every one of those 6 with the class's own EXISTING value
// afterward, since its own form no longer submits them at all (see that
// route's own comment).
// A class's own # of Teachers/Assistants Needed is a real cap - unlike
// a blank field (no cap), an admin typing 0 means "block all sign-ups
// for this role" and must survive as a literal 0, not get coerced back
// to null downstream (see utils/classSchedule.js's own comment on why
// `??` replaced `||` there). A malformed value (never possible through
// the number input's own browser validation, but not guaranteed from a
// raw POST) still falls back to null here rather than storing NaN.
function slotCount(raw) {
  if (!raw) return null;
  const n = parseInt(raw, 10);
  return Number.isNaN(n) ? null : n;
}

function registrationFieldsFromBody(body) {
  return {
    allowParentRegister: body.allowParentRegister !== 'off',
    allowTeacherRegister: body.allowTeacherRegister !== 'off',
    allowStudentRegister: body.allowStudentRegister === '1',
    teacherSlots: slotCount(body.teacherSlots),
    assistantSlots: slotCount(body.assistantSlots),
    minCapacity: body.minCapacity ? parseInt(body.minCapacity, 10) : null,
    allowCancel: body.allowCancel !== 'off',
    autoRefundOnCancel: body.autoRefundOnCancel === '1',
    priceCents: body.priceDollars ? Math.round(parseFloat(body.priceDollars) * 100) : null,
    pricePer: body.pricePer === 'students_and_staff' ? 'students_and_staff' : 'students',
  };
}

// Replaces a class's section restriction wholesale with whatever's
// checked on the form - empty means unrestricted (see utils/sections.js's
// own comment on that convention), same "delete-all-then-insert-
// selected" shape as role_permissions elsewhere in this app.
async function saveClassSections(classId, body) {
  const sectionIds = [].concat(body.sectionIds || []).map((v) => parseInt(v, 10)).filter(Boolean);
  await db.prepare('DELETE FROM class_sections WHERE class_id = ?').run(classId);
  for (const sectionId of sectionIds) {
    await db.prepare('INSERT INTO class_sections (class_id, section_id) VALUES (?, ?)').run(classId, sectionId);
  }
}

router.get('/class-schedule', requireAdmin, async (req, res) => {
  const activeDays = await listActiveClassDays();
  res.redirect(`/admin/class-schedule/${activeDays[0] || 'monday'}`);
});

// Registered before the /:day route below - otherwise Express's param
// route would swallow this exact-path request too (":day" matches any
// single path segment, including "import-template.xlsx").
router.get('/class-schedule/import-template.xlsx', requireFullAdmin, (req, res) => {
  const buffer = buildTemplateWorkbook(
    [
      'Day', 'Hour', 'Class Name', 'Room', 'Grade',
      'Class Start Time', 'Class End Time', 'Class Description',
      'Teacher', '2nd Teacher', 'Assistant 1', 'Assistant 2', 'Assistant 3',
    ],
    [
      ['Monday', '1', 'Art Adventures', 'Room 3', '1st', '9:00 AM', '9:45 AM', 'Painting and drawing projects', 'Jane Smith', '', 'John Doe', '', ''],
      ['Monday', '2', 'Middle School Science', 'Room 8', '6th', '10:00 AM', '10:45 AM', '', 'Pat Rivera', '', '', '', ''],
      ['Wednesday', '1', 'PE', 'Gym', '', '', '', '', '', '', '', '', ''],
    ]
  );
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="class-schedule-import-template.xlsx"');
  res.send(buffer);
});

// Same reason as import-template.xlsx above - registered before the
// /:day route so "quiz-review" isn't swallowed as a day value. Every
// short_answer quiz answer, across every class, still waiting on a
// teacher/admin's score.
router.get('/class-schedule/quiz-review', requireFullAdmin, async (req, res) => {
  const pending = await pendingReviewAnswers();
  res.render('admin-quiz-review', { title: 'Quiz Review', pending, notice: req.query.notice || null });
});

// A real request: "Add archived classes button on the class schedules
// page. When you click it you can see a list of all archived classes and
// filter to filter by semester/day/year and an unarchive button next to
// each class." Registered before the /:day route below for the same
// reason as quiz-review above. Each class opens its own class page
// (view-only while archived) - its Details, Staff & Roster, Lessons,
// Attendance, Grades and Chat are all kept there as the archive.
// A real request: "Be able to create a color key on the class schedule
// page" - one label per class color (utils/classColorKey.js). Returns
// to the grid it was saved from.
router.post('/class-schedule/color-key', requireFullAdmin, async (req, res) => {
  await saveColorKey(COLOR_PALETTE, req.body);
  const back = typeof req.body.back === 'string' && req.body.back.startsWith('/admin/schedule') ? req.body.back : '/admin/schedule';
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'notice=' + encodeURIComponent('Color key saved.'));
});

router.get('/class-schedule/archived', requireFullAdmin, async (req, res) => {
  const all = await listArchivedClasses();
  const semesters = [...new Map(all.filter((c) => c.semester_id != null).map((c) => [c.semester_id, c.semesterTitle])).entries()]
    .map(([id, title]) => ({ id, title }));
  const days = CLASS_DAYS.filter((d) => all.some((c) => c.day === d));
  const years = [...new Set(all.map((c) => c.year).filter(Boolean))].sort().reverse();
  const filters = {
    semesterId: req.query.semesterId || '',
    day: isValidClassDay(req.query.day) ? req.query.day : '',
    year: /^\d{4}$/.test(req.query.year || '') ? req.query.year : '',
  };
  const classes = all
    .filter((c) => !filters.semesterId || (filters.semesterId === 'none' ? c.semester_id == null : String(c.semester_id) === filters.semesterId))
    .filter((c) => !filters.day || c.day === filters.day)
    .filter((c) => !filters.year || c.year === filters.year)
    .map((c) => ({ ...c, archivedAtLabel: c.archived_at ? formatFriendlyTimestamp(c.archived_at) : '', dayLabel: CLASS_DAY_LABELS_FULL[c.day] || c.day }));
  res.render('admin-class-schedule-archived', {
    title: 'Archived Classes',
    classes,
    totalCount: all.length,
    semesters,
    hasNoSemester: all.some((c) => c.semester_id == null),
    days,
    dayLabels: CLASS_DAY_LABELS_FULL,
    years,
    filters,
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

// Archive one class (its own Archive button) or the classes picked in
// Bulk Edit. Nothing is deleted - see setClassesArchived.
router.post('/class-schedule/classes/:id/archive', requireFullAdmin, async (req, res) => {
  const cls = await getClass(parseInt(req.params.id, 10));
  if (!cls) return res.status(404).send('Not found');
  await setClassesArchived([cls.id], true);
  res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}&notice=` + encodeURIComponent(`Archived "${cls.class_name}". It's hidden from every portal - find it under Archived Classes.`));
});

router.post('/class-schedule/classes/bulk-archive', requireFullAdmin, async (req, res) => {
  const day = isValidClassDay(req.body.day) ? req.body.day : 'monday';
  const gridSemesterId = req.body.gridSemesterId || 'none';
  const ids = String(req.body.classIds || '').split(',').map((v) => parseInt(v, 10)).filter(Boolean);
  const back = `/admin/schedule?tab=${day}&semesterId=${encodeURIComponent(gridSemesterId)}&`;
  if (ids.length === 0) return res.redirect(back + 'error=' + encodeURIComponent('No classes were selected.'));
  const count = await setClassesArchived(ids, true);
  res.redirect(back + 'notice=' + encodeURIComponent(`Archived ${count} class${count === 1 ? '' : 'es'}. Find ${count === 1 ? 'it' : 'them'} under Archived Classes.`));
});

router.post('/class-schedule/classes/:id/unarchive', requireFullAdmin, async (req, res) => {
  const cls = await getClass(parseInt(req.params.id, 10));
  if (!cls) return res.status(404).send('Not found');
  await setClassesArchived([cls.id], false);
  const back = req.body.back === 'class' ? `/admin/class-schedule/classes/${cls.id}/manage?` : '/admin/class-schedule/archived?';
  res.redirect(back + 'notice=' + encodeURIComponent(`Unarchived "${cls.class_name}". It shows on every portal again.`));
});

// This used to be its own standalone page (views/admin-class-schedule.ejs,
// now deleted) - a second, near-identical rendering of the exact same day
// grid partials/class-schedule-grid.ejs shows on the *real* Class
// Schedules tab (/admin/schedule?tab=monday|wednesday, routes/
// admin-schedule.js), minus that page's Class/Member Schedules tab bar
// and its Monday/Wednesday pill toggle - just a bare Day
// <select>. Nothing ever linked to this route directly, but every
// create/edit/delete/import action elsewhere in this file redirects back
// to it (`/admin/class-schedule/${day}...`), which meant every single one
// of those actions bounced the admin onto the tab-less, toggle-less
// duplicate page instead of back to where they started. Simplest fix:
// keep this route as the thing every one of those redirects already
// targets (so none of them need to change), but have it immediately
// redirect again to the real tabbed page - carrying every existing query
// param (date/error/notice) through unchanged.
router.get('/class-schedule/:day', requireAdmin, requireClassDay, (req, res) => {
  const params = new URLSearchParams(req.query);
  params.set('tab', req.params.day);
  res.redirect(`/admin/schedule?${params.toString()}`);
});

// A real request: "add/edit class schedule grid button on the class
// schedule page. When you click this button it opens a pop up to allow
// you to create a new schedule grid, choose a semester/day, choose
// column titles and row titles" - replaces the old plain "Edit" dialog
// (hour labels + room renames only, always the shared day-only grid).
// Now also: picks which semester this save applies to (own copy of the
// 4 hour rows + its own declared Rooms list, falling back to the shared
// ones until customized - see utils/classSchedule.js's own hoursForDay/
// saveRoomsForGrid), and sets that day+semester's own class_schedules
// Start/End Date, folding in what the retired Day Settings tab used to
// manage separately - creating that combo's own catalog row if this is
// the first time it's been saved for.
router.post('/class-schedule/:day/edit', requireFullAdmin, requireClassDay, async (req, res) => {
  const day = req.params.day;
  const semesterId = req.body.semesterId ? parseInt(req.body.semesterId, 10) : null;
  const labels = [].concat(req.body.labels || []);
  const startTimes = [].concat(req.body.startTimes || []);
  const endTimes = [].concat(req.body.endTimes || []);
  await saveHourLabels(day, labels, startTimes, endTimes, semesterId);

  const oldNames = [].concat(req.body.oldNames || []);
  const newNames = [].concat(req.body.newNames || []);
  let renamed = 0;
  for (let i = 0; i < oldNames.length; i++) {
    const oldName = oldNames[i];
    const newName = (newNames[i] || '').trim();
    if (oldName && newName && newName !== oldName) {
      await renameRoom(day, oldName, newName);
      renamed++;
    }
  }
  await saveRoomsForGrid(day, semesterId, newNames);

  const startDate = isValidISODate(req.body.startDate) ? req.body.startDate : null;
  const endDate = isValidISODate(req.body.endDate) ? req.body.endDate : null;
  // Viewable to members/public moved to each semester's own settings (a
  // real request: "Show schedule on public side of the website should be
  // under each semester setting...") - this popup leaves both alone, and a
  // day it creates takes its semester's setting.
  const allSchedules = await listClassSchedules();
  const existingCombo = allSchedules.find((cs) => cs.day_of_week === day && cs.semester_id === semesterId);
  if (existingCombo) {
    await updateClassSchedule(existingCombo.id, { title: existingCombo.title, dayOfWeek: day, semesterId, startDate, endDate });
  } else if (semesterId == null) {
    // A real bug report: "Spring Monday should not be in the dropdown. It
    // has been deleted under semesters." Saving this popup from a
    // semester's grid for a day that semester no longer has used to
    // re-create that semester's day here. A semester's days are added and
    // removed only under Settings > Semesters now.
    const semester = semesterId ? (await listSemesters()).find((s) => s.id === semesterId) : null;
    const title = semester ? `${semester.title} - ${CLASS_DAY_LABELS_FULL[day]}` : CLASS_DAY_LABELS_FULL[day];
    const visibility = semesterId ? semesterScheduleVisibility(semesterId, allSchedules) : {};
    await createClassSchedule({ title, dayOfWeek: day, semesterId, startDate, endDate, ...visibility });
  }

  // Every schedule row (class or floater) that falls back to the hour's
  // shared label for its displayed time, or carries a class's room, needs
  // to pick up both the hour-label and room renames above - run last so it
  // reads the already-renamed rooms, not the stale pre-rename ones.
  await syncMemberSchedulesForDay(day);

  res.redirect(
    `/admin/schedule?tab=${day}&semesterId=${qsSemester(semesterId)}&notice=` +
      encodeURIComponent(`Class Schedule Grid updated${renamed ? ` and ${renamed} room(s) renamed` : ''}.`)
  );
});

// Saves a custom drag-reordered room row order for the grid - see
// getRoomOrder/saveRoomOrder in utils/classSchedule.js. Called via fetch
// from public/js/room-row-reorder.js right after a drag ends, not a full
// form submit, so reordering stays a single smooth interaction instead of
// a page reload.
// A real request: "Be able to move columns like we do rows." Saves the
// grid's column (hour) display order for this semester+day
// (utils/classSchedule.js's saveColumnOrder) - display only, so each
// column keeps its own hour, times and classes.
router.post('/class-schedule/:day/columns/reorder', requireFullAdmin, requireClassDay, async (req, res) => {
  const semesterId = req.body.semesterId ? parseInt(req.body.semesterId, 10) || null : null;
  const positions = [].concat(req.body.positions || []).map((n) => parseInt(n, 10)).filter((n) => n > 0);
  await saveColumnOrder(req.params.day, semesterId, positions);
  res.json({ ok: true });
});

router.post('/class-schedule/:day/rooms/reorder', requireFullAdmin, requireClassDay, async (req, res) => {
  const day = req.params.day;
  const rooms = [].concat(req.body.rooms || []).map((r) => String(r));
  await saveRoomOrder(day, rooms);
  // A real bug report: "Im not able to move the class schedule rows up
  // and down like I use to." Once a semester+day has its own declared
  // Rooms list (the Add/Edit Class Schedule Grid popup), roomGridForDay
  // uses that list's order outright and ignores the day-level order
  // above - so the drag must reorder the declared list too or it snaps
  // back on reload. Declared rooms missing from the dragged list are kept
  // (appended), never dropped.
  const semesterId = req.body.semesterId ? parseInt(req.body.semesterId, 10) || null : null;
  const declared = await declaredRoomsForGrid(day, semesterId);
  if (declared.length > 0) {
    const dragged = rooms.filter((r) => r !== UNASSIGNED_ROOM);
    const missing = declared.map((r) => r.name).filter((n) => !dragged.includes(n));
    await saveRoomsForGrid(day, semesterId, [...dragged, ...missing]);
  }
  res.json({ ok: true });
});

// Day-agnostic: the Create New Class form itself has a Class Day field
// (matching the reference design) rather than being locked to whichever
// day page the dialog was opened from, so this reads day from the body
// instead of a route param. Falls back to the day-scoped page on error so
// the admin lands back where they started.
router.post('/class-schedule/classes/new', requireFullAdmin, async (req, res) => {
  const day = isValidClassDay(req.body.day) ? req.body.day : null;
  const className = (req.body.className || '').trim();
  const hourPosition = parseInt(req.body.hourPosition, 10);
  // A real bug report: "When duplicating classes, editing a class, etc
  // it should stay on that semester. It keeps falling back to fall
  // semesters." This dialog has no Semester field of its own (a brand
  // new class always starts untagged), but gridSemesterId (the Create
  // New Class dialog's own hidden field, class-schedule-grid.ejs) echoes
  // back whichever semester's grid the admin had open when they clicked
  // Add Class - carried through on the redirect below so Save lands back
  // there instead of routes/admin-schedule.js's own resolveSemesterId
  // falling back to Settings > Kiosk's active semester.
  const gridSemesterId = req.body.gridSemesterId || 'none';
  if (!day || !className || !HOUR_POSITIONS.includes(hourPosition)) {
    return res.redirect(`/admin/class-schedule/${day || 'monday'}?semesterId=${gridSemesterId}&error=` + encodeURIComponent('Class day, name, and hour are required.'));
  }
  const id = await createClass({
    day,
    hourPosition,
    className,
    room: req.body.room === '__other' ? (req.body.roomOther || '').trim() : (req.body.room || '').trim(),
    ageGroup: [].concat(req.body.ageGroup || []).join(', '),
    numericAges: [].concat(req.body.numericAges || []).join(', '),
    color: req.body.color || null,
    startTime: (req.body.startTime || '').trim(),
    endTime: (req.body.endTime || '').trim(),
    capacity: req.body.capacity ? parseInt(req.body.capacity, 10) : null,
    // A real bug report: a parent couldn't self-signup to teach/assist a
    // brand new class no matter what Registration Schedule said, because
    // registrationOpen was moved off this Create Class form onto the
    // Edit dialog's own "Close Registration" checkbox (admin-class-
    // schedule-manage.ejs) - same move registrationFieldsFromBody's own
    // comment above describes for allowParentRegister/allowTeacherRegister
    // - but unlike those two, this field read req.body.registrationOpen
    // === '1' with no absent-field default, so every brand new class
    // silently landed registration_open = false (closed) with no way to
    // open it from this form at all. Defaults to open, same as every
    // other field this form no longer submits.
    registrationOpen: req.body.registrationOpen === undefined ? true : req.body.registrationOpen === '1',
    description: sanitizePostBody(req.body.description || ''),
    ...registrationFieldsFromBody(req.body),
    // A real request: "When creating a class it should ask for sections.
    // It should include semester and lock by age or grade selections."
    // Semester: the dialog's own picker ('none' = no semester); a form
    // without it keeps the old newest-semester default. A checked lock
    // box posts '1' after its hidden '0' (last value wins).
    ...(req.body.semesterId !== undefined ? { semesterId: req.body.semesterId === 'none' ? null : parseInt(req.body.semesterId, 10) || null } : {}),
    ...(req.body.lockByGrade !== undefined ? { lockByGrade: [].concat(req.body.lockByGrade).pop() === '1' } : {}),
    ...(req.body.lockByAge !== undefined ? { lockByAge: [].concat(req.body.lockByAge).pop() === '1' } : {}),
  });

  if (req.body.classKind !== undefined) await setClassKind(id, req.body.classKind);
  const teacherId = parseInt(req.body.teacherId, 10);
  if (teacherId) await addStaff(id, teacherId, 'teacher');
  const assistantIds = [].concat(req.body.assistantIds || [])
    .map((v) => parseInt(v, 10))
    .filter(Boolean);
  for (const assistantId of assistantIds) await addStaff(id, assistantId, 'assistant');
  await saveClassSections(id, req.body);

  // Land back on the day's schedule grid (where the dialog was opened
  // from) instead of jumping to the class's own Manage page - the dialog
  // just closes and the newly created class shows up on the grid.
  // Land on the semester the class was created in (its own picker).
  const landSemester = req.body.semesterId !== undefined ? (req.body.semesterId === 'none' ? 'none' : String(parseInt(req.body.semesterId, 10) || 'none')) : gridSemesterId;
  res.redirect(`/admin/class-schedule/${day}?semesterId=${landSemester}&notice=` + encodeURIComponent(`"${className}" created.`));
});

// Powers the "View" button's dialog on the day grid - fetched as an HTML
// fragment (no <html>/<body>) and injected into a shared dialog, so
// viewing/editing a class never leaves the grid page. Starts view-only;
// the fragment's own "Edit Class" button unlocks the form client-side.
// Edit Class's Room dropdown: the rooms named for this class's day and
// semester (Edit Schedule Grids, plus rooms other classes already use),
// with the class's own current room kept even if it isn't one of them.
async function roomOptionsForClass(cls) {
  const rooms = (await roomsForDay(cls.day, cls.semester_id != null ? cls.semester_id : null)).filter((r) => r !== UNASSIGNED_ROOM);
  if (cls.room && !rooms.includes(cls.room)) rooms.push(cls.room);
  return rooms;
}

router.get('/class-schedule/classes/:id/view-fragment', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');

  const enrolledIds = cls.students.map((s) => s.id);
  const staffIds = cls.staff.map((s) => s.id);

  res.render('class-schedule-view-fragment', {
    cls,
    hours: await hoursForClass(cls),
    roomOptions: await roomOptionsForClass(cls),
    gradeLevels: GRADE_LEVELS,
    ageOptions: AGE_OPTIONS,
    colorPalette: COLOR_PALETTE,
    selectedGrades: ageGroupList(cls.age_group),
    selectedAges: ageGroupList(cls.numeric_ages),
    availableStudents: (await activeStudents()).filter((s) => !enrolledIds.includes(s.id)),
    enrolledStudents: await enrichRosterStudents(cls.students),
    availableStaff: (await activeMembersForStaff()).filter((p) => !staffIds.includes(p.id)),
    sections: await db.prepare('SELECT * FROM sections ORDER BY name').all(),
    selectedSectionIds: await classSectionIds(id),
    classImageUrl: classImageUrl(cls.image_key),
  });
});

// 'attendance' - a real request: "Add an attendance tab to the classes...
// it will show the attendance grid. Be able to manually check attendance
// and check in and out buttons."
const CLASS_MANAGE_TABS = ['details', 'staffRoster', 'assignments', 'attendance', 'grades', 'chat'];

// Kept as a standalone page too (direct-link/bookmark friendly), even
// though the grid's own class card now links straight here instead of
// opening the popup fragment. A real request: "when you click a classes
// it should take you to the classes full settings page with tabs for all
// of that classes features. Admin and teachers can change classes
// information or upload assignments, grades etc." - Co-op Teacher Portal
// already lets a teacher manage their own classes' assignments/grades
// (routes/teacher-portal.js's own /classes/:id, /assignments/:id); this
// adds the equivalent Assignments/Grades tabs here so an admin has the
// same reach over EVERY class, not just Class Details/Staff/Roster.
router.get('/class-schedule/classes/:id/manage', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');

  const activeTab = CLASS_MANAGE_TABS.includes(req.query.tab) ? req.query.tab : 'details';
  const enrolledIds = cls.students.map((s) => s.id);
  const staffIds = cls.staff.map((s) => s.id);

  let assignments = [];
  if (activeTab === 'assignments' || activeTab === 'grades') {
    const rawAssignments = await assignmentsForClass(id);
    // A real request: "On lesson list show percentage of how many people
    // in the class completed the assignments" - see
    // completionStatsForAssignments' own comment for what "completed"
    // means here (every quiz in the lesson has that student's own
    // attempt); null (rendered as "—") for a lesson with no quiz content
    // to complete at all.
    const completionStats = activeTab === 'assignments' ? await completionStatsForAssignments(id) : {};
    assignments = await Promise.all(
      rawAssignments.map(async (a) => {
        const { rows } = await gradebookForAssignment(a.id);
        return {
          ...a,
          dueDateLabel: a.due_date ? formatDateLabel(a.due_date) : null,
          gradedCount: rows.filter((r) => r.points_earned != null).length,
          studentCount: rows.length,
          completionPercent: completionStats[a.id] != null ? completionStats[a.id] : null,
          // Each lesson's bar on the Lessons tab shows its own assignments.
          contentItems:
            activeTab === 'assignments'
              ? (await contentItemsForAssignment(a.id, { includeAnswerKey: true })).map((item) => ({
                  ...item,
                  dueDateLabel: item.due_date ? formatDateLabel(item.due_date) : null,
                }))
              : [],
        };
      })
    );
  }

  let chatMessages = [];
  let chatPagination = null;
  let chatViewingAll = false;
  let chatBaseHref = null;
  if (activeTab === 'chat') {
    const allChatMessages = (await db.prepare('SELECT * FROM class_chat_messages WHERE class_id = ? ORDER BY id ASC').all(id)).map((m) => ({
      ...m,
      createdAtLabel: formatFriendlyTimestamp(m.created_at),
    }));
    // A long-lived class chat feed should land on its newest messages by
    // default, not page 1 of history - same paginate() + pagination-
    // controls pattern as every other paginated list, just defaulting the
    // requested page to the LAST one when ?page= isn't explicitly given.
    // pageSize=Infinity ('View All') has no "last page" to default to -
    // paginate() itself already collapses totalPages to 1 for it.
    const chatPageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
    const chatTotalPages = chatPageSize === Infinity ? 1 : Math.max(1, Math.ceil(allChatMessages.length / chatPageSize));
    const requestedChatPage = req.query.page ? parsePage(req.query.page) : chatTotalPages;
    chatPagination = paginate(allChatMessages, requestedChatPage, chatPageSize);
    chatMessages = chatPagination.items;
    chatViewingAll = chatPageSize === Infinity;
    chatBaseHref = `/admin/class-schedule/classes/${id}/manage?tab=chat&`;
  }

  // The class's attendance grid - one column per session date of its
  // day's Student roster (a class roster borrows those dates), same as
  // Attendance > Class Rosters and the class QR code page.
  let attendanceGrid = null;
  if (activeTab === 'attendance' && cls.roster_id) {
    const roster = await db.prepare('SELECT * FROM rosters WHERE id = ?').get(cls.roster_id);
    if (roster) {
      const dates = await rosterDates(await ensureDayRoster(cls.day, 'student', cls.semester_id));
      attendanceGrid = await buildRosterGridData(roster, dates);
      attendanceGrid.contactStudentIds = await require('../utils/classContact').enrolledStudentIds(cls.id);
    }
  }

  const archivedSemester = cls.semester_id != null
    ? (await db.prepare('SELECT id, title FROM semesters WHERE id = ? AND archived_at IS NOT NULL').get(cls.semester_id)) || null
    : null;

  const lockAllSettings = await classGlobalSettings();
  const senderChoices = attendanceGrid ? await require('../utils/emailSenders').senderChoices({ ownEmail: (req.portalAccount && req.portalAccount.email) || null }) : null;
  res.render('admin-class-schedule-manage', {
    senderChoices,
    lockAllByGrade: !!lockAllSettings.defaultLockByGrade,
    lockAllByAge: !!lockAllSettings.defaultLockByAge,
    title: `Manage - ${cls.class_name}`,
    attendanceGrid,
    archivedSemester,
    cls,
    activeTab,
    openLessonId: req.query.open ? parseInt(req.query.open, 10) : null,
    dayLabel: CLASS_DAY_LABELS_FULL[cls.day],
    hours: await hoursForClass(cls),
    roomOptions: await roomOptionsForClass(cls),
    gradeLevels: GRADE_LEVELS,
    ageOptions: AGE_OPTIONS,
    colorPalette: COLOR_PALETTE,
    selectedGrades: ageGroupList(cls.age_group),
    selectedAges: ageGroupList(cls.numeric_ages),
    availableStudents: (await activeStudents()).filter((s) => !enrolledIds.includes(s.id)),
    enrolledStudents: await enrichRosterStudents(cls.students),
    // The class's Wait List, first in line first (Staff & Roster tab).
    waitlist: (await waitlistForClass(cls.id)).map((w) => ({ ...w, addedLabel: w.createdAt ? formatFriendlyTimestamp(w.createdAt) : '' })),
    availableStaff: (await activeMembersForStaff()).filter((p) => !staffIds.includes(p.id)),
    semesters: await listSemesters({ includeArchived: true }),
    accountingCategories: await listAccountingCategories(),
    classImageUrl: classImageUrl(cls.image_key),
    assignments,
    chatMessages,
    chatPagination,
    chatViewingAll,
    chatBaseHref,
    // Duplicate Class dialog's own "which semester/day" dropdown (a real
    // request) - every class_schedules combo this class could be copied
    // onto, including the one it's already on (duplicating onto the
    // exact same grid is allowed, same as any other target).
    combos: await listScheduleCombos({ includeUnlabeledClasses: true }),
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

// A real request: "classes tabs, add class chat" - a simple, flat
// message log scoped to this one class, for Co-op Admin's own legacy
// admin session (a follow-up question confirmed: a separate, simple
// board here rather than reusing the existing Main Admin/portal forums
// feature, which lives entirely under a different login this page's own
// admin session doesn't carry).
// A real request: "Make sure class rosters have the email and text column
// in co-op admin portal as well." Same Email/Text columns and student info
// pop-up as the Teacher Portal class page (utils/classContact.js), for any
// class. The class's Teachers Can Email/Text Parents settings only limit
// teachers, not admins. Emails get the From/Reply-To pickers every admin
// email screen has (utils/emailSenders.js).
router.get('/class-schedule/classes/:id/students/:studentId/info', requireFullAdmin, async (req, res) => {
  const classContact = require('../utils/classContact');
  const student = await classContact.enrolledStudent(parseInt(req.params.id, 10), parseInt(req.params.studentId, 10));
  if (!student) return res.status(404).send('Not found');
  res.render('partials/teacher-student-info', {
    student,
    age: ageFromBirthday(student.birthday),
    birthdayLabel: student.birthday ? formatDateLabel(student.birthday) : null,
    parents: await classContact.parentsOfStudent(student),
  });
});

router.post('/class-schedule/classes/:id/message', requireFullAdmin, async (req, res) => {
  const classContact = require('../utils/classContact');
  const emailComposer = require('../utils/emailComposer');
  const textComposer = require('../utils/textComposer');
  const emailSenders = require('../utils/emailSenders');
  const { MAX_SMS_LENGTH } = require('../utils/smsProvider');
  const cls = await db.prepare('SELECT id, class_name FROM classes WHERE id = ?').get(parseInt(req.params.id, 10));
  if (!cls) return res.status(404).json({ ok: false, error: 'Class not found.' });
  const fail = (error) => res.status(422).json({ ok: false, error });
  const channel = req.body.channel === 'text' ? 'text' : 'email';
  const subject = String(req.body.subject || '').trim();
  const body = String(req.body.body || '').trim();
  if (channel === 'email' && !subject) return fail('Please add a subject.');
  if (!body) return fail('Please write a message.');
  if (channel === 'text' && body.length > MAX_SMS_LENGTH) return fail(`A text can be at most ${MAX_SMS_LENGTH} characters.`);
  const studentIds = [...new Set([].concat(req.body.studentIds || []).map((v) => parseInt(v, 10)).filter(Boolean))];
  if (!studentIds.length) return fail('Select at least one student.');
  const recipientAccountIds = await classContact.parentAccountIdsFor(cls.id, studentIds);
  if (!recipientAccountIds.length) return fail('None of the selected students have a parent with a portal account to send to.');
  const common = { recipientAccountIds, sentByAccountId: (req.portalAccount && req.portalAccount.id) || null, sentByPortal: 'coop_admin' };
  const result =
    channel === 'text'
      ? await textComposer.createAndSend({ ...common, body })
      : await emailComposer.createAndSend({
          ...common,
          subject,
          bodyHtml: sanitizePostBody(`<p>${escapeContactHtml(body).replace(/\n/g, '<br>')}</p><p>- ${escapeContactHtml(cls.class_name)}</p>`),
          replyTo: emailSenders.pickedReplyTo(req.body),
          fromEmail: await emailSenders.pickedFrom(req.body.fromEmail),
        });
  const n = result.recipientCount;
  const d = result.delivery;
  const unsent = d ? d.failed + d.skipped : 0;
  const note = unsent ? ` ${unsent} email${unsent === 1 ? '' : 's'} could not be sent${d.problems.length ? ` (${d.problems.join('; ')})` : ''}.` : '';
  res.json({ ok: true, recipientCount: n, message: `${channel === 'text' ? 'Text' : 'Email'} sent to ${n} parent${n === 1 ? '' : 's'}.${note}` });
});

function escapeContactHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

router.post('/class-schedule/classes/:id/chat', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const back = `/admin/class-schedule/classes/${id}/manage?tab=chat`;
  const body = (req.body.body || '').trim();
  if (!body) return res.redirect(back + '&error=' + encodeURIComponent('A message is required.'));
  const member = await memberForAccount(req.portalAccount.id);
  const authorName = (member && member.name) || req.portalAccount.email;
  await db.prepare('INSERT INTO class_chat_messages (class_id, author_name, body) VALUES (?, ?, ?)').run(id, authorName, body);
  res.redirect(back);
});

// Adds ?notice=/&notice= (or error) to a redirect URL whether or not it
// already has a query string.
function withMsg(url, kind, message) {
  return `${url}${url.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(message)}`;
}

// A real request: the class Lessons tab shows each lesson as a bar with
// its own assignments (same design as the Teacher Portal). A lesson or
// assignment form submitted from there goes back to that tab with the
// lesson's bar open; otherwise to the lesson's own page. Only ever a
// Lessons tab URL - never an arbitrary posted address.
function adminLessonBack(req, assignmentId) {
  const returnTo = req && req.body ? String(req.body.returnTo || '') : '';
  return /^\/admin\/class-schedule\/classes\/\d+\/manage\?tab=assignments(&open=\d+)?$/.test(returnTo)
    ? returnTo
    : `/admin/class-schedule/assignments/${assignmentId}`;
}

router.post('/class-schedule/classes/:id/assignments', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  const back = `/admin/class-schedule/classes/${id}/manage?tab=assignments`;

  const title = (req.body.title || '').trim();
  if (!title) return res.redirect(back + '&error=' + encodeURIComponent('A lesson title is required.'));
  const newId = await createAssignment({
    classId: id,
    className: cls.class_name,
    title,
    description: (req.body.description || '').trim(),
    dueDate: req.body.dueDate || null,
    openDate: req.body.openDate || null,
    closeDate: req.body.closeDate || null,
    pointsPossible: req.body.pointsPossible ? parseInt(req.body.pointsPossible, 10) : null,
    createdByAccountId: null,
  });
  res.redirect(`${back}&open=${newId}&notice=` + encodeURIComponent(`"${title}" added. Click Add Assignments to build it.`));
});

// Drag-and-drop reorder for the Lessons tab's own list, mirroring
// public/js/task-list-drag-reorder.js's own fetch-on-pointerup shape.
router.post('/class-schedule/classes/:id/assignments/reorder', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const assignmentIds = [].concat(req.body.assignmentIds || []).map((v) => parseInt(v, 10));
  await reorderAssignments(id, assignmentIds);
  res.json({ ok: true });
});

// Grading/managing one assignment - own page rather than a third thing
// crammed into the class's own Grades tab, same shape as Co-op Teacher Portal's
// own /assignments/:id (routes/teacher-portal.js) so an admin grading a
// class works exactly like a teacher grading their own. Also the lesson's
// own content-item management surface (video/text/file/quiz blocks) and
// its Details edit form, since a lesson doesn't have anywhere else to
// carry those.
router.get('/class-schedule/assignments/:id', requireFullAdmin, async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const assignment = await getAssignment(assignmentId);
  if (!assignment) return res.status(404).send('Not found');
  const cls = await getClass(assignment.class_id);
  const { rows } = await gradebookForAssignment(assignmentId);
  // A real request: "the text is formatted row wise should be how it is
  // displayed for parent/student portal view" - that view's own Lessons
  // tab shows each item's own due date (dueDateLabel, via lessonsForStudentView);
  // this management row never did, even though content items have carried
  // their own due_date since "due dates should be on the assignments, not
  // the lesson."
  const contentItems = (await contentItemsForAssignment(assignmentId, { includeAnswerKey: true })).map((item) => ({
    ...item,
    dueDateLabel: item.due_date ? formatDateLabel(item.due_date) : null,
  }));
  res.render('admin-class-assignment-gradebook', {
    title: assignment.title,
    cls,
    assignment,
    rows,
    contentItems,
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

router.post('/class-schedule/assignments/:id/edit', requireFullAdmin, async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const assignment = await getAssignment(assignmentId);
  if (!assignment) return res.status(404).send('Not found');
  const back = adminLessonBack(req, assignmentId);
  const title = (req.body.title || '').trim();
  if (!title) return res.redirect(withMsg(back, 'error', 'A lesson title is required.'));
  await updateAssignment(assignmentId, {
    title,
    description: (req.body.description || '').trim(),
    dueDate: req.body.dueDate || null,
    openDate: req.body.openDate || null,
    closeDate: req.body.closeDate || null,
    pointsPossible: req.body.pointsPossible ? parseInt(req.body.pointsPossible, 10) : null,
  });
  res.redirect(withMsg(back, 'notice', 'Lesson details saved.'));
});

// A real bug report: "there is no manage or trash button at the end of
// each class assignment in co-op admin portal" - the Lessons tab row had
// a Manage link but no way to delete a lesson at all.
router.post('/class-schedule/assignments/:id/delete', requireFullAdmin, async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const assignment = await getAssignment(assignmentId);
  if (!assignment) return res.status(404).send('Not found');
  await deleteAssignment(assignmentId);
  res.redirect(`/admin/class-schedule/classes/${assignment.class_id}/manage?tab=assignments&notice=` + encodeURIComponent(`"${assignment.title}" deleted.`));
});

// --- Lesson content items (the "drop down of the different links and
// activities" - video/text/file/quiz/assignment_upload) ---

// lessonAttachmentFileFilter (utils/uploads.js) - a real request:
// "assignment upload... also be able to upload a file such as doc, pdf,
// jpg etc." Shared (not a local copy) so admin/teacher/student/parent
// uploads all accept exactly the same file types.
const MAX_LESSON_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const lessonAttachmentUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_LESSON_ATTACHMENT_BYTES }, fileFilter: lessonAttachmentFileFilter });

// A file over the limit above makes multer.single() itself throw a
// MulterError (LIMIT_FILE_SIZE) rather than just leaving req.file unset
// the way a wrong file TYPE does (lessonAttachmentFileFilter) - same bug
// shape routes/admin-documents.js's own uploadDocument wrapper already
// fixed for Documents (a real bug report: an oversized upload fell
// through to the generic "Something went wrong" page instead of a
// friendly redirect).
function uploadLessonAttachment(req, res, next) {
  lessonAttachmentUpload.single('attachment')(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.redirect(
        `/admin/class-schedule/assignments/${req.params.id}?error=` +
          encodeURIComponent(`That file is too large - assignment attachments are limited to ${MAX_LESSON_ATTACHMENT_BYTES / (1024 * 1024)}MB.`)
      );
    }
    next(err);
  });
}

const LESSON_CONTENT_TYPES = ['video', 'text', 'file', 'quiz', 'assignment_upload', 'assignment_submission'];

router.post('/class-schedule/assignments/:id/content', requireFullAdmin, uploadLessonAttachment, async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const assignment = await getAssignment(assignmentId);
  if (!assignment) return res.status(404).send('Not found');
  const back = adminLessonBack(req, assignmentId);
  const type = req.body.type;
  if (!LESSON_CONTENT_TYPES.includes(type)) return res.redirect(withMsg(back, 'error', 'Choose a content type.'));

  let attachmentUrl = null;
  let attachmentName = null;
  if (type === 'assignment_upload' && req.file) {
    attachmentUrl = await saveLessonAttachment(req.file);
    attachmentName = req.file.originalname;
  }

  // A real bug report: "if I add an assignment to a class when I save it
  // says something went wrong" - views/partials/lesson-content-manage.ejs
  // keeps every content-type section's fields in the DOM at once (just
  // CSS-hidden, not removed), and two pairs of them used to share a
  // name (video/file's "description", text/assignment_upload's "body"),
  // so a real form submit always sent both as a 2-element array - .trim()
  // or sanitizePostBody() on that array threw regardless of which type
  // was actually selected. Each field now has its own unique name.
  //
  // A real bug report: "Class edit, assignments. When adding a text
  // description assignment. It should appear the way it was typed."
  // type==='text' is a plain <textarea> (lesson-content-manage.ejs's own
  // Add Content form), unlike assignment_upload/assignment_submission's
  // real rich-text contenteditable editor - running it through
  // sanitizePostBody (an HTML sanitizer) silently ate anything that
  // looked like an HTML tag the member had typed as plain text (e.g.
  // "<see note>"). Just trimmed now, same as every other plain-text
  // field here (title, fileUrl, description); the matching display fix
  // (views/partials/lesson-content-manage.ejs/lesson-content-detail.ejs)
  // escapes it on the way back out instead.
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
    // A real request: "there should be a assignment submit option...
    // title, description, points, grade." The lesson itself no longer
    // collects points (see deleteAssignment's own sibling comment on
    // createAssignment/updateAssignment above) - each Assignment
    // Submission item carries its own instead.
    pointsPossible: type === 'assignment_submission' && req.body.submissionPointsPossible ? parseInt(req.body.submissionPointsPossible, 10) : null,
    dueDate: (req.body.contentDueDate || '').trim() || null,
    // A real request: "mark them teacher only" - hidden from students and parents.
    teacherOnly: req.body.teacherOnly === '1',
  });
  res.redirect(withMsg(back, 'notice', 'Assignment added.'));
});

// A real bug report: "edit lesson, there should be an edit and trash
// icon on all assignments... I have zero way of managing the quizzes or
// any other created assignments" - updateContentItem already existed
// (imported, unused) but nothing ever called it, so a content item's own
// fields could only be set once, at creation. Same per-type field shape
// as the Add Assignments form above; a quiz's own questions still only
// ever change from its separate Manage Questions page (content/:id/
// questions below) - this is for the item's own title/body/url/due date/
// points, not its questions. Replacing the file is optional - leaving the
// input blank keeps whatever attachment is already there.
router.post('/class-schedule/content/:id/edit', requireFullAdmin, uploadLessonAttachment, async (req, res) => {
  const contentItem = await getContentItem(parseInt(req.params.id, 10));
  if (!contentItem) return res.status(404).send('Not found');
  const back = adminLessonBack(req, contentItem.assignment_id);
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
  res.redirect(withMsg(back, 'notice', 'Assignment updated.'));
});

router.post('/class-schedule/content/:id/delete', requireFullAdmin, async (req, res) => {
  const contentItem = await getContentItem(parseInt(req.params.id, 10));
  if (!contentItem) return res.status(404).send('Not found');
  await deleteContentItem(contentItem.id);
  res.redirect(withMsg(adminLessonBack(req, contentItem.assignment_id), 'notice', 'Content removed.'));
});

// Reviewing an Assignment Submission content item's own per-student
// uploads - a real request: "the student will see an upload link,"
// which needs somewhere for a teacher/admin to see what was uploaded and
// enter points + a letter/percentage grade + feedback.
router.get('/class-schedule/content/:id/submissions', requireFullAdmin, async (req, res) => {
  const found = await submissionsForContentItem(parseInt(req.params.id, 10));
  if (!found || !['assignment_submission', 'assignment_upload'].includes(found.contentItem.type)) return res.status(404).send('Not found');
  const cls = await getClass(found.assignment.class_id);
  res.render('admin-assignment-submissions', {
    title: found.contentItem.title || 'Assignment Submission',
    cls,
    contentItem: found.contentItem,
    assignment: found.assignment,
    rows: found.rows,
    notice: req.query.notice || null,
  });
});

router.post('/class-schedule/content/:id/submissions', requireFullAdmin, async (req, res) => {
  const contentItemId = parseInt(req.params.id, 10);
  const found = await submissionsForContentItem(contentItemId);
  if (!found || !['assignment_submission', 'assignment_upload'].includes(found.contentItem.type)) return res.status(404).send('Not found');
  for (const row of found.rows) {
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
  res.redirect(`/admin/class-schedule/content/${contentItemId}/submissions?notice=` + encodeURIComponent('Grades saved.'));
});

router.post('/class-schedule/assignments/:id/content/reorder', requireFullAdmin, async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const contentItemIds = [].concat(req.body.contentItemIds || []).map((v) => parseInt(v, 10));
  await reorderContentItems(assignmentId, contentItemIds);
  res.json({ ok: true });
});

// --- Quiz questions (one 'quiz' content item's own multiple_choice/
// short_answer questions - added one at a time, a fixed 4 choice slots
// for multiple_choice, matching this app's own "round-trip POST form, no
// dynamic client-side row cloning" convention for everywhere but the
// member intake form's unlimited children list). ---

router.get('/class-schedule/content/:id/questions', requireFullAdmin, async (req, res) => {
  const contentItem = await getContentItem(parseInt(req.params.id, 10));
  if (!contentItem || contentItem.type !== 'quiz') return res.status(404).send('Not found');
  const assignment = await getAssignment(contentItem.assignment_id);
  const cls = await getClass(assignment.class_id);
  const items = await contentItemsForAssignment(assignment.id, { includeAnswerKey: true });
  const questions = items.find((i) => i.id === contentItem.id).questions;
  res.render('admin-quiz-questions', {
    title: `Questions - ${contentItem.title || 'Quiz'}`,
    basePath: '/admin/class-schedule',
    cls,
    assignment,
    contentItem,
    questions,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

router.post('/class-schedule/content/:id/questions', requireFullAdmin, async (req, res) => {
  const contentItem = await getContentItem(parseInt(req.params.id, 10));
  if (!contentItem) return res.status(404).send('Not found');
  const back = `/admin/class-schedule/assignments/${contentItem.assignment_id}`;
  const type = req.body.type === 'short_answer' ? 'short_answer' : 'multiple_choice';
  const prompt = (req.body.prompt || '').trim();
  if (!prompt) return res.redirect(withMsg(back, 'error', 'A question prompt is required.'));
  const correctIndex = req.body.correctChoice;
  const choices = [1, 2, 3, 4].map((n) => ({
    label: (req.body[`choice${n}`] || '').trim(),
    isCorrect: String(correctIndex) === String(n),
  }));
  await createQuizQuestion({
    contentItemId: contentItem.id,
    type,
    prompt,
    pointsPossible: req.body.pointsPossible ? Number(req.body.pointsPossible) : 1,
    choices: type === 'multiple_choice' ? choices : [],
  });
  res.redirect(withMsg(back, 'notice', 'Question added.'));
});

router.post('/class-schedule/questions/:id/delete', requireFullAdmin, async (req, res) => {
  const questionId = parseInt(req.params.id, 10);
  const question = await db.prepare('SELECT q.*, lci.assignment_id FROM quiz_questions q JOIN lesson_content_items lci ON lci.id = q.content_item_id WHERE q.id = ?').get(questionId);
  if (!question) return res.status(404).send('Not found');
  await deleteQuizQuestion(questionId);
  res.redirect(`/admin/class-schedule/assignments/${question.assignment_id}?notice=` + encodeURIComponent('Question removed.'));
});

// --- Quiz review queue - every short_answer answer, across every class,
// still waiting on a teacher/admin's score (see the confirmed access
// model: multiple_choice auto-scores, short_answer needs a human). Note:
// the GET route itself lives up near /class-schedule/import-template.xlsx
// (before /class-schedule/:day) - a single-segment path here would
// otherwise be swallowed by that :day route first. ---

router.post('/class-schedule/quiz-answers/:id/score', requireFullAdmin, async (req, res) => {
  const answerId = parseInt(req.params.id, 10);
  const pointsEarned = req.body.pointsEarned === '' || req.body.pointsEarned == null ? 0 : Number(req.body.pointsEarned);
  await scoreAnswer({ answerId, isCorrect: pointsEarned > 0, pointsEarned, gradedByAccountId: null });
  res.redirect('/admin/class-schedule/quiz-review?notice=' + encodeURIComponent('Answer scored.'));
});

router.post('/class-schedule/assignments/:id/grades', requireFullAdmin, async (req, res) => {
  const assignmentId = parseInt(req.params.id, 10);
  const assignment = await getAssignment(assignmentId);
  if (!assignment) return res.status(404).send('Not found');

  const { rows } = await gradebookForAssignment(assignmentId);
  for (const row of rows) {
    const rawPoints = req.body[`points_${row.student_id}`];
    const pointsEarned = rawPoints === '' || rawPoints == null ? null : Number(rawPoints);
    const feedback = (req.body[`feedback_${row.student_id}`] || '').trim();
    await saveGrade({ assignmentId, studentId: row.student_id, pointsEarned, feedback, gradedByAccountId: null });
  }
  res.redirect(`/admin/class-schedule/assignments/${assignmentId}?notice=` + encodeURIComponent('Grades saved.'));
});

router.post('/class-schedule/classes/:id', requireFullAdmin, imageUpload.single('image'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  // A real bug report: "When duplicating classes, editing a class, etc
  // it should stay on that semester. It keeps falling back to fall
  // semesters." Every redirect in this route used to land on
  // /admin/class-schedule/<day> with no ?semesterId= at all, which
  // routes/admin-schedule.js's own resolveSemesterId then re-resolves to
  // Settings > Kiosk's active semester (Fall, for this co-op) instead of
  // the semester the admin was actually looking at/editing into. The
  // class's own semester (new value once a save succeeds, its existing
  // one for an error that happens before anything changes) is always the
  // right answer to redirect back to - no query-string plumbing needed.
  const newSemesterId = req.body.semesterId ? parseInt(req.body.semesterId, 10) : null;

  const className = (req.body.className || '').trim();
  const hourPosition = parseInt(req.body.hourPosition, 10);
  if (!className || !HOUR_POSITIONS.includes(hourPosition)) {
    return res.redirect(`/admin/class-schedule/classes/${id}/manage?tab=details&error=` + encodeURIComponent('Class name and hour are required.'));
  }

  try {
    await updateClass(id, {
      day: cls.day,
      hourPosition,
      className,
      room: (req.body.room || '').trim(),
      ageGroup: [].concat(req.body.ageGroup || []).join(', '),
      numericAges: [].concat(req.body.numericAges || []).join(', '),
      color: req.body.color || cls.color,
      startTime: (req.body.startTime || '').trim(),
      endTime: (req.body.endTime || '').trim(),
      startDate: (req.body.startDate || '').trim(),
      endDate: (req.body.endDate || '').trim(),
      description: sanitizePostBody(req.body.description || ''),
      supplyList: (req.body.supplyList || '').trim(),
      ...registrationFieldsFromBody(req.body),
      // Registration Open, Who Can Register, and Cancellation now live on
      // the Settings tab's own auto-saving form (see the /settings route
      // below) - this Class Details save no longer carries any of those 6
      // fields at all, so preserve whatever's already on the class rather
      // than letting registrationFieldsFromBody's create-time defaults
      // silently reset them just because this save doesn't mention them.
      // A real request: "Add close registration check box on detail
      // page" moved registrationOpen itself back onto this form though -
      // the checkbox reads as "closed" while the column is "open".
      registrationOpen: req.body.closeRegistration !== '1',
      allowParentRegister: !!cls.allow_parent_register,
      allowTeacherRegister: !!cls.allow_teacher_register,
      allowStudentRegister: !!cls.allow_student_register,
      allowCancel: !!cls.allow_cancel,
      autoRefundOnCancel: !!cls.auto_refund_on_cancel,
      // # of Students/Teachers/Class Assistants Allowed, and (per a later
      // real request pairing it with # of Students Allowed on the same
      // row) Minimum Students Needed too, all moved to their own form on
      // the Staff & Roster tab (see the /slots route below) - preserve
      // them here the same way, rather than resetting them to null just
      // because this save doesn't mention them.
      capacity: cls.capacity,
      minCapacity: cls.min_capacity,
      teacherSlots: cls.teacher_slots,
      assistantSlots: cls.assistant_slots,
      // A real request: "after charge per add a dropdown choice for
      // account category."
      accountingCategoryId: req.body.accountingCategoryId ? parseInt(req.body.accountingCategoryId, 10) : null,
      // A real request: "grade and age should have a checkbox that says
      // lock class by grade or lock class by age."
      lockByGrade: req.body.lockByGrade === '1',
      lockByAge: req.body.lockByAge === '1',
      // Parents Can Complete Lessons/Parents Can Use Class Chat moved off
      // the old global Settings tab onto this Details form instead - a
      // follow-up confirmed they stay per-class, just relocated.
      allowParentCompleteLessons: req.body.allowParentCompleteLessons === '1',
      allowParentChat: req.body.allowParentChat === '1',
    });
    await setClassSemester(id, newSemesterId);
    if (req.body.classKind !== undefined) await setClassKind(id, req.body.classKind);
    // A real request: "check box settings for allowing teacher to email
    // students and allow teachers to text students. This can be unchecked
    // and teachers won't be able to use those features."
    await db.prepare('UPDATE classes SET allow_teacher_email = ?, allow_teacher_text = ? WHERE id = ?').run(req.body.allowTeacherEmail === '1' ? 1 : 0, req.body.allowTeacherText === '1' ? 1 : 0, id);
    // A real request: "remove sections" (from Class Details) - this save
    // no longer touches class_sections at all, same "preserve whatever
    // isn't on this form" reasoning as capacity/minCapacity/slots above;
    // whatever sections a class was created with (Add Class dialog) stay
    // as-is.
    if (req.file) {
      await setClassImage(id, await saveClassImage(req.file, cls.image_key));
    }
  } catch (err) {
    // A real bug report: saving a class (e.g. after setting an assistant
    // slot count) landed on the generic "Something went wrong" error
    // page instead of back on the grid - updateClass's own
    // syncDayMemberRosters call had no error handling here, unlike the
    // roster/add route just below (see its own comment on the same
    // underlying setRosterMembership bug, now fixed at its source).
    // Surfacing the real reason here too if anything else ever goes
    // wrong in this same save path.
    return res.redirect(`/admin/class-schedule/classes/${id}/manage?tab=details&error=` + encodeURIComponent(`Could not save class: ${err.message}`));
  }
  // A real request: "When editing a class and click save. It should stay
  // on the class, not refresh back to the whole schedule."
  res.redirect(`/admin/class-schedule/classes/${id}/manage?tab=details&notice=` + encodeURIComponent(`"${className}" updated.`));
});

// A real request: "Add bulk edit button on classes, class schedules...
// One form popsup showing title, room number, class start time and end
// time, open and close class check boxes, description, class start date,
// class end date, class semester selection." Every key is left OUT of
// `patch` entirely (not just blank) unless the admin actually filled
// that field in on the dialog - see bulkUpdateClasses's own comment for
// why that distinction matters (a blank field must never clobber every
// selected class's existing value).
router.post('/class-schedule/:day/bulk-edit', requireFullAdmin, async (req, res) => {
  const day = isValidClassDay(req.params.day) ? req.params.day : 'monday';
  // gridSemesterId is the grid's own "which semester was I viewing"
  // signal (class-schedule-grid.ejs's own hidden field) - kept separate
  // from req.body.semesterId below, which is this dialog's "set this
  // semester on the selected classes" field. Same "stay on that
  // semester" bug fix as every other redirect in this file.
  const gridSemesterId = req.body.gridSemesterId || 'none';
  // A real request: "When selecting all classes to edit it should only
  // edit the class grid you are viewing." Only this day's classes are
  // ever touched, whatever ids arrive (the page itself only sends the
  // classes visible on the grid - public/js/class-schedule-bulk-edit.js).
  const requestedIds = [...new Set((req.body.classIds || '')
    .split(',')
    .map((v) => parseInt(v, 10))
    .filter(Boolean))];
  const ids = requestedIds.length
    ? (await db.prepare(`SELECT id FROM classes WHERE day = ? AND id IN (${requestedIds.map(() => '?').join(',')})`).all(day, ...requestedIds)).map((r) => r.id)
    : [];
  if (ids.length === 0) {
    return res.redirect(`/admin/schedule?tab=${day}&semesterId=${gridSemesterId}&error=` + encodeURIComponent('No classes were selected.'));
  }

  const patch = {};
  if ((req.body.className || '').trim()) patch.className = req.body.className.trim();
  if ((req.body.room || '').trim()) patch.room = req.body.room.trim();
  const bulkHour = parseInt(req.body.hourPosition, 10);
  if (HOUR_POSITIONS.includes(bulkHour)) patch.hourPosition = bulkHour;
  // The time picker sends 24-hour "13:30"; saved as "1:30 PM" like every
  // other class time.
  if ((req.body.startTime || '').trim()) patch.startTime = formatClockTime(req.body.startTime);
  if ((req.body.endTime || '').trim()) patch.endTime = formatClockTime(req.body.endTime);
  if ((req.body.startDate || '').trim()) patch.startDate = req.body.startDate.trim();
  if ((req.body.endDate || '').trim()) patch.endDate = req.body.endDate.trim();
  if ((req.body.description || '').trim()) patch.description = sanitizePostBody(req.body.description);
  // Two independent checkboxes (a real request: "open and close class
  // check boxes," not one toggle) - the client already makes them
  // mutually exclusive, but an Open+Close tie here just means neither
  // wins, which is the same as "don't change" (patch.registrationOpen
  // stays unset).
  if (req.body.openClass === '1' && req.body.closeClass !== '1') patch.registrationOpen = true;
  if (req.body.closeClass === '1' && req.body.openClass !== '1') patch.registrationOpen = false;
  if (req.body.semesterId === 'none') patch.semesterId = null;
  else if (req.body.semesterId) patch.semesterId = parseInt(req.body.semesterId, 10);
  // Class or Club ('' = don't change).
  if (req.body.classKind === 'class' || req.body.classKind === 'club') patch.classKind = req.body.classKind;
  // Yes/No settings: '' = don't change.
  for (const key of ['allowParentCompleteLessons', 'allowParentChat', 'lockByGrade', 'lockByAge', 'allowTeacherEmail', 'allowTeacherText']) {
    if (req.body[key] === '1') patch[key] = true;
    else if (req.body[key] === '0') patch[key] = false;
  }
  if (req.body.makeFree === '1') patch.priceCents = null;
  else if ((req.body.priceDollars || '').trim() !== '' && Number.isFinite(parseFloat(req.body.priceDollars)) && parseFloat(req.body.priceDollars) >= 0) {
    patch.priceCents = Math.round(parseFloat(req.body.priceDollars) * 100) || null;
  }
  for (const key of ['capacity', 'teacherSlots', 'assistantSlots']) {
    const raw = String(req.body[key] || '').trim();
    if (req.body[`${key}NoLimit`] === '1') patch[key] = null;
    else if (/^\d+$/.test(raw)) patch[key] = parseInt(raw, 10);
  }
  if (req.body.pricePer === 'students' || req.body.pricePer === 'students_and_staff') patch.pricePer = req.body.pricePer;
  if (req.body.accountingCategoryId === 'none') patch.accountingCategoryId = null;
  else if (req.body.accountingCategoryId) patch.accountingCategoryId = parseInt(req.body.accountingCategoryId, 10) || null;

  const updated = await bulkUpdateClasses(ids, patch);
  res.redirect(`/admin/schedule?tab=${day}&semesterId=${gridSemesterId}&notice=` + encodeURIComponent(`Updated ${updated} class${updated === 1 ? '' : 'es'}.`));
});

// A real request: "# of students, # of teachers, # of class assistants
// options should move to the top of staff and roster page" - its own
// small form/route there instead of living on the Class Details save,
// touching only these 3 columns (utils/classSchedule.js's own
// updateClassSlots) rather than the whole-row updateClass.
router.post('/class-schedule/classes/:id/slots', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  await updateClassSlots(id, {
    capacity: req.body.capacity ? parseInt(req.body.capacity, 10) : null,
    minCapacity: req.body.minCapacity ? parseInt(req.body.minCapacity, 10) : null,
    teacherSlots: slotCount(req.body.teacherSlots),
    assistantSlots: slotCount(req.body.assistantSlots),
  });
  res.redirect(`/admin/class-schedule/classes/${id}/manage?tab=staffRoster&notice=` + encodeURIComponent('Slots updated.'));
});

router.post('/class-schedule/classes/:id/delete', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  await deleteClass(id);
  res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}&notice=` + encodeURIComponent(`Deleted "${cls.class_name}".`));
});

// A real request: "Individual class editing. Add a duplicate class
// button at the bottom... allows you to duplicate the class, all of its
// details and settings. When you click this button it will ask you, do
// you want to copy the same teachers and class assistants, it will also
// have a drop down menu to ask which semester/day it will be added to.
// Duplicate of class will then appear on the other semester/day grid."
// Copies every Class Details/Slots/Sections field onto a brand new class
// row on the chosen class_schedules combo's own day (and semester) -
// students/enrollment is deliberately never copied (a duplicate is a
// fresh offering, not last term's roster).
//
// A later real request ("it asks keep the same teachers, separately ask
// to keep the same assistants. Also ask to keep the description. Ask to
// keep finance settings") split the single "copy staff" checkbox into
// independent Teachers/Assistants toggles, and added two more for
// Description and Finance Settings (Price/Charged Per/Account Category -
// the same 3 fields the Class Details tab's own "Price ($)"/"Charged
// per"/"Account Category" inputs cover) - every one of these defaults to
// NOT copied (an unchecked box, same as the original single checkbox
// always did), everything else on the class still always copies as
// before. Staff only copies over if at least one of the two role toggles
// is on, same addStaff/skipSync + one syncDayMemberRosters-at-the-end
// pattern the bulk Import Classes flow already uses for "add several
// staff at once" without a full resync per row.
router.post('/class-schedule/classes/:id/duplicate', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  const back = `/admin/class-schedule/classes/${id}/manage`;

  const rawTarget = String(req.body.targetComboId || '');
  const targetComboId = /^none-/.test(rawTarget) ? rawTarget : parseInt(rawTarget, 10);
  const target = (await listScheduleCombos({ includeUnlabeledClasses: true })).find((c) => c.id === targetComboId);
  if (!target) {
    return res.redirect(withMsg(back, 'error', 'Choose a semester/day to duplicate into.'));
  }

  const copyDescription = req.body.copyDescription === '1';
  const copyFinance = req.body.copyFinance === '1';

  const existingSectionIds = await classSectionIds(id);
  // A real request: "When a class is duplicated, the title should say
  // copy, admin will then edit it."
  const copyName = `${cls.class_name} (Copy)`;
  const newId = await createClass({
    day: target.day,
    hourPosition: cls.hour_position,
    className: copyName,
    room: cls.room,
    ageGroup: cls.age_group,
    numericAges: cls.numeric_ages,
    color: cls.color,
    startTime: cls.start_time,
    endTime: cls.end_time,
    startDate: cls.start_date,
    endDate: cls.end_date,
    capacity: cls.capacity,
    registrationOpen: !!cls.registration_open,
    description: copyDescription ? cls.description : null,
    supplyList: cls.supply_list,
    allowParentRegister: !!cls.allow_parent_register,
    allowTeacherRegister: !!cls.allow_teacher_register,
    allowStudentRegister: !!cls.allow_student_register,
    teacherSlots: cls.teacher_slots,
    assistantSlots: cls.assistant_slots,
    minCapacity: cls.min_capacity,
    allowCancel: !!cls.allow_cancel,
    autoRefundOnCancel: !!cls.auto_refund_on_cancel,
    priceCents: copyFinance ? cls.price_cents : null,
    pricePer: copyFinance ? cls.price_per : null,
    accountingCategoryId: copyFinance ? cls.accounting_category_id : null,
    lockByGrade: !!cls.lock_by_grade,
    lockByAge: !!cls.lock_by_age,
    allowParentCompleteLessons: !!cls.allow_parent_complete_lessons,
    allowParentChat: !!cls.allow_parent_chat,
    semesterId: target.semesterId,
  });
  // Class or Club carries over to the copy.
  await setClassKind(newId, cls.class_kind);
  await db.prepare('UPDATE classes SET allow_teacher_email = ?, allow_teacher_text = ? WHERE id = ?').run(cls.allow_teacher_email === 0 ? 0 : 1, cls.allow_teacher_text === 0 ? 0 : 1, newId);

  for (const sectionId of existingSectionIds) {
    await db.prepare('INSERT INTO class_sections (class_id, section_id) VALUES (?, ?)').run(newId, sectionId);
  }

  const copyTeachers = req.body.copyTeachers === '1';
  const copyAssistants = req.body.copyAssistants === '1';
  const staffToCopy = cls.staff.filter((s) => (s.role === 'teacher' && copyTeachers) || (s.role === 'assistant' && copyAssistants));
  if (staffToCopy.length) {
    for (const s of staffToCopy) {
      await addStaff(newId, s.id, s.role, { skipSync: true });
    }
    await syncDayMemberRosters(target.day);
  }

  const verb = (await isClassArchived(id)) ? 'Copied' : 'Duplicated';
  res.redirect(`/admin/class-schedule/classes/${newId}/manage?notice=` + encodeURIComponent(`${verb} as "${copyName}" on ${target.label}. Edit the title and details below.`));
});


// A real bug report: "when adding or deleting new members on edit class
// popup it goes to an error page." Every one of these 4 routes called
// straight into setEnrollment/addStaff/removeStaff with no try/catch, so
// any failure there (a genuinely bad row, a transient DB error, anything)
// fell through to server.js's generic catch-all and rendered the same
// blank "Something went wrong" page every other unguarded upload/mutation
// route used to (see routes/admin-documents.js's own identical fix) -
// no way for the admin to tell what happened or for it to get reported
// back accurately. Wrapping each in try/catch surfaces the real
// underlying message via the existing error-banner redirect instead.
// A real request: "when deleting someone from the class roster the page
// should not refresh. It should stay on the roster and the name should
// disappear. If you add someone... the page should not refresh. The
// person should appear on the list." Both routes below now also answer
// an Accept: application/json request (same convention as the roster/add
// route above) with no redirect - public/js/class-roster-ajax.js drives
// them from the Student Roster section of admin-class-schedule-manage.ejs
// via fetch(), updating the list in place; a plain (non-fetch) form
// submission, if JS is unavailable, still gets the original redirect.
// Adding renders each newly-enrolled student's own roster row server-side
// (partials/roster-student-row, the exact same partial/markup the full
// page itself uses) and sends the HTML back, rather than duplicating that
// partial's own enriched fields/markup in client JS.
function renderPartial(app, view, locals) {
  return new Promise((resolve, reject) => {
    app.render(view, locals, (err, html) => (err ? reject(err) : resolve(html)));
  });
}

router.post('/class-schedule/classes/:id/enrollment/add', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
  const addIds = [].concat(req.body.studentIds || []).map((v) => parseInt(v, 10)).filter(Boolean);
  const existingIds = cls.students.map((s) => s.id);
  const newIds = addIds.filter((sid) => !existingIds.includes(sid));
  try {
    await setEnrollment(id, [...new Set([...existingIds, ...addIds])]);
  } catch (err) {
    if (wantsJson) return res.status(500).json({ ok: false, error: err.message });
    return res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}&error=` + encodeURIComponent(`Could not update roster: ${err.message}`));
  }
  if (wantsJson) {
    const updatedClass = await getClass(id);
    const newStudents = await enrichRosterStudents(updatedClass.students.filter((s) => newIds.includes(s.id)));
    const rowsHtml = await Promise.all(
      newStudents.map((s) => renderPartial(req.app, 'partials/roster-student-row', { s, classId: id, removeAction: `/admin/class-schedule/classes/${id}/enrollment/${s.id}/remove` }))
    );
    return res.json({ ok: true, rowsHtml: rowsHtml.join(''), addedIds: newStudents.map((s) => s.id) });
  }
  res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}`);
});

// A real request: the Class Registration Log's trash button "Cancel
// registration" (views/partials/class-registration-log.ejs) - the same
// as the class roster's own Remove just below (off the class list, the
// registration marked Cancelled, waitlist/charge bookkeeping), then back
// to whichever log it came from. Only an active (confirmed/waitlisted)
// registration can be cancelled.
const CLASS_REG_LOG_RETURN = /^\/admin\/(logs\?tab=classregistration|schedule\?tab=classregistrationlog)(&[\w=%.+-]*)*$/;
// A class's own Wait List (Staff & Roster tab) - a real request: "Add a
// Wait List section to each class's Staff & Roster tab showing everyone
// in order, with buttons to move someone into the class or remove them."
router.post('/class-schedule/classes/:id/waitlist/:registrationId/promote', requireFullAdmin, async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const back = (key, msg) => res.redirect(`/admin/class-schedule/classes/${classId}/manage?tab=staffRoster&${key}=` + encodeURIComponent(msg));
  const reg = await db.prepare('SELECT class_id FROM class_registrations WHERE id = ?').get(parseInt(req.params.registrationId, 10));
  if (!reg || reg.class_id !== classId) return back('error', 'That student is no longer on the wait list.');
  const result = await adminPromoteWaitlisted(parseInt(req.params.registrationId, 10), req.portalAccount ? req.portalAccount.id : null);
  if (!result.ok) return back('error', result.error);
  const cls = await getClass(classId);
  await setEnrollment(classId, [...new Set([...cls.students.map((s) => s.id), result.studentId])]);
  back('notice', `Moved ${result.studentName} from the wait list into the class.`);
});

router.post('/class-schedule/classes/:id/waitlist/:registrationId/remove', requireFullAdmin, async (req, res) => {
  const classId = parseInt(req.params.id, 10);
  const back = (key, msg) => res.redirect(`/admin/class-schedule/classes/${classId}/manage?tab=staffRoster&${key}=` + encodeURIComponent(msg));
  const reg = await db
    .prepare("SELECT cr.*, m.name AS student_name FROM class_registrations cr JOIN members m ON m.id = cr.student_id WHERE cr.id = ? AND cr.status = 'waitlisted'")
    .get(parseInt(req.params.registrationId, 10));
  if (!reg || reg.class_id !== classId) return back('error', 'That student is no longer on the wait list.');
  await adminRemoveStudentFromClass(classId, reg.student_id, req.portalAccount ? req.portalAccount.id : null);
  back('notice', `Removed ${reg.student_name} from the wait list.`);
});

router.post('/class-registrations/:id/cancel', requireFullAdmin, async (req, res) => {
  const returnTo = CLASS_REG_LOG_RETURN.test(String(req.body.returnTo || '')) ? req.body.returnTo : '/admin/schedule?tab=classregistrationlog';
  const back = (key, msg) => res.redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`);
  const registration = await db
    .prepare('SELECT cr.*, m.name AS student_name, c.class_name FROM class_registrations cr JOIN members m ON m.id = cr.student_id JOIN classes c ON c.id = cr.class_id WHERE cr.id = ?')
    .get(parseInt(req.params.id, 10));
  if (!registration) return back('error', 'That registration no longer exists.');
  if (registration.status !== 'confirmed' && registration.status !== 'waitlisted') return back('error', 'That registration is already cancelled.');
  if (await isClassArchived(registration.class_id)) return back('error', await archivedClassMessage(registration.class_id));
  const cls = await getClass(registration.class_id);
  try {
    if (cls) await setEnrollment(cls.id, cls.students.map((s) => s.id).filter((sid) => sid !== registration.student_id));
    await adminRemoveStudentFromClass(registration.class_id, registration.student_id, req.portalAccount ? req.portalAccount.id : null);
  } catch (err) {
    return back('error', `Could not cancel the registration: ${err.message}`);
  }
  back('notice', `Cancelled ${registration.student_name}'s registration for ${registration.class_name}.`);
});

router.post('/class-schedule/classes/:id/enrollment/:studentId/remove', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
  const studentId = parseInt(req.params.studentId, 10);
  try {
    await setEnrollment(id, cls.students.map((s) => s.id).filter((sid) => sid !== studentId));
    // A real request folded the old per-class Auto-Refund on Cancel into
    // a global credit-adjustment setting split by who removed the
    // student - this is the ADMIN-initiated half (see
    // adminRemoveStudentFromClass's own comment); it settles the
    // student's own class_registrations/charge bookkeeping, which
    // setEnrollment alone never touched.
    await adminRemoveStudentFromClass(id, studentId, null);
  } catch (err) {
    if (wantsJson) return res.status(500).json({ ok: false, error: err.message });
    return res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}&error=` + encodeURIComponent(`Could not update roster: ${err.message}`));
  }
  if (wantsJson) return res.json({ ok: true });
  res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}`);
});

// A real bug report: "when adding or deleting a member from a class
// roster the page refreshes and jumps back to the full class schedule
// grid. It should stay on the class roster and simply the member
// disappears." The Student Roster section's own enrollment/add and
// enrollment/:studentId/remove routes right above already got this exact
// fix a while ago (see their own comments) - these two never did, even
// though a teacher/assistant is just as much a "member" of this same
// roster page. Same wantsJson/renderPartial pattern as those two:
// public/js/class-roster-ajax.js (below) drives both via fetch(), no
// redirect; a plain (non-fetch) form submission still gets the original
// redirect back to the day's grid.
router.post('/class-schedule/classes/:id/staff/add', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
  const memberId = parseInt(req.body.memberId, 10);
  const role = req.body.role === 'assistant' ? 'assistant' : 'teacher';
  try {
    if (memberId) await addStaff(id, memberId, role);
  } catch (err) {
    if (wantsJson) return res.status(500).json({ ok: false, error: err.message });
    return res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}&error=` + encodeURIComponent(`Could not update roster: ${err.message}`));
  }
  if (wantsJson) {
    if (!memberId) return res.json({ ok: true, rowHtml: null });
    const updatedClass = await getClass(id);
    const newStaff = updatedClass.staff.find((s) => s.id === memberId);
    const rowHtml = newStaff
      ? await renderPartial(req.app, 'partials/roster-staff-row', { s: newStaff, removeAction: `/admin/class-schedule/classes/${id}/staff/${newStaff.id}/remove` })
      : null;
    return res.json({ ok: true, rowHtml, addedId: newStaff ? newStaff.id : null });
  }
  res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}`);
});

router.post('/class-schedule/classes/:id/staff/:memberId/remove', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
  try {
    await removeStaff(id, parseInt(req.params.memberId, 10));
  } catch (err) {
    if (wantsJson) return res.status(500).json({ ok: false, error: err.message });
    return res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}&error=` + encodeURIComponent(`Could not update roster: ${err.message}`));
  }
  if (wantsJson) return res.json({ ok: true });
  res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}`);
});

// Combined "+ Add Member" dialog on the View popup's roster - one form,
// role picks whether it enrolls a student or staffs a teacher/assistant.
// Also reachable via fetch() from the class-view-dialog popup itself
// (public/js/class-schedule-view.js) - adding a roster member is
// something an admin does repeatedly in a row while building out a
// class, so that JS submits with Accept: application/json and refreshes
// the popup's own content in place afterward instead of following a
// redirect, which would otherwise bounce back to the bare grid and close
// the popup on every single add. A plain (non-fetch) form submission
// still gets the original redirect - no JS, no problem.
router.post('/class-schedule/classes/:id/roster/add', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');

  try {
    const role = req.body.role;
    if (role === 'student') {
      const studentId = parseInt(req.body.studentId, 10);
      if (studentId) {
        const existingIds = cls.students.map((s) => s.id);
        if (!existingIds.includes(studentId)) await setEnrollment(id, [...existingIds, studentId]);
      }
    } else if (role === 'teacher' || role === 'assistant') {
      const staffId = parseInt(req.body.staffId, 10);
      if (staffId) await addStaff(id, staffId, role);
    }
  } catch (err) {
    // A real bug report: "when adding or deleting new members on edit
    // class popup it goes to an error page." public/js/class-schedule-
    // view.js's fetch()-based Add Member handler falls back to a real
    // form.submit() on ANY non-ok response - before this, that resubmit
    // hit this exact same unguarded code a second time and crashed into
    // server.js's generic catch-all either way, so the fallback never
    // actually helped. Returning a real error here for both paths (JSON
    // for the fetch case, a redirect with the existing error banner for
    // the plain-form fallback) means a genuine failure now surfaces the
    // real reason instead of a blank "Something went wrong" no matter
    // which path handles it.
    if (wantsJson) return res.status(500).json({ ok: false, error: err.message });
    return res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}&error=` + encodeURIComponent(`Could not add member: ${err.message}`));
  }
  if (wantsJson) return res.json({ ok: true });
  res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}`);
});

router.get('/class-schedule/classes/:id/roster/export.csv', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');

  const lines = [toCsvRow(['Name', 'Role', 'Family', 'Age', 'Grade Level', 'Birthday', 'Medical Notes'])];
  cls.staff.forEach((s) => lines.push(toCsvRow([s.name, s.role === 'assistant' ? 'Assistant' : 'Teacher', '', '', '', '', ''])));
  cls.students.forEach((s) =>
    lines.push(
      toCsvRow([
        s.name,
        'Student',
        s.family_name || '',
        ageFromBirthday(s.birthday) ?? '',
        s.grade_level || '',
        s.birthday || '',
        s.medical_notes || '',
      ])
    )
  );

  sendCsv(res, `${cls.class_name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-roster.csv`, lines);
});

// A real request: "When you click on a class it should have a print
// roster button at the top. Pop up asks if you want to include
// medical/allergy information with a check box" - ?medical=1 adds the
// Medical/Allergy Notes column; without it the roster leaves it off.
router.get('/class-schedule/classes/:id/roster/print', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  res.render('class-schedule-roster-print', {
    title: `${cls.class_name} Roster`,
    cls: { ...cls, students: cls.students.map((s) => ({ ...s, age: ageFromBirthday(s.birthday) })) },
    dayLabel: CLASS_DAY_LABELS_FULL[cls.day],
    includeMedical: req.query.medical === '1',
  });
});

// A real request: "the download should be a pdf of exactly how it would
// also look when printing" - same data the Print preview above renders,
// now a PDF built from the exact same -print.ejs view.
router.get('/class-schedule/classes/:id/roster/download.pdf', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  const pdf = await renderViewToPdf(req, 'class-schedule-roster-print', {
    title: `${cls.class_name} Roster`,
    cls: { ...cls, students: cls.students.map((s) => ({ ...s, age: ageFromBirthday(s.birthday) })) },
    dayLabel: CLASS_DAY_LABELS_FULL[cls.day],
    includeMedical: req.query.medical === '1',
    // partials/admin-nav reads isFullAdmin straight off res.locals on a
    // normal res.render() - req.app.render() (what renderViewToPdf uses
    // under the hood) never sees res.locals at all, so it has to be
    // passed through explicitly here or the nav partial throws.
    isFullAdmin: res.locals.isFullAdmin,
  });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${cls.class_name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-roster.pdf"`);
  res.send(pdf);
});

router.get('/class-schedule/classes/:id/roster/import-template.xlsx', requireFullAdmin, (req, res) => {
  const buffer = buildTemplateWorkbook(['Student First Name', 'Student Last Name'], [['Jane', 'Smith'], ['John', 'Smith']]);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="class-roster-import-template.xlsx"');
  res.send(buffer);
});

router.post('/class-schedule/classes/:id/roster/import', requireFullAdmin, upload.single('file'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cls = await getClass(id);
  if (!cls) return res.status(404).send('Not found');
  if (!req.file) {
    return res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}&error=` + encodeURIComponent('Please choose a file to import.'));
  }

  let rows;
  try {
    rows = await readRowsFromFile(req.file.buffer);
  } catch (err) {
    return res.redirect(`/admin/class-schedule/${cls.day}?semesterId=${qsSemester(cls.semester_id)}&error=` + encodeURIComponent('Could not read that file. Please use the example spreadsheet format.'));
  }

  const names = rows
    .map((r) => {
      const lowerMap = {};
      for (const key of Object.keys(r)) lowerMap[key.trim().toLowerCase()] = r[key];
      const first = lowerMap['student first name'] !== undefined ? String(lowerMap['student first name']).trim() : '';
      const last = lowerMap['student last name'] !== undefined ? String(lowerMap['student last name']).trim() : '';
      return [first, last].filter(Boolean).join(' ');
    })
    .filter(Boolean);

  const existingIds = cls.students.map((s) => s.id);
  const addIds = [];
  let skipped = 0;
  for (const name of names) {
    const student = await db.prepare("SELECT id FROM members WHERE LOWER(name) = LOWER(?) AND member_type = 'student' AND active = 1").get(name);
    if (student && !existingIds.includes(student.id) && !addIds.includes(student.id)) addIds.push(student.id);
    else if (!student) skipped++;
  }
  if (addIds.length > 0) await setEnrollment(id, [...existingIds, ...addIds]);

  res.redirect(
    `/admin/class-schedule/${cls.day}?notice=` +
      encodeURIComponent(`Added ${addIds.length} student(s) to "${cls.class_name}"` + (skipped ? `, ${skipped} name(s) not found.` : '.'))
  );
});

const IMPORT_ALIASES = {
  day: ['day'],
  hour: ['hour', 'hour block', 'hour #', 'period'],
  className: ['class name', 'class', 'subject'],
  room: ['room'],
  ageGroup: ['grade', 'grades', 'age group', 'ages', 'age range'],
  startTime: ['class start time', 'start time'],
  endTime: ['class end time', 'end time'],
  description: ['class description', 'description', 'notes'],
  teacher: ['teacher'],
  teacher2: ['2nd teacher'],
  assistant1: ['assistant 1', 'assistant'],
  assistant2: ['assistant 2'],
  assistant3: ['assistant 3'],
};

function normalizeImportRow(row) {
  const lowerMap = {};
  for (const key of Object.keys(row)) lowerMap[key.trim().toLowerCase()] = row[key];
  const out = {};
  for (const [field, aliases] of Object.entries(IMPORT_ALIASES)) {
    for (const alias of aliases) {
      if (lowerMap[alias] !== undefined && String(lowerMap[alias]).trim() !== '') {
        out[field] = String(lowerMap[alias]).trim();
        break;
      }
    }
  }
  return out;
}

function parseExplicitHour(value) {
  const n = parseInt(value, 10);
  return HOUR_POSITIONS.includes(n) ? n : null;
}

// "10:45 AM" -> minutes since midnight, for sorting distinct Start Times
// chronologically (buildAutoHourPositions below) - null if unparseable.
// Tolerates an optional ":SS" seconds component (discarded) - see
// utils/schedule.js's copy of this same regex for why: a spreadsheet cell
// formatted as Excel's h:mm:ss AM/PM reads back as "10:00:00 AM" once
// utils/spreadsheetWorker.js uses formatted text instead of a raw serial,
// and that's a real, common time format, not an edge case to reject.
function parseClockMinutes(value) {
  const m = /^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?\s*$/.exec(String(value || ''));
  if (!m) return null;
  let hour = parseInt(m[1], 10);
  const minute = parseInt(m[2], 10);
  const suffix = m[3] ? m[3].toLowerCase() : null;
  if (suffix === 'pm' && hour !== 12) hour += 12;
  if (suffix === 'am' && hour === 12) hour = 0;
  // A real bug report: "Spring semester is missing all afternoon
  // classes." A spreadsheet time like "1:30" with no am/pm was read as
  // 1:30 in the morning, sorting it ahead of 10:00 and pushing later rows
  // past the day's 4 columns (skipped). Co-op classes never meet 1-6am.
  if (!suffix && hour >= 1 && hour <= 6) hour += 12;
  return hour * 60 + minute;
}

// Stores an imported time with its am/pm spelled out ("1:30" -> "1:30 PM")
// so the grid (which reads a bare "1:30" as morning) puts it in the
// afternoon too. Anything that isn't a clock time is kept as typed.
function normalizeImportTime(value) {
  const raw = String(value || '').trim();
  if (!raw || /[AaPp][Mm]\s*$/.test(raw)) return raw;
  const minutes = parseClockMinutes(raw);
  if (minutes == null) return raw;
  const h24 = Math.floor(minutes / 60);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(minutes % 60).padStart(2, '0')} ${h24 >= 12 ? 'PM' : 'AM'}`;
}

// Hour is meant to be optional: a real external schedule export usually
// has no "which of the day's 4 slots" concept at all - its own "Hour"
// column (if it has one at all) just holds the class's actual clock
// time, same as this app's own Class Start Time column. Whichever of the
// two actually parses as a clock time is the row's effective start time,
// used both for auto-slotting below and (when Class Start Time itself is
// blank) as the value that lands on the new class's own start_time.
function effectiveStartTime(r) {
  return r.startTime || (parseClockMinutes(r.hour) != null ? r.hour : '');
}

// For every row that didn't give an explicit, valid 1-4 Hour, every
// distinct effective start time seen for its day is sorted
// chronologically and slotted into positions 1-4 in order - the same
// fixed 4-slots-per-day model every class already has to fit into, just
// derived instead of manually specified. A 5th+ distinct time in one day
// has nowhere to go and is left unassigned (skipped, same as any other
// unmatched row).
function buildAutoHourPositions(rows) {
  const timesByDay = {};
  for (const r of rows) {
    if (!r.resolvedDay || parseExplicitHour(r.hour) != null) continue;
    const minutes = parseClockMinutes(effectiveStartTime(r));
    if (minutes == null) continue;
    if (!timesByDay[r.resolvedDay]) timesByDay[r.resolvedDay] = new Set();
    timesByDay[r.resolvedDay].add(minutes);
  }
  const positions = {};
  for (const [day, minuteSet] of Object.entries(timesByDay)) {
    positions[day] = {};
    [...minuteSet].sort((a, b) => a - b).forEach((minutes, i) => {
      if (i < HOUR_POSITIONS.length) positions[day][minutes] = HOUR_POSITIONS[i];
    });
  }
  return positions;
}

router.post('/class-schedule/:day/import', requireFullAdmin, requireClassDay, upload.single('file'), async (req, res) => {
  const day = req.params.day;
  // Same "stay on that semester" fix as every other redirect in this
  // file - gridSemesterId echoes back whichever semester's grid Import
  // was opened from (class-schedule-grid.ejs's own hidden field).
  const gridSemesterId = req.body.gridSemesterId || 'none';
  if (!req.file) {
    return res.redirect(`/admin/class-schedule/${day}?semesterId=${gridSemesterId}&error=` + encodeURIComponent('Please choose a file to import.'));
  }

  let rows;
  try {
    rows = (await readRowsFromFile(req.file.buffer)).map(normalizeImportRow).filter((r) => r.className);
  } catch (err) {
    return res.redirect(`/admin/class-schedule/${day}?semesterId=${gridSemesterId}&error=` + encodeURIComponent('Could not read that file. Please use the example spreadsheet format.'));
  }
  // Day tolerates any day-of-week abbreviation, not just the full word
  // (see utils/classDays.js's parseClassDayValue) - falls back to
  // whichever day tab Import was clicked from when the column's blank.
  rows.forEach((r) => { r.resolvedDay = r.day ? parseClassDayValue(r.day) : day; });
  const importSemesterId = /^\d+$/.test(String(req.body.gridSemesterId || '')) ? parseInt(req.body.gridSemesterId, 10) : undefined;
  const autoHourPositions = buildAutoHourPositions(rows);

  // Looked up once instead of once per staff name per row - a real import
  // can name the same handful of parents/student teachers across dozens
  // of rows, and each lookup is otherwise a separate round trip to a
  // remote Supabase/Postgres connection (unlike the old single local
  // SQLite file, network latency on every one of those adds up fast on a
  // large file). Parents, admins, AND students, matching
  // activeMembersForStaff's own "a teen can teach/assist too, and admins
  // are still parents/leaders for this purpose too" scope for the picker.
  const activeStaffByName = new Map(
    (await db.prepare("SELECT id, name FROM members WHERE member_type IN ('parent', 'admin', 'student') AND active = 1").all()).map((p) => [p.name.toLowerCase(), p.id])
  );

  let created = 0;
  let skipped = 0;
  let staffNotFound = 0;
  const touchedDays = new Set();
  for (const r of rows) {
    const rowDay = r.resolvedDay;
    if (!rowDay) { skipped++; continue; }
    const rowStartTime = normalizeImportTime(effectiveStartTime(r));
    const hourPosition = parseExplicitHour(r.hour) ?? (autoHourPositions[rowDay] || {})[parseClockMinutes(rowStartTime)];
    if (!hourPosition) { skipped++; continue; }
    const classId = await createClass({
      day: rowDay,
      hourPosition,
      className: r.className,
      room: r.room,
      ageGroup: r.ageGroup,
      // A same-day/room/name/grade class already imported earlier in this
      // file (a different hour block of what's really one multi-hour
      // class) reuses that class's own color instead of an independently
      // cycled one, so roomGridForDay's adjacent-cell merge (which
      // requires matching color and grade, not just matching name) actually
      // spans them into one cell - see colorForClassName's own comment.
      color: await colorForClassName(rowDay, r.room, r.className, r.ageGroup),
      startTime: rowStartTime,
      endTime: normalizeImportTime(r.endTime),
      description: r.description,
      // Same real bug report: imported classes used to land in whatever
      // semester was the current default, not the one being viewed - a
      // Spring import done while Fall was the default went into Fall.
      ...(importSemesterId !== undefined ? { semesterId: importSemesterId } : {}),
    });
    created++;
    touchedDays.add(rowDay);

    // Teacher + 2nd Teacher + up to 3 Assistants are optional columns - a
    // blank cell just means "no one assigned yet", not a skipped row.
    // Matched against active parents or students by exact (case-
    // insensitive) name, same lookup the roster import above already uses
    // for students. class_staff allows any number of 'teacher'-role rows
    // per class, so a 2nd Teacher is staffed exactly the same way as the
    // first.
    const staffToAdd = [
      { name: r.teacher, role: 'teacher' },
      { name: r.teacher2, role: 'teacher' },
      { name: r.assistant1, role: 'assistant' },
      { name: r.assistant2, role: 'assistant' },
      { name: r.assistant3, role: 'assistant' },
    ].filter((s) => s.name);
    for (const s of staffToAdd) {
      const staffId = activeStaffByName.get(s.name.toLowerCase());
      // skipSync: true - addStaff's default behavior rebuilds the whole
      // day's rosters/schedules from scratch on every call, which is fine
      // for the one-at-a-time admin picker but far too slow to run once
      // per staff member across a whole file (a large import was timing
      // out against a remote Supabase connection because of exactly this -
      // dozens to hundreds of full-day rebuilds instead of one). Synced
      // once per touched day after the loop below instead.
      if (staffId) await addStaff(classId, staffId, s.role, { skipSync: true });
      else staffNotFound++;
    }
  }

  // The grid's own Hour 1-4 column headers are derived live from actual
  // class data on every render (see roomGridForDay in
  // utils/classSchedule.js), not written here - a real bug report: an
  // earlier version of this route wrote a computed label into the stored
  // class_schedule_hours row (based only on this one file's own rows), and
  // that write never got undone or recomputed once its triggering class
  // was later deleted or corrected, leaving a permanently stuck wrong
  // label ("classes not lining up" persisting even after the bad data was
  // fixed). Rely on the live derivation instead of writing anything here.
  for (const d of touchedDays) await syncDayMemberRosters(d);

  res.redirect(
    `/admin/class-schedule/${day}?semesterId=${gridSemesterId}&notice=` +
      encodeURIComponent(
        `Imported ${created} class(es)` +
          (skipped ? `, ${skipped} row(s) skipped.` : '.') +
          (staffNotFound ? ` ${staffNotFound} teacher/assistant name(s) not found.` : '')
      )
  );
});

// The semester a Print/PDF/Export of one day's grid covers - the same
// ?semesterId= the Schedules page's combo picker uses (no param = the
// active kiosk semester, that page's own default; 'none' = classes with no
// semester), plus its title for the printout header and file name.
async function printSemester(req) {
  const requested = comboSemesterId(req);
  const semesterId = requested !== undefined ? requested : await getActiveKioskSemesterId();
  const semester = semesterId ? (await listSemesters({ includeArchived: true })).find((s) => s.id === semesterId) : null;
  const title = semester ? semester.title : semesterId === null ? 'No Semester' : '';
  const slug = title ? `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')}-` : '';
  return { semesterId: semesterId === undefined ? undefined : semesterId, title, slug };
}

router.get('/class-schedule/:day/export.csv', requireAdmin, requireClassDay, async (req, res) => {
  const day = req.params.day;
  const sem = await printSemester(req);
  const grid = await gridForDay(day, sem.semesterId);

  const lines = [toCsvRow(['Hour', 'Class Name', 'Room', 'Age Group', 'Students', 'Teachers', 'Assistants'])];
  grid.forEach((hour) => {
    hour.classes.forEach((cls) => {
      const teachers = cls.staff.filter((s) => s.role === 'teacher').map((s) => s.name).join('; ');
      const assistants = cls.staff.filter((s) => s.role === 'assistant').map((s) => s.name).join('; ');
      lines.push(toCsvRow([hour.label, cls.class_name, cls.room || '', cls.age_group || '', cls.students.length, teachers, assistants]));
    });
  });

  sendCsv(res, `${sem.slug}${day}-class-schedule.csv`, lines);
});

router.get('/class-schedule/:day/print', requireAdmin, requireClassDay, async (req, res) => {
  const day = req.params.day;
  const sem = await printSemester(req);
  res.render('admin-class-schedule-print', {
    title: `${sem.title ? sem.title + ' · ' : ''}${CLASS_DAY_LABELS_FULL[day]} Schedule`,
    dayLabel: CLASS_DAY_LABELS_FULL[day],
    semesterTitle: sem.title,
    // Room-by-hour grid (same shape the on-screen grid uses) - not the
    // hour-only gridForDay - so the printout keeps room number as its own
    // grid column instead of just a line of text inside each card.
    roomGrid: await roomGridForDay(day, sem.semesterId),
    colorKey: await colorKeyEntries(COLOR_PALETTE),
  });
});

// A real request: "the download should be a pdf of exactly how it would
// also look when printing" - same data the Print preview above renders,
// now a PDF built from the exact same -print.ejs view.
router.get('/class-schedule/:day/download.pdf', requireAdmin, requireClassDay, async (req, res) => {
  const day = req.params.day;
  const sem = await printSemester(req);
  const pdf = await renderViewToPdf(req, 'admin-class-schedule-print', {
    title: `${sem.title ? sem.title + ' · ' : ''}${CLASS_DAY_LABELS_FULL[day]} Schedule`,
    dayLabel: CLASS_DAY_LABELS_FULL[day],
    semesterTitle: sem.title,
    roomGrid: await roomGridForDay(day, sem.semesterId),
    colorKey: await colorKeyEntries(COLOR_PALETTE),
    // See the roster/download.pdf route's own comment above on why this
    // has to be passed through by hand for req.app.render().
    isFullAdmin: res.locals.isFullAdmin,
  });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${sem.slug}${day}-class-schedule.pdf"`);
  res.send(pdf);
});

// A real request: substitute plans on a class, next to its lessons -
// Co-op Admin can manage any class's (routes/substitutePlanRoutes.js).
mountSubstitutePlanRoutes(router, {
  pathPrefix: '/class-schedule/classes',
  middleware: [requireFullAdmin],
  pathFor: (classId) => `/admin/class-schedule/classes/${classId}/substitute-plan`,
  loadClass: (req) => getClass(parseInt(req.params.id, 10)),
  onForbidden: (res) => res.status(404).render('404', { title: 'Not Found' }),
  view: 'admin-class-substitute-plan',
});

module.exports = router;
