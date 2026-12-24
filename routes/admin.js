const express = require('express');
const router = express.Router();
const db = require('../db');
const requireAdmin = require('../middleware/requireAdmin');
const requireFullAdmin = require('../middleware/requireFullAdmin');
const { todayISO, formatDateLabel, formatShortDateLabel, weekdayOf, isValidISODate, formatTimestamp } = require('../utils/dates');
const { buildTemplateWorkbook } = require('../utils/spreadsheet');
const { todaysSessionDays, absenceFormSubmissionsForRoster } = require('../utils/alerts');
const {
  ensureDayRoster,
  classesAtRiskForDay,
  classesNeedingStaffForDay,
  CLASS_DAY_LABELS_FULL,
  listActiveClassDays,
  listKioskClassDays,
  listSemesters,
  CLASS_DAYS,
  listClassSchedules,
  dayParticipantIds,
  semestersForDayRosters,
} = require('../utils/classSchedule');
const { getActiveKioskSemesterId, setActiveKioskSemesterId } = require('../utils/kioskSettings');
const { CLASS_DAY_WEEKDAY_FULL } = require('../utils/classDays');
const { setClassCheckinPin, verifyClassCheckinPin } = require('../utils/classCheckinPin');
const fullscreenPinLimiter = require('../utils/classCheckinPinRateLimit');
const { computeTrend } = require('../utils/dashboardTrends');

// --- Auth ---

// Only ever redirect back to a path within this app - an unvalidated
// `next` would let a crafted login link send a freshly-authenticated
// admin off-site (e.g. ?next=https://evil.example).
function safeNext(value) {
  if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')) return value;
  return '/admin';
}

// A real request: "The main admin portal is now where the master lives"
// - the separate username/password master login is retired. Old links
// and bookmarks to /admin/login land on the one shared member login.
router.get('/login', (req, res) => {
  const next = safeNext(req.query.next);
  res.redirect('/login?next=' + encodeURIComponent(next));
});

// A real request: "if at any time a member clicks log out, on any
// portal, it will go back to the homepage" - same target as the live,
// actually-used logout button every portal's own nav posts to
// (routes/portal-auth.js's own POST /logout, mounted at the bare
// /logout every nav form actually uses - nothing links to this
// /admin/logout specifically, left behind from the retired separate
// master login above). Kept consistent rather than deleted, in case
// anything old still bookmarks or posts straight to it.
router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// --- Dashboard ---

