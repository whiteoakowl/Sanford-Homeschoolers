-- A real request: "Student portal... Family Homeschool tab will have
-- homeschool classes, homeschool attendance, homeschool grades, weekly
-- planner, volunteer hours, portfolio, transcripts." Volunteer Hours is
-- a new Student Portal page (routes/student-family-school.js GET
-- /family-school/volunteer-hours) with its own permission. Everyone who
-- can already see the student Portfolio gets it too. This file re-runs
-- on every cold start, so the grant only happens the first time the
-- permission is created: a later revoke from Portal Permissions sticks.
-- db/bootstrapPg.js's own PORTAL_PERMISSIONS (splitFrom) and
-- utils/portalPageCatalog.js's STUDENT_PAGES carry the same key.
do $$
begin
  if not exists (select 1 from permissions where key = 'view_student_volunteer_hours') then
    insert into permissions (key, label, description, portal) values
      ('view_student_volunteer_hours', 'View Volunteer Hours', 'View the Homeschool Classes page’s Volunteer Hours subpage.', 'student');
    insert into role_permissions (role_id, permission_id)
      select rp.role_id, p.id from role_permissions rp
      join permissions src on src.id = rp.permission_id and src.key = 'view_student_portfolio'
      cross join permissions p where p.key = 'view_student_volunteer_hours'
      on conflict (role_id, permission_id) do nothing;
    insert into admin_position_permissions (admin_position_id, permission_id)
      select app.admin_position_id, p.id from admin_position_permissions app
      join permissions src on src.id = app.permission_id and src.key = 'view_student_portfolio'
      cross join permissions p where p.key = 'view_student_volunteer_hours'
      on conflict do nothing;
  end if;
end $$;
