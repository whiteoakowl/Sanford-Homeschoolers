-- Moderators see everything in a chat. A real request: "Moderator should
-- be able to see the removed post and anything someone tries to delete."
-- Members can't delete posts, but they can edit their own, which can wipe
-- out what they wrote - so every edit keeps the earlier version here, for
-- moderators only. forum_posts.removed_reason says why a hidden post is
-- hidden: 'moderator' (a moderator removed it), 'trigger_word' (it locked
-- the chat) or 'blocked_word' (it had a curse/blocked word and was never
-- shown). See utils/forums.js and utils/chatModeration.js.
--
-- Safe to re-run (db/index.js applies migrations from this range on every
-- live cold start).
create table if not exists forum_post_revisions (
  id integer generated always as identity primary key,
  post_id integer not null references forum_posts(id) on delete cascade,
  body_html text not null,
  edited_by_account_id integer references member_accounts(id) on delete set null,
  created_at text not null default now_text()
);
create index if not exists forum_post_revisions_post on forum_post_revisions (post_id);

alter table forum_posts add column if not exists removed_reason text;

do $$
begin
  if exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'forum_post_revisions' and rowsecurity = false) then
    alter table public.forum_post_revisions enable row level security;
  end if;
end $$;
