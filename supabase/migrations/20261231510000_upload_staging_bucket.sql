-- Private bucket for big uploads that are too large to send through the
-- Netlify Function (about 6MB per request). The browser uploads the file
-- straight here first (routes/upload-staging.js), then the form sends a
-- tiny placeholder; utils/stagedMulter.js swaps the real file back in.
-- Guarded the same way as 20261227010000_storage_buckets.sql, and safe to
-- re-run.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('upload-staging', 'upload-staging', false)
    on conflict (id) do nothing;
  end if;
end $$;
