const express = require('express');
const router = express.Router();
const db = require('../db');
const requireAdmin = require('../middleware/requireAdmin');
const { formatDateLabel, formatDateShort, formatTime, formatDateAndTime, formatNumericDateAndTime, todayISO, weekdayOf } = require('../utils/dates');

// A real request: "Each row should not list the word day like
// wednesday/Monday. Just the date." Day-level rosters are named after
// their day ("Wednesday Parents") - the logs show just "Parents".
const WEEKDAY_WORD = /^(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+/i;
function withoutDay(name) {
  return String(name || '').replace(WEEKDAY_WORD, '') || String(name || '');
}
const { REASON_LABELS } = require('../utils/rosters');
const { toCsvRow, sendCsv } = require('../utils/spreadsheet');
const { renderViewToPdf } = require('../utils/pdfRender');
const { classesAtRiskForDay, CLASS_DAY_LABELS_FULL, listActiveClassDays } = require('../utils/classSchedule');
const { CLASS_DAY_WEEKDAY_FULL } = require('../utils/classDays');
const { substituteBoard } = require('../utils/substitutes');
const { getActiveKioskSemesterId } = require('../utils/kioskSettings');
const { membersWithMedicalNotes, lastNameOf } = require('../utils/members');
const { paginate, parsePage, parsePageSize, DEFAULT_PAGE_SIZE } = require('../utils/pagination');
const { scannedTasksForMemberDate } = require('../utils/setup');

const { easternStamp, classRegistrationLogRows, classRegistrationLogCounts } = require('../utils/classRegistration');

const LOG_TABS = ['absence', 'checkinout', 'classcheckinout', 'nametag', 'classrisk', 'substitutes', 'allergies', 'classregistration', 'missedduty'];

function sendPdf(res, filename, pdfBuffer) {
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(pdfBuffer);
}

// Every Absence/Late form submission, newest first - one row per actual
// submission event, not per roster. Reads from absence_submissions - a
// separate, append-only record of each submission (see that migration's
// own comment) - rather than the live attendance row a submission first
// writes, because a member who later checks in for real overwrites that
// row's status/source straight to 'present'/'kiosk' (a real, intended
// behavior - see routes/kiosk.js) which used to make the submission
// vanish from this log too.
//
// A real bug report: "absence log should only show the original
// submission of absence from the absence form. it doesn't need to show
// absence log from classes. absences from the absence form do still
// appear on each class roster." routes/absence.js writes one
// absence_submissions row per roster the member belongs to that day
// (getMemberRostersForDate returns the day-level Parent/Student roster
// AND every one of that member's own class rosters), so a student
// enrolled in 3 classes produced 4 near-identical rows here - the same
// submission listed 4 times, once per roster. The class rosters
// themselves still show the absence exactly as before (nothing about
// that changes) - this only trims the standalone admin Log tab back down
// to the one row that's the actual submission event, by reading just the
// day-level roster's own copy (category != 'Class Roster', the same
// distinction checkinoutCategoryClause already draws between a day-level
// and a per-class roster) instead of every roster's copy.
async function allAbsenceSubmissions(dateFilter) {
  let sql = `SELECT m.name AS "memberName", m.family_id AS "familyId", f.name AS "familyName",
             r.name AS "rosterName", a.session_date AS date, a.status,
             a.reason_category AS "reasonCategory", a.reason_text AS "reasonText", a.submitted_at AS "submittedAt"
             FROM absence_submissions a
             JOIN members m ON m.id = a.member_id
             LEFT JOIN families f ON f.id = m.family_id
             JOIN rosters r ON r.id = a.roster_id
             WHERE r.category != 'Class Roster'`;
  const params = [];
  if (dateFilter) {
    sql += ' AND a.session_date = ?';
    params.push(dateFilter);
  }
  sql += ' ORDER BY a.session_date DESC';

  return (await db
    .prepare(sql)
    .all(...params))
    .map((r) => {
      // A real request: "Absence/late log, include the date and time the
      // member submitted the form on the log. Use 12/12/2026 and 12:45pm
      // as the format." submitted_at already existed on this table
      // (absence_submissions' own migration) - the form's real submit
      // time, distinct from `date`/dateLabel above (the CLASS session
      // date the absence is FOR, which the parent can backdate/forward-
      // date independently of when they actually filled out the form).
      const { dateLabel: submittedDateLabel, timeLabel: submittedTimeLabel } = formatNumericDateAndTime(r.submittedAt);
      return {
        memberName: r.memberName,
        familyId: r.familyId,
        familyName: r.familyName,
        rosterName: withoutDay(r.rosterName),
        date: r.date,
        dateLabel: formatDateShort(r.date),
        statusLabel: r.status === 'late' ? 'Late' : 'Absent',
        reasonLabel: REASON_LABELS[r.reasonCategory] || '—',
        description: r.reasonText || '—',
        submittedDateLabel,
        submittedTimeLabel,
      };
    })
    // Date desc stays the primary sort (newest submissions first) - last
    // name only breaks ties within the same date, same as everywhere else
    // member names sort ("ABC order according to the last name").
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        lastNameOf(a.memberName).localeCompare(lastNameOf(b.memberName), undefined, { sensitivity: 'base' }) ||
        a.memberName.localeCompare(b.memberName, undefined, { sensitivity: 'base' })
    );
}

// A real request, with a reference design: "only show family name and
// dropdown to show all members in that family marked absent... new
// family entry for every day a family submits for absence." Groups the
// flat per-member submissions above by (family, date) - a family with
// members absent/late on two different days gets two separate group
// entries, one per day, each expanding to just that day's own members
// (not the family's whole history). A member with no family becomes
// their own solo group, keyed off their own id rather than a shared
// null family_id (which would otherwise incorrectly lump every familyless
// member's submissions together).
function groupAbsenceSubmissionsByFamilyAndDate(submissions) {
  const groups = new Map();
  for (const s of submissions) {
    const key = `${s.familyId != null ? `f${s.familyId}` : `solo-${s.memberName}`}|${s.date}`;
    if (!groups.has(key)) {
      groups.set(key, { key, familyName: s.familyName || s.memberName, date: s.date, dateLabel: s.dateLabel, members: [] });
    }
    groups.get(key).members.push(s);
  }
  // Insertion order already follows allAbsenceSubmissions' own date-desc/
  // last-name sort, so the first member seen in each group also fixes
  // that group's own overall sort position - no separate re-sort needed.
  return Array.from(groups.values());
}

async function absenceSubmissionDates() {
  return (await db
    .prepare(`SELECT DISTINCT session_date FROM absence_submissions ORDER BY session_date DESC`)
    .all())
    .map((r) => ({ date: r.session_date, label: formatDateShort(r.session_date) }));
}

