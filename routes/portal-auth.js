// Login/registration for the new member portal platform - see
// utils/portalAuth.js and middleware/portalAuth.js for the account/role
// model this drives. Completely separate from the single shared Admin
// login (routes/admin.js) and the kiosk's own no-login trust model.
const express = require('express');
const router = express.Router();
const db = require('../db');
const { findAccountByEmail, verifyPassword, hashPassword, memberForAccount, familyForAccount, sortByPortalSwitcherOrder, loginEmailTaken, syncLoginEmail } = require('../utils/portalAuth');
const { generateMemberCode, setPrimaryParent } = require('../utils/members');
const { savePhotoFile: saveMemberPhotoFile, deletePhotoFile: deleteMemberPhotoFile } = require('../utils/memberPhoto');
const { createPersistentLimiter } = require('../utils/persistentRateLimit');
const passwordReset = require('../utils/passwordReset');
const { GRADE_OPTIONS } = require('../utils/membership');
const { CLASS_DAY_LABELS_FULL } = require('../utils/classSchedule');
const { memberScheduleCards, resolveScheduleSemester, CARD_WIDTH: SCHEDULE_CARD_WIDTH, CARD_HEIGHT: SCHEDULE_CARD_HEIGHT } = require('../utils/memberScheduleCards');
const { sendMemberSchedules } = require('../utils/memberScheduleOutput');
const { isValidISODate, formatDateLongNoWeekday, todayISO } = require('../utils/dates');
const { portalStatusForMembers, sectionIdsForMembers } = require('../utils/portalPermissions');
const membershipHandbook = require('../utils/membershipHandbook');
const membershipFormFields = require('../utils/membershipFormFields');
const path = require('path');
const fs = require('fs');
const { createStorageClient, redirectToSignedUrl } = require('../utils/storage');
const { uploadIntakePhotos, savePhotoFile, parseArrayField } = require('../utils/memberIntake');
const membershipApplicationForm = require('../utils/membershipApplicationForm');
const membershipPolicies = require('../utils/membershipPolicies');
const membershipApprovals = require('../utils/membershipApprovals');
const spamGuard = require('../utils/spamGuard');
const { collectAnswers } = require('../utils/customFormAnswers');
const multer = require('multer');
const { imageFileFilter, lessonAttachmentFileFilter } = require('../utils/uploads');

// /register's own upload step: photos stay images-only, while a File
// Upload question from Members > Membership Form (posted as field_<id>)
// takes the same documents/images custom forms do.
const registerUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => (/^field_\d+$/.test(file.fieldname) ? lessonAttachmentFileFilter : imageFileFilter)(req, file, cb),
});
function uploadRegistration(req, res, next) {
  registerUpload.any()(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') return res.redirect('/register?error=' + encodeURIComponent('That file is too large - uploads are limited to 5MB.'));
    next(err);
  });
}
const { familyEditSections, applyFamilyEditSubmission, saveOwnSmsConsent } = require('../utils/memberFamilyEdit');

// Security audit: counted in the database (utils/persistentRateLimit.js)
// so it holds across Netlify instances. Two counters: 8 wrong passwords
// for one email locks that email for 15 minutes (stops guessing one
// parent's password), and 30 from one network address locks that
// address (stops trying many emails) - set higher than the per-email
// limit because a whole co-op building shares one public address.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const emailLoginLimiter = createPersistentLimiter({ name: 'login-email', windowMs: LOGIN_WINDOW_MS, maxAttempts: 8 });
const ipLoginLimiter = createPersistentLimiter({ name: 'login-ip', windowMs: LOGIN_WINDOW_MS, maxAttempts: 30 });

// Security audit: a fresh session id at sign-in, so a session id an
// attacker planted or saw before login is worthless after it.
function regenerateSession(req) {
  return new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
}

// Only ever redirect back to a path within this app - same reasoning as
// routes/admin.js's own safeNext.
function safeNext(value) {
  if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')) return value;
  return '/portal';
}

router.get('/login', (req, res) => {
  if (req.portalAccount) return res.redirect(safeNext(req.query.next));
  // Keep the sign-in page out of search results (ISS-0049).
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.locals.noindex = true;
  res.render('portal-login', { title: 'Member Login', error: null, notice: req.query.notice || null, next: safeNext(req.query.next) });
});

router.post('/login', async (req, res) => {
  const next = safeNext(req.body.next);
  const email = (req.body.email || '').trim();
  if ((await ipLoginLimiter.isRateLimited(req.ip)) || (email && (await emailLoginLimiter.isRateLimited(email)))) {
    return res.render('portal-login', { title: 'Member Login', error: 'Too many login attempts. Please wait a few minutes and try again.', notice: null, next });
  }

  const account = await findAccountByEmail(email);
  const passwordOk = account && (await verifyPassword(account, req.body.password));
  if (!account || !passwordOk) {
    await ipLoginLimiter.recordFailure(req.ip);
    if (email) await emailLoginLimiter.recordFailure(email);
    return res.render('portal-login', { title: 'Member Login', error: 'Incorrect email or password.', notice: null, next });
  }
  await emailLoginLimiter.recordSuccess(email);

  // Security (ACC-019): someone whose member record was archived can't sign in.
  if (await require('../middleware/portalAuth').isArchivedAccount(account)) {
    return res.render('portal-login', { title: 'Member Login', error: 'This account is no longer active. Please contact the co-op if you think this is a mistake.', notice: null, next });
  }

  if (account.status === 'pending') {
    return res.render('portal-login', {
      title: 'Member Login',
      error: "Your registration is still awaiting admin approval. We'll email you once it's been reviewed.",
      notice: null,
      next,
    });
  }
  // A real request: "Website should offer app download upon first sign
  // in" - no last_login_at yet means this is the account's first sign-in.
  const firstSignIn = !account.last_login_at;
  await db.prepare('UPDATE member_accounts SET last_login_at = now_text() WHERE id = ?').run(account.id);
  // Section Co-op Teacher Portal access is brought up to date at sign-in
  // (utils/sections.js - parents only), so it never waits for the daily run.
  if (account.member_id) await require('../utils/sections').syncSectionTeacherAccess({ memberId: account.member_id });
  await regenerateSession(req);
  req.session.portalAccountId = account.id;
  req.session.portalSessionVersion = Number(account.session_version) || 0;
  if (firstSignIn && account.status !== 'suspended') req.session.offerAppInstall = true;
  // Security audit: accounts an admin creates (and the first Main Admin)
  // start with the shared default password. Anyone signing in with it
  // must choose their own before going anywhere else (server.js's
  // mustChangePassword gate), or anyone who knew a member's email could
  // sign in as them.
  if (isDefaultPassword(req.body.password) && (!process.env.NODE_TEST_CONTEXT || process.env.ENFORCE_PASSWORD_CHANGE === '1')) {
    req.session.mustChangePassword = true;
    return res.redirect('/change-password?next=' + encodeURIComponent(account.status === 'suspended' ? '/accounting?locked=1' : next));
  }
  // A real request: "After a member signs in on the homepage, they
  // should not be asked again to sign into any portal pages. Not even
  // main admin or co-op admin... Nobody should get access to the single
  // master admin session. Co-op admin portal shouldn't be locked behind
  // that log in either." The Co-op Admin portal card still points at
  // /admin, but middleware/requireAdmin.js/requireFullAdmin.js now let a
  // coop_admin-role account straight in on this same portal session - no
  // separate login screen, and nothing here ever touches
  // req.session.adminId (the single master Admin's own, still exclusive
  // to someone who actually signed in as it at /admin/login).
  //
  // A real request: "be able to lock members and they won't be able to
  // log in, unless to see and pay their account balance" - a 'suspended'
  // (Locked) account now DOES get a session (middleware/portalAuth.js's
  // own requirePortalAuth confines it to /accounting from there), rather
  // than being blocked at login outright the way it used to be.
  res.redirect(account.status === 'suspended' ? '/accounting?locked=1' : next);
});

// Security (ACC-023): a password change signs out every OTHER session of
// that account (member_accounts.session_version); the one making the
// change stays signed in.
async function keepThisSession(req, accountId) {
  const row = await db.prepare('SELECT session_version FROM member_accounts WHERE id = ?').get(accountId);
  if (row && req.session) req.session.portalSessionVersion = Number(row.session_version) || 0;
}

// --- Required password change (security audit). The shared default
// password every admin-created account starts with can't stay in use.
const DEFAULT_PASSWORDS = ['changeme123'];
function isDefaultPassword(password) {
  return DEFAULT_PASSWORDS.includes(String(password || ''));
}

router.get('/change-password', (req, res) => {
  if (!req.session || !req.session.portalAccountId) return res.redirect('/login');
  res.render('portal-change-password', { title: 'Choose a New Password', error: null, next: safeNext(req.query.next), required: Boolean(req.session.mustChangePassword) });
});

