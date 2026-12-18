-- A real request: "If members have a credit on their account, when they
-- pay for anything it will show the credit and a check box asking would
-- you like to apply this credit... When payment goes through it will
-- only charge the discounted amount." Credit an admin gives without
-- picking an invoice stays on the family's account here (positive rows)
-- until the family applies it at payment (negative rows). Safe to re-run.
create table if not exists account_credits (
  id integer generated always as identity primary key,
  member_id integer not null references members(id) on delete cascade,
  amount_cents integer not null,
  note text,
  charge_id integer references payment_charges(id) on delete set null,
  checkout_id integer references stripe_checkouts(id) on delete set null,
  recorded_by_account_id integer references member_accounts(id) on delete set null,
  created_at text not null default now_text()
);
create index if not exists idx_account_credits_member on account_credits(member_id);
alter table public.account_credits enable row level security;

-- What a checkout applies from that credit (charged only the rest), and
-- what's needed to rebuild its Stripe page when the box is ticked.
alter table stripe_checkouts add column if not exists credit_cents integer not null default 0;
alter table stripe_checkouts add column if not exists customer_email text;
alter table stripe_checkouts add column if not exists expires_at_unix bigint;
