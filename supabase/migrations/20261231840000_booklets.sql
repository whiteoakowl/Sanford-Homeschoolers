-- A real request: "Be able to create and download half page or full page
-- booklets. Full design features should be created to add information to
-- the booklet. This should be a flyer/booklet tab on main admin portal"
-- (and Co-op Admin). Each page is a Design Studio layout
-- ({ background, elements: [...] }, public/js/name-tag-render-core.js).
create table if not exists booklets (
  id integer generated always as identity primary key,
  title text not null,
  page_size text not null default 'half' check (page_size in ('half', 'full')),
  starter_key text,
  created_at text not null default now_text(),
  updated_at text not null default now_text()
);

create table if not exists booklet_pages (
  id integer generated always as identity primary key,
  booklet_id integer not null references booklets(id) on delete cascade,
  position integer not null default 0,
  layout_json text not null default '{"background":"#ffffff","elements":[]}',
  updated_at text not null default now_text()
);
create index if not exists booklet_pages_booklet_idx on booklet_pages (booklet_id, position);

do $$
declare t text;
begin
  foreach t in array array['booklets', 'booklet_pages'] loop
    if exists (select 1 from pg_tables where schemaname = 'public' and tablename = t and rowsecurity = false) then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;

-- Pictures placed on booklet pages (public, like name-tag-images).
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('booklet-images', 'booklet-images', true)
    on conflict (id) do nothing;
  end if;
end $$;
