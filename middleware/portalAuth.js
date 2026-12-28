// Server-side enforcement for the member portal platform. A portal
// (parent/student/teacher/coop_admin/main_admin) is granted purely by
// holding the matching role - requirePortal(key) is the single place
// that check happens, so no individual route re-implements "does this
// account have this role" itself. Manually navigating to an
// unauthorized portal URL always hits this same check; nothing about
// portal access is UI-only.
const { findAccountById, rolesForAccount, permissionsForAccount, masterAccountId, memberForAccount } = require('../utils/portalAuth');

// Loads the signed-in account (if any) onto req.portalAccount/
// req.portalRoles/req.portalPermissions for every request, whether or
// not that particular route requires login - lets public pages (the
// homepage) still show "My Portal" instead of "Log In" for a
// signed-in visitor without every route needing its own lookup.
async function isArchivedAccount(account) {
  const db = require('../db');
  if (!account || !account.member_id) return false;
  if (account.id === (await masterAccountId())) return false;
  const row = await db.prepare('SELECT active, pending_approval FROM members WHERE id = ?').get(account.member_id);
  return Boolean(row && Number(row.active) === 0 && !row.pending_approval);
}

async function loadPortalSession(req, res, next) {
  // Always defined, signed in or not - a template can reference
  // `portalAccount` directly (not every one remembers the `typeof
  // portalAccount !== 'undefined'` guard the ones that DO expect a
  // signed-out visitor use) without a bare reference throwing
  // ReferenceError for a signed-out visitor, who never reaches the
  // account lookup below. Caught by views/events-detail.ejs's own
  // public event page crashing 500 for every signed-out visitor - the
  // one place this had already gone unguarded.
  res.locals.portalAccount = null;
  res.locals.isMasterAccount = false;
  res.locals.portalRoles = [];
  // A real request: "admin can check the boxes if that portal is
  // allowed to view that page... unchecking removes the permission and
  // the page disappears" - views/partials/portal-nav.ejs needs to read
  // this to filter nav links, but nothing below ever set
  // res.locals.portalPermissions (only req.portalPermissions, view-
  // inaccessible) - a signed-out visitor gets the same empty Set as a
  // signed-in account with no roles, so a view can test
  // `portalPermissions.has('key')` unconditionally either way.
  res.locals.portalPermissions = new Set();

  // A whole family of real bug reports - "Parent portal, clicking on
  // chat/store/account takes you somewhere else" - turned out to be the
  // same mistake repeated across a dozen shared pages (Chat, Store,
  // Business Directory, Classifieds, Photos, Accounting, My Profile,
  // Settings, ...): each either hardcoded a generic portalTitle (losing a
  // signed-in parent's or student's own nav shell entirely) or only ever
  // checked for a student role (never parent). Centralizing the correct
  // check here - parent takes priority since a parent account viewing a
  // shared page always got there from their own Parent Portal nav - means
  // every one of those views can now just call
  // `sharedPortalTitle('<its own generic fallback>')` instead of
  // reimplementing (and risking re-breaking) this same logic by hand.
  // Only meaningful for a page that renders partials/portal-nav at all -
  // a genuinely public page unconditionally shown to everyone (the
  // homepage) has no reason to call this.
  //
  // A later real bug report - "Student portal, when you click on chat it
  // should stay on Student portal" - was this same "parent always wins"
  // priority rule now working AGAINST a dual-role (parent AND student)
  // account: clicking Chat from their own Student Portal nav still landed
  // them in Parent Portal, since the guess never knew which portal they'd
  // actually clicked from. ?portal=parent|student is the same fix
  // routes/events.js's own portalParam already uses for this identical
  // ambiguity - reading it straight off the request here (rather than
  // every caller threading it through as its own render() local) is what
  // lets every existing `sharedPortalTitle('Chat')`-style call keep
  // working unchanged; only the handful of nav links that are reachable
  // from BOTH portals' own nav (Chat, Photos - see portal-nav.ejs) needed
  // to start tagging their own href with it, the exact same way Events'
  // nav links already do.
  // A real bug report: "While in main admin portal, I click the settings
  // button and it goes to family school management portal and settings.
  // It should stay in main admin portal and settings." A shared page
  // (My Profile, Settings, Chat...) reached from a portal's own nav
  // carries ?portal=; it's remembered for the session so the page's own
  // tabs/links/redirects (which drop the query) keep that same portal's
  // menu - and its gear - instead of guessing Parent for a dual-role
  // account. main_admin is now one of those portals too.
  const SHARED_PORTALS = ['parent', 'student', 'teacher', 'main_admin'];
  if (req.method === 'GET' && SHARED_PORTALS.includes(req.query.portal) && req.session) req.session.sharedPortal = req.query.portal;
  // A real request: "the orange bar at the top of every page should always
  // say the portal the member is on. Right now it is switching to the page
  // name." Opening any page of a portal remembers that portal, so a shared
  // page reached afterward (Notifications, Accounting, Forms, Search...)
  // keeps the same portal's title and tabs.
  else if (req.method === 'GET' && req.session && req.session.portalAccountId) {
    const fromPath = /^\/main-admin(\/|$)/.test(req.path) ? 'main_admin'
      : /^\/parent(\/|$)/.test(req.path) ? 'parent'
        : /^\/student(\/|$)/.test(req.path) ? 'student'
          : /^\/teacher(\/|$)/.test(req.path) ? 'teacher' : null;
    if (fromPath && req.session.sharedPortal !== fromPath) req.session.sharedPortal = fromPath;
  }
  res.locals.sharedPortalTitle = function (fallback) {
    const roles = res.locals.portalRoles || [];
    const hasParent = roles.some((r) => r.key === 'parent');
    const hasStudent = roles.some((r) => r.key === 'student');
    // A real request moved Chat/Photos out of Co-op Teacher Portal's own
    // separate Community section and into its main nav (portal-nav.ejs's
    // own TEACHER_NAV_LINKS) - this function never knew about a teacher
    // account at all before that, so a teacher-only account clicking
    // either link fell all the way through to `fallback` here (never
    // 'Co-op Teacher Portal'), landing on a degraded/public shell instead of
    // their own sidebar - the exact same "wrong portal" bug this function
    // was built to prevent for parent/student.
    const hasTeacher = roles.some((r) => r.key === 'teacher');
    const requestedPortal = SHARED_PORTALS.includes(req.query.portal) ? req.query.portal : req.session && req.session.sharedPortal;
    const hasMainAdmin = res.locals.isMasterAccount || roles.some((r) => r.key === 'main_admin');
    if (requestedPortal === 'main_admin' && hasMainAdmin) return 'Main Admin';
    if (requestedPortal === 'parent' && hasParent) return 'Parent Portal';
    if (requestedPortal === 'student' && hasStudent) return 'Student Portal';
    if (requestedPortal === 'teacher' && hasTeacher) return 'Co-op Teacher Portal';
    if (hasParent) return 'Parent Portal';
    if (hasStudent) return 'Student Portal';
    if (hasTeacher) return 'Co-op Teacher Portal';
    if (hasMainAdmin) return 'Main Admin';
    return fallback;
  };

  const accountId = req.session && req.session.portalAccountId;
  if (!accountId) return next();
  const account = await findAccountById(accountId);
  // A real request: "be able to lock members and they won't be able to
  // log in, unless to see and pay their account balance" - a 'suspended'
  // (Locked, in Main Admin Members' own UI) account keeps its session
  // instead of being logged out here like 'pending' still is; requirePortalAuth
  // below is what actually confines a locked account to /accounting.
  if (!account || (account.status !== 'active' && account.status !== 'suspended')) {
    req.session.portalAccountId = null;
    return next();
  }
  // Security (ACC-019, deactivation): an archived member (someone who left
  // the co-op) loses access on their very next click, even if they're
  // signed in. Their records and history stay; unarchiving restores access.
  // The master account can never lock itself out this way.
  if (await isArchivedAccount(account)) {
    req.session.portalAccountId = null;
    return next();
  }
  // Security (ACC-023): the password was changed since this session signed
  // in (routes/portal-auth.js keepThisSession) - sign it out.
  if ((Number(account.session_version) || 0) !== (Number(req.session.portalSessionVersion) || 0)) {
    req.session.portalAccountId = null;
    return next();
  }
  req.portalAccount = account;
  req.portalRoles = await rolesForAccount(account.id);
  req.portalPermissions = await permissionsForAccount(account.id);
  req.isMasterAccount = account.id === (await masterAccountId());
  res.locals.isMasterAccount = req.isMasterAccount;
  res.locals.portalAccount = account;
  res.locals.portalRoles = req.portalRoles;
  res.locals.portalPermissions = req.portalPermissions;
  res.locals.pushPublicKey = require('../utils/pushProvider').publicKey();
  await applyAutoLock(req);
  if (await applyActingStudent(req, res)) return;
  next();
}

