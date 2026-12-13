// A real request: "Add a membership renewal subpage under members on main
// admin portal. Here you can click a button that says send renewal
// invoice. Pop up will ask are you sure you want to send all members a
// renewal invoice, selection for do you want to lock all accounts until
// membership renewal is paid with a check box for selection."
//
// One renewal invoice per family, billed to the family's billing parent
// (utils/members.js's primaryParentForBilling - the same "only the primary
// parent is billed for the entire family" rule every other invoice
// follows), for the Membership Fee set under Members > Settings >
// Membership Fee & Payment. With "lock" checked the invoice carries the
// Auto-Lock option and the family is locked right away (utils/payments.js
// treats a membership renewal as locking from the moment it is sent, not
// only once it is past due) - they can still sign in and pay on their
// Accounting page, and paying it unlocks them automatically.
const db = require('../db');
const payments = require('./payments');
const membershipHandbook = require('./membershipHandbook');
const emailComposer = require('./emailComposer');
const { primaryParentForBilling } = require('./members');

const SOURCE_TYPE = 'membership_renewal';
const DUE_DAYS = 30;

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

// The school year being renewed for: from August on it's next year's
// (Dec 2026 -> "2027–2028"), and in the spring/summer before it starts
// it's the coming one (July 2027 -> "2027–2028").
function renewalYearLabel(iso = todayISO()) {
  const [y, m] = iso.split('-').map((n) => parseInt(n, 10));
  const start = m >= 8 ? y + 1 : y;
  return `${start}–${start + 1}`;
}

function defaultDescription(iso) {
  return `Membership Renewal ${renewalYearLabel(iso)}`;
}

// Every active family's billing parent, once each.
async function billingParents() {
  const people = await db.prepare("SELECT id FROM members WHERE active = 1 AND member_type IN ('parent', 'admin')").all();
  const ids = new Set();
  for (const p of people) ids.add(await primaryParentForBilling(p.id));
  return [...ids];
}

// Sends the renewal invoice to every family that doesn't already have one
// with this same description (so pressing the button twice never bills a
// family twice). Returns { sent, skipped, locked }.
async function sendRenewalInvoices({ description, lockUntilPaid, sentByAccountId }) {
  const { feeCents, categoryId } = await membershipHandbook.getPaymentInfo();
  if (!feeCents) throw new Error('Set the membership fee first (Members > Settings > Membership Fee & Payment).');
  const desc = (description || '').trim() || defaultDescription();
  const dueDate = new Date(Date.now() + DUE_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  let sent = 0;
  let skipped = 0;
  for (const payerId of await billingParents()) {
    const existing = await db
      .prepare("SELECT 1 FROM payment_charges WHERE member_id = ? AND source_type = ? AND description = ? AND status != 'cancelled' LIMIT 1")
      .get(payerId, SOURCE_TYPE, desc);
    if (existing) {
      skipped++;
      continue;
    }
    const chargeId = await payments.createCharge(payerId, null, SOURCE_TYPE, null, desc, feeCents);
    await payments.setChargeDetails(chargeId, { categoryId, dueDate, autoParkFamily: !!lockUntilPaid, emailFamily: true });
    const recipients = (await db.prepare("SELECT id FROM member_accounts WHERE member_id = ? AND status IN ('active', 'pending', 'suspended')").all(payerId)).map((a) => a.id);
    if (recipients.length) {
      await emailComposer.createAndSend({
        subject: 'Membership Renewal Invoice - ' + desc,
        bodyHtml: `<p>Your membership renewal invoice is ready: <strong>${desc}</strong> &mdash; ${payments.formatCents(feeCents)}.`
          + (lockUntilPaid ? ' Your account is locked until it is paid; you can still sign in and pay it on your Accounting page, and your account unlocks as soon as it is paid.' : ' Visit the Accounting page in your portal to pay.')
          + '</p>',
        recipientAccountIds: recipients,
        sentByAccountId,
        sentByPortal: 'main_admin',
      });
    }
    sent++;
  }
  const locked = lockUntilPaid
    ? (await db.prepare("SELECT COUNT(DISTINCT member_id) AS n FROM payment_charges WHERE source_type = ? AND description = ? AND status = 'pending' AND auto_park_family = true").get(SOURCE_TYPE, desc)).n
    : 0;
  return { sent, skipped, locked: Number(locked) || 0 };
}

// Every renewal invoice sent, newest first, for the page's table.
async function listRenewals() {
  const rows = await db
    .prepare(
      `SELECT c.id, c.member_id, c.description, c.amount_cents, c.status, c.due_date, c.auto_park_family, c.created_at, m.name AS member_name
       FROM payment_charges c JOIN members m ON m.id = c.member_id
       WHERE c.source_type = ? AND c.status != 'cancelled'
       ORDER BY c.created_at DESC, LOWER(m.name)`
    )
    .all(SOURCE_TYPE);
  for (const r of rows) {
    r.paidCents = await payments.amountPaidForCharge(r.id);
    r.owedCents = Math.max(0, Number(r.amount_cents) - r.paidCents);
  }
  return rows;
}

module.exports = { SOURCE_TYPE, renewalYearLabel, defaultDescription, billingParents, sendRenewalInvoices, listRenewals };
