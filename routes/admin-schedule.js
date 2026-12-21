const express = require('express');
const { listAccountingCategories } = require('../utils/events');
const router = express.Router();
const multer = require('../utils/stagedMulter');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const requireAdmin = require('../middleware/requireAdmin');
const requireFullAdmin = require('../middleware/requireFullAdmin');
const { isValidISODate, easternInputToUtcText, utcTextToEasternInput, formatTimestamp, todayISO, weekdayOf } = require('../utils/dates');
const { listWindows, createWindow, updateWindow, deleteWindow, cloneRegistrationWindowsFromMostRecentSemester } = require('../utils/registrationWindows');
const { sendCsv, toCsvRow, buildTemplateWorkbook, readRowsFromFile } = require('../utils/spreadsheet');
const { schedulesForMembers, scheduleMembers, memberScheduleTables } = require('../utils/schedule');
const { memberScheduleCards, resolveScheduleSemester, participatingMembers, CARD_WIDTH: SCHEDULE_CARD_WIDTH, CARD_HEIGHT: SCHEDULE_CARD_HEIGHT } = require('../utils/memberScheduleCards');
const { sendMemberSchedules, sortFamilyForPrint } = require('../utils/memberScheduleOutput');
const { byLastName, allFamilies } = require('../utils/members');
const { allClassRegistrationActions, buildClassRegistrationLogExportCsvLines, classRegistrationLogRows } = require('../utils/classRegistration');
const { classRegistrationLogLocals } = require('../utils/classRegistrationLogPage');
const { renderViewToPdf } = require('../utils/pdfRender');
const {
  CLASS_DAYS,
  CLASS_DAY_LABELS_FULL: CLASS_DAY_LABELS,
  CLASS_DAY_WEEKDAY_FULL,
  parseClassDayValue,
  listClassSchedules,
  setSemesterScheduleVisibility,
  listActiveClassDays,
  createClassSchedule,
  updateClassSchedule,
  deleteClassSchedule,
  hoursForDay,
  roomGridForDay,
  roomsForDay,
  GRADE_LEVELS,
  AGE_OPTIONS,
  COLOR_PALETTE,
  activeMembersForStaff,
  absentMemberIdsForDate,
  setEnrollment,
  addStaff,
  syncDayMemberRosters,
  listSemesters,
  createSemester,
  renameSemester,
  setSemesterFeesDueDate,
  deleteSemester,
  classGlobalSettings,
  saveClassGlobalSettings,
  listScheduleCombos,
  setSemesterArchived,
  allClassesList,
} = require('../utils/classSchedule');
const { comboSemesterId, qsSemester, findComboId } = require('../utils/scheduleComboLinks');
const { colorKeyRows } = require('../utils/classColorKey');
const { assignMissingSemesterData } = require('../utils/semesterAssignment');
const { CARD_WIDTH, CARD_HEIGHT } = require('../utils/scheduleCardBadge');
const { SCHEDULE_CARD_SAFE_INSET } = require('../utils/duplexPrint');
const { scheduleCardDataForMembers, getScheduleCardTemplate } = require('../utils/scheduleCardData');
const NameTagRenderCore = require('../public/js/name-tag-render-core');
const { imageFileFilter, spreadsheetFileFilter } = require('../utils/uploads');
const { sweepScheduleCardImages } = require('../utils/designImageGC');
const { createStorageClient, publicUrl } = require('../utils/storage');
const { saveUpload } = require('../utils/uploadBackend');
const { getActiveKioskSemesterId, setActiveKioskSemesterId } = require('../utils/kioskSettings');

const uploadScheduleImport = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 }, fileFilter: spreadsheetFileFilter });

