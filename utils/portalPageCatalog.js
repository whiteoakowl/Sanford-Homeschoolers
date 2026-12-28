// Single source of truth for the portal platform's "which page/subpage
// can this portal view" catalog - a real request: "permission to view
// each of these pages and subpages... this list [on Admins] should
// include all pages and subpages across the website, sectioned by
// portal for easy finding." Drives:
//  - views/main-admin-roles.ejs (the Portal Permissions screen) - each
//    role's own dialog is scoped to ONLY that role's own page catalog
//    (sectionsForRole below).
//  - views/main-admin-admins.ejs (each admin position's own edit
//    dialog) - the FULL combined catalog (adminCatalogSections below),
//    Co-op Admin excluded (see this repo's own scoping notes - it runs
//    on a completely separate legacy login, not this permission model).
//  - views/partials/portal-nav.ejs's own nav filtering, which imports
//    the flat per-portal key sets below rather than re-deriving them.
//
// Every key here must also exist as a row in the `permissions` table -
// see db/bootstrapPg.js's own PORTAL_PERMISSIONS (fresh installs) and
// supabase/migrations/20261226010000_portal_page_permissions.sql (an
// already-deployed database) - both lists are hand-kept in sync with
// this one; nothing here inserts/reads the database itself.
//
// A page entry with `key: null` is a pure grouping label (e.g. Parent
// Portal's "Co-op Classes," whose own bare URL is identical to its
// first subpage's own URL, so there's nothing distinct for a top-level
// checkbox to mean) - rendered as a plain nested heading, never its own
// checkbox. Every other entry's `key` is a real, enforced permission -
// see middleware/portalAuth.js's requirePortalPermission/
// requireAnyPortalPermission and each route file's own guard.
//
// Main Admin's own page list deliberately reuses its EXISTING manage_*
// permission keys (byte-for-byte unchanged - every main-admin-*.js/
// admin-*.js route file already calls requirePortalPermission with
// these exact names) as each page's own top-level key; only the
// subpages (tabs that previously had no permission of their own at all)
// are new keys.
const MAIN_ADMIN_PAGES = [
  { key: 'manage_members', label: 'Members', subpages: [
    { key: 'view_members_approvals', label: 'Membership Requests' },
    { key: 'view_members_archive', label: 'Archive' },
    { key: 'view_members_locked', label: 'Locked' },
    { key: 'view_members_delete_requests', label: 'Member Delete Requests' },
    { key: 'view_members_renewal', label: 'Membership Renewal' },
    { key: 'view_members_settings', label: 'Settings' },
  ] },
  { key: 'manage_finances', label: 'Accounting', subpages: [
    { key: 'view_accounting_categories', label: 'Category/Fiscal Year' },
    { key: 'view_accounting_invoices', label: 'Invoices' },
    { key: 'view_accounting_payments', label: 'Payments' },
    { key: 'view_accounting_adjustments', label: 'Adjustments' },
    { key: 'view_accounting_refunds', label: 'Pending Refunds' },
    { key: 'view_accounting_reports', label: 'Reports' },
    { key: 'view_accounting_transactions', label: 'Transactions' },
    { key: 'view_accounting_receipts', label: 'Receipts' },
    { key: 'view_accounting_logs', label: 'Logs' },
    { key: 'view_accounting_settings', label: 'Settings' },
  ] },
  // Newsletter is nested here, not a separate top-level page, because
  // that's genuinely where the real nav puts it - views/partials/portal-
  // nav.ejs's own MAIN_ADMIN_NAV_LINKS lists it as this same
  // "Communication" group's 4th subpage, not a standing sidebar tab of
  // its own (a real drift this catalog's own task-4 audit caught and
  // fixed - it used to sit here as a sibling top-level entry instead).
  { key: 'send_announcements', label: 'Communication', subpages: [
    { key: 'view_announcements_email', label: 'Email' },
    { key: 'view_announcements_text', label: 'Text' },
    { key: 'manage_communications', label: 'Newsletter' },
  ] },
  { key: 'manage_events', label: 'Events', subpages: [
    { key: 'view_events_drafts', label: 'Drafts' },
    { key: 'view_events_requests', label: 'Requests' },
    { key: 'view_events_attendance', label: 'Event Attendance' },
    { key: 'view_events_registrationlog', label: 'Event Registration Log' },
    { key: 'view_events_settings', label: 'Settings' },
    { key: 'register_guests', label: 'Register Guests' },
  ] },
  { key: 'manage_forum', label: 'Chat', subpages: [
    { key: 'view_forums_rooms', label: 'Chat Rooms' },
    { key: 'view_forums_archive', label: 'Archive' },
  ] },
  { key: 'manage_volunteers', label: 'Volunteers', subpages: [
    { key: 'view_volunteers_signup_lists', label: 'Sign-Up Lists' },
    { key: 'view_volunteers_lists', label: 'Volunteer Lists' },
  ] },
  { key: 'manage_name_tags', label: 'Name Tags', subpages: [
    { key: 'view_name_tags_print', label: 'Print' },
    { key: 'view_name_tags_requests', label: 'Requests' },
  ] },
  // Photos, Publications, and Fun's own "Nature News" subpage already
  // share this one key today (admin-photos.js/admin-publications.js/
  // admin-nature-news.js all gate with manage_publications) - a
  // pre-existing coupling this pass doesn't change, just labels clearly
  // rather than listing the same checkbox three separate times.
  { key: 'manage_publications', label: 'Publications & Photos', subpages: [
    { key: 'view_admin_yearbook', label: 'Yearbook' },
    { key: 'view_photos_submissions', label: 'Photo Submissions' },
    { key: 'view_admin_photos_archive', label: 'Photos Archive' },
  ] },
  { key: 'manage_resources', label: 'Resource Links', subpages: [
    { key: 'view_resource_links_approvals', label: 'Approvals' },
  ] },
  // Business Directory and Member Directory already share this one key
  // today (admin-directory.js/admin-member-directory.js both gate with
  // manage_directory) - same pre-existing-coupling reasoning as Photos/
  // Publications above.
  { key: 'manage_directory', label: 'Business & Member Directory', subpages: [
    { key: 'view_directory_requests', label: 'Requests' },
    { key: 'view_directory_archive', label: 'Archive' },
  ] },
  { key: 'manage_classifieds', label: 'Classifieds', subpages: [
    { key: 'view_classifieds_requests', label: 'Requests' },
    { key: 'view_classifieds_archive', label: 'Archive' },
  ] },
  { key: 'manage_store', label: 'Shop', subpages: [
    { key: 'view_store_orders', label: 'Orders' },
    { key: 'view_store_archived', label: 'Archived' },
    { key: 'view_store_analytics', label: 'Analytics' },
    { key: 'view_store_settings', label: 'Settings' },
  ] },
  { key: 'manage_forms', label: 'Custom Forms' },
  { key: 'manage_babysitters', label: 'Babysitters', subpages: [
    { key: 'view_babysitters_approvals', label: 'Approvals' },
    { key: 'view_babysitters_settings', label: 'Settings' },
  ] },
  { key: 'manage_annual_calendar', label: 'Annual Calendar' },
  // routes/main-admin-support.js - Website Feedback is the tab's own
  // first subpage, so it shares the top-level key (same as Members).
  { key: 'manage_support', label: 'Support', subpages: [
    { key: 'view_support_requests', label: 'Support Requests' },
    { key: 'view_support_contact_messages', label: 'Contact Messages' },
    { key: 'view_support_family_help', label: 'Family Help Requests' },
  ] },
  // Had no permission key at all before this pass (routes/main-admin-
  // family-school.js only ever checked requirePortal('main_admin')) -
  // both of these are genuinely new.
  { key: 'view_family_school_main_admin', label: 'Family School Management', subpages: [
    { key: 'view_family_school_diplomas_main_admin', label: 'Diplomas' },
    { key: 'view_family_school_certificates_main_admin', label: 'Rewards Certificates' },
  ] },
  { key: 'manage_training', label: 'Training' },
  // Settings hub cards - a real request: "Main admin portal, settings,
  // admins... editing roles and permissions. Make sure this is updated
  // with all of the features on the site." Pricing and Text/Email
  // Notifications got their own keys (split from manage_website/
  // manage_communications, every existing grant copied over - see
  // db/bootstrapPg.js's splitFrom).
  { key: 'manage_website', label: 'Edit Website Pages & FAQ', subpages: [
    { key: 'manage_website_settings', label: 'Website Settings & Admin Login' },
    { key: 'manage_social_links', label: 'Social Media' },
  ] },
  { key: 'manage_pricing', label: 'Membership Pricing' },
  { key: 'manage_notification_settings', label: 'Text/Email Notifications', subpages: [
    { key: 'view_email_setup', label: 'Email Setup' },
    { key: 'view_setup_check', label: 'Setup Check' },
  ] },
  { key: 'manage_documents', label: 'Documents' },
  { key: 'manage_booklets', label: 'Flyers/Booklets' },
  { key: 'manage_sections', label: 'Sections' },
  { key: 'view_audit_log', label: 'Audit Log' },
  { key: 'manage_users', label: 'Admins & Users' },
  { key: 'manage_roles', label: 'Portal Permissions (Roles)' },
  // manage_classes/manage_registrations (two of the original 26
  // permission keys) are deliberately left out of this catalog - a real
  // task-4 audit against views/partials/portal-nav.ejs found neither one
  // corresponds to any current Main Admin nav entry, Settings hub card,
  // or requirePortalPermission(...) call site anywhere in routes/*.js
  // (there is no main-admin-classes.js/main-admin-registrations.js at
  // all) - stale rows with nothing left for a checkbox here to actually
  // control. The permission rows themselves are untouched (removing a
  // page from this catalog only hides its checkbox, never deletes the
  // underlying permissions table row or anything already granted on it).
  // Nature News's own bare page reuses manage_publications (see
  // Publications & Photos above) - only its 5 sibling subpages
  // (routes/main-admin-fun.js) ever lacked a permission of their own.
  { key: null, label: 'Fun', subpages: [
    { key: 'manage_publications', label: 'Nature News' },
    { key: 'view_fun_student_reading_challenge', label: 'Student Reading Challenge' },
    { key: 'view_fun_parent_reading_challenge', label: 'Parent Reading Challenge' },
    { key: 'view_fun_games', label: 'Games' },
    { key: 'view_fun_vocabulary_game', label: 'Vocabulary Game' },
    { key: 'view_fun_pets', label: 'Pets' },
  ] },
];

