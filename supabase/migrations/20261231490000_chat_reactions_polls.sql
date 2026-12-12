-- A real request: "The live chat groups should look like this and should
-- have the options for polls and emoji. Chat groups should also have
-- polls and emojis." Emoji reactions on any chat message, and polls a
-- member can post into a live chat or a chat group thread. A poll is
-- attached to its own forum_posts row (the post's body is the question),
-- so it lives in the feed in order and is deleted/hidden with it. See
-- utils/chatExtras.js.
--
-- Safe to re-run (db/index.js applies migrations from this range on every
-- live cold start).
create table if not exists forum_post_reactions (
  id integer generated always as identity primary key,
  post_id integer not null references forum_posts(id) on delete cascade,
  member_id integer not null references members(id) on delete cascade,
  emoji text not null,
  created_at text not null default now_text(),
  unique (post_id, member_id, emoji)
);
create index if not exists forum_post_reactions_post on forum_post_reactions (post_id);

create table if not exists forum_polls (
  id integer generated always as identity primary key,
  post_id integer not null unique references forum_posts(id) on delete cascade,
  question text not null,
  allow_multiple integer not null default 0,
  created_at text not null default now_text()
);

create table if not exists forum_poll_options (
  id integer generated always as identity primary key,
  poll_id integer not null references forum_polls(id) on delete cascade,
  label text not null,
  position integer not null default 0
);
create index if not exists forum_poll_options_poll on forum_poll_options (poll_id);

create table if not exists forum_poll_votes (
  poll_id integer not null references forum_polls(id) on delete cascade,
  option_id integer not null references forum_poll_options(id) on delete cascade,
  member_id integer not null references members(id) on delete cascade,
  created_at text not null default now_text(),
  primary key (option_id, member_id)
);
create index if not exists forum_poll_votes_poll on forum_poll_votes (poll_id);

do $$
declare t text;
begin
  foreach t in array array['forum_post_reactions', 'forum_polls', 'forum_poll_options', 'forum_poll_votes'] loop
    if exists (select 1 from pg_tables where schemaname = 'public' and tablename = t and rowsecurity = false) then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;