router.post('/change-password', async (req, res) => {
  if (!req.session || !req.session.portalAccountId) return res.redirect('/login');
  const next = safeNext(req.body.next);
  const password = String(req.body.password || '');
  const fail = (error) => res.render('portal-change-password', { title: 'Choose a New Password', error, next, required: Boolean(req.session.mustChangePassword) });
  if (password.length < 8) return fail('Your new password must be at least 8 characters.');
  if (isDefaultPassword(password)) return fail('Please choose a password of your own, not the default one.');
  if (password !== String(req.body.confirmPassword || '')) return fail("The two passwords don't match.");
  await db.prepare('UPDATE member_accounts SET password_hash = ?, session_version = session_version + 1 WHERE id = ?').run(hashPassword(password), req.session.portalAccountId);
  await keepThisSession(req, req.session.portalAccountId);
  req.session.mustChangePassword = false;
  res.redirect(next);
});

// --- Password reset (utils/passwordReset.js). A real request: "Add the
// password reset." Same answer whether or not the email has an account.
const resetIpLimiter = createPersistentLimiter({ name: 'reset-ip', windowMs: LOGIN_WINDOW_MS, maxAttempts: 10 });
const resetEmailLimiter = createPersistentLimiter({ name: 'reset-email', windowMs: LOGIN_WINDOW_MS, maxAttempts: 3 });
const RESET_SENT_NOTICE = "If that email belongs to a member account, we've sent a link to reset your password. Check your inbox (and spam folder).";

router.get('/forgot-password', (req, res) => {
  res.render('portal-forgot-password', { title: 'Forgot Password', error: null, notice: null });
});

router.post('/forgot-password', async (req, res) => {
  const email = (req.body.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.render('portal-forgot-password', { title: 'Forgot Password', error: 'Enter the email you log in with.', notice: null });
  }
  if ((await resetIpLimiter.isRateLimited(req.ip)) || (await resetEmailLimiter.isRateLimited(email.toLowerCase()))) {
    return res.render('portal-forgot-password', { title: 'Forgot Password', error: 'Too many reset requests. Please wait a few minutes and try again.', notice: null });
  }
  await resetIpLimiter.recordFailure(req.ip);
  await resetEmailLimiter.recordFailure(email.toLowerCase());
  try {
    await passwordReset.requestReset(email, req);
  } catch (err) {
    console.error('Password reset request failed:', err.message);
  }
  res.render('portal-forgot-password', { title: 'Forgot Password', error: null, notice: RESET_SENT_NOTICE });
});

router.get('/reset-password', async (req, res) => {
  const token = String(req.query.token || '');
  const account = await passwordReset.accountForToken(token);
  res.render('portal-reset-password', { title: 'Reset Password', token, valid: !!account, error: null });
});

router.post('/reset-password', async (req, res) => {
  const token = String(req.body.token || '');
  const password = String(req.body.password || '');
  if (password !== String(req.body.confirmPassword || '')) {
    return res.render('portal-reset-password', { title: 'Reset Password', token, valid: !!(await passwordReset.accountForToken(token)), error: "The two passwords don't match." });
  }
  if (isDefaultPassword(password)) {
    return res.render('portal-reset-password', { title: 'Reset Password', token, valid: !!(await passwordReset.accountForToken(token)), error: 'Please choose a password of your own, not the default one.' });
  }
  const result = await passwordReset.resetPassword(token, password);
  if (!result.ok) {
    return res.render('portal-reset-password', { title: 'Reset Password', token, valid: !!(await passwordReset.accountForToken(token)), error: result.error });
  }
  await emailLoginLimiter.recordSuccess(result.account.email);
  res.redirect('/login?notice=' + encodeURIComponent('Your password has been reset. Log in with your new password.'));
});

// A real request: "When you log out of website it should go back to the
// homepage" - the public homepage at /. Training opened from a portal
// signs out with it.
router.post('/logout', (req, res) => {
  req.session.portalAccountId = null;
  req.session.trainingMemberId = null;
  res.redirect('/');
});