// A real request: "Parents can access student portal. All parents get
// access to student portal. When parent clicks on student portal in the
// portal picker it will show a list of that parent's students to choose
// from. They can then click that student and the student portal will
// open to that student's settings." A parent (with no Student login of
// their own) picks one of their own family's students at /portal/students
// (routes/portal-auth.js), stored as session.actingStudentId. On Student
// Portal pages (/student...) only, that student is req.actingStudent and
// the request carries the Student role and its permissions, so every
// Student Portal page works for them as that student. Returns true when
// it already answered the request (sent to the student picker).
async function actingStudentFor(account, studentId, anyStudent) {
  if (!account || !studentId) return null;
  const db = require('../db');
  // A real request: "It also didn't ask me which student portal is
  // wanted to see" - a Main Admin can open any student's portal.
  if (anyStudent) {
    return db.prepare("SELECT * FROM members WHERE id = ? AND member_type = 'student' AND active = 1").get(studentId);
  }
  if (!account.member_id) return null;
  return db
    .prepare(
      `SELECT s.* FROM members s JOIN members p ON p.id = ? AND p.family_id IS NOT NULL AND s.family_id = p.family_id
       WHERE s.id = ? AND s.member_type = 'student' AND s.active = 1`
    )
    .get(account.member_id, studentId);
}

