-- A real request: "Someone just requested membership and it has been
-- approved. It is not showing the membership fee invoice on their
-- account." Approving a membership request now bills the Membership Fee
-- (Members > Settings > Membership Fee & Payment) as its own invoice type
-- (utils/membershipApprovals.js), kept apart from renewal invoices so the
-- Membership Renewal page lists only renewals.
alter table payment_charges drop constraint if exists payment_charges_source_type_check;
alter table payment_charges add constraint payment_charges_source_type_check
  check (source_type in ('store_order', 'event_registration', 'class_registration', 'manual', 'coop_enrollment_fee', 'membership_renewal', 'membership_fee'));
