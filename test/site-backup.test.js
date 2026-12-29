// The site's own daily backup (utils/siteBackup.js), run against the local
// test database and an in-memory stand-in for the private "backups"
// bucket: a good backup, a damaged file that must be caught, a practice
// restore that matches without touching the real tables, old backups
// pruned by the keep rules, signed Command Center reports, and visitors
// and non-owners refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `site-backup-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.BCC_QUALITY_KEY_ID = 'test-key-id';
process.env.BCC_QUALITY_SECRET = 'test-secret-value';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const siteBackup = require('../utils/siteBackup');
const report = require('../utils/commandCenterReport');
const { memoryBackupStorage } = require('../utils/backupStorage');
const backupsRouter = require('../routes/main-admin-backups');
const { hashPassword } = require('../utils/portalAuth');

const sent = [];
let fetchReplies = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  sent.push({ url, opts });
  const next = fetchReplies.length ? fetchReplies.shift() : 202;
  if (next instanceof Error) throw next;
  return { status: next };
};

test.before(() => app.ready);
test.after(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(testDbPath, { force: true });
});

const FOUR_AM = new Date('2026-12-29T09:00:00Z'); // 4 AM Eastern
const uploads = {
  'member-photos': { 'a.jpg': Buffer.from('photo-a'), 'family/b.png': Buffer.from('photo-b') },
  documents: { 'handbook.pdf': Buffer.from('%PDF handbook') },
  'upload-staging': { 'temp.bin': Buffer.from('in progress') },
};
const storage = memoryBackupStorage(uploads);

async function runToEnd(fn) {
  for (let i = 0; i < 5000; i += 1) {
    const r = await fn();
    if (!r || r.phase === 'done') return r;
  }
  throw new Error('backup did not finish');
}

function parse(sentReq) {
  return { headers: sentReq.opts.headers, body: JSON.parse(sentReq.opts.body), raw: sentReq.opts.body };
}

test('a good daily backup saves every table, leaves secrets out, copies uploads, checks everything and reports', async () => {
  await db.prepare("INSERT INTO members (name, barcode, member_type, email, active, password_hash) VALUES ('Backup Parent', 'bk-1', 'parent', 'bk@example.com', 1, 'secret-hash-value')").run();
  const memberCount = Number((await db.prepare('SELECT COUNT(*) AS n FROM members').get()).n);

  const first = await siteBackup.tick(storage, { now: FOUR_AM, budgetMs: 60000 });
  const done = first.phase === 'done' ? first : await runToEnd(() => siteBackup.runSteps(storage, { budgetMs: 60000 }));
  const job = await siteBackup.getJob(done.id);

  assert.equal(job.status, 'passed', JSON.stringify(job.failures));
  assert.ok(job.checked_at && job.finished_at);
  const tables = (await db.prepare("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'").get()).n;
  assert.equal(job.table_count, Number(tables) - Object.keys(siteBackup.SKIP_TABLES).length, 'every table except the left-out ones');
  assert.equal(job.tables_passed, job.table_count);
  assert.equal(job.manifest.tables.members.rows, memberCount);

  // Secrets are never in the files.
  const all = [...storage.files.entries()].filter(([k]) => k.endsWith('.jsonl.gz')).map(([, v]) => zlib.gunzipSync(v).toString());
  const text = all.join('\n');
  assert.ok(!text.includes('secret-hash-value'), 'no saved passwords');
  assert.ok(!/"password_hash"/.test(text));
  assert.ok(!text.includes('class_qr_secret') && !text.includes('class_checkin_pin_hash'), 'no saved keys from settings');
  assert.equal(job.manifest.tables.sessions, undefined);
  assert.deepEqual(job.manifest.tables.member_accounts.excluded.sort(), ['email_confirm_token_hash', 'password_hash']);
  assert.ok(job.manifest.tables.member_accounts, 'sign-in accounts (without passwords) are kept');

  // Uploaded files copied once and checked; staging skipped.
  assert.equal(job.files_copied, 3);
  assert.equal(storage.files.get('files/member-photos/family/b.png').toString(), 'photo-b');
  assert.ok(!storage.files.has('files/upload-staging/temp.bin'));

  // The one-file download exists and starts with the manifest.
  assert.ok(job.bundle_path && storage.files.get(job.bundle_path).subarray(0, 13).toString() === 'manifest.json');

  // One signed report: Daily backup, every table passed.
  const last = parse(sent[sent.length - 1]);
  assert.equal(sent[sent.length - 1].url, report.REPORT_URL);
  assert.deepEqual(last.body, { version: '1.0.0', category: 'backup', name: 'Daily backup', passed: job.table_count, failed: 0, skipped: 0 });
  const h = last.headers;
  assert.equal(h['X-BCC-Key'], 'test-key-id');
  assert.match(h['X-BCC-Timestamp'], /^\d{13}$/);
  assert.match(h['X-BCC-Nonce'], /^[A-Za-z0-9_-]{16,64}$/);
  const signed = ['v1', 'POST', '/api/v1/quality/report', h['X-BCC-Timestamp'], h['X-BCC-Nonce'], crypto.createHash('sha256').update(last.raw).digest('hex')].join('\n');
  assert.equal(h['X-BCC-Signature'], 'v1=' + crypto.createHmac('sha256', 'test-secret-value').update(signed).digest('hex'));
  assert.equal(job.report_status, 'accepted');

  // The next run the same day starts no second backup: it starts the
  // monthly practice restore (today is after the 1st and a backup passed).
  const again = await siteBackup.tick(storage, { now: FOUR_AM, budgetMs: 60000 });
  const restore = await siteBackup.getJob(again.id);
  assert.equal(restore.kind, 'restore_test');
  await runToEnd(() => siteBackup.runSteps(storage, { budgetMs: 60000 }));
  assert.equal((await siteBackup.getJob(again.id)).status, 'passed');
  assert.equal(await siteBackup.tick(storage, { now: FOUR_AM, budgetMs: 1000 }), null, 'nothing more to do today');
  assert.equal(Number((await db.prepare("SELECT COUNT(*) AS n FROM backups WHERE kind = 'backup'").get()).n), 1);
});