// Whether this account picks a student to view the Student Portal as
// (a parent, or a Main Admin) rather than being a student itself. An
// adult who was also handed the Student role still picks - only an
// account whose own member is a student opens its own portal.
async function studentPortalPicker(req) {
  const roles = req.portalRoles;
  const isAdmin = !!req.isMasterAccount || roles.some((r) => r.key === 'main_admin');
  if (!isAdmin && !roles.some((r) => r.key === 'parent')) return null;
  if (roles.some((r) => r.key === 'student')) {
    if (!req.portalAccount.member_id) return null;
    const db = require('../db');
    const own = await db.prepare('SELECT member_type FROM members WHERE id = ?').get(req.portalAccount.member_id);
    if (!own || own.member_type === 'student') return null;
  }
  // A real request: "When a parent clicks student portal it should only
  // show their kids as an option. Not all students!" A parent - admin
  // title or not - picks only from their own family's students; only a
  // Main Admin with no students of their own can pick any student.
  if (!isAdmin) return { anyStudent: false };
  return { anyStudent: !(await hasOwnStudents(req.portalAccount)) };
}

async function hasOwnStudents(account) {
  if (!account || !account.member_id) return false;
  const db = require('../db');
  const row = await db
    .prepare(
      `SELECT 1 AS ok FROM members s JOIN members p ON p.id = ? AND p.family_id IS NOT NULL AND s.family_id = p.family_id
       WHERE s.member_type = 'student' AND s.active = 1 LIMIT 1`
    )
    .get(account.member_id);
  return !!row;
}

async function applyActingStudent(req, res) {
  const roles = req.portalRoles;
  const picker = await studentPortalPicker(req);
  if (!picker) return false;
  res.locals.parentCanUseStudentPortal = true;
  res.locals.studentPortalPickAny = picker.anyStudent;
  if (!/^\/student(\/|$)/.test(req.path)) return false;
  const student = await actingStudentFor(req.portalAccount, req.session && req.session.actingStudentId, picker.anyStudent);
  if (!student) {
    if (req.session) req.session.actingStudentId = null;
    // Only a real page visit (a browser asking for HTML) goes to the
    // picker - a data request still gets the normal refusal.
    if (req.method === 'GET' && /text\/html/.test(req.get('Accept') || '')) {
      res.redirect('/portal/students');
      return true;
    }
    return false;
  }
  const db = require('../db');
  const studentRole = await db.prepare("SELECT * FROM roles WHERE key = 'student'").get();
  if (studentRole && !roles.some((r) => r.key === 'student')) req.portalRoles = [...roles, studentRole];
  const studentPerms = await db
    .prepare("SELECT p.key FROM permissions p JOIN role_permissions rp ON rp.permission_id = p.id JOIN roles r ON r.id = rp.role_id WHERE r.key = 'student'")
    .all();
  req.portalPermissions = new Set([...req.portalPermissions, ...studentPerms.map((r) => r.key)]);
  req.actingStudent = student;
  res.locals.actingStudent = student;
  res.locals.portalRoles = req.portalRoles;
  res.locals.portalPermissions = req.portalPermissions;
  return false;
}

