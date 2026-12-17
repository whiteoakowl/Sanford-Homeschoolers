-- A real request: "Member sections. Be able to check one of these sections
-- as a default and every new member is added to this section. Member
-- sections individual settings. Be able to choose grade levels in drop
-- down, multiple just like other settings. As well as ages. The grades
-- and or ages selected, those parents will be added automatically to
-- those sections. Add being able to choose giving automatically access
-- to teacher portal... The section settings apply to parent's only."
--
-- Safe to re-run (applied on every live boot - see db/index.js
-- applyRuntimeMigrations).

alter table sections add column if not exists is_default boolean not null default false;
alter table sections add column if not exists auto_grade_levels text[] not null default '{}';
alter table sections add column if not exists auto_ages text[] not null default '{}';
alter table sections add column if not exists grants_teacher_portal boolean not null default false;

-- Which parents got the Co-op Teacher Portal FROM a section (utils/
-- sections.js syncSectionTeacherAccess) - so leaving every such section
-- takes it away again, while a teacher login an admin gave by hand is
-- never touched.
create table if not exists section_teacher_grants (
  member_id integer primary key references members(id) on delete cascade,
  granted_at text not null default now_text()
);
alter table public.section_teacher_grants enable row level security;

-- Grade/age rules: every family with an active student whose grade is one
-- of the section's grades, or whose age today is one of its ages, joins
-- the section (the whole family - sections are per family). Only ever
-- adds. p_member limits it to that member's family; null runs everyone.
create or replace function public.apply_section_grade_age_rules(p_member integer)
returns void language plpgsql as $$
declare
  fam integer;
begin
  if p_member is not null then
    select family_id into fam from members where id = p_member;
  end if;
  insert into member_sections (member_id, section_id)
  select distinct fm.id, s.id
  from sections s
  join members st on st.member_type = 'student' and st.active = 1
  join members fm on fm.id = st.id or (st.family_id is not null and fm.family_id = st.family_id)
  where (cardinality(s.auto_grade_levels) > 0 or cardinality(s.auto_ages) > 0)
    and (
      p_member is null
      or st.id = p_member
      or (fam is not null and st.family_id = fam)
    )
    and (
      (st.grade_level is not null and st.grade_level = any(s.auto_grade_levels))
      or (
        st.birthday ~ '^\d{4}-\d{2}-\d{2}'
        and (extract(year from age(current_date, substring(st.birthday from 1 for 10)::date))::int)::text = any(s.auto_ages)
      )
    )
  on conflict do nothing;
end $$;

-- New members join the default section; any member added or changed
-- (grade, birthday, family) gets the grade/age rules for their family.
create or replace function public.members_section_auto_rules()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    insert into member_sections (member_id, section_id)
    select new.id, s.id from sections s where s.is_default
    on conflict do nothing;
  end if;
  begin
    perform public.apply_section_grade_age_rules(new.id);
  exception when others then
    -- Never block saving a member over a section rule.
    null;
  end;
  return new;
end $$;

drop trigger if exists members_section_auto_rules on members;
create trigger members_section_auto_rules
  after insert or update of grade_level, birthday, family_id, active, member_type on members
  for each row execute function public.members_section_auto_rules();

-- A real request: "All parents automatically have access to parent
-- portal, and home school management portal once their membership is
-- approved." Every parent's login holds the Parent Portal role (Family
-- School Management comes with it); logins an admin made used to get no
-- portal at all. Pending logins get it too - it only takes effect once
-- the membership is approved (status 'active').
insert into member_account_roles (member_account_id, role_id)
select ma.id, r.id
from member_accounts ma
join members m on m.id = ma.member_id and m.member_type = 'parent'
join roles r on r.key = 'parent'
on conflict do nothing;
