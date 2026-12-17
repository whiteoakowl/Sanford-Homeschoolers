-- A real request: "Sections add another setting, automatically add member
-- to teacher portal if registered to teach a class that semester. Take
-- off the check box for give access to teacher portal." A section now
-- picks semester days (e.g. "Wednesday (Spring 2027)"); every parent
-- registered to teach a class on one of them gets the Co-op Teacher
-- Portal and joins the section (utils/sections.js). The old checkbox
-- (grants_teacher_portal) is retired - its grants are taken back by the
-- next sync unless the parent now qualifies the new way. Safe to re-run.
alter table sections add column if not exists auto_teacher_schedule_ids integer[] not null default '{}';
update sections set grants_teacher_portal = false where grants_teacher_portal;
