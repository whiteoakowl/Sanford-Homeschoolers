// Polls on announcements - a real request: "Add polls as an option for
// announcements." Main Admin or Co-op Admin adds a poll while writing an
// announcement (partials/announcement-poll-fields.ejs); each person it
// was sent to votes from the announcement card on their portal home page
// (routes/announcement-polls.js). Tables:
// supabase/migrations/20261231500000_announcement_polls.sql.
const db = require('../db');
const { validatePoll, summarizePoll } = require('./chatExtras');

// The link stored on each announcement notification that has a poll -
// also how a notification is matched back to its poll.
function linkFor(logId) {
  return `/announcements/${logId}`;
}
function logIdFromLink(linkUrl) {
  const m = /^\/announcements\/(\d+)$/.exec(linkUrl || '');
  return m ? Number(m[1]) : null;
}

// The poll from the announcement form, or null when "Add a poll" is off.
// Returns { error } when the poll is filled in wrong.
function pollFromForm(body) {
  if (!body || !body.addPoll) return null;
  const poll = validatePoll({ question: body.pollQuestion, options: body.pollOptions });
  if (poll.error) return poll;
  return { ...poll, allowMultiple: !!body.pollAllowMultiple };
}

async function createPoll(logId, { question, options, allowMultiple }) {
  const poll = await db.prepare('INSERT INTO announcement_polls (announcement_log_id, question, allow_multiple) VALUES (?, ?, ?) RETURNING id').get(logId, question, allowMultiple ? 1 : 0);
  for (let i = 0; i < options.length; i += 1) {
    await db.prepare('INSERT INTO announcement_poll_options (poll_id, label, position) VALUES (?, ?, ?)').run(poll.id, options[i], i);
  }
  return poll.id;
}

async function pollForLog(logId) {
  return db.prepare('SELECT * FROM announcement_polls WHERE announcement_log_id = ?').get(logId);
}

// { logId: poll results } for these announcements. accountId marks the
// viewer's own votes (null for an admin looking at results).
async function pollsForLogIds(logIds, accountId) {
  const result = {};
  const ids = [...new Set(logIds.filter(Boolean))];
  if (!ids.length) return result;
  const marks = (list) => list.map(() => '?').join(',');
  const polls = await db.prepare(`SELECT * FROM announcement_polls WHERE announcement_log_id IN (${marks(ids)})`).all(...ids);
  if (!polls.length) return result;
  const pollIds = polls.map((p) => p.id);
  const options = await db.prepare(`SELECT * FROM announcement_poll_options WHERE poll_id IN (${marks(pollIds)}) ORDER BY position, id`).all(...pollIds);
  const votes = await db.prepare(`SELECT poll_id, option_id, member_account_id FROM announcement_poll_votes WHERE poll_id IN (${marks(pollIds)})`).all(...pollIds);
  polls.forEach((poll) => {
    result[poll.announcement_log_id] = summarizePoll(
      poll,
      options.filter((o) => o.poll_id === poll.id),
      votes.filter((v) => v.poll_id === poll.id).map((v) => ({ option_id: v.option_id, voter: v.member_account_id })),
      accountId
    );
  });
  return result;
}

// Only people the announcement was sent to can vote in its poll.
async function wasSentTo(logId, accountId) {
  const row = await db
    .prepare("SELECT 1 AS ok FROM notifications WHERE member_account_id = ? AND type_key = 'announcement' AND link_url = ? LIMIT 1")
    .get(accountId, linkFor(logId));
  return !!row;
}

// Replaces this account's vote (one choice unless the poll allows more;
// none takes the vote back).
async function vote(poll, accountId, optionIds) {
  const valid = new Set((await db.prepare('SELECT id FROM announcement_poll_options WHERE poll_id = ?').all(poll.id)).map((o) => o.id));
  let chosen = [...new Set(optionIds.map((id) => parseInt(id, 10)).filter((id) => valid.has(id)))];
  if (!poll.allow_multiple) chosen = chosen.slice(0, 1);
  await db.prepare('DELETE FROM announcement_poll_votes WHERE poll_id = ? AND member_account_id = ?').run(poll.id, accountId);
  for (const optionId of chosen) {
    await db.prepare('INSERT INTO announcement_poll_votes (poll_id, option_id, member_account_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(poll.id, optionId, accountId);
  }
}

// Adds `poll` (and `pollLogId`) to each home page announcement card that
// came from an announcement with a poll.
async function attachToAnnouncements(cards, accountId) {
  const polls = await pollsForLogIds(cards.map((c) => c.pollLogId), accountId);
  return cards.map((c) => (c.pollLogId && polls[c.pollLogId] ? { ...c, poll: polls[c.pollLogId] } : c));
}

module.exports = { linkFor, logIdFromLink, pollFromForm, createPoll, pollForLog, pollsForLogIds, wasSentTo, vote, attachToAnnouncements };
