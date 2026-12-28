// Main Admin Portal - the platform's own control center, distinct from
// both the single shared Admin login (routes/admin.js, still gates the
// existing Co-op Admin Portal unchanged) and every other new portal.
// Reachable only by an account holding the 'main_admin' role; individual
// sections additionally check a specific permission
// (middleware/portalAuth.js's requirePortalPermission) rather than just
// the role, so a future narrower role (e.g. "Website Editor") can be
// granted access to one section without every route needing a rewrite.
const express = require('express');
const router = express.Router();
const db = require('../db');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { adminCatalogSections, sectionsForRole, familySchoolSections, buildSections, permissionKeysInSections } = require('../utils/portalPageCatalog');
const { sortByPortalSwitcherOrder, findAccountById, findAccountByEmail, verifyPassword, hashPassword, masterAccountId, mainAdminCandidates, setMasterAccountId } = require('../utils/portalAuth');
const events = require('../utils/events');
const babysitters = require('../utils/babysitters');
const photos = require('../utils/photos');
const directory = require('../utils/directory');
const classifieds = require('../utils/classifieds');
const { toCsvRow, sendCsv } = require('../utils/spreadsheet');
const { renderViewToPdf } = require('../utils/pdfRender');
const {
  listAdminPositions,
  addAdminPosition,
  deleteAdminPosition,
  renameAdminPosition,
  permissionIdsForPosition,
  setPositionPermissions,
  addAdminPositionForMember,
  removeAdminPositionForMember,
  setAdminPositionContactEmail,
  membersByAdminPosition,
} = require('../utils/adminPositions');
const { activeMemberOptions } = require('../utils/members');

router.use(requirePortalAuth, requirePortal('main_admin'));

// A real request: "should show a counter of how many families, how
// many parents and how many students." Same active-only convention
// routes/admin.js's own dashboard counters already use.
//
// Item 6 overhaul: "remove accounts by role counting, remove user
// settings [already gear-icon-only per the /settings redirect above] -
// there should be a count display for number of parents, students,
// families, teachers and admins. Then there should be a 2nd count
// display for pending requests such as events requests, babysitter
// approvals, photo submissions, business directory requests, classifieds
// request. Each name should be able to click and go straight to that
// request page." parents/students/families stay on the members table
// (unchanged, pre-existing counters); teachers/admins are portal ROLES
// (member_account_roles/roles), a different concept from members.
// member_type, since there's no 'teacher' member_type in the legacy
// Co-op Admin member model this table also serves.
router.get('/', async (req, res) => {
  // All twelve of these are independent of one another (none reads a
  // value another produced), so they run concurrently instead of as one
  // long sequential await chain - see routes/admin.js's own dashboard for
  // the same fix and the measured before/after on this pattern.
  const [
    pendingCountRow,
    activeCountRow,
    // Families/Parents/Students/Teachers/Admins - shared with the
    // Members page (utils/memberCounts.js), so both always agree.
    counts,
    eventRequests,
    babysitterApprovals,
    photoSubmissions,
    directoryRequests,
    classifiedsRequests,
  ] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS c FROM member_accounts WHERE status = 'pending' AND email_confirmed_at IS NOT NULL AND spam_reason IS NULL").get(),
    db.prepare("SELECT COUNT(*) AS c FROM member_accounts WHERE status = 'active'").get(),
    require('../utils/memberCounts').memberCounts(),
    events.listEvents({ approvalStatus: 'pending' }),
    babysitters.listPendingProfiles(),
    photos.listPendingPhotos(),
    directory.listListings({ status: 'pending' }),
    classifieds.listListings({ status: 'pending' }),
  ]);

  const pendingCount = Number(pendingCountRow.c);
  const activeCount = Number(activeCountRow.c);
  const { familyCount, parentCount, studentCount, teacherCount, adminCount } = counts;

  const eventRequestsCount = eventRequests.length;
  const babysitterApprovalsCount = babysitterApprovals.length;
  const photoSubmissionsCount = photoSubmissions.length;
  const directoryRequestsCount = directoryRequests.length;
  const classifiedsRequestsCount = classifiedsRequests.length;
  // A real request: "Admin must approve all refunds" - refunds waiting on
  // Main Admin > Accounting > Pending Refunds (0 if that can't be read).
  const refundRequestsCount = await require('../utils/refundRequests').pendingCount().catch(() => 0);
  const deleteRequestsCount = await require('../utils/memberDeleteRequests').pendingCount().catch(() => 0);
  const familyHelpRequestsCount = await require('../utils/supportRequests').openCount('family_help').catch(() => 0);
  const natureNewsRequestsCount = (await require('../utils/natureNews').listPending().catch(() => [])).length;

  res.render('main-admin-home', {
    greetingName: await require('../utils/portalAuth').greetingNameForAccount(req.session.portalAccountId),
    title: 'Main Admin',
    refundRequestsCount,
    deleteRequestsCount,
    natureNewsRequestsCount,
    familyHelpRequestsCount,
    pendingCount,
    activeCount,
    familyCount,
    parentCount,
    studentCount,
    teacherCount,
    adminCount,
    eventRequestsCount,
    babysitterApprovalsCount,
    photoSubmissionsCount,
    directoryRequestsCount,
    classifiedsRequestsCount,
  });
});

