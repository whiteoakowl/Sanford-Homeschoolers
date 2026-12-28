// Database health (Command Center ISS-0010): every link to another table
// (foreign key) has an index, and every table has a primary key. See
// supabase/migrations/20261231890000_foreign_key_indexes.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

process.env.DB_PATH = path.join(os.tmpdir(), `db-health-${process.pid}.db`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const app = require('../server');
const db = require('../db');

test.before(() => app.ready);

test('every foreign key has an index', async () => {
  const rows = await db.prepare(`
    SELECT c.conrelid::regclass::text AS tbl, c.conname
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND n.nspname = 'public'
      AND NOT EXISTS (
        SELECT 1 FROM pg_index i
        WHERE i.indrelid = c.conrelid
          AND (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] @> c.conkey
          AND (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] <@ c.conkey
      )
    ORDER BY 1, 2`).all();
  assert.deepEqual(rows.map((r) => `${r.tbl}.${r.conname}`), []);
  const total = await db.prepare("SELECT COUNT(*) AS n FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND n.nspname = 'public'").get();
  assert.ok(Number(total.n) > 200, 'sanity check: the schema was actually applied');
});

test('every table has a primary key', async () => {
  const rows = await db.prepare(`
    SELECT t.relname FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND t.relkind = 'r'
      AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = t.oid AND c.contype = 'p')
    ORDER BY 1`).all();
  assert.deepEqual(rows.map((r) => r.relname), []);
});
