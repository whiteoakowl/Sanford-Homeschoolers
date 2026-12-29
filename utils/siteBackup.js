// Daily backups the site makes and checks itself - the Supabase free plan
// has none. netlify/functions/site-backup.js calls tick() every 5 minutes;
// each call does about 20 seconds of work (Netlify stops a scheduled job
// after ~30), saving where it stopped in the `backups` table so the next
// call carries on. The order of a daily backup:
//
//   tables    every row of every table in the public schema (the list is
//             read from the database, so new tables are included), 1,000
//             rows per compressed file, secrets left out (LEFT_OUT below)
//   files     uploaded files, each copied once and read back
//   verify    every saved table file read back: SHA-256 and row count must
//             match what was saved. Only then is the backup "passed";
//             anything different makes it "failed"
//   bundle    one file holding the whole database backup, for the owner's
//             Download button (Main Admin > Settings > Backups)
//   retention keep 30 days of dailies and the first of each month for a
//             year; the newest backup that passed is never deleted
//   report    one signed result to the Command Center (utils/
//             commandCenterReport.js); a failed send never fails the backup
//
// Once a month a practice restore loads the newest passed backup into
// temporary tables, compares every row, and throws them away. It never
// writes to the real tables.
const crypto = require('crypto');
const zlib = require('zlib');
const db = require('../db');
const { sendReport } = require('./commandCenterReport');

const PAGE_ROWS = 1000;
const STEP_BUDGET_MS = 20000;
const START_HOUR_ET = 3;
const KEEP_DAILY_DAYS = 30;
const KEEP_MONTHLY_DAYS = 365;
const LEASE_MS = 60000;
const PENDING_FILES_PER_LIST = 100;

// What is deliberately NOT backed up, and why. Shown on the Backups page.
const SKIP_TABLES = {
  sessions: 'sign-ins in progress (everyone signs in again after a restore)',
  password_reset_tokens: 'password reset codes',
  backups: 'the backup log itself',
  backup_files: 'the backup log itself',
};
// Any column whose name contains one of these words: saved passwords,
// reset/confirm codes, private share codes, secrets.
const SECRET_COLUMN = /(password|secret|token)/i;
const SKIP_COLUMNS = { push_subscriptions: ['p256dh', 'auth'] };
// Saved keys kept as settings rows (the check-in PIN, the QR secret).
const ROW_FILTERS = { app_settings: "NOT (key ~* '(secret|password|token|api_key|pin_hash)')" };

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const qi = (name) => `"${String(name).replace(/"/g, '""')}"`;
const ql = (text) => `'${String(text).replace(/'/g, "''")}'`;

function easternParts(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, month: `${parts.year}-${parts.month}`, day: Number(parts.day), hour: Number(parts.hour) };
}

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const folderDate = (folder) => (/(\d{4}-\d{2}-\d{2})/.exec(folder || '') || [])[1] || null;

async function listTables() {
  const rows = await db
    .prepare("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name")
    .all();
  return rows.map((r) => r.name).filter((name) => !SKIP_TABLES[name]);
}

async function tablePlan(table) {
  const cols = (await db.prepare("SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ? ORDER BY ordinal_position").all(table)).map((c) => c.name);
  const excluded = cols.filter((c) => SECRET_COLUMN.test(c) || (SKIP_COLUMNS[table] || []).includes(c));
  const pk = (
    await db
      .prepare(
        `SELECT a.attname AS name FROM pg_index i
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
         WHERE i.indrelid = (quote_ident('public') || '.' || quote_ident(?))::regclass AND i.indisprimary
         ORDER BY array_position(i.indkey::int2[], a.attnum)`
      )
      .all(table)
  ).map((r) => r.name);
  return { excluded, pk, filtered: Boolean(ROW_FILTERS[table]) };
}

function rowExpr(alias, excluded) {
  return excluded.length ? `(to_jsonb(${alias}) - ARRAY[${excluded.map(ql).join(', ')}]::text[])::text` : `to_jsonb(${alias})::text`;
}

async function readPage(table, plan, offset) {
  const order = plan.pk.length ? plan.pk.map(qi).join(', ') : 'ctid';
  const where = ROW_FILTERS[table] ? `WHERE ${ROW_FILTERS[table]}` : '';
  const rows = await db.prepare(`SELECT ${rowExpr('t', plan.excluded)} AS r FROM public.${qi(table)} t ${where} ORDER BY ${order} LIMIT ${PAGE_ROWS} OFFSET ${Number(offset)}`).all();
  return rows.map((r) => r.r);
}