// A real request: "add an option to upload the policy handbook as a
// document, pdf, etc." - genuinely public (no login), same reasoning as
// routes/documents.js's own public /documents/:token/file: a prospective
// family reading the handbook on /register isn't signed in yet.
const HANDBOOK_FILE_BUCKET = 'documents';
const HANDBOOK_FILE_DIR = path.join(__dirname, '..', 'public', 'uploads', 'documents');
router.get('/handbook-file', async (req, res) => {
  const file = await membershipHandbook.getHandbookFile();
  if (!file) return res.status(404).send('Not found');
  const client = createStorageClient();
  let buffer;
  if (client) {
    try {
      return await redirectToSignedUrl(res, client, HANDBOOK_FILE_BUCKET, file.key);
    } catch {
      return res.status(404).send('Not found');
    }
  } else {
    const filePath = path.join(HANDBOOK_FILE_DIR, file.key);
    if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
    buffer = fs.readFileSync(filePath);
  }
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${file.originalName.replace(/"/g, '')}"`);
  res.send(buffer);
});

// A real request: "Membership form will not have a box view of the
// membership policy. Just the link with check box next to it." The
// handbook text (Members > Settings > Policy Handbook) on its own public
// page, opened from that link on /register.
router.get('/membership-policy-handbook', async (req, res) => {
  res.render('portal-policy-handbook', {
    title: 'Group Policy Handbook',
    handbookHtml: await membershipHandbook.getHandbookHtml(),
    handbookFile: await membershipHandbook.getHandbookFile(),
  });
});

// The Refund Policy (Members > Settings > Refund Policy) - its own public
// page and uploaded file, linked from the application's Refund Policy
// checkbox.
router.get('/membership-refund-policy', async (req, res) => {
  res.render('portal-refund-policy', {
    title: 'Refund Policy',
    refundPolicyHtml: await membershipHandbook.getRefundPolicyHtml(),
    refundPolicyFile: await membershipHandbook.getRefundPolicyFile(),
  });
});
router.get('/membership-refund-policy-file', async (req, res) => {
  const file = await membershipHandbook.getRefundPolicyFile();
  if (!file) return res.status(404).send('Not found');
  const client = createStorageClient();
  if (client) {
    try {
      return await redirectToSignedUrl(res, client, HANDBOOK_FILE_BUCKET, file.key);
    } catch {
      return res.status(404).send('Not found');
    }
  }
  const filePath = path.join(HANDBOOK_FILE_DIR, file.key);
  if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${file.originalName.replace(/"/g, '')}"`);
  res.send(fs.readFileSync(filePath));
});

// 10DLC compliance - a real Telnyx campaign review rejection: "no privacy
// policy link was provided... /privacy and /privacy-policy return 404,
// and no privacy verbiage exists on any reachable page of the portal."
// Public (no login), same reasoning as /handbook-file above - linked
// from the SMS opt-in checkbox on /register, which is itself public.
router.get('/privacy-policy', (req, res) => {
  res.render('portal-privacy-policy', { title: 'Privacy Policy', lastUpdated: new Date().toISOString().slice(0, 10) });
});

// 10DLC compliance - Telnyx's own compliance guide: "Privacy Policy and
// Terms links should be included in the registration, and Terms must be
// a link or on-page text rather than a pop-up." Public (no login), same
// reasoning as /privacy-policy above.
router.get('/terms-and-conditions', (req, res) => {
  res.render('portal-terms', { title: 'Terms and Conditions', lastUpdated: new Date().toISOString().slice(0, 10) });
});

// A real request: the "Request Membership Form" quick link under Main
// Admin's own Settings hub always bounced straight to the portal picker
// instead of showing the form, since a Main Admin is necessarily logged
// in - the real "already logged in, don't let someone re-register"
// protection below is still exactly right for every other already-
// registered account (a parent/student/teacher clicking a stale
// bookmark), just not for Main Admin previewing/screenshotting this
// public page (e.g. for a Telnyx 10DLC campaign submission).
function isMainAdmin(req) {
  return (req.portalRoles || []).some((r) => r.key === 'main_admin');
}

// Admins open the form from Quick Links (Main Admin and Co-op Admin), so
// either admin role sees the form instead of the portal picker.
function isAdminViewer(req) {
  return (req.portalRoles || []).some((r) => r.key === 'main_admin' || r.key === 'coop_admin');
}

// Everything /register shows besides the family's own typed values.
async function registerPageData() {
  const paymentInfo = await membershipHandbook.getPaymentInfo();
  return {
    handbookHtml: await membershipHandbook.getHandbookHtml(),
    handbookFile: await membershipHandbook.getHandbookFile(),
    refundPolicyHtml: await membershipHandbook.getRefundPolicyHtml(),
    refundPolicyFile: await membershipHandbook.getRefundPolicyFile(),
    hasRefundPolicy: await membershipHandbook.hasRefundPolicy(),
    paymentInfo,
    paymentDueMessage: membershipHandbook.paymentDueMessage(paymentInfo.dueDays),
    parentFields: await membershipFormFields.listFields('parent'),
    childFields: await membershipFormFields.listFields('child'),
    generalFields: await membershipFormFields.listFields('general'),
    ...(await membershipApplicationForm.forRegisterPage()),
    membershipPolicyList: await membershipPolicies.listPolicies(),
    signatureStyles: membershipPolicies.SIGNATURE_STYLES,
    todayIso: todayISO(),
  };
}

router.get('/register', async (req, res) => {
  if (req.portalAccount && !isAdminViewer(req)) return res.redirect('/portal');
  res.render('portal-register', {
    title: 'Request Membership',
    error: null,
    formValues: {},
    children: [],
    additionalParents: [],
    ...(await registerPageData()),
  });
});

async function renderRegisterError(res, error, formValues, children, additionalParents) {
  return res.render('portal-register', {
    title: 'Request Membership',
    error,
    formValues,
    children,
    additionalParents,
    ...(await registerPageData()),
  });
}

// Self-registration creates a real member_accounts row with status
// 'pending' - it grants NO portal access on its own. A Main Admin must
// review and approve it (Main Admin Portal > Users), same trust model as
// the existing paper/admin-entered Membership Form this mirrors. If the
// email matches an existing member profile already in the system (e.g.
// someone the co-op already added by hand before self-service existed),
// the new login links to that same profile instead of creating a
// duplicate person.
//
// A real request: capture the family's children in this same submission
// (instead of a parent registering, then somehow separately getting each
// child added later) and, optionally per child, give that child their
// own portal login too - a family with kids old enough to want their own
// student-portal access shouldn't need a Main Admin to hand-create every
// one of those accounts one at a time (though a Main Admin still can,
// from Users > Create Account, for a member who didn't self-register).
router.post('/register', uploadRegistration, async (req, res) => {
  // Spam and robot protection (utils/spamGuard.js) - not for an admin
  // filling the form in for a family (Add Member).
  const adminViewer = isAdminViewer(req);
  if (!adminViewer && spamGuard.isTrapped(req.body)) {
    return res.render('portal-register-submitted', { title: 'Registration Submitted', childLoginCount: 0, checkEmail: true });
  }
  if (!adminViewer && (await spamGuard.tooManySubmissions('membership', req))) {
    return res.status(429).render('portal-register', {
      title: 'Request Membership',
      error: 'Too many membership requests have come from this connection. Please try again in an hour.',
      formValues: {},
      children: [],
      additionalParents: [],
      ...(await registerPageData()),
    });
  }
  const firstName = (req.body.firstName || '').trim();
  const lastName = (req.body.lastName || '').trim();
  const email = (req.body.email || '').trim();
  const phone = (req.body.phone || '').trim();
  const smsOptIn = req.body.smsOptIn === '1';
  const password = req.body.password || '';
  // "Under first parent/guardian it should have address 1, address 2,
  // city, state, zip code."
  const address = (req.body.address || '').trim();
  const address2 = (req.body.address2 || '').trim();
  const city = (req.body.city || '').trim();
  const state = (req.body.state || '').trim();
  const zip = (req.body.zip || '').trim();
  const formValues = { firstName, lastName, email, phone, address, address2, city, state, zip, customFields: req.body.customFields, signatureName: req.body.signatureName, signatureStyle: req.body.signatureStyle, signedDate: req.body.signedDate, membershipPolicyIds: [].concat(req.body.membershipPolicyIds || []).map(String) };

  const rawChildren = parseArrayField(req.body, 'children').map((c, index) => ({ ...c, index }));
  // A blank block the visitor never filled in (or removed down to zero
  // fields client-side) is dropped rather than rejected - children are
  // entirely optional on this form, unlike the admin Membership Form's
  // "at least one child" requirement.
  const children = rawChildren.filter((c) => c && ((c.firstName || '').trim() || (c.lastName || '').trim()));
  // What re-renders the form on a validation error - every submitted
  // block (even ones about to fail validation) so nothing the visitor
  // already typed gets lost, but never their password.
  const childrenForRerender = rawChildren.map((c) => ({ ...c, loginPassword: '', loginPasswordConfirm: '' }));

  // "There is a +child button. There should also be an add adult
  // button." Same optional, drop-if-blank treatment as a child block. A
  // later real request ("add check box for give this parent their own
  // portal log in") gave each additional adult the same wantsLogin
  // toggle a child block already had - see partials/register-adult-
  // fields.ejs's own header comment for why there's no separate login-
  // email field here (the Email field already in that same block is
  // reused as the login email).
  const rawAdults = parseArrayField(req.body, 'additionalParents').map((a, index) => ({ ...a, index }));
  const additionalParents = rawAdults.filter((a) => a && ((a.firstName || '').trim() || (a.lastName || '').trim()));
  // Same never-echo-the-password treatment as childrenForRerender above.
  const adultsForRerender = rawAdults.map((a) => ({ ...a, loginPassword: '', loginPasswordConfirm: '' }));

  if (!firstName || !lastName || !email || !password) {
    return renderRegisterError(res, 'All fields are required.', formValues, childrenForRerender, adultsForRerender);
  }
  if (password.length < 8) {
    return renderRegisterError(res, 'Password must be at least 8 characters.', formValues, childrenForRerender, adultsForRerender);
  }
  if (password !== req.body.confirmPassword) {
    return renderRegisterError(res, 'Passwords do not match.', formValues, childrenForRerender, adultsForRerender);
  }
  // A real request: "can't submit application without checking the
  // box" (having read the Policy Handbook). The checkbox itself is
  // disabled client-side until the visitor scrolls through the whole
  // handbook (public/js/portal-register-form.js) - checked again here
  // since a disabled attribute is only ever a client-side nicety.
  if (req.body.handbookRead !== '1') {
    return renderRegisterError(res, 'Please check the box to confirm you have read and agree to the Group Policy Handbook before submitting.', formValues, childrenForRerender, adultsForRerender);
  }
  // "Add one for refund policy with checkbox and link" - required once a
  // refund policy is posted.
  if (req.body.refundPolicyRead !== '1' && (await membershipHandbook.hasRefundPolicy())) {
    return renderRegisterError(res, 'Please check the box to confirm you have read and agree to the Refund Policy before submitting.', formValues, childrenForRerender, adultsForRerender);
  }
  // A real request: "Next section. Privacy Policy with a check box, next
  // row terms and conditions with checkbox" - two more required
  // agreements, same re-check-server-side-since-a-checkbox-is-only-ever-
  // a-client-side-nicety reasoning as handbookRead above.
  if (req.body.privacyPolicyRead !== '1') {
    return renderRegisterError(res, 'Please check the box confirming you have read the Privacy Policy before submitting.', formValues, childrenForRerender, adultsForRerender);
  }
  if (req.body.termsRead !== '1') {
    return renderRegisterError(res, 'Please check the box confirming you have read the Terms and Conditions before submitting.', formValues, childrenForRerender, adultsForRerender);
  }

  for (const c of children) {
    if (!(c.firstName || '').trim() || !(c.lastName || '').trim()) {
      return renderRegisterError(res, 'Each child needs both a first and last name.', formValues, childrenForRerender, adultsForRerender);
    }
    if (!c.wantsLogin) continue;
    const childEmail = (c.loginEmail || '').trim();
    const childPassword = c.loginPassword || '';
    if (!childEmail || !childPassword) {
      return renderRegisterError(res, `${c.firstName}'s portal login needs an email and password.`, formValues, childrenForRerender, adultsForRerender);
    }
    if (childPassword.length < 8) {
      return renderRegisterError(res, `${c.firstName}'s password must be at least 8 characters.`, formValues, childrenForRerender, adultsForRerender);
    }
    if (childPassword !== c.loginPasswordConfirm) {
      return renderRegisterError(res, `${c.firstName}'s passwords do not match.`, formValues, childrenForRerender, adultsForRerender);
    }
  }

  for (const a of additionalParents) {
    if (!(a.firstName || '').trim() || !(a.lastName || '').trim()) {
      return renderRegisterError(res, 'Each additional parent/guardian needs both a first and last name.', formValues, childrenForRerender, adultsForRerender);
    }
    if (!a.wantsLogin) continue;
    const adultEmail = (a.email || '').trim();
    const adultPassword = a.loginPassword || '';
    if (!adultEmail || !adultPassword) {
      return renderRegisterError(res, `${a.firstName}'s portal login needs an email (in their Email field above) and a password.`, formValues, childrenForRerender, adultsForRerender);
    }
    if (adultPassword.length < 8) {
      return renderRegisterError(res, `${a.firstName}'s password must be at least 8 characters.`, formValues, childrenForRerender, adultsForRerender);
    }
    if (adultPassword !== a.loginPasswordConfirm) {
      return renderRegisterError(res, `${a.firstName}'s passwords do not match.`, formValues, childrenForRerender, adultsForRerender);
    }
  }

  // Every login email this submission is about to create, checked for
  // collisions both against each other (two kids typing the same email)
  // and against every existing account - a family accidentally reusing
  // the parent's own email for a child's login is exactly the kind of
  // mistake this needs to catch before anything is written.
  const wantedEmails = [
    email,
    ...children.filter((c) => c.wantsLogin).map((c) => (c.loginEmail || '').trim()),
    ...additionalParents.filter((a) => a.wantsLogin).map((a) => (a.email || '').trim()),
  ];
  const seen = new Set();
  for (const e of wantedEmails) {
    const key = e.toLowerCase();
    if (seen.has(key)) {
      return renderRegisterError(res, 'Each login on this form needs its own, different email address.', formValues, childrenForRerender, adultsForRerender);
    }
    seen.add(key);
  }
  for (const e of wantedEmails) {
    if (await findAccountByEmail(e)) {
      return renderRegisterError(res, `${e} is already in use by another account. Try logging in instead, or use a different email.`, formValues, childrenForRerender, adultsForRerender);
    }
  }

  // Members > Membership Form's own questions (utils/
  // membershipApplicationForm.js) - required ones checked like any
  // custom form, saved below once the family exists.
  // "Be able to add policies that are initiated to the membership form
  // like the co-op enrollment fee form. Also add the signature" - every
  // policy checked (initialed), then signed and dated.
  const membershipPolicyList = await membershipPolicies.listPolicies();
  const policyResult = membershipPolicies.checkSubmission(membershipPolicyList, req.body);
  if (policyResult.error) {
    return renderRegisterError(res, policyResult.error, formValues, childrenForRerender, adultsForRerender);
  }

  const applicationPages = await membershipApplicationForm.pages();
  const applicationResult = await collectAnswers(applicationPages, req.body, req.files);
  if (applicationResult.error) {
    return renderRegisterError(res, applicationResult.error, formValues, childrenForRerender, adultsForRerender);
  }

  // Spam checks on what was typed. Flagged requests are saved to Members >
  // Membership Requests > Spam (restorable) instead of the review queue.
  const spamReasons = adminViewer
    ? []
    : spamGuard.spamReasons(req.body, {
        names: [firstName, lastName, ...children.map((c) => `${c.firstName || ''} ${c.lastName || ''}`), ...additionalParents.map((a) => `${a.firstName || ''} ${a.lastName || ''}`)],
        text: typedText(req.body),
      });
  const spamReason = spamReasons.length ? spamReasons.join('; ') : null;
  // An admin-entered request is confirmed already; a family's waits for
  // them to click the link emailed to them.
  const confirmedAt = adminViewer ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null;

  const fullName = `${firstName} ${lastName}`;
  const parentRole = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  const studentRole = await db.prepare("SELECT id FROM roles WHERE key = 'student'").get();

  // "Should be able to upload parent profile photos and student profile
  // photos." Saved to disk/the storage bucket BEFORE the transaction
  // (not something a rolled-back transaction could undo anyway - a
  // saved file isn't itself transactional), same timing utils/
  // memberIntake.js's own callers already use (routes/membership.js).
  const primaryPhotoFile = (req.files || []).find((f) => f.fieldname === 'photo');
  const primaryPhotoPath = primaryPhotoFile ? await savePhotoFile(primaryPhotoFile) : null;
  const childPhotoPaths = {};
  for (const c of children) {
    const file = (req.files || []).find((f) => f.fieldname === `children[${c.index}][photo]`);
    childPhotoPaths[c.index] = file ? await savePhotoFile(file) : null;
  }
  const adultPhotoPaths = {};
  for (const a of additionalParents) {
    const file = (req.files || []).find((f) => f.fieldname === `additionalParents[${a.index}][photo]`);
    adultPhotoPaths[a.index] = file ? await savePhotoFile(file) : null;
  }

  // Custom field answers (utils/membershipFormFields.js) are saved
  // AFTER the transaction below, via the module-level `db` connection -
  // not from inside it via `tx`, since PGlite's single-connection test
  // engine hangs on an outer-`db` query while a `tx` transaction on that
  // same connection is still open (see utils/members.js's own
  // generateMemberCode comment on this exact class of bug).
  let newParentMemberId = null;
  let newParentAccountId = null;
  const newChildMemberIds = [];
  const newAdultMemberIds = [];

  await db.withTransaction(async (tx) => {
    let member = await tx.prepare('SELECT * FROM members WHERE LOWER(email) = LOWER(?) AND email IS NOT NULL').get(email);
    let familyId = member ? member.family_id : null;
    if (!member) {
      let familyName = lastName;
      let suffix = 2;
      while (await tx.prepare('SELECT 1 FROM families WHERE LOWER(name) = LOWER(?)').get(familyName)) {
        familyName = `${lastName} (${suffix})`;
        suffix += 1;
      }
      familyId = (await tx.prepare('INSERT INTO families (name) VALUES (?)').run(familyName)).lastInsertRowid;
      const code = await generateMemberCode(tx);
      const info = await tx
        .prepare(
          `INSERT INTO members (name, barcode, member_code, member_type, email, phone, family_id, is_primary_parent, address, address2, city, state, zip, photo_path, sms_consent, sms_consent_at, active, pending_approval)
           VALUES (?, ?, ?, 'parent', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 0, true)`
        )
        .run(fullName, code, code, email, phone || null, familyId, address || null, address2 || null, city || null, state || null, zip || null, primaryPhotoPath, smsOptIn, smsOptIn ? new Date().toISOString() : null);
      member = await tx.prepare('SELECT * FROM members WHERE id = ?').get(info.lastInsertRowid);
    } else if (phone && !member.phone) {
      await tx.prepare('UPDATE members SET phone = ? WHERE id = ?').run(phone, member.id);
    }
    if (smsOptIn && !member.sms_consent) {
      await tx.prepare('UPDATE members SET sms_consent = true, sms_consent_at = ? WHERE id = ?').run(new Date().toISOString(), member.id);
    }
    newParentMemberId = member.id;

    const parentAccountInfo = await tx
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, email_confirmed_at, spam_reason) VALUES (?, ?, ?, 'pending', ?, ?)")
      .run(member.id, email, hashPassword(password), confirmedAt, spamReason);
    // The role is pre-granted now, not left for a Main Admin to remember
    // as a second step after approving - middleware/portalAuth.js's own
    // loadPortalSession only ever loads an 'active' account, so holding
    // a role while still 'pending' grants nothing until a Main Admin
    // actually approves it.
    newParentAccountId = parentAccountInfo.lastInsertRowid;
    if (parentRole) {
      await tx.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(parentAccountInfo.lastInsertRowid, parentRole.id);
    }

    // "When adding an additional parent there should be a check box that
    // says address is the same." Checked (the default) means this
    // adult's own posted address fields are ignored in favor of the
    // primary parent's - unchecked means they typed their own.
    for (const a of additionalParents) {
      const sameAddress = a.sameAddress === '1';
      const aCode = await generateMemberCode(tx);
      const aAddress = sameAddress ? address : (a.address || '').trim();
      const aAddress2 = sameAddress ? address2 : (a.address2 || '').trim();
      const aCity = sameAddress ? city : (a.city || '').trim();
      const aState = sameAddress ? state : (a.state || '').trim();
      const aZip = sameAddress ? zip : (a.zip || '').trim();
      const aInfo = await tx
        .prepare(
          `INSERT INTO members (name, barcode, member_code, member_type, family_id, email, phone, is_primary_parent, address, address2, city, state, zip, photo_path, active, pending_approval)
           VALUES (?, ?, ?, 'parent', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 0, true)`
        )
        .run(
          `${a.firstName.trim()} ${a.lastName.trim()}`,
          aCode,
          aCode,
          familyId,
          (a.email || '').trim() || null,
          (a.phone || '').trim() || null,
          aAddress || null,
          aAddress2 || null,
          aCity || null,
          aState || null,
          aZip || null,
          adultPhotoPaths[a.index] || null
        );
      newAdultMemberIds.push(aInfo.lastInsertRowid);

      // A real request: "For add an adult, also add check box for give
      // this parent their own portal log in" - same pending-account-plus-
      // role grant as the primary parent above, just keyed off this
      // adult's own wantsLogin checkbox instead of being unconditional.
      if (a.wantsLogin) {
        const adultEmail = (a.email || '').trim();
        const adultAccountInfo = await tx
          .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, email_confirmed_at, spam_reason) VALUES (?, ?, ?, 'pending', ?, ?)")
          .run(aInfo.lastInsertRowid, adultEmail, hashPassword(a.loginPassword), confirmedAt, spamReason);
        if (parentRole) {
          await tx.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(adultAccountInfo.lastInsertRowid, parentRole.id);
        }
      }
    }

    for (const c of children) {
      const childCode = await generateMemberCode(tx);
      const childInfo = await tx
        .prepare(
          `INSERT INTO members (name, barcode, member_code, member_type, family_id, birthday, medical_notes, photo_path, active, pending_approval)
           VALUES (?, ?, ?, 'student', ?, ?, ?, ?, 0, true)`
        )
        .run(
          `${c.firstName.trim()} ${c.lastName.trim()}`,
          childCode,
          childCode,
          familyId,
          isValidISODate((c.birthdate || '').trim()) ? c.birthdate.trim() : null,
          (c.medicalNotes || '').trim() || null,
          childPhotoPaths[c.index] || null
        );
      newChildMemberIds.push({ memberId: childInfo.lastInsertRowid, customFields: c.customFields });

      if (c.wantsLogin) {
        const childEmail = c.loginEmail.trim();
        const childAccountInfo = await tx
          .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, email_confirmed_at, spam_reason) VALUES (?, ?, ?, 'pending', ?, ?)")
          .run(childInfo.lastInsertRowid, childEmail, hashPassword(c.loginPassword), confirmedAt, spamReason);
        if (studentRole) {
          await tx.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(childAccountInfo.lastInsertRowid, studentRole.id);
        }
      }
    }
  });

  if (newParentMemberId != null) {
    await membershipFormFields.saveFieldValues(newParentMemberId, 'parent', req.body.customFields);
    // A real request: "add a general field section" - asked once per
    // application, recorded against the registering parent; same
    // req.body.customFields object the 'parent' save just above reads,
    // since saveFieldValues only pulls the keys matching the target it
    // was called with (see utils/membershipFormFields.js's own comment).
    await membershipFormFields.saveFieldValues(newParentMemberId, 'general', req.body.customFields);
    await membershipApplicationForm.saveAnswers(newParentMemberId, newParentAccountId, applicationResult.answers);
    await membershipPolicies.saveAgreement(newParentMemberId, newParentAccountId, membershipPolicyList, policyResult.signature);
  }
  for (const child of newChildMemberIds) {
    await membershipFormFields.saveFieldValues(child.memberId, 'child', child.customFields);
  }

  const childLoginCount = children.filter((c) => c.wantsLogin).length;
  if (!adminViewer) await spamGuard.recordSubmission('membership', req);
  // Spam: no emails at all. The page looks the same as for a real family,
  // so a robot learns nothing.
  if (spamReason) return res.render('portal-register-submitted', { title: 'Registration Submitted', childLoginCount, checkEmail: true });
  // A family confirms their email first; the admins hear about the
  // request once they do (GET /register/confirm). If the email can't go
  // out (no email provider set up, or it failed), the request goes
  // straight to the admins instead of waiting for a link that never came.
  if (!adminViewer && newParentAccountId != null) {
    if (await membershipApprovals.sendConfirmationEmail(newParentAccountId, req)) {
      return res.render('portal-register-submitted', { title: 'Registration Submitted', childLoginCount, checkEmail: true, email });
    }
    await membershipApprovals.markRequestConfirmed(newParentAccountId);
  }
  await emailAdminsNewRequest({ name: `${firstName} ${lastName}`, email, phone, childCount: children.length });
  res.render('portal-register-submitted', { title: 'Registration Submitted', childLoginCount });
});