// Co-op Admin portal - one key per top-level tab in views/partials/
// admin-nav.ejs. A real request: "Each roles and permissions setting
// should be about the admin having access to change those settings. It
// should be about managing main admin and co-op admin portal." Enforced
// by middleware/coopAdminPermissions.js (URL prefix -> key); the
// coop_admin role is granted every one by default (db/bootstrapPg.js's
// DEFAULT_GRANT_PORTALS_BY_ROLE), so this is additive.
const COOP_ADMIN_PAGES = [
  { key: 'manage_coop_attendance', label: 'Attendance', match: [{ path: '/admin/rosters' }, { path: '/admin/roster' }], subpages: [
    { key: 'manage_coop_attendance_class_rosters', label: 'Class Rosters', match: [{ path: '/admin/rosters', tab: 'classes' }] },
    { key: 'manage_coop_attendance_playground', label: 'Playground Roster', match: [{ path: '/admin/rosters', tab: 'playground' }] },
    { key: 'manage_coop_attendance_guests', label: 'Guests', match: [{ path: '/admin/rosters', tab: 'guests' }] },
  ] },
  { key: 'manage_coop_floaters', label: 'Floater Assignments', match: [{ path: '/admin/volunteers' }], subpages: [
    { key: 'manage_coop_floater_teams', label: 'Floater Teams', match: [{ pattern: '^/admin/volunteers/[^/]+/teams(/|$)' }] },
    { key: 'manage_coop_floater_risk', label: 'Class Cancellation Risk', match: [{ pattern: '^/admin/volunteers/[^/]+/risk(/|$)' }] },
  ] },
  { key: 'manage_coop_setup', label: 'Setup/Cleanup', match: [{ path: '/admin/setup' }], subpages: [
    { key: 'manage_coop_setup_teams', label: 'Setup/Cleanup Teams', match: [{ pattern: '^/admin/setup/[^/]+/manage(/|$)' }] },
    { key: 'manage_coop_setup_tasks', label: 'Task List', match: [{ pattern: '^/admin/setup/[^/]+/tasks(/|$)' }] },
  ] },
  { key: 'manage_coop_classes', label: 'Classes', match: [{ path: '/admin/schedule' }, { path: '/admin/class-schedule' }, { path: '/admin/class-registrations' }, { path: '/admin/schedule-changes' }, { path: '/admin/coop-withdraw' }], subpages: [
    { key: 'manage_coop_class_registration_log', label: 'Class Registration Log', match: [{ path: '/admin/schedule', tab: 'classregistrationlog' }] },
    { key: 'manage_coop_staff_registration_log', label: 'Teacher/Assistant Registration Log', match: [{ path: '/admin/schedule', tab: 'staffregistrationlog' }] },
    { key: 'manage_coop_member_schedules', label: 'Member Schedules', match: [{ path: '/admin/schedule', tab: 'members' }] },
    { key: 'manage_coop_schedule_changes', label: 'Schedule Change Requests', match: [{ path: '/admin/schedule-changes' }] },
    { key: 'manage_coop_withdraw', label: 'Co-op Withdraw', match: [{ path: '/admin/coop-withdraw' }] },
    { key: 'manage_coop_class_settings', label: 'Settings', match: [{ path: '/admin/schedule', tab: 'settings' }] },
  ] },
  { key: 'manage_coop_teachers', label: 'Teachers/Assistants', match: [{ path: '/admin/teachers' }, { path: '/admin/lesson-plans' }], subpages: [
    { key: 'manage_coop_instructor_profiles', label: 'Instructor Profiles', match: [{ path: '/admin/teachers/instructor-profiles' }] },
    { key: 'manage_coop_teacher_interest', label: 'Teacher Interest Form', match: [{ path: '/admin/teachers/interest-form' }] },
    { key: 'manage_coop_lesson_plans', label: 'Lesson Plans', match: [{ path: '/admin/lesson-plans' }] },
    { key: 'manage_coop_lesson_plan_approval', label: 'Lesson Plan Approval', match: [{ path: '/admin/lesson-plans/approval' }] },
  ] },
  // A real request: "Co-op admin portal, add a tab called co-op
  // accounting. Move class fees subpage under this tab, move teacher
  // reimbursement subpage under this tab. Add a subpage for co-op
  // enrollment fees." Class Fees and Teacher Reimbursements keep their
  // own URLs and permission keys.
  { key: 'manage_coop_accounting', label: 'Co-op Accounting', match: [{ path: '/admin/coop-accounting' }], subpages: [
    { key: 'manage_coop_enrollment_fees', label: 'Co-op Enrollment Fees', match: [{ path: '/admin/coop-accounting/enrollment-fees' }] },
    { key: 'manage_coop_class_fees', label: 'Class Supply Fees', match: [{ path: '/admin/teachers/class-fees' }] },
    { key: 'manage_coop_teacher_reimbursements', label: 'Teacher Reimbursements', match: [{ path: '/admin/teachers/reimbursements' }] },
  ] },
  { key: 'manage_coop_logs', label: 'Logs', match: [{ path: '/admin/logs' }], subpages: [
    { key: 'manage_coop_log_checkinout', label: 'Co-op Check-In/Out Log', match: [{ path: '/admin/logs', tab: 'checkinout' }] },
    { key: 'manage_coop_log_classcheckinout', label: 'Class Check-In/Out Log', match: [{ path: '/admin/logs', tab: 'classcheckinout' }] },
    { key: 'manage_coop_log_nametag', label: 'Name Tag Requests', match: [{ path: '/admin/logs', tab: 'nametag' }] },
    { key: 'manage_coop_log_classrisk', label: 'Class Cancellation Risk', match: [{ path: '/admin/logs', tab: 'classrisk' }] },
    { key: 'manage_coop_log_substitutes', label: 'Substitutes Needed', match: [{ path: '/admin/logs', tab: 'substitutes' }] },
    { key: 'manage_coop_log_allergies', label: 'Allergies/Medical', match: [{ path: '/admin/logs', tab: 'allergies' }] },
    { key: 'manage_coop_log_classregistration', label: 'Class Registration', match: [{ path: '/admin/logs', tab: 'classregistration' }] },
    { key: 'manage_coop_log_missedduty', label: 'Missed Duty / No-Show', match: [{ path: '/admin/logs', tab: 'missedduty' }] },
  ] },
  { key: 'manage_coop_training', label: 'Training', match: [{ path: '/admin/training' }] },
  { key: 'manage_coop_members', label: 'Members', match: [{ path: '/admin/members' }] },
  { key: 'manage_coop_library', label: 'Library', match: [{ path: '/admin/library' }], subpages: [
    { key: 'manage_coop_library_checkout', label: 'Check Out', match: [{ path: '/admin/library', tab: 'checkout' }] },
    { key: 'manage_coop_library_log', label: 'Library Log', match: [{ path: '/admin/library', tab: 'members' }] },
    { key: 'manage_coop_library_catalog', label: 'Catalog', match: [{ path: '/admin/library', tab: 'titles' }] },
  ] },
  { key: 'manage_coop_documents', label: 'Documents', match: [{ path: '/admin/documents' }] },
  { key: 'manage_coop_design', label: 'Design/Print', match: [{ path: '/admin/design' }, { path: '/admin/name-tag' }], subpages: [
    { key: 'manage_coop_design_print', label: 'Print', match: [{ path: '/admin/design', tab: 'print' }] },
    { key: 'manage_coop_design_requests', label: 'Requests', match: [{ path: '/admin/design', tab: 'requests' }] },
  ] },
  { key: 'manage_coop_booklets', label: 'Flyers/Booklets', match: [{ path: '/admin/booklets' }] },
  { key: 'manage_coop_communication', label: 'Communication', match: [{ path: '/admin/announcements' }], subpages: [
    { key: 'manage_coop_communication_text', label: 'Text', match: [{ path: '/admin/announcements/text' }] },
    { key: 'manage_coop_communication_email', label: 'Email', match: [{ path: '/admin/announcements/email' }] },
  ] },
  { key: 'manage_coop_orientation', label: 'Orientation', match: [{ path: '/admin/orientation' }], subpages: [
    { key: 'manage_coop_tour_checkin', label: 'Tour Check-In', match: [{ path: '/admin/orientation/tour-checkin' }] },
    { key: 'manage_coop_open_house_checkin', label: 'Open House Check-In', match: [{ path: '/admin/orientation/orientation-checkin' }] },
  ] },
  { key: 'manage_coop_settings', label: 'Settings', match: [{ path: '/admin/settings' }], subpages: [
    { key: 'manage_coop_kiosk', label: 'Kiosk', match: [{ path: '/admin/settings', tab: 'kiosk' }, { path: '/admin/settings/kiosk-semester' }] },
    { key: 'manage_coop_class_checkin_pin', label: 'Class Check-In PIN', match: [{ path: '/admin/settings', tab: 'classcheckin' }, { path: '/admin/settings/class-checkin-pin' }] },
    { key: 'manage_coop_procedures', label: 'Co-op Class Procedures', match: [{ path: '/admin/settings', tab: 'procedures' }, { path: '/admin/settings/procedures' }] },
    { key: 'manage_coop_semesters', label: 'Semesters', match: [{ path: '/admin/settings', tab: 'semesters' }] },
    { key: 'manage_coop_student_rules', label: 'Student Rules & Policies', match: [{ path: '/admin/settings', tab: 'studentrules' }, { pattern: '^/admin/settings/student-rules(/|$)' }] },
    { key: 'manage_coop_quick_links', label: 'Quick Links', match: [{ path: '/admin/settings', tab: 'quicklinks' }] },
    { key: 'manage_coop_install_app', label: 'Install App', match: [{ path: '/admin/settings', tab: 'install' }] },
    { key: 'manage_coop_website_settings', label: 'Website Settings', match: [{ path: '/admin/settings/website-settings' }] },
  ] },
];

