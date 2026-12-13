-- A real request: "co-op enrollment fee page should be called co-op
-- enrollment fee and policies. Add the ability to add policies to this
-- invoice. Member will need to check off each policy which will show their
-- initials, and sign and date at the bottom with selected signature drop
-- down, they must then also pay to submit the entire form. On admin side be
-- able to add each individual policy or delete them and be able to add my
-- own description for each."

-- The policies families agree to with a semester's enrollment fee.
create table if not exists coop_enrollment_policies (
  id integer generated always as identity primary key,
  semester_id integer not null references semesters(id) on delete cascade,
  title text not null,
  description text not null default '',
  position integer not null default 0,
  created_at text not null default now_text()
);
create index if not exists coop_enrollment_policies_semester_idx on coop_enrollment_policies (semester_id, position);

-- One signed form per family per semester. policies_json keeps the exact
-- policies (and the initials beside each) the family agreed to, so later
-- edits to the policy list never change what they signed.
create table if not exists coop_enrollment_policy_agreements (
  id integer generated always as identity primary key,
  semester_id integer not null references semesters(id) on delete cascade,
  member_id integer not null references members(id) on delete cascade,
  charge_id integer references payment_charges(id) on delete set null,
  account_id integer references member_accounts(id) on delete set null,
  policies_json text not null default '[]',
  initials text not null default '',
  signature_name text not null,
  signature_style text not null default '',
  signed_date text not null,
  signed_at text not null default now_text(),
  unique (semester_id, member_id)
);

do $$
declare t text;
begin
  foreach t in array array['coop_enrollment_policies', 'coop_enrollment_policy_agreements'] loop
    if exists (select 1 from pg_tables where schemaname = 'public' and tablename = t and rowsecurity = false) then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;