// Settings > Website Settings > Website & account information.
async function emailAdminsNewRequest({ name, email, phone, childCount }) {
  await require('../utils/websiteSettings').emailAdmins(
    'account',
    `New membership request - ${name}`,
    [`${name} (${email}) submitted a membership request.`, phone ? `Phone: ${phone}` : null, childCount ? `Children: ${childCount}` : null, '', 'Review it under Main Admin > Members > Membership Requests.'].filter((l) => l !== null).join('\n')
  );
}

// Everything typed on the form except passwords and signatures, for the
// spam content checks.
function typedText(body) {
  const out = [];
  const walk = (value, key) => {
    if (/password|signature|_csrf|_fg/i.test(String(key || ''))) return;
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k);
  };
  walk(body, '');
  return out.join(' ');
}

// The link in the "Please confirm your membership request" email.
router.get('/register/confirm', async (req, res) => {
  const account = await membershipApprovals.confirmByToken(String(req.query.token || ''));
  if (account) {
    const childCount = Number((await db.prepare("SELECT COUNT(*) AS n FROM members WHERE family_id = ? AND member_type = 'student' AND pending_approval").get(account.family_id ?? -1))?.n || 0);
    await emailAdminsNewRequest({ name: account.memberName, email: account.email, phone: account.memberPhone, childCount });
  }
  res.render('portal-register-submitted', { title: account ? 'Email Confirmed' : 'Link Not Valid', confirmed: Boolean(account), confirmFailed: !account, childLoginCount: 0 });
});

