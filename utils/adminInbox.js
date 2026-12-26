// Admin Inbox - a real request: "add admin inbox tab on main admin portal
// and co-op admin portal. Include in help features etc. When members
// message that department it will go to the on-site inbox. And there will
// be a check box at the top of their inbox and reply page for do you want
// to receive email notifications for messages and replies."
//
// A Contact Admins message (contact_admin_messages) is now a conversation:
// the member and the department's admins reply back and forth on the site
// (contact_admin_replies). Each admin sees the messages sent to the Admin
// Positions (departments) they hold; the master Main Admin account sees
// every department. Email is only a notice, sent to people whose "Email me"
// box (member_accounts.inbox_email_notify) is checked.
const db = require('../db');
const emailProvider = require('./emailProvider');
const { getAdminPosition, membersByAdminPosition } = require('./adminPositions');

const STATUSES = ['open', 'closed'];

// --- Who can see what ----------------------------------------------------

async function positionIdsForAccount(accountId) {
  const rows = await db
    .prepare('SELECT map.admin_position_id AS "id" FROM member_admin_positions map JOIN member_accounts ma ON ma.member_id = map.member_id WHERE ma.id = ?')
    .all(accountId);
  return rows.map((r) => r.id);
}

// null = every department (the master account); otherwise the list of
// Admin Position ids this admin holds.
async function visiblePositionIds(req) {
  if (req.isMasterAccount) return null;
  return positionIdsForAccount(req.portalAccount.id);
}

function canSee(scope, message) {
  return scope === null || scope.includes(message.admin_position_id);
}

// --- Email preference ------------------------------------------------------

async function wantsEmail(accountId) {
  const row = await db.prepare('SELECT inbox_email_notify AS "on" FROM member_accounts WHERE id = ?').get(accountId);
  return !row || Number(row.on) !== 0;
}

async function setWantsEmail(accountId, on) {
  await db.prepare('UPDATE member_accounts SET inbox_email_notify = ? WHERE id = ?').run(on ? 1 : 0, accountId);
}

// --- Reading -----------------------------------------------------------------

const MESSAGE_COLUMNS = `c.id, c.title, c.message, c.leadership_team AS "department", c.admin_position_id, c.sender_account_id,
  c.sender_name, c.sender_email, c.status, c.admin_unread, c.member_unread, c.created_at,
  COALESCE(c.last_activity_at, c.created_at) AS "lastActivityAt",
  (SELECT COUNT(*) FROM contact_admin_replies r WHERE r.message_id = c.id) AS "replyCount"`;

async function listForAdmin(scope, { status = 'open', positionId = null } = {}) {
  if (scope !== null && !scope.length) return [];
  const where = ['c.status = ?'];
  const params = [STATUSES.includes(status) ? status : 'open'];
  if (scope !== null) {
    where.push(`c.admin_position_id IN (${scope.map(() => '?').join(', ')})`);
    params.push(...scope);
  }
  if (positionId) {
    where.push('c.admin_position_id = ?');
    params.push(positionId);
  }
  return db
    .prepare(`SELECT ${MESSAGE_COLUMNS} FROM contact_admin_messages c WHERE ${where.join(' AND ')} ORDER BY COALESCE(c.last_activity_at, c.created_at) DESC, c.id DESC LIMIT 300`)
    .all(...params);
}

async function countsForAdmin(scope) {
  if (scope !== null && !scope.length) return { open: 0, closed: 0, unread: 0 };
  const filter = scope === null ? '' : `WHERE admin_position_id IN (${scope.map(() => '?').join(', ')})`;
  const row = await db
    .prepare(`SELECT
        COUNT(*) FILTER (WHERE status = 'open') AS "open",
        COUNT(*) FILTER (WHERE status = 'closed') AS "closed",
        COUNT(*) FILTER (WHERE admin_unread = 1 AND status = 'open') AS "unread"
      FROM contact_admin_messages ${filter}`)
    .get(...(scope || []));
  return { open: Number(row.open) || 0, closed: Number(row.closed) || 0, unread: Number(row.unread) || 0 };
}

async function unreadCountForAdmin(req) {
  if (!req.portalAccount) return 0;
  return (await countsForAdmin(await visiblePositionIds(req))).unread;
}

async function listForMember(accountId) {
  return db
    .prepare(`SELECT ${MESSAGE_COLUMNS} FROM contact_admin_messages c WHERE c.sender_account_id = ? ORDER BY COALESCE(c.last_activity_at, c.created_at) DESC, c.id DESC LIMIT 200`)
    .all(accountId);
}

