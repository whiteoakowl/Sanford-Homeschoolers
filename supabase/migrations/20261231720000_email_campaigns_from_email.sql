-- The From address an admin picked on an email screen, kept so a
-- scheduled email still sends from it later.
ALTER TABLE email_campaigns ADD COLUMN IF NOT EXISTS from_email TEXT;
