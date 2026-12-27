const express = require('express');
const router = express.Router();
const db = require('../db');
const { requirePortalAuth } = require('../middleware/portalAuth');
const { memberForAccount } = require('../utils/portalAuth');
const { activeAdminPositionsWithRecipients } = require('../utils/adminPositions');
const inbox = require('../utils/adminInbox');
const { formatTimestamp } = require('../utils/dates');

// A real request: "On parent, student and teacher portal on mobile add an
// email icon at the top for contacting group leaders. On desktop it says
// contact admins." This page used to be Co-op-Admin-only (requireAdmin),
// sourced from the orphaned leadership_contacts table - repurposed per the
// requester's own choice to reuse the existing Admin Positions feature for
// the department dropdown and reopen the page itself to every portal
// (requirePortalAuth, same gate Chat/Store/Photos already use), not just
// Co-op Admin.
//
// portalTitle resolution mirrors res.locals.sharedPortalTitle
// (middleware/portalAuth.js), extended to cover Teacher and Main Admin too
// (sharedPortalTitle only ever disambiguates Parent vs. Student) - needed
// here since partials/portal-nav.ejs itself requires an exact portalTitle
// string to pick the right nav shell.
function resolvePortalTitle(req) {
  const roles = req.portalRoles || [];
  const hasParent = roles.some((r) => r.key === 'parent');
  const hasStudent = roles.some((r) => r.key === 'student');
  const hasTeacher = roles.some((r) => r.key === 'teacher');
  const hasMainAdmin = roles.some((r) => r.key === 'main_admin');
  const requestedPortal = req.query.portal;
  if (requestedPortal === 'parent' && hasParent) return 'Parent Portal';
  if (requestedPortal === 'student' && hasStudent) return 'Student Portal';
  if (requestedPortal === 'teacher' && hasTeacher) return 'Co-op Teacher Portal';
  if (hasParent) return 'Parent Portal';
  if (hasStudent) return 'Student Portal';
  if (hasTeacher) return 'Co-op Teacher Portal';
  if (hasMainAdmin) return 'Main Admin';
  return 'Parent Portal';
}

