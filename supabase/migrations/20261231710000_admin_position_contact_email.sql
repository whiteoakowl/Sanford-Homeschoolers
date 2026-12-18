-- A real request: "Contact email for contact admin messages, this should
-- not be an option for each member listed as the admin for the spot. It
-- should be a single setting for that admin position below the member
-- information." One Contact Email per admin position; an existing
-- per-member one carries over to its position. Runs on every boot
-- (name >= 20261231110000) and is safe to repeat.
alter table admin_positions add column if not exists contact_email text;

update admin_positions p
   set contact_email = (
     select map.contact_email
       from member_admin_positions map
      where map.admin_position_id = p.id
        and map.contact_email is not null
        and btrim(map.contact_email) <> ''
      order by map.member_id
      limit 1
   )
 where p.contact_email is null;
