-- A real request: "Main admin portal, settings, admins... editing roles
-- and permissions. Make sure this is updated with all of the features on
-- the site", then: "There shouldn't be parent portal roles and
-- permissions under the admin settings... It should be about managing
-- main admin and co-op admin portal." New keys for pages that shared
-- another page's key (every existing grant of that key copied over) and
-- one key per Co-op Admin page/subpage (granted to coop_admin and
-- main_admin). db/bootstrapPg.js's PORTAL_PERMISSIONS holds the same list.

insert into permissions (key, label, description, portal) values
  ('view_members_delete_requests', 'Manage Members: Member Delete Requests', 'Manage the Members page’s Member Delete Requests subpage.', 'main_admin'),
  ('view_accounting_refunds', 'Manage Accounting: Pending Refunds', 'Manage the Accounting page’s Pending Refunds subpage.', 'main_admin'),
  ('view_admin_yearbook', 'Manage Photos: Yearbook', 'Manage the Photos page’s Yearbook tab.', 'main_admin'),
  ('view_support_contact_messages', 'Manage Support: Contact Messages', 'Manage the Support page’s Contact Messages log.', 'main_admin'),
  ('view_family_school_certificates_main_admin', 'Manage Family School Management: Rewards Certificates', 'Manage the Family School Management page’s Rewards Certificates subpage.', 'main_admin'),
  ('manage_pricing', 'Manage Pricing', 'Manage the Pricing settings.', 'main_admin'),
  ('manage_notification_settings', 'Manage Text/Email Notifications', 'Manage which notifications send automatically and their default messages.', 'main_admin'),
  ('view_fsm_certificates', 'View Rewards Certificates', 'View the Rewards Certificates page.', 'family_school'),
  ('view_parent_yearbook', 'View Yearbook', 'View the Photos/Yearbook page’s Yearbook subpage from Parent Portal.', 'parent'),
  ('view_teacher_yearbook', 'View Yearbook', 'View the Photos/Yearbook page’s Yearbook subpage from Co-op Teacher Portal.', 'teacher'),
  ('view_student_yearbook', 'View Yearbook', 'View the Photos/Yearbook page’s Yearbook subpage from Student Portal.', 'student'),
  ('manage_coop_attendance', 'Manage Attendance', 'Manage the Co-op Admin Attendance page.', 'coop_admin'),
  ('manage_coop_attendance_class_rosters', 'Manage Attendance: Class Rosters', 'Manage the Co-op Admin Attendance: Class Rosters page.', 'coop_admin'),
  ('manage_coop_attendance_playground', 'Manage Attendance: Playground Roster', 'Manage the Co-op Admin Attendance: Playground Roster page.', 'coop_admin'),
  ('manage_coop_floaters', 'Manage Floater Assignments', 'Manage the Co-op Admin Floater Assignments page.', 'coop_admin'),
  ('manage_coop_floater_teams', 'Manage Floater Assignments: Floater Teams', 'Manage the Co-op Admin Floater Assignments: Floater Teams page.', 'coop_admin'),
  ('manage_coop_floater_risk', 'Manage Floater Assignments: Class Cancellation Risk', 'Manage the Co-op Admin Floater Assignments: Class Cancellation Risk page.', 'coop_admin'),
  ('manage_coop_setup', 'Manage Setup/Cleanup', 'Manage the Co-op Admin Setup/Cleanup page.', 'coop_admin'),
  ('manage_coop_setup_teams', 'Manage Setup/Cleanup: Setup/Cleanup Teams', 'Manage the Co-op Admin Setup/Cleanup: Setup/Cleanup Teams page.', 'coop_admin'),
  ('manage_coop_setup_tasks', 'Manage Setup/Cleanup: Task List', 'Manage the Co-op Admin Setup/Cleanup: Task List page.', 'coop_admin'),
  ('manage_coop_classes', 'Manage Classes', 'Manage the Co-op Admin Classes page.', 'coop_admin'),
  ('manage_coop_class_registration_log', 'Manage Classes: Class Registration Log', 'Manage the Co-op Admin Classes: Class Registration Log page.', 'coop_admin'),
  ('manage_coop_member_schedules', 'Manage Classes: Member Schedules', 'Manage the Co-op Admin Classes: Member Schedules page.', 'coop_admin'),
  ('manage_coop_schedule_changes', 'Manage Classes: Schedule Change Requests', 'Manage the Co-op Admin Classes: Schedule Change Requests page.', 'coop_admin'),
  ('manage_coop_withdraw', 'Manage Classes: Co-op Withdraw', 'Manage the Co-op Admin Classes: Co-op Withdraw page.', 'coop_admin'),
  ('manage_coop_class_settings', 'Manage Classes: Settings', 'Manage the Co-op Admin Classes: Settings page.', 'coop_admin'),
  ('manage_coop_teachers', 'Manage Teachers/Assistants', 'Manage the Co-op Admin Teachers/Assistants page.', 'coop_admin'),
  ('manage_coop_instructor_profiles', 'Manage Teachers/Assistants: Instructor Profiles', 'Manage the Co-op Admin Teachers/Assistants: Instructor Profiles page.', 'coop_admin'),
  ('manage_coop_teacher_reimbursements', 'Manage Teachers/Assistants: Teacher Reimbursements', 'Manage the Co-op Admin Teachers/Assistants: Teacher Reimbursements page.', 'coop_admin'),
  ('manage_coop_class_fees', 'Manage Teachers/Assistants: Class Fees', 'Manage the Co-op Admin Teachers/Assistants: Class Fees page.', 'coop_admin'),
  ('manage_coop_teacher_interest', 'Manage Teachers/Assistants: Teacher Interest Form', 'Manage the Co-op Admin Teachers/Assistants: Teacher Interest Form page.', 'coop_admin'),
  ('manage_coop_lesson_plans', 'Manage Teachers/Assistants: Lesson Plans', 'Manage the Co-op Admin Teachers/Assistants: Lesson Plans page.', 'coop_admin'),
  ('manage_coop_lesson_plan_approval', 'Manage Teachers/Assistants: Lesson Plan Approval', 'Manage the Co-op Admin Teachers/Assistants: Lesson Plan Approval page.', 'coop_admin'),
  ('manage_coop_logs', 'Manage Logs', 'Manage the Co-op Admin Logs page.', 'coop_admin'),
  ('manage_coop_log_checkinout', 'Manage Logs: Co-op Check-In/Out Log', 'Manage the Co-op Admin Logs: Co-op Check-In/Out Log page.', 'coop_admin'),
  ('manage_coop_log_classcheckinout', 'Manage Logs: Class Check-In/Out Log', 'Manage the Co-op Admin Logs: Class Check-In/Out Log page.', 'coop_admin'),
  ('manage_coop_log_nametag', 'Manage Logs: Name Tag Requests', 'Manage the Co-op Admin Logs: Name Tag Requests page.', 'coop_admin'),
  ('manage_coop_log_classrisk', 'Manage Logs: Class Cancellation Risk', 'Manage the Co-op Admin Logs: Class Cancellation Risk page.', 'coop_admin'),
  ('manage_coop_log_substitutes', 'Manage Logs: Substitutes Needed', 'Manage the Co-op Admin Logs: Substitutes Needed page.', 'coop_admin'),
  ('manage_coop_log_allergies', 'Manage Logs: Allergies/Medical', 'Manage the Co-op Admin Logs: Allergies/Medical page.', 'coop_admin'),
  ('manage_coop_log_classregistration', 'Manage Logs: Class Registration', 'Manage the Co-op Admin Logs: Class Registration page.', 'coop_admin'),
  ('manage_coop_log_missedduty', 'Manage Logs: Missed Duty / No-Show', 'Manage the Co-op Admin Logs: Missed Duty / No-Show page.', 'coop_admin'),
  ('manage_coop_training', 'Manage Training', 'Manage the Co-op Admin Training page.', 'coop_admin'),
  ('manage_coop_members', 'Manage Members', 'Manage the Co-op Admin Members page.', 'coop_admin'),
  ('manage_coop_library', 'Manage Library', 'Manage the Co-op Admin Library page.', 'coop_admin'),
  ('manage_coop_library_checkout', 'Manage Library: Check Out', 'Manage the Co-op Admin Library: Check Out page.', 'coop_admin'),
  ('manage_coop_library_log', 'Manage Library: Library Log', 'Manage the Co-op Admin Library: Library Log page.', 'coop_admin'),
  ('manage_coop_library_catalog', 'Manage Library: Catalog', 'Manage the Co-op Admin Library: Catalog page.', 'coop_admin'),
  ('manage_coop_documents', 'Manage Documents', 'Manage the Co-op Admin Documents page.', 'coop_admin'),
  ('manage_coop_design', 'Manage Design/Print', 'Manage the Co-op Admin Design/Print page.', 'coop_admin'),
  ('manage_coop_design_print', 'Manage Design/Print: Print', 'Manage the Co-op Admin Design/Print: Print page.', 'coop_admin'),
  ('manage_coop_design_requests', 'Manage Design/Print: Requests', 'Manage the Co-op Admin Design/Print: Requests page.', 'coop_admin'),
  ('manage_coop_communication', 'Manage Communication', 'Manage the Co-op Admin Communication page.', 'coop_admin'),
  ('manage_coop_communication_text', 'Manage Communication: Text', 'Manage the Co-op Admin Communication: Text page.', 'coop_admin'),
  ('manage_coop_communication_email', 'Manage Communication: Email', 'Manage the Co-op Admin Communication: Email page.', 'coop_admin'),
  ('manage_coop_orientation', 'Manage Orientation', 'Manage the Co-op Admin Orientation page.', 'coop_admin'),
  ('manage_coop_tour_checkin', 'Manage Orientation: Tour Check-In', 'Manage the Co-op Admin Orientation: Tour Check-In page.', 'coop_admin'),
  ('manage_coop_open_house_checkin', 'Manage Orientation: Open House Check-In', 'Manage the Co-op Admin Orientation: Open House Check-In page.', 'coop_admin'),
  ('manage_coop_settings', 'Manage Settings', 'Manage the Co-op Admin Settings page.', 'coop_admin'),
  ('manage_coop_kiosk', 'Manage Settings: Kiosk', 'Manage the Co-op Admin Settings: Kiosk page.', 'coop_admin'),
  ('manage_coop_class_checkin_pin', 'Manage Settings: Class Check-In PIN', 'Manage the Co-op Admin Settings: Class Check-In PIN page.', 'coop_admin'),
  ('manage_coop_procedures', 'Manage Settings: Co-op Class Procedures', 'Manage the Co-op Admin Settings: Co-op Class Procedures page.', 'coop_admin'),
  ('manage_coop_semesters', 'Manage Settings: Semesters', 'Manage the Co-op Admin Settings: Semesters page.', 'coop_admin')
