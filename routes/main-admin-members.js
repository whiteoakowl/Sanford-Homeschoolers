// Member/family roster management, natively inside the Main Admin Portal
// - a real request: "member list ... should be manageable on main admin
// portal", not just linked out to the Co-op Admin Portal's existing
// /admin/members (a separate login, routes/admin-members.js, entirely
// unaffected by this file). Deliberately reuses the exact same data-layer
// helpers that page already uses (utils/members.js, utils/pagination.js,
// utils/dates.js, utils/classSchedule.js's GRADE_LEVELS) so member-record
// correctness (family grouping, primary-parent uniqueness, member-code
// generation, active/archived filtering) can't drift between the two -
// only the route wiring, auth gate, and view are new.
//
// A real later request: "Membership forms on the co-op admin page
// should be the same as the main admin member profiles." The Add/Edit
// Member form here now shares views/partials/member-form-fields.ejs
// with routes/admin-members.js's own edit page (photo upload, Setup
// Team checklist, and - Main-Admin-only - the Admin Positions checklist
// included), rather than the separate, scoped-down markup this file
// used to render on its own. Printable name-tag/schedule-card generation
// still stay Co-op-Admin-only (print/file-heavy features tied to the
// physical badge system, not membership data itself). CSV export and
// Excel bulk import live here too - a real request: "add member button,
// edit permissions button, edit, import, export buttons should be under
// the member tab" - sharing utils/memberImport.js's logic with
// routes/admin-members.js's own identical feature rather than a second,
// drifting copy.
const express = require('express');
const router = express.Router();
const multer = require('../utils/stagedMulter');
const db = require('../db');
const bcrypt = require('bcryptjs');
const payments = require('../utils/payments');
const { primaryParentForBilling } = require('../utils/members');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { formatDateLabel, formatDateNumeric, formatTime, ageFromBirthday, isChildAge, isValidISODate } = require('../utils/dates');
const { GRADE_LEVELS, CLASS_DAY_LABELS_FULL } = require('../utils/classSchedule');
const { paginate, parsePage, parsePageSize, DEFAULT_PAGE_SIZE, memberFamilyGroupKey } = require('../utils/pagination');
const { spreadsheetFileFilter, documentFileFilter, DOCUMENT_MIME_BY_EXT, imageFileFilter } = require('../utils/uploads');
const { createStorageClient, uploadFile, deleteFile, generateKey } = require('../utils/storage');
const { saveUpload, urlForUpload } = require('../utils/uploadBackend');
const { notify } = require('../utils/notifications');
const smsProvider = require('../utils/smsProvider');
const path = require('path');
const fs = require('fs');
const { savePhotoFile, deletePhotoFile } = require('../utils/memberPhoto');
const { allSetupTeams } = require('../utils/setup');
const { canManageAdminPositions } = require('../utils/adminPositionGuard');
const { listAdminPositions, adminPositionIdsForMember, syncMemberAdminPositions } = require('../utils/adminPositions');
const { buildTemplateWorkbook, readRowsFromFile, sendCsv, toCsvRow } = require('../utils/spreadsheet');
const { renderViewToPdf } = require('../utils/pdfRender');

function sendPdf(res, filename, pdfBuffer) {
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(pdfBuffer);
}
const memberImport = require('../utils/memberImport');
const familyImport = require('../utils/familyImport');
const {
  familyOf,
  allFamilies,
  setMemberFamily,
  setPrimaryParent,
  membersWithDetails,
  byLastName,
  avatarColorFor,
} = require('../utils/members');
const { scheduleMembers, memberScheduleTables } = require('../utils/schedule');
const { sendMemberSchedules, sortFamilyForPrint } = require('../utils/memberScheduleOutput');
const { portalStatusForMembers, sectionIdsForMembers, setMemberRoles, addMemberRoles } = require('../utils/portalPermissions');
const { setFamilySections, addFamilySections } = require('../utils/sections');
const { clearVolunteerMembershipIfNotParent } = require('../utils/volunteers');
const memberFiltersLib = require('../utils/memberFilters');
const { hashPassword, findAccountByEmail, ensurePortalAccountForMember, loginEmailTaken, syncLoginEmail } = require('../utils/portalAuth');
const { familyEditSections, applyFamilyEditSubmission, saveOwnSmsConsent } = require('../utils/memberFamilyEdit');
const {
  resolveFamilyId: resolveIntakeFamilyId,
  createParentMember,
  createChildMember,
  uploadIntakePhotos,
  parseArrayField,
} = require('../utils/memberIntake');
const membershipApprovals = require('../utils/membershipApprovals');
const membershipHandbook = require('../utils/membershipHandbook');
const membershipPolicies = require('../utils/membershipPolicies');
const membershipFormFields = require('../utils/membershipFormFields');
const gradeLevelSettings = require('../utils/gradeLevelSettings');
const { listAccountingCategories } = require('../utils/events');
const { sanitizePostBody } = require('../utils/sanitizeHtml');
const { rememberMemberListUrl, memberListBackUrl } = require('../utils/memberListBack');

router.use(requirePortalAuth, requirePortal('main_admin'), requirePortalPermission('manage_members'));

const MEMBER_TYPES = ['student', 'parent', 'admin'];
const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 }, fileFilter: spreadsheetFileFilter });

// A real request: "Main admin portal and co-op admin portal. Members.
// Add a text icon to click and a pop up appears allowing you type a
// text message, add an image and send text button and close button."
// Same optional-MMS-image upload pattern routes/admin-members.js's own
// matching /members/:id/text route uses, just this portal's own
// bucket/dir - see that route's own comment for the full reasoning
// (public bucket, Telnyx needs a fetchable URL).
const MAX_MEMBER_TEXT_IMAGE_BYTES = 5 * 1024 * 1024;
const MEMBER_TEXT_IMAGE_BUCKET = 'member-text-images';
const MEMBER_TEXT_IMAGE_DIR = path.join(__dirname, '..', 'public', 'uploads', 'member-text-images');
if (!createStorageClient() && !fs.existsSync(MEMBER_TEXT_IMAGE_DIR)) {
  try {
    fs.mkdirSync(MEMBER_TEXT_IMAGE_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${MEMBER_TEXT_IMAGE_DIR}:`, err.message);
  }
}
const memberTextImageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MEMBER_TEXT_IMAGE_BYTES }, fileFilter: imageFileFilter });

// A real request: "add an option to upload the policy handbook as a
// document, pdf, etc." - same local-disk-fallback-or-Supabase-Storage
// convention as routes/admin-documents.js's own uploads, just one
// singleton file instead of a library (utils/membershipHandbook.js's own
// getHandbookFile/setHandbookFile).
const HANDBOOK_FILE_BUCKET = 'documents';
const HANDBOOK_FILE_DIR = path.join(__dirname, '..', 'public', 'uploads', 'documents');
if (!createStorageClient() && !fs.existsSync(HANDBOOK_FILE_DIR)) {
  try {
    fs.mkdirSync(HANDBOOK_FILE_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${HANDBOOK_FILE_DIR}:`, err.message);
  }
}
const handbookFileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 }, fileFilter: documentFileFilter });

async function attendanceHistoryForMember(memberId) {
  return db
    .prepare(
      `SELECT r.name AS "rosterName", a.session_date AS date, a.status,
              a.check_in_time AS "checkInTime", c.check_out_time AS "checkOutTime"
       FROM attendance a
       JOIN rosters r ON r.id = a.roster_id
       LEFT JOIN checkouts c ON c.member_id = a.member_id AND c.roster_id = a.roster_id AND c.session_date = a.session_date
       WHERE a.member_id = ?
       ORDER BY a.session_date DESC
       LIMIT 25`
    )
    .all(memberId);
}

// Same shape as routes/admin-members.js's own formatAttendanceHistory -
// used by both the single-member and family-wide "All" views on the
// profile page's own Attendance tab.
function formatAttendanceHistory(rows) {
  return rows.map((r) => ({
    rosterName: r.rosterName,
    dateLabel: formatDateLabel(r.date),
    statusLabel: r.status === 'present' ? 'Present' : r.status === 'late' ? 'Late' : 'Absent',
    status: r.status,
    checkInTime: r.checkInTime ? formatTime(r.checkInTime) : null,
    checkOutTime: r.checkOutTime ? formatTime(r.checkOutTime) : null,
  }));
}

// Same shape as routes/admin-members.js's own groupAttendanceByRoster - a
// real request: "under each person, each of the attendance rosters this
// member is on will show, then you can click on the class/roster name and
// it will expand and show attendance and dates for that class."
function groupAttendanceByRoster(history) {
  const order = [];
  const byRoster = new Map();
  history.forEach((h) => {
    if (!byRoster.has(h.rosterName)) {
      byRoster.set(h.rosterName, []);
      order.push(h.rosterName);
    }
    byRoster.get(h.rosterName).push(h);
  });
  return order.map((rosterName) => ({ rosterName, rows: byRoster.get(rosterName) }));
}

// --- List ---

// A real request: "main admin protal members should also have an
// archive tab" and "there should be a tab that says approvals... there
// should be another tab under main admin members that says settings."
// Members/Archive share the exact same roster-listing/pagination/search
// code below (just showArchived flips), Approvals/Settings each fetch
// their own small, unrelated dataset instead.
const MEMBERS_TABS = ['members', 'approvals', 'settings', 'archive', 'locked'];

// A real request: "Membership fee and payment should be its own tab...
// Membership form fields should be its own tab... Approval/denial named
// tab... Tab for policy handbook... grade level settings [tab]. All of
// these member settings are currently on one page. They should be moved
// to their own tabs." - nested tabs under the Settings tab above, in the
// order the request listed them.
const SETTINGS_SUBTABS = ['grade-levels', 'fee-payment', 'form-fields', 'approval-denial', 'handbook', 'refund-policy', 'policies'];

// A real request: "permission to view each of these pages and
// subpages... unchecking removes the permission and the page
// disappears." The whole router is already gated by manage_members
// (router.use above) - this adds an independent permission per TAB,
// since Approvals/Archive/Locked/Settings all share this one ?tab=
// handler rather than their own route (see the handoff notes this repo
// was given for why this file in particular needs an inline check
// instead of a 2nd requirePortalPermission(...) router-level call).
const MEMBERS_TAB_PERMISSION = {
  approvals: 'view_members_approvals',
  archive: 'view_members_archive',
  locked: 'view_members_locked',
  settings: 'view_members_settings',
};

// A real request: "Member delete requests is a subpage under members."
// Accounts a member deleted themselves from Parent Portal Settings - the
// account is already closed; Delete Records removes the member and their
// login for good, Dismiss keeps the records (the account stays closed).
router.get('/delete-requests', requirePortalPermission('view_members_delete_requests'), async (req, res) => {
  const memberDeleteRequests = require('../utils/memberDeleteRequests');
  const { formatFriendlyTimestamp } = require('../utils/dates');
  const requests = (await memberDeleteRequests.listRequests()).map((r) => ({ ...r, createdLabel: formatFriendlyTimestamp(r.created_at), decidedLabel: r.decided_at ? formatFriendlyTimestamp(r.decided_at) : null }));
  res.render('main-admin-member-delete-requests', { title: 'Member Delete Requests', requests, formatCents: require('../utils/payments').formatCents, notice: req.query.notice || null });
});

router.post('/delete-requests/:id/complete', requirePortalPermission('view_members_delete_requests'), async (req, res) => {
  const decided = await require('../utils/memberDeleteRequests').decide(parseInt(req.params.id, 10), 'deleted', req.portalAccount.id);
  let notice = 'Already handled.';
  if (decided) {
    if (decided.account_id) await db.prepare("DELETE FROM member_accounts WHERE id = ? AND status = 'closed'").run(decided.account_id);
    notice = `Deleted ${decided.member_name}'s records.`;
    if (decided.member_id) {
      const removed = await deleteMemberById(decided.member_id);
      if (removed && removed.archivedInstead) notice = `Removed ${decided.member_name}'s login. Their member record was archived (not deleted) to keep their accounting history.`;
    }
  }
  res.redirect('/main-admin/members/delete-requests?notice=' + encodeURIComponent(notice));
});

router.post('/delete-requests/:id/dismiss', requirePortalPermission('view_members_delete_requests'), async (req, res) => {
  const decided = await require('../utils/memberDeleteRequests').decide(parseInt(req.params.id, 10), 'dismissed', req.portalAccount.id);
  res.redirect('/main-admin/members/delete-requests?notice=' + encodeURIComponent(decided ? 'Dismissed - their records were kept and the account stays closed.' : 'Already handled.'));
});