const DESIGN_IMAGE_DIR = path.join(__dirname, '..', 'public', 'uploads', 'schedule-cards');
const SCHEDULE_CARD_IMAGES_BUCKET = 'schedule-card-images';
const storageClient = createStorageClient();
// Only needed as a local-disk fallback - a serverless deployment's
// filesystem is read-only outside /tmp, so this must not run when
// Storage is actually configured.
if (!storageClient && !fs.existsSync(DESIGN_IMAGE_DIR)) {
  try {
    fs.mkdirSync(DESIGN_IMAGE_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${DESIGN_IMAGE_DIR}:`, err.message);
  }
}

const uploadDesignImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: imageFileFilter,
});

const SPECIAL_SCHEDULE_TABS = ['members', 'settings', 'classregistrationlog', 'staffregistrationlog'];

const SETTINGS_SUBTABS = ['general', 'registration-schedule'];
const MEMBER_TYPE_FILTERS = ['student', 'parent'];
// Member Schedules' name grid: 3 columns of up to 30 names per page.
const NAME_COLUMNS = 3;
const NAMES_PER_PAGE = 90;

// The Member Schedules tab's Filter popup (?type=/?familyId=/?memberId=)
// - shared by the list itself and its Export/PDF/Print, so all four
// always cover exactly the same members. A Parent-filtered (or
// unfiltered) view includes admin/leader members too (see the list
// route's own comment).
function memberScheduleFilters(req) {
  const typeFilter = MEMBER_TYPE_FILTERS.includes(req.query.type) ? req.query.type : '';
  const memberType = typeFilter === 'student' ? 'student' : typeFilter === 'parent' ? ['parent', 'admin'] : ['student', 'parent', 'admin'];
  const selectedMemberId = req.query.memberId ? parseInt(req.query.memberId, 10) || null : null;
  // "add to the filter, filter by family name. then you can see the whole
  // families schedules at once" - a real request.
  const selectedFamilyId = req.query.familyId ? parseInt(req.query.familyId, 10) || null : null;
  const filters = { memberType, memberId: selectedMemberId || undefined, familyId: selectedFamilyId || undefined };
  return { typeFilter, memberType, selectedMemberId, selectedFamilyId, filters };
}

// Members for the Export/PDF/Print routes below - a family filter prints
// parents first, then students oldest first (see sortFamilyForPrint).
async function memberScheduleOutputMembers(req) {
  const { filters, selectedFamilyId } = memberScheduleFilters(req);
  const { semesterId } = await resolveScheduleSemester(req.query.semesterId);
  const members = await participatingMembers(await scheduleMembers(filters), semesterId);
  return selectedFamilyId ? sortFamilyForPrint(members) : members;
}

// A real request: "I need to be able to switch between semester views
// on... classes." The Classes grid itself still loads every class for
// the day regardless of semester and filters client-side (the Filter
// popup's own Semester dropdown, public/js/class-schedule-filters.js) -
// not yet converted to a real per-semester query, unlike Floater
// Assignments/Setup-Cleanup's own full per-combo data swap. The new
// Semester/Day combo picker above the grid still gives the same "Fall
// 2026 - Monday" navigation everywhere else has, by pre-selecting that
// same Filter dropdown to match (see class-schedule-grid.ejs's own
// comment) rather than re-querying. resolveSemesterId mirrors routes/
// admin-setup.js's own helper, for pages here (Settings' own Day
// Settings/General tabs, Risk-equivalent spots) that need the combo
// picker's effective semester without a single authoritative row of
// their own to read it back off.
async function resolveSemesterId(semesterId) {
  return semesterId !== undefined ? semesterId : await getActiveKioskSemesterId();
}

// utils/days.js's own defaultDateFor is still Monday/Wednesday-only (see
// that file's header comment) - this is its exact same "only meaningful
// when today itself falls on the given day" logic, just keyed off the
// full 7-day CLASS_DAY_WEEKDAY_FULL instead, so viewing a newly-activated
// day's (e.g. Tuesday) own grid on an actual Tuesday still defaults the
// date picker to today instead of silently landing on no date at all.
function defaultDateForClassDay(day) {
  const today = todayISO();
  return weekdayOf(today) === CLASS_DAY_WEEKDAY_FULL[day] ? today : '';
}

// Member Schedules' family list: the filtered members grouped by family,
// titled by the family's primary parent. Returns [{ key, primaryName,
// familyName, members }] sorted by primaryName's last name.
async function groupMembersByPrimaryParent(members) {
  const familyIds = [...new Set(members.map((m) => m.family_id).filter((id) => id != null))];
  const families = familyIds.length
    ? await db.prepare(`SELECT id, name FROM families WHERE id IN (${familyIds.map(() => '?').join(',')})`).all(...familyIds)
    : [];
  const parents = familyIds.length
    ? await db
        .prepare(
          `SELECT id, name, family_id, is_primary_parent FROM members WHERE active = 1 AND member_type IN ('parent', 'admin') AND family_id IN (${familyIds.map(() => '?').join(',')}) ORDER BY is_primary_parent DESC, id`
        )
        .all(...familyIds)
    : [];
  const familyName = new Map(families.map((f) => [f.id, f.name]));
  const primaryByFamily = new Map();
  parents.forEach((p) => { if (!primaryByFamily.has(p.family_id)) primaryByFamily.set(p.family_id, p); });

  const groups = new Map();
  for (const m of members) {
    const key = m.family_id != null ? `f${m.family_id}` : `m${m.id}`;
    if (!groups.has(key)) {
      const primary = m.family_id != null ? primaryByFamily.get(m.family_id) : null;
      const fam = m.family_id != null ? familyName.get(m.family_id) : null;
      groups.set(key, { key, familyId: m.family_id, primaryName: primary ? primary.name : fam ? `${fam} Family` : m.name, sortName: primary ? primary.name : fam || m.name, familyName: fam || null, members: [] });
    }
    groups.get(key).members.push(m);
  }
  // Inside a family: the primary parent first, then other parents, then students.
  const rank = (m, g) => {
    const primary = g.familyId != null ? primaryByFamily.get(g.familyId) : null;
    if (primary && m.id === primary.id) return 0;
    return m.member_type === 'student' ? 2 : 1;
  };
  for (const g of groups.values()) g.members.sort((a, b) => rank(a, g) - rank(b, g) || byLastName(a, b));
  return [...groups.values()].sort((a, b) => byLastName({ name: a.sortName }, { name: b.sortName }));
}

router.get('/schedule', requireAdmin, async (req, res) => {
  // A real request: "merge Parent + Student Schedules tabs into 'Member
  // Schedules' with filter popup" - the two separate top-level tabs are
  // now one Member Schedules tab with a Filter popup (Member Type: All/
  // Students/Parents, see the ?type= handling below) instead. Old
  // ?tab=students / ?tab=parents links (bookmarks, the Member profile's
  // own "back to Schedules" link - see returnType below) still work,
  // redirected to the merged tab with the matching type filter carried
  // over so nothing that used to point at just parents (or just
  // students) suddenly shows everyone.
  if (req.query.tab === 'students' || req.query.tab === 'parents') {
    const qs = new URLSearchParams(req.query);
    qs.set('tab', 'members');
    qs.set('type', req.query.tab === 'students' ? 'student' : 'parent');
    return res.redirect('/admin/schedule?' + qs.toString());
  }

  // Registration Schedule used to be its own Settings sub-tab, then got
  // folded into Settings > Semester ("this settings is done through the
  // semester tab"), and a later real request ("Add a semester settings
  // should be under the gear settings icon at the top. This tab should
  // be called registration schedule and just have those features")
  // split them again: the Semesters list itself moved to /admin/settings
  // (see routes/admin.js's own 'semesters' tab), and this Settings tab
  // was renamed Registration Schedule and now holds only the windows
  // feature. Both old ?settingsTab=registration and ?settingsTab=semester
  // bookmarks still land somewhere sensible instead of silently falling
  // back to General; an old ?settingsTab=days bookmark (Day Settings,
  // fully retired - see partials/semester-manager.ejs's own "Add a
  // Schedule" day checkboxes and the new Add/Edit Class Schedule Grid
  // popup, which cover what it used to) just lands on General.
  if (req.query.tab === 'settings' && (req.query.settingsTab === 'registration' || req.query.settingsTab === 'semester')) {
    const qs = new URLSearchParams(req.query);
    qs.set('settingsTab', 'registration-schedule');
    return res.redirect('/admin/schedule?' + qs.toString());
  }
  if (req.query.tab === 'settings' && req.query.settingsTab === 'days') {
    const qs = new URLSearchParams(req.query);
    qs.set('settingsTab', 'general');
    return res.redirect('/admin/schedule?' + qs.toString());
  }

  // A real request: "Full 7 day expansion so multiple semesters can be
  // created and managed... now day settings." The day-tab list is no
  // longer the hardcoded Monday/Wednesday pair - it's every day of the
  // week that's ever been activated via a class_schedules row (Settings >
  // Day Settings, below), in calendar order. ?tab=monday/?tab=wednesday
  // keep working exactly as before since those two are always seeded.
  const activeDays = await listActiveClassDays();
  const defaultTab = activeDays[0] || 'monday';
  let tab = SPECIAL_SCHEDULE_TABS.includes(req.query.tab) || activeDays.includes(req.query.tab) ? req.query.tab : defaultTab;

  // Member Schedules and Settings are both full-Admin-only. A Co-op
  // Admin only gets the read-only day grid.
  if ((tab === 'members' || tab === 'settings') && !res.locals.isFullAdmin) {
    tab = defaultTab;
  }

  if (CLASS_DAYS.includes(tab)) {
    const selectedDate = isValidISODate(req.query.date) ? req.query.date : defaultDateForClassDay(tab);
    const combos = await listScheduleCombos({ includeUnlabeledClasses: true });
    const resolvedSemesterId = await resolveSemesterId(comboSemesterId(req));
    // A real bug report: "Spring Monday should not be in the dropdown. It
    // has been deleted under semesters." A day the semester no longer has
    // goes to that semester's first day instead of a grid that's gone.
    if (resolvedSemesterId != null && !findComboId(combos, tab, resolvedSemesterId)) {
      const firstDay = combos.find((c) => c.semesterId === resolvedSemesterId);
      if (firstDay) return res.redirect(`/admin/schedule?tab=${firstDay.day}&semesterId=${resolvedSemesterId}`);
    }
    return res.render('admin-schedule', {
      title: 'Schedules',
      tab,
      topTab: 'schedules',
      day: tab,
      dayLabel: CLASS_DAY_LABELS[tab],
      activeDays,
      classDayLabels: CLASS_DAY_LABELS,
      combos,
      selectedComboId: findComboId(combos, tab, resolvedSemesterId),
      selectedSemesterId: qsSemester(resolvedSemesterId),
      // A real request: "create a new schedule grid, choose a semester/
      // day, choose column titles and row titles" - each combo's own
      // hours/rooms, falling back to the day's shared/derived versions
      // until that combo has actually had its own grid customized (see
      // utils/classSchedule.js's own hoursForDay/roomGridForDay/
      // roomsForDay). A class never tagged with a semester still shows
      // up no matter which real semester is selected - only explicitly
      // picking "No Semester" narrows to just those.
      hours: await hoursForDay(tab, resolvedSemesterId),
      roomGrid: await roomGridForDay(tab, resolvedSemesterId),
      rooms: await roomsForDay(tab, resolvedSemesterId),
      gradeLevels: GRADE_LEVELS,
      ageOptions: AGE_OPTIONS,
      colorPalette: COLOR_PALETTE,
      colorKeyRows: await colorKeyRows(COLOR_PALETTE),
      availableStaff: await activeMembersForStaff(),
      sections: await db.prepare('SELECT * FROM sections ORDER BY name').all(),
      selectedDate,
      absentIds: await absentMemberIdsForDate(selectedDate),
      // Needed for the Bulk Edit dialog's own semester dropdown (a real
      // request), which didn't previously exist on this tab (only the
      // Settings tab had the semester list before).
      accountingCategories: await listAccountingCategories(),
      semesters: await listSemesters(),
      // Create Class's own Lock by grade/age boxes show as locked when
      // Class Settings locks every class that way.
      classSettings: await classGlobalSettings(),
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  // Schedules > Settings tab - a real request rebuilt this entirely into
  // "Co-op Class Settings": genuinely co-op-wide settings only (age/grade
  // restriction defaults, Enable Parent/Volunteer Registration,
  // cancellation policy, credit adjustments), Semesters (a co-op-wide
  // list of titles), and Registration Schedule (already co-op-wide).
  // Registration Open, Parents Can Complete Lessons, Parents Can Use
  // Class Chat, and Semester assignment are all per-class now and live on
  // each class's own Details tab instead (views/admin-class-schedule-
  // manage.ejs) - no more per-class table on this page at all.
  //
  // A real request: "There needs to be tabs for this page general,
  // semester, registration schedule. Move all those features to there
  // designated pages only" - the three sections used to all render
  // stacked on one long page; now each one only renders under its own
  // sub-tab.
  if (tab === 'settings') {
    const settingsTab = SETTINGS_SUBTABS.includes(req.query.settingsTab) ? req.query.settingsTab : 'general';
    const windowRows = await listWindows();
    return res.render('admin-schedule', {
      title: 'Co-op Class Settings',
      tab,
      topTab: 'settings',
      settingsTab,
      dayLabels: CLASS_DAY_LABELS,
      windows: windowRows.map((w) => ({
        ...w,
        opensLabel: formatTimestamp(w.opens_at),
        closesLabel: formatTimestamp(w.closes_at),
        opensInput: utcTextToEasternInput(w.opens_at),
        closesInput: utcTextToEasternInput(w.closes_at),
      })),
      sections: await db.prepare('SELECT * FROM sections ORDER BY name').all(),
      semesters: await listSemesters(),
      classSettings: await classGlobalSettings(),
      // Registration Schedule's own Add/Edit Window dialog - the Schedule
      // Grid dropdown (partials/registration-window-form.ejs) needs the
      // full list to offer, alongside the semesters fetched just above.
      classSchedules: await listClassSchedules(),
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  // A real request: "Class Registration log should look like this" -
  // one flat table (views/partials/class-registration-log.ejs), same as
  // Logs > Class Registration.
  if (tab === 'classregistrationlog') {
    return res.render('admin-schedule', {
      title: 'Class Registration Log',
      tab,
      topTab: 'classregistrationlog',
      ...(await classRegistrationLogLocals(req, { formAction: '/admin/schedule', tabParam: 'classregistrationlog', exportBase: '/admin/schedule/classregistrationlog', isFullAdmin: res.locals.isFullAdmin })),
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  // A real request: "Class registration log should also track teacher and
  // assistant signups" / "Let's seperate the pages. One for student class
  // registration log and a teacher/assistant registration log".
  if (tab === 'staffregistrationlog') {
    return res.render('admin-schedule', {
      title: 'Teacher/Assistant Registration Log',
      tab,
      topTab: 'staffregistrationlog',
      ...(await require('../utils/classRegistrationLogPage').staffRegistrationLogLocals(req, { formAction: '/admin/schedule', tabParam: 'staffregistrationlog', exportBase: '/admin/schedule/staffregistrationlog' })),
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  // Member Schedules: every active member matching the Filter popup's
  // Member Type choice (All/Students/Parents - see the dialog in
  // admin-schedule.ejs), shown as their actual Schedule Card (same
  // design/rendering as the printable card - see partials/name-tag-
  // badge.ejs), laid out side by side in alphabetical-by-last-name order.
  // The old free-text search is a dropdown of every name matching the
  // current type filter, jumping straight to one person's card via the
  // memberId filter scheduleList already supports. A Parent-filtered (or
  // unfiltered) view includes admin/leader members too - a real bug
  // report: "when viewing parent schedules under parent tab it won't
  // show admins. wherever there is a parent filter it should include
  // admins too." Admins regularly teach/assist/floater/staff a team just
  // like any other adult, so their own schedule belongs here.
  const { typeFilter, memberType, selectedMemberId, selectedFamilyId, filters } = memberScheduleFilters(req);

  // A real request: "Each member's schedule should look like this image"
  // - each member is now the shared Class Details / Location/ Instructor
  // / Price table (partials/member-schedule-table.ejs) instead of their
  // designed Schedule Card (that card still lives on Design > Print).
  // Only the current page's members get their table computed.
  // Only families teaching, assisting or with a student in a class this
  // semester (see participatingMembers).
  const { semesters, semesterId } = await resolveScheduleSemester(req.query.semesterId);
  const members = await participatingMembers(await scheduleMembers(filters), semesterId);

  const memberTypes = Array.isArray(memberType) ? memberType : [memberType];
  const allNames = (
    await participatingMembers(
      await db
        .prepare(`SELECT id, name, family_id FROM members WHERE active = 1 AND member_type IN (${memberTypes.map(() => '?').join(', ')})`)
        .all(...memberTypes),
      semesterId
    )
  ).sort(byLastName);

  // A real request: "When you click on member schedules it should show a
  // list of primary parent name and a dropdown to show the families
  // schedules." The filtered members are grouped by family, each family
  // listed under its primary parent's name (the family's first parent if
  // none is marked primary, or the family name), sorted by that name's
  // last name; a member with no family is their own entry. A page is 25
  // families, and only those families' tables are computed.
  const familyGroups = await groupMembersByPrimaryParent(members);
  // A later real request: "the first page should be this. Three columns of
  // names side by side. ABC order by last name ... Each column should only
  // have about 30 names ... When you click on the name (which should be
  // primary parent) it will expand and show the schedules for everyone in
  // that family." A page is up to 90 families (3 columns of 30), filled
  // down column 1 first, then 2, then 3, with the rows split evenly.
  // ?open=<group key> opens one family; only its cards are computed. A
  // Filter that narrows to one family opens it straight away.
  const page = Math.min(Math.max(1, parseInt(req.query.page, 10) || 1), Math.max(1, Math.ceil(familyGroups.length / NAMES_PER_PAGE)));
  const totalPages = Math.max(1, Math.ceil(familyGroups.length / NAMES_PER_PAGE));
  const pageGroups = familyGroups.slice((page - 1) * NAMES_PER_PAGE, page * NAMES_PER_PAGE);
  const nameRows = Math.ceil(pageGroups.length / NAME_COLUMNS);
  const nameColumns = Array.from({ length: NAME_COLUMNS }, (_, i) => pageGroups.slice(i * nameRows, (i + 1) * nameRows)).filter((col) => col.length);
  const openAllFamilies = familyGroups.length === 1;
  const openKey = openAllFamilies ? familyGroups[0].key : typeof req.query.open === 'string' ? req.query.open : '';
  const openGroups = familyGroups.filter((g) => g.key === openKey);
  // A later real request: "Member schedules should look like the
  // schedule card on the back of name tags ... Add filter by semester to
  // the filter buttons." Each member is their designed Schedule Card
  // again (utils/memberScheduleCards.js), for the Filter popup's chosen
  // semester (the current default semester until one is picked).
  const pageCards = await memberScheduleCards(openGroups.flatMap((g) => g.members), { semesterId });
  const cardByMemberId = new Map(pageCards.map((c) => [c.member.id, c]));
  const familySchedules = openGroups.map((g) => ({ ...g, cards: g.members.map((m) => cardByMemberId.get(m.id)).filter(Boolean) }));
  // A real request: "When you click on a name the page should not refresh
  // the schedule should simply appear." public/js/member-schedules-grid.js
  // asks for just the opened family (?fragment=1) and swaps it in.
  if (req.query.fragment === '1') {
    return res.render('partials/member-schedule-families', {
      familySchedules,
      cardWidth: SCHEDULE_CARD_WIDTH,
      cardHeight: SCHEDULE_CARD_HEIGHT,
      printSemesterId: semesterId,
    });
  }

  res.render('admin-schedule', {
    title: 'Schedules',
    tab,
    topTab: tab,
    typeFilter,
    tables: pageCards,
    familySchedules,
    nameColumns,
    nameRows,
    openKey,
    semesters,
    selectedSemesterId: semesterId,
    explicitSemester: semesters.some((x) => String(x.id) === String(req.query.semesterId)),
    cardWidth: SCHEDULE_CARD_WIDTH,
    cardHeight: SCHEDULE_CARD_HEIGHT,
    openAllFamilies,
    totalCount: familyGroups.length,
    page,
    totalPages,
    allNames,
    selectedMemberId,
    families: await allFamilies(),
    selectedFamilyId,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

// --- Classes > Settings > Semester: Registration Schedule (staged,
// schedule-grid/sections/action-type-targeted class registration windows -
// see utils/registrationWindows.js's own header comment). A real
// request: "main admin, classes, settings. Add registration schedule. Be
// able to control who can signup on each schedule grid monday/Wednesday.
// Date, time and section and open for teacher or assistant registration" -
// a follow-up confirmed this should live under Co-op Admin's own Classes >
// Settings tab (class settings always live here), not a separate Main
// Admin page, and should gate everyone who registers for a class
// (parents/students/teachers), not just teacher/assistant. Later
// requests: replaced the generic role dropdown with 4 specific
// action-type checkboxes (parents registering to teach/assist, parents
// registering their own student, students registering themselves - none
// checked means every action, same as every other "empty means
// unrestricted" field here); let Sections be multi-selected instead of
// just one; swapped the day-only Schedule Grid picker for the actual
// class_schedules catalog (its own admin-given titles); turned "Add a
// Window" into a button+popup and added an Edit button next to Delete;
// and finally folded this whole section into Settings > Semester,
// dropping its own separate sub-tab ("this settings is done through the
// semester tab").
router.post('/schedule/registration-windows', requireFullAdmin, async (req, res) => {
  const label = (req.body.label || '').trim();
  const opensAt = easternInputToUtcText(req.body.opensAt);
  const closesAt = easternInputToUtcText(req.body.closesAt);
  const back = '/admin/schedule?tab=settings&settingsTab=registration-schedule';
  if (!label || !opensAt) {
    return res.redirect(back + '&error=' + encodeURIComponent('A label and an opens-at date/time are required.'));
  }
  await createWindow({
    label,
    opensAt,
    closesAt,
    classScheduleIds: [].concat(req.body.classScheduleIds || []).map((id) => Number(id)).filter(Boolean),
    sectionIds: [].concat(req.body.sectionIds || []).map((id) => Number(id)).filter(Boolean),
    actionTypes: [].concat(req.body.actionTypes || []),
  });
  res.redirect(back + '&notice=' + encodeURIComponent('Registration window added.'));
});

router.post('/schedule/registration-windows/:id/update', requireFullAdmin, async (req, res) => {
  const label = (req.body.label || '').trim();
  const opensAt = easternInputToUtcText(req.body.opensAt);
  const closesAt = easternInputToUtcText(req.body.closesAt);
  const back = '/admin/schedule?tab=settings&settingsTab=registration-schedule';
  if (!label || !opensAt) {
    return res.redirect(back + '&error=' + encodeURIComponent('A label and an opens-at date/time are required.'));
  }
  await updateWindow(req.params.id, {
    label,
    opensAt,
    closesAt,
    classScheduleIds: [].concat(req.body.classScheduleIds || []).map((id) => Number(id)).filter(Boolean),
    sectionIds: [].concat(req.body.sectionIds || []).map((id) => Number(id)).filter(Boolean),
    actionTypes: [].concat(req.body.actionTypes || []),
  });
  res.redirect(back + '&notice=' + encodeURIComponent('Registration window updated.'));
});

router.post('/schedule/registration-windows/:id/delete', requireFullAdmin, async (req, res) => {
  await deleteWindow(req.params.id);
  res.redirect('/admin/schedule?tab=settings&settingsTab=registration-schedule&notice=' + encodeURIComponent('Registration window removed.'));
});

// --- Classes > Settings: Semesters - a real request: "Overall class
// settings. Add a place to create and add new semester titles." Just a
// title list; each class's own semester assignment is its own dropdown
// on that class's own Details tab (views/admin-class-schedule-manage.ejs).
// A later request put an "Add/Edit Semester" button directly on the
// Monday/Wednesday Classes page too (views/partials/class-schedule-grid.
// ejs's own dialog) - every route here honors an optional ?back= so that
// dialog's own forms land the admin back on the day grid they opened it
// from instead of always bouncing to the Settings tab.
function semesterSettingsBack(req) {
  const back = req.body.back || req.query.back;
  return back && (back.startsWith('/admin/schedule') || back.startsWith('/admin/settings')) ? back : '/admin/settings?tab=semesters';
}

// days[] is the "Add a Schedule" checkbox group (a real request: "then a
// section for add a schedule. check boxes to select the days of the week
// it will be. then the choose semester/day dropdowns on every page will
// show the new semester separately for each day selected") - creating a
// semester now also creates one class_schedules row per checked day in
// the same step, instead of needing a separate trip to Day Settings for
// each one.
function checkedClassDays(req) {
  return [].concat(req.body.days || []).filter((d) => CLASS_DAYS.includes(d));
}

router.post('/schedule/semesters', requireFullAdmin, async (req, res) => {
  const back = semesterSettingsBack(req);
  const sep = back.includes('?') ? '&' : '?';
  try {
    const semester = await createSemester(req.body.title);
    await setSemesterFeesDueDate(semester.id, req.body.feesDueDate);
    const visibility = { visibleToMembers: req.body.visibleToMembers === '1', visibleToPublic: req.body.visibleToPublic === '1' };
    for (const day of checkedClassDays(req)) {
      await createClassSchedule({ title: `${semester.title} - ${CLASS_DAY_LABELS[day]}`, dayOfWeek: day, semesterId: semester.id, ...visibility });
    }
    // The Setup/Cleanup task list needs no copy - every semester shares
    // the same one (utils/taskList.js taskListSectionsForDay).
    // A real request: "also the registration schedule settings [should
    // copy over to new semesters]" - see cloneRegistrationWindowsFromMostRecentSemester's own comment.
    await cloneRegistrationWindowsFromMostRecentSemester(semester.id);
  } catch (err) {
    return res.redirect(back + sep + 'error=' + encodeURIComponent(err.message));
  }
  res.redirect(back + sep + 'notice=' + encodeURIComponent('Semester added.'));
});

// A real request: "add button for orientation settings to link training"
// and "on class page add a button that says add/edit semester" both
// assumed an existing semester could be renamed, not just added/deleted -
// the "Edit" half of "Add/Edit Semester" this button is named for. Now
// also edits which days the semester covers (clicking a semester's title
// in the list opens its title + day checkboxes, same shape as Add a
// Semester) - a newly-checked day creates its own class_schedules row, an
// unchecked one removes it AND that semester's classes on that day (a
// real request: "Spring Monday co-op was removed from semester settings.
// All of the classes for that were on Monday ... should have been
// automatically deleted"). The form warns with the class count first.
router.post('/schedule/semesters/:id/update', requireFullAdmin, async (req, res) => {
  const back = semesterSettingsBack(req);
  const sep = back.includes('?') ? '&' : '?';
  const semesterId = parseInt(req.params.id, 10);
  let removedClasses = 0;
  try {
    await renameSemester(semesterId, req.body.title);
    await setSemesterFeesDueDate(semesterId, req.body.feesDueDate);
    // "a setting to make it the current default semester" - the same
    // setting as Settings > Kiosk (name tags/schedule cards follow it).
    if (req.body.makeCurrent === '1') await setActiveKioskSemesterId(semesterId);
    const semester = (await listSemesters({ includeArchived: true })).find((s) => s.id === semesterId);
    const existing = (await listClassSchedules()).filter((cs) => cs.semester_id === semesterId);
    const days = checkedClassDays(req);
    for (const day of days) {
      if (!existing.some((cs) => cs.day_of_week === day)) {
        await createClassSchedule({ title: `${semester.title} - ${CLASS_DAY_LABELS[day]}`, dayOfWeek: day, semesterId });
      }
    }
    // An unchecked day goes away with that semester's classes on it
    // (deleteClassSchedule - the form warns first, with the count).
    for (const cs of existing) {
      if (!days.includes(cs.day_of_week)) removedClasses += await deleteClassSchedule(cs.id);
    }
    // Show schedule to members / on the public website - every day of
    // this semester at once.
    await setSemesterScheduleVisibility(semesterId, { visibleToMembers: req.body.visibleToMembers === '1', visibleToPublic: req.body.visibleToPublic === '1' });
  } catch (err) {
    return res.redirect(back + sep + 'error=' + encodeURIComponent(err.message));
  }
  const removedNote = removedClasses ? ` Removed ${removedClasses} class${removedClasses === 1 ? '' : 'es'} on the unchecked day${removedClasses === 1 ? '' : 's'}.` : '';
  res.redirect(back + sep + 'notice=' + encodeURIComponent('Semester updated.' + removedNote));
});

router.post('/schedule/semesters/:id/delete', requireFullAdmin, async (req, res) => {
  const back = semesterSettingsBack(req);
  const sep = back.includes('?') ? '&' : '?';
  await deleteSemester(req.params.id);
  res.redirect(back + sep + 'notice=' + encodeURIComponent('Semester removed.'));
});

// A real request: "Settings gear. Semesters. Add an archive icon to each
// semester... All classes, rosters, class chats, and registration will be
// archived for this semester and will not show up on ANY portals. Be able
// to unarchive a semester. Be able to simply view anything from an
// archived semester." Archiving only sets semesters.archived_at - nothing
// is moved or deleted - so Unarchive brings everything back exactly as it
// was. utils/classSchedule.js's NOT_IN_ARCHIVED_SEMESTER_SQL is the filter.
router.post('/schedule/semesters/:id/archive', requireFullAdmin, async (req, res) => {
  const back = semesterSettingsBack(req);
  const sep = back.includes('?') ? '&' : '?';
  const semesterId = parseInt(req.params.id, 10);
  const semester = (await listSemesters({ includeArchived: true })).find((s) => s.id === semesterId);
  if (!semester) return res.redirect(back + sep + 'error=' + encodeURIComponent('That semester no longer exists.'));
  await setSemesterArchived(semesterId, true);
  // A real request: archiving a semester archives "everything about that
  // semester". If it was the current default semester, every page (and
  // the kiosk) moves on to the newest semester still active, so nothing
  // keeps opening on the archived one.
  let kioskNote = '';
  if ((await getActiveKioskSemesterId()) === semesterId) {
    const next = (await listSemesters())[0] || null;
    await setActiveKioskSemesterId(next ? next.id : null);
    kioskNote = next ? ` "${next.title}" is now the current default semester.` : ' There is no other active semester to make the current default.';
  }
  res.redirect(back + sep + 'notice=' + encodeURIComponent(`Archived "${semester.title}". Its classes, teacher views, schedule grids, floater assignments, setup/cleanup, attendance and registrations are hidden from every portal.${kioskNote}`));
});

router.post('/schedule/semesters/:id/unarchive', requireFullAdmin, async (req, res) => {
  const back = semesterSettingsBack(req);
  const sep = back.includes('?') ? '&' : '?';
  const semesterId = parseInt(req.params.id, 10);
  const semester = (await listSemesters({ includeArchived: true })).find((s) => s.id === semesterId);
  if (!semester) return res.redirect(back + sep + 'error=' + encodeURIComponent('That semester no longer exists.'));
  await setSemesterArchived(semesterId, false);
  res.redirect(back + sep + 'notice=' + encodeURIComponent(`Unarchived "${semester.title}". Everything in it shows again.`));
});

// View an archived semester: its classes by day (each opening its full
// class page, view-only), its day rosters, its class chats and every
// registration - nothing editable here.
router.get('/schedule/semesters/:id/archive', requireFullAdmin, async (req, res) => {
  const semesterId = parseInt(req.params.id, 10);
  const semester = (await listSemesters({ includeArchived: true })).find((s) => s.id === semesterId);
  if (!semester) return res.status(404).render('404', { title: 'Not Found' });
  const classes = await allClassesList(null, semesterId, { includeArchived: true });
  const days = CLASS_DAYS.filter((d) => classes.some((c) => c.day === d));
  const rosters = await db
    .prepare("SELECT id, name, schedule_day FROM rosters WHERE semester_id = ? AND category = 'Class Schedule' ORDER BY schedule_day, name")
    .all(semesterId);
  rosters.forEach((r) => {
    r.href = `/admin/rosters?tab=${r.schedule_day}-${/Parent/.test(r.name) ? 'parent' : 'student'}&semesterId=${semesterId}&archived=1`;
  });
  // Each class's own Chat tab (class_chat_messages) that has messages.
  const chats = await db
    .prepare('SELECT c.id, c.class_name, COUNT(m.id) AS "messageCount" FROM classes c JOIN class_chat_messages m ON m.class_id = c.id WHERE c.semester_id = ? GROUP BY c.id, c.class_name ORDER BY LOWER(c.class_name)')
    .all(semesterId);
  const registrations = await classRegistrationLogRows({}, { semesterId });
  res.render('admin-semester-archive', {
    title: `${semester.title} (Archived)`,
    semester,
    archivedAtLabel: semester.archived_at ? formatTimestamp(semester.archived_at) : null,
    classes,
    days,
    dayLabels: CLASS_DAY_LABELS,
    rosters,
    chats,
    registrations,
  });
});

// A real request: "create a fall 2026 semester and connect all classes,
// floater assignments, setup cleanup, attendance, logs, everything on
// co-op admin portal. I don't want to loose any current data." One-click
// fix: tag every still-unassigned Classes/Floater Assignments/Setup-
// Cleanup/Day Settings record with a chosen semester at once (see
// utils/semesterAssignment.js's own header comment for exactly what is
// and isn't touched, and why - nothing is ever deleted or moved, only
// tagged, and a day that already has a real entry under the target
// semester is safely skipped rather than overwritten).
router.post('/schedule/semesters/assign-missing', requireFullAdmin, async (req, res) => {
  const back = semesterSettingsBack(req);
  const sep = back.includes('?') ? '&' : '?';
  const semesterId = parseInt(req.body.semesterId, 10);
  if (!semesterId) {
    return res.redirect(back + sep + 'error=' + encodeURIComponent('Choose a semester first.'));
  }
  const { before, skippedTotal } = await assignMissingSemesterData(semesterId);
  // Also makes this the Kiosk's active semester (Settings > Kiosk) - the
  // Floater Assignments/Setup-Cleanup admin pages and the live Kiosk both
  // resolve "which semester" from that setting, not from "whichever
  // semester a list most recently got tagged with". Without this, the
  // very next visit to those pages (still pointed at whatever semester -
  // or no semester - was active before) would silently start a brand new,
  // empty list instead of showing the data this action just connected.
  await setActiveKioskSemesterId(semesterId);
  const parts = [];
  if (before.classes) parts.push(`${before.classes} class${before.classes === 1 ? '' : 'es'}`);
  if (before.volunteerLists) parts.push(`${before.volunteerLists} Floater List${before.volunteerLists === 1 ? '' : 's'}`);
  if (before.setupTeams) parts.push(`${before.setupTeams} Setup/Cleanup Team${before.setupTeams === 1 ? '' : 's'}`);
  if (before.taskListSections) parts.push(`${before.taskListSections} Task List${before.taskListSections === 1 ? '' : 's'}`);
  if (before.classSchedules) parts.push(`${before.classSchedules} Day Settings record${before.classSchedules === 1 ? '' : 's'}`);
  let notice = parts.length === 0 ? 'Nothing was missing a semester.' : `Connected ${parts.join(', ')} to this semester.`;
  notice += ' This is now the Kiosk’s active semester too.';
  if (skippedTotal > 0) notice += ` ${skippedTotal} item${skippedTotal === 1 ? '' : 's'} already had a conflicting entry under this semester and were left untouched.`;
  res.redirect(back + sep + 'notice=' + encodeURIComponent(notice));
});

// --- class_schedules CRUD - a real request originally built "Full 7 day
// expansion so multiple semesters can be created and managed... now day
// settings. So we can create multiple semester schedule grids" as its
// own visible Day Settings tab; a later real request ("selecting days
// for the semester is already included in add a semester settings...
// instead let's do an add/edit class schedule grid button") retired
// that tab - partials/semester-manager.ejs's own "Add a Schedule" day
// checkboxes and the new Add/Edit Class Schedule Grid popup (views/
// partials/class-schedule-grid.ejs) now cover everything it did. These
// routes are what both of those actually call; activating a day (or
// re-activating it for a new semester) is what adds it to the Classes
// grid's own day-tab row - see utils/classSchedule.js's own
// listActiveClassDays/createClassSchedule.
function classScheduleFields(req) {
  return {
    title: req.body.title,
    dayOfWeek: req.body.dayOfWeek,
    semesterId: req.body.semesterId ? parseInt(req.body.semesterId, 10) : null,
    startDate: isValidISODate(req.body.startDate) ? req.body.startDate : null,
    endDate: isValidISODate(req.body.endDate) ? req.body.endDate : null,
  };
}

router.post('/schedule/class-schedules', requireFullAdmin, async (req, res) => {
  const back = '/admin/schedule?tab=settings&settingsTab=general';
  try {
    await createClassSchedule(classScheduleFields(req));
  } catch (err) {
    return res.redirect(back + '&error=' + encodeURIComponent(err.message));
  }
  res.redirect(back + '&notice=' + encodeURIComponent('Day schedule added.'));
});

router.post('/schedule/class-schedules/:id', requireFullAdmin, async (req, res) => {
  const back = '/admin/schedule?tab=settings&settingsTab=general';
  try {
    await updateClassSchedule(parseInt(req.params.id, 10), classScheduleFields(req));
  } catch (err) {
    return res.redirect(back + '&error=' + encodeURIComponent(err.message));
  }
  res.redirect(back + '&notice=' + encodeURIComponent('Day schedule updated.'));
});

router.post('/schedule/class-schedules/:id/delete', requireFullAdmin, async (req, res) => {
  const removed = await deleteClassSchedule(parseInt(req.params.id, 10));
  const note = removed ? ` Its ${removed} class${removed === 1 ? ' was' : 'es were'} removed too.` : '';
  res.redirect('/admin/schedule?tab=settings&settingsTab=general&notice=' + encodeURIComponent('Day schedule removed.' + note));
});

// A real request rebuilt Co-op Class Settings entirely: "Remove [the
// per-class registration/cancel settings]... Add the settings shown in
// the images" (a similar co-op class-management product's own General
// Settings page). Every field here is genuinely co-op-wide - see
// utils/classSchedule.js's own classGlobalSettings/CLASS_SETTINGS_DEFAULTS
// for what's stored and utils/classRegistration.js for how each one is
// actually enforced.
// Blank (or anything that isn't a whole number 0+) = no limit.
function limitFromBody(value) {
  const n = parseInt(String(value || '').trim(), 10);
  return Number.isFinite(n) && n >= 0 ? String(n) : '';
}

router.post('/schedule/class-settings', requireFullAdmin, async (req, res) => {
  await saveClassGlobalSettings({
    ageRestrictionMode: req.body.ageRestrictionMode === 'fixed_date' ? 'fixed_date' : 'start_date',
    ageRestrictionMonth: req.body.ageRestrictionMonth,
    ageRestrictionDay: req.body.ageRestrictionDay,
    defaultLockByAge: req.body.defaultLockByAge === '1',
    defaultLockByGrade: req.body.defaultLockByGrade === '1',
    cancellationPolicy: ['through_end', 'before_start', 'never'].includes(req.body.cancellationPolicy) ? req.body.cancellationPolicy : 'through_end',
    autoCreditOnParentOrSystemRemoval: req.body.autoCreditOnParentOrSystemRemoval === '1',
    autoCreditOnAdminRemoval: req.body.autoCreditOnAdminRemoval === '1',
    maxTeachingPositions: limitFromBody(req.body.maxTeachingPositions),
    maxAssistantPositions: limitFromBody(req.body.maxAssistantPositions),
    maxClubs: limitFromBody(req.body.maxClubs),
  });
  res.redirect('/admin/schedule?tab=settings&settingsTab=general&notice=' + encodeURIComponent('Class settings saved.'));
});

// --- Member Schedules: bulk import ---
//
// One row = one whole member's week, up to SCHEDULE_SLOT_COUNT (8)
// classes - unlike the per-class roster import (one row = one student), a
// member can be in several classes across the week, so each row has its
// own numbered Class 1-8 slots (Start Time/Title/Location/Days), the same
// numbered-slot shape Mass Import Families uses for up to 8 kids. This
// mirrors the shape of a real external registration-system export
// (Class Start Time N / Class Title N / Class Location N / Class Days N,
// repeated per class) rather than inventing our own layout, so that kind
// of file can be uploaded here with no reformatting - each slot carries
// its own Day value instead of the day being implied by which numbered
// slot it's in, since a real export freely mixes which slot number lands
// on which day. Each filled-in slot is matched to an existing class by
// day + class name + start time/location (the class has to already exist
// on the Class Schedule - this only ever enrolls/staffs someone onto one,
// it never creates classes): a student row enrolls them as a student, a
// parent row adds them as that class's teacher. A slot whose Class Days
// value isn't Monday/Wednesday (this app has no other class day) can
// never match anything and is just skipped, same as any other unmatched
// slot. An optional Allergy column fills in the member's medical/allergy
// notes if they don't already have any on file - never overwrites an
// existing value, same non-destructive-merge convention the full-profile
// Members Import uses.
const SCHEDULE_SLOT_COUNT = 8;

function normalizeMatchText(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// Start Time and Location are both optional disambiguators for when more
// than one class shares a day + Class Title - a row is only rejected
// against a candidate when BOTH sides actually have a value and they
// disagree; either side being blank means there's nothing to compare, so
// it's not treated as a mismatch.
function scheduleFieldMismatch(candidateValue, rowValue) {
  if (!rowValue || !candidateValue) return false;
  return normalizeMatchText(candidateValue) !== normalizeMatchText(rowValue);
}

function scheduleImportHeaders() {
  const headers = ['Member First Name', 'Member Last Name', 'Allergy'];
  for (let i = 1; i <= SCHEDULE_SLOT_COUNT; i++) {
    headers.push(`Class Start Time ${i}`, `Class Title ${i}`, `Class Location ${i}`, `Class Days ${i}`);
  }
  return headers;
}

// base: [firstName, lastName, allergy]. filledSlots: an array of
// { position, startTime, className, room, days } for however many of
// this row's up to 8 slots are actually filled in - every other slot's 4
// columns are left blank.
function scheduleExampleRow(base, filledSlots) {
  const row = [...base];
  for (let i = 1; i <= SCHEDULE_SLOT_COUNT; i++) {
    const slot = filledSlots.find((s) => s.position === i);
    row.push(slot ? slot.startTime : '', slot ? slot.className : '', slot ? slot.room : '', slot ? slot.days : '');
  }
  return row;
}

router.get('/schedule/:tab/import-template.xlsx', requireFullAdmin, (req, res) => {
  if (req.params.tab !== 'members') return res.status(404).send('Not found');

  const exampleRow1 = scheduleExampleRow(['Jane', 'Smith', ''], [
    { position: 1, startTime: '9:00 AM', className: 'Art Adventures', room: 'Room 3', days: 'Mon' },
  ]);
  const exampleRow2 = scheduleExampleRow(['John', 'Smith', 'Peanut allergy'], [
    { position: 1, startTime: '9:00 AM', className: 'Art Adventures', room: 'Room 3', days: 'Mon' },
    { position: 2, startTime: '10:00 AM', className: 'PE', room: 'Gym', days: 'Wed' },
  ]);

  const buffer = buildTemplateWorkbook(scheduleImportHeaders(), [exampleRow1, exampleRow2]);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="member-schedule-import-template.xlsx"');
  res.send(buffer);
});

function normalizeScheduleImportRow(row) {
  const lowerMap = {};
  for (const key of Object.keys(row)) lowerMap[key.trim().toLowerCase()] = row[key];
  const get = (label) => {
    const v = lowerMap[label.toLowerCase()];
    return v === undefined || v === null ? '' : String(v).trim();
  };
  const getFirst = (labels) => {
    for (const label of labels) {
      const v = get(label);
      if (v) return v;
    }
    return '';
  };

  const firstName = getFirst(['Member First Name', 'Student First Name', 'Student First', 'First Name']);
  const lastName = getFirst(['Member Last Name', 'Student Last Name', 'Student Last', 'Last Name']);
  const allergy = getFirst(['Allergy', 'Allergies', 'Medical/Allergy Notes', 'Medical Notes', 'Medical Note']);

  const slots = [];
  for (let i = 1; i <= SCHEDULE_SLOT_COUNT; i++) {
    const className = getFirst([`Class Title ${i}`, `Class Name ${i}`]);
    if (!className) continue;
    slots.push({
      className,
      day: parseClassDayValue(get(`Class Days ${i}`)),
      startTime: get(`Class Start Time ${i}`),
      room: getFirst([`Class Location ${i}`, `Room ${i}`]),
    });
  }

  return { name: [firstName, lastName].filter(Boolean).join(' '), allergy, slots };
}

router.post('/schedule/:tab/import', requireFullAdmin, uploadScheduleImport.single('file'), async (req, res) => {
  if (req.params.tab !== 'members') return res.status(404).send('Not found');
  // The browsing tab is merged (Member Schedules, filtered by Member
  // Type), but a spreadsheet import still has to know which role to
  // apply a match under - the "Import As" radio in the dialog (views/
  // admin-schedule.ejs) carries that instead of the old per-tab mapping.
  const memberType = req.body.memberType === 'parent' ? 'parent' : 'student';
  const redirectBase = `/admin/schedule?tab=members&type=${memberType}`;

  if (!req.file) {
    return res.redirect(`${redirectBase}&error=` + encodeURIComponent('Please choose a file to import.'));
  }

  let rows;
  try {
    rows = (await readRowsFromFile(req.file.buffer)).map(normalizeScheduleImportRow).filter((r) => r.name);
  } catch (err) {
    return res.redirect(`${redirectBase}&error=` + encodeURIComponent('Could not read that file. Please use the example spreadsheet format.'));
  }

  let matched = 0;
  let skipped = 0;
  // setEnrollment/addStaff each default to rebuilding that whole day's
  // rosters/schedules from scratch on every call - fine one at a time via
  // the admin UI, but far too slow run once per matched slot across a
  // whole file (a member can have up to SCHEDULE_SLOT_COUNT slots, so a
  // real import calls these dozens to hundreds of times). Both accept
  // skipSync to skip that per-call rebuild; the affected day(s) are synced
  // once each after the whole file's been processed instead.
  const touchedDays = new Set();

  // A live-reported timeout: the original version ran the member lookup,
  // the class lookup, AND (for students) an existing-roster lookup as
  // separate sequential queries for EVERY slot of EVERY row - a real
  // file (hundreds of rows, up to SCHEDULE_SLOT_COUNT slots each) fired
  // thousands of tiny round trips at a real, network-latency-bound
  // Postgres connection and never finished before Netlify's own function
  // timeout. Members and classes are fetched ONCE up front instead (same
  // fix shape as archiveMemberSchedules' own N+1 fix in
  // utils/schedule.js) and matched against these in-memory maps for the
  // rest of the scan - no query at all per slot until the actual writes
  // below.
  const membersByName = new Map();
  (await db.prepare('SELECT id, name, medical_notes FROM members WHERE member_type = ? AND active = 1').all(memberType)).forEach((m) => {
    membersByName.set(m.name.toLowerCase(), m);
  });
  const classesByDayName = new Map();
  (await db.prepare('SELECT * FROM classes').all()).forEach((c) => {
    const key = `${c.day}|${c.class_name.toLowerCase()}`;
    if (!classesByDayName.has(key)) classesByDayName.set(key, []);
    classesByDayName.get(key).push(c);
  });

  const allergyUpdates = [];
  const allergyUpdatedMemberIds = new Set(); // first row wins for a repeated name, matching the original per-row order
  const newStudentsByClass = new Map(); // classId -> Set(studentId)
  const staffToAdd = []; // { classId, memberId }

  for (const r of rows) {
    const member = membersByName.get(r.name.toLowerCase());
    if (!member) { skipped += r.slots.length || 1; continue; }

    if (r.allergy && !member.medical_notes && !allergyUpdatedMemberIds.has(member.id)) {
      allergyUpdates.push({ memberId: member.id, allergy: r.allergy });
      allergyUpdatedMemberIds.add(member.id);
    }

    for (const slot of r.slots) {
      const candidates = classesByDayName.get(`${slot.day}|${slot.className.toLowerCase()}`) || [];
      let cls = candidates[0];
      if (candidates.length > 1) {
        cls = candidates.find((c) => !scheduleFieldMismatch(c.start_time, slot.startTime) && !scheduleFieldMismatch(c.room, slot.room)) || null;
      } else if (candidates.length === 1) {
        cls = scheduleFieldMismatch(candidates[0].start_time, slot.startTime) || scheduleFieldMismatch(candidates[0].room, slot.room) ? null : candidates[0];
      }
      if (!cls) { skipped++; continue; }

      if (memberType === 'student') {
        if (!newStudentsByClass.has(cls.id)) newStudentsByClass.set(cls.id, new Set());
        newStudentsByClass.get(cls.id).add(member.id);
      } else {
        staffToAdd.push({ classId: cls.id, memberId: member.id });
      }
      touchedDays.add(cls.day);
      matched++;
    }
  }

  for (const { memberId, allergy } of allergyUpdates) {
    await db.prepare('UPDATE members SET medical_notes = ? WHERE id = ?').run(allergy, memberId);
  }

  // One setEnrollment call per distinct class touched by this import, not
  // per matched student - the original per-slot version called it once
  // per (student, class) pair, and setEnrollment's own DELETE-then-
  // reinsert-the-whole-roster shape made that quadratic in a popular
  // class's size (importing its 30th student re-wrote all 30 rows, not
  // just the new one). Merging every newly-matched student for a class
  // against its already-existing roster and writing it back once keeps
  // this additive (same as the original) at a fraction of the cost.
  for (const [classId, newIds] of newStudentsByClass) {
    const existingIds = (await db.prepare('SELECT student_id FROM class_enrollments WHERE class_id = ?').all(classId)).map((e) => e.student_id);
    const merged = new Set([...existingIds, ...newIds]);
    if (merged.size !== existingIds.length) await setEnrollment(classId, [...merged], { skipSync: true });
  }
  for (const { classId, memberId } of staffToAdd) {
    await addStaff(classId, memberId, 'teacher', { skipSync: true });
  }

  for (const d of touchedDays) await syncDayMemberRosters(d);

  res.redirect(
    `${redirectBase}&notice=` +
      encodeURIComponent(`Matched ${matched} schedule row(s)` + (skipped ? `, ${skipped} skipped (no matching class or member).` : '.'))
  );
});

// The selected members' schedule cards, for the Print preview and its PDF
// (a real request: "Printing subpage. Row should be filter button, print
// button and pdf download button"). null when nobody is selected.
async function scheduleCardPrintLocals(body) {
  const memberIds = [].concat(body.memberIds || []).map((id) => parseInt(id, 10)).filter(Boolean);
  if (memberIds.length === 0) return null;

  const placeholders = memberIds.map(() => '?').join(',');
  const members = (await db.prepare(`SELECT * FROM members WHERE id IN (${placeholders})`).all(...memberIds)).sort(byLastName);

  const template = await getScheduleCardTemplate();
  const bgCss = NameTagRenderCore.backgroundCss(template.background, template.backgroundOpacity, template.backgroundGradient);
  // Both days' live schedule rows computed once for this whole batch, not
  // once per member - see scheduleList's own comment on why the
  // per-member version is a severe N+1 (this route already had a
  // documented history of choking at real co-op scale - see the payload-
  // chunking fix on the client side for "Select All" batches). Same shared
  // helper utils/cardPairs.js's buildCardPairs uses now too.
  // The Semester picked in the print Filter (hidden semesterId input);
  // none means the current semester.
  const semesterId = parseInt(body.semesterId, 10) > 0 ? parseInt(body.semesterId, 10) : undefined;
  const scheduleByMember = await schedulesForMembers(members.map((m) => m.id), { semesterId });
  // Batches the primaryParentFor phone-number lookup too, not just the
  // schedule computation above - scheduleCardDataForMember would otherwise
  // still redo that per member even with its schedule precomputed (see
  // scheduleCardDataForMembers' own comment).
  const cardDataByMember = await scheduleCardDataForMembers(members, scheduleByMember, { semesterId });
  const cards = members.map((m) => ({
    html: NameTagRenderCore.renderBadgeLayout(template, cardDataByMember[m.id]),
    bgCss,
  }));

  return {
    title: 'Print Schedule Cards',
    cards,
    cardWidth: CARD_WIDTH,
    cardHeight: CARD_HEIGHT,
    SCHEDULE_CARD_SAFE_INSET,
  };
}

router.post('/schedule/print-cards', requireFullAdmin, async (req, res) => {
  const locals = await scheduleCardPrintLocals(req.body);
  if (!locals) return res.redirect('/admin/design?tab=print&error=' + encodeURIComponent('Select at least one member to print.'));
  res.render('admin-schedule-print-cards', locals);
});

router.post('/schedule/print-cards/download.pdf', requireFullAdmin, async (req, res) => {
  const locals = await scheduleCardPrintLocals(req.body);
  if (!locals) return res.redirect('/admin/design?tab=print&error=' + encodeURIComponent('Select at least one member to print.'));
  const pdf = await renderViewToPdf(req, 'admin-schedule-print-cards', { ...locals, isFullAdmin: res.locals.isFullAdmin });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', 'attachment; filename="schedule-cards.pdf"');
  res.send(pdf);
});

router.post('/schedule/design/template', requireFullAdmin, async (req, res) => {
  let layout;
  try {
    layout = typeof req.body.layout === 'string' ? JSON.parse(req.body.layout) : req.body.layout;
  } catch (err) {
    return res.status(400).json({ ok: false, message: 'Invalid layout.' });
  }
  if (!layout || !Array.isArray(layout.elements)) {
    return res.status(400).json({ ok: false, message: 'Invalid layout.' });
  }

  await db
    .prepare(
      `INSERT INTO schedule_card_templates (id, layout_json, updated_at) VALUES (1, ?, now_text())
       ON CONFLICT(id) DO UPDATE SET layout_json = excluded.layout_json, updated_at = now_text()`
    )
    .run(JSON.stringify(layout));

  // See the equivalent comment in routes/admin-name-tag.js's own
  // template-save route - a layout can add/remove any number of image
  // elements with no simple "this upload replaces that one" moment to
  // hook cleanup onto, so this re-derives what's still referenced and
  // sweeps anything left over instead.
  await sweepScheduleCardImages();

  res.json({ ok: true });
});

router.post('/schedule/design-image', requireFullAdmin, uploadDesignImage.single('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, message: 'No image uploaded.' });
  // See routes/admin-name-tag.js's identical route for why this hands
  // back a full URL rather than a bare key - a layout's image element
  // `src` is consumed directly as a literal URL by client-side rendering
  // code, with no server-side resolution step at render time.
  const key = await saveUpload({
    client: storageClient,
    bucket: SCHEDULE_CARD_IMAGES_BUCKET,
    localDir: DESIGN_IMAGE_DIR,
    buffer: req.file.buffer,
    originalName: req.file.originalname,
    contentType: req.file.mimetype,
  });
  const url = storageClient ? publicUrl(SCHEDULE_CARD_IMAGES_BUCKET, key) : `/uploads/schedule-cards/${key}`;
  res.json({ ok: true, url });
});

// Read-only - member_schedules is entirely derived from the master Class
// Schedule now (see syncMemberSchedulesForDay in utils/classSchedule.js),
// so there's nothing to hand-edit here anymore. Enroll/staff the member on
// the Schedules page to change what shows up.
router.get('/schedule/member/:id/manage', requireFullAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const member = await db.prepare('SELECT * FROM members WHERE id = ?').get(id);
  if (!member) return res.status(404).send('Not found');
  res.render('admin-schedule-manage', {
    title: `Schedule - ${member.name}`,
    member,
    scheduleTables: await memberScheduleTables([member]),
    // "All Schedules" back-link on the merged Member Schedules tab -
    // carries this member's own type along as the Filter popup's ?type=
    // so the admin lands back on a sensibly-scoped view instead of
    // always "All Members".
    returnType: member.member_type === 'parent' || member.member_type === 'admin' ? 'parent' : 'student',
  });
});

router.get('/schedule/staffregistrationlog/export.csv', requireAdmin, async (req, res) => {
  const dateFilter = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : '';
  const rows = await require('../utils/classRegistration').staffRegistrationLogRows({ dateFilter, search: String(req.query.q || '') }, parseInt(req.query.semesterId, 10) > 0 ? { semesterId: parseInt(req.query.semesterId, 10) } : {});
  sendCsv(res, 'teacher-assistant-registration-log.csv', [
    toCsvRow(['Date', 'Time', 'Family', 'Name', 'Class', 'Day', 'Class Time', 'Role', 'Action', 'By']),
    ...rows.map((r) => toCsvRow([r.registeredOnLabel, r.registeredAtLabel, r.familyName || '', r.memberName, r.className, r.classDayLabel, r.classTimeLabel || '', r.role === 'assistant' ? 'Assistant' : 'Teacher', r.action === 'withdrew' ? 'Withdrew' : 'Signed up', r.sourceLabel ? 'Admin' : 'Member'])),
  ]);
});

router.get('/schedule/classregistrationlog/export.csv', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allActions = await allClassRegistrationActions(parseInt(req.query.semesterId, 10) > 0 ? parseInt(req.query.semesterId, 10) : undefined);
  const actions = dateFilter ? allActions.filter((a) => a.date === dateFilter) : allActions;
  sendCsv(res, 'class-registration-log.csv', buildClassRegistrationLogExportCsvLines(actions));
});

// "All print button should show a print preview full real page on a page
// with a print button" - this log's own window.print() button used to
// jump straight to the browser's own print dialog on the live page (see
// public/css/styles.css's own .logs-print-table); it's a dedicated
// preview page now, this app's own print-button convention (see views/
// admin-rosters-print.ejs), with the same full (unpaginated) date-
// filtered list the on-screen log's own hidden print table already used.
router.get('/schedule/classregistrationlog/print', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allActions = await allClassRegistrationActions(parseInt(req.query.semesterId, 10) > 0 ? parseInt(req.query.semesterId, 10) : undefined);
  const allSubmissions = dateFilter ? allActions.filter((a) => a.date === dateFilter) : allActions;
  res.render('admin-schedule-classregistrationlog-print', {
    title: 'Class Registration Log Print Preview',
    allSubmissions,
    dateFilter,
  });
});

// A real request: "the download should be a pdf of exactly how it would
// also look when printing" - same date-filtered list the Print preview
// above renders, now a PDF built from the exact same -print.ejs view.
router.get('/schedule/classregistrationlog/download.pdf', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allActions = await allClassRegistrationActions(parseInt(req.query.semesterId, 10) > 0 ? parseInt(req.query.semesterId, 10) : undefined);
  const allSubmissions = dateFilter ? allActions.filter((a) => a.date === dateFilter) : allActions;
  const pdf = await renderViewToPdf(req, 'admin-schedule-classregistrationlog-print', {
    title: 'Class Registration Log Print Preview',
    allSubmissions,
    dateFilter,
    // partials/admin-nav reads isFullAdmin straight off res.locals on a
    // normal res.render() - req.app.render() (what renderViewToPdf uses
    // under the hood) never sees res.locals at all, so it has to be
    // passed through explicitly here or the nav partial throws.
    isFullAdmin: res.locals.isFullAdmin,
  });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', 'attachment; filename="class-registration-log.pdf"');
  res.send(pdf);
});

// Member Schedules' own Export / PDF / Print (and the same three icons on
// the Co-op Admin member profile's Class Schedule tab, the Members page's
// Schedule dialog, and /schedule/member/:id/manage - all just these
// routes with ?memberId= or ?familyId=). Same ?type=/?familyId=/?memberId=
// filter the on-screen list uses (memberScheduleFilters), same shared
// table (utils/memberScheduleOutput.js) - a real request: "the download
// should be a pdf of exactly how it would also look when printing."
// A real request: "the print and pdf button at the top of the page shows
// the list of members, not their schedules." The Member Schedules name
// list - every family's primary parent, A-Z by last name, in 3 columns -
// for the same Filter and semester as the page (all pages, not just the
// one on screen).
async function scheduleNameListLocals(req) {
  const { filters } = memberScheduleFilters(req);
  const { semesters, semesterId } = await resolveScheduleSemester(req.query.semesterId);
  const groups = await groupMembersByPrimaryParent(await participatingMembers(await scheduleMembers(filters), semesterId));
  const semester = semesters.find((x) => x.id === semesterId);
  return { title: 'Member Schedules - Name List', names: groups.map((g) => g.primaryName), semesterTitle: semester ? semester.title : null };
}

router.get('/schedule/names/print', requireFullAdmin, async (req, res) => {
  res.render('admin-schedule-names-print', await scheduleNameListLocals(req));
});

router.get('/schedule/names/download.pdf', requireFullAdmin, async (req, res) => {
  const pdf = await renderViewToPdf(req, 'admin-schedule-names-print', { ...(await scheduleNameListLocals(req)), isFullAdmin: res.locals.isFullAdmin });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', 'attachment; filename="member-schedules-name-list.pdf"');
  res.send(pdf);
});

router.get('/schedule/export.csv', requireFullAdmin, async (req, res) => {
  await sendMemberSchedules(req, res, 'csv', { members: await memberScheduleOutputMembers(req), filenameBase: 'member-schedules' });
});

router.get('/schedule/print', requireFullAdmin, async (req, res) => {
  await sendMemberSchedules(req, res, 'print', { members: await memberScheduleOutputMembers(req) });
});

router.get('/schedule/download.pdf', requireFullAdmin, async (req, res) => {
  // See the Class Registration Log download.pdf route's own comment
  // above on why isFullAdmin has to be passed through by hand here.
  await sendMemberSchedules(req, res, 'pdf', {
    members: await memberScheduleOutputMembers(req),
    filenameBase: 'member-schedules',
    extraLocals: { isFullAdmin: res.locals.isFullAdmin },
  });
});

module.exports = router;