// The Student Portal's own "who am I" - the signed-in student, or the
// student a parent picked (applyActingStudent above).
async function studentPortalMember(req) {
  if (req.actingStudent) return req.actingStudent;
  return memberForAccount(req.portalAccount.id);
}

// A real request: "Parked under accounting page should be removed... Make
// sure this accounting feature for parked works the same for locked." A
// parent whose family's billing parent has an Auto-Lock invoice unpaid
// past its due date is locked (utils/payments.js's recalculateParkedStatus
// sets the family's parent logins to 'suspended', the same as Members >
// Lock) on their very next click, and shows on Members > Locked. Admin
// accounts are never locked this way, so an admin can't lock themselves
// out. A family already locked once by this invoice (members.parked) is
// left alone, so an admin's manual Unlock on the Locked page sticks.
async function applyAutoLock(req) {
  if (req.portalAccount.status !== 'active') return;
  if (req.isMasterAccount || !req.portalAccount.member_id) return;
  if (req.portalRoles.some((r) => r.key === 'main_admin' || r.key === 'coop_admin')) return;
  if (!req.portalRoles.some((r) => r.key === 'parent')) return;
  const db = require('../db');
  const payments = require('../utils/payments');
  // Once per server start (cached): one-time upgrades, e.g. making older
  // unpaid class fees Auto-Lock, before checking this family.
  await payments.upgradeParkedToLocked();
  const payerId = await require('../utils/members').primaryParentForBilling(req.portalAccount.member_id);
  if (!(await payments.overdueAutoLockCharge(payerId))) return;
  await payments.recalculateParkedStatus(payerId);
  const fresh = await db.prepare('SELECT status FROM member_accounts WHERE id = ?').get(req.portalAccount.id);
  if (fresh) req.portalAccount.status = fresh.status;
}

// Locked (suspended) accounts can only use their Accounting page and the
// online-payment return pages (/pay).
function confinedRedirect(req) {
  if (req.portalAccount.status !== 'suspended') return null;
  const path = req.originalUrl.split('?')[0];
  if (path.startsWith('/accounting') || path.startsWith('/pay')) return null;
  return '/accounting?locked=1';
}

// A real bug report: "after adding 4 categories it asks me to log in and
// then goes to a 404 page." A session that expires mid-use lands its
// NEXT request here - for a POST (an add/edit/delete form's own action
// URL), that's write-only, with no GET handler of its own. Re-logging in
// follows `next` with a plain GET (routes/portal-auth.js's own
// res.redirect(next)), so replaying a POST-only URL that way 404s
// outright - only a GET request's own URL is safe to send a signed-in
// account straight back to. Shared by every guard below.
function loginRedirectUrl(req) {
  return req.method === 'GET' ? '/login?next=' + encodeURIComponent(req.originalUrl) : '/login';
}

// Requires a signed-in, active account - anything past this point can
// read req.portalAccount safely. A 'suspended' (Locked) account is
// signed in (attachPortalAccount above keeps its session) but confined
// to /accounting - "unless to see and pay their account balance" - so
// every OTHER requirePortalAuth-gated route (every portal router already
// mounts this at the top) redirects it there instead of letting it
// through, with no changes needed in any of those individual routers.
function requirePortalAuth(req, res, next) {
  if (!req.portalAccount) return res.redirect(loginRedirectUrl(req));
  // req.originalUrl (not req.path, which is relative to wherever this
  // middleware is mounted - e.g. '/' inside routes/accounting.js's own
  // router.use(requirePortalAuth)) always carries the real, full request
  // path, so this check is correct regardless of which router this runs
  // inside of.
  const confined = confinedRedirect(req);
  if (confined) return res.redirect(confined);
  next();
}

// Requires the signed-in account to hold the given role key (a role key
// doubles as its portal's identifier - see the roles seeded in
// db/bootstrapPg.js). A 403 page, not a redirect, for an authenticated
// account trying a portal it doesn't hold - the person IS logged in,
// they're just not authorized for this one, so bouncing them to /login
// would be misleading.
function requirePortal(roleKey) {
  return function (req, res, next) {
    if (!req.portalAccount) return res.redirect(loginRedirectUrl(req));
    const confined = confinedRedirect(req);
    if (confined) return res.redirect(confined);
    if (!req.portalRoles.some((r) => r.key === roleKey)) {
      return res
        .status(403)
        .render('403', { title: 'Not Authorized', message: "You don't have access to this portal.", backHref: '/portal', backLabel: 'Back to My Portals' });
    }
    next();
  };
}

