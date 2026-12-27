-- Spam and robot protection for the public contact form and Request
-- Membership (utils/spamGuard.js).

-- Why a contact message or membership request was put in the Spam list
-- (null = not spam).
alter table support_requests add column if not exists spam_reason text;
alter table member_accounts add column if not exists spam_reason text;

-- Membership requests wait for the applicant to click the link emailed
-- to them. Every account that already exists (and any an admin creates)
-- counts as confirmed; only Request Membership leaves this empty.
alter table member_accounts add column if not exists email_confirmed_at text default now_text();
alter table member_accounts add column if not exists email_confirm_token_hash text;
