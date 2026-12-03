-- Student Portal games: see who's online, invite them, play together.
-- A real request: "Set up the games to where it will show other students
-- online that you can play games with. If you select the name a
-- notification will pop up on the other students portal to say, this
-- person would like to play this game with you." See utils/gameLobby.js.
--
-- Safe to re-run (db/index.js applies migrations from this range on every
-- live cold start): everything is "if not exists", and RLS is only
-- switched on for a table that doesn't have it yet.

-- Last time each signed-in student's portal checked in. "Online" means
-- seen within the last minute.
create table if not exists game_presence (
  member_account_id integer primary key references member_accounts(id) on delete cascade,
  last_seen_ms bigint not null
);

-- Per-student invite settings. student_hidden: the student turned off
-- "Show me online for game invites". parent_blocked: a parent turned game
-- invites off for this child (the student can't turn it back on).
create table if not exists game_invite_settings (
  member_id integer primary key references members(id) on delete cascade,
  student_hidden integer not null default 0,
  parent_blocked integer not null default 0
);

-- One invite from one student to another for one game. Pending invites
-- expire after a couple of minutes (utils/gameLobby.js INVITE_TTL_MS).
create table if not exists game_invites (
  id integer generated always as identity primary key,
  from_account_id integer not null references member_accounts(id) on delete cascade,
  to_account_id integer not null references member_accounts(id) on delete cascade,
  game_key text not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled', 'expired')),
  match_id integer,
  created_ms bigint not null,
  responded_ms bigint,
  seen_by_sender integer not null default 0
);
create index if not exists game_invites_to on game_invites (to_account_id, status);
create index if not exists game_invites_from on game_invites (from_account_id, status);

-- A two-player online game (Tic Tac Toe, Connect Four, Checkers, Chess).
-- state_json is the game's own board state, written by whichever player
-- just moved; the server only checks it's their turn and nobody else
-- moved first (version).
create table if not exists game_matches (
  id integer generated always as identity primary key,
  game_key text not null,
  player1_account_id integer not null references member_accounts(id) on delete cascade,
  player2_account_id integer not null references member_accounts(id) on delete cascade,
  state_json text,
  turn integer not null default 1 check (turn in (1, 2)),
  version integer not null default 0,
  status text not null default 'active' check (status in ('active', 'finished', 'abandoned')),
  winner integer,
  left_by integer,
  created_ms bigint not null,
  updated_ms bigint not null
);

do $$
declare
  t text;
begin
  foreach t in array array['game_presence', 'game_invite_settings', 'game_invites', 'game_matches']
  loop
    if exists (select 1 from pg_tables where schemaname = 'public' and tablename = t and rowsecurity = false) then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;