// A real request: "Under logs tab add a class registration tab organized
// chart by day and family, families grouped together under a particular
// date." One row per class_registrations entry (the audit trail of every
// register/waitlist/cancel action - not class_enrollments, which only
// ever reflects CURRENT enrollment and would silently drop a since-
// cancelled registration from the log). `date` is the calendar day the
// registration action happened (created_at's own date half), the same
// "group by family, then by day" shape groupAbsenceSubmissionsByFamilyAndDate
// already builds for the Absence Log - reused as-is below rather than
// duplicating it, since the grouping key (familyId/familyName/memberName/
// date/dateLabel) lines up exactly.
async function allClassRegistrations(dateFilter) {
  let sql = `SELECT m.name AS "memberName", m.family_id AS "familyId", f.name AS "familyName",
             c.class_name AS "className", c.day AS "classDay",
             cr.status AS status, cr.created_at AS "createdAt",
             (SELECT MIN(cr2.created_at) FROM class_registrations cr2 WHERE cr2.student_id = cr.student_id) AS "firstAt"
             FROM class_registrations cr
             JOIN members m ON m.id = cr.student_id
             LEFT JOIN families f ON f.id = m.family_id
             JOIN classes c ON c.id = cr.class_id
             WHERE (c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM semesters arch WHERE arch.id = c.semester_id AND arch.archived_at IS NOT NULL))`;
  sql += ' ORDER BY cr.created_at DESC';

  // Dates are the Eastern calendar day it was registered (same as the
  // on-screen log, utils/classRegistration.js's classRegistrationLogRows) -
  // created_at is UTC, so an evening sign-up is already "tomorrow" there.
  return (await db
    .prepare(sql)
    .all())
    .map((r) => ({ ...r, easternDate: easternStamp(r.createdAt).date, firstEasternDate: easternStamp(r.firstAt).date }))
    .filter((r) => !dateFilter || r.easternDate === dateFilter)
    .map((r) => ({
      memberName: r.memberName,
      familyId: r.familyId,
      familyName: r.familyName,
      className: r.className,
      classDayLabel: CLASS_DAY_LABELS_FULL[r.classDay] || r.classDay,
      date: r.easternDate,
      dateLabel: formatDateLabel(r.easternDate),
      statusLabel: r.status === 'waitlisted' ? 'Waitlisted' : r.status === 'cancelled' ? 'Cancelled' : 'Confirmed',
      timeLabel: easternStamp(r.createdAt).timeLabel,
      // A real request: "Show new next to members name if its the first
      // class they have signed up for so we know that its a new family."
      // Every row from the day this member first signed up for any class
      // (several classes picked at once all count as their first).
      isNew: r.easternDate === r.firstEasternDate,
    }))
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        lastNameOf(a.memberName).localeCompare(lastNameOf(b.memberName), undefined, { sensitivity: 'base' }) ||
        a.memberName.localeCompare(b.memberName, undefined, { sensitivity: 'base' })
    );
}

// A real bug report: "There should be a seperate log for Class Check
// in/out and co-op check in/out." Both check-in kinds write onto the
// same attendance/checkouts rows (routes/kiosk.js for the front-door
// Parent/Student roster, routes/kiosk-class-checkin.js for a single
// class's own roster) - the only thing distinguishing them afterward is
// which roster the row belongs to: a class's own roster is always
// category='Class Roster' (utils/classSchedule.js's ensureClassRoster),
// while the day-level Parent/Student rosters check-in itself uses are
// category='Class Schedule' (ensureDayRoster) - anything NOT 'Class
// Roster'. kind is 'class' or 'coop', never user input.
function checkinoutCategoryClause(kind) {
  return kind === 'class' ? "r.category = 'Class Roster'" : "r.category != 'Class Roster'";
}

async function checkinoutLogRows(dateFilter, kind) {
  let sql = `SELECT m.name AS "memberName", m.family_id AS "familyId", f.name AS "familyName", r.id AS "rosterId", r.name AS "rosterName", a.session_date AS date,
             a.check_in_time AS "checkInTime", c.check_out_time AS "checkOutTime"
             FROM attendance a
             JOIN members m ON m.id = a.member_id
             LEFT JOIN families f ON f.id = m.family_id
             JOIN rosters r ON r.id = a.roster_id
             LEFT JOIN checkouts c ON c.member_id = a.member_id AND c.roster_id = a.roster_id AND c.session_date = a.session_date
             WHERE a.check_in_time IS NOT NULL AND ${checkinoutCategoryClause(kind)}`;
  const params = [];
  if (dateFilter) {
    sql += ' AND a.session_date = ?';
    params.push(dateFilter);
  }
  sql += ' ORDER BY a.check_in_time DESC';

  return db.prepare(sql).all(...params);
}

// A real request: "Co-op check in/out log, no number column. Does not
// need to show day. Just date. Organize by date and family just like
// absence/late form log", and "Class check in/out log. Organize by date
// and then class." One entry per (date, family) - or (date, class) for
// the class log - newest date first, each expanding to its own people.
function checkinoutView(rows) {
  return rows
    .map((r) => ({
      memberName: r.memberName,
      familyId: r.familyId,
      familyName: r.familyName || r.memberName,
      rosterId: r.rosterId,
      rosterName: withoutDay(r.rosterName),
      date: r.date,
      dateLabel: formatDateShort(r.date),
      checkInTime: formatTime(r.checkInTime) || '—',
      checkOutTime: r.checkOutTime ? formatTime(r.checkOutTime) : '—',
    }))
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        lastNameOf(a.memberName).localeCompare(lastNameOf(b.memberName), undefined, { sensitivity: 'base' }) ||
        a.memberName.localeCompare(b.memberName, undefined, { sensitivity: 'base' })
    );
}

