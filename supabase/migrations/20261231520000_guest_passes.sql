-- A real request: guest name tags get a "unique one time barcode", and
-- "Guest check log is a tab on the attendance page". Each printed guest
-- tag is one row here (utils/guestPasses.js): its own 6-digit code (the
-- barcode and "ID#" on the tag, never shared with a member), who the guest
-- is with, and the one check-in and one check-out the kiosk allows it.
create table if not exists guest_passes (
  id integer generated always as identity primary key,
  code text not null unique,
  guest_name text not null,
  family_id integer references families(id) on delete set null,
  family_name text not null default '',
  schedule_from_id integer references members(id) on delete set null,
  checked_in_at bigint,
  checked_out_at bigint,
  created_at text not null default now_text()
);
create index if not exists guest_passes_created on guest_passes(created_at);

do $$
begin
  if exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'guest_passes' and rowsecurity = false) then
    alter table public.guest_passes enable row level security;
  end if;
end $$;
