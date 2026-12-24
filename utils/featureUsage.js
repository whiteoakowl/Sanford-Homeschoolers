// Family School Management usage analytics. A real request: "Show
// tracking on main admin portal under the family school management tab
// that shows how many people are using the different features, full
// analytics with counts and charts... Simply tracking usage."
//
// Two sources, both counts only - never what a member wrote:
//  1. Page visits: one row per account, feature and day with a visit
//     count (feature_usage_daily), recorded by trackUsage below.
//  2. Records added: how many attendance days, log entries, classes and
//     so on were created, and by how many families.
const db = require('../db');
const { todayISO } = require('./dates');

// Longest prefix wins. Parent pages (Family School Management portal) and
// the Student Portal's family school pages.
const FEATURES = [
  { key: 'home', label: 'Home', paths: ['/parent/family-school', '/student/family-school'], exact: true },
  { key: 'classes', label: 'Family Classes', paths: ['/parent/family-school/classes', '/student/family-school/classes', '/student/family-school/content'] },
  { key: 'grades', label: 'Family Grades', paths: ['/parent/family-school/grades', '/student/family-school/grades'] },
  { key: 'attendance', label: 'Family Attendance', paths: ['/parent/family-school/attendance', '/student/family-school/attendance'] },
  { key: 'journal', label: 'Daily Learning Log', paths: ['/parent/family-school/journal'] },
  { key: 'volunteer_hours', label: 'Volunteer Hours', paths: ['/parent/family-school/volunteer-hours', '/student/family-school/volunteer-hours'] },
  { key: 'annual_planner', label: 'Annual Planner', paths: ['/parent/family-school/annual-planner'] },
  { key: 'weekly_planner', label: 'Weekly Planner', paths: ['/parent/family-school/weekly-planner', '/student/family-school/weekly-planner'] },
  { key: 'transcripts', label: 'Transcripts', paths: ['/parent/academics'] },
  { key: 'diplomas', label: 'Diplomas', paths: ['/parent/academics/diplomas'] },
  { key: 'certificates', label: 'Rewards Certificates', paths: ['/parent/academics/awards'] },
  { key: 'portfolio', label: 'Portfolio', paths: ['/parent/family-school/portfolio', '/student/family-school/portfolio'] },
  { key: 'settings', label: 'Settings', paths: ['/parent/family-school/settings', '/parent/family-school/settings-hub'] },
];
const FEATURE_LABELS = Object.fromEntries(FEATURES.map((f) => [f.key, f.label]));

function featureForPath(urlPath) {
  const p = String(urlPath || '').split('?')[0].replace(/\/+$/, '') || '/';
  let best = null;
  let bestLen = -1;
  for (const f of FEATURES) {
    for (const prefix of f.paths) {
      const hit = f.exact ? p === prefix : p === prefix || p.startsWith(`${prefix}/`);
      if (hit && prefix.length > bestLen) { best = f.key; bestLen = prefix.length; }
    }
  }
  return best;
}

async function recordVisit(feature, accountId, date = todayISO()) {
  await db.prepare(
    `INSERT INTO feature_usage_daily (feature, account_id, usage_date, visits) VALUES (?, ?, ?, 1)
     ON CONFLICT (feature, account_id, usage_date) DO UPDATE SET visits = feature_usage_daily.visits + 1`
  ).run(feature, accountId, date);
}

// Express middleware: counts a page view once the page has loaded fine.
// Never slows or breaks the page itself.
function trackUsage(req, res, next) {
  if (req.method !== 'GET') return next();
  const feature = featureForPath(req.originalUrl);
  if (!feature) return next();
  res.on('finish', () => {
    const account = req.portalAccount;
    // 304 is a repeat visit the browser had cached; redirects don't count.
    if (!account || !(res.statusCode === 200 || res.statusCode === 304)) return;
    const type = String(res.getHeader('Content-Type') || '');
    if (res.statusCode === 200 && type && !type.includes('text/html')) return;
    recordVisit(feature, account.id).catch((err) => console.error('Usage tracking failed:', err.message));
  });
  next();
}

const RANGES = { 30: 'Last 30 days', 90: 'Last 90 days', 365: 'Last 12 months' };

