// Missed Duty / No-Show warning emails. A real request: "Add a button that
// says warning email settings... send email after how many no shows? And
// send email after how many personal absences? The description box and
// full editing features for writing the email, it should show a full email
// preview below... This email goes out once a week the day after each day
// of co-op the family is registered for in the system."
//
// Once a day (utils/scheduledCampaigns.js's dispatchAllDue, from 8am
// Eastern), if yesterday was a co-op day, every family with a parent on
// that day's parent roster is checked: their no-shows (a parent who
// neither checked in nor sent an absence form - the same rule as the
// Missed Duty / No-Show log) and their personal absences (Absence/Late
// forms with the "Personal" reason), counted by date across the active
// semester. A family at or over either number gets the warning - once per
// co-op day, and only when they've had a new no-show or personal absence
// since their last warning.
const db = require('../db');
const { appSetting, setAppSetting } = require('./appSettings');
const { todayISO, addDays, weekdayOf } = require('./dates');
const { ensureDayMemberRosters, listActiveClassDays } = require('./classSchedule');
const { CLASS_DAY_WEEKDAY_FULL } = require('./classDays');
const { getActiveKioskSemesterId } = require('./kioskSettings');
const { sanitizePostBody } = require('./sanitizeHtml');
const emailProvider = require('./emailProvider');

const SETTINGS_KEY = 'missed_duty_warning';
const LAST_RUN_KEY = 'missed_duty_warning_last_run';
const SEND_HOUR_EASTERN = 8;

const DEFAULT_BODY =
  '<p>Hello {family_name},</p><p>Our records show your family has {no_show_count} no-show(s), {missed_setup_count} missed setup/cleanup assignment(s) and {personal_absence_count} personal absence(s) this semester. Every family\'s help keeps co-op running, so please check in each co-op day or send an Absence/Late form when you can\'t be there.</p><p>Thank you!</p>';

async function getSettings() {
  let saved;
  try {
    saved = JSON.parse((await appSetting(SETTINGS_KEY, '')) || '{}');
  } catch (_) {
    saved = {};
  }
  return {
    enabled: !!saved.enabled,
    noShowThreshold: Number(saved.noShowThreshold) || 0,
    personalAbsenceThreshold: Number(saved.personalAbsenceThreshold) || 0,
    missedSetupThreshold: Number(saved.missedSetupThreshold) || 0,
    subject: saved.subject || 'Co-op Attendance Reminder',
    bodyHtml: saved.bodyHtml || DEFAULT_BODY,
  };
}

function wholeNumber(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 99) : 0;
}

async function saveSettings({ enabled, noShowThreshold, personalAbsenceThreshold, missedSetupThreshold, subject, bodyHtml }) {
  const settings = {
    enabled: !!enabled,
    noShowThreshold: wholeNumber(noShowThreshold),
    personalAbsenceThreshold: wholeNumber(personalAbsenceThreshold),
    missedSetupThreshold: wholeNumber(missedSetupThreshold),
    subject: String(subject || '').trim().slice(0, 200) || 'Co-op Attendance Reminder',
    bodyHtml: sanitizePostBody(String(bodyHtml || '')) || DEFAULT_BODY,
  };
  await setAppSetting(SETTINGS_KEY, JSON.stringify(settings));
  return settings;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// {family_name}, {no_show_count}, {personal_absence_count}, {date}
function fillTemplate(text, values, { html = false } = {}) {
  return String(text || '').replace(/\{(family_name|no_show_count|personal_absence_count|missed_setup_count|date)\}/g, (m, key) => {
    const v = values[key] == null ? '' : String(values[key]);
    return html ? escapeHtml(v) : v;
  });
}

// Every setup/cleanup assignment whose member never scanned the badge
// (the Missed Duty / No-Show log's "Missed Setup/Cleanup" rule).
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
    const scanned = await require('./setup').scannedTasksForMemberDate(date);
    for (const r of rows) {
      if (!scanned[r.memberId]) missed.push(r);
    }
  }
  return missed;
}

