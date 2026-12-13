// A real request: "Scheduling text to be sent later. Repair this
// feature so that when it is scheduled it will automatically send
// according to that schedule instead of having to come back and click
// send manually." Before this, "Schedule Later" only ever saved a
// text_campaigns row with status='scheduled' - nothing ever read it
// back out again except an admin manually clicking the Send button on
// POST /text/:id/send (routes/main-admin-announcements.js /
// routes/admin-announcements.js).
//
// This app has no persistent background process to run a real cron job
// on (see netlify.toml's own header comment - it's one stateless
// Netlify Function per request) and no new recurring-job infrastructure
// is being added just for this - instead, every request opportunistically
// checks for and fires any due campaign, debounced in-process so a busy
// portal doesn't re-run this query on every single request. A cold
// Netlify Function start resets the debounce to 0, so the very first
// request after a cold start always checks - the safer failure mode
// (checking slightly more often, not less) for getting a scheduled
// text out close to on time.
//
// A later real request ("Do all of the work ... for it to be 100%") made
// scheduled emails and announcements send themselves the same way, and
// added a Netlify scheduled function (netlify/functions/scheduled-sends.js,
// every 5 minutes) so they go out on time even when nobody is using the
// site.
const db = require('../db');
const textComposer = require('./textComposer');
const emailComposer = require('./emailComposer');
const { easternInputToUtcText } = require('./dates');

const CHECK_INTERVAL_MS = 60 * 1000;
let lastCheckedAt = 0;

// Announcements scheduled before this change stored the raw Eastern
// "2026-10-28T14:30" picker value; newer ones store UTC like now_text().
function announcementDueText(scheduledAt) {
  if (!scheduledAt) return null;
  return scheduledAt.includes('T') ? easternInputToUtcText(scheduledAt) : scheduledAt;
}

// Sends every scheduled text, email and announcement whose time has come.
// Returns how many of each went out. One failing send doesn't stop the rest.
async function dispatchAllDue() {
  const result = { texts: 0, emails: 0, announcements: 0 };
  const now = (await db.prepare('SELECT now_text() AS now').get()).now;
  const tryEach = async (rows, send, key) => {
    for (const row of rows) {
      try {
        if (await send(row.id)) result[key] += 1;
      } catch (err) {
        console.error(`Scheduled ${key} ${row.id} failed to send:`, err.message);
      }
    }
  };
  await tryEach(await db.prepare("SELECT id FROM text_campaigns WHERE status = 'scheduled' AND scheduled_at <= now_text()").all(), textComposer.sendScheduled, 'texts');
  await tryEach(await db.prepare("SELECT id FROM email_campaigns WHERE status = 'scheduled' AND scheduled_at <= now_text()").all(), emailComposer.sendScheduled, 'emails');
  const announcements = require('./announcements');
  const scheduled = await db.prepare("SELECT id, scheduled_at FROM announcement_log WHERE status = 'scheduled'").all();
  const dueAnnouncements = scheduled.filter((r) => {
    const due = announcementDueText(r.scheduled_at);
    return due && due <= now;
  });
  await tryEach(dueAnnouncements, announcements.sendScheduledAnnouncement, 'announcements');
  // Missed Duty / No-Show warning emails: once a day, the day after a
  // co-op day (utils/missedDutyWarnings.js).
  try {
    result.missedDutyWarnings = (await require('./missedDutyWarnings').runDaily()).sent || 0;
  } catch (err) {
    console.error('Missed duty warnings failed:', err.message);
  }
  return result;
}

async function dispatchDueTextCampaigns(nowMs = Date.now()) {
  if (nowMs - lastCheckedAt < CHECK_INTERVAL_MS) return;
  lastCheckedAt = nowMs;
  await dispatchAllDue();
}

// Test-only: lets a test force the next dispatchDueTextCampaigns() call
// to actually run instead of waiting out the real 60s debounce.
function resetDebounceForTest() {
  lastCheckedAt = 0;
}

module.exports = { dispatchDueTextCampaigns, dispatchAllDue, announcementDueText, resetDebounceForTest };