function isoDaysAgo(days, from = todayISO()) {
  const d = new Date(`${from}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

// Records added per feature: count of rows created in the range and how
// many families they came from. Each query stands alone so one missing
// table can't take the page down.
const RECORD_SOURCES = [
  { key: 'classes', label: 'Family classes created', sql: 'SELECT COUNT(*) AS n, COUNT(DISTINCT c.family_id) AS families FROM family_school_classes c WHERE c.created_at >= ?' },
  { key: 'lessons', label: 'Lessons added', sql: 'SELECT COUNT(*) AS n, COUNT(DISTINCT c.family_id) AS families FROM family_school_lessons l JOIN family_school_classes c ON c.id = l.class_id WHERE l.created_at >= ?' },
  { key: 'attendance', label: 'Attendance days marked', sql: 'SELECT COUNT(*) AS n, COUNT(DISTINCT m.family_id) AS families FROM family_school_attendance a JOIN members m ON m.id = a.student_id WHERE a.created_at >= ?' },
  { key: 'journal', label: 'Learning log entries', sql: 'SELECT COUNT(*) AS n, COUNT(DISTINCT m.family_id) AS families FROM family_school_journal_entries j JOIN members m ON m.id = j.student_id WHERE j.created_at >= ?' },
  { key: 'volunteer_hours', label: 'Volunteer hour records', sql: 'SELECT COUNT(*) AS n, COUNT(DISTINCT m.family_id) AS families FROM family_school_volunteer_hours v JOIN members m ON m.id = v.student_id WHERE v.created_at >= ?' },
  { key: 'weekly_planner', label: 'Weekly plans made', sql: 'SELECT COUNT(*) AS n, COUNT(DISTINCT w.family_id) AS families FROM family_school_weeks w WHERE w.created_at >= ?' },
  { key: 'transcripts', label: 'Transcript courses added', sql: 'SELECT COUNT(*) AS n, COUNT(DISTINCT m.family_id) AS families FROM parent_transcript_entries t JOIN members m ON m.id = t.student_id WHERE t.created_at >= ?' },
  { key: 'diplomas', label: 'Diplomas issued', sql: 'SELECT COUNT(*) AS n, COUNT(DISTINCT m.family_id) AS families FROM diplomas d JOIN members m ON m.id = d.student_id WHERE d.created_at >= ?' },
];

async function recordCounts(since) {
  const out = [];
  for (const src of RECORD_SOURCES) {
    try {
      const row = await db.prepare(src.sql).get(since);
      out.push({ key: src.key, label: src.label, count: Number(row.n) || 0, families: Number(row.families) || 0 });
    } catch (err) {
      out.push({ key: src.key, label: src.label, count: 0, families: 0 });
    }
  }
  return out;
}

// Everything the analytics page shows for the last `days` days.
async function usageReport(days, today = todayISO()) {
  const span = RANGES[days] ? Number(days) : 30;
  const since = isoDaysAgo(span - 1, today);
  const rows = await db.prepare(
    `SELECT u.feature, u.account_id, u.usage_date, u.visits, m.family_id, m.member_type
     FROM feature_usage_daily u
     JOIN member_accounts a ON a.id = u.account_id
     JOIN members m ON m.id = a.member_id
     WHERE u.usage_date >= ? AND u.usage_date <= ?`
  ).all(since, today);

  const perFeature = new Map(FEATURES.map((f) => [f.key, { key: f.key, label: f.label, visits: 0, users: new Set(), families: new Set(), students: new Set(), last: null }]));
  const daily = new Map();
  const users = new Set();
  const families = new Set();
  let visits = 0;
  for (const r of rows) {
    const f = perFeature.get(r.feature);
    if (!f) continue;
    const n = Number(r.visits) || 0;
    f.visits += n;
    f.users.add(r.account_id);
    if (r.family_id) f.families.add(r.family_id);
    if (r.member_type === 'student') f.students.add(r.account_id);
    if (!f.last || r.usage_date > f.last) f.last = r.usage_date;
    visits += n;
    users.add(r.account_id);
    if (r.family_id) families.add(r.family_id);
    if (!daily.has(r.usage_date)) daily.set(r.usage_date, { users: new Set(), visits: 0 });
    const d = daily.get(r.usage_date);
    d.users.add(r.account_id);
    d.visits += n;
  }

  const features = [...perFeature.values()].map((f) => ({
    key: f.key, label: f.label, visits: f.visits, users: f.users.size, families: f.families.size, studentUsers: f.students.size, last: f.last,
  })).sort((a, b) => b.users - a.users || b.visits - a.visits || a.label.localeCompare(b.label));

  // One point per day (or per week for 90 days, per month for a year) so
  // the trend line stays readable.
  const bucket = span <= 30 ? 'day' : span <= 90 ? 'week' : 'month';
  const keyFor = (iso) => {
    if (bucket === 'day') return iso;
    if (bucket === 'month') return iso.slice(0, 7);
    const offset = Math.floor((Date.parse(`${iso}T12:00:00Z`) - Date.parse(`${since}T12:00:00Z`)) / 86400000 / 7);
    return isoDaysAgo(-offset * 7, since);
  };
  const trendMap = new Map();
  for (let i = 0; i < span; i += 1) {
    const iso = isoDaysAgo(-i, since);
    const k = keyFor(iso);
    if (!trendMap.has(k)) trendMap.set(k, { key: k, users: new Set(), visits: 0 });
  }
  for (const [iso, d] of daily) {
    const t = trendMap.get(keyFor(iso));
    if (!t) continue;
    d.users.forEach((u) => t.users.add(u));
    t.visits += d.visits;
  }
  const trend = [...trendMap.values()].map((t) => ({ key: t.key, users: t.users.size, visits: t.visits }));

  const fsFamilies = await db.prepare('SELECT COUNT(DISTINCT family_id) AS n FROM family_school_classes').get().catch(() => ({ n: 0 }));
  return {
    days: span,
    since,
    today,
    bucket,
    totals: { users: users.size, families: families.size, visits, familiesWithClasses: Number(fsFamilies.n) || 0 },
    features,
    trend,
    records: await recordCounts(since),
  };
}

module.exports = { FEATURES, FEATURE_LABELS, RANGES, featureForPath, recordVisit, trackUsage, usageReport, isoDaysAgo };