// Today's checked-in/out/late/absent counts for one member type, each as
// "X of Y" against only the members actually expected on that date's
// weekday - those on that weekday's day-level Parent/Student roster (the
// auto-synced 'Class Schedule' rosters from ensureDayMemberRosters/
// syncDayMemberRosters: everyone enrolled in, staffing, or floating a
// class that day) - not every active member of that type regardless of
// whether they're even scheduled to be there. The co-op only meets Monday
// and Wednesday, so a date landing on any other weekday has no day-level
// roster and this is 0.
//
// checkedIn/checkedOut below exclude rosters.category = 'Class Roster' -
// a member showing up as present, or checked out of one specific CLASS
// (routes/kiosk-class-checkin.js) doesn't mean they showed up at the
// co-op at all today; only their day-level Parent/Student roster
// reflects that. Without this filter, checking into or out of a single
// class would inflate this whole-day dashboard the same as actually
// checking in/out at the front door - the exact "two independent
// presence signals" isolation the class check-in flow was built to keep
// (see routes/kiosk.js's own comment), just extended to this aggregate.
// late/absent below do NOT exclude it - see that pair's own comment on
// why.
// memberType is a single type ('student') or an array of types
// (['parent', 'admin']) - a real request: "admins should still count as
// parents for features such as attendance and absence forms... they
// should still be counted as an absent parent on today's count on the
// homepage" - admins already share the Parent day-roster itself (see
// utils/rosters.js's own ensureMemberOnTodayRoster comment), this just
// extends the Parent card's own counts to match.
async function todayStatsForType(memberType, today) {
  const types = [].concat(memberType);
  const placeholders = types.map(() => '?').join(',');
  const dow = weekdayOf(today);
  // A real bug found auditing for leftover 2-day-only code: this used to
  // compare dow against just Monday(1)/Wednesday(3), so "Today's
  // Attendance" always showed 0 expected members on a newly-activated
  // 3rd+ day, even with a real roster for it.
  const activeDays = await listActiveClassDays();
  const day = activeDays.find((d) => CLASS_DAY_WEEKDAY_FULL[d] === dow) || null;
  // All 5 queries below are independent of each other (none reads a
  // result the others produce), so running them concurrently instead of
  // one at a time cuts this function's own latency roughly 5x - real
  // money on a remote/pooled Postgres connection, where each round trip
  // carries its own network latency rather than being effectively free.
  const [totalRow, checkedInRow, checkedOutRow, lateRow, absentRow] = await Promise.all([
    day
      ? db
          .prepare(
            `SELECT COUNT(DISTINCT m.id) AS c FROM members m
             JOIN roster_members rm ON rm.member_id = m.id
             JOIN rosters r ON r.id = rm.roster_id
             WHERE m.active = 1 AND m.member_type IN (${placeholders}) AND r.category = 'Class Schedule' AND r.schedule_day = ?`
          )
          .get(...types, day)
      : { c: 0 },
    db
      .prepare(
        `SELECT COUNT(DISTINCT a.member_id) AS c FROM attendance a
         JOIN members m ON m.id = a.member_id
         JOIN rosters r ON r.id = a.roster_id
         WHERE a.session_date = ? AND a.status = 'present' AND m.member_type IN (${placeholders}) AND r.category != 'Class Roster'`
      )
      .get(today, ...types),
    db
      .prepare(
        `SELECT COUNT(DISTINCT c.member_id) AS c FROM checkouts c
         JOIN members m ON m.id = c.member_id
         JOIN rosters r ON r.id = c.roster_id
         WHERE c.session_date = ? AND m.member_type IN (${placeholders}) AND r.category != 'Class Roster'`
      )
      .get(today, ...types),
    db
      .prepare(
        `SELECT COUNT(DISTINCT a.member_id) AS c FROM attendance a
         JOIN members m ON m.id = a.member_id
         WHERE a.session_date = ? AND a.status = 'late' AND a.source = 'absence_form' AND m.member_type IN (${placeholders})`
      )
      .get(today, ...types),
    db
      .prepare(
        `SELECT COUNT(DISTINCT a.member_id) AS c FROM attendance a
         JOIN members m ON m.id = a.member_id
         WHERE a.session_date = ? AND a.status = 'absent' AND a.source = 'absence_form' AND m.member_type IN (${placeholders})`
      )
      .get(today, ...types),
  ]);
  const total = totalRow.c;
  const checkedIn = checkedInRow.c;
  const checkedOut = checkedOutRow.c;
  // Unlike checkedIn/checkedOut above, late/absent deliberately do NOT
  // exclude rosters.category = 'Class Roster' - a real bug report:
  // "today's attendance ... should count absences and late that come
  // through the form. It's not counting all of them." The Absence/Late
  // form (routes/absence.js) writes one attendance row per roster
  // getMemberRostersForDate() finds a student on for that date, which for
  // a student enrolled in classes but not (for whatever reason) still on
  // their day-level Student roster themselves means EVERY row it writes
  // has category = 'Class Roster' - the day-level exclusion above, if
  // applied here too, silently threw away that student's entire
  // submission instead of just skipping the noisy duplicate-class-roster
  // rows it was meant for. Scoping to source = 'absence_form' instead
  // fixes that undercount and is also a more literal match for what was
  // asked ("that come through the form") - a manual edit on the
  // Attendance page's own grid (source = 'manual') no longer counts here
  // either, and kiosk/class-check-in scans never write status = 'late'/
  // 'absent' at all (only 'present'), so there was never really a "class
  // check-in" signal leaking in here in the first place.
  const late = lateRow.c;
  const absent = absentRow.c;

  return { total, checkedIn, checkedOut, late, absent };
}

// The most recent day-level (non-class-roster) session date with any
// recorded attendance strictly before `today` - i.e. "last time this ran",
// whichever weekday that happened to be. Excludes class rosters for the
// same reason todayStatsForType() does: a day where a class was checked
// into but the day-level roster never ran isn't a real prior session to
// trend against.
async function previousSessionDate(today) {
  const row = await db
    .prepare(
      `SELECT DISTINCT a.session_date FROM attendance a
       JOIN rosters r ON r.id = a.roster_id
       WHERE a.session_date < ? AND r.category != 'Class Roster'
       ORDER BY a.session_date DESC LIMIT 1`
    )
    .get(today);
  return row ? row.session_date : null;
}