function groupCheckinout(rows, kind) {
  const groups = new Map();
  for (const r of rows) {
    const id = kind === 'class' ? `c${r.rosterId}` : r.familyId != null ? `f${r.familyId}` : `solo-${r.memberName}`;
    const key = `${r.date}|${id}`;
    if (!groups.has(key)) groups.set(key, { key, name: kind === 'class' ? r.rosterName : r.familyName, date: r.date, dateLabel: r.dateLabel, members: [] });
    groups.get(key).members.push(r);
  }
  return Array.from(groups.values()).sort(
    (a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );
}

async function checkinoutLogDates(kind) {
  return (await db
    .prepare(
      `SELECT DISTINCT a.session_date FROM attendance a
       JOIN rosters r ON r.id = a.roster_id
       WHERE a.check_in_time IS NOT NULL AND ${checkinoutCategoryClause(kind)}
       ORDER BY a.session_date DESC`
    )
    .all())
    .map((r) => ({ date: r.session_date, label: formatDateShort(r.session_date) }));
}

const REQUEST_TYPE_LABELS = { new_tag: 'New Name Tag', lost_tag: 'Lost Name Tag', schedule_change: 'Schedule Change' };
const NAME_TAG_DAY_LABELS = { ...CLASS_DAY_LABELS_FULL, both: 'Both' };

async function nameTagSubmissions(showArchived, dateFilter) {
  let sql = `SELECT n.id AS id, m.name AS "memberName", n.request_type AS "requestType", n.day AS day,
             n.description AS description, n.created_at AS "createdAt"
             FROM name_tag_requests n
             JOIN members m ON m.id = n.member_id
             WHERE n.archived = ?`;
  const params = [showArchived ? 1 : 0];
  if (dateFilter) {
    sql += ' AND date(n.created_at) = ?';
    params.push(dateFilter);
  }
  sql += ' ORDER BY n.created_at DESC';

  return db.prepare(sql).all(...params);
}

// A real request: "Create a co-op admin log for each day of scheduled
// classes that makes a list of the parent members who don't scan a
// setup/cleanup badge and parent[s] who don't check in or submit an
// absence form and are a no show completel[y] ... organized by the date
// and next to each member it will show how many times they have missed
// scanning the setup/cleanup badge and how many times they didn't
// checkin or submit an absence for[m] for the day." Two independent
// "was this parent accountable today" checks, merged into one row per
// (date, member) when a parent trips both on the same day:
//
//   - Missed Setup/Cleanup: setup_task_assignments has a real suggestion
//     for this member/date (any of the 3 slots - utils/setup.js's own
//     taskAssignmentsForDate uses the identical "any slot" test), but
//     scannedTasksForMemberDate (the same real-badge-scan-only signal
//     the live Assignments page's own "Task(s) complete" badge uses - see
//     that function's own comment) never saw an actual scan from them
//     that date. Being assigned never implies completion - that's the
//     whole reason scannedTasksForMemberDate exists in the first place.
//   - No-Show: a parent member of that day's own Parent roster
//     (roster_members - whole-term membership, independent of which
//     dates that roster actually met) with neither a real check-in
//     (attendance.check_in_time) NOR an absence_submissions row for that
//     roster/date - they simply never showed up and never said why.
//     A real request ("Check if manual input of attendance is checked"):
//     an admin marking them Present or Late by hand on the Attendance
//     grid (source 'manual', no check_in_time) also counts as showing up.
//
// A later real request: "Should only count that day and the previous
// dates. Should not count nothing being marked for upcoming dates." Both
// look at today and earlier only - never an upcoming co-op date.
async function missedSetupCleanupRows() {
  const assignmentRows = await db
    .prepare(
      `SELECT sta.member_id AS "memberId", sta.session_date AS date, m.name AS "memberName",
              m.family_id AS "familyId", f.name AS "familyName"
       FROM setup_task_assignments sta
       JOIN members m ON m.id = sta.member_id
       LEFT JOIN families f ON f.id = m.family_id
       WHERE (sta.task_item_id IS NOT NULL OR sta.task_item_id_2 IS NOT NULL OR sta.task_item_id_3 IS NOT NULL)
         AND sta.session_date <= ?
       ORDER BY sta.session_date ASC`
    )
    .all(todayISO());

  // Grouped by date so scannedTasksForMemberDate (one query per date) only
  // runs once per distinct date, not once per assignment row.
  const byDate = new Map();
  for (const r of assignmentRows) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }

  const missed = [];
  for (const [date, rows] of byDate) {
    const scanned = await scannedTasksForMemberDate(date);
    for (const r of rows) {
      if (!scanned[r.memberId]) missed.push(r);
    }
  }
  return missed;
}

const { noShowRows } = require('../utils/missedDutyWarnings');

// Merges the two miss lists above into one row per (date, member),
// stamping each row with BOTH counters' running totals as of that date -
// both numbers show on every row that member appears on, not just
// whichever counter that specific date's own flag was for, so an admin
// scanning down the dated log sees the full pattern building for a
// repeat offender either way. Chronological (date-ascending) processing
// is what makes "running total as of this date" meaningful; the two
// source lists are already date-ascending on their own, but need a true
// merge (not simply concatenated) so a member flagged for both reasons
// on the SAME date still lands on exactly one row with both counts
// correct, not two half-populated rows.
async function missedDutyRows() {
  const [missedScans, noShows] = await Promise.all([missedSetupCleanupRows(), noShowRows()]);
  // Belt and braces for the "never an upcoming date" rule above: drop any
  // row whose date isn't a real YYYY-MM-DD on or before today.
  const today = todayISO();
  const notUpcoming = (r) => /^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) && String(r.date) <= today;
  const events = [...missedScans.filter(notUpcoming).map((r) => ({ ...r, kind: 'scan' })), ...noShows.filter(notUpcoming).map((r) => ({ ...r, kind: 'noshow' }))].sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  const scanCounts = new Map();
  const noShowCounts = new Map();
  const rowsByKey = new Map();
  const orderedKeys = [];

  for (const e of events) {
    const key = `${e.date}|${e.memberId}`;
    if (!rowsByKey.has(key)) {
      rowsByKey.set(key, {
        date: e.date,
        dateLabel: formatDateLabel(e.date),
        memberId: e.memberId,
        memberName: e.memberName,
        familyId: e.familyId,
        familyName: e.familyName,
        missedScan: false,
        noShow: false,
      });
      orderedKeys.push(key);
    }
    const row = rowsByKey.get(key);
    if (e.kind === 'scan') {
      scanCounts.set(e.memberId, (scanCounts.get(e.memberId) || 0) + 1);
      row.missedScan = true;
    } else {
      noShowCounts.set(e.memberId, (noShowCounts.get(e.memberId) || 0) + 1);
      row.noShow = true;
    }
    row.scanCount = scanCounts.get(e.memberId) || 0;
    row.noShowCount = noShowCounts.get(e.memberId) || 0;
  }

  // Newest-first for display, same convention every other tab on this
  // page uses (allAbsenceSubmissions and friends) - AFTER the running
  // totals above were computed in true chronological (ascending) order,
  // which is the only order that makes "running total" mean anything.
  return orderedKeys
    .map((k) => rowsByKey.get(k))
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        lastNameOf(a.memberName).localeCompare(lastNameOf(b.memberName), undefined, { sensitivity: 'base' }) ||
        a.memberName.localeCompare(b.memberName, undefined, { sensitivity: 'base' })
    );
}