// Which Co-op Admin permission keys a URL needs: the page's own key plus
// the most specific matching subpage's key (if any). A rule matches a
// path segment-wise (`/admin/schedule` never matches
// `/admin/schedule-changes`), or by `pattern` (regex), and a `tab` rule
// also needs ?tab= to equal it. Used by middleware/coopAdminPermissions.js
// (enforcement) and views/partials/admin-nav.ejs (hiding links).
// Security (ACC-014/ACC-015): the older Name Tag page (prints allergy
// notes), the roster CSV export (/admin/roster/...) and class
// registration cancel live at their own addresses, so each is listed with
// the page it belongs to above - without that, any Co-op Admin could open
// them whatever their position allowed. test/coop-admin-page-coverage.test.js
// checks no Co-op Admin address is left off this list.
function ruleMatches(rule, pathname, tab) {
  if (rule.tab && rule.tab !== tab) return false;
  if (rule.pattern) return new RegExp(rule.pattern).test(pathname);
  return pathname === rule.path || pathname.startsWith(rule.path + '/');
}
function ruleSpecificity(rule) {
  return (rule.pattern || rule.path || '').length + (rule.tab ? 1000 : 0);
}
function coopAdminKeysForUrl(url) {
  const [rawPath, query = ''] = String(url || '').split('?');
  const pathname = rawPath.replace(/\/+$/, '') || '/';
  const tab = new URLSearchParams(query).get('tab') || '';
  let best = null;
  for (const page of COOP_ADMIN_PAGES) {
    for (const rule of page.match) {
      if (!ruleMatches(rule, pathname, tab)) continue;
      const score = ruleSpecificity(rule);
      if (!best || score > best.score) best = { score, keys: [page.key] };
    }
    for (const sp of page.subpages || []) {
      for (const rule of sp.match) {
        if (!ruleMatches(rule, pathname, tab)) continue;
        const score = ruleSpecificity(rule);
        // >= : a subpage rule as specific as its page's own wins.
        if (!best || score >= best.score) best = { score, keys: [page.key, sp.key] };
      }
    }
  }
  return best ? best.keys : [];
}