// Attaches a trends object (see utils/dashboardTrends.js) to a
// todayStatsForType() result, comparing each of the four counts against
// the same stat from the previous session - null (no trends rendered at
// all) when there isn't a previous session yet, rather than a misleading
// comparison against a session that never happened.
async function statsWithTrends(memberType, today, previousDate) {
  if (!previousDate) {
    const current = await todayStatsForType(memberType, today);
    return { ...current, trends: null, previousDateLabel: null };
  }
  // `today` and `previousDate` are two unrelated dates - fetching both
  // concurrently instead of one after the other halves this function's
  // own latency.
  const [current, previous] = await Promise.all([todayStatsForType(memberType, today), todayStatsForType(memberType, previousDate)]);
  return {
    ...current,
    trends: {
      checkedIn: computeTrend(current.checkedIn, previous.checkedIn),
      checkedOut: computeTrend(current.checkedOut, previous.checkedOut),
      absent: computeTrend(current.absent, previous.absent),
      late: computeTrend(current.late, previous.late),
    },
    previousDateLabel: formatDateLabel(previousDate),
  };
}

// How many active members of a given type are actually scheduled on a
// given day - i.e. on that day's auto-synced day-level 'Class Schedule'
// roster (see todayStatsForType's own comment on what that roster means
// and why 'Class Roster' is excluded elsewhere; this one only ever reads
// 'Class Schedule' rosters in the first place, so no such filter is
// needed here). Distinct from the flat "Total Students"/"Total Parents"
// counts (every active member of that type, whether or not they're on
// either day's roster at all) - this is "how many show up Monday" vs
// "how many show up Wednesday" specifically.
// A real request: "Co-op admin portal member count on homepage should
// only count members registration for the semester settings at default" -
// only that day's roster for the current default semester (Settings >
// Semesters); with none set, day rosters of any semester that isn't
// archived. Parents include admin-type parents.
// A later real bug report: "I deleted the student registrations for
// Spring semester and its still showing 2 registered students on the
// member count on the co-op admin homepage." The counts used to read the
// day's attendance rosters, which a member cancelling from their own
// portal never refreshed. They now count straight from class signups:
// that day's classes in the current default semester (or every live
// semester when none is set) - students enrolled or on staff, parents
// teaching/assisting/floating plus each enrolled family's primary
// parent (utils/classSchedule.js's dayParticipantIds, the same rule the
// rosters are built from). Only active members count; parents include
// admin-type parents.
async function dayMemberCounts(day) {
  const active = await getActiveKioskSemesterId();
  const semesterIds = active ? [active] : await semestersForDayRosters(day);
  const ids = new Set();
  const studentIds = new Set();
  const parentIds = new Set();
  for (const semesterId of semesterIds) {
    const p = await dayParticipantIds(day, semesterId);
    p.studentIds.forEach((id) => studentIds.add(id));
    p.parentIds.forEach((id) => parentIds.add(id));
  }
  studentIds.forEach((id) => ids.add(id));
  parentIds.forEach((id) => ids.add(id));
  if (ids.size === 0) return { students: 0, parents: 0, families: 0 };
  const members = await db
    .prepare(`SELECT id, member_type, family_id FROM members WHERE active = 1 AND id IN (${[...ids].map(() => '?').join(',')})`)
    .all(...ids);
  const students = members.filter((m) => studentIds.has(m.id) && m.member_type === 'student').length;
  const parents = members.filter((m) => parentIds.has(m.id) && (m.member_type === 'parent' || m.member_type === 'admin')).length;
  const families = new Set(members.map((m) => m.family_id).filter((id) => id != null)).size;
  return { students, parents, families };
}