test('the next backup copies only new uploads', async () => {
  uploads.documents['new.pdf'] = Buffer.from('new doc');
  const id = await siteBackup.startBackup();
  await runToEnd(() => siteBackup.runSteps(storage, { budgetMs: 60000 }));
  const job = await siteBackup.getJob(id);
  assert.equal(job.status, 'passed');
  assert.equal(job.files_copied, 1);
});

test('a damaged file is noticed: the backup fails and the failure is reported', async () => {
  const id = await siteBackup.startBackup();
  // Work one step at a time until every table is saved, then damage one file.
  for (let i = 0; i < 5000; i += 1) {
    await siteBackup.runSteps(storage, { maxUnits: 1 });
    if ((await siteBackup.getJob(id)).phase === 'verify') break;
  }
  const job = await siteBackup.getJob(id);
  const target = job.manifest.tables.members.parts[0].path;
  const damaged = Buffer.from(storage.files.get(target));
  damaged[damaged.length - 5] ^= 0xff;
  storage.files.set(target, damaged);
  await runToEnd(() => siteBackup.runSteps(storage, { budgetMs: 60000 }));

  const after = await siteBackup.getJob(id);
  assert.equal(after.status, 'failed');
  assert.ok(after.failures.includes('members: checksum did not match'));
  assert.equal(after.tables_failed, 1);
  const last = parse(sent[sent.length - 1]);
  assert.equal(last.body.name, 'Daily backup');
  assert.equal(last.body.failed, 1);
  assert.deepEqual(last.body.failures, ['members: checksum did not match']);
  assert.ok(!last.raw.includes('@'), 'no email addresses in the report');
  // The newest backup that passed is still the earlier one.
  assert.notEqual((await siteBackup.newestPassedBackup()).id, id);
});

test('a practice restore matches every row and never touches the real tables', async () => {
  const before = Number((await db.prepare('SELECT COUNT(*) AS n FROM members').get()).n);
  const source = await siteBackup.newestPassedBackup();
  const id = await siteBackup.startRestoreTest();
  await runToEnd(() => siteBackup.runSteps(storage, { budgetMs: 60000 }));
  const job = await siteBackup.getJob(id);
  assert.equal(job.status, 'passed', JSON.stringify(job.failures));
  assert.equal(job.source_backup_id, source.id);
  assert.equal(job.tables_passed, job.table_count);
  assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM members').get()).n), before);
  assert.equal((await db.prepare("SELECT 1 FROM pg_tables WHERE tablename = 'bk_restore'").get()), undefined, 'temporary tables are gone');
  assert.equal(parse(sent[sent.length - 1]).body.name, 'Practice restore');
});

test('a practice restore notices a backup file that changed', async () => {
  const source = await siteBackup.getJob((await siteBackup.newestPassedBackup()).id);
  const target = source.manifest.tables.classes.parts[0].path;
  const saved = storage.files.get(target);
  storage.files.set(target, zlib.gzipSync(Buffer.from('{"id": 999}\n')));
  const id = await siteBackup.startRestoreTest();
  await runToEnd(() => siteBackup.runSteps(storage, { budgetMs: 60000 }));
  const job = await siteBackup.getJob(id);
  storage.files.set(target, saved);
  assert.equal(job.status, 'failed');
  assert.ok(job.failures.includes('classes: checksum did not match'));
});

test('a public backups bucket fails the check (and is made private again)', async () => {
  storage.makePublic();
  const id = await siteBackup.startBackup();
  // Stop just before checking, then flip the bucket public behind its back.
  for (let i = 0; i < 5000; i += 1) {
    await siteBackup.runSteps(storage, { maxUnits: 1 });
    if ((await siteBackup.getJob(id)).phase === 'verify') break;
  }
  storage.makePublic();
  await runToEnd(() => siteBackup.runSteps(storage, { budgetMs: 60000 }));
  const job = await siteBackup.getJob(id);
  assert.equal(job.status, 'failed');
  assert.ok(job.failures.includes('backups bucket is not private'));
  await storage.ensureBucket();
  assert.equal(await storage.isPrivate(), true);
});

