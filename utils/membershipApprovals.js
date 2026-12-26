// Main Admin > Members > Approvals/Settings tabs - a real request:
// "under members in main admin portal there should be a tab that says
// approvals. this is where new membership requests appear... there
// should be another tab under main admin members that says settings.
// this will have an approval and deny letter that can be edited by
// admin. these letters are sent automatically went approve or deny
// buttons are clicked." A "membership request" is just a member_accounts
// row still in status 'pending' - self-registration (routes/portal-
// auth.js's POST /register) already creates one per person who wanted a
// login; nothing new is created here, this is the review queue for
// those.
const db = require('../db');
const { notify } = require('./notifications');
const { formatFriendlyTimestamp } = require('./dates');

// Every pending request, plus enough context for the Approvals list's
// "each line shows primary parent name" - not necessarily the account
// holder's own name (a self-registered CHILD's pending account should
// still surface under the family's primary parent, the person who
// actually filled out the request), falling back to the account
// holder's own name for a family with no primary parent flagged yet.
//
// Spam protection (utils/spamGuard.js): the review queue only holds
// requests whose applicant clicked the emailed confirmation link and that
// didn't look like spam. listUnconfirmedRequests/listSpamRequests are the
// two side lists under it.
const REQUEST_FILTERS = {
  ready: 'ma.email_confirmed_at IS NOT NULL AND ma.spam_reason IS NULL',
  unconfirmed: 'ma.email_confirmed_at IS NULL AND ma.spam_reason IS NULL',
  spam: 'ma.spam_reason IS NOT NULL',
};

async function listPendingRequests(filter = 'ready') {
  const rows = await db
    .prepare(
      `SELECT ma.id AS "accountId", ma.email, ma.created_at, ma.spam_reason AS "spamReason", m.id AS "memberId", m.name AS "memberName", m.family_id AS "familyId",
              f.name AS "familyName"
       FROM member_accounts ma
       JOIN members m ON m.id = ma.member_id
       LEFT JOIN families f ON f.id = m.family_id
       WHERE ma.status = 'pending' AND ${REQUEST_FILTERS[filter] || REQUEST_FILTERS.ready}
       ORDER BY ma.created_at ASC`
    )
    .all();
  if (rows.length === 0) return [];

  const familyIds = [...new Set(rows.map((r) => r.familyId).filter((id) => id != null))];
  const primaryByFamily = {};
  if (familyIds.length > 0) {
    const placeholders = familyIds.map(() => '?').join(',');
    const primaries = await db
      .prepare(`SELECT family_id AS "familyId", name FROM members WHERE family_id IN (${placeholders}) AND is_primary_parent = 1`)
      .all(...familyIds);
    for (const p of primaries) primaryByFamily[p.familyId] = p.name;
  }

  return rows.map((r) => ({
    ...r,
    requestedAtLabel: formatFriendlyTimestamp(r.created_at),
    primaryParentName: (r.familyId != null && primaryByFamily[r.familyId]) || r.memberName,
  }));
}

async function getLetterTemplates() {
  const rows = await db.prepare('SELECT * FROM membership_letter_templates').all();
  const byKind = {};
  for (const r of rows) byKind[r.kind] = r;
  return byKind;
}

async function updateLetterTemplate(kind, subject, body) {
  if (kind !== 'approval' && kind !== 'denial') return;
  await db.prepare('UPDATE membership_letter_templates SET subject = ?, body = ? WHERE kind = ?').run(subject, body, kind);
}

function renderTemplate(text, name) {
  return (text || '').replace(/\{\{\s*name\s*\}\}/g, name);
}

