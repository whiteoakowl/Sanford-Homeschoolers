// A real request: "In settings main admin portal add a card called site
// hits. This will show a calendar and on each day it will show the number
// of people who have gone to or opened the website."
//
// Counts people, not page loads: each browser gets a random visitor id in
// a first-party cookie (no name, email or IP stored), and is recorded at
// most once per Eastern calendar day. A second cookie remembers the day
// already counted, so only a visitor's first page of the day touches the
// database. Bots/link previews and background requests are skipped.
const crypto = require('crypto');
const db = require('../db');
const { todayISO } = require('./dates');

const VISITOR_COOKIE = 'sh_vid';
const DAY_COOKIE = 'sh_vday';
const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|monitor|uptime|headless|curl|wget|python|node-fetch|axios|lighthouse|pingdom/i;
const SKIP_PATH_RE = /^\/(uploads|stripe|editor|api|\.netlify|js|css|images|img|fonts|icons)(\/|$)|\.(js|css|png|jpe?g|gif|svg|ico|webp|map|json|txt|xml|pdf|woff2?)$/i;

function readCookies(header) {
  const out = {};
  String(header || '')
    .split(';')
    .forEach((part) => {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    });
  return out;
}

function isCountable(req) {
  if (req.method !== 'GET') return false;
  if (!/text\/html/.test(String(req.get('accept') || ''))) return false;
  if (String(req.get('sec-fetch-dest') || '') && req.get('sec-fetch-dest') !== 'document') return false;
  if (req.get('purpose') === 'prefetch' || req.get('x-purpose') === 'preview') return false;
  if (BOT_RE.test(String(req.get('user-agent') || ''))) return false;
  if (!req.get('user-agent')) return false;
  return !SKIP_PATH_RE.test(req.path);
}

async function siteHitsMiddleware(req, res, next) {
  try {
    if (!isCountable(req)) return next();
    const day = todayISO();
    const cookies = readCookies(req.headers.cookie);
    if (cookies[DAY_COOKIE] === day && cookies[VISITOR_COOKIE]) return next();
    const visitor = /^[a-f0-9]{32}$/.test(cookies[VISITOR_COOKIE] || '') ? cookies[VISITOR_COOKIE] : crypto.randomBytes(16).toString('hex');
    const secure = req.secure || req.get('x-forwarded-proto') === 'https';
    const flags = `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
    res.append('Set-Cookie', `${VISITOR_COOKIE}=${visitor}; Max-Age=${60 * 60 * 24 * 400}; ${flags}`);
    res.append('Set-Cookie', `${DAY_COOKIE}=${day}; Max-Age=${60 * 60 * 36}; ${flags}`);
    await db.prepare('INSERT INTO site_visits (day, visitor) VALUES (?, ?) ON CONFLICT (day, visitor) DO NOTHING').run(day, visitor);
  } catch (err) {
    // Counting must never break a page.
    console.error('Site hit count failed:', err.message);
  }
  next();
}

// { 'YYYY-MM-DD': count } for one month ('YYYY-MM').
async function countsForMonth(month) {
  const rows = await db.prepare("SELECT day, COUNT(*) AS n FROM site_visits WHERE day LIKE ? GROUP BY day").all(`${month}-%`);
  const out = {};
  rows.forEach((r) => {
    out[r.day] = Number(r.n);
  });
  return out;
}

module.exports = { siteHitsMiddleware, countsForMonth, isCountable, VISITOR_COOKIE, DAY_COOKIE };
