// Admin Inbox pages (utils/adminInbox.js) - the same pages on Main Admin
// (/main-admin/inbox) and Co-op Admin (/admin/inbox), the way Flyers/
// Booklets is shared (routes/booklets.js).
const express = require('express');
const inbox = require('../utils/adminInbox');
const { memberForAccount } = require('../utils/portalAuth');
const { listAdminPositions } = require('../utils/adminPositions');
const { formatTimestamp } = require('../utils/dates');

const MAX_REPLY = 5000;

function makeAdminInboxRouter({ portal, base, guard }) {
  const router = express.Router();
  router.use(...[].concat(guard));
  const view = (res, name, locals) => res.render(name, { portalKind: portal, base, formatTimestamp, ...locals });
  const back = (res, path, msg, kind = 'notice') => res.redirect(`${base}${path}${path.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(msg)}`);

  router.get('/', async (req, res) => {
    const scope = await inbox.visiblePositionIds(req);
    const status = inbox.STATUSES.includes(req.query.status) ? req.query.status : 'open';
    const allPositions = await listAdminPositions();
    const departments = scope === null ? allPositions : allPositions.filter((p) => scope.includes(p.id));
    const positionId = departments.some((d) => d.id === Number(req.query.department)) ? Number(req.query.department) : null;
    const [messages, counts, emailNotify] = await Promise.all([
      inbox.listForAdmin(scope, { status, positionId }),
      inbox.countsForAdmin(scope),
      inbox.wantsEmail(req.portalAccount.id),
    ]);
    view(res, 'admin-inbox', {
      title: 'Admin Inbox',
      messages,
      counts,
      status,
      departments,
      positionId,
      seesAll: scope === null,
      emailNotify,
      notice: req.query.notice || null,
      error: req.query.error || null,
    });
  });

  // The "email me" check box at the top of the inbox and message pages.
  router.post('/email-settings', async (req, res) => {
    const on = req.body.emailNotify === '1';
    await inbox.setWantsEmail(req.portalAccount.id, on);
    const returnTo = /^\d+$/.test(String(req.body.messageId || '')) ? `/${req.body.messageId}` : '';
    back(res, returnTo, on ? "You'll get an email when a new message or reply comes in." : "You won't get emails about messages and replies.");
  });

  async function loadMessage(req, res) {
    const message = /^\d+$/.test(req.params.id) ? await inbox.getMessage(Number(req.params.id)) : null;
    if (!message || !inbox.canSee(await inbox.visiblePositionIds(req), message)) {
      back(res, '', 'That message was not found, or it was sent to a department you are not part of.', 'error');
      return null;
    }
    return message;
  }

  router.get('/:id', async (req, res) => {
    const message = await loadMessage(req, res);
    if (!message) return;
    if (message.admin_unread) await inbox.markAdminRead(message.id);
    const [replies, emailNotify] = await Promise.all([inbox.repliesFor(message.id), inbox.wantsEmail(req.portalAccount.id)]);
    view(res, 'admin-inbox-message', {
      title: message.title,
      message,
      replies,
      emailNotify,
      notice: req.query.notice || null,
      error: req.query.error || null,
    });
  });

  router.post('/:id/reply', async (req, res) => {
    const message = await loadMessage(req, res);
    if (!message) return;
    const body = String(req.body.body || '').trim().slice(0, MAX_REPLY);
    if (!body) return back(res, `/${message.id}`, 'Please type a reply.', 'error');
    const member = await memberForAccount(req.portalAccount.id);
    const authorName = `${(member && member.name) || 'Admin'} (${message.department})`;
    await inbox.addReply(message, { account: req.portalAccount, authorName, fromAdmin: true, body });
    await inbox.emailSender(message, { body, req });
    back(res, `/${message.id}`, 'Your reply was sent.');
  });

  router.post('/:id/status', async (req, res) => {
    const message = await loadMessage(req, res);
    if (!message) return;
    const status = req.body.status === 'closed' ? 'closed' : 'open';
    await inbox.setStatus(message.id, status);
    if (status === 'closed') return back(res, '', `"${message.title}" was moved to Closed.`);
    back(res, `/${message.id}`, 'The conversation was reopened.');
  });

  return router;
}

module.exports = { makeAdminInboxRouter };
