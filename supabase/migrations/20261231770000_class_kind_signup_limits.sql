-- A real request: "Have the option to choose if a class is a class or
-- club. Then add in the settings, members can only signup for x amount
-- of clubs." Every existing class stays a 'class'. The signup limits
-- themselves live in app_settings (class_settings.max*), utils/
-- classSchedule.js's CLASS_SETTINGS_DEFAULTS. Idempotent.
alter table classes add column if not exists class_kind text not null default 'class';
alter table classes drop constraint if exists classes_class_kind_check;
alter table classes add constraint classes_class_kind_check check (class_kind in ('class', 'club'));