// The portal switcher - shows one card per portal (role) the account
// holds. Zero roles yet is a real, expected state right after
// registration (pending approval); exactly one role skips the picker
// entirely and goes straight in.
const PORTAL_HOME_ROUTES = {
  parent: '/parent',
  // A real request: "Homeschool family management tab on parent
  // portal. It needs to become its own portal and all the subpages
  // becomes the tabs." No new DB role for this - every account holding
  // the existing 'parent' role already has full access to /parent/
  // family-school (routes/parent-family-school.js's own
  // requirePortal('parent')) - this just gives that same role a SECOND
  // portal-switcher card and its own nav shell (views/partials/portal-
  // nav.ejs's own FAMILY_SCHOOL_NAV_LINKS), reached from the one 'parent'
  // role exactly the way a real second role would be.
  family_school: '/parent/family-school',
  student: '/student',
  teacher: '/teacher',
  coop_admin: '/admin',
  main_admin: '/main-admin',
};

// Splices a synthetic "Family School Management" card in right after
// the real 'parent' role - see PORTAL_HOME_ROUTES's own comment on why
// this is a second card for the same role rather than a second DB role.
function expandPortalRoles(roles) {
  const expanded = [];
  for (const role of roles) {
    expanded.push(role);
    if (role.key === 'parent') {
      expanded.push({
        key: 'family_school',
        label: 'Family School Management',
        description: 'Homeschool classes, grades, attendance, weekly/annual planners, student portfolios, transcripts, diplomas and volunteer hours tracking.',
      });
    }
  }
  return expanded;
}

// A real request: "Portal Choosing page. Change order. Parent portal,
// Co-op Teacher, Family School Management Portal, Main Admin Portal,
// Co-op Admin Portal, Student Portal." rolesForAccount's own `ORDER BY
// r.label` (utils/portalAuth.js) is alphabetical by design, and other
// callers of that same function rely on it just being "every role this
// account holds" with no particular order promised - so this is a
// display-only re-sort of the switcher's own card list, not a change to
// that query. The order itself now lives in utils/portalAuth.js's own
// PORTAL_SWITCHER_CARD_ORDER/sortByPortalSwitcherOrder - a later real
// request ("Portal permissions page order should be the same as portal
// choosing order") reuses the exact same order for views/main-admin-
// roles.ejs's own role-card list (routes/main-admin.js).
function sortForPortalSwitcher(roles) {
  return sortByPortalSwitcherOrder(roles, (r) => r.key);
}

router.get('/portal', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal');
  // A real request: "be able to lock members and they won't be able to
  // log in, unless to see and pay their account balance" - this page
  // doesn't go through middleware/portalAuth.js's own requirePortalAuth
  // (its locked-redirect lives there), so a locked account needs the
  // same check here directly.
  if (req.portalAccount.status === 'suspended') return res.redirect('/accounting?locked=1');
  const allRoles = [...req.portalRoles];
  // The master account gets every portal (middleware/requireAdmin.js) -
  // offer Co-op Admin here even though it doesn't hold that role itself.
  if (req.isMasterAccount && !allRoles.some((r) => r.key === 'coop_admin')) {
    const coopAdmin = await db.prepare("SELECT * FROM roles WHERE key = 'coop_admin'").get();
    if (coopAdmin) allRoles.push(coopAdmin);
  }
  // A real request: "Parents can access student portal. All parents get
  // access to student portal." A parent with no Student login of their
  // own gets a Student Portal card that opens the student picker below.
  let homeRoutes = PORTAL_HOME_ROUTES;
  if (res.locals.parentCanUseStudentPortal) {
    const studentRole = allRoles.some((r) => r.key === 'student') ? null : await db.prepare("SELECT * FROM roles WHERE key = 'student'").get();
    if (studentRole) allRoles.push(studentRole);
    homeRoutes = { ...PORTAL_HOME_ROUTES, student: '/portal/students' };
  }
  const roles = sortForPortalSwitcher(expandPortalRoles(allRoles));
  if (roles.length === 1) return res.redirect(homeRoutes[roles[0].key] || '/portal');
  res.render('portal-switcher', { title: 'My Portals', roles, portalHomeRoutes: homeRoutes });
});

// "When parent clicks on student portal in the portal picker it will show
// a list of that parent's students to choose from. They can then click
// that student and the student portal will open to that student's
// settings." middleware/portalAuth.js's applyActingStudent does the rest.
async function familyStudentsForAccount(account, anyStudent) {
  if (anyStudent) {
    return db.prepare("SELECT id, name, grade_level FROM members WHERE member_type = 'student' AND active = 1 ORDER BY name").all();
  }
  if (!account || !account.member_id) return [];
  return db
    .prepare(
      `SELECT s.id, s.name, s.grade_level FROM members s JOIN members p ON p.id = ? AND p.family_id IS NOT NULL AND s.family_id = p.family_id
       WHERE s.member_type = 'student' AND s.active = 1 ORDER BY s.name`
    )
    .all(account.member_id);
}

