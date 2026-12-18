-- A real request: "Add a family help request form, admins have it under
-- the support tab. Link is on parent portal dashboard on the forms
-- card... On admin side there will be a button to edit the form."
-- Same support_requests log as Website Feedback/Support (utils/
-- supportRequests.js's REQUEST_TYPES 'family_help'), with its own
-- Custom Forms backing form and its own Support subpage permission
-- (every existing Support Requests grant copied over, so whoever can
-- open that subpage today can open this one). Idempotent.
alter table support_requests drop constraint if exists support_requests_request_type_check;
alter table support_requests add constraint support_requests_request_type_check check (request_type in ('feedback', 'support', 'contact', 'family_help'));

insert into permissions (key, label, description, portal) values
  ('view_support_family_help', 'Manage Support: Family Help Requests', 'Manage the Support page’s Family Help Requests log.', 'main_admin')
on conflict (key) do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'view_support_requests'
join permissions n on n.key = 'view_support_family_help'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'view_support_requests'
join permissions n on n.key = 'view_support_family_help'
on conflict do nothing;