router.get('/', requireAdmin, async (req, res) => {
  // A real request: match a provided design with a date picker atop the
  // Co-op Member Counts card - Today's Attendance/the Alert Log below it
  // already work off an arbitrary date (statsWithTrends/todaysSessionDays
  // take one as a plain parameter, not "real today" specifically), so
  // picking a different one here genuinely shows that day's own numbers
  // rather than being a decorative label. Co-op Member Counts itself
  // isn't date-scoped data at all (Monday/Wednesday enrollment totals,
  // not a per-day historical snapshot), so it stays the same regardless
  // of which date is selected - only Attendance/Alert Log move.
  const today = isValidISODate(req.query.date) ? req.query.date : todayISO();

  // The Alert Log below reuses the exact same functions/format as the
  // Attendance page's own inline "Alerts" box (utils/alerts.js) - a real
  // request: "the alert log should be the same as the daily alert log on
  // the bottom of the attendance page ... exactly the same." Only ever
  // has something to show on a real session day for either Monday or
  // Wednesday (a calendar date can only be one of them, never both), so
  // there's at most one day's worth of sections here, same as visiting
  // that day's own Attendance tab today would show.
  const [alertDay] = todaysSessionDays(today);

  // previousSessionDate, the 6 day-schedule counts, and the alert-log
  // work below are 3 entirely independent branches - none reads a value
  // another produces - so firing them together instead of one after the
  // other overlaps their DB round trips instead of paying for each in
  // turn. This matters most on a cold start against a remote/pooled
  // Postgres connection (Netlify Function + Supabase), where each
  // additional sequential round trip is real added latency, not
  // effectively free the way it is against a local synchronous SQLite
  // connection.
  // A real request: "If the default semester is only one day it will only
  // show counts for the one day, not two" - the current default semester's
  // own days (Settings > Semesters), or every active semester's days when
  // none is set (listKioskClassDays).
  const activeDays = await listKioskClassDays();
  const [previousDate, dayCounts, alertResult] = await Promise.all([
    previousSessionDate(today),
    Promise.all(
      activeDays.map((day) => dayMemberCounts(day).then((c) => [c.students, c.parents, c.families]))
    ),
    alertDay
      ? ensureDayRoster(alertDay, 'parent').then((parentRosterId) =>
          Promise.all([absenceFormSubmissionsForRoster(parentRosterId, today), classesAtRiskForDay(alertDay, today), classesNeedingStaffForDay(alertDay, today)])
        )
      : Promise.resolve([{ absences: [], lates: [] }, [], []]),
  ]);
  // A real bug found auditing for leftover 2-day-only code: this card
  // used to hardcode exactly Monday/Wednesday's own student/parent/
  // family counts, so a newly-activated 3rd+ day's numbers never showed
  // on the Dashboard homepage at all. Cycles the same orange/blue header
  // colors the original 2-column design used, for however many active
  // days there now are.
  const memberCountsByDay = activeDays.map((day, i) => ({
    day,
    label: CLASS_DAY_LABELS_FULL[day],
    colorClass: i % 2 === 0 ? 'orange' : 'blue',
    studentCount: dayCounts[i][0],
    parentCount: dayCounts[i][1],
    familyCount: dayCounts[i][2],
  }));
  const [absenceAlerts, classesAtRisk, classesNeedingStaff] = alertResult;

  // student/parent stats both only depend on today/previousDate (already
  // resolved above), so they run concurrently too rather than one after
  // the other.
  const [studentStats, parentStats] = await Promise.all([statsWithTrends('student', today, previousDate), statsWithTrends(['parent', 'admin'], today, previousDate)]);

  // A real request: "add a pending request box to co-op admin homepage to
  // count lesson plan approvals, teacher reimbursement, name tag
  // requests." Same queues the Lesson Plan Approval page (pending),
  // Teachers > Reimbursements (still Submitted) and Design > Name Tag
  // Requests (not archived) list.
  // A count that fails (e.g. a table the database doesn't have yet) shows
  // 0 rather than breaking the whole homepage.
  const countOf = async (sql) => {
    try {
      return Number(((await db.prepare(sql).get()) || {}).n || 0);
    } catch (err) {
      console.error('Pending request count failed:', err.message);
      return 0;
    }
  };
  const [lessonApprovalsCount, reimbursementsCount, nameTagRequestsCount] = await Promise.all([
    // Lessons waiting, plus lessons with substitute plans sent along with
    // them waiting (utils/academics.js's lessonsForApprovalQueue).
    countOf("SELECT COUNT(*) AS n FROM class_assignments ca WHERE (ca.approval_status = 'pending' AND ca.submitted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM class_substitute_plans sp WHERE sp.submitted_with_assignment_id = ca.id AND sp.approval_status = 'pending')"),
    countOf("SELECT COUNT(*) AS n FROM reimbursement_requests WHERE status = 'submitted'"),
    countOf('SELECT COUNT(*) AS n FROM name_tag_requests WHERE archived = 0'),
  ]);
  // A real request: "Add all of the new requests to the pending request
  // on the co-op admin portal homepage" - Schedule Change Requests and
  // Co-op Withdraw waiting on a decision, and Teacher Interest Forms no
  // admin has opened yet.
  const [scheduleChangeCount, coopWithdrawCount, teacherInterestCount] = await Promise.all([
    countOf("SELECT COUNT(*) AS n FROM schedule_change_requests WHERE status = 'pending'"),
    countOf("SELECT COUNT(*) AS n FROM coop_withdrawals WHERE status = 'pending'"),
    countOf('SELECT COUNT(*) AS n FROM teacher_interest_submissions WHERE seen_at IS NULL'),
  ]);

  // A real request: Co-op Admin homepage "First row, announcements, then
  // co-op member counts" - the current site announcements, newest first.
  const announcements = (
    await db.prepare("SELECT id, title, body, published_at FROM announcements WHERE (expires_at IS NULL OR expires_at > now_text()) ORDER BY published_at DESC LIMIT 4").all()
  ).map((a) => ({ ...a, dateLabel: a.published_at ? formatTimestamp(a.published_at) : '' }));

  res.render('admin-dashboard', {
    greetingName: await require('../utils/portalAuth').greetingNameForAccount(req.session.portalAccountId),
    announcements,
    scheduleChangeCount,
    coopWithdrawCount,
    teacherInterestCount,
    lessonApprovalsCount,
    reimbursementsCount,
    nameTagRequestsCount,
    title: 'Dashboard',
    selectedDate: today,
    selectedDateLabel: formatShortDateLabel(today),
    todayIso: todayISO(),
    memberCountsByDay,
    studentStats,
    parentStats,
    alertDayLabel: alertDay ? CLASS_DAY_LABELS_FULL[alertDay] : null,
    absenceAlerts,
    classesAtRisk,
    classesNeedingStaff,
  });
});

