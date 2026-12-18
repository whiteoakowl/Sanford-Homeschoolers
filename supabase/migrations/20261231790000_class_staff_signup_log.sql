-- A real request: "Class registration log should also track teacher and
-- assistant signups". class_staff keeps only who is staffed right now (a
-- withdrawal deletes the row), so each signup and withdrawal - by the
-- member themselves or by an admin - is written here as it happens and
-- shown in Classes > Class Registration Log. Safe to re-run.
create table if not exists class_staff_signup_log (
  id integer generated always as identity primary key,
  class_id integer not null references classes(id) on delete cascade,
  member_id integer not null references members(id) on delete cascade,
  role text not null check (role in ('teacher', 'assistant')),
  action text not null check (action in ('signed_up', 'withdrew')),
  source text not null default 'self' check (source in ('self', 'admin')),
  created_at text not null default now_text()
);
create index if not exists idx_class_staff_signup_log_class on class_staff_signup_log(class_id);
alter table public.class_staff_signup_log enable row level security;

-- Then: "Let's seperate the pages. One for student class registration log
-- and a teacher/assistant registration log" - its own Classes subpage
-- permission, granted to everyone who can open the Class Registration Log.
insert into permissions (key, label, description, portal) values
  ('manage_coop_staff_registration_log', 'Manage Classes: Teacher/Assistant Registration Log', 'Manage the Co-op Admin Classes: Teacher/Assistant Registration Log page.', 'coop_admin')
on conflict (key) do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'manage_coop_class_registration_log'
join permissions n on n.key = 'manage_coop_staff_registration_log'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'manage_coop_class_registration_log'
join permissions n on n.key = 'manage_coop_staff_registration_log'
on conflict do nothing;

-- A real follow-up: "Nothing is showing on the teacher/assistant log" -
-- signups made before this log existed were never dated anywhere, so each
-- current teacher/assistant gets one 'existing' entry (shown as "Already
-- signed up when this log started"). Only for a class/member with no log
-- row yet, so re-running adds nothing new.
alter table class_staff_signup_log drop constraint if exists class_staff_signup_log_source_check;
alter table class_staff_signup_log add constraint class_staff_signup_log_source_check check (source in ('self', 'admin', 'existing'));
insert into class_staff_signup_log (class_id, member_id, role, action, source)
select cs.class_id, cs.member_id, cs.role, 'signed_up', 'existing'
from class_staff cs
where not exists (select 1 from class_staff_signup_log l where l.class_id = cs.class_id and l.member_id = cs.member_id);