const linesOf = (gz) => zlib.gunzipSync(gz).toString('utf8').split('\n').filter(Boolean);

// ---- the backups table ------------------------------------------------

async function getJob(id) {
  const row = await db.prepare('SELECT * FROM backups WHERE id = ?').get(id);
  if (!row) return null;
  return { ...row, cursor: JSON.parse(row.cursor_json || '{}'), manifest: JSON.parse(row.manifest_json || '{}'), failures: JSON.parse(row.failures_json || '[]') };
}

async function saveJob(job, fields = {}) {
  Object.assign(job, fields);
  await db
    .prepare(
      `UPDATE backups SET status = ?, phase = ?, cursor_json = ?, manifest_json = ?, failures_json = ?, table_count = ?, tables_passed = ?, tables_failed = ?,
         row_count = ?, size_bytes = ?, files_copied = ?, files_bytes = ?, bundle_path = ?, error = ?, report_status = ?, report_attempts = ? WHERE id = ?`
    )
    .run(
      job.status, job.phase, JSON.stringify(job.cursor), JSON.stringify(job.manifest), JSON.stringify(job.failures.slice(0, 25)),
      job.table_count, job.tables_passed, job.tables_failed, job.row_count, job.size_bytes, job.files_copied, job.files_bytes,
      job.bundle_path || null, job.error || null, job.report_status || null, job.report_attempts || 0, job.id
    );
}

async function claim(id, nowMs) {
  return db.prepare('UPDATE backups SET lease_until = ? WHERE id = ? AND lease_until < ? RETURNING id').get(nowMs + LEASE_MS, id, nowMs);
}
const release = (id) => db.prepare('UPDATE backups SET lease_until = 0 WHERE id = ?').run(id);

async function runningJob() {
  return db.prepare("SELECT id FROM backups WHERE phase <> 'done' ORDER BY id LIMIT 1").get();
}

async function startBackup({ now = new Date() } = {}) {
  if (await runningJob()) return null;
  const { date } = easternParts(now);
  const row = await db.prepare("INSERT INTO backups (kind, status, phase) VALUES ('backup', 'running', 'start') RETURNING id").get();
  await db.prepare('UPDATE backups SET folder = ? WHERE id = ?').run(`db/${date}-${row.id}`, row.id);
  return row.id;
}

async function newestPassedBackup() {
  return db.prepare("SELECT * FROM backups WHERE kind = 'backup' AND status = 'passed' AND deleted_at IS NULL ORDER BY substring(folder from 4 for 10) DESC, id DESC LIMIT 1").get();
}

async function startRestoreTest({ now = new Date() } = {}) {
  if (await runningJob()) return null;
  const source = await newestPassedBackup();
  if (!source) return null;
  const { month } = easternParts(now);
  const row = await db
    .prepare("INSERT INTO backups (kind, status, phase, source_backup_id, folder) VALUES ('restore_test', 'running', 'start', ?, ?) RETURNING id")
    .get(source.id, `restore-${month}`);
  return row.id;
}

// ---- one unit of work at a time ---------------------------------------

