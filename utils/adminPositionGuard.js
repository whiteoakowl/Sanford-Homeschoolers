// Security (ACC-024, privilege escalation): giving someone an admin
// position also gives them that position's permissions, so it takes the
// same permission as Main Admin > Settings > Admins (manage_users), or the
// master account. Used by both member edit forms.
function canManageAdminPositions(req) {
  return Boolean(req.isMasterAccount || (req.portalPermissions && req.portalPermissions.has('manage_users')));
}

module.exports = { canManageAdminPositions };
