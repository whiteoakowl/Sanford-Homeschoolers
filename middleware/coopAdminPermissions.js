// Co-op Admin page permissions - a real request: "Each roles and
// permissions setting should be about the admin having access to change
// those settings. It should be about managing main admin and co-op admin
// portal and what administrative things they can manage on the website."
// Each Co-op Admin page/subpage has its own manage_coop_* key (see
// utils/portalPageCatalog.js's COOP_ADMIN_PAGES); a signed-in Co-op Admin
// whose roles/admin positions don't grant a page's key gets a 403 there.
// The coop_admin and main_admin roles hold every key by default
// (db/bootstrapPg.js), so nothing changes for anyone until a key is
// actually withheld. Requests with no Co-op Admin access at all fall
// through untouched to each route's own requireAdmin (login redirect).
const { hasCoopAdminAccess } = require('./requireAdmin');
const { coopAdminKeysForUrl } = require('../utils/portalPageCatalog');

function coopAdminPermissions(req, res, next) {
  if (!req.portalAccount || !hasCoopAdminAccess(req) || req.isMasterAccount) return next();
  const keys = coopAdminKeysForUrl(req.baseUrl + req.url);
  const permissions = req.portalPermissions || new Set();
  if (keys.every((key) => permissions.has(key))) return next();
  const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
  if (wantsJson) return res.status(403).json({ error: 'Not authorized' });
  return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have permission to do that.", backHref: '/admin', backLabel: 'Back to Co-op Admin' });
}

module.exports = coopAdminPermissions;