// Requires a specific granular capability (see the permissions catalog
// in db/bootstrapPg.js) rather than a whole role/portal - for an action
// inside a portal that not every member of that portal should
// necessarily be able to do.
function requirePortalPermission(permissionKey) {
  return function (req, res, next) {
    if (!req.portalAccount) return res.redirect(loginRedirectUrl(req));
    const confined = confinedRedirect(req);
    if (confined) return res.redirect(confined);
    if (!req.portalPermissions.has(permissionKey)) {
      return res
        .status(403)
        .render('403', { title: 'Not Authorized', message: "You don't have permission to do that.", backHref: '/portal', backLabel: 'Back to My Portals' });
    }
    next();
  };
}

// A real request: "Portal permissions... permission to view each of
// these pages and subpages... unchecking removes the permission and the
// page disappears" - for a shared Community & Commerce page reached from
// more than one portal's own nav under the SAME URL (Events, Chat,
// Business Directory, Classifieds, Store, Photos, Accounting - see
// views/partials/portal-nav.ejs's own comment on this), each portal that
// lists it gets its own independent permission key rather than one
// shared key, so a Main Admin can hide it from Students without also
// hiding it from Parents. `entries` is [{role, key}, ...] - one pair per
// portal role that actually has a nav entry for this page. An account
// passes if it holds ANY of those keys through ANY role it has; an
// account whose roles don't include ANY of the roles listed here at all
// (e.g. a Main-Admin-only or Co-op-Admin-only account, or signed out) is
// entirely unaffected - this feature's enforcement only ever narrows
// access for a role that's actually being offered a view/hide choice
// over this exact page, never a role nothing here was ever written for,
// so this stays purely additive (zero behavior change) until a Main
// Admin deliberately unchecks one of these for a role that currently
// has it granted.
function requireAnyPortalPermission(entries) {
  return function (req, res, next) {
    if (!req.portalAccount) return next();
    const applicable = entries.filter((e) => req.portalRoles.some((r) => r.key === e.role));
    if (applicable.length === 0) return next();
    if (applicable.some((e) => req.portalPermissions.has(e.key))) return next();
    return res
      .status(403)
      .render('403', { title: 'Not Authorized', message: "You don't have permission to do that.", backHref: '/portal', backLabel: 'Back to My Portals' });
  };
}

// A real request: "Teacher portal, remove the following tabs and
// features. Business directory, classifieds, resources, store,
// academics, babysitters, reading challenge, store, accounting and
// events. Make sure all teacher portal tabs, buttons and pages stay in
// teacher portal." Resources/Academics/Reading Challenge/the real
// Babysitters directory page already live under requirePortal('parent')
// (routes/parent-portal.js) and were never reachable by a teacher-only
// account in the first place - routes/babysitters.js itself is just a
// shared photo proxy, not a browsable page, so it's untouched. Business
// Directory, Classifieds, Shop, Accounting, and the member Events pages
// (routes/directory.js, classifieds.js, store.js, accounting.js,
// events.js) are the ones any authenticated portal account could
// actually browse - this closes that gap for a TEACHER-ONLY account (no
// other portal role). An account that's ALSO a Parent (self-signed-up to
// teach a class on top of their existing Parent Portal account, a real
// everyday case here) keeps full access to these as a parent, completely
// unaffected - only an account with no role but 'teacher' is blocked.
// Never touches logged-out/public access (req.portalAccount unset) -
// Events/Directory/Classifieds already show their own public-visibility
// items to a signed-out visitor, a separate, intentional concern.
function blockTeacherOnlyAccounts(req, res, next) {
  if (req.portalAccount && req.portalRoles.length > 0 && req.portalRoles.every((r) => r.key === 'teacher')) {
    return res
      .status(403)
      .render('403', { title: 'Not Authorized', message: "This isn't available from the Co-op Teacher Portal.", backHref: '/teacher', backLabel: 'Back to Co-op Teacher Portal' });
  }
  next();
}

module.exports = { isArchivedAccount, actingStudentFor, studentPortalMember, loadPortalSession, requirePortalAuth, requirePortal, requirePortalPermission, requireAnyPortalPermission, blockTeacherOnlyAccounts };
