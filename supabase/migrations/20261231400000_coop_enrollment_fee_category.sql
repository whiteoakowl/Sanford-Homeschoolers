-- Co-op Enrollment Fees: which accounting category the automatic
-- invoices are filed under.
alter table coop_enrollment_fee_settings add column if not exists accounting_category_id integer references event_accounting_categories(id) on delete set null;

-- A ready-made category for them (rename or change it any time on
-- Accounting > Category/Fiscal Year).
insert into event_accounting_categories (name, code)
select 'Co-op Enrollment Fees', 'CEF'
where not exists (select 1 from event_accounting_categories where lower(name) = 'co-op enrollment fees');