// A real request: "under main admin portal the users tab should be
// under the settings icon at the top as a file tab" - Users and Website
// (see /website below) both dropped out of the top-level nav (every
// views/main-admin-*.ejs's own navLinks array) and now live only under
// the gear icon (views/partials/portal-nav.ejs's settingsHref).
// Used to be a bare redirect straight to /main-admin/roles - a later
// real request: "clicking on the settings tab should not show subpages.
// instead all subpages should be rows of cards for each setting
// category" replaced that with a real landing page instead, one card per
// destination this gear used to either redirect to or list in its own
// dropdown (views/partials/portal-nav.ejs's old .portal-switcher-details
// menu, now gone in favor of a plain link straight here). No
// requirePortalPermission gate here, same as that old dropdown never
// filtered its own links by permission either - every card is shown,
// each destination page still enforces its own permission on click.
router.get('/settings', (req, res) => {
  res.render('main-admin-settings-hub', { title: 'Settings' });
});

// Security audit (error monitoring): the errors utils/logger.js saved.
router.get('/settings/error-log', requirePortalPermission('manage_website_settings'), async (req, res) => {
  const errors = await db.prepare('SELECT id, created_at, context, message, detail FROM error_events ORDER BY id DESC LIMIT 200').all();
  res.render('main-admin-error-log', { title: 'Error Log', errors, cleared: req.query.cleared === '1', formatTimestamp: require('../utils/dates').formatTimestamp });
});

router.post('/settings/error-log/clear', requirePortalPermission('manage_website_settings'), async (req, res) => {
  await db.prepare('DELETE FROM error_events').run();
  res.redirect('/main-admin/settings/error-log?cleared=1');
});

// A real request: "In settings main admin portal add a card called site
// hits. This will show a calendar and on each day it will show the number
// of people who have gone to or opened the website." utils/siteHits.js.
router.get('/settings/site-hits', requirePortalPermission('manage_website_settings'), async (req, res) => {
  const { todayISO } = require('../utils/dates');
  const today = todayISO();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month || '') ? req.query.month : today.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const counts = await require('../utils/siteHits').countsForMonth(month);
  const firstWeekday = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${month}-${String(d).padStart(2, '0')}`;
    days.push({ day: d, iso, count: counts[iso] || 0, isToday: iso === today, isFuture: iso > today });
  }
  const shift = (delta) => {
    const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  res.render('main-admin-site-hits', {
    title: 'Site Hits',
    month,
    monthLabel: new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    firstWeekday,
    days,
    monthTotal: days.reduce((sum, d) => sum + d.count, 0),
    todayCount: counts[today] || 0,
    showToday: month === today.slice(0, 7),
    prevMonth: shift(-1),
    nextMonth: shift(1),
    isCurrentMonth: month >= today.slice(0, 7),
  });
});

// A real request: "Website settings should be a card under main admin
// portal settings gear and co-op admin portal settings gear" - website
// name, city/state, and where admin notice emails go (utils/websiteSettings.js).
router.get('/settings/website-settings', requirePortalPermission('manage_website_settings'), async (req, res) => {
  const websiteSettings = require('../utils/websiteSettings');
  res.render('website-settings', {
    title: 'Website Settings',
    portal: 'main_admin',
    backHref: '/main-admin/settings',
    actionHref: '/main-admin/settings/website-settings',
    values: await websiteSettings.getWebsiteSettings(),
    notice: req.query.notice || null,
    error: null,
    adminLogin: await adminLoginLocals(req.query.loginError || null),
  });
});

router.post('/settings/website-settings', requirePortalPermission('manage_website_settings'), async (req, res) => {
  const websiteSettings = require('../utils/websiteSettings');
  const result = await websiteSettings.saveWebsiteSettings(req.body);
  if (!result.ok) {
    return res.status(400).render('website-settings', {
      title: 'Website Settings',
      portal: 'main_admin',
      backHref: '/main-admin/settings',
      actionHref: '/main-admin/settings/website-settings',
      values: { ...req.body },
      notice: null,
      error: result.error,
      adminLogin: await adminLoginLocals(null),
    });
  }
  res.redirect('/main-admin/settings/website-settings?notice=' + encodeURIComponent('Website settings saved.'));
});

// A real request: "Social media links are setup under main admin portal" -
// shown in every portal's top bar and the public site footer.
router.get('/settings/social', requirePortalPermission('manage_social_links'), async (req, res) => {
  const social = require('../utils/socialLinks');
  res.render('main-admin-social-links', { title: 'Social Media', networks: social.NETWORKS, links: await social.getSocialLinks(), notice: req.query.notice || null, error: req.query.error || null });
});

router.post('/settings/social', requirePortalPermission('manage_social_links'), async (req, res) => {
  const rejected = await require('../utils/socialLinks').saveSocialLinks(req.body);
  require('../utils/siteAppPages').clearPublicFooterCache();
  if (rejected.length) return res.redirect('/main-admin/settings/social?error=' + encodeURIComponent(`${rejected.join(', ')}: enter the full web address, starting with https://`));
  res.redirect('/main-admin/settings/social?notice=' + encodeURIComponent('Social media links saved.'));
});

