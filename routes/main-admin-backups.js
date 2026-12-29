// Main Admin > Settings > Backups - the master (owner) account only. Shows
// each daily backup and practice restore, what is left out of backups, how
// much storage they use, and a Download button for keeping a copy
// somewhere else. Downloads go straight from the private "backups" bucket
// through a link that works for 10 minutes; the bucket itself stays
// private (utils/backupStorage.js).
const express = require('express');
const router = express.Router();
const { requirePortalAuth, requirePortal } = require('../middleware/portalAuth');
const siteBackup = require('../utils/siteBackup');
const { supabaseBackupStorage } = require('../utils/backupStorage');
const { formatTimestamp } = require('../utils/dates');

// Tests swap in the in-memory storage.
let storageFactory = () => supabaseBackupStorage();
router.setStorageFactory = (fn) => {
  storageFactory = fn;
};

function ownerOnly(req, res, next) {
  if (req.isMasterAccount) return next();
  return res.status(403).render('403', { title: 'Not Authorized', message: 'Only the owner account can see backups.', backHref: '/main-admin/settings', backLabel: 'Back to Settings' });
}

router.use(requirePortalAuth, requirePortal('main_admin'), ownerOnly);

router.get('/', async (req, res) => {
  const runs = await siteBackup.recentRuns(40);
  res.render('main-admin-backups', {
    title: 'Backups',
    runs,
    used: await siteBackup.storageUsed(),
    storageReady: Boolean(storageFactory()),
    leftOut: { tables: siteBackup.SKIP_TABLES, columns: siteBackup.SKIP_COLUMNS },
    files: null,
    notice: req.query.notice || null,
    error: req.query.error || null,
    formatTimestamp,
  });
});

router.post('/start', async (req, res) => {
  const storage = storageFactory();
  if (!storage) return res.redirect('/main-admin/settings/backups?error=' + encodeURIComponent('Storage is not set up (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).'));
  const kind = req.body.kind === 'restore_test' ? 'restore_test' : 'backup';
  const id = kind === 'restore_test' ? await siteBackup.startRestoreTest() : await siteBackup.startBackup();
  if (!id) {
    const why = kind === 'restore_test' ? 'Another run is still going, or no backup has passed yet.' : 'Another run is still going.';
    return res.redirect('/main-admin/settings/backups?error=' + encodeURIComponent(why));
  }
  // A few seconds now; the scheduled job finishes it (every 5 minutes).
  await siteBackup.runSteps(storage, { budgetMs: 4000 });
  res.redirect('/main-admin/settings/backups?notice=' + encodeURIComponent(kind === 'restore_test' ? 'Practice restore started. It finishes on its own; refresh this page to follow it.' : 'Backup started. It finishes on its own within about an hour; refresh this page to follow it.'));
});

router.get('/download', async (req, res) => {
  const storage = storageFactory();
  const newest = await siteBackup.newestPassedBackup();
  if (!storage || !newest) return res.redirect('/main-admin/settings/backups?error=' + encodeURIComponent('There is no backup that passed yet.'));
  if (newest.bundle_path) return res.redirect(await storage.signedUrl(newest.bundle_path, 600));
  // No one-file download: list every file with its own link instead.
  const job = await siteBackup.getJob(newest.id);
  const files = [{ name: 'manifest.json', url: await storage.signedUrl(`${job.folder}/manifest.json`, 600) }];
  for (const entry of Object.values(job.manifest.tables || {})) {
    for (const part of entry.parts) files.push({ name: part.path.slice(job.folder.length + 1), url: await storage.signedUrl(part.path, 600) });
  }
  res.render('main-admin-backups', { title: 'Backups', runs: [], used: await siteBackup.storageUsed(), storageReady: true, leftOut: { tables: siteBackup.SKIP_TABLES, columns: siteBackup.SKIP_COLUMNS }, files, notice: null, error: null, formatTimestamp });
});

module.exports = router;
