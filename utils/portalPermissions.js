// Portal Permissions - shared helpers behind the "Edit Permissions" bulk
// mode on both Main Admin's and Co-op Admin's own Members pages, plus the
// read-only Portal Permissions category on both portals' member profile
// pages. A real request: "portal permissions should be an admin only
// category on each member form/profile... there should be a button on
// the member page that says edit permissions. this allows you to still
// see the member list but now check boxes appear next to each name
// asking to select sections to put members in and portal permissions."
//
// "Portal permissions" here means which portal role(s) (parent/student/
// teacher/coop_admin/main_admin - see db/bootstrapPg.js's PORTAL_ROLES) a
// member's own portal login holds, NOT the granular permission checkboxes
// a role itself grants (those stay Main Admin > Roles & Permissions -
// unchanged) - a member's list-page checkbox toggles their ROLE
// membership, the same role set both the per-member Edit page and the
// list's own bulk "Edit Permissions" mode manage (the standalone Users
// tab that used to do this one account at a time is gone - every member
// already has an account, managed from their own profile). Section assignment
// (member_sections) is unrelated to accounts at all - see
// utils/sections.js's own header comment - so it's always editable
// regardless of whether a member has a portal login yet.
const db = require('../db');
const { ensurePortalAccountForMember } = require('./portalAuth');

// { account, roleIds: Set<number> } - roleIds is empty (not null) when
// there's no account, so callers can treat "no account" and "account
// with no roles yet" uniformly for read purposes; only account itself
// (null vs a row) distinguishes "can't grant a role here at all" from
// "can, just hasn't yet".
async function portalStatusForMember(memberId) {
  const account = await db.prepare('SELECT * FROM member_accounts WHERE member_id = ?').get(memberId);
  if (!account) return { account: null, roleIds: new Set() };
  const rows = await db.prepare('SELECT role_id FROM member_account_roles WHERE member_account_id = ?').all(account.id);
  return { account, roleIds: new Set(rows.map((r) => r.role_id)) };
}

// Same shape as portalStatusForMember, batched for a whole list page - one
// query per table instead of two per row.
async function portalStatusForMembers(memberIds) {
  const result = {};
  for (const id of memberIds) result[id] = { account: null, roleIds: new Set() };
  if (memberIds.length === 0) return result;

  const placeholders = memberIds.map(() => '?').join(',');
  const accounts = await db.prepare(`SELECT * FROM member_accounts WHERE member_id IN (${placeholders})`).all(...memberIds);
  const accountIdByMemberId = {};
  for (const a of accounts) {
    result[a.member_id].account = a;
    accountIdByMemberId[a.id] = a.member_id;
  }
  const accountIds = accounts.map((a) => a.id);
  if (accountIds.length === 0) return result;
  const accountPlaceholders = accountIds.map(() => '?').join(',');
  const roleRows = await db.prepare(`SELECT member_account_id, role_id FROM member_account_roles WHERE member_account_id IN (${accountPlaceholders})`).all(...accountIds);
  for (const r of roleRows) {
    const memberId = accountIdByMemberId[r.member_account_id];
    result[memberId].roleIds.add(r.role_id);
  }
  return result;
}

async function sectionIdsForMembers(memberIds) {
  const result = {};
  for (const id of memberIds) result[id] = new Set();
  if (memberIds.length === 0) return result;
  const placeholders = memberIds.map(() => '?').join(',');
  const rows = await db.prepare(`SELECT member_id, section_id FROM member_sections WHERE member_id IN (${placeholders})`).all(...memberIds);
  for (const r of rows) result[r.member_id].add(r.section_id);
  return result;
}