// A real request: "Settings on main admin settings to change pricing
// information" - what the public site's Pricing page shows.
router.get('/settings/pricing', requirePortalPermission('manage_pricing'), async (req, res) => {
  res.render('main-admin-pricing', { title: 'Membership Pricing', pricing: await require('../utils/pricing').getPricing(), notice: req.query.notice || null });
});

router.post('/settings/pricing', requirePortalPermission('manage_pricing'), async (req, res) => {
  await require('../utils/pricing').savePricing(req.body);
  res.redirect('/main-admin/settings/pricing?notice=' + encodeURIComponent('Pricing saved - the public Pricing page shows it now.'));
});

// A real request: "Main admin portal, settings gear. Admin login..." and
// later "The main admin portal is now where the master lives." Then:
// "Admin log in under site settings should be for the main admin that
// isn't attached to any member. These settings should be under site
// settings. Not its own card." The Admin Login section of Website
// Settings changes the MASTER Main Admin account's login (utils/
// portalAuth.js masterAccountId), whoever is signed in - and both the
// email and the password change need the master's current password.
const WEBSITE_SETTINGS_URL = '/main-admin/settings/website-settings';
function backToAdminLogin(res, { notice, error }) {
  const q = notice ? 'notice=' + encodeURIComponent(notice) : 'loginError=' + encodeURIComponent(error);
  res.redirect(`${WEBSITE_SETTINGS_URL}?${q}#admin-login`);
}

async function masterAccount() {
  const id = await masterAccountId();
  return id ? findAccountById(id) : null;
}

// Website Settings > Master Admin Login.
async function adminLoginLocals(error) {
  const master = await masterAccount();
  return { email: (master && master.email) || '', masterId: master ? master.id : null, candidates: await mainAdminCandidates(), error };
}

router.get('/admin-login', (req, res) => res.redirect(WEBSITE_SETTINGS_URL + '#admin-login'));

// A real request: "Master admin log in should be called master admin log
// in and should show a list of members marked as admins. Choose from the
// dropdown menu and save which member is the master admin." Handing over
// full control needs the current master's password.
router.post('/admin-login/master', requirePortalPermission('manage_website_settings'), async (req, res) => {
  const master = await masterAccount();
  if (master && !(await verifyPassword(master, req.body.currentPassword))) return backToAdminLogin(res, { error: 'Current master admin password is incorrect.' });
  const newId = parseInt(req.body.masterAccountId, 10);
  if (master && newId === master.id) return backToAdminLogin(res, { notice: 'Master admin unchanged.' });
  if (!(await setMasterAccountId(newId))) return backToAdminLogin(res, { error: 'Choose a member who has the Main Admin role.' });
  const chosen = await findAccountById(newId);
  await require('../utils/auditLog').record(req.portalAccount.id, 'master_admin_changed', 'member_account', newId, `Master admin set to ${chosen ? chosen.email : newId}`);
  backToAdminLogin(res, { notice: `Master admin is now ${chosen ? chosen.email : 'updated'}.` });
});

router.post('/admin-login/email', requirePortalPermission('manage_website_settings'), async (req, res) => {
  const master = await masterAccount();
  if (!master) return backToAdminLogin(res, { error: 'No master admin account was found.' });
  const newEmail = (req.body.newEmail || '').trim();
  if (!(await verifyPassword(master, req.body.currentPassword))) return backToAdminLogin(res, { error: 'Current password is incorrect.' });
  if (!newEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) return backToAdminLogin(res, { error: 'Enter a valid email address.' });
  const taken = await findAccountByEmail(newEmail);
  if (taken && taken.id !== master.id) return backToAdminLogin(res, { error: 'That email is already used by another account.' });
  await db.prepare('UPDATE member_accounts SET email = ? WHERE id = ?').run(newEmail, master.id);
  backToAdminLogin(res, { notice: 'Admin login email updated.' });
});

