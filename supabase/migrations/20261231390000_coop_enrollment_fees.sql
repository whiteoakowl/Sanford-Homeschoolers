-- A real request: "Co-op admin portal, add a tab called co-op accounting.
-- Move class fees subpage under this tab, move teacher reimbursement
-- subpage under this tab. Add a subpage for co-op enrollment fees. Here you
-- can create an automated invoice that checks once a day for someone who
-- has signed up for their first class of the semester and it will send them
-- an invoice for the semester fee. This will have a due date. Option to
-- lock members if it isn't paid. Only invoice the member if they have not
-- been charged this invoice. Show a list of everyone billed and who paid
-- and the payment date."

-- One automated enrollment fee per semester.
create table if not exists coop_enrollment_fee_settings (
  semester_id integer primary key references semesters(id) on delete cascade,
  enabled integer not null default 0,
  description text not null default 'Co-op Enrollment Fee',
  amount_cents integer not null default 0,
  due_date text,
  lock_unpaid integer not null default 0,
  updated_at text not null default now_text()
);

-- Who has been billed (one row per semester and billed family member), so
-- nobody is ever invoiced twice - even if the invoice is later deleted.
create table if not exists coop_enrollment_fee_billing (
  id integer generated always as identity primary key,
  semester_id integer not null references semesters(id) on delete cascade,
  member_id integer not null references members(id) on delete cascade,
  charge_id integer references payment_charges(id) on delete set null,
  billed_at text not null default now_text(),
  unique (semester_id, member_id)
);

alter table payment_charges drop constraint if exists payment_charges_source_type_check;
alter table payment_charges add constraint payment_charges_source_type_check
  check (source_type in ('store_order', 'event_registration', 'class_registration', 'manual', 'coop_enrollment_fee'));

-- Permissions: the new Co-op Accounting tab and its Enrollment Fees page,
-- granted to everyone who could already manage Teachers/Assistants (where
-- Class Fees and Teacher Reimbursements used to live).
insert into permissions (key, label, description, portal) values
  ('manage_coop_accounting', 'Manage Co-op Accounting', 'Manage the Co-op Admin Co-op Accounting page.', 'coop_admin'),
  ('manage_coop_enrollment_fees', 'Manage Co-op Accounting: Co-op Enrollment Fees', 'Manage the Co-op Admin Co-op Accounting: Co-op Enrollment Fees page.', 'coop_admin')
on conflict (key) do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'manage_coop_teachers'
join permissions n on n.key in ('manage_coop_accounting', 'manage_coop_enrollment_fees')
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'manage_coop_teachers'
join permissions n on n.key in ('manage_coop_accounting', 'manage_coop_enrollment_fees')
on conflict do nothing;