// Parent Portal's own page catalog - see views/partials/portal-nav.ejs's
// PARENT_NAV_LINKS, the exact source this list mirrors (Home excluded -
// a portal's own Home/dashboard is always reachable, never gated, so a
// locked-out admin can still navigate; same for every other portal
// below).
const PARENT_PAGES = [
  { key: 'view_parent_events', label: 'Events' },
  { key: null, label: 'Co-op Classes', subpages: [
    { key: 'view_parent_classes', label: 'Class Registration' },
    { key: 'view_parent_classroom_dashboard', label: 'Classroom Dashboard' },
    { key: 'view_parent_name_tag_form', label: 'Name Tag Form' },
    { key: 'view_parent_absence_form', label: 'Absence/Late Form' },
    { key: 'view_parent_handbook', label: 'Policy Handbook' },
  ] },
  { key: 'view_parent_chat', label: 'Chat' },
  { key: 'view_parent_training', label: 'Training' },
  { key: 'view_parent_directory', label: 'Business Directory' },
  { key: 'view_parent_classifieds', label: 'Classifieds' },
  { key: 'view_parent_resources', label: 'Resources' },
  { key: 'view_parent_annual_calendar', label: 'Annual Calendar' },
  { key: 'view_parent_documents', label: 'Documents' },
  { key: 'view_parent_store', label: 'Store' },
  { key: 'view_parent_photos', label: 'Photos/Yearbook', subpages: [
    { key: 'view_parent_yearbook', label: 'Yearbook' },
  ] },
  { key: 'view_parent_name_tags', label: 'Name Tags' },
  { key: 'view_parent_babysitters', label: 'Babysitters' },
  { key: 'view_parent_library', label: 'Library' },
  { key: 'view_parent_reading', label: 'Reading Challenge' },
  { key: 'view_parent_accounting', label: 'Accounting' },
];

