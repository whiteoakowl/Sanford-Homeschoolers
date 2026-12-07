-- A real request: "In admin class settings there should be check box
-- settings for allowing teacher to email students and allow teachers to
-- text students. This can be unchecked and teachers won't be able to use
-- those features." On by default. Idempotent.
alter table classes add column if not exists allow_teacher_email integer not null default 1;
alter table classes add column if not exists allow_teacher_text integer not null default 1;
