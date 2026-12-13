-- A real request: "Missed duty/no show log. Add a button that says warning
-- email settings... send email after how many no shows? And send email
-- after how many personal absences?... This email goes out once a week the
-- day after each day of co-op the family is registered for in the system."
-- Settings live in app_settings ('missed_duty_warning'); this records each
-- warning sent so a family is never sent two for the same co-op day, and
-- only gets another once they have a new no-show or personal absence.
create table if not exists missed_duty_warning_sends (
  id integer generated always as identity primary key,
  family_id integer not null references families(id) on delete cascade,
  session_date text not null,
  no_show_count integer not null default 0,
  personal_absence_count integer not null default 0,
  sent_at text not null default now_text(),
  unique (family_id, session_date)
);

do $$
begin
  if exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'missed_duty_warning_sends' and rowsecurity = false) then
    alter table public.missed_duty_warning_sends enable row level security;
  end if;
end $$;
