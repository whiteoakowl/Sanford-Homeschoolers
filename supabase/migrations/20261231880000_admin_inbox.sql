-- A real request: "add admin inbox tab on main admin portal and co-op
-- admin portal... When members message that department it will go to the
-- on-site inbox. And there will be a check box at the top of their inbox
-- and reply page for do you want to receive email notifications for
-- messages and replies." utils/adminInbox.js.
alter table contact_admin_messages add column if not exists admin_position_id integer references admin_positions(id) on delete set null;
alter table contact_admin_messages add column if not exists sender_account_id integer references member_accounts(id) on delete set null;
alter table contact_admin_messages add column if not exists status text not null default 'open';
alter table contact_admin_messages add column if not exists admin_unread integer not null default 1;
alter table contact_admin_messages add column if not exists member_unread integer not null default 0;
alter table contact_admin_messages add column if not exists last_activity_at text;

-- Messages sent before the inbox existed: link them to their department
-- by its title and give them an activity time.
update contact_admin_messages c set admin_position_id = p.id
  from admin_positions p
  where c.admin_position_id is null and p.title = c.leadership_team;
update contact_admin_messages set last_activity_at = created_at where last_activity_at is null;
update contact_admin_messages c set sender_account_id = ma.id
  from member_accounts ma
  where c.sender_account_id is null and c.sender_member_id is not null and ma.member_id = c.sender_member_id;

create table if not exists contact_admin_replies (
  id serial primary key,
  message_id integer not null references contact_admin_messages(id) on delete cascade,
  author_account_id integer references member_accounts(id) on delete set null,
  author_name text not null default '',
  from_admin integer not null default 0,
  body text not null,
  created_at text not null default now_text()
);
create index if not exists idx_contact_admin_replies_message on contact_admin_replies(message_id);
create index if not exists idx_contact_admin_messages_position on contact_admin_messages(admin_position_id);
create index if not exists idx_contact_admin_messages_sender on contact_admin_messages(sender_account_id);
alter table contact_admin_replies enable row level security;
alter table contact_admin_messages enable row level security;

-- The "email me about messages and replies" check box. On by default, so
-- admins keep getting the emails they get today.
alter table member_accounts add column if not exists inbox_email_notify integer not null default 1;
