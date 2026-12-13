-- Main Admin > Forms editor redesign (Build / Design / Settings /
-- Submissions): per-form design options (subtitle, form card style,
-- title font, theme artwork on/off, solid background color) and
-- per-field appearance (half/full width, input style, text and
-- background colors). Every column defaults to how forms already
-- render, so existing forms look the same until someone changes them.

alter table custom_forms add column if not exists subtitle text;
alter table custom_forms add column if not exists form_style text not null default 'card';
alter table custom_forms add column if not exists title_font text not null default 'theme';
alter table custom_forms add column if not exists show_theme_art integer not null default 1;
alter table custom_forms add column if not exists background_color text;

alter table custom_form_fields add column if not exists field_width text not null default 'full';
alter table custom_form_fields add column if not exists field_style text not null default 'rounded';
alter table custom_form_fields add column if not exists text_color text;
alter table custom_form_fields add column if not exists bg_color text;

-- 30 themes (utils/customForms.js THEME_PRESETS is the list the app
-- validates against); the old preset check constraint is dropped so
-- the list can grow without another migration.
alter table custom_forms drop constraint if exists custom_forms_theme_preset_check;