// Shared "names only" import template for Rosters, Floater Assignments, and
// Absence/Late - those pages only ever link an existing Members-page
// profile by name, never create one.
router.get('/import-template/names.xlsx', requireAdmin, (req, res) => {
  const buffer = buildTemplateWorkbook(['First Name', 'Last Name'], [['Alice', 'Smith'], ['Bob', 'Jones']]);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="import-names-template.xlsx"');
  res.send(buffer);
});

// --- Settings ---

// A real request: "co-op admin portal. settings gear, admins tab. this
// tab should be located under the main admin portal settings gear as a
// tab. it should not be on co-op admin portal." The Admin Positions/
// Leaders manager (Add Admin Position, Add Leaders) moved to
// /main-admin/admins (routes/main-admin.js) - 'leaders' is no longer a
// tab here at all.
//
// A later real request: "document upload is currently under settings.
// It should move to the documents page." - 'documents' is gone from here
// too; that upload form and management list now live entirely on
// /admin/documents itself (routes/admin-documents.js).
// A real request: "Remove text/email notifications" from Co-op Admin's
// gear - those same messages are still edited from Main Admin's own
// /main-admin/notifications page.
const SETTINGS_TABS = ['classcheckin', 'kiosk', 'semesters', 'quicklinks', 'install', 'procedures', 'studentrules'];