router.post('/admin-login/password', requirePortalPermission('manage_website_settings'), async (req, res) => {
  const master = await masterAccount();
  if (!master) return backToAdminLogin(res, { error: 'No master admin account was found.' });
  const { currentPassword, newPassword } = req.body;
  if (!(await verifyPassword(master, currentPassword))) return backToAdminLogin(res, { error: 'Current password is incorrect.' });
  if (!newPassword || newPassword.length < 8) return backToAdminLogin(res, { error: 'New password must be at least 8 characters.' });
  if (req.body.confirmPassword !== undefined && req.body.confirmPassword !== newPassword) return backToAdminLogin(res, { error: "The new passwords don't match." });
  await db.prepare('UPDATE member_accounts SET password_hash = ?, session_version = session_version + 1 WHERE id = ?').run(hashPassword(newPassword), master.id);
  if (req.portalAccount && req.portalAccount.id === master.id) {
    const row = await db.prepare('SELECT session_version FROM member_accounts WHERE id = ?').get(master.id);
    req.session.portalSessionVersion = Number(row.session_version) || 0;
  }
  backToAdminLogin(res, { notice: 'Admin login password updated.' });
});

// A real request: "the co-op admin portal settings quicklinks tab
// should also appear under the settings gear on main admin as a tab."
// Open to any Main Admin account (no narrower requirePortalPermission
// gate) - same as Co-op Admin's own Quick Links tab, which every admin
// sees regardless of full-admin status (routes/admin.js's renderSettings).
router.get('/quick-links', (req, res) => {
  res.render('main-admin-quick-links', { title: 'Quick Links' });
});

// --- Admins (moved from Co-op Admin's own Settings > Admins tab - a
// real request: "co-op admin portal. settings gear, admins tab. this
// tab should be located under the main admin portal settings gear as a
// tab. it should not be on co-op admin portal.") ---

// A real request: "one blue button that says add/edit admin position and
// one for printing the admin roster list... you can click on each admin
// position in the list and it will open an edit window. Here you can add
// a member from the drop down list. Add email address, add phone number.
// Then the roles and permissions are listed below... Admin list grid
// show admin position, admin name, phone, email, trash can." rows is one
// entry per (position, member) pair - a position with several leaders
// (the old "Add Leaders" dialog was additive, several people can share
// one title) gets one row per leader; a position with no one assigned
// yet still gets its own single row (member: null) so it stays visible
// and manageable. permissions/positionPermissionIds power each
// position's own "roles and permissions" checkbox grid - confirmed with
// the requester that a permission belongs to the POSITION itself (every
// current and future holder shares it), same shape
// routes/main-admin.js's own POST /roles/:id/permissions already uses
// for role_permissions, just scoped to an admin_position instead.
async function buildAdminRows() {
  const [adminPositions, leadersByPosition] = await Promise.all([listAdminPositions(), membersByAdminPosition()]);
  const rows = [];
  for (const p of adminPositions) {
    const leaders = leadersByPosition[p.id] || [];
    if (leaders.length === 0) rows.push({ position: p, member: null });
    else for (const leader of leaders) rows.push({ position: p, member: leader });
  }
  return { adminPositions, rows, leadersByPosition };
}

async function renderAdmins(req, res, error, notice) {
  const [{ adminPositions, rows, leadersByPosition }, permissions, memberOptions, memberContacts] = await Promise.all([
    buildAdminRows(),
    db.prepare('SELECT * FROM permissions ORDER BY label').all(),
    activeMemberOptions(),
    db.prepare('SELECT id, email, phone FROM members WHERE active = 1').all(),
  ]);
  // Each option carries the member's own email/phone so picking someone
  // in "Add another member" fills those boxes in (public/js/admin-position-member.js).
  const contactById = new Map(memberContacts.map((m) => [m.id, m]));
  const memberOptionsWithContact = memberOptions.map((m) => ({ ...m, email: (contactById.get(m.id) || {}).email || '', phone: (contactById.get(m.id) || {}).phone || '' }));
  // One permission-ids lookup per position, all independent of each
  // other - run concurrently instead of one at a time (a real N+1 when
  // there are more than a couple of admin positions).
  const positionPermissionIdsEntries = await Promise.all(
    adminPositions.map(async (p) => [p.id, await permissionIdsForPosition(p.id)])
  );
  const positionPermissionIds = Object.fromEntries(positionPermissionIdsEntries);
  const permissionByKey = new Map(permissions.map((p) => [p.key, p]));

  // A real request: "this list [on Admins] should include all pages and
  // subpages across the website, sectioned by portal for easy finding" -
  // one combined catalog (Main Admin + every member portal except Co-op
  // Admin, which runs on a separate legacy login) shared by every
  // position's own edit dialog, built once per request rather than once
  // per position (the grant set is the only thing that differs between
  // them - see positionSections below).
  const sections = adminCatalogSections();
  const positionSections = Object.fromEntries(
    adminPositions.map((p) => {
      const granted = new Set(positionPermissionIds[p.id] || []);
      return [p.id, buildSections(sections, permissionByKey, (permId) => granted.has(permId), { manageWording: true })];
    })
  );

  res.render('main-admin-admins', {
    title: 'Admins',
    adminPositions,
    rows,
    leadersByPosition,
    positionSections,
    memberOptions: memberOptionsWithContact,
    error,
    notice,
  });
}