on conflict (key) do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'manage_members'
join permissions n on n.key = 'view_members_delete_requests'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'manage_members'
join permissions n on n.key = 'view_members_delete_requests'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'view_accounting_adjustments'
join permissions n on n.key = 'view_accounting_refunds'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'view_accounting_adjustments'
join permissions n on n.key = 'view_accounting_refunds'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'manage_publications'
join permissions n on n.key = 'view_admin_yearbook'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'manage_publications'
join permissions n on n.key = 'view_admin_yearbook'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'view_support_requests'
join permissions n on n.key = 'view_support_contact_messages'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'view_support_requests'
join permissions n on n.key = 'view_support_contact_messages'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'view_family_school_diplomas_main_admin'
join permissions n on n.key = 'view_family_school_certificates_main_admin'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'view_family_school_diplomas_main_admin'
join permissions n on n.key = 'view_family_school_certificates_main_admin'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'manage_website'
join permissions n on n.key = 'manage_pricing'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'manage_website'
join permissions n on n.key = 'manage_pricing'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'manage_communications'
join permissions n on n.key = 'manage_notification_settings'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'manage_communications'
join permissions n on n.key = 'manage_notification_settings'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'view_fsm_diplomas'
join permissions n on n.key = 'view_fsm_certificates'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'view_fsm_diplomas'
join permissions n on n.key = 'view_fsm_certificates'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'view_parent_photos'
join permissions n on n.key = 'view_parent_yearbook'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'view_parent_photos'
join permissions n on n.key = 'view_parent_yearbook'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'view_teacher_photos'
join permissions n on n.key = 'view_teacher_yearbook'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'view_teacher_photos'
join permissions n on n.key = 'view_teacher_yearbook'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select rp.role_id, n.id from role_permissions rp
join permissions o on o.id = rp.permission_id and o.key = 'view_student_photos'
join permissions n on n.key = 'view_student_yearbook'
on conflict (role_id, permission_id) do nothing;
insert into admin_position_permissions (admin_position_id, permission_id)
select app.admin_position_id, n.id from admin_position_permissions app
join permissions o on o.id = app.permission_id and o.key = 'view_student_photos'
join permissions n on n.key = 'view_student_yearbook'
on conflict do nothing;

insert into role_permissions (role_id, permission_id)
select r.id, p.id from roles r join permissions p on p.portal = 'coop_admin'
where r.key in ('coop_admin', 'main_admin')
on conflict (role_id, permission_id) do nothing;
