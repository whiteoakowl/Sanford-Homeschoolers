-- A real request: "Add a membership renewal subpage under members on main
-- admin portal. Here you can click a button that says send renewal
-- invoice." Renewal invoices are their own invoice type
-- (utils/membershipRenewal.js) so the renewal page can list them and a
-- renewal sent with "lock all accounts until membership renewal is paid"
-- locks the family from the moment it is sent (utils/payments.js).
alter table payment_charges drop constraint if exists payment_charges_source_type_check;
alter table payment_charges add constraint payment_charges_source_type_check
  check (source_type in ('store_order', 'event_registration', 'class_registration', 'manual', 'coop_enrollment_fee', 'membership_renewal'));
