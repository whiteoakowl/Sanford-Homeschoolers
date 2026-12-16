-- Password reset by email (a real request: "Add the password reset").
-- Only a SHA-256 hash of each emailed token is stored; a token works
-- once (used_at) and only until expires_at.
create table if not exists password_reset_tokens (
  id integer generated always as identity primary key,
  member_account_id integer not null references member_accounts(id) on delete cascade,
  token_hash text not null unique,
  expires_at text not null,
  used_at text,
  created_at text not null default now_text()
);
create index if not exists idx_password_reset_tokens_account on password_reset_tokens(member_account_id);

do $$
begin
  if exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'password_reset_tokens' and rowsecurity = false) then
    alter table public.password_reset_tokens enable row level security;
  end if;
end $$;
