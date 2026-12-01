-- A real request: "The setup/cleanup task list should be the same each
-- semester and it edits across all semesters." Until now each semester
-- had its own copy of every day's task list (task_list_sections.
-- semester_id). From here on a day has ONE shared list, stored with
-- semester_id NULL, and every semester shows and edits that same list.
--
-- For each day that doesn't have a shared list yet, the copy that becomes
-- the shared one is the Kiosk's active semester's (the one in use now),
-- or else the newest semester's. Other semesters' old copies are left in
-- place (past check-out records still point at their tasks) but are no
-- longer shown; their printable badges are removed so the badge list
-- doesn't show every task several times.
do $$
declare
  active_sid integer;
  d record;
  chosen integer;
begin
  select nullif(value, '')::integer into active_sid from app_settings where key = 'kiosk_active_semester_id';
  for d in select distinct day from task_list_sections where semester_id is not null loop
    if exists (select 1 from task_list_sections where day = d.day and semester_id is null) then
      continue;
    end if;
    chosen := null;
    if active_sid is not null and exists (select 1 from task_list_sections where day = d.day and semester_id = active_sid) then
      chosen := active_sid;
    else
      select max(semester_id) into chosen from task_list_sections where day = d.day;
    end if;
    update task_list_sections set semester_id = null where day = d.day and semester_id = chosen;
    delete from misc_badges where task_item_id in (
      select i.id from task_list_items i join task_list_sections s on s.id = i.section_id
      where s.day = d.day and s.semester_id is not null
    );
  end loop;
  update misc_badges set semester_id = null where task_item_id in (
    select i.id from task_list_items i join task_list_sections s on s.id = i.section_id where s.semester_id is null
  );
end $$;