// A real request: "Add a membership renewal subpage under members on main
// admin portal. Here you can click a button that says send renewal
// invoice. Pop up will ask are you sure you want to send all members a
// renewal invoice, selection for do you want to lock all accounts until
// membership renewal is paid with a check box for selection." Sending
// invoices is an accounting action, so it also needs manage_finances.
// A real request: "Main admin members. There should be a sub page called
// membership form and you can edit all of the features with full custom
// form features. Button for view membership form." (utils/
// membershipApplicationForm.js)
router.get('/membership-form', requirePortalPermission('view_members_settings'), async (req, res) => {
  const membershipApplicationForm = require('../utils/membershipApplicationForm');
  const form = await membershipApplicationForm.getForm();
  const pages = form ? await membershipApplicationForm.pages() : [];
  const submissionCount = form ? Number((await db.prepare('SELECT COUNT(*) AS n FROM custom_form_submissions WHERE form_id = ?').get(form.id)).n) : 0;
  res.render('main-admin-membership-form', {
    title: 'Membership Form',
    form,
    questionCount: pages.reduce((n, p) => n + p.fields.filter((f) => !require('../utils/customForms').DISPLAY_ONLY_TYPES.has(f.field_type)).length, 0),
    submissionCount,
    policyCount: (await membershipPolicies.listPolicies()).length,
    hasRefundPolicy: await membershipHandbook.hasRefundPolicy(),
    paymentInfo: await membershipHandbook.getPaymentInfo(),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

// "Edit Form" / "Design" - makes the form on first click, then opens it in
// the Custom Forms builder.
router.post('/membership-form/edit', requirePortalPermission('view_members_settings'), async (req, res) => {
  const formId = await require('../utils/membershipApplicationForm').ensureForm(req.portalAccount.id);
  res.redirect(`/main-admin/forms/${formId}/builder${req.body.tab === 'design' ? '?tab=design' : ''}`);
});

router.get('/renewal', requirePortalPermission('view_members_renewal'), async (req, res) => {
  const membershipRenewal = require('../utils/membershipRenewal');
  const { formatDateShort } = require('../utils/dates');
  const renewals = await membershipRenewal.listRenewals();
  res.render('main-admin-membership-renewal', {
    title: 'Membership Renewal',
    renewals,
    familyCount: (await membershipRenewal.billingParents()).length,
    paymentInfo: await membershipHandbook.getPaymentInfo(),
    defaultDescription: membershipRenewal.defaultDescription(),
    formatCents: payments.formatCents,
    formatDateShort,
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

router.post('/renewal/send', requirePortalPermission('view_members_renewal'), async (req, res) => {
  const membershipRenewal = require('../utils/membershipRenewal');
  try {
    const lockUntilPaid = req.body.lockUntilPaid === '1';
    const result = await membershipRenewal.sendRenewalInvoices({
      description: req.body.description,
      lockUntilPaid,
      sentByAccountId: req.portalAccount.id,
    });
    let notice = `Sent ${result.sent} renewal invoice${result.sent === 1 ? '' : 's'}.`;
    if (result.skipped) notice += ` ${result.skipped} famil${result.skipped === 1 ? 'y' : 'ies'} already had this renewal invoice.`;
    if (lockUntilPaid) notice += ' Accounts are locked until their renewal is paid.';
    res.redirect('/main-admin/members/renewal?notice=' + encodeURIComponent(notice));
  } catch (err) {
    res.redirect('/main-admin/members/renewal?error=' + encodeURIComponent(err.message));
  }
});

router.get('/', async (req, res) => {
  rememberMemberListUrl(req, '/main-admin/members');
  const activeTab = MEMBERS_TABS.includes(req.query.tab) ? req.query.tab : 'members';
  const tabPermission = MEMBERS_TAB_PERMISSION[activeTab];
  if (tabPermission && !req.portalPermissions.has(tabPermission)) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have permission to do that.", backHref: '/main-admin', backLabel: 'Back to Main Admin' });
  }

  if (activeTab === 'approvals') {
    return res.render('main-admin-members', {
      title: 'Members',
      activeTab,
      pending: await membershipApprovals.listPendingRequests(),
      // Spam protection (utils/spamGuard.js): requests waiting for the
      // applicant's email confirmation, and requests caught as spam.
      unconfirmed: await membershipApprovals.listPendingRequests('unconfirmed'),
      spamRequests: await membershipApprovals.listPendingRequests('spam'),
      // Each applicant's answers to Members > Membership Form's questions.
      applicationForm: await require('../utils/membershipApplicationForm').getForm(),
      applicationSubmissionIds: await require('../utils/membershipApplicationForm').submissionIdsByMember(),
      membershipSignedIds: await membershipPolicies.signedMemberIds(),
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  // A real request: "add a lock icon on each member. Add a subpage
  // called locked. be able to lock members" - every member whose portal
  // account status is 'suspended' (middleware/portalAuth.js's own
  // requirePortalAuth confines that status to /accounting - see that
  // file's own matching comment). A member with no account at all has
  // nothing to lock, so this is necessarily a subset of accounted-for
  // members, not every member.
  if (activeTab === 'locked') {
    const lockedAccounts = await lockedMembersList();
    return res.render('main-admin-members', {
      title: 'Members',
      activeTab,
      lockedMembers: lockedAccounts,
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  if (activeTab === 'settings') {
    // A real request: "All of these member settings are currently on one
    // page. They should be moved to their own tabs under member settings
    // for better viewing." - a second, nested level of tabs (settingsTab)
    // under this same top-level Settings tab, same in-page .view-tabs
    // pattern views/portal-profile.ejs already uses for its own Profile/
    // Schedules/Event Signups tabs. Everything's still fetched together
    // either way (each one's its own small, cheap read) rather than
    // re-querying per sub-tab switch.
    // A real request: "Change settings to card style like the gear icon
    // settings" - null (not a default sub-tab) means "show the card
    // grid landing page," same as /main-admin/settings itself (views/
    // main-admin-settings-hub.ejs) has no sub-tab of its own either.
    const settingsTab = SETTINGS_SUBTABS.includes(req.query.settingsTab) ? req.query.settingsTab : null;
    return res.render('main-admin-members', {
      title: 'Members',
      activeTab,
      settingsTab,
      templates: await membershipApprovals.getLetterTemplates(),
      handbookHtml: await membershipHandbook.getHandbookHtml(),
      handbookFile: await membershipHandbook.getHandbookFile(),
      refundPolicyHtml: await membershipHandbook.getRefundPolicyHtml(),
      refundPolicyFile: await membershipHandbook.getRefundPolicyFile(),
      membershipPolicyList: await membershipPolicies.listPolicies(),
      paymentInfo: await membershipHandbook.getPaymentInfo(),
      membershipFeeDueDayOptions: membershipHandbook.DUE_DAYS_OPTIONS,
      accountingCategories: await listAccountingCategories(),
      parentFormFields: await membershipFormFields.listFields('parent'),
      childFormFields: await membershipFormFields.listFields('child'),
      generalFormFields: await membershipFormFields.listFields('general'),
      fieldTypes: membershipFormFields.FIELD_TYPES,
      // A real request: "Under member settings add a tab called grade
      // level settings. Here is a list of graded levels. Next to each
      // grade level is a date picker and another column for age... if
      // student is (age), by (date), then they will be in (grade
      // level)." One row per utils/classSchedule.js's own GRADE_LEVELS,
      // in that order - see utils/gradeLevelSettings.js.
      gradeLevelRules: await gradeLevelSettings.listGradeLevelRules(),
      error: req.query.error || null,
      notice: req.query.notice || null,
    });
  }

  const typeFilter = MEMBER_TYPES.includes(req.query.type) ? req.query.type : '';
  const familyFilter = parseInt(req.query.family, 10) || null;
  const showArchived = activeTab === 'archive';
  const q = (req.query.q || '').trim().toLowerCase();
  // A real request: "all filter buttons across the entire portal should
  // have member name dropdown, family dropdown, section dropdown with
  // check boxes, portal dropdown with check boxes, registered for
  // classes blank, yes, no" - four more filter dimensions alongside the
  // existing Type/Family: an exact member (memberIdFilter), any-of a set
  // of Sections, any-of a set of Portal roles, and whether the member has
  // at least one class enrollment on file at all (registeredFilter).
  const memberIdFilter = parseInt(req.query.memberId, 10) || null;
  const sectionFilter = [].concat(req.query.sectionIds || []).map((v) => parseInt(v, 10)).filter(Boolean);
  const roleFilter = [].concat(req.query.roleIds || []).map((v) => parseInt(v, 10)).filter(Boolean);
  const registeredFilter = ['yes', 'no'].includes(req.query.registered) ? req.query.registered : '';

  // Type, grade, age, family, member and semester (utils/memberFilters.js).
  const memberFilters = memberFiltersLib.parseMemberFilters(req.query);
  let withRosters = (await membersWithDetails())
    .filter((m) => (showArchived ? Number(m.active) === 0 && !m.pending_approval : Number(m.active) === 1))
    .map((m) => ({ ...m, age: ageFromBirthday(m.birthday), birthdayLabel: m.birthday ? formatDateNumeric(m.birthday) : null }));
  withRosters = await memberFiltersLib.applyMemberFilters(withRosters, memberFilters);
  if (q) withRosters = withRosters.filter((m) => m.name.toLowerCase().includes(q));
  if (sectionFilter.length > 0) {
    const sectionIdsByMember = await sectionIdsForMembers(withRosters.map((m) => m.id));
    withRosters = withRosters.filter((m) => sectionFilter.some((id) => (sectionIdsByMember[m.id] || new Set()).has(id)));
  }
  if (roleFilter.length > 0) {
    const portalStatusByMember = await portalStatusForMembers(withRosters.map((m) => m.id));
    withRosters = withRosters.filter((m) => roleFilter.some((id) => portalStatusByMember[m.id].roleIds.has(id)));
  }
  if (registeredFilter) {
    const enrolledRows = await db.prepare('SELECT DISTINCT student_id AS "studentId" FROM class_enrollments').all();
    const enrolledIds = new Set(enrolledRows.map((r) => r.studentId));
    withRosters = withRosters.filter((m) => (registeredFilter === 'yes' ? enrolledIds.has(m.id) : !enrolledIds.has(m.id)));
  }

  const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
  // A real bug report: "the dropdown for the last family on the page is
  // sometimes putting part of the family on the next page. Families
  // should stay together... each member list page doesn't have to be an
  // exact number of members" - see utils/pagination.js's own comment.
  const pagination = paginate(withRosters, parsePage(req.query.page), pageSize, memberFamilyGroupKey);
  const memberFilterQs = memberFiltersLib.memberFilterQuery(memberFilters);

  // sections/roles also back the "Bulk Edit" dialog's own Add to
  // Section(s)/Portal(s) checkboxes (public/js/members-bulk-edit.js) -
  // sectionIdsByMember is still shown read-only on each row's own
  // subline below.
  const pageMemberIds = pagination.items.map((m) => m.id);
  const sections = await db.prepare('SELECT * FROM sections ORDER BY LOWER(name)').all();
  const roles = await db.prepare('SELECT * FROM roles ORDER BY label').all();
  const sectionIdsByMember = await sectionIdsForMembers(pageMemberIds);
  // A real request: "add a lock icon on each member" - each row's own
  // Lock button (views/main-admin-members.ejs) needs to know whether
  // this member already has a portal account at all (nothing to lock
  // without one) and, if so, whether it's already locked ('suspended'),
  // to render correctly from a fresh page load, not just after a live
  // toggle (public/js/member-row-actions.js).
  const portalStatusByMember = await portalStatusForMembers(pageMemberIds);
  // Member Name dropdown (members-type-filter.ejs) - every member on
  // this same tab (active/archived), not just withRosters/the current
  // page, so picking a name the current filter already excludes is still
  // possible (same reasoning the Family dropdown above already follows).
  const allMemberNames = await db.prepare('SELECT id, name FROM members WHERE active = ? AND NOT pending_approval ORDER BY LOWER(name)').all(showArchived ? 0 : 1);

  // A real request: "Member count should be on member page as well" -
  // the same counts card the Homepage shows (utils/memberCounts.js), on
  // the live Members list only (not Archive).
  const memberCounts = showArchived ? null : await require('../utils/memberCounts').memberCounts();

  res.render('main-admin-members', {
    title: 'Members',
    activeTab,
    memberCounts,
    members: pagination.items,
    pagination,
    viewingAll: pageSize === Infinity,
    baseHref:
      `/main-admin/members?tab=${activeTab}&` +
      (memberFilterQs ? `${memberFilterQs}&` : '') +
      sectionFilter.map((id) => `sectionIds=${id}&`).join('') +
      roleFilter.map((id) => `roleIds=${id}&`).join('') +
      (registeredFilter ? `registered=${registeredFilter}&` : '') +
      (q ? `q=${encodeURIComponent(q)}&` : ''),
    typeFilter,
    familyFilter,
    memberIdFilter,
    memberFilters,
    memberFilterQs,
    memberFilterOptions: await memberFilterOptions(),
    sectionFilter,
    roleFilter,
    registeredFilter,
    showArchived,
    q: req.query.q || '',
    families: await allFamilies(),
    allMemberNames,
    sections,
    roles,
    bulkPortalOptions: bulkPortalOptions(roles),
    sectionIdsByMember,
    portalStatusByMember,
    avatarColorFor,
    error: req.query.error || null,
    notice: req.query.notice || null,
    smsMaxLength: smsProvider.MAX_SMS_LENGTH,
  });
});

// A real request: "all print button should show a print preview full
// real page on a page with a print button" - same dedicated <name>-print
// view + GET .../print route convention as views/admin-rosters-print.ejs,
// in place of the old onclick="window.print()" that just printed this
// page's own interactive card list as-is. Print only ever shows on the
// Members tab itself (see main-admin-members.ejs's own toolbar), so this
// always renders that tab's own filtered, unpaginated list - same
// Type/Family/search filters as the live page, never Archive/Approvals/
// Settings.
router.get('/print', async (req, res) => {
  const typeFilter = MEMBER_TYPES.includes(req.query.type) ? req.query.type : '';
  const familyFilter = parseInt(req.query.family, 10) || null;
  const q = (req.query.q || '').trim().toLowerCase();
  // A real request: "members, archive. add export, print and pdf icons" -
  // the Archive tab's own copies of these icons carry archived=1 so this
  // preview shows the ARCHIVED list, not the live one.
  const showArchived = req.query.archived === '1';

  let withRosters = (await membersWithDetails())
    .filter((m) => (showArchived ? Number(m.active) === 0 && !m.pending_approval : Number(m.active) === 1))
    .map((m) => ({ ...m, age: ageFromBirthday(m.birthday), birthdayLabel: m.birthday ? formatDateNumeric(m.birthday) : null }));
  withRosters = await memberFiltersLib.applyMemberFilters(withRosters, memberFiltersLib.parseMemberFilters(req.query));
  if (q) withRosters = withRosters.filter((m) => m.name.toLowerCase().includes(q));

  const sections = await db.prepare('SELECT * FROM sections ORDER BY LOWER(name)').all();
  const sectionIdsByMember = await sectionIdsForMembers(withRosters.map((m) => m.id));

  res.render('main-admin-members-print', {
    title: showArchived ? 'Archive Print Preview' : 'Members Print Preview',
    members: withRosters,
    typeFilter,
    familyFilter,
    showArchived,
    q,
    families: await allFamilies(),
    sections,
    sectionIdsByMember,
    avatarColorFor,
  });
});

// A real request: "the download should be a pdf of exactly how it
// would also look when printing" - same filtered list as the print
// preview above, as a PDF. photoUrl is passed explicitly since
// renderViewToPdf renders through req.app.render(), which never sees
// this request's own res.locals (where server.js's own middleware
// normally puts it for every view).
router.get('/download.pdf', async (req, res) => {
  const typeFilter = MEMBER_TYPES.includes(req.query.type) ? req.query.type : '';
  const familyFilter = parseInt(req.query.family, 10) || null;
  const q = (req.query.q || '').trim().toLowerCase();
  const showArchived = req.query.archived === '1';

  let withRosters = (await membersWithDetails())
    .filter((m) => (showArchived ? Number(m.active) === 0 && !m.pending_approval : Number(m.active) === 1))
    .map((m) => ({ ...m, age: ageFromBirthday(m.birthday), birthdayLabel: m.birthday ? formatDateNumeric(m.birthday) : null }));
  withRosters = await memberFiltersLib.applyMemberFilters(withRosters, memberFiltersLib.parseMemberFilters(req.query));
  if (q) withRosters = withRosters.filter((m) => m.name.toLowerCase().includes(q));

  const sections = await db.prepare('SELECT * FROM sections ORDER BY LOWER(name)').all();
  const sectionIdsByMember = await sectionIdsForMembers(withRosters.map((m) => m.id));

  const pdf = await renderViewToPdf(req, 'main-admin-members-print', {
    title: showArchived ? 'Archive Print Preview' : 'Members Print Preview',
    members: withRosters,
    typeFilter,
    familyFilter,
    showArchived,
    q,
    families: await allFamilies(),
    sections,
    sectionIdsByMember,
    avatarColorFor,
    photoUrl: res.locals.photoUrl,
  });
  sendPdf(res, `${showArchived ? 'archive' : 'members'}${typeFilter ? '-' + typeFilter : ''}.pdf`, pdf);
});

// A real request: "add member button, edit permissions button, edit,
// import, export buttons should be under the member tab above filter."
// Same export shape as routes/admin-members.js's own /members/export.csv,
// via the shared utils/memberImport.js.
router.get('/export.csv', async (req, res) => {
  const typeFilter = MEMBER_TYPES.includes(req.query.type) ? req.query.type : '';
  // A real request: "members, archive. add export, print and pdf icons" -
  // the Archive tab's own copy carries archived=1 so this exports the
  // ARCHIVED list specifically, instead of the live/import-ready export
  // every member (active or not) below already defaults to.
  const showArchived = req.query.archived === '1';
  let members = (await membersWithDetails()).map((m) => ({ ...m, age: ageFromBirthday(m.birthday) }));
  members = await memberFiltersLib.applyMemberFilters(members, memberFiltersLib.parseMemberFilters(req.query));
  if (showArchived) members = members.filter((m) => Number(m.active) === 0 && !m.pending_approval);
  const lines = memberImport.buildMembersExportCsvLines(members);
  sendCsv(res, `${showArchived ? 'archive' : 'members'}${typeFilter ? '-' + typeFilter : ''}.csv`, lines);
});

// A real request: "Members. Locked. Should have the same icons and
// buttons formatted in the same rows as the archive page" - Export/
// Print/Download PDF icons matching Archive's own row, built against
// this list's own narrower shape (name/email, not the full member
// roster Archive's print preview is built for) rather than reusing
// main-admin-members-print.ejs.
// A real request: "Parked under accounting page should be removed. This
// feature is what the locked page is for under members." Families whose
// Auto-Lock invoice went past due are locked first (utils/payments.js),
// and each locked member whose family was locked by an overdue invoice
// is marked so (billingLocked) - paying it unlocks them.
async function lockedMembersList() {
  await payments.refreshAutoLocks();
  const rows = await db
    .prepare(
      `SELECT m.*, ma.id AS "accountId", ma.email AS "accountEmail" FROM members m
       JOIN member_accounts ma ON ma.member_id = m.id
       WHERE ma.status = 'suspended'
       ORDER BY LOWER(m.name)`
    )
    .all();
  for (const m of rows) {
    const payerId = await primaryParentForBilling(m.id);
    const payer = payerId === m.id ? m : await db.prepare('SELECT parked FROM members WHERE id = ?').get(payerId);
    m.billingLocked = !!(payer && payer.parked);
    m.billingPayerId = payerId;
  }
  return rows;
}

router.get('/locked/export.csv', requirePortalPermission('view_members_locked'), async (req, res) => {
  const members = await lockedMembersList();
  const lines = [toCsvRow(['Name', 'Email']), ...members.map((m) => toCsvRow([m.name, m.accountEmail]))];
  sendCsv(res, 'locked.csv', lines);
});

router.get('/locked/print', requirePortalPermission('view_members_locked'), async (req, res) => {
  res.render('main-admin-members-locked-print', { title: 'Locked Print Preview', members: await lockedMembersList() });
});

router.get('/locked/download.pdf', requirePortalPermission('view_members_locked'), async (req, res) => {
  const pdf = await renderViewToPdf(req, 'main-admin-members-locked-print', { title: 'Locked Print Preview', members: await lockedMembersList() });
  sendPdf(res, 'locked.pdf', pdf);
});

// Family-per-row template (utils/familyImport.js): one row per family,
// Mom first (she's the primary parent), then up to six children - each
// child's Birthdate and Grade columns follow that child's name columns.
router.get('/import-template.xlsx', (req, res) => {
  const headers = ['Mom Last Name', 'Mom First Name', 'Dad Last Name', 'Dad First Name', 'Address', 'City', 'State', 'Zip', 'Mom Phone', 'Mom Email', 'Dad Email'];
  for (let n = 1; n <= familyImport.MAX_CHILDREN; n++) headers.push(`Child ${n} Last Name`, `Child ${n} First Name`, 'Birthdate', 'Grade');
  const example = ['Smith', 'Jane', 'Smith', 'John', '123 Main St', 'Sanford', 'NC', '27330', '555-987-6543', 'jane@example.com', 'john@example.com', 'Smith', 'Alice', '2015-04-12', '5th Grade', 'Smith', 'Ben', '2018-09-03', '2nd Grade'];
  while (example.length < headers.length) example.push('');
  const buffer = buildTemplateWorkbook(headers, [example]);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="members-import-template.xlsx"');
  res.send(buffer);
});

router.post('/import', importUpload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.redirect('/main-admin/members?error=' + encodeURIComponent('Please choose a file to import.'));
  }

  let rawRows;
  try {
    rawRows = await readRowsFromFile(req.file.buffer);
  } catch (err) {
    return res.redirect('/main-admin/members?error=' + encodeURIComponent('Could not read that file. Please use the example spreadsheet format.'));
  }

  // Family-per-row sheets (Mom/Dad/Child 1-6 columns - the current
  // template) go through utils/familyImport.js; the older one-person-per-
  // row layout still works. Either way, anyone already in the system is
  // matched and skipped rather than added a second time.
  const { mergeCandidates, summary } = familyImport.isFamilySheet(rawRows)
    ? await familyImport.importFamiliesFromRows(rawRows, req.portalAccount.id)
    : await memberImport.importMembersFromRows(rawRows.map(memberImport.normalizeImportRow).filter((r) => r.name), true, req.portalAccount.id);

  if (mergeCandidates.length === 0) {
    return res.redirect('/main-admin/members?notice=' + encodeURIComponent(summary));
  }

  res.render('main-admin-members-import-confirm', {
    title: 'Confirm Import Merge',
    summary,
    candidates: mergeCandidates.map((c) => ({
      memberId: c.memberId,
      memberName: c.memberName,
      fields: memberImport.IMPORT_MERGE_FIELDS.filter(([field]) => c.updates[field] !== undefined).map(([field, label]) => ({
        label,
        value: c.updates[field],
      })),
      payload: JSON.stringify(c.updates),
    })),
  });
});

router.post('/import/confirm', async (req, res) => {
  const memberIds = [].concat(req.body.memberIds || []).map((id) => parseInt(id, 10)).filter(Boolean);
  const payloads = [].concat(req.body.payloads || []);
  const allMemberIds = [].concat(req.body.allMemberIds || []).map((id) => parseInt(id, 10));

  const merged = await memberImport.applyImportMerges(memberIds, payloads, allMemberIds);

  res.redirect('/main-admin/members?notice=' + encodeURIComponent(`Merged new profile details into ${merged} existing member(s).`));
});

// A real request: "make every member a user... give everyone the
// password changeme123. all members will have accounts." One-shot bulk
// bootstrap for every member who predates ensurePortalAccountForMember
// (utils/portalAuth.js - every NEW member gets an account automatically
// now, at creation time, in both portals' own New Member routes; this is
// only for retrofitting whoever was already in the system before that):
// creates a portal account (status 'active', so no separate approval
// step) for every ACTIVE member who doesn't already have one. A member
// with no email can't get one (member_accounts.email is required) -
// skipped, not silently dropped, so the admin sees exactly how many still
// need an email added before they can log in.
// A real request (temporary, for launch): "Add a temporary button on the
// member page in main admin portal called member startup. This will show
// a pop up of a text message that reads log into our new website using
// the information below. It will include the parent's email address and
// the password: changeme123. This will send a text to all parents."
// Recipients: active parents with an active login and a phone. A parent
// who already changed their password is skipped (the text would give
// them a password that no longer works). Sent in small batches - the
// popup keeps calling until done - so a long parent list never runs past
// the server's request time limit.
const STARTUP_PASSWORD = 'changeme123';
const STARTUP_BATCH = 8;

// Real requests: "Member startup button text will also include the site
// web address" and "Member startup button should say
// www.sanfordhomeschoolers.com" - always that exact address.
const STARTUP_SITE_ADDRESS = 'www.sanfordhomeschoolers.com';
function startupSiteAddress() {
  return STARTUP_SITE_ADDRESS;
}

function startupMessage(email, site) {
  const build = (intro) => [intro, site, `Email: ${email}`, `Password: ${STARTUP_PASSWORD}`].filter(Boolean).join('\n');
  const text = build('Log into our new website using the information below.');
  // Texts are capped at MAX_SMS_LENGTH - a shorter first line keeps the
  // web address in when a long email would push it over.
  return text.length > smsProvider.MAX_SMS_LENGTH ? build('Log into our new website:') : text;
}

async function startupRecipients() {
  return db
    .prepare(
      `SELECT ma.id AS account_id, ma.email, ma.password_hash, m.id AS member_id, m.name, m.phone
         FROM members m JOIN member_accounts ma ON ma.member_id = m.id
        WHERE m.active = 1 AND m.member_type IN ('parent', 'admin') AND ma.status = 'active'
        ORDER BY m.name, m.id`
    )
    .all();
}

router.post('/startup-text/preview', async (req, res) => {
  const all = await startupRecipients();
  const withPhone = all.filter((r) => r.phone);
  res.json({ ok: true, total: all.length, withPhone: withPhone.length, sample: startupMessage('parent@example.com', startupSiteAddress()) });
});

router.post('/startup-text/send', async (req, res) => {
  const offset = Math.max(0, parseInt((req.body && req.body.offset) || 0, 10) || 0);
  const all = await startupRecipients();
  const batch = all.slice(offset, offset + STARTUP_BATCH);
  const site = startupSiteAddress();
  const results = [];
  for (const r of batch) {
    if (!r.phone) {
      results.push({ name: r.name, status: 'skipped', detail: 'No phone number on file.' });
    } else if (!bcrypt.compareSync(STARTUP_PASSWORD, r.password_hash || '')) {
      results.push({ name: r.name, status: 'skipped', detail: 'Already changed their password.' });
    } else {
      const result = await smsProvider.send(r.phone, startupMessage(r.email, site));
      results.push({ name: r.name, status: result.status, detail: result.detail || null });
    }
  }
  const nextOffset = offset + batch.length;
  res.json({ ok: true, results, nextOffset, total: all.length, done: nextOffset >= all.length });
});

router.post('/bulk-create-accounts', async (req, res) => {
  // Students are left out - a student only gets a login when their parent
  // creates an email and password for them (a real request).
  const members = await db.prepare("SELECT id, email FROM members WHERE active = 1 AND member_type != 'student'").all();
  const existingMemberIds = new Set((await db.prepare('SELECT member_id FROM member_accounts').all()).map((r) => r.member_id));

  let created = 0;
  let skippedNoEmail = 0;
  let skippedEmailInUse = 0;
  for (const m of members) {
    if (existingMemberIds.has(m.id)) continue;
    const result = await ensurePortalAccountForMember(m.id, m.email, req.portalAccount.id);
    if (result.status === 'created') created += 1;
    else if (result.status === 'no_email') skippedNoEmail += 1;
    else if (result.status === 'email_in_use') skippedEmailInUse += 1;
  }

  const parts = [`Created ${created} account(s) with the password "changeme123".`];
  if (skippedNoEmail > 0) parts.push(`${skippedNoEmail} member(s) skipped - no email on file.`);
  if (skippedEmailInUse > 0) parts.push(`${skippedEmailInUse} member(s) skipped - their email is already used by another account.`);
  res.redirect('/main-admin/members?notice=' + encodeURIComponent(parts.join(' ')));
});

// --- Approvals (membership requests - member_accounts still 'pending')
// and Settings (the approval/deny letter templates that get auto-sent
// when those buttons are clicked below). ---

router.post('/approvals/:accountId/approve', async (req, res) => {
  const account = await membershipApprovals.approveRequest(parseInt(req.params.accountId, 10), req.portalAccount.id);
  const feeNote = account && account.feeInvoiceId ? ' Membership fee invoice added to their account.' : '';
  res.redirect('/main-admin/members?tab=approvals&notice=' + encodeURIComponent(account ? `${account.memberName} approved.${feeNote}` : 'Request approved.'));
});

router.post('/approvals/:accountId/deny', async (req, res) => {
  const account = await membershipApprovals.denyRequest(parseInt(req.params.accountId, 10));
  res.redirect('/main-admin/members?tab=approvals&notice=' + encodeURIComponent(account ? `${account.memberName} denied.` : 'Request denied.'));
});

router.post('/approvals/:accountId/delete', async (req, res) => {
  const account = await membershipApprovals.deleteRequest(parseInt(req.params.accountId, 10));
  res.redirect('/main-admin/members?tab=approvals&notice=' + encodeURIComponent(account ? `${account.memberName}'s request deleted.` : 'Request deleted.'));
});

// Spam protection (utils/spamGuard.js) - the Waiting for Email
// Confirmation and Spam lists under Membership Requests.
const approvalsBack = (notice) => '/main-admin/members?tab=approvals&notice=' + encodeURIComponent(notice);

router.post('/approvals/:accountId/not-spam', async (req, res) => {
  await membershipApprovals.markRequestConfirmed(parseInt(req.params.accountId, 10));
  res.redirect(approvalsBack('Moved to Membership Requests.'));
});

router.post('/approvals/:accountId/mark-spam', async (req, res) => {
  const ids = await membershipApprovals.requestAccountIds(parseInt(req.params.accountId, 10));
  await membershipApprovals.markRequestSpam(ids, 'Marked as spam by an admin');
  res.redirect(approvalsBack('Moved to Spam.'));
});

router.post('/approvals/:accountId/resend-confirmation', async (req, res) => {
  const sent = await membershipApprovals.sendConfirmationEmail(parseInt(req.params.accountId, 10), req);
  res.redirect(approvalsBack(sent ? 'Confirmation email sent again.' : 'The email could not be sent. Use Confirm to move the request to Membership Requests yourself.'));
});

router.post('/approvals/:accountId/purge', async (req, res) => {
  await membershipApprovals.purgeSpamRequest(parseInt(req.params.accountId, 10));
  res.redirect(approvalsBack('Request deleted.'));
});

router.post('/approvals/spam/delete-all', async (req, res) => {
  const n = await membershipApprovals.purgeAllSpamRequests();
  res.redirect(approvalsBack(`Deleted ${n} spam request${n === 1 ? '' : 's'}.`));
});

router.post('/settings/letters/:kind', async (req, res) => {
  const kind = req.params.kind;
  const subject = (req.body.subject || '').trim();
  if (kind !== 'approval' && kind !== 'denial') return res.redirect('/main-admin/members?tab=settings&settingsTab=approval-denial');
  let body = sanitizePostBody(req.body.body || '');
  // The body arrives empty when the browser's formatting editor never
  // filled the hidden field (see the view) - keep the saved letter
  // rather than refusing the whole save, so a subject change still lands.
  if (!body.replace(/<[^>]*>/g, '').trim()) {
    const saved = (await membershipApprovals.getLetterTemplates())[kind];
    body = saved && saved.body ? saved.body : '';
  }
  if (!subject || !body) {
    return res.redirect('/main-admin/members?tab=settings&settingsTab=approval-denial&error=' + encodeURIComponent('Please enter both a subject and the letter text.'));
  }
  await membershipApprovals.updateLetterTemplate(kind, subject, body);
  res.redirect('/main-admin/members?tab=settings&settingsTab=approval-denial&notice=' + encodeURIComponent(`${kind === 'approval' ? 'Approval' : 'Denial'} letter saved.`));
});

// A real request: "there should be a place at the bottom of the
// membership application to check a box after reading the policy
// handbook." What a family sees on the public form (views/portal-
// register.ejs) is admin-edited here.
router.post('/settings/handbook', async (req, res) => {
  await membershipHandbook.setHandbookHtml(sanitizePostBody(req.body.handbookHtml || ''));
  res.redirect('/main-admin/members?tab=settings&settingsTab=handbook&notice=' + encodeURIComponent('Policy Handbook saved.'));
});

// A real request: "add an option to upload the policy handbook as a
// document, pdf, etc." - an optional file alongside the rich-text
// handbook above (see utils/membershipHandbook.js's own comment on why
// this doesn't touch the existing scroll-to-read enforcement). Uploading
// a new file replaces whatever was there; deleteFile is a no-op if
// nothing was ever uploaded.
router.post('/settings/handbook/file', handbookFileUpload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.redirect('/main-admin/members?tab=settings&settingsTab=handbook&error=' + encodeURIComponent('Choose a PDF or Word file to upload.'));
  }
  const existing = await membershipHandbook.getHandbookFile();
  const client = createStorageClient();
  const ext = path.extname(req.file.originalname).toLowerCase();
  const mimeType = DOCUMENT_MIME_BY_EXT[ext] || req.file.mimetype;
  let key;
  try {
    if (client) {
      key = await uploadFile(client, HANDBOOK_FILE_BUCKET, req.file.buffer, req.file.originalname, mimeType);
    } else {
      key = generateKey(req.file.originalname);
      fs.writeFileSync(path.join(HANDBOOK_FILE_DIR, key), req.file.buffer);
    }
  } catch (err) {
    return res.redirect('/main-admin/members?tab=settings&settingsTab=handbook&error=' + encodeURIComponent(`Upload failed: ${err.message}`));
  }
  if (existing) {
    if (client) await deleteFile(client, HANDBOOK_FILE_BUCKET, existing.key).catch(() => {});
    else {
      const oldPath = path.join(HANDBOOK_FILE_DIR, existing.key);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
  }
  await membershipHandbook.setHandbookFile({ key, originalName: req.file.originalname, mimeType });
  res.redirect('/main-admin/members?tab=settings&settingsTab=handbook&notice=' + encodeURIComponent('Policy Handbook file uploaded.'));
});

router.post('/settings/handbook/file/delete', async (req, res) => {
  const existing = await membershipHandbook.getHandbookFile();
  if (existing) {
    const client = createStorageClient();
    if (client) await deleteFile(client, HANDBOOK_FILE_BUCKET, existing.key).catch(() => {});
    else {
      const oldPath = path.join(HANDBOOK_FILE_DIR, existing.key);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
    await membershipHandbook.setHandbookFile(null);
  }
  res.redirect('/main-admin/members?tab=settings&settingsTab=handbook&notice=' + encodeURIComponent('Policy Handbook file removed.'));
});

// A real request: "Add one for refund policy with checkbox and link.
// Refund policy card under admin settings to upload a file or type one
// with full editing settings." Same as the Policy Handbook routes above:
// typed rich text, plus an optional uploaded file (replacing any earlier
// one), shown on the application behind the Refund Policy checkbox.
// A real request: "Be able to add policies that are initiated to the
// membership form like the co-op enrollment fee form. Also add the
// signature features like co-op enrollment form." Add, edit, delete and
// drag to reorder - same as Co-op Enrollment Fee and Policies.
const POLICIES_BACK = '/main-admin/members?tab=settings&settingsTab=policies';
router.post('/settings/policies', async (req, res) => {
  const id = await membershipPolicies.addPolicy(req.body);
  res.redirect(POLICIES_BACK + (id ? '&notice=' + encodeURIComponent('Policy added.') : '&error=' + encodeURIComponent('Give the policy a title.')));
});
router.post('/settings/policies/reorder', async (req, res) => {
  await membershipPolicies.reorderPolicies(req.body.ids);
  res.json({ ok: true });
});
router.post('/settings/policies/:id', async (req, res) => {
  const ok = await membershipPolicies.updatePolicy(parseInt(req.params.id, 10), req.body);
  res.redirect(POLICIES_BACK + (ok ? '&notice=' + encodeURIComponent('Policy saved.') : '&error=' + encodeURIComponent('Give the policy a title.')));
});
router.post('/settings/policies/:id/delete', async (req, res) => {
  await membershipPolicies.deletePolicy(parseInt(req.params.id, 10));
  res.redirect(POLICIES_BACK + '&notice=' + encodeURIComponent('Policy deleted.'));
});

// What an applicant initialed and signed on the membership form.
router.get('/:memberId/membership-signature', async (req, res) => {
  const memberId = parseInt(req.params.memberId, 10) || 0;
  const agreement = await membershipPolicies.getAgreement(memberId);
  if (!agreement) return res.redirect('/main-admin/members?tab=approvals&error=' + encodeURIComponent('No signed membership form for this member.'));
  const member = await db.prepare('SELECT id, name FROM members WHERE id = ?').get(memberId);
  res.render('main-admin-membership-signature', { title: 'Signed Membership Form', member, agreement });
});

const REFUND_BACK = '/main-admin/members?tab=settings&settingsTab=refund-policy';
router.post('/settings/refund-policy', async (req, res) => {
  await membershipHandbook.setRefundPolicyHtml(sanitizePostBody(req.body.refundPolicyHtml || ''));
  res.redirect(REFUND_BACK + '&notice=' + encodeURIComponent('Refund Policy saved.'));
});

async function removeStoredDocument(file) {
  if (!file) return;
  const client = createStorageClient();
  if (client) await deleteFile(client, HANDBOOK_FILE_BUCKET, file.key).catch(() => {});
  else {
    const oldPath = path.join(HANDBOOK_FILE_DIR, file.key);
    if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
  }
}

router.post('/settings/refund-policy/file', handbookFileUpload.single('file'), async (req, res) => {
  if (!req.file) return res.redirect(REFUND_BACK + '&error=' + encodeURIComponent('Choose a PDF or Word file to upload.'));
  const existing = await membershipHandbook.getRefundPolicyFile();
  const client = createStorageClient();
  const ext = path.extname(req.file.originalname).toLowerCase();
  const mimeType = DOCUMENT_MIME_BY_EXT[ext] || req.file.mimetype;
  let key;
  try {
    if (client) {
      key = await uploadFile(client, HANDBOOK_FILE_BUCKET, req.file.buffer, req.file.originalname, mimeType);
    } else {
      key = generateKey(req.file.originalname);
      fs.writeFileSync(path.join(HANDBOOK_FILE_DIR, key), req.file.buffer);
    }
  } catch (err) {
    return res.redirect(REFUND_BACK + '&error=' + encodeURIComponent(`Upload failed: ${err.message}`));
  }
  await removeStoredDocument(existing);
  await membershipHandbook.setRefundPolicyFile({ key, originalName: req.file.originalname, mimeType });
  res.redirect(REFUND_BACK + '&notice=' + encodeURIComponent('Refund Policy file uploaded.'));
});

router.post('/settings/refund-policy/file/delete', async (req, res) => {
  const existing = await membershipHandbook.getRefundPolicyFile();
  if (existing) {
    await removeStoredDocument(existing);
    await membershipHandbook.setRefundPolicyFile(null);
  }
  res.redirect(REFUND_BACK + '&notice=' + encodeURIComponent('Refund Policy file removed.'));
});

// A real request: "place at the bottom of the application for payment."
// The fee, category and due days here are what approving a membership
// request bills (utils/membershipApprovals.js).
router.post('/settings/payment', async (req, res) => {
  const dollars = parseFloat(req.body.feeDollars || '0');
  const feeCents = Number.isFinite(dollars) ? Math.round(dollars * 100) : 0;
  const categoryId = req.body.categoryId ? Number(req.body.categoryId) : null;
  await membershipHandbook.setPaymentInfo(feeCents, (req.body.instructions || '').trim(), categoryId, req.body.dueDays);
  res.redirect('/main-admin/members?tab=settings&settingsTab=fee-payment&notice=' + encodeURIComponent('Payment info saved.'));
});

// A real request: "under members in main admin portal there should be a
// settings tab for editing and adding parts of the membership form."
// target is 'parent', 'child', or 'general' - which repeatable block
// (Parent/Guardian vs Student) the new question shows up under, or
// (general) asked once per application instead - on both the admin-
// entered Membership Form/Add Member forms and the public self-
// registration application. A real request: "add a general field
// section."
router.post('/settings/membership-fields', async (req, res) => {
  const target = ['child', 'general'].includes(req.body.target) ? req.body.target : 'parent';
  const id = await membershipFormFields.createField(target, req.body.label, req.body.fieldType, req.body.options, req.body.isRequired === '1');
  if (!id) return res.redirect('/main-admin/members?tab=settings&settingsTab=form-fields&error=' + encodeURIComponent('A field label is required.'));
  res.redirect('/main-admin/members?tab=settings&settingsTab=form-fields&notice=' + encodeURIComponent('Field added.'));
});

router.post('/settings/membership-fields/:id/update', async (req, res) => {
  await membershipFormFields.updateField(parseInt(req.params.id, 10), req.body.label, req.body.fieldType, req.body.options, req.body.isRequired === '1');
  res.redirect('/main-admin/members?tab=settings&settingsTab=form-fields&notice=' + encodeURIComponent('Field saved.'));
});

router.post('/settings/membership-fields/:id/delete', async (req, res) => {
  await membershipFormFields.deleteField(parseInt(req.params.id, 10));
  res.redirect('/main-admin/members?tab=settings&settingsTab=form-fields&notice=' + encodeURIComponent('Field deleted.'));
});

// A real request: "Under member settings add a tab called grade level
// settings. Here is a list of graded levels. Next to each grade level is
// a date picker and another column for age... if student is (age), by
// (date), then they will be in (grade level)." One combined save for
// every row at once (parallel gradeLevel[]/age[]/cutoffDate[] arrays),
// same shape as the Membership Form Fields list above being a single
// list rather than one row = one request.
router.post('/settings/grade-levels', async (req, res) => {
  const gradeLevelList = [].concat(req.body.gradeLevel || []);
  const ageList = [].concat(req.body.age || []);
  const cutoffDateList = [].concat(req.body.cutoffDate || []);
  await gradeLevelSettings.saveGradeLevelRules(
    gradeLevelList.map((gradeLevel, i) => ({ gradeLevel, age: ageList[i], cutoffDate: cutoffDateList[i] }))
  );
  res.redirect('/main-admin/members?tab=settings&settingsTab=grade-levels&notice=' + encodeURIComponent('Grade Level Settings saved.'));
});

// A real follow-up request: "Grade level settings under members should
// set the grade level for all members according to their birthday" -
// applies the saved rules above to every student with a birthday on
// file (utils/gradeLevelSettings.js's own applyGradeLevelRulesToMembers),
// reporting back how many were actually changed vs. how many matched a
// rule but were already correct.
router.post('/settings/grade-levels/apply', async (req, res) => {
  const { totalStudents, matched, changed } = await gradeLevelSettings.applyGradeLevelRulesToMembers();
  const notice =
    matched === 0
      ? `No student's age matched a configured rule (checked ${totalStudents} student(s) with a birthday on file).`
      : `Updated ${changed} of ${matched} matching student(s)' grade level${changed === 1 ? '' : 's'} (${totalStudents} student(s) with a birthday on file checked in all).`;
  res.redirect('/main-admin/members?tab=settings&settingsTab=grade-levels&notice=' + encodeURIComponent(notice));
});

// --- Edit mode bulk actions (checkboxes + Actions dropdown on the
// Members tab) - a real request: "there should be an edit button on
// member page that says edit. when you click it it will show check
// boxes next to every member. you can select individusl, all or none, a
// dropdown also appears and says actions, delete or archive are the
// options." ---

// A real request: "any pages, do not refresh the page when clicking
// button or icons... stay on the screen so you don't have to search for
// families and members again." Mirrors routes/admin-members.js's own
// copy of this helper - these 2 bulk actions are still real page submits
// (public/js/members-bulk-actions.js), so they still redirect, but back
// to whatever Filter/Family/search/page querystring the Members tab
// actually had, not always the bare, unfiltered /main-admin/members.
// Only trusts a same-page Referer (pathname must actually be
// /main-admin/members) so a spoofed header can't send an admin somewhere
// unexpected.
function membersRedirectUrl(req, extraParams) {
  let url;
  try {
    const referer = new URL(req.get('Referer') || '');
    url = referer.pathname === '/main-admin/members' ? referer : new URL('http://x/main-admin/members');
  } catch {
    url = new URL('http://x/main-admin/members');
  }
  url.searchParams.delete('notice');
  url.searchParams.delete('error');
  for (const [key, value] of Object.entries(extraParams)) url.searchParams.set(key, value);
  // encodeURIComponent, not URLSearchParams's own toString() (which
  // encodes a space as "+") - keeps the %20-style encoding every other
  // redirect in this file already uses.
  const query = [...url.searchParams].map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  return url.pathname + (query ? '?' + query : '');
}

router.post('/bulk-delete', requirePortalPermission('delete_members'), async (req, res) => {
  const memberIds = [].concat(req.body.memberIds || []).map((id) => parseInt(id, 10)).filter(Boolean);
  for (const id of memberIds) await deleteMemberById(id);
  res.redirect(membersRedirectUrl(req, { notice: `Deleted ${memberIds.length} member(s).` }));
});

router.post('/bulk-archive', async (req, res) => {
  const memberIds = [].concat(req.body.memberIds || []).map((id) => parseInt(id, 10)).filter(Boolean);
  if (memberIds.length > 0) {
    const placeholders = memberIds.map(() => '?').join(',');
    await db.prepare(`UPDATE members SET active = 0, archived_at = now_text() WHERE id IN (${placeholders})`).run(...memberIds);
  }
  res.redirect(membersRedirectUrl(req, { notice: `Archived ${memberIds.length} member(s).` }));
});

// --- Bulk Edit (public/js/members-bulk-edit.js's own dialog) - "Main
// admin portal members bulk edit button allows you to select 1 or
// multiple members and add them to a section, portal, family, delete.
// Archive, text or email." Delete/Archive/Email/Text reuse what already
// existed (bulk-delete/bulk-archive above, and routes/main-admin-
// announcements.js's own /email/compose, /text/compose via
// utils/emailComposer.js's own resolveRecipients()) - these three are
// the new ones: add (never replace) the selected members to whichever
// section(s)/portal(s) were checked, or to one chosen family. ---

router.post('/bulk-add-sections', async (req, res) => {
  const memberIds = [].concat(req.body.memberIds || []).map((id) => parseInt(id, 10)).filter(Boolean);
  const sectionIds = [].concat(req.body.sectionIds || []).map((id) => parseInt(id, 10)).filter(Boolean);
  // Sections are per family - adding one member adds their whole family.
  for (const memberId of memberIds) await addFamilySections(memberId, sectionIds);
  res.redirect(membersRedirectUrl(req, { notice: `Added ${memberIds.length} member(s) to ${sectionIds.length} section(s).` }));
});

// Choices for the Filter popup's dropdowns.
async function memberFilterOptions() {
  return {
    types: memberFiltersLib.MEMBER_TYPE_OPTIONS,
    grades: memberFiltersLib.GRADE_OPTIONS,
    ages: memberFiltersLib.CHILD_AGE_OPTIONS,
    semesters: await require('../utils/classSchedule').listSemesters(),
  };
}

// Bulk Edit > Add to Portal(s) choices, in the Portal Choosing page's
// order. A real request: "Bulk edit members. Add to portal. Family school
// management portal is not listed as an option." Family School Management
// has no role of its own - it comes with the Parent Portal role
// (routes/portal-auth.js expandPortalRoles) - so its checkbox sends
// "family_school" and grants that role.
function bulkPortalOptions(roles) {
  const options = roles.map((r) => ({ value: String(r.id), label: r.label, key: r.key }));
  if (roles.some((r) => r.key === 'parent')) options.push({ value: 'family_school', label: 'Family School Management', key: 'family_school' });
  return require('../utils/portalAuth').sortByPortalSwitcherOrder(options, (o) => o.key);
}

router.post('/bulk-add-roles', async (req, res) => {
  const memberIds = [].concat(req.body.memberIds || []).map((id) => parseInt(id, 10)).filter(Boolean);
  const picked = [].concat(req.body.roleIds || []);
  const parentRole = picked.includes('family_school') ? await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get() : null;
  const roleIds = [...new Set(picked.map((id) => (id === 'family_school' ? parentRole && parentRole.id : parseInt(id, 10))).filter(Boolean))];
  let granted = 0;
  for (const memberId of memberIds) {
    if (await addMemberRoles(memberId, roleIds, req.portalAccount.id, req)) granted++;
  }
  const skipped = memberIds.length - granted;
  res.redirect(
    membersRedirectUrl(req, {
      notice: `Added ${roleIds.length} portal(s) to ${granted} member(s).${skipped > 0 ? ` ${skipped} skipped - no portal account.` : ''}`,
    })
  );
});

router.post('/bulk-add-family', async (req, res) => {
  const memberIds = [].concat(req.body.memberIds || []).map((id) => parseInt(id, 10)).filter(Boolean);
  const familyId = parseInt(req.body.familyId, 10) || null;
  if (familyId && memberIds.length > 0) {
    const placeholders = memberIds.map(() => '?').join(',');
    await db.prepare(`UPDATE members SET family_id = ? WHERE id IN (${placeholders})`).run(familyId, ...memberIds);
  }
  res.redirect(membersRedirectUrl(req, { notice: `Added ${memberIds.length} member(s) to that family.` }));
});

// --- Families (add/rename/delete the family "name" itself - see
// families.name's own uniqueness constraint and members.family_id's ON
// DELETE SET NULL, so deleting a family here only ungroups its members,
// never deletes the members themselves). ---

// Same wantsJson branch as routes/admin-members.js's own identical
// /members/families/new - the shared "+ Add New Family" dialog (public/
// js/member-form.js's initAddFamilyDialog) posts here with
// Accept: application/json from the Add/Edit Member form now that this
// page shares that markup too (see this file's own top comment).
router.post('/families/new', async (req, res) => {
  const name = (req.body.name || '').trim();
  const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');

  if (!name) {
    const message = 'Family name is required.';
    if (wantsJson) return res.status(400).json({ error: message });
    return res.redirect('/main-admin/members?error=' + encodeURIComponent(message));
  }
  const exists = await db.prepare('SELECT id FROM families WHERE LOWER(name) = LOWER(?)').get(name);
  if (exists) {
    const message = `"${name}" family already exists.`;
    if (wantsJson) return res.status(409).json({ error: message });
    return res.redirect('/main-admin/members?error=' + encodeURIComponent(message));
  }
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(name)).lastInsertRowid;
  if (wantsJson) return res.json({ id: familyId, name });
  res.redirect('/main-admin/members?notice=' + encodeURIComponent(`"${name}" family added.`));
});

router.post('/families/:id/rename', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const name = (req.body.name || '').trim();
  if (!name) return res.redirect('/main-admin/members?error=' + encodeURIComponent('Family name is required.'));
  const clash = await db.prepare('SELECT id FROM families WHERE LOWER(name) = LOWER(?) AND id != ?').get(name, id);
  if (clash) return res.redirect('/main-admin/members?error=' + encodeURIComponent(`"${name}" family already exists.`));
  await db.prepare('UPDATE families SET name = ? WHERE id = ?').run(name, id);
  res.redirect('/main-admin/members?notice=' + encodeURIComponent('Family renamed.'));
});

// Same wantsJson branch as Co-op Admin's own /admin/members/families/
// :id/delete (routes/admin-members.js) - the Manage Families dialog's
// own Delete button (public/js/edit-families.js) fetches this so the
// family's row can just disappear from the still-open dialog, instead of
// a full page navigation closing the whole dialog out from under
// whoever's mid-cleanup.
router.post('/families/:id/delete', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
  const family = await db.prepare('SELECT * FROM families WHERE id = ?').get(id);
  await db.prepare('DELETE FROM families WHERE id = ?').run(id);
  if (wantsJson) return res.json({ ok: true, id, name: family ? family.name : null });
  res.redirect('/main-admin/members?notice=' + encodeURIComponent(family ? `Deleted "${family.name}" family.` : 'Family deleted.'));
});

// --- Add / edit ---

// A real request: "No parent/student choice on membership forms or
// profiles. All children are automatically counted as student and adults
// counted as parents." Same derivation as routes/admin-members.js's own
// memberFormFields, now that the two portals' edit forms share
// partials/member-form-fields.ejs - see this file's own top comment.
// A real request: "We don't ask adults/parents for their birthday. Only
// main admin and co-op admin can change... birthday." - partials/member-
// edit-fields.ejs no longer renders a Birthday field at all for a Parent/
// Admin (only for a Student), so a Parent/Admin's own edit submission
// never carries a "birthday" key at all - existingBirthday (the member's
// own on-file value, passed in by the caller) is what keeps that save
// from silently wiping it out, exactly like a Student's own submission
// (which does carry the key, blank or not) always could.
function memberFormFields(req, existingBirthday) {
  const birthday = req.body.birthday !== undefined ? (req.body.birthday || '').trim() || null : existingBirthday || null;
  const memberType = req.body.memberType === 'admin' ? 'admin' : isChildAge(birthday) ? 'student' : 'parent';
  const newFamilyName = (req.body.newFamilyName || '').trim();
  const familyIdRaw = parseInt(req.body.familyId, 10);
  return {
    name: (req.body.name || '').trim(),
    memberType,
    address: (req.body.address || '').trim() || null,
    address2: (req.body.address2 || '').trim() || null,
    city: (req.body.city || '').trim() || null,
    state: (req.body.state || '').trim() || null,
    zip: (req.body.zip || '').trim() || null,
    phone: (req.body.phone || '').trim() || null,
    email: (req.body.email || '').trim() || null,
    birthday,
    gradeLevel: memberType === 'student' ? (req.body.gradeLevel || '').trim() || null : null,
    medicalNotes: (req.body.medicalNotes || '').trim() || null,
    familyIdRaw: Number.isInteger(familyIdRaw) ? familyIdRaw : null,
    newFamilyName,
    isPrimaryParent: req.body.isPrimaryParent === '1',
    // A real request: "Remove setup/cleanup team section. That is only
    // done through the setup/cleanup admin pages" - this form no longer
    // touches setup_team_members at all.
    // req.body.adminPositionsFormPresent (a hidden marker, always
    // submitted alongside these checkboxes - see partials/member-form-
    // fields.ejs's own comment) distinguishes a real form save (resync to
    // exactly what's checked, however many that is) from a raw/partial
    // request that skips the form entirely (undefined here means "leave
    // existing positions untouched," never "clear them" - see
    // utils/adminPositions.js's own syncMemberAdminPositions).
    adminPositionIds:
      req.body.adminPositionsFormPresent === '1'
        ? [].concat(req.body.adminPositionIds || []).map((id) => parseInt(id, 10)).filter(Boolean)
        : undefined,
  };
}

// A typed "new family" name (see main-admin-member-edit.ejs's own field)
// wins over the dropdown when both are somehow present, and reuses an
// existing family of that exact name rather than creating a duplicate -
// same "create-or-reuse" shape as ensureFamilyForParent in the legacy
// Members import (routes/admin-members.js), just driven by a form field
// here instead of a spreadsheet column.
async function resolveFamilyId(f) {
  if (f.newFamilyName) {
    const existing = await db.prepare('SELECT id FROM families WHERE LOWER(name) = LOWER(?)').get(f.newFamilyName);
    if (existing) return existing.id;
    const info = await db.prepare('INSERT INTO families (name) VALUES (?)').run(f.newFamilyName);
    return info.lastInsertRowid;
  }
  return f.familyIdRaw;
}

// "Add Member" now shares the same family-intake form/logic as the
// Membership Form (routes/membership.js) and Co-op Admin's own Add
// Member (routes/admin-members.js) - a real request: "Add member and
// membership request form should be the same." Editing an EXISTING
// member (GET/POST /:id/edit below) now ALSO shares its own field
// markup with Co-op Admin's edit form (partials/member-form-fields.ejs -
// see this file's own top comment), including utils/setup.js's own
// allSetupTeams imported above.
router.get('/new', async (req, res) => {
  res.render('member-intake-form', {
    title: 'Add Member',
    portal: 'main_admin',
    formAction: '/main-admin/members/new',
    backHref: '/main-admin/members',
    submitLabel: 'Add Member',
    isAdmin: true,
    families: await allFamilies(),
    setupTeams: await allSetupTeams(),
    dayLabels: CLASS_DAY_LABELS_FULL,
    gradeLevels: GRADE_LEVELS,
    parentFields: await membershipFormFields.listFields('parent'),
    childFields: await membershipFormFields.listFields('child'),
    generalFields: await membershipFormFields.listFields('general'),
    error: req.query.error || null,
    notice: null,
  });
});

router.post('/new', uploadIntakePhotos('/main-admin/members/new'), async (req, res) => {
  const body = req.body;
  const back = '/main-admin/members/new';

  const address = {
    address: (body.address || '').trim() || null,
    city: (body.city || '').trim() || null,
    state: (body.state || '').trim() || null,
    zip: (body.zip || '').trim() || null,
  };

  const parents = parseArrayField(body, 'parents')
    .map((p, index) => ({ ...p, index }))
    .filter((p) => p && (p.name || '').trim());
  if (parents.length === 0) {
    return res.redirect(back + '?error=' + encodeURIComponent('At least one parent/guardian name is required.'));
  }

  const children = parseArrayField(body, 'children')
    .map((c, index) => ({ ...c, index }))
    .filter((c) => c && (c.name || '').trim());
  if (children.length === 0) {
    return res.redirect(back + '?error=' + encodeURIComponent('Please add at least one student.'));
  }

  // A real request: "parent/student should have an email and password
  // text box" - both optional, but a short password is rejected outright
  // (same 8-character floor the per-member Edit form's own Portal
  // Settings password box enforces) rather than silently truncated or
  // ignored, and setting one with no email to log in with makes no
  // sense. Checked for everyone before any member is actually created,
  // same "validate the whole family first" shape the parent/student
  // count checks just above already use.
  for (const p of parents) {
    if (p.password && p.password.length < 8) {
      return res.redirect(back + '?error=' + encodeURIComponent(`${p.name.trim()}'s password must be at least 8 characters.`));
    }
    if (p.password && !(p.email || '').trim()) {
      return res.redirect(back + '?error=' + encodeURIComponent(`An email address is required to set a password for ${p.name.trim()}.`));
    }
  }
  for (const c of children) {
    if (c.password && c.password.length < 8) {
      return res.redirect(back + '?error=' + encodeURIComponent(`${c.name.trim()}'s password must be at least 8 characters.`));
    }
    if (c.password && !(c.email || '').trim()) {
      return res.redirect(back + '?error=' + encodeURIComponent(`An email address is required to set a password for ${c.name.trim()}.`));
    }
  }

  const familyId = await resolveIntakeFamilyId({ familyId: body.familyId, newFamilyName: body.newFamilyName, homeschoolDuration: body.homeschoolDuration });

  let firstParentMemberId = null;
  for (const p of parents) {
    const parentMemberId = await createParentMember(familyId, address, {
      name: p.name.trim(),
      email: (p.email || '').trim() || null,
      password: p.password || null,
      phone: (p.phone || '').trim() || null,
      isPrimaryParent: p.isPrimaryParent === '1',
      cleanupTeamId: parseInt(p.cleanupTeamId, 10) || null,
      customFieldValues: p.customFields,
    }, req.portalAccount.id);
    if (firstParentMemberId == null) firstParentMemberId = parentMemberId;
  }
  // A real request: "add a general field section" - asked once per
  // application (see views/member-intake-form.ejs's own matching
  // comment), not once per parent/student, so its answers are recorded
  // against the first parent on the form rather than duplicated across
  // every family member.
  if (firstParentMemberId != null) {
    await membershipFormFields.saveFieldValues(firstParentMemberId, 'general', body.customFields);
  }

  for (const c of children) {
    const photoFile = (req.files || []).find((f) => f.fieldname === `children[${c.index}][photo]`);
    await createChildMember(
      familyId,
      address,
      {
        name: c.name.trim(),
        birthday: isValidISODate((c.birthday || '').trim()) ? c.birthday.trim() : null,
        gradeLevel: GRADE_LEVELS.includes(c.gradeLevel) ? c.gradeLevel : null,
        medicalNotes: (c.medicalNotes || '').trim() || null,
        email: (c.email || '').trim() || null,
        password: c.password || null,
        customFieldValues: c.customFields,
      },
      photoFile,
      req.portalAccount.id
    );
  }

  res.redirect('/main-admin/members?notice=' + encodeURIComponent(`Added ${parents.length + children.length} member(s).`));
});

// A real request: "co-op admin portal and main admin portal, members...
// click the class schedules tab, click print" - Main Admin's own member
// profile Schedule tab had no print route at all (Co-op Admin's own
// routes/admin-schedule.js's GET /schedule/print was never mounted under
// /main-admin). Reuses the exact same admin-schedule-print.ejs view and
// utils/schedule.js's scheduleList (both already portal-agnostic - the
// members table itself isn't split per portal) rather than duplicating
// either, registered ahead of GET /:id below so "schedule-print" is never
// swallowed as a member id.
// A later real request: "All member schedule pages, tabs etc. Should
// have export, pdf and print icons" - schedule-export.csv and
// schedule-download.pdf join schedule-print here, all three rendering the
// same shared member schedule table (utils/memberScheduleOutput.js) for
// ?memberId= or a whole ?familyId=. Already gated by manage_members
// (router.use above), same as the profile page linking to them.
async function profileScheduleMembers(req) {
  const familyId = req.query.familyId ? parseInt(req.query.familyId, 10) || null : null;
  const memberId = req.query.memberId ? parseInt(req.query.memberId, 10) || null : null;
  const members = await scheduleMembers({ memberId: memberId || undefined, familyId: familyId || undefined });
  return familyId ? sortFamilyForPrint(members) : members;
}

router.get('/schedule-print', async (req, res) => {
  await sendMemberSchedules(req, res, 'print', { members: await profileScheduleMembers(req), extraLocals: { portalTitle: 'Main Admin' } });
});

router.get('/schedule-export.csv', async (req, res) => {
  await sendMemberSchedules(req, res, 'csv', { members: await profileScheduleMembers(req), filenameBase: 'member-schedules' });
});

router.get('/schedule-download.pdf', async (req, res) => {
  await sendMemberSchedules(req, res, 'pdf', { members: await profileScheduleMembers(req), filenameBase: 'member-schedules', extraLocals: { portalTitle: 'Main Admin' } });
});

// A real request: "Add a button that says grade level report. When you
// click this page will show a bar bargraph members on every grade
// level. Also a grade level chart with names and ages in parenthesis.
// Column titles are grade levels." One column per GRADE_LEVELS entry (in
// that same order, same canonical list the Grade Level Settings tab and
// every class Age Group checkbox already share - see utils/
// gradeLevelSettings.js's own comment), plus a trailing "Ungraded"
// column for an active student with no grade_level set at all, but only
// when at least one actually needs it - unlike the real grade levels,
// showing an always-present 18th column for a state nobody's currently
// in would just be noise. Students only (not parents/admins) - a grade
// level is a student concept. Registered ahead of GET /:id below so
// "grade-level-report" is never swallowed as a member id, same reasoning
// schedule-print above already documents.
// A real follow-up request: "Add a filter for grade level report, orange
// button. Filter by section, schedule grid signup, family etc" - same
// roster-action-btn ("orange button" - every toolbar action button
// already uses that brand-colored class, nothing new to style) + Filter
// dialog shape the Member Schedules tab's own Filter popup already
// established (views/admin-schedule.ejs), GET params read back here and
// re-selected in the dialog on return. "Schedule grid signup" reads as a
// student's class_enrollments membership - the Classes grid's own
// student roster, not Grade Level Settings - so "Signed Up" here means
// "enrolled in at least one class," independent of which grade/semester.
async function gradeLevelReportStudents(req) {
  const sectionId = req.query.sectionId ? parseInt(req.query.sectionId, 10) : null;
  const signup = ['signedUp', 'notSignedUp'].includes(req.query.signup) ? req.query.signup : '';
  const familyId = req.query.familyId ? parseInt(req.query.familyId, 10) : null;

  let students = (await membersWithDetails('student'))
    .filter((m) => Number(m.active) === 1)
    .map((m) => ({ id: m.id, name: m.name, age: ageFromBirthday(m.birthday), gradeLevel: m.grade_level, familyId: m.family_id }));

  if (familyId) students = students.filter((s) => s.familyId === familyId);

  if (sectionId) {
    const sectionIdsByMember = await sectionIdsForMembers(students.map((s) => s.id));
    students = students.filter((s) => (sectionIdsByMember[s.id] || new Set()).has(sectionId));
  }

  if (signup) {
    const enrolledRows = await db.prepare('SELECT DISTINCT student_id AS "studentId" FROM class_enrollments').all();
    const enrolledIds = new Set(enrolledRows.map((r) => r.studentId));
    students = students.filter((s) => (signup === 'signedUp' ? enrolledIds.has(s.id) : !enrolledIds.has(s.id)));
  }

  return students.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

// A real request: "all pages/subpages with print, export, import, or
// download buttons should be changed to icons... and have all four" -
// this page only had Print; same filtered student list as the report
// itself, one row per student, as a CSV.
router.get('/grade-level-report/export.csv', async (req, res) => {
  const students = await gradeLevelReportStudents(req);
  const lines = [toCsvRow(['Grade Level', 'Name', 'Age'])];
  students.forEach((s) => {
    lines.push(toCsvRow([s.gradeLevel || 'Ungraded', s.name, s.age ?? '']));
  });
  sendCsv(res, 'grade-level-report.csv', lines);
});

// Shared by the Grade Level Report page and its print-preview route below
// - both need the exact same filtered columns/maxCount/filterLabelParts.
async function gradeLevelReportData(req) {
  const sectionId = req.query.sectionId ? parseInt(req.query.sectionId, 10) : null;
  const signup = ['signedUp', 'notSignedUp'].includes(req.query.signup) ? req.query.signup : '';
  const familyId = req.query.familyId ? parseInt(req.query.familyId, 10) : null;
  const students = await gradeLevelReportStudents(req);

  const columns = GRADE_LEVELS.map((gradeLevel) => ({
    gradeLevel,
    students: students.filter((s) => s.gradeLevel === gradeLevel),
  }));
  const ungraded = students.filter((s) => !GRADE_LEVELS.includes(s.gradeLevel));
  if (ungraded.length > 0) columns.push({ gradeLevel: 'Ungraded', students: ungraded });

  const filterLabelParts = [];
  if (sectionId) {
    const section = await db.prepare('SELECT name FROM sections WHERE id = ?').get(sectionId);
    if (section) filterLabelParts.push(section.name);
  }
  if (signup) filterLabelParts.push(signup === 'signedUp' ? 'Signed Up' : 'Not Signed Up');
  if (familyId) {
    const family = await db.prepare('SELECT name FROM families WHERE id = ?').get(familyId);
    if (family) filterLabelParts.push(`${family.name} Family`);
  }

  return { sectionId, signup, familyId, columns, maxCount: Math.max(1, ...columns.map((c) => c.students.length)), filterLabelParts };
}

router.get('/grade-level-report', async (req, res) => {
  const { sectionId, signup, familyId, columns, maxCount, filterLabelParts } = await gradeLevelReportData(req);

  res.render('main-admin-members-grade-level-report', {
    title: 'Grade Level Report',
    columns,
    maxCount,
    sections: await db.prepare('SELECT * FROM sections ORDER BY LOWER(name)').all(),
    families: await db.prepare('SELECT * FROM families ORDER BY LOWER(name)').all(),
    selectedSectionId: sectionId,
    selectedSignup: signup,
    selectedFamilyId: familyId,
    filterLabelParts,
  });
});

// A real request: "all print button should show a print preview full
// real page on a page with a print button" - same dedicated <name>-print
// view + GET .../print route convention as views/admin-rosters-print.ejs,
// in place of the old onclick="window.print()".
router.get('/grade-level-report/print', async (req, res) => {
  const { columns, maxCount, filterLabelParts } = await gradeLevelReportData(req);

  res.render('main-admin-members-grade-level-report-print', {
    title: 'Grade Level Report Print Preview',
    columns,
    maxCount,
    filterLabelParts,
  });
});

// A real request: "the download should be a pdf of exactly how it
// would also look when printing" - same gradeLevelReportData as the
// print preview above, as a PDF.
router.get('/grade-level-report/download.pdf', async (req, res) => {
  const { columns, maxCount, filterLabelParts } = await gradeLevelReportData(req);

  const pdf = await renderViewToPdf(req, 'main-admin-members-grade-level-report-print', {
    title: 'Grade Level Report Print Preview',
    columns,
    maxCount,
    filterLabelParts,
  });
  sendPdf(res, 'grade-level-report.pdf', pdf);
});

const PROFILE_TABS = ['profile', 'schedule', 'attendance'];

// A real request: "class schedule and attendance should be tabs" (the
// profile page used to just stack every section on one long page) -
// same view-tabs shape and same family-wide "All" behavior as routes/
// admin-members.js's own identical GET /members/:id, just rendering
// main-admin-member-profile.ejs instead. See that route's own comment
// for the family-view rationale.
router.get('/:id', async (req, res) => {
  res.locals.membersBackHref = memberListBackUrl(req, '/main-admin/members');
  const id = parseInt(req.params.id, 10);
  const member = await db.prepare('SELECT * FROM members WHERE id = ?').get(id);
  if (!member) return res.status(404).send('Not found');
  member.birthdayLabel = member.birthday ? formatDateNumeric(member.birthday) : null;
  const tab = PROFILE_TABS.includes(req.query.tab) ? req.query.tab : 'profile';

  const family = await db
    .prepare('SELECT f.name AS "familyName" FROM members m LEFT JOIN families f ON f.id = m.family_id WHERE m.id = ?')
    .get(id);
  const restOfFamily = await familyOf(id);
  const familyRoster = [member, ...restOfFamily].sort(byLastName);
  const familyAllDefault = familyRoster.length > 1 && (member.member_type === 'parent' || member.member_type === 'admin');
  const scheduleFamilyAll = tab === 'schedule' && familyRoster.length > 1 && (req.query.family === 'all' || familyAllDefault);
  const attendanceFamilyAll = tab === 'attendance' && familyRoster.length > 1 && (req.query.family === 'all' || familyAllDefault);

  const allSections = await db.prepare('SELECT * FROM sections ORDER BY LOWER(name)').all();
  const memberSectionIds = (await sectionIdsForMembers([id]))[id];
  const portalStatus = (await portalStatusForMembers([id]))[id];
  const allRoles = await db.prepare('SELECT * FROM roles ORDER BY label').all();

  res.render('main-admin-member-profile', {
    title: member.name,
    member,
    tab,
    familyName: family ? family.familyName : null,
    familyMembers: [member, ...restOfFamily].sort(byLastName),
    familyRoster,
    scheduleFamilyAll,
    // Same shared member schedule table as routes/admin-members.js's own
    // GET /members/:id - see that route's comment.
    scheduleTables: tab === 'schedule' ? await memberScheduleTables(scheduleFamilyAll ? sortFamilyForPrint(familyRoster) : [member]) : null,
    memberSections: allSections.filter((s) => memberSectionIds.has(s.id)),
    // Named memberPortalRoles, not portalRoles - that name is already the
    // LOGGED-IN admin's own roles, implicitly supplied via res.locals for
    // partials/portal-nav.ejs's portal-switcher (see that file's own
    // comment). Reusing it here for the profile SUBJECT's roles instead
    // shadowed the real one and crashed portal-nav.ejs's `.length` check
    // (portalRoles ending up `null`, not `[]`) for the common case of a
    // member with no portal account of their own.
    memberPortalRoles: portalStatus.account ? allRoles.filter((r) => portalStatus.roleIds.has(r.id)) : null,
    attendanceFamilyAll,
    history: attendanceFamilyAll ? null : groupAttendanceByRoster(formatAttendanceHistory(await attendanceHistoryForMember(id))),
    familyAttendanceHistories: attendanceFamilyAll
      ? await Promise.all(familyRoster.map(async (m) => ({ member: m, history: groupAttendanceByRoster(formatAttendanceHistory(await attendanceHistoryForMember(m.id))) })))
      : null,
  });
});

// A real request (Approvals tab): "you can click the name and view their
// membership form and edit, add portal settings etc. save." Portal
// Settings (role checkboxes) only renders when this member actually has
// an account (portalStatus.account) - a pending applicant always does,
// but plenty of ordinary members never sign up for portal access at
// all, and there's nothing to grant on Save for those.
router.get('/:id/edit', async (req, res) => {
  res.locals.membersBackHref = memberListBackUrl(req, '/main-admin/members');
  const id = parseInt(req.params.id, 10);
  const member = await db.prepare('SELECT * FROM members WHERE id = ?').get(id);
  if (!member) return res.status(404).send('Not found');
  const portalStatus = (await portalStatusForMembers([id]))[id];
  // A real request: "when editing the parent member, and choosing
  // portals it will list each member in that family with a portal
  // dropdown next to it" - views/partials/member-portal-roles.ejs renders
  // one row per family member (self first) from this, each with its own
  // portal account/role/section state.
  const rolesFamilyRoster = [member, ...(await familyOf(id))];
  const rolesFamilyPortalStatus = await portalStatusForMembers(rolesFamilyRoster.map((m) => m.id));
  const rolesFamilySectionIds = await sectionIdsForMembers(rolesFamilyRoster.map((m) => m.id));
  const familyPortalRows = rolesFamilyRoster.map((m) => ({
    member: m,
    portalAccount: rolesFamilyPortalStatus[m.id].account,
    roleIds: rolesFamilyPortalStatus[m.id].roleIds,
    sectionIds: rolesFamilySectionIds[m.id],
  }));

  res.render('main-admin-member-edit', {
    title: `Edit ${member.name}`,
    mode: 'edit',
    member,
    families: await allFamilies(),
    memberFamilyId: member.family_id,
    gradeLevels: GRADE_LEVELS,
    adminPositions: await listAdminPositions(),
    memberAdminPositionIds: await adminPositionIdsForMember(id),
    portalAccount: portalStatus.account,
    portalRoleIds: portalStatus.roleIds,
    allRoles: await db.prepare('SELECT * FROM roles ORDER BY label').all(),
    familyPortalRows,
    // A real request: "there should not be an edit permissions button [on
    // the profile page], it should just show the member's sections and
    // portal permissions. When you click the edit button... that is where
    // you can control portal settings per member." Sections used to only
    // be editable from the Members list's own bulk "Edit Permissions"
    // mode (routes/main-admin-members.js's own /bulk-permissions route,
    // unaffected) - now also editable per-member right here, alongside
    // the password/role fields this box already had.
    //
    // A later real request: "each family member should be listed with a
    // dropdown menu for portals and dropdown menu for sections under
    // each member name" - allSections now only feeds the per-family-
    // member Sections dropdown inside familyPortalRows above, not a
    // separate single-member control of its own.
    allSections: await db.prepare('SELECT * FROM sections ORDER BY LOWER(name)').all(),
    // A real request: "This page should look exactly like the
    // membership request form. The additional parent sections and
    // information, children sections and information." - see
    // utils/memberFamilyEdit.js's own header comment.
    ...(await familyEditSections(id)),
    // A real request: "Don't forget the check box questions. This
    // should look IDENTICAL to the membership request form." - same
    // admin-defined questions the public form asks, with this member's
    // own already-answered values prefilled.
    parentFields: await membershipFormFields.listFields('parent'),
    childFields: await membershipFormFields.listFields('child'),
    generalFields: await membershipFormFields.listFields('general'),
    customFieldValues: await membershipFormFields.fieldValuesForView(id),
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

// The old inline "Family Members" quick-edit table and its own per-row
// POST /:viewerId/family/:memberId/quick-edit, plus the "Add to This
// Family" quick-add dialog and its own POST /:id/quick-add-family-member,
// both lived here - a real request ("This page should look exactly like
// the membership request form. The additional parent sections and
// information, children sections and information.") replaced both with
// the Additional Parents/Children sections below (partials/member-edit-
// family-sections.ejs's own +Add Adult/+Add Child, which cover the same
// "edit or add a family member without leaving this page" job with the
// full field set), so neither route is reachable from this page anymore.

router.post('/:id/edit', uploadIntakePhotos((req) => `/main-admin/members/${req.params.id}/edit`), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const existing = await db.prepare('SELECT name, photo_path, member_type, birthday FROM members WHERE id = ?').get(id);
  const f = memberFormFields(req, existing ? existing.birthday : null);
  if (!f.name) return res.redirect(`/main-admin/members/${id}/edit?error=` + encodeURIComponent('Name is required.'));
  // A real request: "I changed a family a student member is under and
  // when I click save member it says this member is already in the list.
  // That is fine but I need to save the changes." The duplicate-name
  // block only applies when the name itself is being changed to one
  // another member already has - saving any other edit (family, grade,
  // address...) on a member who shares a name with someone works.
  const nameChanged = !existing || String(existing.name || '').trim().toLowerCase() !== f.name.trim().toLowerCase();
  // A real request: "Im trying to switch first parent name with 2nd
  // parent name so the correct parent is the primary and it says this
  // person is already in the member list... Allow me to switch names." A
  // name another member of the SAME family has (e.g. two parents trading
  // names in one save) never blocks - only someone in another family.
  const clash =
    nameChanged &&
    (await db
      .prepare(
        `SELECT m.id FROM members m
         WHERE LOWER(m.name) = LOWER(?) AND m.id != ?
           AND NOT (m.family_id IS NOT NULL AND m.family_id = (SELECT family_id FROM members WHERE id = ?))`
      )
      .get(f.name, id, id));
  if (clash) return res.redirect(`/main-admin/members/${id}/edit?error=` + encodeURIComponent(`"${f.name}" is already in the member list.`));
  // multer.any() (uploadIntakePhotos) replaces the old single-file
  // uploadMemberPhoto middleware now that this same submission can also
  // carry a photo per Additional Parent/Children block below (req.files
  // is an array, matched by fieldname - see utils/memberFamilyEdit.js's
  // own fileFor) - this member's own photo still posts under the plain
  // "photo" field name, unchanged.
  const photoFile = (req.files || []).find((file) => file.fieldname === 'photo');
  // A real request: "There should not be admin check box on any of the
  // membership form or profiles... Admins will simply get a star."
  // member_type === 'admin' is derived purely from holding an Admin
  // Position (utils/adminPositions.js's own syncMemberAdminStatus) -
  // this form can no longer grant OR revoke it directly (same boundary
  // routes/admin-members.js's own POST /members/:id/edit already
  // enforces), for a raw request that skips the form entirely.
  if (existing && (f.memberType === 'admin') !== (existing.member_type === 'admin')) {
    f.memberType = existing.member_type;
    if (f.memberType !== 'admin') f.adminPositionIds = null;
  }
  const photoPath = photoFile ? await savePhotoFile(photoFile) : existing ? existing.photo_path : null;
  // A newly uploaded photo replaces the old one in photo_path below - see
  // routes/admin-members.js's own identical POST /members/:id/edit.
  if (photoFile && existing && existing.photo_path) await deletePhotoFile(existing.photo_path);

  // A real request: "No creating users. All Members should already have
  // an account. Each member profile should have a space for password."
  // followed by a later one: "All members should automatically have the
  // password changeme123... Being on the member list means they already
  // have an active account and this password." - account creation below
  // no longer waits for a typed password at all; it only waits for an
  // email. Checked before the UPDATE below so a rejected password
  // doesn't still silently save the rest of the form with no feedback.
  const password = req.body.password || '';
  const portalStatus = (await portalStatusForMembers([id]))[id];
  if (password && password.length < 8) {
    return res.redirect(`/main-admin/members/${id}/edit?error=` + encodeURIComponent('Password must be at least 8 characters.'));
  }
  if (!portalStatus.account) {
    // A typed password with no email to attach it to would otherwise be
    // silently thrown away below - still worth a real error, unlike the
    // no-password-typed case (nothing was asked for there, so there's
    // nothing to reject).
    if (password && !f.email) {
      return res.redirect(`/main-admin/members/${id}/edit?error=` + encodeURIComponent('An email address is required to create a portal account.'));
    }
    if (f.email) {
      const emailClash = await findAccountByEmail(f.email);
      if (emailClash) {
        return res.redirect(`/main-admin/members/${id}/edit?error=` + encodeURIComponent('That email is already in use by another portal account.'));
      }
    }
  }

  // The login email follows the profile email (utils/portalAuth.js
  // syncLoginEmail) - refused here if another login already uses it.
  if (portalStatus.account && (await loginEmailTaken(id, f.email))) {
    return res.redirect(`/main-admin/members/${id}/edit?error=` + encodeURIComponent('That email is already in use by another portal account.'));
  }
  await db
    .prepare(
      `UPDATE members SET name = ?, member_type = ?, address = ?, address2 = ?, city = ?, state = ?, zip = ?, phone = ?, email = ?,
         photo_path = ?, birthday = ?, grade_level = ?, medical_notes = ? WHERE id = ?`
    )
    .run(f.name, f.memberType, f.address, f.address2, f.city, f.state, f.zip, f.phone, f.email, photoPath, f.birthday, f.gradeLevel, f.medicalNotes, id);
  await syncLoginEmail(id, f.email);
  // Security (ACC-024): admin positions carry permissions, so only someone
  // allowed to manage admins (Main Admin > Settings > Admins) can change
  // them here - otherwise anyone who can edit members could give
  // themselves any position. Everyone else's save leaves positions as is.
  if (!canManageAdminPositions(req)) f.adminPositionIds = undefined;
  await syncMemberAdminPositions(id, f.adminPositionIds);
  await clearVolunteerMembershipIfNotParent(id, f.memberType);
  const finalFamilyId = await resolveFamilyId(f);
  await setMemberFamily(id, finalFamilyId);
  await setPrimaryParent(id, f.isPrimaryParent);

  if (portalStatus.account) {
    if (password) await db.prepare('UPDATE member_accounts SET password_hash = ?, session_version = session_version + 1 WHERE id = ?').run(hashPassword(password), portalStatus.account.id);
    // Changing your own password here keeps you signed in (ACC-023).
    if (password && portalStatus.account.id === req.portalAccount.id) {
      const row = await db.prepare('SELECT session_version FROM member_accounts WHERE id = ?').get(req.portalAccount.id);
      req.session.portalSessionVersion = Number(row.session_version) || 0;
    }
  } else if (f.email) {
    // Automatic now, typed password or not - see this route's own
    // comment above. hashPassword(password || 'changeme123') is the
    // same default ensurePortalAccountForMember already falls back to
    // everywhere else in this app.
    await db
      .prepare(
        "INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at, approved_by_account_id) VALUES (?, ?, ?, 'active', now_text(), ?)"
      )
      .run(id, f.email, hashPassword(password || 'changeme123'), req.portalAccount.id);
  }

  // Portal Settings' role controls - see views/partials/member-portal-
  // roles.ejs. A student only ever submits their own roleIds_<id> field
  // (single Allow Student Portal checkbox); anyone else submits one for
  // every member of their family, since that view renders the whole
  // family's portal access in one place. setMemberRoles is already a
  // no-op for a member with no account (e.g. a sibling who has none yet),
  // so looping unconditionally is safe either way.
  const rolesFamilyIds = existing && existing.member_type === 'student' ? [id] : [id, ...(await familyOf(id)).map((fm) => fm.id)];
  for (const fmId of rolesFamilyIds) {
    const fmRoleIds = [].concat(req.body['roleIds_' + fmId] || []).map((v) => parseInt(v, 10)).filter(Boolean);
    await setMemberRoles(fmId, fmRoleIds, req.portalAccount.id, req);
  }

  // Sections - unlike Portal Roles, not gated behind having an account:
  // Sections scope what an admin can see/manage regardless of whether
  // this member ever logs into a portal themselves. A real request:
  // "each family member should be listed with a dropdown menu for
  // portals and dropdown menu for sections under each member name" -
  // Sections now save per family member (sectionIds_<memberId>, same
  // naming convention roleIds_<memberId> already uses just above), not
  // just for the one member being edited - and unlike Portal Roles,
  // never gated to "self only" for a student (see views/partials/
  // member-portal-roles.ejs's own comment).
  // A real request: "On member profiles for add members to sections. The
  // sections should be per family not per member." One Sections choice
  // for the whole family (views/partials/member-portal-roles.ejs), saved
  // onto every member of it (utils/sections.js setFamilySections).
  if (req.body.familySectionsShown) {
    await setFamilySections(id, [].concat(req.body.familySectionIds || []).map((v) => parseInt(v, 10)).filter(Boolean));
  }

  // A real request: "Don't forget the check box questions. This should
  // look IDENTICAL to the membership request form." - same admin-
  // defined questions the public form saves (routes/portal-auth.js's
  // own POST /register); 'general' only applies to a Parent/Admin,
  // same gating partials/member-edit-fields.ejs's own General section
  // uses, so editing an unrelated family member who happens to be a
  // Student never overwrites a parent's already-answered general
  // question with the "unchecked" default saveFieldValues gives every
  // checkbox field it doesn't see a key for.
  const customFieldsTarget = f.memberType === 'student' ? 'child' : 'parent';
  await membershipFormFields.saveFieldValues(id, customFieldsTarget, req.body.customFields);
  if (customFieldsTarget === 'parent') {
    await membershipFormFields.saveFieldValues(id, 'general', req.body.customFields);
  }

  // A real request: "This page should look exactly like the membership
  // request form. The additional parent sections and information,
  // children sections and information." - see utils/memberFamilyEdit.js's
  // own header comment. Runs after everything above already saved (same
  // non-transactional posture the rest of this route already has), so a
  // problem with one Additional Parent/Children block never blocks this
  // member's own already-valid edits from saving.
  await saveOwnSmsConsent(id, req.body);
  const familyError = await applyFamilyEditSubmission(req, {
    familyId: finalFamilyId,
    address: { address: f.address, address2: f.address2, city: f.city, state: f.state, zip: f.zip },
    createdByAccountId: req.portalAccount.id,
  });
  if (familyError) return res.redirect(`/main-admin/members/${id}/edit?error=` + encodeURIComponent(familyError));

  // A real request: "When you click save it should stay on the profile."
  res.redirect(`/main-admin/members/${id}/edit?notice=` + encodeURIComponent(`${f.name} updated.`));
});

// --- Delete / archive (single row and Select-All-across-pages bulk,
// mirroring routes/admin-members.js's identical mechanics). ---

// A real request: "Accounting information for each member never
// disappears" - a member with invoices on file is archived instead of
// deleted (utils/memberRemoval.js); result.archived says which happened.
async function deleteMemberById(id) {
  const result = await require('../utils/memberRemoval').removeMember(id, (m) => deletePhotoFile(m.photo_path));
  if (!result.member) return null;
  return { ...result.member, archivedInstead: result.archived };
}

router.post('/:id/delete', requirePortalPermission('delete_members'), async (req, res) => {
  const member = await deleteMemberById(parseInt(req.params.id, 10));
  if (isFetch(req)) return res.json({ ok: true });
  res.redirect('/main-admin/members?notice=' + encodeURIComponent(!member ? 'Member deleted.' : member.archivedInstead ? `"${member.name}" has accounting history, so they were archived instead of deleted - their invoices and payments are kept.` : `Deleted "${member.name}".`));
});

// A real request: "add an icon that shows sending something. when you
// click it a pop up will appear and ask, do you want to add this name
// tag to the request log? yes, no buttons, close windows." Same queue
// the public routes/name-tag.js form writes to and Design > Print's
// Name Tag Requests panel reads from - see routes/admin-members.js's
// own mirror of this route for Co-op Admin's Member List.
// A real request: "when clicking the icon on member list to send to name
// tags request log the page should not refresh everytime." isFetch mirrors
// routes/admin-members.js's own copy of this same helper (from routes/
// admin-substitutes.js originally) - a fetch() caller (public/js/member-
// name-tag-request.js) gets JSON back instead of the redirect, so the
// click never navigates the page.
function isFetch(req) {
  return req.get('X-Requested-With') === 'fetch';
}

router.post('/:id/request-name-tag', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const member = await db.prepare('SELECT id FROM members WHERE id = ?').get(id);
  if (member) {
    await db
      .prepare("INSERT INTO name_tag_requests (member_id, request_type, day, description) VALUES (?, 'new_tag', 'both', 'Added from Member List by admin')")
      .run(id);
  }
  if (isFetch(req)) return res.json({ ok: true });
  res.redirect('/main-admin/members');
});

// A real request: "Add a text icon to click and a pop up appears
// allowing you type a text message, add an image and send text button
// and close button." Mirrors routes/admin-members.js's own identical
// /members/:id/text route exactly - see that route's own comment for
// the full reasoning (reuses the existing 'text_message' notification
// type Communication's own Text campaign feature already seeded, with
// the same no-portal-account phone fallback Floater/Setup's own text-
// notify routes use).
router.post('/:id/text', memberTextImageUpload.single('image'), async (req, res) => {
  const memberId = parseInt(req.params.id, 10);
  const member = await db.prepare('SELECT id, name, phone FROM members WHERE id = ?').get(memberId);
  if (!member) return res.status(404).json({ ok: false, error: 'Member not found.' });
  if (!member.phone) return res.status(400).json({ ok: false, error: 'This member has no phone on file.' });
  const body = (req.body.message || '').trim();
  if (!body) return res.status(400).json({ ok: false, error: 'A message is required.' });
  // A real request: "Set 160 character length for all texting features
  // across the app."
  if (body.length > smsProvider.MAX_SMS_LENGTH) return res.status(400).json({ ok: false, error: `That message is ${body.length} characters - texts are capped at ${smsProvider.MAX_SMS_LENGTH} characters.` });

  let mediaUrl = null;
  if (req.file) {
    const client = createStorageClient();
    const key = await saveUpload({
      client,
      bucket: MEMBER_TEXT_IMAGE_BUCKET,
      localDir: MEMBER_TEXT_IMAGE_DIR,
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      contentType: req.file.mimetype,
    });
    mediaUrl = urlForUpload({ client, bucket: MEMBER_TEXT_IMAGE_BUCKET, webDir: '/uploads/member-text-images', key });
  }

  const account = await db.prepare("SELECT id FROM member_accounts WHERE member_id = ? AND status = 'active'").get(memberId);
  let status;
  let detail;
  if (account) {
    const notificationId = await notify(account.id, 'text_message', { title: 'Text Message', body, mediaUrl });
    const delivery = await db.prepare("SELECT status, detail FROM notification_deliveries WHERE notification_id = ? AND channel = 'sms'").get(notificationId);
    status = delivery ? delivery.status : 'skipped';
    detail = delivery ? delivery.detail : null;
  } else {
    const result = await smsProvider.send(member.phone, body, mediaUrl);
    status = result.status;
    detail = result.detail;
  }

  res.json({ ok: true, status, detail });
});

router.post('/:id/archive', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await db.prepare('UPDATE members SET active = 0, archived_at = now_text() WHERE id = ?').run(id);
  if (isFetch(req)) return res.json({ ok: true });
  res.redirect('/main-admin/members?notice=' + encodeURIComponent('Member archived.'));
});

// A real request: "next to each members name under archive there
// should be a button that says reactivate to make them a member again
// and remove them from the archive list."
router.post('/:id/unarchive', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await db.prepare('UPDATE members SET active = 1, archived_at = NULL WHERE id = ?').run(id);
  if (isFetch(req)) return res.json({ ok: true });
  res.redirect('/main-admin/members?tab=archive&notice=' + encodeURIComponent('Member reactivated.'));
});

// A real request: "add a lock icon on each member... be able to lock
// members and they won't be able to log in, unless to see and pay their
// account balance" - toggles member_accounts.status to/from 'suspended'
// (middleware/portalAuth.js's own requirePortalAuth confines that status
// to /accounting from here on). A member with no portal account at all
// has nothing to lock - there's no login to block - so this is a no-op
// error rather than silently creating one.
router.post('/:id/lock', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const account = await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(id);
  if (!account) {
    if (isFetch(req)) return res.status(400).json({ ok: false, error: 'This member has no portal account to lock.' });
    return res.redirect('/main-admin/members?error=' + encodeURIComponent('This member has no portal account to lock.'));
  }
  await db.prepare("UPDATE member_accounts SET status = 'suspended' WHERE id = ?").run(account.id);
  if (isFetch(req)) return res.json({ ok: true });
  res.redirect('/main-admin/members?notice=' + encodeURIComponent('Member locked.'));
});

router.post('/:id/unlock', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await db.prepare("UPDATE member_accounts SET status = 'active' WHERE member_id = ? AND status = 'suspended'").run(id);
  if (isFetch(req)) return res.json({ ok: true });
  res.redirect('/main-admin/members?tab=locked&notice=' + encodeURIComponent('Member unlocked.'));
});

module.exports = router;