// Every parent on a co-op day's parent roster who neither checked in nor
// sent an absence form that day (the Missed Duty / No-Show log's rule).
async function noShowRows() {
  const dayRosterIds = await ensureDayMemberRosters();
  const parentRosterIds = Object.values(dayRosterIds).map((d) => d.parent);
  if (parentRosterIds.length === 0) return [];
  const placeholders = parentRosterIds.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT rd.session_date AS date, rm.member_id AS "memberId", m.name AS "memberName",
              m.family_id AS "familyId", f.name AS "familyName"
       FROM roster_dates rd
       JOIN roster_members rm ON rm.roster_id = rd.roster_id
       JOIN members m ON m.id = rm.member_id AND m.member_type IN ('parent', 'admin')
       LEFT JOIN families f ON f.id = m.family_id
       WHERE rd.roster_id IN (${placeholders})
         AND rd.session_date <= ?
         AND NOT EXISTS (
           SELECT 1 FROM attendance a
           WHERE a.member_id = rm.member_id AND a.roster_id = rd.roster_id
             AND a.session_date = rd.session_date
             AND (a.check_in_time IS NOT NULL OR a.status IN ('present', 'late'))
         )
         AND NOT EXISTS (
           SELECT 1 FROM absence_submissions s
           WHERE s.member_id = rm.member_id AND s.roster_id = rd.roster_id AND s.session_date = rd.session_date
         )
       ORDER BY rd.session_date ASC`
    )
    .all(...parentRosterIds, todayISO());
}

// The active semester's first co-op day (its Day Settings' start dates),
// so counts start fresh each semester. '' = count everything.
async function semesterStartDate() {
  const semesterId = await getActiveKioskSemesterId();
  if (!semesterId) return '';
  const row = await db.prepare('SELECT MIN(start_date) AS d FROM class_schedules WHERE semester_id = ? AND start_date IS NOT NULL').get(semesterId);
  return (row && row.d) || '';
}

// { familyId: { noShows, personalAbsences } } - each counted by distinct date.
async function familyCounts(throughDate) {
  const since = await semesterStartDate();
  const inRange = (d) => d && (!since || d >= since) && d <= throughDate;
  const counts = new Map();
  const bump = (familyId, kind, date) => {
    if (!familyId) return;
    if (!counts.has(familyId)) counts.set(familyId, { noShows: new Set(), personalAbsences: new Set(), missedSetups: new Set() });
    counts.get(familyId)[kind].add(date);
  };
  for (const r of await noShowRows()) if (inRange(r.date)) bump(r.familyId, 'noShows', r.date);
  // A missed setup/cleanup counts once per member per date.
  for (const r of await missedSetupCleanupRows()) if (inRange(r.date)) bump(r.familyId, 'missedSetups', `${r.date}|${r.memberId}`);
  const personal = await db
    .prepare(
      `SELECT DISTINCT m.family_id AS "familyId", s.session_date AS date FROM absence_submissions s
       JOIN members m ON m.id = s.member_id WHERE s.reason_category = 'personal' AND s.status = 'absent'`
    )
    .all();
  for (const r of personal) if (inRange(r.date)) bump(r.familyId, 'personalAbsences', r.date);
  const out = {};
  for (const [familyId, c] of counts) out[familyId] = { noShows: c.noShows.size, personalAbsences: c.personalAbsences.size, missedSetups: c.missedSetups.size };
  return out;
}

function dayNameOf(date) {
  const weekday = weekdayOf(date);
  return Object.keys(CLASS_DAY_WEEKDAY_FULL).find((d) => CLASS_DAY_WEEKDAY_FULL[d] === weekday) || null;
}

// Sends the warnings for one co-op date (the day before `today`). Returns
// how many families were emailed.
async function sendForSessionDate(sessionDate, { settings = null } = {}) {
  settings = settings || (await getSettings());
  if (!settings.enabled || (!settings.noShowThreshold && !settings.personalAbsenceThreshold && !settings.missedSetupThreshold)) return { sent: 0 };
  const day = dayNameOf(sessionDate);
  if (!day || !(await listActiveClassDays()).includes(day)) return { sent: 0 };
  const rosterId = (await ensureDayMemberRosters())[day].parent;
  const families = await db
    .prepare(
      `SELECT DISTINCT f.id, f.name FROM roster_members rm JOIN members m ON m.id = rm.member_id AND m.member_type IN ('parent', 'admin') AND m.active = 1
       JOIN families f ON f.id = m.family_id WHERE rm.roster_id = ?`
    )
    .all(rosterId);
  if (!families.length) return { sent: 0 };
  const counts = await familyCounts(sessionDate);
  const { formatDateShort } = require('./dates');
  let sent = 0;
  for (const fam of families) {
    const c = counts[fam.id] || { noShows: 0, personalAbsences: 0, missedSetups: 0 };
    const over =
      (settings.noShowThreshold && c.noShows >= settings.noShowThreshold) ||
      (settings.personalAbsenceThreshold && c.personalAbsences >= settings.personalAbsenceThreshold) ||
      (settings.missedSetupThreshold && c.missedSetups >= settings.missedSetupThreshold);
    if (!over) continue;
    const last = await db
      .prepare('SELECT no_show_count, personal_absence_count, missed_setup_count FROM missed_duty_warning_sends WHERE family_id = ? ORDER BY session_date DESC, id DESC LIMIT 1')
      .get(fam.id);
    if (last && c.noShows <= last.no_show_count && c.personalAbsences <= last.personal_absence_count && c.missedSetups <= last.missed_setup_count) continue;
    const claim = await db
      .prepare(
        'INSERT INTO missed_duty_warning_sends (family_id, session_date, no_show_count, personal_absence_count, missed_setup_count) VALUES (?, ?, ?, ?, ?) ON CONFLICT (family_id, session_date) DO NOTHING RETURNING id'
      )
      .get(fam.id, sessionDate, c.noShows, c.personalAbsences, c.missedSetups);
    if (!claim) continue;
    const values = { family_name: fam.name, no_show_count: c.noShows, personal_absence_count: c.personalAbsences, missed_setup_count: c.missedSetups, date: formatDateShort(sessionDate) };
    const subject = fillTemplate(settings.subject, values);
    const body = fillTemplate(settings.bodyHtml, values, { html: true });
    const accounts = await db
      .prepare(
        `SELECT DISTINCT a.email FROM member_accounts a JOIN members m ON m.id = a.member_id
         WHERE m.family_id = ? AND m.member_type IN ('parent', 'admin') AND a.status IN ('active', 'suspended') AND a.email IS NOT NULL`
      )
      .all(fam.id);
    for (const a of accounts) {
      try {
        await emailProvider.send(a.email, subject, body);
      } catch (err) {
        console.error('Missed duty warning email failed:', err.message);
      }
    }
    sent += 1;
  }
  return { sent };
}

// Called from the every-few-minutes dispatcher: runs once a day, from 8am
// Eastern, for yesterday's co-op day.
async function runDaily(now = new Date()) {
  const today = todayISO();
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(now));
  if (hour < SEND_HOUR_EASTERN) return { sent: 0, skipped: 'too early' };
  if ((await appSetting(LAST_RUN_KEY, '')) === today) return { sent: 0, skipped: 'already ran' };
  await setAppSetting(LAST_RUN_KEY, today);
  return sendForSessionDate(addDays(today, -1));
}

module.exports = { getSettings, saveSettings, fillTemplate, noShowRows, missedSetupCleanupRows, familyCounts, sendForSessionDate, runDaily, DEFAULT_BODY };
