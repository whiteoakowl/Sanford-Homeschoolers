// Authentication and role/permission lookups for the new member-facing
// portal platform (Parent/Student/Teacher/Co-op Admin/Main Admin) - a
// completely separate login system from the single shared Admin account
// (routes/admin.js, req.session.adminId) and from the kiosk's own
// pick-your-name trust model (routes/kiosk.js, no login at all). A
// member_accounts row is the credential; roles held via
// member_account_roles determine which portals and permissions it can
// reach - see middleware/portalAuth.js for how routes enforce that.
const bcrypt = require('bcryptjs');
const db = require('../db');
const { byLastName } = require('./members');

async function findAccountByEmail(email) {
  return db.prepare('SELECT * FROM member_accounts WHERE LOWER(email) = LOWER(?)').get((email || '').trim());
}

async function findAccountById(id) {
  return db.prepare('SELECT * FROM member_accounts WHERE id = ?').get(id);
}

async function verifyPassword(account, password) {
  return bcrypt.compareSync(password || '', account.password_hash);
}

function hashPassword(password) {
  return bcrypt.hashSync(password, 10);
}

// A real request: "Portal Choosing page. Change order. Parent portal,
// Co-op Teacher, Family School Management Portal, Main Admin Portal,
// Co-op Admin Portal, Student Portal." Originally just the Portal
// Switcher's own display-only re-sort (routes/portal-auth.js's
// sortForPortalSwitcher) - moved here so a later real request ("Portal
// permissions page order should be the same as portal choosing order")
// could reuse the exact same order for views/main-admin-roles.ejs's own
// role-card list (routes/main-admin.js) without duplicating it. Any role
// key not listed here (there isn't one today) just keeps falling in
// after every key that is, in whatever order it was in.
const PORTAL_SWITCHER_CARD_ORDER = ['parent', 'teacher', 'family_school', 'main_admin', 'coop_admin', 'student'];
function sortByPortalSwitcherOrder(items, keyOf) {
  const order = PORTAL_SWITCHER_CARD_ORDER;
  return [...items].sort((a, b) => {
    const ai = order.indexOf(keyOf(a));
    const bi = order.indexOf(keyOf(b));
    return (ai === -1 ? order.length : ai) - (bi === -1 ? order.length : bi);
  });
}

// Every role a member account currently holds, e.g. [{key:'parent',...},
// {key:'teacher',...}] - the source of truth for both the portal
// switcher (one entry per role whose key is a real portal) and every
// requirePortalRole check.
const ROLES_FOR_ACCOUNT_SQL = `SELECT r.id, r.key, r.label, r.description
       FROM roles r
       JOIN member_account_roles mar ON mar.role_id = r.id
       WHERE mar.member_account_id = ?
       ORDER BY r.label`;

// A real request: "Make sure all member have homeschool management portal
// access. This should automatically be on everyone's account, except
// students." Family School Management comes with the 'parent' role
// (routes/portal-auth.js's own expandPortalRoles), so any non-student
// member's login that's missing it gets it back here - whichever way the
// login was made, and even if its portals were edited by hand.
async function ensureFamilySchoolRole(accountId) {
  const info = await db
    .prepare(
      `INSERT INTO member_account_roles (member_account_id, role_id)
       SELECT ma.id, r.id FROM member_accounts ma JOIN members m ON m.id = ma.member_id, roles r
        WHERE ma.id = ? AND m.member_type <> 'student' AND r.key = 'parent'
       ON CONFLICT DO NOTHING`
    )
    .run(accountId);
  return Number(info.changes) > 0;
}

async function rolesForAccount(accountId) {
  const roles = await db.prepare(ROLES_FOR_ACCOUNT_SQL).all(accountId);
  // Students never get it; everyone else already holding 'parent' needs nothing.
  if (roles.some((r) => r.key === 'parent' || r.key === 'student')) return roles;
  if (await ensureFamilySchoolRole(accountId)) return db.prepare(ROLES_FOR_ACCOUNT_SQL).all(accountId);
  return roles;
}

// Every permission key granted by ANY role this account holds, UNIONED
// with every permission granted by any Admin Position the underlying
// member holds - a real request: "the roles and permissions are listed
// below [on each admin position's own edit window]... we won't need a
// separate roles/permissions tab under settings." Confirmed a position's
// permissions belong to the position itself (utils/adminPositions.js's
// own setPositionPermissions), so anyone currently holding it shares the
// same grant, same as a role. A plain Set of strings (e.g.
// 'manage_classes') so a route only ever needs
// `permissions.has('manage_classes')`, never a role-name comparison.
// A real request: "An admin should not have automatic access by default
// to every page. Even if they are added to the co-op admin or main admin
// portal i should be able to lock them from... certain features." Holding
// the main_admin/coop_admin role only opens that portal - its pages come
// from the admin positions this member holds (Main Admin > Settings >
// Admins), never from the role's own blanket grants. The master account keeps every
// permission so it can never lock itself out. Member portal permissions
// (parent/student/teacher/family_school) still come from roles as before,
// and so does anything a Main Admin deliberately grants to any OTHER role
// (e.g. a custom Moderator role holding manage_forum) - only the blanket
// defaults that come with the main_admin/coop_admin roles are ignored.
const ADMIN_ROLE_KEYS = ['main_admin', 'coop_admin'];