test('signed-out visitors and admins who are not the owner are refused', async () => {
  backupsRouter.setStorageFactory(() => storage);
  for (const url of ['/main-admin/settings/backups', '/main-admin/settings/backups/download']) {
    const res = await request(app).get(url);
    assert.equal(res.status, 302);
    assert.match(res.headers.location, /login/);
  }
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, email, active) VALUES ('Other Admin', 'bk-admin', 'admin', 'otheradmin@example.com', 1) RETURNING id").get()).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'otheradmin@example.com', ?, 'active', now_text()) RETURNING id").get(memberId, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) SELECT ?, id FROM roles WHERE key = 'main_admin'").run(acct);
  const cookie = (await request(app).post('/login').type('form').send({ email: 'otheradmin@example.com', password: 'testpassword123' })).headers['set-cookie'];
  assert.equal((await request(app).get('/main-admin/settings/backups').set('Cookie', cookie)).status, 403);
  assert.equal((await request(app).get('/main-admin/settings/backups/download').set('Cookie', cookie)).status, 403);

  // The owner sees the page and gets a short-lived download link.
  const owner = (await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' })).headers['set-cookie'];
  const page = await request(app).get('/main-admin/settings/backups').set('Cookie', owner);
  assert.equal(page.status, 200);
  assert.match(page.text, /What is left out of backups/);
  const dl = await request(app).get('/main-admin/settings/backups/download').set('Cookie', owner);
  assert.equal(dl.status, 302);
  assert.match(dl.headers.location, /^memory:\/\/db\/.*\.tar\?expires=600$/);
});

test('keep rules: 30 days of dailies, the first of each month for a year, never the newest that passed', async () => {
  const today = siteBackup.easternParts().date;
  const daysAgo = (n) => new Date(Date.parse(`${today}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
  const make = async (n, status) => {
    const row = await db.prepare("INSERT INTO backups (kind, status, phase, folder) VALUES ('backup', ?, 'done', 'x') RETURNING id").get(status);
    const folder = `db/${daysAgo(n)}-${row.id}`;
    await db.prepare('UPDATE backups SET folder = ? WHERE id = ?').run(folder, row.id);
    await storage.put(`${folder}/manifest.json`, Buffer.from('{}'));
    return { id: row.id, folder };
  };
  // Move every earlier passed backup out of the way so these decide.
  await db.prepare("UPDATE backups SET status = 'failed' WHERE kind = 'backup'").run();
  const tooOld = await make(400, 'passed');
  const recent = await make(10, 'passed');
  const oldDaily = await make(45, 'failed');
  const monthDate = daysAgo(100);
  const sameMonthLater = (await db.prepare("INSERT INTO backups (kind, status, phase, folder) VALUES ('backup', 'passed', 'done', 'x') RETURNING id").get()).id;
  const firstOfMonth = (await db.prepare("INSERT INTO backups (kind, status, phase, folder) VALUES ('backup', 'passed', 'done', 'x') RETURNING id").get()).id;
  // The lower id is the earlier one in its month, so give it the first day.
  await db.prepare('UPDATE backups SET folder = ? WHERE id = ?').run(`db/${monthDate.slice(0, 7)}-01-${sameMonthLater}`, sameMonthLater);
  await db.prepare('UPDATE backups SET folder = ? WHERE id = ?').run(`db/${monthDate.slice(0, 7)}-02-${firstOfMonth}`, firstOfMonth);
  const current = { id: -1, folder: `db/${today}-0` };

  await siteBackup.applyRetention(storage, current);
  const status = async (id) => (await db.prepare('SELECT status FROM backups WHERE id = ?').get(id)).status;
  assert.equal(await status(recent.id), 'passed', 'kept: under 30 days');
  assert.equal(await status(oldDaily.id), 'deleted', 'deleted: an old daily');
  assert.equal(await status(sameMonthLater), 'passed', 'kept: first of its month');
  assert.equal(await status(firstOfMonth), 'deleted', 'deleted: not the first of its month');
  assert.equal(await status(tooOld.id), 'deleted', 'deleted: over a year');
  assert.ok(!storage.files.has(`${oldDaily.folder}/manifest.json`), 'its files are removed');

  // Only very old backups left: the newest passed one is kept anyway.
  await db.prepare("UPDATE backups SET status = 'failed' WHERE kind = 'backup' AND status = 'passed'").run();
  const lastGood = await make(500, 'passed');
  await siteBackup.applyRetention(storage, current);
  assert.equal(await status(lastGood.id), 'passed');
});

test('a report that cannot be sent is tried three times and never fails the backup', async () => {
  fetchReplies = [new Error('network down'), 500, 202];
  const ok = await report.sendReport({ name: 'Daily backup', passed: 3, failed: 0 }, { wait: async () => {} });
  assert.deepEqual(ok, { status: 'accepted', attempts: 3, httpStatus: 202 });
  fetchReplies = [500, 500, 500];
  const bad = await report.sendReport({ name: 'Daily backup', passed: 3, failed: 0 }, { wait: async () => {} });
  assert.equal(bad.attempts, 3);
  assert.match(bad.status, /^failed/);
  fetchReplies = [];
});

