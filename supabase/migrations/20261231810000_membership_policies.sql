-- A real request: "Be able to add policies that are initiated to the
-- membership form like the co-op enrollment fee form. Also add the
-- signature features like co-op enrollment form."

-- The policies a family initials on the membership application (/register).
create table if not exists membership_policies (
  id integer generated always as identity primary key,
  title text not null,
  description text not null default '',
  position integer not null default 0,
  created_at text not null default now_text()
);

-- One signed application per applying parent. policies_json keeps the
-- exact policies (and initials) they agreed to, so later edits never
-- change what they signed.
create table if not exists membership_policy_agreements (
  id integer generated always as identity primary key,
  member_id integer not null references members(id) on delete cascade,
  account_id integer references member_accounts(id) on delete set null,
  policies_json text not null default '[]',
  initials text not null default '',
  signature_name text not null,
  signature_style text not null default '',
  signed_date text not null,
  signed_at text not null default now_text(),
  unique (member_id)
);

do $$
declare t text;
begin
  foreach t in array array['membership_policies', 'membership_policy_agreements'] loop
    if exists (select 1 from pg_tables where schemaname = 'public' and tablename = t and rowsecurity = false) then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;