router.get('/admins', requirePortalPermission('manage_users'), async (req, res) => {
  await renderAdmins(req, res, req.query.error || null, req.query.notice || null);
});

// A real request: "all pages/subpages with print, export, import, or
// download buttons should be changed to icons... and have all four" -
// this page only had Print; same rows as the page itself, as a CSV.
router.get('/admins/export.csv', requirePortalPermission('manage_users'), async (req, res) => {
  const { rows } = await buildAdminRows();
  const lines = [toCsvRow(['Admin Position', 'Admin Name', 'Phone', 'Email'])];
  rows.forEach((row) => {
    lines.push(toCsvRow([row.position.title, row.member ? row.member.name : '', (row.member && row.member.phone) || '', (row.member && row.member.email) || '']));
  });
  sendCsv(res, 'admins.csv', lines);
});

router.get('/admins/print', requirePortalPermission('manage_users'), async (req, res) => {
  const { rows } = await buildAdminRows();
  res.render('main-admin-admins-print', { title: 'Admins', rows });
});

router.get('/admins/download.pdf', requirePortalPermission('manage_users'), async (req, res) => {
  const { rows } = await buildAdminRows();
  const pdf = await renderViewToPdf(req, 'main-admin-admins-print', { title: 'Admins', rows });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', 'attachment; filename="admins.pdf"');
  res.send(pdf);
});

