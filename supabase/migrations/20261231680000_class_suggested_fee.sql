-- A real request: "Teacher is creating lesson plans they can also add a
-- suggested per student fee that is submitted for approval." The
-- suggestion lives on the class and travels with the lesson plan's
-- Submit for Admin Approval, the same way substitute plans do
-- (submitted_with_assignment_id = the lesson it was sent with). Approving
-- it sets the class's own per-student fee (classes.price_cents).
-- suggested_fee_status: null (none) | draft | pending | approved | rejected.
alter table classes add column if not exists suggested_fee_cents integer;
alter table classes add column if not exists suggested_fee_note text;
alter table classes add column if not exists suggested_fee_status text;
alter table classes add column if not exists suggested_fee_submitted_with_assignment_id integer references class_assignments(id) on delete set null;
alter table classes add column if not exists suggested_fee_submitted_by_account_id integer references member_accounts(id) on delete set null;
alter table classes add column if not exists suggested_fee_review_note text;