// Family School Management - its own portal card for the same 'parent'
// role (routes/portal-auth.js's expandPortalRoles) - see
// FAMILY_SCHOOL_NAV_LINKS.
const FAMILY_SCHOOL_PAGES = [
  { key: 'view_fsm_classes', label: 'Family Classes' },
  { key: 'view_fsm_grades', label: 'Family Grades' },
  { key: 'view_fsm_attendance', label: 'Family Attendance' },
  { key: 'view_fsm_journal', label: 'Daily Learning Log' },
  { key: 'view_fsm_volunteer_hours', label: 'Volunteer Hours' },
  { key: 'view_fsm_annual_planner', label: 'Annual Planner' },
  { key: 'view_fsm_weekly_planner', label: 'Weekly Planner' },
  { key: 'view_fsm_transcripts', label: 'Transcripts' },
  { key: 'view_fsm_diplomas', label: 'Diplomas' },
  { key: 'view_fsm_certificates', label: 'Rewards Certificates' },
  { key: 'view_fsm_portfolio', label: 'Portfolio' },
];

// Co-op Teacher Portal - see TEACHER_NAV_LINKS.
const TEACHER_PAGES = [
  { key: 'view_teacher_attendance', label: 'Attendance' },
  { key: 'view_teacher_classes', label: 'Class Schedule' },
  { key: 'view_teacher_training', label: 'Training' },
  { key: 'view_teacher_assignments', label: 'Assignments' },
  { key: 'view_teacher_chat', label: 'Chat' },
  { key: 'view_teacher_photos', label: 'Photos/Yearbook', subpages: [
    { key: 'view_teacher_yearbook', label: 'Yearbook' },
  ] },
  { key: 'view_teacher_instructor_profile', label: 'Instructor Profile' },
  { key: 'view_teacher_reimbursements', label: 'Reimbursements' },
];

