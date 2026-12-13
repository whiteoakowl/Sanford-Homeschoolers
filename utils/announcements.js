// Shared "send an announcement" logic behind both Co-op Admin's and Main
// Admin's own Communication > Announcements tab (routes/admin-
// announcements.js, routes/main-admin-announcements.js) - a real
// request: "main admin and co-op admin announcements should be
// communication... drop down menu of who it is sent to should change to
// checkboxes so that you can choose multiple portals to send the
// announcement too." One send can now fan out to several targets at
// once (e.g. Parent + Student together), each handled the way that
// target already worked (notify() for a role, the public `announcements`
// table for "public"), with a single announcement_log row recording the
// whole send for the unified "Past Announcements" list.
const db = require('../db');
const { notify } = require('./notifications');
const { mapWithConcurrency } = require('./concurrency');
const announcementPolls = require('./announcementPolls');
const { easternInputToUtcText, formatFriendlyTimestamp } = require('./dates');

const ROLE_KEYS = ['parent', 'student', 'teacher', 'coop_admin', 'main_admin'];

// `targets` is a raw array from a checkbox group - filtered down to only
// real role keys plus the two special values ('public', 'everyone').
// 'everyone' and any specific role key can be checked together (everyone
// already covers them, but a redundant combination shouldn't error out -
// recipients naturally de-dupe below).
function normalizeTargets(targets) {
  const raw = [].concat(targets || []).map((t) => String(t).trim()).filter(Boolean);
  const valid = new Set([...ROLE_KEYS, 'public', 'everyone']);
  return [...new Set(raw.filter((t) => valid.has(t)))];
}

async function accountIdsForTargets(normalizedTargets) {
  let accountIds = new Set();
  if (normalizedTargets.includes('everyone')) {
    (await everyoneAccountIds()).forEach((id) => accountIds.add(id));
  } else {
    for (const target of normalizedTargets) {
      if (target === 'public') continue;
      (await recipientAccountIdsForRole(target)).forEach((id) => accountIds.add(id));
    }
  }
  return accountIds;
}

async function recipientAccountIdsForRole(roleKey) {
  const rows = await db
    .prepare(
      `SELECT DISTINCT ma.id FROM member_accounts ma
       JOIN member_account_roles mar ON mar.member_account_id = ma.id
       JOIN roles r ON r.id = mar.role_id
       WHERE ma.status = 'active' AND r.key = ?`
    )
    .all(roleKey);
  return rows.map((r) => r.id);
}

async function everyoneAccountIds() {
  const rows = await db.prepare("SELECT id FROM member_accounts WHERE status = 'active'").all();
  return rows.map((r) => r.id);
}

// sentByPortal: 'main_admin' or 'coop_admin' - which Communication page
// this send came from, purely informational (both write to the same
// unified log).
// `poll` (optional): { question, options, allowMultiple } from
// announcementPolls.pollFromForm - a real request: "Add polls as an
// option for announcements." The log row is written first so the poll
// and each notification's link can point at it.
async function sendAnnouncement({ title, body, targets, sentByAccountId, sentByPortal, poll = null }) {
  const normalizedTargets = normalizeTargets(targets);
  const accountIds = await accountIdsForTargets(normalizedTargets);

  const log = await db
    .prepare("INSERT INTO announcement_log (title, body, targets, recipient_count, sent_by_portal, status, sent_at) VALUES (?, ?, ?, ?, ?, 'sent', now_text()) RETURNING id")
    .get(title, body, JSON.stringify(normalizedTargets), accountIds.size, sentByPortal);
  if (poll) await announcementPolls.createPoll(log.id, poll);
  const linkUrl = poll ? announcementPolls.linkFor(log.id) : null;

  // A real performance issue: this used to await notify() one recipient
  // at a time - each call several DB round trips (and, when the type's
  // auto-send is on, real email/SMS provider calls) deep - so sending to
  // "everyone" in an 800-member co-op meant several thousand fully
  // sequential network round trips on one request. 20 at a time keeps
  // this fast without opening far more concurrent DB connections/provider
  // requests than the pool (or the provider's own rate limit) can
  // actually take at once.
  await mapWithConcurrency(Array.from(accountIds), 20, (accountId) => notify(accountId, 'announcement', { title, body, linkUrl }));

  if (normalizedTargets.includes('public')) {
    await db.prepare('INSERT INTO announcements (title, body, is_public, created_by_account_id) VALUES (?, ?, 1, ?)').run(title, body, sentByAccountId);
  }

  return { recipientCount: accountIds.size, targets: normalizedTargets, id: log.id };
}