async function stepBackup(job, storage) {
  const c = job.cursor;
  if (job.phase === 'start') {
    await storage.ensureBucket();
    const tables = await listTables();
    job.manifest = {
      createdAt: new Date().toISOString(),
      folder: job.folder,
      leftOut: { tables: SKIP_TABLES, columnsMatching: String(SECRET_COLUMN), columns: SKIP_COLUMNS, rows: ROW_FILTERS },
      tables: {},
    };
    job.cursor = { tables, ti: 0, offset: 0, part: 0 };
    return saveJob(job, { phase: 'tables', table_count: tables.length });
  }

  if (job.phase === 'tables') {
    if (c.ti >= c.tables.length) {
      await storage.put(`${job.folder}/manifest.json`, Buffer.from(JSON.stringify(job.manifest, null, 2)), 'application/json');
      job.cursor = { buckets: await storage.sourceBuckets(), bi: 0, queue: [''], offset: 0, pending: [] };
      return saveJob(job, { phase: 'files' });
    }
    const table = c.tables[c.ti];
    let entry = job.manifest.tables[table];
    if (!entry) {
      const plan = await tablePlan(table);
      entry = job.manifest.tables[table] = { rows: 0, parts: [], excluded: plan.excluded, pk: plan.pk, filtered: plan.filtered };
    }
    const lines = await readPage(table, entry, c.offset);
    if (lines.length || c.part === 0) {
      c.part += 1;
      const gz = zlib.gzipSync(Buffer.from(lines.join('\n') + (lines.length ? '\n' : ''), 'utf8'));
      const path = `${job.folder}/tables/${table}/part-${String(c.part).padStart(5, '0')}.jsonl.gz`;
      await storage.put(path, gz, 'application/gzip');
      entry.parts.push({ path, rows: lines.length, bytes: gz.length, sha256: sha256(gz) });
      entry.rows += lines.length;
      job.row_count = Number(job.row_count) + lines.length;
      job.size_bytes = Number(job.size_bytes) + gz.length;
    }
    if (lines.length < PAGE_ROWS) Object.assign(c, { ti: c.ti + 1, offset: 0, part: 0 });
    else c.offset += PAGE_ROWS;
    return saveJob(job);
  }

  if (job.phase === 'files') {
    if (c.pending.length) {
      const f = c.pending[0];
      // A file that keeps outrunning the time limit is skipped (and the
      // backup marked failed) instead of being retried forever.
      if (c.inFlight && c.inFlight.b === f.b && c.inFlight.p === f.p && c.inFlight.tries >= 2) {
        c.pending.shift();
        c.inFlight = null;
        job.failures.push(`files: one file in ${f.b} was too large to copy in time`);
        return saveJob(job);
      }
      c.inFlight = { b: f.b, p: f.p, tries: (c.inFlight && c.inFlight.p === f.p ? c.inFlight.tries : 0) + 1 };
      await saveJob(job);
      c.pending.shift();
      c.inFlight = null;
      const original = await storage.getSource(f.b, f.p);
      const hash = sha256(original);
      const target = `files/${f.b}/${f.p}`;
      await storage.put(target, original);
      const back = await storage.get(target);
      if (sha256(back) !== hash) {
        job.failures.push(`files: a copy in ${f.b} did not match`);
      } else {
        await db.prepare('INSERT INTO backup_files (bucket, path, size_bytes, sha256) VALUES (?, ?, ?, ?) ON CONFLICT (bucket, path) DO UPDATE SET last_seen_at = now_text()').run(f.b, f.p, original.length, hash);
        job.files_copied += 1;
        job.files_bytes = Number(job.files_bytes) + original.length;
      }
      return saveJob(job);
    }
    if (c.bi >= c.buckets.length) {
      job.cursor = { ti: 0 };
      return saveJob(job, { phase: 'verify' });
    }
    const bucket = c.buckets[c.bi];
    if (!c.queue.length) {
      Object.assign(c, { bi: c.bi + 1, queue: [''], offset: 0 });
      return saveJob(job);
    }
    const folder = c.queue[0];
    const items = await storage.listSource(bucket, folder, c.offset, PENDING_FILES_PER_LIST);
    const files = [];
    for (const it of items) {
      const full = folder ? `${folder}/${it.name}` : it.name;
      if (it.folder) c.queue.push(full);
      else if (it.name !== '.emptyFolderPlaceholder') files.push(full);
    }
    if (files.length) {
      const known = new Set((await db.prepare('SELECT path FROM backup_files WHERE bucket = ? AND path = ANY(?)').all(bucket, files)).map((r) => r.path));
      if (known.size) await db.prepare('UPDATE backup_files SET last_seen_at = now_text() WHERE bucket = ? AND path = ANY(?)').run(bucket, [...known]);
      for (const p of files) if (!known.has(p)) c.pending.push({ b: bucket, p });
    }
    if (items.length < PENDING_FILES_PER_LIST) {
      c.queue.shift();
      c.offset = 0;
    } else c.offset += PENDING_FILES_PER_LIST;
    return saveJob(job);
  }

  if (job.phase === 'verify') {
    const names = Object.keys(job.manifest.tables).sort();
    if (c.ti === 0 && !c.privacyChecked) {
      c.privacyChecked = true;
      if (!(await storage.isPrivate())) job.failures.push('backups bucket is not private');
    }
    if (c.ti >= names.length) {
      const failed = job.tables_failed > 0 || job.failures.length > 0;
      await db.prepare('UPDATE backups SET finished_at = now_text(), checked_at = now_text() WHERE id = ?').run(job.id);
      job.cursor = { bundleAttempts: 0 };
      return saveJob(job, { status: failed ? 'failed' : 'passed', phase: failed ? 'report' : 'bundle' });
    }
    const table = names[c.ti];
    const entry = job.manifest.tables[table];
    let problem = null;
    let rows = 0;
    for (const part of entry.parts) {
      let gz;
      try {
        gz = await storage.get(part.path);
      } catch {
        problem = 'file missing';
        break;
      }
      if (sha256(gz) !== part.sha256) {
        problem = 'checksum did not match';
        break;
      }
      let count;
      try {
        count = linesOf(gz).length;
      } catch {
        problem = 'file damaged';
        break;
      }
      if (count !== part.rows) {
        problem = 'row count did not match';
        break;
      }
      rows += count;
    }
    if (!problem && rows !== entry.rows) problem = 'row count did not match';
    entry.verified = !problem;
    if (problem) {
      entry.problem = problem;
      job.tables_failed += 1;
      job.failures.push(`${table}: ${problem}`);
    } else job.tables_passed += 1;
    c.ti += 1;
    return saveJob(job);
  }

  if (job.phase === 'bundle') {
    // The owner's one-file download. A problem here doesn't fail the
    // backup (every file was already checked); the Backups page then
    // offers the files one by one instead.
    if (c.bundleAttempts >= 2) return saveJob(job, { phase: 'retention', error: job.error || 'The one-file download could not be built; use the file list on the Backups page.' });
    c.bundleAttempts += 1;
    await saveJob(job);
    const entries = [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(job.manifest, null, 2)) }];
    for (const entry of Object.values(job.manifest.tables)) {
      for (const part of entry.parts) entries.push({ name: part.path.slice(job.folder.length + 1), data: await storage.get(part.path) });
    }
    const tar = makeTar(entries);
    const path = `${job.folder}/backup-${folderDate(job.folder)}.tar`;
    await storage.put(path, tar, 'application/x-tar');
    if (sha256(await storage.get(path)) !== sha256(tar)) return saveJob(job);
    return saveJob(job, { phase: 'retention', bundle_path: path });
  }

  if (job.phase === 'retention') {
    await applyRetention(storage, job);
    return saveJob(job, { phase: 'report' });
  }

  if (job.phase === 'report') return reportJob(job);
  throw new Error(`Unknown backup step: ${job.phase}`);
}