// Student Portal - see STUDENT_NAV_LINKS. Chat is listed once, nested
// under Classroom Dashboard (same URL/key the standalone Chat tab also
// points at - listing the same permission's checkbox twice in one
// dialog would let the two get out of sync until the next page load, so
// this catalog lists every key exactly once).
const STUDENT_PAGES = [
  { key: null, label: 'Events', subpages: [
    { key: 'view_student_events', label: 'Calendar' },
    { key: 'view_student_event_registrations', label: 'My Event Registrations' },
  ] },
  { key: null, label: 'Co-op Classes', subpages: [
    { key: 'view_student_classes', label: 'Co-op Information & Class Schedule' },
    { key: 'view_student_classes_dashboard', label: 'Classroom Dashboard & Homeschool Classes' },
    { key: 'view_student_attendance', label: 'Co-op & Homeschool Attendance' },
    { key: 'view_student_grades', label: 'Co-op & Homeschool Grades' },
  ] },
  { key: null, label: 'Homeschool Classes', subpages: [
    { key: 'view_student_weekly_planner', label: 'Weekly Planner' },
    { key: 'view_student_volunteer_hours', label: 'Volunteer Hours' },
    { key: 'view_student_portfolio', label: 'Portfolio' },
    { key: 'view_student_transcript', label: 'Transcripts' },
  ] },
  { key: 'view_student_chat', label: 'Chat' },
  { key: 'view_student_resources', label: 'Resources' },
  { key: 'view_student_photos', label: 'Photos/Yearbook', subpages: [
    { key: 'view_student_yearbook', label: 'Yearbook' },
  ] },
  { key: 'view_student_babysitter_profile', label: 'Babysitter Profile' },
];