router.get('/portal/students', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fstudents');
  if (req.portalAccount.status === 'suspended') return res.redirect('/accounting?locked=1');
  if (!res.locals.parentCanUseStudentPortal) return res.redirect('/portal');
  res.render('portal-student-picker', { title: 'Student Portal', pickAny: !!res.locals.studentPortalPickAny, students: await familyStudentsForAccount(req.portalAccount, res.locals.studentPortalPickAny) });
});

router.post('/portal/students/:id', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fstudents');
  if (!res.locals.parentCanUseStudentPortal) return res.redirect('/portal');
  const { actingStudentFor } = require('../middleware/portalAuth');
  const student = await actingStudentFor(req.portalAccount, parseInt(req.params.id, 10), res.locals.studentPortalPickAny);
  if (!student) return res.redirect('/portal/students');
  req.session.actingStudentId = student.id;
  req.session.sharedPortal = 'student';
  res.redirect('/student');
});

// Account-level settings (not tied to any one portal role) - reached via
// the gear icon every portal's own top bar now shows (partials/portal-
// nav.ejs). A real request: "my privacy on parent portal should be
// included in the gear settings button that should be on every portal."
// Just a links page today (My Privacy -> /member-directory/mine); a
// natural home for any future account-level setting (there's no self-
// service password change yet, for instance) without needing a new gear
// button added per portal each time.
router.get('/portal/settings', (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fsettings');
  if (req.portalAccount.status === 'suspended') return res.redirect('/accounting?locked=1');
  res.render('portal-settings', { title: 'Settings' });
});

// A real request: "All portals settings gear. [They] are all now the
// card setup" - Student Portal and Co-op Teacher Portal's own gear used
// to open the bare page above directly; it now opens this card-view hub
// instead (portal-nav.ejs's own settingsHref), matching every other
// portal's own gear. sharedPortalTitle (middleware/portalAuth.js) is the
// same dual-role-safe resolution /portal/settings' own title already
// used - a ?portal=student|teacher query (portal-nav.ejs's own
// cornerPortalQuery) disambiguates a dual-role account the same way it
// already does for My Profile/Settings everywhere else.
// A real request: "Under parent settings. There should be a tab for
// delete account, in red." Closes the account immediately (utils/
// memberDeleteRequests.js) and signs out; a Main Admin finishes removing
// the member's records from Members > Member Delete Requests.
router.post('/portal/delete-account', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login');
  if (req.body.confirm !== '1') return res.redirect('/parent/family-school/settings-hub');
  await require('../utils/memberDeleteRequests').closeAccount(req.portalAccount.id);
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.render('account-deleted', { title: 'Account Deleted' });
  });
});

router.get('/portal/settings-hub', (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fsettings-hub');
  res.render('portal-settings-hub', { title: 'Settings', navPortalTitle: res.locals.sharedPortalTitle('Settings') });
});

// A real request: "Download app should be included in the settings
// gears of all portals, all." The install-as-app content itself (same
// Install App button/steps views/admin-settings.ejs's own ?tab=install
// already has) has nothing Co-op Admin-specific about it and that route
// is requireAdmin-gated (the separate legacy admin login), so every
// other portal's own Settings hub links here instead - one shared,
// account-agnostic page any signed-in portal account can reach. Main
// Admin isn't covered by sharedPortalTitle (it only ever resolves
// parent/student/teacher), so it's special-cased the same way isMainAdmin
// is already used elsewhere in this file; every other role falls back to
// sharedPortalTitle exactly like /portal/settings and /portal/settings-
// hub above already do. Student Portal deliberately has no settings gear
// of its own (a real request: "Student Portal should not have a settings
// gear" - portal-nav.ejs's own showSettingsGear) - that's left alone
// here, this route is simply unreachable from Student Portal's own nav,
// same as /portal/settings-hub already is for it.
router.get('/portal/install-app', (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Finstall-app');
  const navPortalTitle = isMainAdmin(req) ? 'Main Admin' : res.locals.sharedPortalTitle('Settings');
  const backHref = navPortalTitle === 'Main Admin' ? '/main-admin/settings'
    : navPortalTitle === 'Parent Portal' ? '/parent/family-school/settings-hub'
    : (navPortalTitle === 'Student Portal' || navPortalTitle === 'Co-op Teacher Portal') ? '/portal/settings-hub'
    : '/portal/settings';
  res.render('portal-install-app', { title: 'Install App', navPortalTitle, backHref });
});

// A real request: "Clicking on the profile icon at the top on every
// portal should be the member's full profile membership form so that
// they can edit it. They still can't edit the birthday and grade level
// after joining though. They can see it but it's locked. Only admin can
// change that on their form. It will also have a tab for schedules,
// event signups." Distinct from the gear icon above (account-level
// settings, unchanged) - this is the member's OWN record, same fields
// the admin-side membership form edits (partials/member-form-fields.ejs),
// but self-service: no member type, family, admin position, or portal
// role controls here - those stay admin-only. Shared across every
// member-backed portal (parent/student/teacher/main_admin) since they
// all resolve to one members row via memberForAccount; the single shared
// Co-op Admin login (routes/admin.js) isn't tied to any one member, so
// it keeps its own separate /admin/settings instead.
const PROFILE_TABS = ['profile', 'schedules', 'signups'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

async function renderProfile(req, res, error, notice, activeTab) {
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/portal');
  member.birthdayLabel = member.birthday ? formatDateLongNoWeekday(member.birthday) : null;
  const family = await familyForAccount(req.portalAccount.id);
  const familyIds = family.map((m) => m.id);
  const placeholders = familyIds.map(() => '?').join(',');

  let schedule = [];
  let scheduleCards = [];
  let scheduleSemesters = [];
  let scheduleSemesterId = null;
  let signups = [];
  const tab = PROFILE_TABS.includes(activeTab) ? activeTab : 'profile';

  // A real request: "It will also have a tab for schedules, event
  // signups" followed by "Schedules tab should be organized by family
  // member" - one section per family member, in family's own order (self
  // first, then the rest) rather than an alphabetical resort.
  //
  // A later real request: "member profile, schedules should also look
  // like this [image]" - each family member is now the same shared
  // member schedule table every admin-side schedule uses (partials/
  // member-schedule-table.ejs, utils/schedule.js's memberScheduleTables):
  // "Signed Up" / "Teaching" / "Assisting" / "Floater" groups instead of
  // per-day tables, with Export/PDF/Print (see /portal/profile/schedules/*
  // below, scoped to this same family).
  if (tab === 'schedules') {
    // A later real request: "Member schedules should look like the
    // schedule card on the back of name tags. On parent portal, profile,
    // schedule tab ... Add filter by semester to the filter buttons." Each
    // family member is now their designed Schedule Card (utils/
    // memberScheduleCards.js) for the Filter popup's chosen semester.
    const picked = await resolveScheduleSemester(req.query.semesterId);
    scheduleSemesters = picked.semesters;
    scheduleSemesterId = picked.semesterId;
    scheduleCards = await memberScheduleCards(family, { semesterId: picked.semesterId });
  } else if (tab === 'signups') {
    // A later real request: "Event signup tab should be organized by
    // month and then by event with drop down from the event to show who
    // signed up and what you may have signed up for like food,
    // volunteer etc." Three independent per-family queries (event
    // registrations themselves, sign_up_list_claims, and
    // volunteer_signup_list_signups - see utils/committeesAndSignupLists.js's
    // own header comment for the schema these two sign-up-list tables
    // share) merged into one event -> {registrations, items, shifts} map,
    // since a family could show up on any of the three independently
    // (e.g. claimed a food item for an event nobody in the family ever
    // formally "registered" for).
    const registrationRows = await db
      .prepare(
        `SELECT e.id, e.title, e.starts_at, er.status, m.name AS "memberName"
         FROM event_registrations er JOIN events e ON e.id = er.event_id JOIN members m ON m.id = er.member_id
         WHERE er.member_id IN (${placeholders}) AND er.status != 'cancelled'`
      )
      .all(...familyIds);
    const itemRows = await db
      .prepare(
        `SELECT sl.event_id AS "eventId", e.title, e.starts_at, sli.item_name AS "itemName", c.quantity_claimed AS "quantityClaimed", m.name AS "memberName"
         FROM sign_up_list_claims c
         JOIN sign_up_list_items sli ON sli.id = c.item_id
         JOIN sign_up_lists sl ON sl.id = sli.list_id
         JOIN events e ON e.id = sl.event_id
         JOIN members m ON m.id = c.member_id
         WHERE c.member_id IN (${placeholders}) AND sl.event_id IS NOT NULL`
      )
      .all(...familyIds);
    const shiftRows = await db
      .prepare(
        `SELECT vl.event_id AS "eventId", e.title, e.starts_at, vs.job_name AS "jobName", vs.shift_date AS "shiftDate", vs.start_time AS "startTime", vs.end_time AS "endTime", m.name AS "memberName"
         FROM volunteer_signup_list_signups s
         JOIN volunteer_signup_list_shifts vs ON vs.id = s.shift_id
         JOIN volunteer_signup_lists vl ON vl.id = vs.list_id
         JOIN events e ON e.id = vl.event_id
         JOIN members m ON m.id = s.member_id
         WHERE s.member_id IN (${placeholders}) AND vl.event_id IS NOT NULL`
      )
      .all(...familyIds);

    const eventsById = new Map();
    function eventEntry(id, title, startsAt) {
      if (!eventsById.has(id)) eventsById.set(id, { id, title, starts_at: startsAt, registrations: [], items: [], shifts: [] });
      return eventsById.get(id);
    }
    for (const r of registrationRows) eventEntry(r.id, r.title, r.starts_at).registrations.push({ memberName: r.memberName, status: r.status });
    for (const r of itemRows) eventEntry(r.eventId, r.title, r.starts_at).items.push({ itemName: r.itemName, memberName: r.memberName, quantityClaimed: r.quantityClaimed });
    for (const r of shiftRows) eventEntry(r.eventId, r.title, r.starts_at).shifts.push({ jobName: r.jobName, shiftDate: r.shiftDate, startTime: r.startTime, endTime: r.endTime, memberName: r.memberName });

    const events = Array.from(eventsById.values()).sort((a, b) => (a.starts_at || '').localeCompare(b.starts_at || ''));
    const monthsByKey = new Map();
    for (const ev of events) {
      const monthKey = (ev.starts_at || '').slice(0, 7);
      if (!monthsByKey.has(monthKey)) {
        const [y, mo] = monthKey.split('-');
        monthsByKey.set(monthKey, { monthLabel: `${MONTH_NAMES[parseInt(mo, 10) - 1]} ${y}`, events: [] });
      }
      monthsByKey.get(monthKey).events.push(ev);
    }
    signups = Array.from(monthsByKey.values());
  }

  // A real request: "Below the family section it should show what
  // sections and portals the member has permissions for" - the exact
  // same Sections/Portal Roles lookup member-profile-card.ejs's own GET
  // /portal/family/:memberId already does for a FAMILY member, here for
  // the signed-in account's own member instead. Only computed for the
  // 'profile' tab - the Schedules/Signups tabs above never render it.
  let memberSections = [];
  let memberPortalRoles = null;
  let familyName = null;
  if (tab === 'profile') {
    const allSections = await db.prepare('SELECT * FROM sections ORDER BY LOWER(name)').all();
    const memberSectionIds = (await sectionIdsForMembers([member.id]))[member.id];
    const portalStatus = (await portalStatusForMembers([member.id]))[member.id];
    const allRoles = await db.prepare('SELECT * FROM roles ORDER BY label').all();
    memberSections = allSections.filter((s) => memberSectionIds.has(s.id));
    memberPortalRoles = portalStatus.account ? allRoles.filter((r) => portalStatus.roleIds.has(r.id)) : null;
    const familyRow = member.family_id ? await db.prepare('SELECT name FROM families WHERE id = ?').get(member.family_id) : null;
    familyName = familyRow ? familyRow.name : null;
  }

  res.render('portal-profile', {
    title: 'My Profile',
    member,
    // A real request: "when parent portal clicks the profile button,
    // keep the current profile view" - same read-only partials/member-
    // profile-card.ejs banner the Co-op/Main Admin portals and this
    // account's own /portal/family/:memberId already use, so the
    // Profile tab needs the same famParents/famChildren split that
    // partial expects (Parents includes self - see its own comment -
    // Children never does, filtered inside the partial itself).
    familyName,
    famParents: family.filter((m) => m.member_type !== 'student'),
    famChildren: family.filter((m) => m.member_type === 'student'),
    activeTab: tab,
    schedule,
    scheduleCards,
    scheduleSemesters,
    scheduleSemesterId,
    cardWidth: SCHEDULE_CARD_WIDTH,
    cardHeight: SCHEDULE_CARD_HEIGHT,
    signups,
    memberSections,
    memberPortalRoles,
    gradeOptions: GRADE_OPTIONS,
    dayLabels: CLASS_DAY_LABELS_FULL,
    error,
    notice,
  });
}

router.get('/portal/profile', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fprofile');
  await renderProfile(req, res, req.query.error || null, req.query.notice || null, req.query.tab);
});