// Email/Text screens for the Admins list (a real request: "If you click
// on an email address on the list it opens a screen to send an email and
// select the from and reply to email address. If you click text icon it
// goes to a text screen"). memberIds picks who it goes to - one admin from
// a row's own link, the checked admins from the header icons, or every
// admin when none were checked. Only members who hold an admin position
// can be picked here.
async function adminRecipients(query) {
  const { rows } = await buildAdminRows();
  const byId = new Map();
  for (const row of rows) {
    if (!row.member) continue;
    const entry = byId.get(row.member.id) || { ...row.member, positions: [] };
    entry.positions.push(row.position.title);
    byId.set(row.member.id, entry);
  }
  const wanted = new Set([].concat(query.memberIds || []).map((v) => parseInt(v, 10)).filter(Boolean));
  const all = [...byId.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return wanted.size ? all.filter((m) => wanted.has(m.id)) : all;
}

function adminContactNotice(kind, tally) {
  let msg = `${kind} sent to ${tally.sent} admin${tally.sent === 1 ? '' : 's'}.`;
  if (tally.problems.length) msg += ` Not sent: ${tally.problems.join('; ')}.`;
  return msg;
}

async function renderAdminEmail(req, res, recipients, error, form = {}) {
  const emailSenders = require('../utils/emailSenders');
  res.render('main-admin-admins-email', {
    title: 'Email Admins',
    recipients,
    senderChoices: await emailSenders.senderChoices({ ownEmail: (req.portalAccount && req.portalAccount.email) || null }),
    error,
    form,
  });
}

router.get('/admins/email', requirePortalPermission('manage_users'), async (req, res) => {
  await renderAdminEmail(req, res, await adminRecipients(req.query), null);
});

router.post('/admins/email', requirePortalPermission('manage_users'), async (req, res) => {
  const emailSenders = require('../utils/emailSenders');
  const emailProvider = require('../utils/emailProvider');
  const recipients = await adminRecipients(req.body);
  const subject = String(req.body.subject || '').trim();
  const message = String(req.body.message || '').trim();
  if (!recipients.length || !subject || !message) {
    return renderAdminEmail(req, res, recipients, 'Please add a subject and a message.', { subject, message });
  }
  const from = await emailSenders.pickedFrom(req.body.fromEmail);
  const replyTo = emailSenders.pickedReplyTo(req.body);
  const html = `<p>${escapeAdminHtml(message).replace(/\n/g, '<br>')}</p>`;
  const tally = { sent: 0, problems: [] };
  for (const m of recipients) {
    const out = await emailProvider.send(m.email, subject, html, { from, replyTo });
    if (out.status === 'sent') tally.sent += 1;
    else tally.problems.push(`${m.name}: ${out.detail || out.status}`);
  }
  res.redirect('/main-admin/admins?notice=' + encodeURIComponent(adminContactNotice('Email', tally)));
});

router.get('/admins/text', requirePortalPermission('manage_users'), async (req, res) => {
  const { MAX_SMS_LENGTH } = require('../utils/smsProvider');
  res.render('main-admin-admins-text', { title: 'Text Admins', recipients: await adminRecipients(req.query), maxLength: MAX_SMS_LENGTH, error: null, form: {} });
});

router.post('/admins/text', requirePortalPermission('manage_users'), async (req, res) => {
  const smsProvider = require('../utils/smsProvider');
  const recipients = await adminRecipients(req.body);
  const message = String(req.body.message || '').trim();
  let error = null;
  if (!message) error = 'Please write a message.';
  else if (message.length > smsProvider.MAX_SMS_LENGTH) error = `A text can be at most ${smsProvider.MAX_SMS_LENGTH} characters.`;
  if (error || !recipients.length) {
    return res.render('main-admin-admins-text', { title: 'Text Admins', recipients, maxLength: smsProvider.MAX_SMS_LENGTH, error: error || 'No admins to text.', form: { message } });
  }
  const tally = { sent: 0, problems: [] };
  for (const m of recipients) {
    const out = await smsProvider.send(m.phone, message);
    if (out.status === 'sent') tally.sent += 1;
    else tally.problems.push(`${m.name}: ${out.detail || out.status}`);
  }
  res.redirect('/main-admin/admins?notice=' + encodeURIComponent(adminContactNotice('Text', tally)));
});

function escapeAdminHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// "Add/Edit Admin Position" button - one popup listing every existing
// position with its own rename input + delete, plus a "new position"
// field at the bottom, one Save for all of it - same shape Shop's own
// Add/Edit Category popup already uses (routes/admin-store.js's own
// POST /categories/bulk-save).
router.post('/admins/positions/bulk-save', requirePortalPermission('manage_users'), async (req, res) => {
  const ids = [].concat(req.body.positionId || []);
  const titles = [].concat(req.body.positionTitle || []);
  for (let i = 0; i < ids.length; i++) {
    const renamedTitle = (titles[i] || '').trim();
    if (renamedTitle) await renameAdminPosition(parseInt(ids[i], 10), renamedTitle);
  }
  const newTitle = (req.body.newPositionTitle || '').trim();
  if (newTitle) await addAdminPosition(newTitle);
  await renderAdmins(req, res, null, 'Positions saved.');
});

router.post('/admins/positions/:id/delete', requirePortalPermission('manage_users'), async (req, res) => {
  await deleteAdminPosition(parseInt(req.params.id, 10));
  await renderAdmins(req, res, null, 'Position removed.');
});

// Each admin position's own edit window. A chosen member is ADDED (same
// additive "never replaces whoever else already holds this position"
// behavior the old Add Leaders dialog had) - re-selecting someone who
// already holds it is a harmless no-op, letting this same dropdown also
// double as "update this existing leader's contact info" without a
// separate control. Permissions replace the position's whole set.
// A blank Email/Phone box leaves the member's saved one alone rather than
// erasing it.
async function saveAdminContact(memberId, email, phone) {
  const e = String(email || '').trim();
  const ph = String(phone || '').trim();
  if (e) await db.prepare('UPDATE members SET email = ? WHERE id = ?').run(e, memberId);
  if (ph) await db.prepare('UPDATE members SET phone = ? WHERE id = ?').run(ph, memberId);
}

router.post('/admins/positions/:id/update', requirePortalPermission('manage_users'), async (req, res) => {
  const positionId = parseInt(req.params.id, 10);
  // De-duplicated - see the identical fix and comment on POST
  // /roles/:id/permissions above.
  const permissionIds = [...new Set([].concat(req.body.permissionIds || []).map((v) => parseInt(v, 10)).filter(Boolean))];
  await setPositionPermissions(positionId, permissionIds);

  // A real request: "click on each admin position, it should show the
  // member and contact information for that member and the ability to
  // add another member. Adding an email for the contact email for
  // contact admins is not saving" - every member already holding this
  // position now has their own Email/Phone/Contact Email boxes (filled
  // in with what's saved), so a contact email saves without re-picking
  // the member from the dropdown.
  const holderIds = [].concat(req.body.holderId || []);
  const holderEmails = [].concat(req.body.holderEmail || []);
  const holderPhones = [].concat(req.body.holderPhone || []);
  for (let i = 0; i < holderIds.length; i++) {
    const holderId = parseInt(holderIds[i], 10);
    if (!holderId) continue;
    await saveAdminContact(holderId, holderEmails[i], holderPhones[i]);
  }

  const memberId = req.body.memberId ? parseInt(req.body.memberId, 10) : null;
  if (memberId) {
    await addAdminPositionForMember(memberId, positionId);
    await saveAdminContact(memberId, req.body.email, req.body.phone);
  }
  // One Contact Email for the whole position (a real request: "should be a
  // single setting for that admin position below the member information").
  if (req.body.positionContactEmail !== undefined) await setAdminPositionContactEmail(positionId, req.body.positionContactEmail);

  await renderAdmins(req, res, null, 'Saved.');
});

router.post('/admins/positions/:positionId/members/:memberId/remove', requirePortalPermission('manage_users'), async (req, res) => {
  await removeAdminPositionForMember(parseInt(req.params.memberId, 10), parseInt(req.params.positionId, 10));
  await renderAdmins(req, res, null, 'Leader removed.');
});

// --- Roles & Permissions (read-focused for this pass - see each role's
// permission checkboxes for the one mutation this screen supports) ---

router.get('/roles', requirePortalPermission('manage_roles'), async (req, res) => {
  const roles = await db.prepare('SELECT * FROM roles ORDER BY label').all();
  const permissions = await db.prepare('SELECT * FROM permissions ORDER BY label').all();
  const permissionByKey = new Map(permissions.map((p) => [p.key, p]));
  const grants = await db.prepare('SELECT role_id, permission_id FROM role_permissions').all();
  const grantedByRole = new Map();
  grants.forEach((g) => {
    if (!grantedByRole.has(g.role_id)) grantedByRole.set(g.role_id, new Set());
    grantedByRole.get(g.role_id).add(g.permission_id);
  });

  // A real request: "these permissions should not be about being able
  // to manage these different pages and elements. It should be
  // permission to view each of these pages and subpages" - each role's
  // own dialog is now scoped to ONLY that role's own portal page
  // catalog (utils/portalPageCatalog.js's sectionsForRole), instead of
  // the same flat, every-permission list every role used to show
  // regardless of relevance.
  const roleSections = Object.fromEntries(
    roles.map((role) => {
      const granted = grantedByRole.get(role.id) || new Set();
      return [role.id, buildSections(sectionsForRole(role.key), permissionByKey, (permId) => granted.has(permId))];
    })
  );

  // A real request: "Family school management is its own portal." No DB
  // role of its own (see utils/portalPageCatalog.js's own comment) - a
  // synthetic card built from the same 'parent' role's own grants but a
  // separate, Family-School-only catalog.
  const parentRole = roles.find((r) => r.key === 'parent');
  const parentGranted = parentRole ? grantedByRole.get(parentRole.id) || new Set() : new Set();
  const familySchoolSection = parentRole ? buildSections(familySchoolSections(), permissionByKey, (permId) => parentGranted.has(permId)) : [];

  // A real request: "Portal permissions page order should be the same
  // as portal choosing order." Same order the Portal Switcher itself
  // uses (utils/portalAuth.js's own PORTAL_SWITCHER_CARD_ORDER/
  // sortByPortalSwitcherOrder) - family_school has no DB role to sort
  // alongside the real ones, so it's spliced in here as its own display
  // item first, then the whole list is sorted together by that one
  // shared order (parent, teacher, family_school, main_admin,
  // coop_admin, student), rather than hardcoding "right after Parent"
  // the way this screen used to.
  const displayItems = roles.map((role) => ({ kind: 'role', role, key: role.key }));
  if (parentRole) displayItems.push({ kind: 'family_school', key: 'family_school' });
  const orderedDisplayItems = sortByPortalSwitcherOrder(displayItems, (item) => item.key);

  res.render('main-admin-roles', {
    title: 'Portal Permissions',
    displayItems: orderedDisplayItems,
    roleSections,
    parentRoleId: parentRole ? parentRole.id : null,
    familySchoolSection,
    notice: req.query.notice || null,
  });
});

router.post('/roles/:id/permissions', requirePortalPermission('manage_roles'), async (req, res) => {
  const roleId = parseInt(req.params.id, 10);
  const role = await db.prepare('SELECT * FROM roles WHERE id = ?').get(roleId);
  // De-duplicated - a page/subpage whose underlying permission is
  // shared by more than one checkbox in the same dialog (see
  // utils/portalPageCatalog.js's own comment on Photos/Publications/
  // Nature News and Business/Member Directory) can otherwise submit the
  // same permissionId twice, which would violate role_permissions' own
  // (role_id, permission_id) primary key below.
  const permissionIds = [...new Set([].concat(req.body.permissionIds || []).map((v) => parseInt(v, 10)).filter(Boolean))];

  // A real request: "Family school management is its own portal" - its
  // own dialog is a SEPARATE form from the Parent role's own (see
  // views/main-admin-roles.ejs), but both save against this exact same
  // 'parent' role, since Family School Management has no DB role of its
  // own. A plain full replace (delete every row this role holds, then
  // re-insert only whatever THIS form submitted) would silently wipe out
  // whichever of the two dialogs wasn't the one just saved. This form's
  // own `scope` field (absent for every other role, and for Parent's own
  // primary dialog) says which catalog it's allowed to touch - the
  // delete/insert below only ever reaches permission ids that catalog
  // actually contains, leaving the other dialog's own grants on this
  // same role completely untouched.
  const scopeSections = req.body.scope === 'family_school' ? familySchoolSections() : sectionsForRole(role ? role.key : null);
  const scopeKeys = permissionKeysInSections(scopeSections);
  const scopedPermissionIds = scopeKeys.length
    ? new Set((await db.prepare(`SELECT id FROM permissions WHERE key IN (${scopeKeys.map(() => '?').join(',')})`).all(...scopeKeys)).map((p) => p.id))
    : new Set();
  const finalPermissionIds = permissionIds.filter((id) => scopedPermissionIds.has(id));

  await db.withTransaction(async (tx) => {
    if (scopedPermissionIds.size > 0) {
      const placeholders = [...scopedPermissionIds].map(() => '?').join(',');
      await tx.prepare(`DELETE FROM role_permissions WHERE role_id = ? AND permission_id IN (${placeholders})`).run(roleId, ...scopedPermissionIds);
    }
    for (const permissionId of finalPermissionIds) {
      await tx.prepare('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(roleId, permissionId);
    }
  });

  res.redirect('/main-admin/roles?notice=' + encodeURIComponent('Permissions updated.'));
});

// --- Website content ---
// Moved to routes/admin-website.js (a sibling router at /main-admin/
// website, same shape as adminEventsRouter) - a real request: "edit the
// entire homepage like you would on Spotify or wix" rebuilt the old
// single "Homepage Content" form here into a real drag-and-drop block
// builder, big enough to warrant its own file rather than growing this
// one further. The old /website/announcements/:id/delete route was
// already dead - nothing in this app linked to it any more (public
// homepage announcements are created AND deleted from the Announcements
// tab itself, routes/main-admin-announcements.js) - so it wasn't carried
// over.

// --- FAQ (moved off the Website page onto its own Settings tab - a real
// request: "faq should be it's own tab under settings, not under website
// tab.") ---

router.get('/faq', requirePortalPermission('manage_website'), async (req, res) => {
  const faqs = await db.prepare('SELECT f.*, c.name AS "categoryName" FROM faqs f LEFT JOIN faq_categories c ON c.id = f.category_id ORDER BY f.position, f.id').all();
  const categories = await db.prepare('SELECT * FROM faq_categories ORDER BY name').all();
  res.render('main-admin-faq', { title: 'FAQ', faqs, categories, notice: req.query.notice || null });
});

router.post('/faq/add', requirePortalPermission('manage_website'), async (req, res) => {
  const question = (req.body.question || '').trim();
  const answer = (req.body.answer || '').trim();
  if (!question || !answer) return res.redirect('/main-admin/faq?notice=' + encodeURIComponent('Question and answer are required.'));
  const categoryId = req.body.categoryId ? parseInt(req.body.categoryId, 10) : null;
  const position = Number((await db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM faqs').get()).p) + 1;
  await db.prepare('INSERT INTO faqs (question, answer, position, category_id) VALUES (?, ?, ?, ?)').run(question, answer, position, categoryId);
  res.redirect('/main-admin/faq?notice=' + encodeURIComponent('FAQ added.'));
});

router.post('/faq/:id/delete', requirePortalPermission('manage_website'), async (req, res) => {
  await db.prepare('DELETE FROM faqs WHERE id = ?').run(req.params.id);
  res.redirect('/main-admin/faq?notice=' + encodeURIComponent('FAQ removed.'));
});

// "Add/Edit Category" popup - same shape as the Shop's own
// POST /store/categories/bulk-save (routes/admin-store.js): one submit
// renames every changed row (categoryId[i]/categoryName[i] parallel
// arrays) and, if filled in, also creates the new category.
router.post('/faq/categories/bulk-save', requirePortalPermission('manage_website'), async (req, res) => {
  const ids = [].concat(req.body.categoryId || []);
  const names = [].concat(req.body.categoryName || []);
  for (let i = 0; i < ids.length; i++) {
    const name = (names[i] || '').trim();
    if (name) await db.prepare('UPDATE faq_categories SET name = ? WHERE id = ?').run(name, ids[i]);
  }
  const newName = (req.body.newCategoryName || '').trim();
  if (newName) await db.prepare('INSERT INTO faq_categories (name) VALUES (?)').run(newName);
  res.redirect('/main-admin/faq?notice=' + encodeURIComponent('Categories saved.'));
});

router.post('/faq/categories/:id/delete', requirePortalPermission('manage_website'), async (req, res) => {
  await db.prepare('DELETE FROM faq_categories WHERE id = ?').run(req.params.id);
  res.redirect('/main-admin/faq?notice=' + encodeURIComponent('Category removed.'));
});

module.exports = router;
