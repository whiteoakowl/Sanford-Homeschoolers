// Test helper: since "An admin should not have automatic access by
// default to every page", holding the main_admin role alone grants no
// Main Admin pages - this puts a test member in a position that grants
// every Main Admin page, the way a real Main Admin would on Settings >
// Admins.
async function grantAllMainAdminPages(db, memberId) {
  const adminPositions = require('../../utils/adminPositions');
  const title = `All Main Admin Pages ${memberId}`;
  const positionId = await adminPositions.addAdminPosition(title);
  const perms = await db.prepare("SELECT id FROM permissions WHERE portal = 'main_admin'").all();
  await adminPositions.setPositionPermissions(positionId, perms.map((p) => p.id));
  await adminPositions.addAdminPositionForMember(memberId, positionId);
}

module.exports = { grantAllMainAdminPages };
