-- A real request: "Under admin roles and permissions ... Make sure this
-- list is updated with permissions for all pages, subpages and features."
-- New page/tab permissions for pages that used to ride on another key.
-- Each one, the first time it is created, is granted to every role and
-- admin position that holds the key it was split from, so nobody loses
-- access; a later uncheck on Portal Permissions/Admins sticks (this file
-- re-runs on every cold start but only acts when the key is new).
-- db/bootstrapPg.js's PORTAL_PERMISSIONS (splitFrom) and
-- utils/portalPageCatalog.js carry the same keys.
do $$
declare
  rec record;
begin
  for rec in
    select * from (values
      ('view_members_renewal', 'Manage Members: Membership Renewal', 'Manage the Members page’s Membership Renewal subpage.', 'main_admin', 'manage_finances'),
      ('view_photos_submissions', 'Manage Photos: Photo Submissions', 'Manage the Photos page’s Photo Submissions tab.', 'main_admin', 'manage_publications'),
      ('manage_website_settings', 'Manage Settings: Website Settings', 'Manage Settings > Website Settings (website name, city, state and the Admin Login).', 'main_admin', 'manage_website'),
      ('manage_social_links', 'Manage Settings: Social Media', 'Manage Settings > Social Media links.', 'main_admin', 'manage_website'),
      ('view_email_setup', 'Manage Settings: Email Setup', 'Manage Settings > Email Setup.', 'main_admin', 'manage_notification_settings'),
      ('view_setup_check', 'Manage Settings: Setup Check', 'Manage Settings > Setup Check.', 'main_admin', 'manage_notification_settings'),
      ('manage_coop_attendance_guests', 'Manage Attendance: Guests', 'Manage the Co-op Admin Attendance: Guests page.', 'coop_admin', 'manage_coop_attendance'),
      ('manage_coop_student_rules', 'Manage Settings: Student Rules & Policies', 'Manage the Co-op Admin Settings: Student Rules & Policies page.', 'coop_admin', 'manage_coop_settings'),
      ('manage_coop_quick_links', 'Manage Settings: Quick Links', 'Manage the Co-op Admin Settings: Quick Links page.', 'coop_admin', 'manage_coop_settings'),
      ('manage_coop_install_app', 'Manage Settings: Install App', 'Manage the Co-op Admin Settings: Install App page.', 'coop_admin', 'manage_coop_settings'),
      ('manage_coop_website_settings', 'Manage Settings: Website Settings', 'Manage the Co-op Admin Settings: Website Settings page.', 'coop_admin', 'manage_coop_settings')
    ) as t(key, label, description, portal, split_from)
  loop
    if not exists (select 1 from permissions where key = rec.key) then
      insert into permissions (key, label, description, portal) values (rec.key, rec.label, rec.description, rec.portal);
      insert into role_permissions (role_id, permission_id)
        select rp.role_id, p.id from role_permissions rp
        join permissions src on src.id = rp.permission_id and src.key = rec.split_from
        cross join permissions p where p.key = rec.key
        on conflict (role_id, permission_id) do nothing;
      insert into admin_position_permissions (admin_position_id, permission_id)
        select app.admin_position_id, p.id from admin_position_permissions app
        join permissions src on src.id = app.permission_id and src.key = rec.split_from
        cross join permissions p where p.key = rec.key
        on conflict do nothing;
      insert into role_permissions (role_id, permission_id)
        select r.id, p.id from roles r cross join permissions p
        where r.key = 'main_admin' and p.key = rec.key
        on conflict (role_id, permission_id) do nothing;
    end if;
  end loop;
end $$;
