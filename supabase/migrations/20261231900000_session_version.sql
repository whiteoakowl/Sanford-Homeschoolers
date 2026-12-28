-- Security (ACC-023, forced logout): a counter that goes up whenever an
-- account's password changes. Each signed-in session remembers the value
-- it started with (middleware/portalAuth.js); a session holding an older
-- value is signed out on its next click, so changing or resetting a
-- password ends every other open session for that account.
alter table member_accounts add column if not exists session_version integer not null default 0;