// A real request: "approval and denial messages should have the same
// text editing icons we added to other chat boxes" - views/main-admin-
// members.ejs's Settings tab now edits body as rich HTML instead of
// plain text. A letter saved before that change (or never re-saved
// since) is still plain text with real newlines - dropped straight into
// the Notification Center's HTML rendering, a run of newlines collapses
// to a single space, losing the paragraph breaks. Same "no HTML tags
// yet" detection views/main-admin-members.ejs's own toEditableHtml uses
// for the editor's own initial fill, applied here too so the applicant
// actually sees it formatted, not just the admin previewing it.
function toDisplayHtml(text) {
  if (/<[a-z][\s\S]*>/i.test(text || '')) return text;
  const esc = (text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}

// Sends the given letter (approval/denial) to the account, through the
// same notify() every other feature already uses, which emails the
// applicant (Telnyx email) and records the attempt.
// A real request: "When membership is approved member receive an email
// confirmation. When denied as well." A missing letter template falls
// back to a plain default so the applicant is never left without one.
const DEFAULT_LETTERS = {
  approval: { subject: 'Your membership is approved', body: '<p>Hi {{name}},</p><p>Your Sanford Homeschoolers membership has been approved. You can now log in to the member portal.</p>' },
  denial: { subject: 'Your membership request', body: '<p>Hi {{name}},</p><p>Thank you for your interest in Sanford Homeschoolers. Unfortunately we are unable to approve your membership request at this time.</p>' },
};

async function sendLetter(accountId, kind, recipientName) {
  const templates = await getLetterTemplates();
  const template = templates[kind] && (templates[kind].subject || templates[kind].body) ? templates[kind] : DEFAULT_LETTERS[kind];
  if (!template) return;
  const typeKey = kind === 'approval' ? 'membership_approved' : 'membership_denied';
  await notify(accountId, typeKey, {
    title: renderTemplate(template.subject, recipientName),
    body: renderTemplate(toDisplayHtml(template.body), recipientName),
  });
}

// A real request: "if approve button is clicked the will recieve the
// approval email and their account is created." The account row itself
// already exists (created 'pending' at self-registration) - "created"
// here means what it functionally means to the applicant: flipping to
// 'active' is the moment their login actually starts working (see
// middleware/portalAuth.js's loadPortalSession, which only ever loads an
// 'active' account).
async function approveRequest(accountId, approvedByAccountId) {
  const account = await db.prepare('SELECT ma.*, m.name AS "memberName" FROM member_accounts ma JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(accountId);
  if (!account) return null;
  await db.prepare("UPDATE member_accounts SET status = 'active', approved_at = now_text(), approved_by_account_id = ? WHERE id = ?").run(approvedByAccountId, accountId);
  // The family the request brought in (saved inactive and pending at
  // registration - see the members_pending_approval migration) becomes
  // real members now.
  await db
    .prepare(
      `UPDATE members SET active = 1, pending_approval = false
       WHERE pending_approval AND (id = ? OR (family_id IS NOT NULL AND family_id = (SELECT family_id FROM members WHERE id = ?)))`
    )
    .run(account.member_id, account.member_id);
  await sendLetter(accountId, 'approval', account.memberName);
  account.feeInvoiceId = await createMembershipFeeInvoice(account.member_id);
  return account;
}

// A real request: "Someone just requested membership and it has been
// approved. It is not showing the membership fee invoice on their
// account." Approving now bills the Membership Fee set under Members >
// Settings > Membership Fee & Payment (with its accounting category) to
// the family's billing parent - the same "only the primary parent is
// billed for the entire family" rule as every other invoice - due the number of
// days after approval picked there (Invoice Due), so it shows on their Accounting page right away. Once per family:
// a second approved login in the same family (the other parent, a
// teen) never bills it again. No fee set = no invoice. Returns the new
// charge id, or null.
const MEMBERSHIP_FEE_SOURCE = 'membership_fee';
async function createMembershipFeeInvoice(memberId) {
  const membershipHandbook = require('./membershipHandbook');
  const payments = require('./payments');
  const { primaryParentForBilling } = require('./members');
  const { feeCents, categoryId, dueDays } = await membershipHandbook.getPaymentInfo();
  if (!feeCents || !memberId) return null;
  const payerId = await primaryParentForBilling(memberId);
  const existing = await db
    .prepare("SELECT 1 FROM payment_charges WHERE member_id = ? AND source_type = ? AND status != 'cancelled' LIMIT 1")
    .get(payerId, MEMBERSHIP_FEE_SOURCE);
  if (existing) return null;
  const chargeId = await payments.createCharge(payerId, null, MEMBERSHIP_FEE_SOURCE, null, 'Membership Fee', feeCents);
  const dueDate = new Date(Date.now() + dueDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await payments.setChargeDetails(chargeId, { categoryId, dueDate, emailFamily: true });
  return chargeId;
}

// One time, at boot: families approved in the week before this shipped
// (the request above was one) get the invoice they should have gotten.
// Only that recent - families approved long ago are existing members who
// already paid some other way - and only real requests (approved after
// they were created); a login an admin created directly for an existing
// member is "approved" the same second it is created and is skipped.
const BACKFILL_FLAG = 'backfill_membership_fee_invoices_v1';
async function backfillRecentMembershipFeeInvoices() {
  const { appSetting, setAppSetting } = require('./appSettings');
  if (await appSetting(BACKFILL_FLAG, '')) return 0;
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const rows = await db
    .prepare("SELECT member_id FROM member_accounts WHERE status = 'active' AND approved_at IS NOT NULL AND approved_at >= ? AND approved_at > created_at ORDER BY approved_at")
    .all(cutoff);
  let created = 0;
  for (const r of rows) if (await createMembershipFeeInvoice(r.member_id)) created++;
  await setAppSetting(BACKFILL_FLAG, new Date().toISOString());
  return created;
}

async function denyRequest(accountId) {
  const account = await db.prepare('SELECT ma.*, m.name AS "memberName" FROM member_accounts ma JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(accountId);
  if (!account) return null;
  await db.prepare("UPDATE member_accounts SET status = 'denied' WHERE id = ?").run(accountId);
  await sendLetter(accountId, 'denial', account.memberName);
  return account;
}

// The trash-can button - deletes just the request (the member_accounts
// row), never the underlying member/family profile itself. Safer than a
// full cascade: an admin can always create a fresh account for that same
// member later (Users > Create Account) if this turns out to have been a
// mistake, and the family's own membership-form data isn't lost just
// because one login request got rejected.
async function deleteRequest(accountId) {
  const account = await db.prepare('SELECT ma.*, m.name AS "memberName" FROM member_accounts ma JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(accountId);
  if (!account) return null;
  await db.prepare('DELETE FROM member_accounts WHERE id = ?').run(accountId);
  return account;
}

// --- Email confirmation and spam (utils/spamGuard.js) ---

const crypto = require('crypto');
const hashToken = (token) => crypto.createHash('sha256').update(String(token || '')).digest('hex');

// Every still-pending login the same request created (the parent's, plus
// any other parent or child login on the same form): same family.
async function requestAccountIds(accountId) {
  const rows = await db
    .prepare(
      `SELECT ma.id FROM member_accounts ma JOIN members m ON m.id = ma.member_id
       WHERE ma.status = 'pending' AND (ma.id = ? OR (m.family_id IS NOT NULL AND m.family_id = (SELECT m2.family_id FROM member_accounts a2 JOIN members m2 ON m2.id = a2.member_id WHERE a2.id = ?)))`
    )
    .all(accountId, accountId);
  return rows.map((r) => r.id);
}

function siteOrigin(req) {
  const base = (process.env.SITE_URL || process.env.URL || '').replace(/\/+$/, '');
  return base || `${req.protocol}://${req.get('host')}`;
}

// Emails the applicant a link that puts their request in front of the
// admins. Returns true when the email went out. A new link replaces any
// earlier one.
async function sendConfirmationEmail(accountId, req) {
  const account = await db.prepare('SELECT ma.*, m.name AS "memberName" FROM member_accounts ma JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(accountId);
  if (!account || !account.email) return false;
  const token = crypto.randomBytes(32).toString('base64url');
  await db.prepare('UPDATE member_accounts SET email_confirm_token_hash = ? WHERE id = ?').run(hashToken(token), accountId);
  const link = `${siteOrigin(req)}/register/confirm?token=${encodeURIComponent(token)}`;
  const body = [
    `Hi ${String(account.memberName || '').split(' ')[0] || 'there'},`,
    '',
    'Thank you for requesting a Sanford Homeschoolers membership. Please confirm your email address so our admins can review your request:',
    '',
    `Confirm my email: ${link}`,
    '',
    "If you didn't request a membership, you can ignore this email.",
  ].join('\n');
  const out = await require('./emailProvider').send(account.email, 'Please confirm your membership request', body, { banner: false });
  if (out && out.status === 'failed') console.error('Membership confirmation email failed:', out.detail);
  return Boolean(out && out.status === 'sent');
}

// Moves a request into the review queue: confirmed, not spam.
async function markRequestConfirmed(accountId) {
  for (const id of await requestAccountIds(accountId)) {
    await db.prepare('UPDATE member_accounts SET email_confirmed_at = COALESCE(email_confirmed_at, now_text()), email_confirm_token_hash = NULL, spam_reason = NULL WHERE id = ?').run(id);
  }
}

// The link in the email. Returns the account it confirmed, or null for a
// link that is wrong or was already used.
async function confirmByToken(token) {
  if (!token) return null;
  const account = await db
    .prepare(
      `SELECT ma.*, m.name AS "memberName", m.phone AS "memberPhone", m.family_id FROM member_accounts ma JOIN members m ON m.id = ma.member_id
       WHERE ma.email_confirm_token_hash = ? AND ma.status = 'pending' AND ma.email_confirmed_at IS NULL AND ma.spam_reason IS NULL`
    )
    .get(hashToken(token));
  if (!account) return null;
  await markRequestConfirmed(account.id);
  return account;
}

async function markRequestSpam(accountIds, reason) {
  for (const id of accountIds) await db.prepare('UPDATE member_accounts SET spam_reason = ? WHERE id = ?').run(reason, id);
}

// Deletes a spam request completely - its logins and the family and
// people it added (all still waiting for approval, so nobody real), not
// just the login the way deleteRequest does for a real family.
async function purgeSpamRequest(accountId) {
  const account = await db.prepare('SELECT ma.*, m.family_id AS "familyId" FROM member_accounts ma JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(accountId);
  if (!account || account.status !== 'pending') return false;
  const ids = await requestAccountIds(accountId);
  try {
    await db.withTransaction(async (tx) => {
      for (const id of ids) await tx.prepare('DELETE FROM member_accounts WHERE id = ?').run(id);
      if (account.familyId != null) {
        await tx.prepare('DELETE FROM members WHERE family_id = ? AND pending_approval').run(account.familyId);
        const left = await tx.prepare('SELECT 1 FROM members WHERE family_id = ? LIMIT 1').get(account.familyId);
        if (!left) await tx.prepare('DELETE FROM families WHERE id = ?').run(account.familyId);
      } else {
        await tx.prepare('DELETE FROM members WHERE id = ? AND pending_approval').run(account.member_id);
      }
    });
  } catch (err) {
    // Something else still points at these people - remove the logins
    // only, which takes the request off every list.
    console.error('Spam request cleanup fell back to removing the logins only:', err.message);
    for (const id of ids) await db.prepare('DELETE FROM member_accounts WHERE id = ?').run(id);
  }
  return true;
}

async function purgeAllSpamRequests() {
  const rows = await listPendingRequests('spam');
  let n = 0;
  const done = new Set();
  for (const r of rows) {
    if (done.has(r.accountId)) continue;
    for (const id of await requestAccountIds(r.accountId)) done.add(id);
    if (await purgeSpamRequest(r.accountId)) n++;
  }
  return n;
}

module.exports = {
  listPendingRequests,
  sendConfirmationEmail,
  markRequestConfirmed,
  confirmByToken,
  markRequestSpam,
  requestAccountIds,
  purgeSpamRequest,
  purgeAllSpamRequests,
  getLetterTemplates,
  updateLetterTemplate,
  approveRequest,
  createMembershipFeeInvoice,
  backfillRecentMembershipFeeInvoices,
  denyRequest,
  deleteRequest,
};
