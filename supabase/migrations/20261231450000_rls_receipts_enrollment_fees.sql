-- Row Level Security on the newer tables (the app connects as the table
-- owner, so this only closes direct Supabase API access).
do $$
declare t text;
begin
  foreach t in array array['accounting_receipts', 'coop_enrollment_fee_billing', 'coop_enrollment_fee_settings'] loop
    if exists (select 1 from pg_tables where schemaname = 'public' and tablename = t and rowsecurity = false) then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;
