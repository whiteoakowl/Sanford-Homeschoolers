-- Security: lock site_visits (Site Hits card) like every other table, so
-- Supabase's public REST API can never read or write it. The app's own
-- server connection bypasses RLS, so the Site Hits count keeps working.
alter table public.site_visits enable row level security;
