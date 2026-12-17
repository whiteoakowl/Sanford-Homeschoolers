-- A real request: "add anyone not registered for fall Monday or Wednesday
-- classes to the new member section since they are already on the site
-- and weren't added to the default section." One time only (remembered in
-- app_settings 'default_section_backfill_done'): every active family where
-- nobody is enrolled in, teaching or assisting a Fall 2026 Monday or
-- Wednesday class joins the section marked Default (the whole family -
-- sections are per family). Skipped, and tried again on the next boot,
-- until a default section and a Fall 2026 semester both exist.
do $$
declare
  default_id integer;
  fall_ids integer[];
begin
  if exists (select 1 from app_settings where key = 'default_section_backfill_done') then
    return;
  end if;
  select id into default_id from sections where is_default order by id limit 1;
  select array_agg(id) into fall_ids from semesters where title ilike '%fall%2026%';
  if default_id is null or fall_ids is null then
    return;
  end if;

  insert into member_sections (member_id, section_id)
  select m.id, default_id
  from members m
  where m.active = 1
    and m.member_type in ('parent', 'student')
    and not exists (
      select 1
      from members fm
      join (
        select ce.student_id as member_id, ce.class_id from class_enrollments ce
        union
        select cs.member_id, cs.class_id from class_staff cs
      ) reg on reg.member_id = fm.id
      join classes c on c.id = reg.class_id
      where (fm.id = m.id or (m.family_id is not null and fm.family_id = m.family_id))
        and c.semester_id = any(fall_ids)
        and c.day in ('monday', 'wednesday')
    )
  on conflict do nothing;

  insert into app_settings (key, value) values ('default_section_backfill_done', now_text())
  on conflict (key) do nothing;
end $$;