async function permissionsForAccount(accountId) {
  if (accountId && accountId === (await masterAccountId())) {
    const all = await db.prepare('SELECT key FROM permissions').all();
    return new Set(all.map((r) => r.key));
  }
  const rows = await db
    .prepare(
      `SELECT DISTINCT p.key
       FROM permissions p
       JOIN role_permissions rp ON rp.permission_id = p.id
       JOIN member_account_roles mar ON mar.role_id = rp.role_id
       JOIN roles r ON r.id = mar.role_id
       WHERE mar.member_account_id = ?
         AND r.key NOT IN ('${ADMIN_ROLE_KEYS.join("', '")}')
       UNION
       SELECT DISTINCT p.key
       FROM permissions p
       JOIN admin_position_permissions app ON app.permission_id = p.id
       JOIN member_admin_positions map ON map.admin_position_id = app.admin_position_id
       JOIN member_accounts ma ON ma.member_id = map.member_id
       WHERE ma.id = ?`
    )
    .all(accountId, accountId);
  return new Set(rows.map((r) => r.key));
}

// The member profile (name, family, photo, medical notes - the existing
// domain model) this login account belongs to.
async function memberForAccount(accountId) {
  return db.prepare('SELECT m.* FROM members m JOIN member_accounts ma ON ma.member_id = m.id WHERE ma.id = ?').get(accountId);
}

// The name a portal's home page greets ("Hello, [name]") - the signed-in
// account's own member name, or null (Main Admin's master account may
// have no member record).
async function greetingNameForAccount(accountId) {
  if (!accountId) return null;
  const member = await memberForAccount(accountId);
  return (member && member.name) || null;
}

// Self + every other active member sharing the account's own family_id -
// the full set of people this account can act on behalf of (register for
// an event, submit a directory/classifieds listing, etc.). Broader than
// routes/parent-portal.js's own student-only childrenForAccount: any
// portal account, not just a parent, should be able to act for its whole
// family, not only its kids. Shared here (rather than redefined per
// route file) once more than one Community & Commerce feature needed
// the exact same "who can this account act for" scope.
async function familyForAccount(accountId) {
  const self = await memberForAccount(accountId);
  if (!self) return [];
  if (!self.family_id) return [self];
  const rest = (await db.prepare('SELECT * FROM members WHERE family_id = ? AND id != ? AND active = 1').all(self.family_id, self.id)).sort(byLastName);
  return [self, ...rest];
}

// A real request: "all members should already have a portal account." A
// brand-new member (created via either portal's own New Member form) now
// gets an active account automatically at creation time, instead of
// needing a later /bulk-create-accounts pass (routes/main-admin-
// members.js's own one-shot retrofit for members added before this
// existed) - same starting password and the same two skip conditions
// that bulk pass already established: no email on file to log in with,
// or that email already belongs to a different account. createdByAccountId
// is a Main Admin portal account when the caller has one (recorded as who
// approved it) - Co-op Admin's own separate, older session-based admin
// login has no such account to attribute it to, so it's null there,
// which approved_by_account_id already allows.
// password: a real request ("each parent/student should have an email
// and password text box" on the Add Member form) - an admin filling out
// this form can type the actual login password right there instead of
// everyone starting on the same default; falls back to that default
// ('changeme123') when left blank, same as before this parameter existed.
async function ensurePortalAccountForMember(memberId, email, createdByAccountId, password) {
  const trimmedEmail = (email || '').trim();
  if (!trimmedEmail) return { status: 'no_email' };
  if (await findAccountByEmail(trimmedEmail)) return { status: 'email_in_use' };
  await db
    .prepare(
      "INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at, approved_by_account_id) VALUES (?, ?, ?, 'active', now_text(), ?)"
    )
    .run(memberId, trimmedEmail, hashPassword(password || 'changeme123'), createdByAccountId || null);
  // A real request: "All parents automatically have access to parent
  // portal, and home school management portal once their membership is
  // approved. Students get access to a portal if their parents create an
  // email and password for them in profile settings." A login made here
  // used to get no portal at all - now a parent's gets the Parent Portal
  // (Family School Management comes with it) and a student's - only ever
  // made when someone enters that student's own email and password - the
  // Student Portal.
  const member = await db.prepare('SELECT member_type FROM members WHERE id = ?').get(memberId);
  const roleKey = member && (member.member_type === 'parent' || member.member_type === 'admin') ? 'parent' : member && member.member_type === 'student' ? 'student' : null;
  if (roleKey) {
    await db
      .prepare(
        `INSERT INTO member_account_roles (member_account_id, role_id)
         SELECT ma.id, r.id FROM member_accounts ma, roles r WHERE ma.member_id = ? AND r.key = ?
         ON CONFLICT DO NOTHING`
      )
      .run(memberId, roleKey);
  }
  return { status: 'created' };
}