// My Profile > Schedules' own Export / PDF / Print (a real request: "All
// member schedule pages, tabs etc. Should have export, pdf and print
// icons"). Scoped to the signed-in account's own family
// (familyForAccount - the same roster the tab itself shows): no
// ?memberId= means the whole family, and a ?memberId= outside that
// family (someone else's, or a typo) is a 404 - never a raw, unscoped
// member lookup, same rule requireOwnFamilyMember below enforces.
async function ownScheduleMembers(req) {
  const family = await familyForAccount(req.portalAccount.id);
  if (!req.query.memberId) return family;
  const memberId = parseInt(req.query.memberId, 10);
  const member = family.find((m) => m.id === memberId);
  return member ? [member] : null;
}

const OWN_SCHEDULE_FORMATS = { 'export.csv': 'csv', 'download.pdf': 'pdf', print: 'print' };
router.get('/portal/profile/schedules/:output', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fprofile%3Ftab%3Dschedules');
  const format = OWN_SCHEDULE_FORMATS[req.params.output];
  if (!format) return res.status(404).send('Not found');
  const members = await ownScheduleMembers(req);
  if (!members || members.length === 0) return res.status(404).send('Not found');
  // portal-nav's title - res.locals.sharedPortalTitle is the same helper
  // portal-profile.ejs itself uses; resolved here since the PDF render
  // (req.app.render) never sees res.locals.
  const portalTitle = typeof res.locals.sharedPortalTitle === 'function' ? res.locals.sharedPortalTitle('My Profile') : 'My Profile';
  await sendMemberSchedules(req, res, format, { members, filenameBase: 'my-schedules', extraLocals: { portalTitle } });
});

// A real request: "Member profile for co-op admin portal, main admin
// portal, parent portal should match the image attached," answered with
// "Click a family member's name to open it" as this page's own entry
// point (the My Profile page's new "My Family" list above). Read-only -
// unlike the Co-op/Main Admin versions, there's no editHref and no
// Edit link in the banner (see views/partials/member-profile-card.ejs's
// own header comment). Family-scoped the same way every other family-
// wide portal feature already is: familyForAccount(req.portalAccount.id)
// IS the account's complete, real family roster, so a memberId outside
// it (someone else's family, or a typo) simply isn't found in that list -
// never a raw, unscoped `SELECT * FROM members WHERE id = ?`.
// Shared by the read-only card and its own edit page below - a memberId
// outside this account's own family is simply not found in family's own
// list, never a raw/unscoped `SELECT * FROM members WHERE id = ?`.
async function requireOwnFamilyMember(req, memberId) {
  const family = await familyForAccount(req.portalAccount.id);
  const member = family.find((m) => m.id === memberId);
  return member ? { family, member } : null;
}

router.get('/portal/family/:memberId', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fprofile');
  const found = await requireOwnFamilyMember(req, parseInt(req.params.memberId, 10));
  if (!found) return res.status(404).send('Not found');
  const { family, member } = found;
  member.birthdayLabel = member.birthday ? formatDateLongNoWeekday(member.birthday) : null;

  const familyRow = member.family_id ? await db.prepare('SELECT name FROM families WHERE id = ?').get(member.family_id) : null;
  const allSections = await db.prepare('SELECT * FROM sections ORDER BY LOWER(name)').all();
  const memberSectionIds = (await sectionIdsForMembers([member.id]))[member.id];
  const portalStatus = (await portalStatusForMembers([member.id]))[member.id];
  const allRoles = await db.prepare('SELECT * FROM roles ORDER BY label').all();

  res.render('parent-member-profile', {
    title: member.name,
    member,
    familyName: familyRow ? familyRow.name : null,
    famParents: family.filter((m) => m.member_type !== 'student'),
    famChildren: family.filter((m) => m.member_type === 'student'),
    memberSections: allSections.filter((s) => memberSectionIds.has(s.id)),
    memberPortalRoles: portalStatus.account ? allRoles.filter((r) => portalStatus.roleIds.has(r.id)) : null,
    // A real request: "When clicking on a child or adult profile there
    // it should allow parent to edit their profiles as well, not just
    // view" - member-profile-card.ejs's own editHref local (already
    // used by the Co-op/Main Admin versions of this same shared card)
    // just needed a target here too.
    editHref: `/portal/family/${member.id}/edit`,
  });
});

