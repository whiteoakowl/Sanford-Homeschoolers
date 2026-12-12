-- A real request: "Add polls as an option for announcements." An
-- announcement (announcement_log row) can carry one poll; members vote
-- from the announcement card on their portal home page. Votes are per
-- portal account, since announcements are sent per account
-- (utils/announcements.js). utils/announcementPolls.js.
create table if not exists announcement_polls (
  id integer generated always as identity primary key,
  announcement_log_id integer not null unique references announcement_log(id) on delete cascade,
  question text not null,
  allow_multiple integer not null default 0,
  created_at text not null default now_text()
);

create table if not exists announcement_poll_options (
  id integer generated always as identity primary key,
  poll_id integer not null references announcement_polls(id) on delete cascade,
  label text not null,
  position integer not null default 0
);
create index if not exists announcement_poll_options_poll on announcement_poll_options(poll_id);

create table if not exists announcement_poll_votes (
  poll_id integer not null references announcement_polls(id) on delete cascade,
  option_id integer not null references announcement_poll_options(id) on delete cascade,
  member_account_id integer not null references member_accounts(id) on delete cascade,
  created_at text not null default now_text(),
  primary key (option_id, member_account_id)
);
create index if not exists announcement_poll_votes_poll on announcement_poll_votes(poll_id);

do $$
declare t text;
begin
  foreach t in array array['announcement_polls', 'announcement_poll_options', 'announcement_poll_votes'] loop
    if exists (select 1 from pg_tables where schemaname = 'public' and tablename = t and rowsecurity = false) then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;