async function stepRestore(job, storage) {
  const c = job.cursor;
  if (job.phase === 'start') {
    const source = await getJob(job.source_backup_id);
    if (!source || source.status !== 'passed') throw new Error('No backup that passed was found to practice with');
    job.manifest = { source: source.folder, tables: {} };
    job.cursor = { tables: Object.keys(source.manifest.tables).sort(), ti: 0 };
    return saveJob(job, { phase: 'restore', table_count: job.cursor.tables.length });
  }
  if (job.phase === 'restore') {
    if (c.ti >= c.tables.length) {
      await db.prepare('UPDATE backups SET finished_at = now_text(), checked_at = now_text() WHERE id = ?').run(job.id);
      return saveJob(job, { status: job.tables_failed || job.failures.length ? 'failed' : 'passed', phase: 'report' });
    }
    const source = await getJob(job.source_backup_id);
    const table = c.tables[c.ti];
    const problem = await practiceRestoreTable(storage, table, source.manifest.tables[table]);
    job.manifest.tables[table] = { matched: !problem, problem: problem || undefined };
    if (problem) {
      job.tables_failed += 1;
      job.failures.push(`${table}: ${problem}`);
    } else {
      job.tables_passed += 1;
      job.row_count = Number(job.row_count) + source.manifest.tables[table].rows;
    }
    c.ti += 1;
    return saveJob(job);
  }
  if (job.phase === 'report') return reportJob(job);
  throw new Error(`Unknown restore step: ${job.phase}`);
}