// A real request: "The main admin portal is now where the master lives.
// Master log in as full control of everything... This should not affect
// member admin access to portals." The master is ONE account - the
// original Main Admin login (the first account ever given the main_admin
// role, i.e. db/bootstrapPg.js's seeded "Main Admin"), recorded once in
// app_settings so it stays fixed even if its email changes or more Main
// Admin members are added later. Other members keep exactly the access
// their own roles/permissions give them.
// A later real request: "Master admin log in ... should show a list of
// members marked as admins. Choose from the dropdown menu and save which
// member is the master admin" - setMasterAccountId below. The cache is
// short-lived so every running server instance picks up a change.
const MASTER_CACHE_MS = 30 * 1000;
let masterAccountIdCache = null;
let masterAccountIdCachedAt = 0;
async function masterAccountId() {
  if (masterAccountIdCache && Date.now() - masterAccountIdCachedAt < MASTER_CACHE_MS) return masterAccountIdCache;
  const saved = await db.prepare("SELECT value FROM app_settings WHERE key = 'master_account_id'").get();
  if (saved && Number(saved.value)) {
    masterAccountIdCache = Number(saved.value);
    masterAccountIdCachedAt = Date.now();
    return masterAccountIdCache;
  }
  const first = await db
    .prepare("SELECT MIN(mar.member_account_id) AS id FROM member_account_roles mar JOIN roles r ON r.id = mar.role_id WHERE r.key = 'main_admin'")
    .get();
  if (!first || !first.id) return null;
  await db.prepare("INSERT INTO app_settings (key, value) VALUES ('master_account_id', ?) ON CONFLICT (key) DO NOTHING").run(String(first.id));
  const stored = await db.prepare("SELECT value FROM app_settings WHERE key = 'master_account_id'").get();
  masterAccountIdCache = Number(stored.value);
  masterAccountIdCachedAt = Date.now();
  return masterAccountIdCache;
}

// Active accounts holding the Main Admin role - the choices for master.
async function mainAdminCandidates() {
  return db
    .prepare(
      `SELECT DISTINCT ma.id, ma.email, m.name FROM member_accounts ma
       JOIN member_account_roles mar ON mar.member_account_id = ma.id
       JOIN roles r ON r.id = mar.role_id AND r.key = 'main_admin'
       LEFT JOIN members m ON m.id = ma.member_id
       WHERE ma.status = 'active'
       ORDER BY m.name, ma.email`
    )
    .all();
}

// Makes `accountId` the master. Only an active Main Admin account can be.
async function setMasterAccountId(accountId) {
  const id = Number(accountId);
  if (!(await mainAdminCandidates()).some((c) => c.id === id)) return false;
  await db.prepare("INSERT INTO app_settings (key, value) VALUES ('master_account_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(id));
  masterAccountIdCache = id;
  masterAccountIdCachedAt = Date.now();
  return true;
}

// A real request: "When an email is update on a member profile the
// account log in email should automatically change as well." Every
// member profile save calls syncLoginEmail after saving members.email;
// loginEmailTaken lets a form refuse the change up front when another
// login already uses that email (logins must stay unique).
async function loginEmailTaken(memberId, email) {
  const wanted = (email || '').trim();
  if (!wanted) return false;
  const other = await findAccountByEmail(wanted);
  return !!(other && other.member_id !== memberId);
}

async function syncLoginEmail(memberId, email) {
  const wanted = (email || '').trim();
  if (!wanted) return false;
  const account = await db.prepare("SELECT id, email FROM member_accounts WHERE member_id = ? AND status != 'closed'").get(memberId);
  if (!account || account.email === wanted) return false;
  if (await loginEmailTaken(memberId, wanted)) return false;
  await db.prepare('UPDATE member_accounts SET email = ? WHERE id = ?').run(wanted, account.id);
  return true;
}

module.exports = {
  ensureFamilySchoolRole,
  mainAdminCandidates,
  setMasterAccountId,
  greetingNameForAccount,
  masterAccountId,
  loginEmailTaken,
  syncLoginEmail,
  findAccountByEmail,
  findAccountById,
  verifyPassword,
  hashPassword,
  rolesForAccount,
  permissionsForAccount,
  memberForAccount,
  familyForAccount,
  ensurePortalAccountForMember,
  PORTAL_SWITCHER_CARD_ORDER,
  sortByPortalSwitcherOrder,
};