async function renderSettings(req, res, error, success, activeTab) {
  // A real request: "change co-op admin settings gear to cards for each
  // tab like main admin portal settings gear." No tab (or an unknown
  // one) now lands on a card-grid hub - same shape as Main Admin's own
  // /main-admin/settings - instead of silently defaulting to the
  // Username/Password tab the way this used to. An explicit, invalid
  // ?tab= still falls through to the hub rather than erroring.
  const tab = SETTINGS_TABS.includes(activeTab) ? activeTab : null;
  res.render('admin-settings', {
    title: 'Co-op Admin Settings',
    activeTab: tab,
    // A real request: "Kiosk semester control should be under co-op
    // admin portal, gear settings icon at the top. Not under class
    // settings" - moved here from Classes > Settings > Kiosk (routes/
    // admin-schedule.js used to own this). Only fetched for the tab that
    // actually needs it, same as every other tab-scoped query here.
    semesters: tab === 'semesters' ? (await listSemesters({ includeArchived: true })).map((s) => ({ ...s, archivedAtLabel: s.archived_at ? formatTimestamp(s.archived_at) : null })) : tab === 'kiosk' ? await listSemesters() : null,
    activeKioskSemesterId: tab === 'kiosk' || tab === 'semesters' ? await getActiveKioskSemesterId() : null,
    // A real request: "Add a semester settings should be under the gear
    // settings icon at the top." Moved here from Classes > Settings >
    // Semester (routes/admin-schedule.js still owns the actual Add/Edit/
    // Delete Semester routes themselves, under /admin/schedule/semesters -
    // only where the semester-manager partial renders moved). classDays/
    // classDayLabels/classSchedules are only what partials/semester-
    // manager.ejs itself needs (its own "Add a Schedule" day checkboxes
    // and each semester's day list).
    classDays: tab === 'semesters' ? CLASS_DAYS : null,
    classDayLabels: tab === 'semesters' ? CLASS_DAY_LABELS_FULL : null,
    classSchedules: tab === 'semesters' ? await listClassSchedules() : null,
    semesterDayClassCounts: tab === 'semesters' ? await require('../utils/classSchedule').semesterDayClassCounts() : null,
    proceduresHtml: tab === 'procedures' ? await require('../utils/classProcedures').getProceduresHtml() : null,
    proceduresFile: tab === 'procedures' ? await require('../utils/classProcedures').getProceduresFile() : null,
    // Student Rules & Policies - students read it on Student Co-op Information.
    studentRulesHtml: tab === 'studentrules' ? await require('../utils/classProcedures').studentRules.getHtml() : null,
    studentRulesFile: tab === 'studentrules' ? await require('../utils/classProcedures').studentRules.getFile() : null,
    error,
    success,
  });
}

// A real request: "Website settings should be a card under main admin
// portal settings gear and co-op admin portal settings gear" - website
// name, city/state, and where admin notice emails go (utils/websiteSettings.js).
router.get('/settings/website-settings', requireAdmin, async (req, res) => {
  const websiteSettings = require('../utils/websiteSettings');
  res.render('website-settings', {
    title: 'Website Settings',
    portal: 'coop_admin',
    backHref: '/admin/settings',
    actionHref: '/admin/settings/website-settings',
    values: await websiteSettings.getWebsiteSettings(),
    notice: req.query.notice || null,
    error: null,
  });
});

router.post('/settings/website-settings', requireAdmin, async (req, res) => {
  const websiteSettings = require('../utils/websiteSettings');
  const result = await websiteSettings.saveWebsiteSettings(req.body);
  if (!result.ok) {
    return res.status(400).render('website-settings', {
      title: 'Website Settings',
      portal: 'coop_admin',
      backHref: '/admin/settings',
      actionHref: '/admin/settings/website-settings',
      values: { ...req.body },
      notice: null,
      error: result.error,
    });
  }
  res.redirect('/admin/settings/website-settings?notice=' + encodeURIComponent('Website settings saved.'));
});

router.get('/settings', requireAdmin, async (req, res) => {
  await renderSettings(req, res, req.query.error || null, req.query.notice || null, req.query.tab);
});

// A real request: "Add a tab in co-op admin portal settings called
// kiosk. There will be a drop down picker for choosing a semester that
// the kiosk page and all of its features are linked too. The floater
// list for that semester, the setup/cleanup, check in, check out...
// This way the kiosk can be changed each semester seamlessly." Floater
// Assignments, Setup/Cleanup, and Class Check-In/Check-Out all resolve
// this same setting (see utils/kioskSettings.js) and scope their own
// data to whichever semester is picked here.
// A real request: "Add co-op class procedures under settings on co-op
// admin portal" - parents read it from Parent Information.
// "Class procedures should have an upload for pdf and documents too."
const proceduresFileUpload = require('../utils/stagedMulter')({ storage: require('multer').memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 }, fileFilter: require('../utils/uploads').documentFileFilter });
function proceduresUpload(req, res, next) {
  proceduresFileUpload.single('file')(req, res, (err) => {
    if (err) return res.redirect('/admin/settings?tab=procedures&error=' + encodeURIComponent(err.code === 'LIMIT_FILE_SIZE' ? 'That file is too large - the limit is 20MB.' : 'Upload a PDF or Word document.'));
    next();
  });
}