router.get('/contact-admins', requirePortalAuth, async (req, res) => {
  const [departments, member, myMessages, emailNotify] = await Promise.all([
    activeAdminPositionsWithRecipients(),
    memberForAccount(req.portalAccount.id),
    inbox.listForMember(req.portalAccount.id),
    inbox.wantsEmail(req.portalAccount.id),
  ]);
  res.render('contact-admins', {
    title: 'Contact Admins',
    portalTitle: resolvePortalTitle(req),
    portalQueryString: req.query.portal ? '?portal=' + encodeURIComponent(req.query.portal) : '',
    portalQueryAmp: req.query.portal ? '&portal=' + encodeURIComponent(req.query.portal) : '',
    departments,
    myMessages,
    emailNotify,
    formatTimestamp,
    senderEmail: (member && member.email) || req.portalAccount.email || '',
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

// Builds /contact-admins?portal=teacher&notice=... (or &error=...) -
// req.query.portal (set by contactAdminsPortalQuery in portal-nav.ejs)
// has to survive the redirect too, or a dual-role account's next GET would
// lose the portal it actually clicked from, the exact bug class
// sharedPortalTitle's own comment (middleware/portalAuth.js) describes.
function redirectTo(req, res, params) {
  const query = new URLSearchParams(req.query.portal ? { portal: req.query.portal } : {});
  for (const [key, value] of Object.entries(params)) query.set(key, value);
  res.redirect('/contact-admins?' + query.toString());
}

router.post('/contact-admins', requirePortalAuth, async (req, res) => {
  const positionId = parseInt(req.body.positionId, 10);
  const title = (req.body.title || '').trim();
  const message = (req.body.message || '').trim();
  const member = await memberForAccount(req.portalAccount.id);
  const senderEmail = (member && member.email) || '';

  if (!positionId || !title || !message) {
    return redirectTo(req, res, { error: 'Please fill in every field.' });
  }

  const department = await db.prepare('SELECT title FROM admin_positions WHERE id = ?').get(positionId);
  if (!department) {
    return redirectTo(req, res, { error: 'Please choose a department.' });
  }

  // A real request: "When members message that department it will go to
  // the on-site inbox" (utils/adminInbox.js) - saved for the Admin Inbox,
  // and the department's admins get an email notice unless they turned
  // email off. Email only, never text.
  const recipients = await inbox.departmentEmails(positionId);
  const messageId = await inbox.createMessage({ positionId, department: department.title, account: req.portalAccount, member, title, message, recipientEmail: recipients.join(', ') || null });
  const from = [(member && member.name) || '', senderEmail ? `(${senderEmail})` : ''].filter(Boolean).join(' ') || 'a co-op member';
  await inbox.emailDepartment(
    { id: messageId, admin_position_id: positionId, department: department.title },
    { subject: 'Contact Admins: ' + title, intro: '', body: `${message}\n\nFrom: ${from}\nDepartment: ${department.title}`, replyTo: senderEmail, req }
  );

  redirectTo(req, res, { notice: 'Your message was sent to ' + department.title + '. Replies show up under My Messages below.' });
});

// The member's own side of a conversation (utils/adminInbox.js).
function messageRedirect(req, res, id, params) {
  const query = new URLSearchParams(req.query.portal ? { portal: req.query.portal } : {});
  for (const [key, value] of Object.entries(params)) query.set(key, value);
  res.redirect(`/contact-admins/messages/${id}?${query.toString()}`);
}

async function loadOwnMessage(req, res) {
  const message = /^\d+$/.test(req.params.id) ? await inbox.getMessage(Number(req.params.id)) : null;
  if (!message || message.sender_account_id !== req.portalAccount.id) {
    redirectTo(req, res, { error: 'That message was not found.' });
    return null;
  }
  return message;
}

router.get('/contact-admins/messages/:id', requirePortalAuth, async (req, res) => {
  const message = await loadOwnMessage(req, res);
  if (!message) return;
  if (message.member_unread) await inbox.markMemberRead(message.id);
  const [replies, emailNotify] = await Promise.all([inbox.repliesFor(message.id), inbox.wantsEmail(req.portalAccount.id)]);
  res.render('contact-admins-message', {
    title: message.title,
    portalTitle: resolvePortalTitle(req),
    portalQueryString: req.query.portal ? '?portal=' + encodeURIComponent(req.query.portal) : '',
    message,
    replies,
    emailNotify,
    formatTimestamp,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

router.post('/contact-admins/messages/:id/reply', requirePortalAuth, async (req, res) => {
  const message = await loadOwnMessage(req, res);
  if (!message) return;
  const body = String(req.body.body || '').trim().slice(0, 5000);
  if (!body) return messageRedirect(req, res, message.id, { error: 'Please type a reply.' });
  const member = await memberForAccount(req.portalAccount.id);
  const name = (member && member.name) || message.sender_name || 'Member';
  await inbox.addReply(message, { account: req.portalAccount, authorName: name, fromAdmin: false, body });
  await inbox.emailDepartment(message, { subject: `Reply: ${message.title}`, intro: `${name} replied to "${message.title}" (${message.department}):`, body, replyTo: message.sender_email, req });
  messageRedirect(req, res, message.id, { notice: 'Your reply was sent.' });
});

// The "email me" check box at the top of Contact Admins and each message.
router.post('/contact-admins/email-settings', requirePortalAuth, async (req, res) => {
  const on = req.body.emailNotify === '1';
  await inbox.setWantsEmail(req.portalAccount.id, on);
  const notice = on ? "You'll get an email when an admin replies." : "You won't get emails about replies. Check My Messages here instead.";
  if (/^\d+$/.test(String(req.body.messageId || ''))) return messageRedirect(req, res, req.body.messageId, { notice });
  redirectTo(req, res, { notice });
});

// Email links to a message go here; it opens on whichever admin portal
// this admin uses.
router.get('/admin-inbox/:id', requirePortalAuth, (req, res) => {
  const id = /^\d+$/.test(req.params.id) ? req.params.id : '';
  const roles = (req.portalRoles || []).map((r) => r.key);
  const mainAdmin = req.isMasterAccount || roles.includes('main_admin');
  res.redirect(`${mainAdmin ? '/main-admin/inbox' : '/admin/inbox'}${id ? '/' + id : ''}`);
});

module.exports = router;