router.get('/portal/family/:memberId/edit', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fprofile');
  const found = await requireOwnFamilyMember(req, parseInt(req.params.memberId, 10));
  if (!found) return res.status(404).send('Not found');
  found.member.birthdayLabel = found.member.birthday ? formatDateLongNoWeekday(found.member.birthday) : null;
  // A real request: "Be able to change student's email when editing
  // student profile" - the plain `email` field below is just contact
  // info (members.email, no login tied to it); this is the actual
  // sign-in credential (member_accounts.email) a student logs in with,
  // so it only shows up here when a student member actually has one.
  const account = found.member.member_type === 'student' ? await db.prepare('SELECT id, email FROM member_accounts WHERE member_id = ?').get(found.member.id) : null;
  res.render('parent-member-profile-edit', {
    title: `Edit ${found.member.name}`,
    member: found.member,
    account,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

// Deliberately narrow - the same "just contact info" field set (name/
// address/city/state/zip/phone/email/medicalNotes) POST /portal/profile
// already restricts a member to editing on themselves, now also
// available for a parent editing another member of their own family.
// member_type, birthday, grade_level, family_id, and admin positions
// never appear in this request at all, for the same reason POST
// /portal/profile's own header comment gives. loginEmail is the one
// exception - see the GET route above's own comment on why it's a
// separate, account-level field only shown (and only ever read here)
// for a student who already has a portal account.
router.post('/portal/family/:memberId/edit', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fprofile');
  const memberId = parseInt(req.params.memberId, 10);
  const found = await requireOwnFamilyMember(req, memberId);
  if (!found) return res.status(404).send('Not found');
  const back = `/portal/family/${memberId}/edit`;

  const name = (req.body.name || '').trim();
  if (!name) return res.redirect(back + '?error=' + encodeURIComponent('Name is required.'));

  // The login email follows the profile email (utils/portalAuth.js
  // syncLoginEmail), unless a student's Login Email field set it
  // separately just below.
  const separateLoginEmail = found.member.member_type === 'student' && req.body.loginEmail !== undefined;
  if (!separateLoginEmail && (await loginEmailTaken(memberId, req.body.email))) {
    return res.redirect(back + '?error=' + encodeURIComponent('That email is already in use by another account.'));
  }
  if (separateLoginEmail) {
    const account = await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(memberId);
    if (account) {
      const loginEmail = req.body.loginEmail.trim();
      if (!loginEmail) return res.redirect(back + '?error=' + encodeURIComponent('Login email is required.'));
      const existing = await findAccountByEmail(loginEmail);
      if (existing && existing.id !== account.id) return res.redirect(back + '?error=' + encodeURIComponent('That email is already in use by another account.'));
      await db.prepare('UPDATE member_accounts SET email = ? WHERE id = ?').run(loginEmail, account.id);
    }
  }

  await db
    .prepare('UPDATE members SET name = ?, address = ?, city = ?, state = ?, zip = ?, phone = ?, email = ?, medical_notes = ? WHERE id = ?')
    .run(
      name,
      (req.body.address || '').trim() || null,
      (req.body.city || '').trim() || null,
      (req.body.state || '').trim() || null,
      (req.body.zip || '').trim() || null,
      (req.body.phone || '').trim() || null,
      (req.body.email || '').trim() || null,
      (req.body.medicalNotes || '').trim() || null,
      memberId
    );
  if (!separateLoginEmail) await syncLoginEmail(memberId, req.body.email);

  res.redirect(back + '?notice=' + encodeURIComponent('Profile updated.'));
});

// A real request: "when parent portal clicks the profile button, keep
// the current profile view. When you click the edit profile button it
// should look exactly like the membership request form. Exactly."
// Replaces the old POST /portal/profile (narrow "just contact info"
// fields, no photo, no password) and the standalone Password tab
// (routes this same file used to expose at POST /portal/profile/
// password) - this one page covers everything either of those used to,
// same field set/order/styling as partials/member-edit-fields.ejs's own
// header comment describes (shared with both admin portals' Edit Member
// pages), minus the admin-only Family/Sections/Portal Roles section
// those get (a parent can't reassign their own family or grant their
// own portal roles).
router.get('/portal/profile/edit', async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fprofile%2Fedit');
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/portal');
  res.render('portal-profile-edit', {
    title: `Edit ${member.name}`,
    member,
    gradeLevels: GRADE_OPTIONS,
    portalAccount: req.portalAccount,
    // A real request: "Parent portal, profile icon, edit button, should
    // look exactly like the membership request form. All sections and
    // features should be the same." - see utils/memberFamilyEdit.js's
    // own header comment.
    ...(await familyEditSections(member.id)),
    // A real request: "Don't forget the check box questions. This
    // should look IDENTICAL to the membership request form." - same
    // admin-defined questions the public form asks, with this member's
    // own already-answered values prefilled.
    parentFields: await membershipFormFields.listFields('parent'),
    childFields: await membershipFormFields.listFields('child'),
    generalFields: await membershipFormFields.listFields('general'),
    customFieldValues: await membershipFormFields.fieldValuesForView(member.id),
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

router.post('/portal/profile/edit', uploadIntakePhotos(() => '/portal/profile/edit'), async (req, res) => {
  if (!req.portalAccount) return res.redirect('/login?next=%2Fportal%2Fprofile%2Fedit');
  const member = await memberForAccount(req.portalAccount.id);
  if (!member) return res.redirect('/portal');
  const back = '/portal/profile/edit';
  // multer.any() (uploadIntakePhotos) replaces the old single-file
  // uploadMemberPhoto middleware now that this same submission can also
  // carry a photo per Additional Parent/Children block below (req.files
  // is an array, matched by fieldname - see utils/memberFamilyEdit.js's
  // own fileFor) - this member's own photo still posts under the plain
  // "photo" field name, unchanged.
  const photoFile = (req.files || []).find((file) => file.fieldname === 'photo');

  const name = (req.body.name || '').trim();
  if (!name) {
    return res.redirect(back + '?error=' + encodeURIComponent('Name is required.'));
  }

  // Same optional-password handling as the admin Edit Member forms this
  // page now matches, plus a Confirm Password check (the member typing
  // it is the one who'll use it, unlike an admin setting someone else's).
  const newPassword = req.body.password || '';
  const confirmPassword = req.body.confirmPassword || '';
  if (newPassword) {
    if (newPassword.length < 8) {
      return res.redirect(back + '?error=' + encodeURIComponent('Password must be at least 8 characters.'));
    }
    if (newPassword !== confirmPassword) {
      return res.redirect(back + '?error=' + encodeURIComponent('Passwords do not match.'));
    }
  }

  // The login email follows the profile email (utils/portalAuth.js
  // syncLoginEmail) - refused if another login already uses it.
  if (await loginEmailTaken(member.id, req.body.email)) {
    return res.redirect(back + '?error=' + encodeURIComponent('That email is already in use by another account.'));
  }
  const photoPath = photoFile ? await saveMemberPhotoFile(photoFile) : member.photo_path;
  if (photoFile && member.photo_path) await deleteMemberPhotoFile(member.photo_path);

  const address = (req.body.address || '').trim() || null;
  const address2 = (req.body.address2 || '').trim() || null;
  const city = (req.body.city || '').trim() || null;
  const state = (req.body.state || '').trim() || null;
  const zip = (req.body.zip || '').trim() || null;

  await db
    .prepare(
      `UPDATE members SET name = ?, address = ?, address2 = ?, city = ?, state = ?, zip = ?, phone = ?, email = ?, medical_notes = ?, photo_path = ? WHERE id = ?`
    )
    .run(
      name,
      address,
      address2,
      city,
      state,
      zip,
      (req.body.phone || '').trim() || null,
      (req.body.email || '').trim() || null,
      (req.body.medicalNotes || '').trim() || null,
      photoPath,
      member.id
    );
  await syncLoginEmail(member.id, req.body.email);
  if (member.member_type !== 'student') await setPrimaryParent(member.id, req.body.isPrimaryParent === '1');

  if (newPassword) {
    await db.prepare('UPDATE member_accounts SET password_hash = ?, session_version = session_version + 1 WHERE id = ?').run(hashPassword(newPassword), req.portalAccount.id);
    await keepThisSession(req, req.portalAccount.id);
  }

  // A real request: "Don't forget the check box questions. This should
  // look IDENTICAL to the membership request form." - see routes/
  // main-admin-members.js's own identical POST /:id/edit comment.
  const customFieldsTarget = member.member_type === 'student' ? 'child' : 'parent';
  await membershipFormFields.saveFieldValues(member.id, customFieldsTarget, req.body.customFields);
  if (customFieldsTarget === 'parent') {
    await membershipFormFields.saveFieldValues(member.id, 'general', req.body.customFields);
  }

  // A real request: "Parent portal, profile icon, edit button, should
  // look exactly like the membership request form. All sections and
  // features should be the same." - see utils/memberFamilyEdit.js's own
  // header comment. createdByAccountId is null - a parent's own self-
  // edit isn't a Main Admin account, so a brand-new family member added
  // here has nothing to attribute their account's approval to, same as
  // Co-op Admin's own identical call.
  await saveOwnSmsConsent(member.id, req.body);
  const familyError = await applyFamilyEditSubmission(req, {
    familyId: member.family_id,
    address: { address, address2, city, state, zip },
    createdByAccountId: null,
  });
  if (familyError) return res.redirect(back + '?error=' + encodeURIComponent(familyError));

  res.redirect('/portal/profile?notice=' + encodeURIComponent('Profile updated.'));
});

module.exports = router;