router.post('/settings/procedures/file', requireAdmin, requireFullAdmin, proceduresUpload, async (req, res) => {
  if (!req.file) return res.redirect('/admin/settings?tab=procedures&error=' + encodeURIComponent('Choose a PDF or Word file to upload.'));
  try {
    await require('../utils/classProcedures').saveProceduresFile(req.file);
  } catch (err) {
    return res.redirect('/admin/settings?tab=procedures&error=' + encodeURIComponent(`Upload failed: ${err.message}`));
  }
  res.redirect('/admin/settings?tab=procedures&notice=' + encodeURIComponent('Procedures document uploaded.'));
});

router.get('/settings/procedures/file', requireAdmin, async (req, res) => {
  if (!(await require('../utils/classProcedures').sendProceduresFile(res))) res.status(404).send('Not found');
});

router.post('/settings/procedures/file/delete', requireAdmin, requireFullAdmin, async (req, res) => {
  await require('../utils/classProcedures').removeProceduresFile();
  res.redirect('/admin/settings?tab=procedures&notice=' + encodeURIComponent('Procedures document removed.'));
});

router.post('/settings/procedures', requireAdmin, requireFullAdmin, async (req, res) => {
  await require('../utils/classProcedures').saveProceduresHtml(req.body.proceduresHtml);
  res.redirect('/admin/settings?tab=procedures&notice=' + encodeURIComponent('Co-op Class Procedures saved.'));
});

// A real request: "Student portal, co-op information page should say
// Student co-op information. Instead of having the classes listed on that
// page it should list the student rules and policies." Written here (rich
// text plus an optional PDF/Word file), shown on the Student Portal.
function studentRulesUpload(req, res, next) {
  proceduresFileUpload.single('file')(req, res, (err) => {
    if (err) return res.redirect('/admin/settings?tab=studentrules&error=' + encodeURIComponent(err.code === 'LIMIT_FILE_SIZE' ? 'That file is too large - the limit is 20MB.' : 'Upload a PDF or Word document.'));
    next();
  });
}

router.post('/settings/student-rules', requireAdmin, requireFullAdmin, async (req, res) => {
  await require('../utils/classProcedures').studentRules.saveHtml(req.body.studentRulesHtml);
  res.redirect('/admin/settings?tab=studentrules&notice=' + encodeURIComponent('Student Rules & Policies saved.'));
});

router.post('/settings/student-rules/file', requireAdmin, requireFullAdmin, studentRulesUpload, async (req, res) => {
  if (!req.file) return res.redirect('/admin/settings?tab=studentrules&error=' + encodeURIComponent('Choose a PDF or Word file to upload.'));
  try {
    await require('../utils/classProcedures').studentRules.saveFile(req.file);
  } catch (err) {
    return res.redirect('/admin/settings?tab=studentrules&error=' + encodeURIComponent(`Upload failed: ${err.message}`));
  }
  res.redirect('/admin/settings?tab=studentrules&notice=' + encodeURIComponent('Student Rules & Policies document uploaded.'));
});

router.get('/settings/student-rules/file', requireAdmin, async (req, res) => {
  if (!(await require('../utils/classProcedures').studentRules.sendFile(res))) res.status(404).send('Not found');
});

router.post('/settings/student-rules/file/delete', requireAdmin, requireFullAdmin, async (req, res) => {
  await require('../utils/classProcedures').studentRules.removeFile();
  res.redirect('/admin/settings?tab=studentrules&notice=' + encodeURIComponent('Student Rules & Policies document removed.'));
});

router.post('/settings/kiosk-semester', requireAdmin, requireFullAdmin, async (req, res) => {
  const semesterId = parseInt(req.body.semesterId, 10);
  if (!semesterId) {
    return res.redirect('/admin/settings?tab=kiosk&error=' + encodeURIComponent('Choose a semester first.'));
  }
  await setActiveKioskSemesterId(semesterId);
  res.redirect('/admin/settings?tab=kiosk&notice=' + encodeURIComponent('Kiosk semester updated.'));
});

