-- Event themes: the same 30 themes custom forms use (utils/customForms.js
-- THEME_PRESETS). Picked on the event's Settings tab and shown on the
-- event's own page as a themed banner. 'none' = the plain look every
-- event already has.
alter table events add column if not exists theme_preset text not null default 'none';
alter table events add column if not exists theme_title_font text not null default 'theme';