// Student Portal's own 2nd section, "Activities" - see
// STUDENT_ACTIVITY_LINKS.
const STUDENT_ACTIVITY_PAGES = [
  { key: 'view_student_games', label: 'Games' },
  { key: 'view_student_pets', label: 'Pet' },
  { key: 'view_student_reading', label: 'Reading Challenge' },
  { key: 'view_student_achievements', label: 'Achievements' },
  { key: 'view_student_leaderboard', label: 'Leaderboard' },
  { key: 'view_student_nature_news', label: 'Nature News' },
  { key: 'view_student_vocabulary', label: 'Vocabulary' },
];

// views/main-admin-roles.ejs - each role's dialog scoped to only its own
// portal(s). main_admin and coop_admin are never looked up here (both
// keep their own no-dialog treatment in the view itself).
//
// A real request: "Family school management is its own portal." It has
// no DB role of its own (routes/portal-auth.js's own expandPortalRoles -
// a 2nd Portal Switcher card for the SAME 'parent' role, not a 2nd role),
// but it IS its own portal everywhere else in the app (its own card, own
// URL prefix, own nav shell, own settings hub) - this screen now splices
// in a matching synthetic 2nd card the same way, rather than folding its
// pages into Parent's own dialog as a 2nd section (what this used to do,
// and the very thing that real request was complaining about). Parent's
// own sectionsForRole result is now Parent Portal pages ONLY -
// familySchoolSections() below is its own separate catalog, with its own
// separate dialog/form in the view, saved with its own `scope` (see
// routes/main-admin.js's own POST /roles/:id/permissions) so submitting
// one of this pair's two forms never wipes out the other's grants, even
// though both write to the exact same underlying 'parent' role.
function sectionsForRole(roleKey) {
  if (roleKey === 'parent') {
    return [{ title: 'Parent Portal', pages: PARENT_PAGES }];
  }
  if (roleKey === 'student') {
    return [
      { title: 'Student Portal', pages: STUDENT_PAGES },
      { title: 'Activities', pages: STUDENT_ACTIVITY_PAGES },
    ];
  }
  if (roleKey === 'teacher') {
    return [{ title: 'Co-op Teacher Portal', pages: TEACHER_PAGES }];
  }
  return [];
}

