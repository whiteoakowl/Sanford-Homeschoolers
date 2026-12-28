-- Database health (Command Center ISS-0010): 216 links to other tables
-- (foreign keys) across 141 tables had no index. Without one, opening a
-- family's records, or deleting a member (which checks every table that
-- points at them), has to read the whole table - fine with a few hundred
-- rows, slow as the co-op grows.
--
-- Rather than list all 216 by hand (and miss the next one a new feature
-- adds), this finds every foreign key in the public schema whose columns
-- aren't already the leading columns of some index, and adds one. Safe to
-- run on every boot: once each link has an index it does nothing.
do $$
declare
  fk record;
  cols text;
  idx text;
begin
  for fk in
    select c.conrelid, c.conrelid::regclass::text as tbl, c.conkey
    from pg_constraint c
    join pg_namespace n on n.oid = c.connamespace
    where c.contype = 'f' and n.nspname = 'public'
      and not exists (
        select 1 from pg_index i
        where i.indrelid = c.conrelid
          and (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] @> c.conkey
          and (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] <@ c.conkey
      )
  loop
    select string_agg(quote_ident(a.attname), ', ' order by k.ord), string_agg(a.attname, '_' order by k.ord)
      into cols, idx
      from unnest(fk.conkey) with ordinality as k(attnum, ord)
      join pg_attribute a on a.attrelid = fk.conrelid and a.attnum = k.attnum;
    idx := 'idx_fk_' || replace(fk.tbl, '"', '') || '_' || idx;
    -- Postgres names stop at 63 characters; keep long ones unique.
    if length(idx) > 63 then
      idx := left(idx, 54) || '_' || left(md5(idx), 8);
    end if;
    execute format('create index if not exists %I on %s (%s)', idx, fk.tbl, cols);
  end loop;
end $$;

-- setup_dates and setup_task_assignments lost their primary keys when
-- semesters were added (20261024010000_kiosk_semester_scoping.sql): a
-- primary key can't include the sometimes-empty semester_id, so a unique
-- index (which still blocks duplicates) replaced it. Give each table a
-- plain row number as its primary key so every row can be found and
-- changed on its own. Existing rows are numbered automatically; nothing
-- is removed and the duplicate-blocking unique indexes stay.
alter table setup_dates add column if not exists id integer generated always as identity primary key;
alter table setup_task_assignments add column if not exists id integer generated always as identity primary key;
