-- A real request: "Add a condition in trainings that if a parent signs up
-- for a particular semester or an option for a particular event. They
-- will be assigned to that training automatically."
--
-- auto_semester_ids: a family registering for (or a parent teaching/
--   helping in) any class in one of these semesters assigns the
--   training to that family's parents.
-- auto_event_ids / auto_event_ticket_type_ids: a parent registering for
--   one of these events (any option) or picking one of these ticket
--   options is assigned it - so is the parent whose login registered a
--   student for it.
--
-- Parents only (admins who are parents count), never students. Only ever
-- adds; an assignment an admin removes stays removed until the member
-- signs up again. Runs from triggers the moment someone signs up, and
-- for everyone when a training's rules are saved.
alter table trainings add column if not exists auto_semester_ids integer[] not null default '{}';
alter table trainings add column if not exists auto_event_ids integer[] not null default '{}';
alter table trainings add column if not exists auto_event_ticket_type_ids integer[] not null default '{}';

-- p_member limits it to that member's family; null runs everyone.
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
end $$;

create or replace function public.training_auto_rules_on_signup()
returns trigger language plpgsql as $$
declare
  who integer;
begin
  if tg_table_name = 'class_enrollments' then
    who := new.student_id;
  else
    who := new.member_id;
  end if;
  begin
    perform public.apply_training_auto_rules(who);
  exception when others then
    -- Never block a sign-up over a training rule.
    null;
  end;
  return new;
end $$;

drop trigger if exists training_auto_rules_class_enrollments on class_enrollments;
create trigger training_auto_rules_class_enrollments
  after insert on class_enrollments
  for each row execute function public.training_auto_rules_on_signup();

drop trigger if exists training_auto_rules_class_staff on class_staff;
create trigger training_auto_rules_class_staff
  after insert on class_staff
  for each row execute function public.training_auto_rules_on_signup();

drop trigger if exists training_auto_rules_event_registrations on event_registrations;
create trigger training_auto_rules_event_registrations
  after insert or update of status, ticket_type_id on event_registrations
  for each row execute function public.training_auto_rules_on_signup();
