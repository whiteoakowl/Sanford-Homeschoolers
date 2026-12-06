-- A real request: "Admins should be able to delete any posts, comments or
-- chat submissions without moderator approval." Admin deletes are logged
-- like every other moderation action, so 'delete' joins the allowed list.
alter table forum_moderation_actions drop constraint if exists forum_moderation_actions_action_check;
alter table forum_moderation_actions add constraint forum_moderation_actions_action_check
  check (action in ('edit', 'remove', 'restore', 'lock', 'unlock', 'pin', 'unpin', 'archive', 'unarchive', 'move', 'auto_lock', 'moderation_unlock', 'delete'));
