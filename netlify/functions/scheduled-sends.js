// Runs every 5 minutes (netlify.toml [functions."scheduled-sends"]):
// sends every scheduled text, email and announcement whose time has come
// (utils/scheduledCampaigns.js), so "Schedule for Later" goes out on time
// even when nobody is using the site. Boots the app the same way app.js
// does so the database is connected and migrated first.
const app = require('../../server');
const scheduledCampaigns = require('../../utils/scheduledCampaigns');

module.exports.handler = async () => {
  try {
    await app.ready;
    const result = await scheduledCampaigns.dispatchAllDue();
    console.log('scheduled-sends run:', JSON.stringify(result));
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (err) {
    console.error('scheduled-sends run failed:', err.message);
    return { statusCode: 500, body: err.message };
  }
};