// Loads one table's backup into a TEMPORARY copy of the table (dropped at
// the end of the transaction) and compares every row with the file. The
// real table is only used as a shape to copy; nothing is written to it.
async function practiceRestoreTable(storage, table, entry) {
  const exists = await db.prepare("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ?").get(table);
  if (!exists) return 'table no longer exists';
  const fileRows = [];
  for (const part of entry.parts) {
    const gz = await storage.get(part.path);
    if (sha256(gz) !== part.sha256) return 'checksum did not match';
    fileRows.push(...linesOf(gz));
  }
  if (fileRows.length !== entry.rows) return 'row count did not match';
  return db.withTransaction(async (tx) => {
    await tx.prepare(`CREATE TEMP TABLE bk_restore (LIKE public.${qi(table)} INCLUDING DEFAULTS) ON COMMIT DROP`).run();
    // Left-out secret columns come back empty, so they can't be required.
    for (const col of entry.excluded) await tx.prepare(`ALTER TABLE bk_restore ALTER COLUMN ${qi(col)} DROP NOT NULL`).run();
    for (let i = 0; i < fileRows.length; i += PAGE_ROWS) {
      await tx.prepare('INSERT INTO bk_restore SELECT * FROM json_populate_recordset(NULL::bk_restore, ?::json)').run(`[${fileRows.slice(i, i + PAGE_ROWS).join(',')}]`);
    }
    const restored = (await tx.prepare(`SELECT ${rowExpr('r', entry.excluded)} AS r FROM bk_restore r`).all()).map((r) => r.r);
    await tx.prepare('DROP TABLE bk_restore').run();
    if (restored.length !== fileRows.length) return 'row count did not match after loading';
    const keys = [...new Set(fileRows.flatMap((line) => Object.keys(JSON.parse(line))))].sort();
    const canon = (line) => {
      const obj = JSON.parse(line);
      return JSON.stringify(keys.map((k) => (obj[k] === undefined ? null : obj[k])));
    };
    const counts = new Map();
    for (const line of fileRows) counts.set(canon(line), (counts.get(canon(line)) || 0) + 1);
    for (const line of restored) {
      const k = canon(line);
      if (!counts.get(k)) return 'rows did not match after loading';
      counts.set(k, counts.get(k) - 1);
    }
    return null;
  });
}

async function reportJob(job) {
  const passed = job.status === 'passed';
  let failed = job.tables_failed;
  if (!passed && failed === 0) failed = 1; // stopped early, or a problem outside one table
  const result = await sendReport({
    name: job.kind === 'restore_test' ? 'Practice restore' : 'Daily backup',
    passed: job.tables_passed,
    failed,
    skipped: 0,
    failures: job.failures,
  });
  return saveJob(job, { phase: 'done', report_status: result.status, report_attempts: result.attempts });
}

async function applyRetention(storage, current) {
  const today = folderDate(current.folder);
  const rows = await db.prepare("SELECT id, status, folder FROM backups WHERE kind = 'backup' AND deleted_at IS NULL AND phase = 'done' AND folder IS NOT NULL ORDER BY id DESC").all();
  // Newest first, by the backup's date (then id).
  rows.sort((a, b) => (folderDate(b.folder) || '').localeCompare(folderDate(a.folder) || '') || b.id - a.id);
  const newestPassed = rows.find((r) => r.status === 'passed');
  const firstOfMonth = new Map(); // month -> earliest passed backup that month
  for (const r of rows) if (r.status === 'passed') firstOfMonth.set(folderDate(r.folder).slice(0, 7), r.id);
  for (const r of rows) {
    if (r.id === current.id || (newestPassed && r.id === newestPassed.id)) continue;
    const age = daysBetween(folderDate(r.folder), today);
    if (age < KEEP_DAILY_DAYS) continue;
    if (age < KEEP_MONTHLY_DAYS && firstOfMonth.get(folderDate(r.folder).slice(0, 7)) === r.id) continue;
    const files = await storage.listAll(r.folder);
    await storage.remove(files.map((f) => f.path));
    await db.prepare("UPDATE backups SET status = 'deleted', deleted_at = now_text() WHERE id = ?").run(r.id);
  }
  // Copies of uploaded files the site itself deleted more than a year ago.
  const cutoff = new Date(Date.now() - KEEP_MONTHLY_DAYS * 86400000).toISOString().slice(0, 10);
  const gone = await db.prepare('SELECT id, bucket, path FROM backup_files WHERE last_seen_at < ?').all(cutoff);
  if (gone.length) {
    await storage.remove(gone.map((g) => `files/${g.bucket}/${g.path}`));
    await db.prepare('DELETE FROM backup_files WHERE id = ANY(?)').run(gone.map((g) => g.id));
  }
}

