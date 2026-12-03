-- Chat moderation settings for each chat group and chat room. A real
-- request: "Add moderation settings to chat room and chat groups. Be able
-- to select words that trigger a notification to the moderator.
-- Immediately lock the chat room or group if the trigger words is said.
-- Lock it to where curse words can't be used." See utils/chatModeration.js.
--
-- Safe to re-run (db/index.js applies migrations from this range on every
-- live cold start).

-- block_profanity: messages with curse words are refused.
-- blocked_words: extra words this chat refuses too (one per line).
-- trigger_words: words that lock the chat at once and alert the moderators.
-- moderation_locked*: set when a trigger word locked the chat; nobody but
-- a moderator can post until a moderator unlocks it.
alter table forum_categories add column if not exists block_profanity integer not null default 0;
alter table forum_categories add column if not exists blocked_words text;
alter table forum_categories add column if not exists trigger_words text;
alter table forum_categories add column if not exists moderation_locked integer not null default 0;
alter table forum_categories add column if not exists moderation_locked_at text;
alter table forum_categories add column if not exists moderation_lock_reason text;

insert into notification_types (key, label, description) values
  ('chat_moderation_alert', 'Chat Moderation Alert', 'A trigger word was used in a chat you moderate, and the chat was locked.')
on conflict (key) do nothing;

-- The moderation log also records "locked by a trigger word" and its
-- unlock, against the whole chat (category), not one thread or post.
alter table forum_moderation_actions drop constraint if exists forum_moderation_actions_action_check;
alter table forum_moderation_actions add constraint forum_moderation_actions_action_check
  check (action in ('edit', 'remove', 'restore', 'lock', 'unlock', 'pin', 'unpin', 'archive', 'unarchive', 'move', 'auto_lock', 'moderation_unlock'));
alter table forum_moderation_actions drop constraint if exists forum_moderation_actions_target_type_check;
alter table forum_moderation_actions add constraint forum_moderation_actions_target_type_check
  check (target_type in ('thread', 'post', 'category'));
