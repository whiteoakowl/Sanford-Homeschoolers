// Runs every 5 minutes (netlify.toml [functions."site-backup"]): starts the
// daily backup from 3 AM Eastern and the monthly practice restore, and does
// about 20 seconds of work each time until they finish (utils/
// siteBackup.js). Runs on Netlify's servers - no computer needs to be on.
const app = require('../../server');
const siteBackup = require('../../utils/siteBackup');
const { supabaseBackupStorage } = require('../../utils/backupStorage');

module.exports.handler = async () => {
  try {
    await app.ready;
    const result = await siteBackup.tick(supabaseBackupStorage());
    console.log('site-backup run:', JSON.stringify(result));
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (err) {
    require('../../utils/logger').logError('Daily backup', err);
    return { statusCode: 500, body: err.message };
  }
};
