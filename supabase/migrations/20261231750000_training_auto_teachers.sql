-- A real request: "Training settings option. Automatically assign parents
-- who are registered to teach for this semester. Drop down shows
-- semester/day options." auto_teach_schedule_ids: class_schedules rows
-- (each one Semester / Day); a parent on staff (teacher or assistant) of
-- a class on one of them is assigned the training. Safe to re-run: the
-- function below replaces 20261231650000's with one more rule added.
alter table trainings add column if not exists auto_teach_schedule_ids integer[] not null default '{}';

-- A real request: "When a member has been assigned a training they should
-- receive an email." notified_at marks an assignment whose email has gone
-- out (utils/training.js sendPendingAssignmentEmails). Assignments made
-- before this existed are marked once, so nobody gets a pile of old ones.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_name = 'training_assignments' and column_name = 'notified_at') then
    alter table training_assignments add column notified_at text;
    update training_assignments set notified_at = now_text();
  end if;
end $$;

create or replace function public.apply_training_auto_rules(p_member integer)
returns void language plpgsql as $$
declare
  fam integer;
begin
  if p_member is not null then
    select family_id into fam from members where id = p_member;
  end if;

  insert into training_assignments (training_id, member_id)
  select distinct t.id, pm.id
  from trainings t
  join classes c on c.semester_id = any(t.auto_semester_ids) and c.archived_at is null
  join (select class_id, student_id as member_id from class_enrollments
        union select class_id, member_id from class_staff) reg on reg.class_id = c.id
  join members rm on rm.id = reg.member_id
  join members pm on (pm.id = rm.id or (rm.family_id is not null and pm.family_id = rm.family_id))
    and pm.member_type in ('parent', 'admin') and pm.active = 1
  where t.status <> 'archived' and cardinality(t.auto_semester_ids) > 0
    and (p_member is null or rm.id = p_member or (fam is not null and rm.family_id = fam))
  on conflict (training_id, member_id) do nothing;

  insert into training_assignments (training_id, member_id)
  select distinct t.id, pm.id
  from trainings t
  join event_registrations er on er.status <> 'cancelled'
    and (er.event_id = any(t.auto_event_ids) or er.ticket_type_id = any(t.auto_event_ticket_type_ids))
  left join member_accounts ma on ma.id = er.registered_by_account_id
  join members pm on (pm.id = er.member_id or pm.id = ma.member_id)
    and pm.member_type in ('parent', 'admin') and pm.active = 1
  where t.status <> 'archived'
    and (cardinality(t.auto_event_ids) > 0 or cardinality(t.auto_event_ticket_type_ids) > 0)
    and (p_member is null or er.member_id = p_member or pm.id = p_member
         or (fam is not null and pm.family_id = fam))
  on conflict (training_id, member_id) do nothing;
  -- A real request: "Training settings option. Automatically assign
  -- parents who are registered to teach for this semester. Drop down
  -- shows semester/day options." A parent teaching or assisting a class
  -- on one of these Semester / Day schedules. A class with no semester
  -- counts on every schedule for its day, same as everywhere else.
  insert into training_assignments (training_id, member_id)
  select distinct t.id, pm.id
  from trainings t
  join class_schedules cs on cs.id = any(t.auto_teach_schedule_ids)
  join classes c on c.day = cs.day_of_week and c.archived_at is null
    and (c.semester_id is null or c.semester_id is not distinct from cs.semester_id)
  join class_staff st on st.class_id = c.id
  join members pm on pm.id = st.member_id and pm.member_type in ('parent', 'admin') and pm.active = 1
  where t.status <> 'archived' and cardinality(t.auto_teach_schedule_ids) > 0
    and (p_member is null or pm.id = p_member)
  on conflict (training_id, member_id) do nothing;
end $$;