async function getMessage(id) {
  return db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM contact_admin_messages c WHERE c.id = ?`).get(id);
}

async function repliesFor(messageId) {
  return db
    .prepare('SELECT id, author_name, from_admin, body, created_at FROM contact_admin_replies WHERE message_id = ? ORDER BY id')
    .all(messageId);
}

async function markAdminRead(id) {
  await db.prepare('UPDATE contact_admin_messages SET admin_unread = 0 WHERE id = ?').run(id);
}

async function markMemberRead(id) {
  await db.prepare('UPDATE contact_admin_messages SET member_unread = 0 WHERE id = ?').run(id);
}

async function setStatus(id, status) {
  if (!STATUSES.includes(status)) return;
  await db.prepare('UPDATE contact_admin_messages SET status = ?, admin_unread = 0 WHERE id = ?').run(status, id);
}

// --- Writing ------------------------------------------------------------------

async function createMessage({ positionId, department, account, member, title, message, recipientEmail = null }) {
  const senderEmail = (member && member.email) || (account && account.email) || '';
  const row = await db
    .prepare(
      `INSERT INTO contact_admin_messages
        (leadership_team, admin_position_id, sender_account_id, sender_email, sender_name, sender_member_id, title, message, recipient_email, status, admin_unread, member_unread, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, 0, now_text()) RETURNING id`
    )
    .get(department, positionId, account ? account.id : null, senderEmail, (member && member.name) || null, (member && member.id) || null, title, message, recipientEmail);
  return row.id;
}

async function addReply(message, { account, authorName, fromAdmin, body }) {
  await db.withTransaction(async (tx) => {
    await tx
      .prepare('INSERT INTO contact_admin_replies (message_id, author_account_id, author_name, from_admin, body) VALUES (?, ?, ?, ?, ?)')
      .run(message.id, account ? account.id : null, authorName || '', fromAdmin ? 1 : 0, body);
    // A member writing back reopens a closed conversation.
    await tx
      .prepare(
        fromAdmin
          ? 'UPDATE contact_admin_messages SET member_unread = 1, admin_unread = 0, last_activity_at = now_text() WHERE id = ?'
          : "UPDATE contact_admin_messages SET admin_unread = 1, status = 'open', last_activity_at = now_text() WHERE id = ?"
      )
      .run(message.id);
  });
}

// --- Email notices -----------------------------------------------------------

function siteUrl(req) {
  if (!req) return '';
  return `${req.protocol}://${req.get('host')}`;
}

// The department's email addresses, leaving out admins who unchecked
// "Email me". A position Contact Email is used while at least one holder
// still wants email.
async function departmentEmails(positionId) {
  const [position, byPosition] = await Promise.all([getAdminPosition(positionId), membersByAdminPosition()]);
  const holders = byPosition[positionId] || [];
  if (!position || !holders.length) return [];
  const prefs = await db
    .prepare(`SELECT member_id AS "memberId", inbox_email_notify AS "on" FROM member_accounts WHERE member_id IN (${holders.map(() => '?').join(', ')})`)
    .all(...holders.map((h) => h.id));
  const offMembers = new Set(prefs.filter((p) => Number(p.on) === 0).map((p) => p.memberId));
  const wanting = holders.filter((h) => !offMembers.has(h.id));
  if (!wanting.length) return [];
  const own = position.contact_email ? String(position.contact_email).trim() : '';
  if (own) return [own];
  return [...new Set(wanting.map((h) => (h.email || '').trim()).filter(Boolean))];
}

async function emailDepartment(message, { subject, intro, body, replyTo, req }) {
  if (!message.admin_position_id) return;
  const link = `${siteUrl(req)}/admin-inbox/${message.id}`;
  for (const to of await departmentEmails(message.admin_position_id)) {
    const text = [intro, body, `Read and reply in the Admin Inbox: ${link}`].filter(Boolean).join('\n\n');
    const out = await emailProvider.send(to, subject, text, { replyTo: replyTo || null });
    if (out && out.status === 'failed') console.error(`Admin Inbox email to ${message.department} failed:`, out.detail);
  }
}

async function emailSender(message, { body, req }) {
  if (!message.sender_account_id || !message.sender_email) return;
  if (!(await wantsEmail(message.sender_account_id))) return;
  const link = `${siteUrl(req)}/contact-admins/messages/${message.id}`;
  const out = await emailProvider.send(
    message.sender_email,
    `Reply from ${message.department}: ${message.title}`,
    `${message.department} replied to your message "${message.title}":\n\n${body}\n\nRead and reply on the website: ${link}`
  );
  if (out && out.status === 'failed') console.error('Admin Inbox reply email failed:', out.detail);
}

module.exports = {
  STATUSES,
  positionIdsForAccount,
  visiblePositionIds,
  canSee,
  wantsEmail,
  setWantsEmail,
  listForAdmin,
  countsForAdmin,
  unreadCountForAdmin,
  listForMember,
  getMessage,
  repliesFor,
  markAdminRead,
  markMemberRead,
  setStatus,
  createMessage,
  addReply,
  departmentEmails,
  emailDepartment,
  emailSender,
};
