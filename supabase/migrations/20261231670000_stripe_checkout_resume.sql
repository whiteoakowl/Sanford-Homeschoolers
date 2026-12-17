-- Payment Complete page's one-time "Back to My Account" sign-in
-- (routes/pay.js GET /pay/resume): when it was used, so it works once.
ALTER TABLE stripe_checkouts ADD COLUMN IF NOT EXISTS resume_used_at text;
