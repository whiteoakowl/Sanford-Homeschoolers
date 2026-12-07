-- A real request: "Be able to click the submission and read the notes
-- from admin after it has been approved or denied." Denials already keep
-- their message in reimbursement_rejections; this is the admin's note
-- for an approval.
alter table reimbursement_requests add column if not exists admin_note text;