// Backup/Restore (routes/settings/backup, /settings/restore,
// /settings/restore/cancel) were removed here - they were built entirely
// around SQLite-specific mechanics (VACUUM INTO, opening a candidate file
// as a throwaway SQLite connection to validate it) that have no Postgres
// equivalent, now that the app's data lives in Supabase (see
// MIGRATION.md and utils/backup.js's own header comment). Supabase backs
// up data on its own end; a Postgres-native replacement for this feature
// is a real, separate future project, not a routine conversion.

// One shared 4-digit PIN for the kiosk's Class Check-In flow (routes/
// kiosk-class-checkin.js) - not tied to any admin account, same as
// there's exactly one admin login rather than per-admin ones. Stored
// hashed in app_settings (utils/classSchedule.js's appSetting/
// setAppSetting), seeded with a default on first boot (db/index.js).
// No "current PIN" confirmation required to change it, unlike the admin
// password above - reaching this form at all already requires being
// logged in as full Admin, and the PIN itself is a lower-stakes secondary
// check (kiosk class check-in access), not the credential that gates
// everything else the way the admin password does.
router.post('/settings/class-checkin-pin', requireAdmin, requireFullAdmin, async (req, res) => {
  const newPin = (req.body.newPin || '').trim();
  if (!/^\d{4}$/.test(newPin)) {
    return renderSettings(req, res, 'PIN must be exactly 4 digits.', null, 'classcheckin');
  }
  await setClassCheckinPin(newPin);
  await renderSettings(req, res, null, 'Class Check-In PIN updated.', 'classcheckin');
});

// A real request: "there should be a code request to exit full screen
// mode" (public/js/fullscreen-toggle.js) - reusing the same shared
// Class Check-In PIN rather than adding a whole separate secret to
// manage, per an explicit follow-up ("reuse class check in pin"). Its
// own rate limiter (not the admin-login one) for the same reason
// classCheckinPinRateLimit.js exists standalone already: an unrelated
// admin-login typo on this device shouldn't burn down attempts here, and
// vice versa. Plain JSON in/out, called from an in-page confirm prompt
// rather than a full navigation - exiting full screen shouldn't reload
// the page out from under whatever the admin was doing.
// A real request: "exiting full screen on kiosk should ask for an id
// number, otherwise it stays in full screen kiosk mode. the id number is
// the class check in id number." The kiosk's own equivalent of this
// route lives at routes/kiosk.js's own POST /fullscreen/verify-pin
// instead of adding requireAdmin here - the kiosk is deliberately
// unauthenticated (see that file's own header comment), so this
// authenticated-admin version stays exactly as it is for every other
// portal's own Full Screen button.
router.post('/fullscreen/verify-pin', requireAdmin, async (req, res) => {
  if (await fullscreenPinLimiter.isRateLimited(req.ip)) {
    return res.status(429).json({ ok: false, error: 'Too many attempts. Please wait a few minutes and try again.' });
  }
  const pin = (req.body.pin || '').trim();
  if (!(await verifyClassCheckinPin(pin))) {
    await fullscreenPinLimiter.recordFailure(req.ip);
    return res.status(401).json({ ok: false, error: 'Incorrect PIN.' });
  }
  await fullscreenPinLimiter.recordSuccess(req.ip);
  res.json({ ok: true });
});

// Admin Positions/Leaders management moved to /main-admin/admins - see
// routes/main-admin.js. A real request: "co-op admin portal. settings
// gear, admins tab. this tab should be located under the main admin
// portal settings gear as a tab. it should not be on co-op admin
// portal."

// todayStatsForType's own "of Y" denominator no longer renders anywhere
// (the Home dashboard's Today's Attendance card - a real request, with a
// reference screenshot - dropped it along with the KPI trend badges), but
// the day-scoped-denominator bug it exists to prevent is still real
// business logic worth pinning down directly rather than losing coverage
// entirely. Attached to the exported router (a function - this doesn't
// change how server.js's own `app.use(router)` sees it) so
// test/routes-dashboard-today-total.test.js can call it straight instead
// of scraping HTML for markup that's no longer there.
router.todayStatsForType = todayStatsForType;

module.exports = router;
