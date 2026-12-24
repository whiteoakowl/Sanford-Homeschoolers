-- A real request: "Co-op enrollment fee form. At the bottom of the form
-- add setup/cleanup section. Ask which setup/position would you prefer?
-- Check all that apply. Be able to customize the options in the editor."

-- Each semester's question and options (null: the standard ones, see
-- utils/coopEnrollmentFees.js DEFAULT_SETUP_OPTIONS).
alter table coop_enrollment_fee_settings add column if not exists setup_question text;
alter table coop_enrollment_fee_settings add column if not exists setup_options_json text;

-- What the family checked, saved with their signed form.
alter table coop_enrollment_policy_agreements add column if not exists setup_choices_json text not null default '[]';