// A real request: "send announcement should say send announcements
// now. Button next to it should say schedule for later. That button
// allows you to pick a date and time to send." Same "schedule saves
// it, an admin still has to press Send" shape utils/emailComposer.js's
// own email_campaigns already use - saves a row now, an estimated
// recipient_count for display, and nothing is notified until
// sendScheduledAnnouncement actually runs.
// sentByAccountId isn't accepted here (unlike sendAnnouncement above) -
// announcement_log has no scheduled-by column to put it in, so callers
// passing one (e.g. routes/main-admin-announcements.js's own
// req.portalAccount.id) has always been a no-op.
async function scheduleAnnouncement({ title, body, targets, scheduledAt, sentByPortal, poll = null }) {
  const normalizedTargets = normalizeTargets(targets);
  const estimatedCount = (await accountIdsForTargets(normalizedTargets)).size;
  const info = await db
    .prepare(
      "INSERT INTO announcement_log (title, body, targets, recipient_count, sent_by_portal, status, scheduled_at) VALUES (?, ?, ?, ?, ?, 'scheduled', ?) RETURNING id"
    )
    // Stored in UTC like now_text(), so it can be sent automatically when
    // due (utils/scheduledCampaigns.js).
    .get(title, body, JSON.stringify(normalizedTargets), estimatedCount, sentByPortal, scheduledAt.includes('T') ? easternInputToUtcText(scheduledAt) : scheduledAt);
  if (poll) await announcementPolls.createPoll(info.id, poll);
  return { id: info.id, recipientCount: estimatedCount, targets: normalizedTargets };
}

// Manually dispatches an already-scheduled announcement - recomputes
// recipients fresh (role membership may have changed since it was
// scheduled), same as an immediate send.
// Claims the row (marks it sent) first, so two callers at the same moment
// can't both send it.
async function sendScheduledAnnouncement(id) {
  const claimed = await db
    .prepare("UPDATE announcement_log SET status = 'sent', sent_at = now_text() WHERE id = ? AND status = 'scheduled' RETURNING id")
    .get(id);
  if (!claimed) return null;
  const row = await db.prepare('SELECT * FROM announcement_log WHERE id = ?').get(id);
  const normalizedTargets = JSON.parse(row.targets || '[]');
  const accountIds = await accountIdsForTargets(normalizedTargets);

  const linkUrl = (await announcementPolls.pollForLog(row.id)) ? announcementPolls.linkFor(row.id) : null;
  await mapWithConcurrency(Array.from(accountIds), 20, (accountId) => notify(accountId, 'announcement', { title: row.title, body: row.body, linkUrl }));

  if (normalizedTargets.includes('public')) {
    await db.prepare('INSERT INTO announcements (title, body, is_public, created_by_account_id) VALUES (?, ?, 1, NULL)').run(row.title, row.body);
  }

  await db.prepare("UPDATE announcement_log SET recipient_count = ? WHERE id = ?").run(accountIds.size, id);
  return { recipientCount: accountIds.size, title: row.title };
}

// A friendly label per target for the Past Announcements list -
// `roleLabelByKey` is { [roleKey]: label } (from the roles table, so a
// future custom role still gets a real label instead of its raw key).
function targetLabels(targets, roleLabelByKey) {
  return targets.map((t) => {
    if (t === 'everyone') return 'Everyone';
    if (t === 'public') return 'Public Homepage';
    return roleLabelByKey[t] || t;
  });
}

// limit=25 by default; both Communication pages' own "Past Announcements"
// list pass limit: null to fetch every row with no LIMIT clause at all,
// ahead of their own in-memory pagination (utils/pagination.js - see its
// own header comment on why that's the right place to paginate, not a
// second SQL round-trip here).
async function listAnnouncementLog(limit = 25) {
  const hasLimit = limit !== null && limit !== undefined;
  const sql = `SELECT * FROM announcement_log ORDER BY created_at DESC, id DESC${hasLimit ? ' LIMIT ?' : ''}`;
  const rows = hasLimit ? await db.prepare(sql).all(limit) : await db.prepare(sql).all();
  // Poll results show in the Past Announcements list.
  const polls = await announcementPolls.pollsForLogIds(rows.map((r) => r.id), null);
  return rows.map((r) => ({
    ...r,
    targets: JSON.parse(r.targets || '[]'),
    poll: polls[r.id] || null,
    scheduledLabel: r.scheduled_at ? formatFriendlyTimestamp(r.scheduled_at.includes('T') ? easternInputToUtcText(r.scheduled_at) : r.scheduled_at) : null,
    sentLabel: formatFriendlyTimestamp(r.sent_at || r.created_at),
  }));
}

module.exports = { normalizeTargets, sendAnnouncement, scheduleAnnouncement, sendScheduledAnnouncement, targetLabels, listAnnouncementLog };
