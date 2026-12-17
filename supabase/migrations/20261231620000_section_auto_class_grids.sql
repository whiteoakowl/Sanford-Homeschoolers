-- A real request: "Editing sections choosing semester for automatic add
-- should show the semester and days like the schedule grid drop downs."
-- A section now auto-adds families registered for classes on any of the
-- chosen schedule grids (a semester's day, e.g. "Wednesday (Spring
-- 2027)") instead of a whole semester. A section already set to a
-- semester moves over to every one of that semester's days. Safe to re-run.
alter table sections add column if not exists auto_class_schedule_ids integer[] not null default '{}';

update sections s
set auto_class_schedule_ids = coalesce((select array_agg(cs.id order by cs.id) from class_schedules cs where cs.semester_id = s.auto_class_semester_id), '{}'),
    auto_class_semester_id = null
where s.auto_class_semester_id is not null and cardinality(s.auto_class_schedule_ids) = 0;
