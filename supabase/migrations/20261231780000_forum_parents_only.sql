-- A real request: "On live chat and chat group settings. Be able to check
-- box it for parents only." Any account holding the Parent role sees it -
-- admins who are parents included (utils/forums.js canAccessCategory).
alter table forum_categories add column if not exists parents_only boolean not null default false;