function groupMissedDutyRowsByDate(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.date)) groups.set(r.date, { date: r.date, dateLabel: r.dateLabel, members: [] });
    groups.get(r.date).members.push(r);
  }
  return Array.from(groups.values());
}

// A real request: "Class cancelation log should be a log by date[,] on
// each class row that is a class cancelation risk it shows a tally
// number of how many times this class has been at risk for
// cancelation[.] Add a filter button for choosing date or class."
// classesAtRiskForDay (utils/classSchedule.js) is a pure, on-demand
// computation - there has never been a table recording past risk flags,
// and no way to reconstruct a class's actual historical enrollment
// (class_enrollments has no date dimension at all - see that table's own
// migration). Rather than start a new table that could only ever log
// going forward (an empty log today, no past dates ever possible),
// this REPLAYS the real question - "would this class have shown as at
// risk on date X?" - for every date that could possibly have flagged
// one: classesAtRiskForDay can only ever return something for a date
// with at least one qualifying absence form submission, so every other
// date is skipped outright rather than run through the full computation
// for nothing. The one honest approximation this makes: it checks each
// PAST date's real absence-form history (absence_submissions genuinely
// is per-date, append-only) against TODAY's current class roster, not
// that day's actual roster - the same tradeoff classesAtRiskForDay
// already makes for any date handed to it directly, not something new
// this log introduces.
async function classCancellationRiskRows() {
  // Real, append-only absence-form history (member_id + the date it was
  // FOR), grouped by date up front in one query - the signal
  // classesAtRiskForDay's own default lookup can't give a past date a
  // reliable answer on, since it reads the live, overwritable
  // `attendance` row instead (see that function's own absentIdsOverride
  // comment for the full story on why).
  const submissionRows = await db
    .prepare(`SELECT session_date, member_id FROM absence_submissions WHERE status = 'absent'`)
    .all();
  if (submissionRows.length === 0) return [];
  const absentIdsByDate = new Map();
  for (const r of submissionRows) {
    if (!absentIdsByDate.has(r.session_date)) absentIdsByDate.set(r.session_date, new Set());
    absentIdsByDate.get(r.session_date).add(r.member_id);
  }
  const submissionDates = Array.from(absentIdsByDate.keys()).sort();

  const activeDays = new Set(await listActiveClassDays());
  const dayNameForWeekday = {};
  Object.entries(CLASS_DAY_WEEKDAY_FULL).forEach(([name, num]) => {
    dayNameForWeekday[num] = name;
  });

  const rows = [];
  for (const date of submissionDates) {
    const dayName = dayNameForWeekday[weekdayOf(date)];
    if (!dayName || !activeDays.has(dayName)) continue;
    const atRisk = await classesAtRiskForDay(dayName, date, absentIdsByDate.get(date));
    for (const c of atRisk) {
      rows.push({
        date,
        dateLabel: formatDateLabel(date),
        classId: c.classId,
        className: c.className,
        hourLabel: c.hourLabel,
        room: c.room,
        enrolledCount: c.enrolledCount,
        expectedCount: c.expectedCount,
      });
    }
  }

  // Running tally per class, computed in true chronological order (the
  // loop above already walked submissionDates ascending) - same "stamp
  // the running total onto every row, right when it's processed" shape
  // routes/admin-logs.js's own missedDutyRows already established.
  const tallies = new Map();
  for (const r of rows) {
    const tally = (tallies.get(r.classId) || 0) + 1;
    tallies.set(r.classId, tally);
    r.riskTally = tally;
  }

  // Newest-first for display, same convention every other tab on this
  // page uses - after the running tally above was computed in true
  // ascending order, which is the only order "running total" means
  // anything in.
  return rows.sort((a, b) => b.date.localeCompare(a.date) || a.className.localeCompare(b.className, undefined, { sensitivity: 'base' }));
}

function groupClassRiskRowsByDate(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.date)) groups.set(r.date, { date: r.date, dateLabel: r.dateLabel, classes: [] });
    groups.get(r.date).classes.push(r);
  }
  return Array.from(groups.values());
}

// A real request: "Substitutes needed should have the same date picker
// and page organization as class cancelation risk." One row per teacher/
// assistant who needed a floater, across every co-op date with a real
// absence/late form or a substitute assignment (plus today, when it's a
// co-op day, for the automatic 5-minutes-late check) - grouped by date.
// Only the active semester's classes, same as the board always was.
async function substituteLogRows(dateFilter) {
  const activeDays = await listActiveClassDays();
  const dayNameForWeekday = {};
  Object.entries(CLASS_DAY_WEEKDAY_FULL).forEach(([name, num]) => {
    dayNameForWeekday[num] = name;
  });
  let dates;
  if (dateFilter) {
    dates = [dateFilter];
  } else {
    const found = new Set(
      (await db.prepare("SELECT DISTINCT session_date AS d FROM absence_submissions WHERE status IN ('absent', 'late')").all())
        .concat(await db.prepare("SELECT DISTINCT session_date AS d FROM substitute_assignments WHERE slot_type = 'class'").all())
        .map((r) => r.d)
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || ''))
    );
    const today = todayISO();
    if (activeDays.includes(dayNameForWeekday[weekdayOf(today)])) found.add(today);
    dates = Array.from(found).filter((d) => d <= today);
  }
  const semesterId = await getActiveKioskSemesterId();
  const rows = [];
  for (const date of dates.sort().reverse()) {
    const day = dayNameForWeekday[weekdayOf(date)];
    if (!day || !activeDays.includes(day)) continue;
    const board = await substituteBoard(day, date, semesterId);
    for (const hour of board) {
      for (const slot of hour.slots) {
        if (slot.slotType !== 'class') continue;
        rows.push({
          date,
          dateLabel: formatDateShort(date),
          hourLabel: hour.label,
          className: slot.label,
          room: slot.room || '',
          reason: slot.reason,
          statusLabel: !slot.assigned ? 'Needs Substitute' : slot.overdue ? 'No-show - Needs Sub Again' : slot.assigned.status === 'pending' ? 'Awaiting Approval' : 'Filled',
          statusClass: !slot.assigned || slot.overdue ? 'absent' : slot.assigned.status === 'pending' ? 'pending' : 'present',
          assignedName: slot.assigned ? slot.assigned.name + (slot.assigned.infant ? ' (infant)' : '') : '',
        });
      }
    }
  }
  return rows;
}

