-- A real request: "I don't want members to go to the stripe site to pay.
-- I want it fully built into the site and stay in my site." Checkout now
-- runs as Stripe's Embedded Checkout on this site's own /pay/checkout/:id
-- page; these remember where that page goes when the family finishes
-- (return_url) or backs out (cancel_url).
alter table stripe_checkouts add column if not exists return_url text;
alter table stripe_checkouts add column if not exists cancel_url text;
