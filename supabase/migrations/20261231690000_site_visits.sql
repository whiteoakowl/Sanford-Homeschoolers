-- A real request: "In settings main admin portal add a card called site
-- hits. This will show a calendar and on each day it will show the number
-- of people who have gone to or opened the website." One row per visitor
-- per day (Eastern date). visitor is a random id from a first-party
-- cookie - no name, email or IP address is stored.
create table if not exists site_visits (
  day text not null,
  visitor text not null,
  created_at text not null default now_text(),
  primary key (day, visitor)
);