// views/main-admin-roles.ejs's own synthetic Family School Management
// card - see sectionsForRole's own comment above.
function familySchoolSections() {
  return [{ title: 'Family School Management', pages: FAMILY_SCHOOL_PAGES }];
}

// views/main-admin-admins.ejs - admin positions only ever get the two
// ADMIN portals. A real request: "There shouldn't be parent portal roles
// and permissions under the admin settings. Members automatically have
// access to their parent portal pages" - member portal pages stay on
// Portal Permissions (each role's own dialog), never here.
function adminCatalogSections() {
  return [
    { title: 'Main Admin Portal', pages: MAIN_ADMIN_PAGES },
    { title: 'Co-op Admin Portal', pages: COOP_ADMIN_PAGES },
  ];
}

// Flattens a sections array (page + every one of its own subpages, same
// shape buildSections walks) down to just the real permission keys in
// it - used by routes/main-admin.js's own POST /roles/:id/permissions to
// scope a save to exactly one dialog's own catalog, so saving Parent's
// own dialog can never touch Family School Management's own grants (or
// vice versa) even though they're the same underlying role.
function permissionKeysInSections(sections) {
  const keys = [];
  function walk(entry) {
    if (entry.key) keys.push(entry.key);
    (entry.subpages || []).forEach(walk);
  }
  sections.forEach((section) => section.pages.forEach(walk));
  return keys;
}

// Shared by both main-admin-roles.ejs's and main-admin-admins.ejs's own
// route handlers (routes/main-admin.js) - joins this catalog's plain
// {key,label} data against the real `permissions` table rows (for each
// one's own id/description) and whichever grant set the caller is
// rendering (a role's role_permissions, or one admin position's own
// admin_position_permissions), so the view itself only ever renders
// {label, permId, description, checked} - never touches the catalog or
// the database directly. A page/subpage whose key doesn't exist in
// permissionByKey yet (the seeding migration hasn't run) is skipped
// rather than rendered with a broken checkbox.
// `options.manageWording` (Admins screen only): each row reads "Manage
// <page>" / "Manage <page>: <subpage>" instead of the permission's own
// stored "View the ... page" description - a real request: "A lot of
// the roles and permissions under admin say view. Each ... setting
// should be about the admin having access to change those settings."
function buildSections(sections, permissionByKey, isChecked, options = {}) {
  function buildItem(entry, parent) {
    const perm = entry.key ? permissionByKey.get(entry.key) : null;
    if (entry.key && !perm) return null;
    const subpages = (entry.subpages || []).map((sp) => buildItem(sp, entry)).filter(Boolean);
    // Each page gets its own titled subsection on the Admins screen (see
    // pageTitle below), so a subpage row doesn't repeat its page's name.
    const manageText = 'Manage ' + entry.label;
    return {
      pageTitle: parent ? null : entry.label,
      label: options.manageWording ? manageText : entry.label,
      permId: perm ? perm.id : null,
      description: options.manageWording ? manageText : perm ? perm.description : '',
      checked: perm ? isChecked(perm.id) : false,
      subpages,
    };
  }
  return sections
    .map((section) => ({ title: section.title, pageHeadings: !!options.manageWording, items: section.pages.map((entry) => buildItem(entry, null)).filter(Boolean) }))
    .filter((section) => section.items.length > 0);
}

module.exports = {
  MAIN_ADMIN_PAGES,
  COOP_ADMIN_PAGES,
  coopAdminKeysForUrl,
  PARENT_PAGES,
  FAMILY_SCHOOL_PAGES,
  TEACHER_PAGES,
  STUDENT_PAGES,
  STUDENT_ACTIVITY_PAGES,
  sectionsForRole,
  familySchoolSections,
  adminCatalogSections,
  buildSections,
  permissionKeysInSections,
};