function groupRowsByDate(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.date)) groups.set(r.date, { date: r.date, dateLabel: r.dateLabel, rows: [] });
    groups.get(r.date).rows.push(r);
  }
  return Array.from(groups.values());
}

async function substituteLogLocals(req) {
  const dateFilter = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : '';
  const allRows = await substituteLogRows(dateFilter);
  return { dateFilter, dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates', allRows };
}

router.get('/logs', requireAdmin, async (req, res) => {
  const tab = LOG_TABS.includes(req.query.tab) ? req.query.tab : 'absence';
  const dateFilter = req.query.date || '';

  if (tab === 'checkinout' || tab === 'classcheckinout') {
    const kind = tab === 'classcheckinout' ? 'class' : 'coop';
    const allRows = checkinoutView(await checkinoutLogRows(dateFilter, kind));
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
    const pagination = paginate(groupCheckinout(allRows, kind), parsePage(req.query.page), pageSize);
    return res.render('admin-logs', {
      title: kind === 'class' ? 'Class Check-In/Out Log' : 'Co-op Check-In/Out Log',
      tab,
      groups: pagination.items,
      allRows,
      pagination,
      viewingAll: pageSize === Infinity,
      baseHref: `/admin/logs?tab=${tab}${dateFilter ? `&date=${encodeURIComponent(dateFilter)}` : ''}&`,
      dates: await checkinoutLogDates(kind),
      dateFilter,
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  if (tab === 'nametag') {
    const showArchived = req.query.archived === '1';
    const allSubmissions = (await nameTagSubmissions(showArchived, dateFilter)).map((r) => ({
      id: r.id,
      ...formatDateAndTime(r.createdAt),
      memberName: r.memberName,
      requestTypeLabel: REQUEST_TYPE_LABELS[r.requestType] || r.requestType,
      dayLabel: NAME_TAG_DAY_LABELS[r.day] || r.day,
      description: r.description || '—',
    }));
    const dates = (await db
      .prepare(`SELECT DISTINCT date(created_at)::text AS d FROM name_tag_requests WHERE archived = ? ORDER BY d DESC`)
      .all(showArchived ? 1 : 0))
      .map((r) => ({ date: r.d, label: formatDateShort(r.d) }));
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
    const pagination = paginate(allSubmissions, parsePage(req.query.page), pageSize);
    return res.render('admin-logs', {
      title: 'Name Tag Request Form Log',
      tab,
      submissions: pagination.items,
      allSubmissions,
      pagination,
      viewingAll: pageSize === Infinity,
      baseHref: `/admin/logs?tab=nametag${showArchived ? '&archived=1' : ''}${dateFilter ? `&date=${encodeURIComponent(dateFilter)}` : ''}&`,
      dates,
      dateFilter,
      showArchived,
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  if (tab === 'classrisk') {
    // "Add a filter button for choosing date or class" - two mutually
    // exclusive filter modes on the same log, not two separate filters
    // both active at once (filtering to one specific date AND one
    // specific class at the same time would almost always show nothing,
    // since a class is rarely at risk on more than a handful of dates).
    const filterBy = req.query.filterBy === 'class' ? 'class' : 'date';
    const classIdFilter = req.query.classId ? parseInt(req.query.classId, 10) : null;
    const riskDateFilter = filterBy === 'date' ? req.query.date || '' : '';

    const allRows = await classCancellationRiskRows();
    // Already newest-first (classCancellationRiskRows' own sort) - a Map
    // keyed by date/classId preserves first-seen order, so both filter
    // dropdowns stay newest-first/already-sorted too without a separate
    // sort pass.
    const dates = Array.from(new Map(allRows.map((r) => [r.date, { date: r.date, label: r.dateLabel }])).values());
    const classOptions = Array.from(new Map(allRows.map((r) => [r.classId, { classId: r.classId, className: r.className }])).values()).sort(
      (a, b) => a.className.localeCompare(b.className, undefined, { sensitivity: 'base' })
    );

    const filteredRows =
      filterBy === 'class' && classIdFilter != null
        ? allRows.filter((r) => r.classId === classIdFilter)
        : riskDateFilter
          ? allRows.filter((r) => r.date === riskDateFilter)
          : allRows;
    const dateGroups = groupClassRiskRowsByDate(filteredRows);
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
    const pagination = paginate(dateGroups, parsePage(req.query.page), pageSize);
    const classNameFilter = classIdFilter != null ? (classOptions.find((c) => c.classId === classIdFilter) || {}).className : null;

    return res.render('admin-logs', {
      title: 'Class Cancellation Risk',
      tab,
      filterBy,
      dateGroups: pagination.items,
      allSubmissions: filteredRows,
      pagination,
      viewingAll: pageSize === Infinity,
      baseHref: `/admin/logs?tab=classrisk&filterBy=${filterBy}${riskDateFilter ? `&date=${encodeURIComponent(riskDateFilter)}` : ''}${classIdFilter != null ? `&classId=${classIdFilter}` : ''}&`,
      dates,
      classOptions,
      dateFilter: riskDateFilter,
      dateFilterLabel: riskDateFilter ? formatDateLabel(riskDateFilter) : 'All dates',
      classIdFilter,
      classNameFilter,
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  if (tab === 'substitutes') {
    const { dateFilter: subDate, dateFilterLabel, allRows } = await substituteLogLocals(req);
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
    const pagination = paginate(groupRowsByDate(allRows), parsePage(req.query.page), pageSize);
    return res.render('admin-logs', {
      title: 'Substitutes Needed',
      tab,
      dateGroups: pagination.items,
      allSubmissions: allRows,
      pagination,
      viewingAll: pageSize === Infinity,
      baseHref: `/admin/logs?tab=substitutes${subDate ? `&date=${encodeURIComponent(subDate)}` : ''}&`,
      dateFilter: subDate,
      dateFilterLabel,
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  if (tab === 'allergies') {
    return res.render('admin-logs', {
      title: 'Allergies/Medical Log',
      tab,
      medicalMembers: await membersWithMedicalNotes(),
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  if (tab === 'missedduty') {
    const allRows = await missedDutyRows();
    // allRows is already newest-first (missedDutyRows' own sort) - a Map
    // keyed by date preserves first-seen order, so this stays newest-
    // first too without a separate sort.
    const dates = Array.from(new Map(allRows.map((r) => [r.date, { date: r.date, label: r.dateLabel }])).values());
    const filteredRows = dateFilter ? allRows.filter((r) => r.date === dateFilter) : allRows;
    const dateGroups = groupMissedDutyRowsByDate(filteredRows);
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
    const pagination = paginate(dateGroups, parsePage(req.query.page), pageSize);
    return res.render('admin-logs', {
      title: 'Missed Duty / No-Show Log',
      tab,
      dateGroups: pagination.items,
      allSubmissions: filteredRows,
      pagination,
      viewingAll: pageSize === Infinity,
      baseHref: `/admin/logs?tab=missedduty${dateFilter ? `&date=${encodeURIComponent(dateFilter)}` : ''}&`,
      dates,
      dateFilter,
      dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  // A real request: "Class Registration log should look like this" -
  // one flat table (views/partials/class-registration-log.ejs), same as
  // Classes > Class Registration Log.
  if (tab === 'classregistration') {
    // A real request: "Class registration log, should be a row log like
    // other logs not card style. organize by date and rows organized by
    // time." One accordion per (Eastern) registration date, newest date
    // first; inside, one row per registration in time order.
    const regDate = /^\d{4}-\d{2}-\d{2}$/.test(dateFilter) ? dateFilter : '';
    const regRows = await classRegistrationLogRows({ dateFilter: regDate });
    const byDate = new Map();
    for (const r of regRows) {
      if (!byDate.has(r.date)) byDate.set(r.date, { date: r.date, dateLabel: formatDateShort(r.date), rows: [] });
      byDate.get(r.date).rows.push(r);
    }
    const groups = Array.from(byDate.values()).sort((x, y) => y.date.localeCompare(x.date));
    groups.forEach((g) => g.rows.sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)) || x.id - y.id));
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
    const pagination = paginate(groups, parsePage(req.query.page), pageSize);
    const returnTo = `/admin/logs?tab=classregistration${regDate ? `&date=${regDate}` : ''}`;
    return res.render('admin-logs', {
      title: 'Class Registration Log',
      tab,
      dateGroups: pagination.items,
      counts: classRegistrationLogCounts(regRows),
      pagination,
      viewingAll: pageSize === Infinity,
      baseHref: `${returnTo}&`,
      dateFilter: regDate,
      dateFilterLabel: regDate ? formatDateShort(regDate) : 'All dates',
      canCancel: Boolean(res.locals.isFullAdmin),
      returnTo,
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  const allSubmissions = await allAbsenceSubmissions(dateFilter);
  const allFamilyGroups = groupAbsenceSubmissionsByFamilyAndDate(allSubmissions);
  const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
  const pagination = paginate(allFamilyGroups, parsePage(req.query.page), pageSize);
  res.render('admin-logs', {
    title: 'Absence/Late Form Log',
    tab,
    familyGroups: pagination.items,
    allSubmissions,
    pagination,
    viewingAll: pageSize === Infinity,
    baseHref: `/admin/logs?tab=absence${dateFilter ? `&date=${encodeURIComponent(dateFilter)}` : ''}&`,
    dates: await absenceSubmissionDates(),
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

// --- Allergies/Medical: shared by the Logs tab above and the popup
// button on roster/class view pages (fetched as a fragment, same pattern
// as the Class Schedule "View" popup). ---

router.get('/logs/allergies/fragment', requireAdmin, async (req, res) => {
  res.render('partials/allergy-log-popup-fragment', { medicalMembers: await membersWithMedicalNotes() });
});

router.get('/logs/allergies/export.csv', requireAdmin, async (req, res) => {
  const typeLabel = (t) => (t === 'parent' ? 'Parent' : 'Student');
  const lines = [
    toCsvRow(['Name', 'Type', 'Grade Level', 'Medical Notes']),
    ...(await membersWithMedicalNotes()).map((m) => toCsvRow([m.name, typeLabel(m.member_type), m.grade_level || '', m.medical_notes])),
  ];
  sendCsv(res, 'allergies-medical-log.csv', lines);
});

router.get('/logs/allergies/print', requireAdmin, async (req, res) => {
  res.render('logs-allergies-print', { title: 'Allergies/Medical Log', medicalMembers: await membersWithMedicalNotes() });
});

// isFullAdmin is normally set once per request by server.js's own
// res.locals middleware, which every *-print.ejs view's included
// partials/admin-nav relies on - but renderViewToPdf renders through
// req.app.render(), which only sees the locals object handed to it, not
// res.locals, so it has to be passed through explicitly here (and below)
// or admin-nav throws trying to read it.
router.get('/logs/allergies/download.pdf', requireAdmin, async (req, res) => {
  const pdf = await renderViewToPdf(req, 'logs-allergies-print', { isFullAdmin: res.locals.isFullAdmin, title: 'Allergies/Medical Log', medicalMembers: await membersWithMedicalNotes() });
  sendPdf(res, 'allergies-medical-log.pdf', pdf);
});

router.get('/logs/absence/export.csv', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const submissions = await allAbsenceSubmissions(dateFilter);
  const lines = [
    toCsvRow(['Name', 'Roster', 'Date', 'Status', 'Reason', 'Description', 'Submitted Date', 'Submitted Time']),
    ...submissions.map((s) =>
      toCsvRow([s.memberName, s.rosterName, s.dateLabel, s.statusLabel, s.reasonLabel, s.description || '', s.submittedDateLabel || '', s.submittedTimeLabel || ''])
    ),
  ];
  sendCsv(res, 'absence-late-log.csv', lines);
});

router.get('/logs/absence/print', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  res.render('logs-absence-print', {
    title: 'Absence/Late Form Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allSubmissions: await allAbsenceSubmissions(dateFilter),
  });
});

router.get('/logs/absence/download.pdf', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const pdf = await renderViewToPdf(req, 'logs-absence-print', {
    isFullAdmin: res.locals.isFullAdmin,
    title: 'Absence/Late Form Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allSubmissions: await allAbsenceSubmissions(dateFilter),
  });
  sendPdf(res, 'absence-late-log.pdf', pdf);
});

router.get('/logs/classrisk/export.csv', requireAdmin, async (req, res) => {
  const filterBy = req.query.filterBy === 'class' ? 'class' : 'date';
  const classIdFilter = req.query.classId ? parseInt(req.query.classId, 10) : null;
  const dateFilter = filterBy === 'date' ? req.query.date || '' : '';
  const allRows = await classCancellationRiskRows();
  const rows =
    filterBy === 'class' && classIdFilter != null
      ? allRows.filter((r) => r.classId === classIdFilter)
      : dateFilter
        ? allRows.filter((r) => r.date === dateFilter)
        : allRows;
  const lines = [
    toCsvRow(['Date', 'Hour', 'Class', 'Room', 'Expected', 'Enrolled', 'Times At Risk (this class)']),
    ...rows.map((r) => toCsvRow([r.dateLabel, r.hourLabel, r.className, r.room || '', String(r.expectedCount), String(r.enrolledCount), String(r.riskTally)])),
  ];
  sendCsv(res, 'class-cancellation-risk-log.csv', lines);
});

router.get('/logs/classrisk/print', requireAdmin, async (req, res) => {
  const filterBy = req.query.filterBy === 'class' ? 'class' : 'date';
  const classIdFilter = req.query.classId ? parseInt(req.query.classId, 10) : null;
  const dateFilter = filterBy === 'date' ? req.query.date || '' : '';
  const allRows = await classCancellationRiskRows();
  const rows =
    filterBy === 'class' && classIdFilter != null
      ? allRows.filter((r) => r.classId === classIdFilter)
      : dateFilter
        ? allRows.filter((r) => r.date === dateFilter)
        : allRows;
  res.render('logs-classrisk-print', {
    title: 'Class Cancellation Risk',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    classNameFilter: classIdFilter != null ? (allRows.find((r) => r.classId === classIdFilter) || {}).className || null : null,
    allSubmissions: rows,
  });
});

router.get('/logs/classrisk/download.pdf', requireAdmin, async (req, res) => {
  const filterBy = req.query.filterBy === 'class' ? 'class' : 'date';
  const classIdFilter = req.query.classId ? parseInt(req.query.classId, 10) : null;
  const dateFilter = filterBy === 'date' ? req.query.date || '' : '';
  const allRows = await classCancellationRiskRows();
  const rows =
    filterBy === 'class' && classIdFilter != null
      ? allRows.filter((r) => r.classId === classIdFilter)
      : dateFilter
        ? allRows.filter((r) => r.date === dateFilter)
        : allRows;
  const pdf = await renderViewToPdf(req, 'logs-classrisk-print', {
    isFullAdmin: res.locals.isFullAdmin,
    title: 'Class Cancellation Risk',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    classNameFilter: classIdFilter != null ? (allRows.find((r) => r.classId === classIdFilter) || {}).className || null : null,
    allSubmissions: rows,
  });
  sendPdf(res, 'class-cancellation-risk-log.pdf', pdf);
});

// Missed Duty / No-Show > Warning Email Settings (utils/missedDutyWarnings.js).
router.get('/logs/missedduty/warning-settings', requireAdmin, async (req, res) => {
  const missedDutyWarnings = require('../utils/missedDutyWarnings');
  const settings = await missedDutyWarnings.getSettings();
  res.render('admin-missedduty-warning-settings', {
    title: 'Warning Email Settings',
    settings,
    previewValues: { family_name: 'Smith Family', no_show_count: settings.noShowThreshold || 2, personal_absence_count: settings.personalAbsenceThreshold || 3, date: formatDateShort(todayISO()) },
    notice: req.query.notice || null,
  });
});

router.post('/logs/missedduty/warning-settings', requireAdmin, async (req, res) => {
  const missedDutyWarnings = require('../utils/missedDutyWarnings');
  await missedDutyWarnings.saveSettings({
    enabled: req.body.enabled === '1',
    noShowThreshold: req.body.noShowThreshold,
    personalAbsenceThreshold: req.body.personalAbsenceThreshold,
    subject: req.body.subject,
    bodyHtml: req.body.body,
  });
  res.redirect('/admin/logs/missedduty/warning-settings?notice=' + encodeURIComponent('Warning email settings saved.'));
});

router.get('/logs/missedduty/export.csv', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allRows = await missedDutyRows();
  const rows = dateFilter ? allRows.filter((r) => r.date === dateFilter) : allRows;
  const lines = [
    toCsvRow(['Date', 'Name', 'Family', 'Missed Setup/Cleanup This Date', 'No-Show This Date', 'Missed Setup/Cleanup Total', 'No-Show Total']),
    ...rows.map((r) =>
      toCsvRow([
        r.dateLabel,
        r.memberName,
        r.familyName || '',
        r.missedScan ? 'Yes' : '',
        r.noShow ? 'Yes' : '',
        String(r.scanCount),
        String(r.noShowCount),
      ])
    ),
  ];
  sendCsv(res, 'missed-duty-no-show-log.csv', lines);
});

router.get('/logs/missedduty/print', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allRows = await missedDutyRows();
  res.render('logs-missedduty-print', {
    title: 'Missed Duty / No-Show Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allSubmissions: dateFilter ? allRows.filter((r) => r.date === dateFilter) : allRows,
  });
});

router.get('/logs/missedduty/download.pdf', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allRows = await missedDutyRows();
  const pdf = await renderViewToPdf(req, 'logs-missedduty-print', {
    isFullAdmin: res.locals.isFullAdmin,
    title: 'Missed Duty / No-Show Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allSubmissions: dateFilter ? allRows.filter((r) => r.date === dateFilter) : allRows,
  });
  sendPdf(res, 'missed-duty-no-show-log.pdf', pdf);
});

router.get('/logs/classregistration/export.csv', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const registrations = await allClassRegistrations(dateFilter);
  const lines = [
    toCsvRow(['Name', 'New', 'Class', 'Day', 'Date', 'Time', 'Status']),
    ...registrations.map((r) => toCsvRow([r.memberName, r.isNew ? 'New' : '', r.className, r.classDayLabel, r.dateLabel, r.timeLabel, r.statusLabel])),
  ];
  sendCsv(res, 'class-registration-log.csv', lines);
});

router.get('/logs/classregistration/print', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  res.render('logs-classregistration-print', {
    title: 'Class Registration Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allSubmissions: await allClassRegistrations(dateFilter),
  });
});

router.get('/logs/classregistration/download.pdf', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const pdf = await renderViewToPdf(req, 'logs-classregistration-print', {
    isFullAdmin: res.locals.isFullAdmin,
    title: 'Class Registration Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allSubmissions: await allClassRegistrations(dateFilter),
  });
  sendPdf(res, 'class-registration-log.pdf', pdf);
});

router.get('/logs/checkinout/export.csv', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const rows = checkinoutView(await checkinoutLogRows(dateFilter, 'coop'));
  const lines = [
    toCsvRow(['Date', 'Family', 'Name', 'Check-In Time', 'Check-Out Time', 'Roster']),
    ...rows.map((r) =>
      toCsvRow([r.dateLabel, r.familyName, r.memberName, r.checkInTime === '—' ? '' : r.checkInTime, r.checkOutTime === '—' ? '' : r.checkOutTime, r.rosterName])
    ),
  ];
  sendCsv(res, 'co-op-check-in-out-log.csv', lines);
});

router.get('/logs/checkinout/print', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allRows = checkinoutView(await checkinoutLogRows(dateFilter, 'coop'));
  res.render('logs-checkinout-print', {
    title: 'Co-op Check-In/Out Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allRows,
  });
});

router.get('/logs/checkinout/download.pdf', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allRows = checkinoutView(await checkinoutLogRows(dateFilter, 'coop'));
  const pdf = await renderViewToPdf(req, 'logs-checkinout-print', {
    isFullAdmin: res.locals.isFullAdmin,
    title: 'Co-op Check-In/Out Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allRows,
  });
  sendPdf(res, 'co-op-check-in-out-log.pdf', pdf);
});

router.get('/logs/classcheckinout/export.csv', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const rows = checkinoutView(await checkinoutLogRows(dateFilter, 'class'));
  const lines = [
    toCsvRow(['Date', 'Class', 'Name', 'Check-In Time', 'Check-Out Time']),
    ...rows.map((r) =>
      toCsvRow([r.dateLabel, r.rosterName, r.memberName, r.checkInTime === '—' ? '' : r.checkInTime, r.checkOutTime === '—' ? '' : r.checkOutTime])
    ),
  ];
  sendCsv(res, 'class-check-in-out-log.csv', lines);
});

router.get('/logs/classcheckinout/print', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allRows = checkinoutView(await checkinoutLogRows(dateFilter, 'class'));
  res.render('logs-classcheckinout-print', {
    title: 'Class Check-In/Out Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allRows,
  });
});

router.get('/logs/classcheckinout/download.pdf', requireAdmin, async (req, res) => {
  const dateFilter = req.query.date || '';
  const allRows = checkinoutView(await checkinoutLogRows(dateFilter, 'class'));
  const pdf = await renderViewToPdf(req, 'logs-classcheckinout-print', {
    isFullAdmin: res.locals.isFullAdmin,
    title: 'Class Check-In/Out Log',
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allRows,
  });
  sendPdf(res, 'class-check-in-out-log.pdf', pdf);
});

router.get('/logs/nametag/export.csv', requireAdmin, async (req, res) => {
  const showArchived = req.query.archived === '1';
  const dateFilter = req.query.date || '';
  const submissions = await nameTagSubmissions(showArchived, dateFilter);
  const lines = [
    toCsvRow(['Name', 'Request', 'Date', 'Time', 'Description']),
    ...submissions.map((r) => {
      const { dateLabel, timeLabel } = formatDateAndTime(r.createdAt);
      return toCsvRow([r.memberName, REQUEST_TYPE_LABELS[r.requestType] || r.requestType, dateLabel, timeLabel, r.description || '']);
    }),
  ];
  sendCsv(res, `name-tag-${showArchived ? 'archived' : 'requests'}.csv`, lines);
});

router.get('/logs/nametag/print', requireAdmin, async (req, res) => {
  const showArchived = req.query.archived === '1';
  const dateFilter = req.query.date || '';
  const allSubmissions = (await nameTagSubmissions(showArchived, dateFilter)).map((r) => ({
    ...formatDateAndTime(r.createdAt),
    memberName: r.memberName,
    requestTypeLabel: REQUEST_TYPE_LABELS[r.requestType] || r.requestType,
    dayLabel: NAME_TAG_DAY_LABELS[r.day] || r.day,
    description: r.description || '—',
  }));
  res.render('logs-nametag-print', {
    title: showArchived ? 'Archived Name Tag Request Form Log' : 'Name Tag Request Form Log',
    showArchived,
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allSubmissions,
  });
});

router.get('/logs/nametag/download.pdf', requireAdmin, async (req, res) => {
  const showArchived = req.query.archived === '1';
  const dateFilter = req.query.date || '';
  const allSubmissions = (await nameTagSubmissions(showArchived, dateFilter)).map((r) => ({
    ...formatDateAndTime(r.createdAt),
    memberName: r.memberName,
    requestTypeLabel: REQUEST_TYPE_LABELS[r.requestType] || r.requestType,
    dayLabel: NAME_TAG_DAY_LABELS[r.day] || r.day,
    description: r.description || '—',
  }));
  const pdf = await renderViewToPdf(req, 'logs-nametag-print', {
    isFullAdmin: res.locals.isFullAdmin,
    title: showArchived ? 'Archived Name Tag Request Form Log' : 'Name Tag Request Form Log',
    showArchived,
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateShort(dateFilter) : 'All dates',
    allSubmissions,
  });
  sendPdf(res, `name-tag-${showArchived ? 'archived' : 'requests'}.pdf`, pdf);
});

router.post('/logs/nametag/:id/archive', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await db.prepare('UPDATE name_tag_requests SET archived = 1 WHERE id = ?').run(id);
  res.redirect('/admin/logs?tab=nametag');
});

router.post('/logs/nametag/:id/unarchive', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await db.prepare('UPDATE name_tag_requests SET archived = 0 WHERE id = ?').run(id);
  res.redirect('/admin/logs?tab=nametag&archived=1');
});

router.get('/logs/substitutes/print', requireAdmin, async (req, res) => {
  const { dateFilter, dateFilterLabel, allRows } = await substituteLogLocals(req);
  res.render('logs-substitutes-print', { title: 'Substitutes Needed', dateFilter, dateFilterLabel, rows: allRows });
});

router.get('/logs/substitutes/download.pdf', requireAdmin, async (req, res) => {
  const { dateFilter, dateFilterLabel, allRows } = await substituteLogLocals(req);
  const pdf = await renderViewToPdf(req, 'logs-substitutes-print', {
    isFullAdmin: res.locals.isFullAdmin,
    title: 'Substitutes Needed',
    dateFilter,
    dateFilterLabel,
    rows: allRows,
  });
  sendPdf(res, 'substitutes-needed.pdf', pdf);
});

router.get('/logs/substitutes/export.csv', requireAdmin, async (req, res) => {
  const { allRows } = await substituteLogLocals(req);
  const lines = [toCsvRow(['Date', 'Hour', 'Class', 'Room', 'Reason', 'Status', 'Assigned'])];
  for (const r of allRows) lines.push(toCsvRow([r.dateLabel, r.hourLabel, r.className, r.room, r.reason, r.statusLabel, r.assignedName]));
  sendCsv(res, 'substitutes-needed.csv', lines);
});

// Old standalone URLs now live under the unified Logs tab.
router.get('/absence-list', requireAdmin, (req, res) => {
  res.redirect('/admin/logs?tab=absence' + (req.query.date ? '&date=' + encodeURIComponent(req.query.date) : ''));
});
router.get('/checkinout-log', requireAdmin, (req, res) => {
  res.redirect('/admin/logs?tab=checkinout' + (req.query.date ? '&date=' + encodeURIComponent(req.query.date) : ''));
});

module.exports = router;
