-- A real request: "Add archived classes button on the class schedules
-- page... Each individual class should have an archive button... When a
-- class is archived it no longer appears in searches, on classroom
-- dashboard, class chats are archived, rosters, attendance everything."
-- Archiving only sets this timestamp - nothing is moved or deleted - so
-- Unarchive brings the class back exactly as it was (same rule as
-- semesters.archived_at).
alter table classes add column if not exists archived_at text;
create index if not exists idx_classes_archived_at on classes(archived_at);
