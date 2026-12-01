-- A real request: "Settings for member sections. Be able to have members
-- automatically added to a section if they register for a class that
-- semester, should be drop down to choose which semester its pulling
-- from." When set, every family with someone enrolled in (or teaching/
-- assisting) a class in that semester is added to the section
-- (utils/sections.js applySectionClassSemesterRules). NULL = off.
alter table sections add column if not exists auto_class_semester_id integer references semesters(id) on delete set null;
