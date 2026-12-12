// Announcement polls, member side (mounted at /announcements, server.js) -
// a real request: "Add polls as an option for announcements." Each
// announcement with a poll links here (the notification's link, so a
// push notification or the Notification Center opens it), and the poll
// also shows on the announcement card on every portal home page
// (parent/student/teacher). Only people the announcement was sent to can
// see it here or vote.
const express = require('express');
const router = express.Router();
const db = require('../db');
const { requirePortalAuth } = require('../middleware/portalAuth');
const announcementPolls = require('../utils/announcementPolls');
const { formatFriendlyTimestamp } = require('../utils/dates');

router.use(requirePortalAuth);

function wantsJson(req) {
  return !!(req.headers.accept && req.headers.accept.includes('application/json'));
}

// Only same-site paths, so the form can't be used to send someone off-site.
function safeNext(value, fallback) {
  const next = String(value || '');
  return next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : fallback;
}

async function loadAnnouncement(req, res, next) {
  const logId = parseInt(req.params.logId, 10);
  const log = Number.isInteger(logId) ? await db.prepare("SELECT * FROM announcement_log WHERE id = ? AND status = 'sent'").get(logId) : null;
  if (!log || !(await announcementPolls.wasSentTo(log.id, req.portalAccount.id))) {
    if (wantsJson(req)) return res.status(404).json({ ok: false, error: 'That announcement is not available.' });
    return res.status(404).render('404', { title: 'Not Found' });
  }
  req.announcement = log;
  next();
}

router.get('/:logId', loadAnnouncement, async (req, res) => {
  const log = req.announcement;
  const poll = (await announcementPolls.pollsForLogIds([log.id], req.portalAccount.id))[log.id] || null;
  // Opening it marks its notification read, same as reading it on the home page would.
  await db
    .prepare("UPDATE notifications SET read_at = now_text() WHERE member_account_id = ? AND type_key = 'announcement' AND link_url = ? AND read_at IS NULL")
    .run(req.portalAccount.id, announcementPolls.linkFor(log.id));
  res.render('announcement-view', {
    title: log.title,
    announcement: { ...log, dateLabel: formatFriendlyTimestamp(log.sent_at || log.created_at) },
    poll,
    error: req.query.error || null,
  });
});

router.post('/:logId/vote', loadAnnouncement, async (req, res) => {
  const log = req.announcement;
  const back = safeNext(req.body.next, announcementPolls.linkFor(log.id));
  const poll = await announcementPolls.pollForLog(log.id);
  if (!poll) {
    if (wantsJson(req)) return res.status(404).json({ ok: false, error: 'That poll is gone.' });
    return res.redirect(back);
  }
  const raw = req.body.optionIds;
  await announcementPolls.vote(poll, req.portalAccount.id, raw == null ? [] : Array.isArray(raw) ? raw : [raw]);
  if (wantsJson(req)) {
    const result = (await announcementPolls.pollsForLogIds([log.id], req.portalAccount.id))[log.id];
    return res.render(
      'partials/chat-poll',
      { poll: result, threadId: null, canVote: true, portalQuery: '', voteAction: `/announcements/${log.id}/vote`, nextUrl: back },
      (err, html) => (err ? res.status(500).json({ ok: false, error: 'Something went wrong.' }) : res.json({ ok: true, pollHtml: html }))
    );
  }
  res.redirect(back);
});

module.exports = router;
