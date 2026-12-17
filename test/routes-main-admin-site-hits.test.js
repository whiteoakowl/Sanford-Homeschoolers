// A real request: "In settings main admin portal add a card called site
// hits. This will show a calendar and on each day it will show the number
// of people who have gone to or opened the website."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `site-hits-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `site-hits-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { todayISO } = require('../utils/dates');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const visit = (agent, url = '/', ua = BROWSER) => agent.get(url).set('Accept', 'text/html').set('User-Agent', ua);
const todayCount = async () => Number((await db.prepare('SELECT COUNT(*) AS n FROM site_visits WHERE day = ?').get(todayISO())).n);

test('each person counts once a day; bots, files and background requests do not count', async () => {
  const before = await todayCount();
  const a = request.agent(app);
  await visit(a, '/');
  await visit(a, '/login');
  await visit(a, '/');
  assert.equal(await todayCount(), before + 1, 'same person, several pages: counted once');

  const b = request.agent(app);
  await visit(b, '/login');
  assert.equal(await todayCount(), before + 2, 'a second person');

  await visit(request.agent(app), '/', 'Googlebot/2.1 (+http://www.google.com/bot.html)');
  await request(app).get('/css/styles.css').set('User-Agent', BROWSER);
  await request(app).get('/').set('User-Agent', BROWSER).set('Accept', 'application/json');
  assert.equal(await todayCount(), before + 2, 'bots, files and non-page requests are skipped');
});

test('Settings has a Site Hits card; the page shows a month calendar with people per day', async () => {
  const today = todayISO();
  const month = today.slice(0, 7);
  await db.prepare("INSERT INTO site_visits (day, visitor) VALUES (?, 'x1'), (?, 'x2'), (?, 'x3') ON CONFLICT DO NOTHING").run(`${month}-01`, `${month}-01`, `${month}-01`);
  const admin = request.agent(app);
  await admin.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123', next: '/main-admin' });
  const hub = await admin.get('/main-admin/settings');
  assert.match(hub.text, /href="\/main-admin\/settings\/site-hits"[\s\S]*?Site Hits/);
  const page = await admin.get('/main-admin/settings/site-hits');
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Site Hits<\/h1>/);
  assert.match(page.text, new RegExp(`data-day="${month}-01">\\s*<span class="site-hits-date">1</span>\\s*<span class="site-hits-count" aria-label="\\d+ people">\\d+</span>`));
  const firstDay = /data-day="[\d-]+-01">[\s\S]*?aria-label="(\d+) people"/.exec(page.text);
  assert.ok(Number(firstDay[1]) >= 3);
  // Earlier months are reachable; a bad month falls back to this one.
  const prev = await admin.get('/main-admin/settings/site-hits?month=2026-01');
  assert.match(prev.text, /January 2026/);
  assert.equal((await admin.get('/main-admin/settings/site-hits?month=bogus')).status, 200);
});