// A plain .tar (opens with any unzip tool).
function makeTar(entries) {
  const blocks = [];
  for (const { name, data } of entries) {
    const header = Buffer.alloc(512);
    header.write(name.slice(0, 100), 0, 'utf8');
    header.write('0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
    header.write('        ', 148);
    header.write('0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    let sum = 0;
    for (const b of header) sum += b;
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

// Does up to `budgetMs` of work on the running job.
async function runSteps(storage, { budgetMs = STEP_BUDGET_MS, maxUnits = Infinity } = {}) {
  const deadline = Date.now() + budgetMs;
  const running = await runningJob();
  if (!running) return null;
  if (!(await claim(running.id, Date.now()))) return { id: running.id, busy: true };
  const job = await getJob(running.id);
  try {
    let units = 0;
    while (job.phase !== 'done' && Date.now() < deadline && units < maxUnits) {
      units += 1;
      try {
        if (job.kind === 'restore_test') await stepRestore(job, storage);
        else await stepBackup(job, storage);
      } catch (err) {
        if (job.phase === 'report') {
          await saveJob(job, { phase: 'done', report_status: `failed: ${err.message}` });
        } else {
          // Stopped early: never counted as a pass, and reported as a failure.
          job.failures.push(`stopped early during ${job.phase}`);
          await db.prepare('UPDATE backups SET finished_at = now_text() WHERE id = ?').run(job.id);
          await saveJob(job, { status: 'failed', phase: 'report', error: err.message });
        }
      }
    }
  } finally {
    await release(job.id);
  }
  return { id: job.id, kind: job.kind, status: job.status, phase: job.phase };
}

// Called every 5 minutes: starts today's backup (from 3 AM Eastern) and the
// monthly practice restore (from the 2nd, once a backup has passed), then
// works on whatever is running.
async function tick(storage, { now = new Date(), budgetMs = STEP_BUDGET_MS, maxUnits } = {}) {
  if (!storage) {
    const row = await db.prepare("SELECT id FROM backups WHERE kind = 'backup' AND folder LIKE ? LIMIT 1").get(`db/${easternParts(now).date}-%`);
    if (row) return { skipped: 'storage not configured' };
    // Record and report the failure once a day, so a missing setting is noticed.
    const id = await startBackup({ now });
    if (id) {
      const job = await getJob(id);
      job.failures.push('storage is not configured');
      await saveJob(job, { status: 'failed', phase: 'report', error: 'SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set' });
      await reportJob(job);
    }
    return { skipped: 'storage not configured' };
  }
  const et = easternParts(now);
  if (!(await runningJob())) {
    const today = await db.prepare("SELECT id FROM backups WHERE kind = 'backup' AND folder LIKE ? LIMIT 1").get(`db/${et.date}-%`);
    if (!today && et.hour >= START_HOUR_ET) await startBackup({ now });
    else if (et.day >= 2) {
      const doneThisMonth = await db.prepare("SELECT id FROM backups WHERE kind = 'restore_test' AND folder = ? LIMIT 1").get(`restore-${et.month}`);
      const passedToday = await db.prepare("SELECT id FROM backups WHERE kind = 'backup' AND status = 'passed' AND folder LIKE ? LIMIT 1").get(`db/${et.date}-%`);
      if (!doneThisMonth && passedToday) await startRestoreTest({ now });
    }
  }
  return runSteps(storage, { budgetMs, maxUnits });
}

async function recentRuns(limit = 40) {
  return db.prepare('SELECT * FROM backups ORDER BY id DESC LIMIT ?').all(limit);
}

// How much of the storage the kept backups use right now.
async function storageUsed() {
  const db1 = await db.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS n FROM backups WHERE kind = 'backup' AND deleted_at IS NULL").get();
  const files = await db.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS n, COUNT(*) AS c FROM backup_files').get();
  return { databaseBytes: Number(db1.n), filesBytes: Number(files.n), fileCount: Number(files.c) };
}

module.exports = {
  SKIP_TABLES, SECRET_COLUMN, SKIP_COLUMNS, ROW_FILTERS, KEEP_DAILY_DAYS, KEEP_MONTHLY_DAYS,
  tick, runSteps, applyRetention, startBackup, startRestoreTest, getJob, newestPassedBackup, recentRuns, storageUsed, easternParts, makeTar,
};
