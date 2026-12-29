-- Daily backups the site makes and checks itself (utils/siteBackup.js),
-- because the Supabase free plan has none. One row per run: a daily
-- backup or a monthly practice restore. Work happens in short steps
-- (Netlify stops a scheduled job after ~30 seconds), so each row keeps
-- where it stopped (phase + cursor_json) and what it saved (manifest_json:
-- each table's files with row counts and SHA-256 checksums).
create table if not exists backups (
  id integer generated always as identity primary key,
  kind text not null default 'backup',            -- 'backup' or 'restore_test'
  status text not null default 'running',         -- running / passed / failed / deleted
  folder text,                                    -- storage folder: db/<date>-<id>
  source_backup_id integer references backups(id) on delete set null,
  phase text not null default 'start',
  cursor_json text not null default '{}',
  manifest_json text not null default '{}',
  started_at text not null default now_text(),
  finished_at text,
  checked_at text,
  table_count integer not null default 0,
  tables_passed integer not null default 0,
  tables_failed integer not null default 0,
  row_count bigint not null default 0,
  size_bytes bigint not null default 0,
  files_copied integer not null default 0,
  files_bytes bigint not null default 0,
  bundle_path text,
  error text,
  failures_json text not null default '[]',
  report_status text,
  report_attempts integer not null default 0,
  lease_until bigint not null default 0,
  deleted_at text
);
create index if not exists idx_backups_kind_started on backups(kind, started_at);
create index if not exists idx_backups_source on backups(source_backup_id);

-- Every uploaded file copied into the backup, once (uploaded files never
-- change - each upload gets a new random name). last_seen_backup_id is the
-- newest backup that still found the original; copies of files deleted
-- from the site are kept for a year after that.
create table if not exists backup_files (
  id integer generated always as identity primary key,
  bucket text not null,
  path text not null,
  size_bytes bigint not null default 0,
  sha256 text not null,
  copied_at text not null default now_text(),
  last_seen_at text not null default now_text(),
  unique (bucket, path)
);

-- Only server code may read or change these. Row level security with no
-- policies: visitors and signed-in customers (Supabase's anon and
-- authenticated roles) get nothing.
alter table backups enable row level security;
alter table backup_files enable row level security;
