-- A real request: "Warning email for missed duty should also include
-- missed setup/cleanup assignment." Each warning remembers the family's
-- missed setup/cleanup count too, so a new miss can trigger the next one.
alter table missed_duty_warning_sends add column if not exists missed_setup_count integer not null default 0;