// Replaces a member's ENTIRE section list with exactly `sectionIds` -
// this is a full reconcile (not an add-only), matching how the bulk
// checkbox row represents the member's complete current selection, not
// an incremental change.
async function setMemberSections(memberId, sectionIds) {
  await db.withTransaction(async (tx) => {
    await tx.prepare('DELETE FROM member_sections WHERE member_id = ?').run(memberId);
    for (const sectionId of sectionIds) {
      await tx.prepare('INSERT INTO member_sections (member_id, section_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(memberId, sectionId);
    }
  });
}

// Replaces a member's portal roles - a no-op (returns false) for a
// member with no portal account yet, since member_account_roles has
// nothing to attach to without one; granting someone their FIRST portal
// login still goes through Main Admin > Users > Create Account (the only
// place that also collects the email/password a real login needs), not
// this bulk checkbox row.
// A real request: "Members who already were on the list and imported
// before changes were made... should automatically have the changeme123
// password and be able to be assigned to sections and portals." Choosing
// a portal for a member who never got a login (anyone imported before
// accounts were created automatically) creates that login on the spot -
// password changeme123, same default as every new member - instead of the
// choice being silently dropped. Needs an email on file (the login).
async function accountForRoleAssignment(memberId, roleIds, grantedByAccountId) {
  const existing = await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(memberId);
  if (existing || roleIds.length === 0) return existing;
  const member = await db.prepare('SELECT email FROM members WHERE id = ?').get(memberId);
  if (!member) return null;
  await ensurePortalAccountForMember(memberId, member.email, grantedByAccountId || null);
  return db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(memberId);
}

// Security (ACC-024, privilege escalation): portals that carry admin
// powers - the Main Admin and Co-op Admin portals, and any role holding an
// admin-portal permission - can only be given or taken away by someone
// allowed to manage admins (manage_users) or the master account. Without
// that, nobody can change their own portals at all. `actor` is the
// request making the change; when it's left out (internal callers) the
// change goes through unchanged.
async function protectedRoleIds() {
  const rows = await db
    .prepare(
      `SELECT r.id FROM roles r WHERE r.key IN ('main_admin', 'coop_admin')
       UNION
       SELECT rp.role_id FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.portal IN ('main_admin', 'coop_admin')`
    )
    .all();
  return new Set(rows.map((r) => r.id));
}

async function allowedRoleIds(account, roleIds, actor) {
  if (!actor) return roleIds;
  const { canManageAdminPositions } = require('./adminPositionGuard');
  if (canManageAdminPositions(actor)) return roleIds;
  const current = account
    ? (await db.prepare('SELECT role_id FROM member_account_roles WHERE member_account_id = ?').all(account.id)).map((r) => r.role_id)
    : [];
  if (account && actor.portalAccount && account.id === actor.portalAccount.id) return current;
  const guarded = await protectedRoleIds();
  return [...new Set([...roleIds.filter((id) => !guarded.has(id)), ...current.filter((id) => guarded.has(id))])];
}

async function setMemberRoles(memberId, requestedRoleIds, grantedByAccountId, actor = null) {
  const existingAccount = await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(memberId);
  const roleIds = await allowedRoleIds(existingAccount, requestedRoleIds, actor);
  const account = await accountForRoleAssignment(memberId, roleIds, grantedByAccountId);
  if (!account) return false;
  await db.withTransaction(async (tx) => {
    await tx.prepare('DELETE FROM member_account_roles WHERE member_account_id = ?').run(account.id);
    for (const roleId of roleIds) {
      await tx.prepare('INSERT INTO member_account_roles (member_account_id, role_id, granted_by_account_id) VALUES (?, ?, ?)').run(account.id, roleId, grantedByAccountId || null);
    }
  });
  // Family School Management stays on every non-student's login no matter
  // which portals were picked (utils/portalAuth.js's ensureFamilySchoolRole).
  await require('./portalAuth').ensureFamilySchoolRole(account.id);
  return true;
}

// Main Admin Members' own "Bulk Edit > Add to Section(s)/Portal(s)" - a
// real request: "bulk edit button allows you to select 1 or multiple
// members and add them to a section, portal, family..." Deliberately
// additive (unlike setMemberSections/setMemberRoles above, which
// reconcile a single member's COMPLETE set) - several members share one
// chosen set of sections/roles to be added on top of whatever each
// already has, not replaced.
async function addMemberSections(memberId, sectionIds) {
  for (const sectionId of sectionIds) {
    await db.prepare('INSERT INTO member_sections (member_id, section_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(memberId, sectionId);
  }
}

// Same login-on-first-portal behavior as setMemberRoles above.
async function addMemberRoles(memberId, requestedRoleIds, grantedByAccountId, actor = null) {
  const existingAccount = await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(memberId);
  const roleIds = (await allowedRoleIds(existingAccount, requestedRoleIds, actor)).filter((id) => requestedRoleIds.includes(id));
  const account = await accountForRoleAssignment(memberId, roleIds, grantedByAccountId);
  if (!account) return false;
  for (const roleId of roleIds) {
    await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id, granted_by_account_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(account.id, roleId, grantedByAccountId || null);
  }
  return true;
}

module.exports = { portalStatusForMember, portalStatusForMembers, sectionIdsForMembers, setMemberSections, setMemberRoles, addMemberSections, addMemberRoles };
