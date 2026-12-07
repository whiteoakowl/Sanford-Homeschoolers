-- A real request: teachers can email or text the parents of students in
-- their class from the class page's Attendance tab. Those messages are
-- logged in the same email_campaigns / text_campaigns tables as admin
-- sends, marked sent_by_portal = 'teacher'. Idempotent (re-runs on every
-- cold start).
alter table email_campaigns drop constraint if exists email_campaigns_sent_by_portal_check;
alter table email_campaigns add constraint email_campaigns_sent_by_portal_check check (sent_by_portal in ('main_admin', 'coop_admin', 'teacher'));
alter table text_campaigns drop constraint if exists text_campaigns_sent_by_portal_check;
alter table text_campaigns add constraint text_campaigns_sent_by_portal_check check (sent_by_portal in ('main_admin', 'coop_admin', 'teacher'));
