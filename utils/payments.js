// Accounting/Payments foundation (Community & Commerce track, item 9) -
// a payment ABSTRACTION, not a real payment processor integration. See
// supabase/migrations/20260825080000_payments_foundation.sql's own
// header comment for the full reasoning. Store (item 8) and Events'
// optional registration fee both create a charge through createCharge()
// rather than inventing their own "did they pay" flag.
const db = require('../db');
const { formatTimestamp } = require('./dates');

// `dbHandle` defaults to the module-level connection but must be passed
// explicitly as the transaction handle (`tx`) when called from inside
// db.withTransaction - the test suite's embedded PGlite engine has no
// connection pool, so a query against the outer `db` while a transaction
// on that same single connection is still open never returns (see
// utils/members.js's own generateMemberCode for the identical fix,
// written for this same class of bug).
async function createCharge(memberId, accountId, sourceType, sourceId, description, amountCents, dbHandle = db) {
  // A real request: a semester's own fees due date ("Add/edit semester.
  // Be able to add a due date for all fees charged for classes that are
  // linked to that semester") - a class charge picks it up from its class's
  // semester as it's created.
  // A later real request: "If they don't pay the class fee it will lock
  // their account and they will only be able to log in and see their
  // account page to make a payment." So a class fee is an Auto-Lock
  // invoice: once it's unpaid past the semester's Fees Due Date the
  // family is locked to Accounting until it's paid (an admin can still
  // untick Auto-Lock on one invoice, or unlock a family by hand).
  if (sourceType === 'class_registration') {
    const info = await dbHandle
      .prepare(
        `INSERT INTO payment_charges (member_id, account_id, source_type, source_id, description, amount_cents, due_date, auto_park_family)
         VALUES (?, ?, ?, ?, ?, ?, (SELECT s.fees_due_date FROM classes c JOIN semesters s ON s.id = c.semester_id WHERE c.id = ?), true)`
      )
      .run(memberId, accountId, sourceType, sourceId, description, amountCents, sourceId);
    return info.lastInsertRowid;
  }
  // Every invoice type gets a due date (a real request: "Make sure every
  // type of invoice has due date settings"): an event ticket is due on the
  // event's payment due date (or the event's own date); a store order a
  // set number of days after it's placed (Shop settings).
  let dueDate = null;
  if (sourceType === 'event_registration' && sourceId) {
    const ev = await dbHandle.prepare('SELECT payment_due_date, starts_at FROM events WHERE id = ?').get(sourceId);
    if (ev) dueDate = ev.payment_due_date || (ev.starts_at ? String(ev.starts_at).slice(0, 10) : null);
  } else if (sourceType === 'store_order') {
    const st = await dbHandle.prepare('SELECT payment_due_days FROM store_settings WHERE id = 1').get();
    const days = st && st.payment_due_days != null ? Number(st.payment_due_days) : 7;
    dueDate = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }
  const info = await dbHandle
    .prepare('INSERT INTO payment_charges (member_id, account_id, source_type, source_id, description, amount_cents, due_date) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(memberId, accountId, sourceType, sourceId, description, amountCents, dueDate);
  return info.lastInsertRowid;
}

// A real request: "Make sure invoices can be split to have multiple
// payments or pay a 2nd part later." Moves partCents of a charge's unpaid
// balance into a new invoice with its own due date - same family, source,
// category and description (marked "part 2", "part 3"...). The original
// keeps everything already paid on it.
async function splitCharge(chargeId, partCents, dueDate, accountId) {
  const charge = await getCharge(chargeId);
  if (!charge || charge.status !== 'pending') return { error: 'Only an open (unpaid or part-paid) invoice can be split.' };
  const owed = (await effectiveChargeAmount(charge)) - (await netCashForCharge(chargeId));
  if (!(partCents > 0) || partCents >= owed) return { error: `The second payment must be more than $0 and less than the ${formatCents(owed)} still owed.` };
  const root = charge.split_from_charge_id || charge.id;
  const parts = Number((await db.prepare('SELECT COUNT(*) AS c FROM payment_charges WHERE split_from_charge_id = ?').get(root)).c);
  const baseDescription = charge.description.replace(/ \(part \d+\)$/, '');
  const info = await db
    .prepare(
      `INSERT INTO payment_charges (member_id, account_id, source_type, source_id, description, amount_cents, due_date, accounting_category_id, split_from_charge_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(charge.member_id, accountId || charge.account_id, charge.source_type, charge.source_id, `${baseDescription} (part ${parts + 2})`, partCents, dueDate || null, charge.accounting_category_id || null, root);
  await db.prepare('UPDATE payment_charges SET amount_cents = amount_cents - ?, updated_at = now_text() WHERE id = ?').run(partCents, chargeId);
  if (!/ \(part \d+\)$/.test(charge.description)) {
    await db.prepare('UPDATE payment_charges SET description = ? WHERE id = ?').run(`${charge.description} (part 1)`, chargeId);
  }
  await recalculateStatus(chargeId);
  return { ok: true, newChargeId: info.lastInsertRowid };
}

// A charge and every invoice split off it - cancelling a class/event
// registration settles all of them, not just the first part.
async function chargeParts(chargeId) {
  if (!chargeId) return [];
  const rows = await db.prepare('SELECT id FROM payment_charges WHERE split_from_charge_id = ? ORDER BY id').all(chargeId);
  return [Number(chargeId), ...rows.map((r) => r.id)];
}

async function getCharge(id) {
  return db.prepare('SELECT * FROM payment_charges WHERE id = ?').get(id);
}

// "Creating an invoice should look exactly like the screenshot" - the
// extra fields the screenshot's own form carries (Category, Due Date,
// Admin Notes, Auto-Park/Unpark) beyond what createCharge's own call
// sites elsewhere (store/event/class registration) ever pass. Kept as a
// separate call right after createCharge rather than widening that
// function's own positional signature, so every existing call site
// (utils/store.js, utils/events.js, utils/classRegistration.js) is
// untouched.
async function setChargeDetails(chargeId, { categoryId, invoiceDate, dueDate, adminNotes, autoParkFamily, emailFamily } = {}) {
  const sets = ['accounting_category_id = ?', 'due_date = ?', 'admin_notes = ?', 'auto_park_family = ?', 'email_family = ?', 'updated_at = now_text()'];
  const args = [categoryId || null, dueDate || null, adminNotes || null, autoParkFamily ? 1 : 0, emailFamily ? 1 : 0];
  if (invoiceDate) {
    sets.push('created_at = ?');
    args.push(invoiceDate);
  }
  await db.prepare(`UPDATE payment_charges SET ${sets.join(', ')} WHERE id = ?`).run(...args, chargeId);
  await recalculateParkedStatus((await getCharge(chargeId)).member_id);
}

// Same fields as setChargeDetails, plus description/amount - the Edit
// Invoice form's own Save (an existing charge, unlike createCharge's own
// "brand new row" case).
async function updateCharge(chargeId, { description, amountCents, categoryId, invoiceDate, dueDate, adminNotes, autoParkFamily, emailFamily } = {}) {
  const sets = ['description = ?', 'amount_cents = ?', 'accounting_category_id = ?', 'due_date = ?', 'admin_notes = ?', 'auto_park_family = ?', 'email_family = ?', 'updated_at = now_text()'];
  const args = [description, amountCents, categoryId || null, dueDate || null, adminNotes || null, autoParkFamily ? 1 : 0, emailFamily ? 1 : 0];
  if (invoiceDate) {
    sets.push('created_at = ?');
    args.push(invoiceDate);
  }
  await db.prepare(`UPDATE payment_charges SET ${sets.join(', ')} WHERE id = ?`).run(...args, chargeId);
  await recalculateParkedStatus((await getCharge(chargeId)).member_id);
}

// A real request: "Parked under accounting page should be removed. This
// feature is what the locked page is for under members. Make sure this
// accounting feature for parked works the same for locked." The invoice
// form's "Auto-Lock/Unlock Family if/when Unpaid/Paid?" checkbox
// (auto_park_family) now really LOCKS the family: once one of the billing
// parent's own auto-lock invoices is unpaid past its due date, every
// parent login in the family gets the same 'suspended' status Members >
// Lock sets - so they show on Members > Locked and can only use their
// Accounting page to pay. Paying it off (or deleting/cancelling it)
// unlocks them again. members.parked now just remembers "this family was
// locked by an overdue invoice", so the lock happens once: an admin who
// unlocks the family by hand on the Locked page is not overruled until
// a new invoice goes past due after this one is settled.
// A membership renewal sent with "lock all accounts until membership
// renewal is paid" (utils/membershipRenewal.js) locks from the moment it
// is sent rather than once it is past due.
async function overdueAutoLockCharge(memberId) {
  const today = new Date().toISOString().slice(0, 10);
  return db
    .prepare("SELECT 1 FROM payment_charges WHERE member_id = ? AND status = 'pending' AND auto_park_family = true AND (source_type = 'membership_renewal' OR (due_date IS NOT NULL AND due_date < ?)) LIMIT 1")
    .get(memberId, today);
}

// The family's parent logins - never an admin login (main admin, co-op
// admin or the master account), so an admin can't be locked out.
async function familyParentAccountIds(memberId) {
  const self = await db.prepare('SELECT id, family_id FROM members WHERE id = ?').get(memberId);
  if (!self) return [];
  const people = self.family_id == null
    ? [self.id]
    : (await db.prepare("SELECT id FROM members WHERE family_id = ? AND member_type IN ('parent', 'admin')").all(self.family_id)).map((m) => m.id);
  if (!people.includes(self.id)) people.push(self.id);
  const { masterAccountId } = require('./portalAuth');
  const master = await masterAccountId();
  const ids = [];
  for (const id of people) {
    const acct = await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(id);
    if (!acct || acct.id === master) continue;
    const admin = await db
      .prepare("SELECT 1 FROM member_account_roles mar JOIN roles r ON r.id = mar.role_id WHERE mar.member_account_id = ? AND r.key IN ('main_admin', 'coop_admin') LIMIT 1")
      .get(acct.id);
    if (!admin) ids.push(acct.id);
  }
  return ids;
}

async function recalculateParkedStatus(memberId) {
  if (!memberId) return;
  const row = await db.prepare('SELECT parked FROM members WHERE id = ?').get(memberId);
  if (!row) return;
  const overdue = !!(await overdueAutoLockCharge(memberId));
  if (overdue && !row.parked) {
    await db.prepare('UPDATE members SET parked = true WHERE id = ?').run(memberId);
    for (const id of await familyParentAccountIds(memberId)) {
      await db.prepare("UPDATE member_accounts SET status = 'suspended' WHERE id = ? AND status = 'active'").run(id);
    }
  } else if (!overdue && row.parked) {
    await db.prepare('UPDATE members SET parked = false WHERE id = ?').run(memberId);
    for (const id of await familyParentAccountIds(memberId)) {
      await db.prepare("UPDATE member_accounts SET status = 'active' WHERE id = ? AND status = 'suspended'").run(id);
    }
  }
}

// Families parked before parking became locking were never locked:
// clear their old parked flag once so the next check locks them.
let upgradeDone = false;
async function upgradeParkedToLocked() {
  if (upgradeDone) return;
  if (!(await db.prepare("SELECT 1 FROM app_settings WHERE key = 'auto_lock_upgraded'").get())) {
    await db.prepare('UPDATE members SET parked = false WHERE parked = true').run();
    await db.prepare("INSERT INTO app_settings (key, value) VALUES ('auto_lock_upgraded', '1')").run();
  }
  // Class fees billed before they became Auto-Lock invoices (see
  // createCharge) - turned on once, so an admin's later untick sticks.
  if (!(await db.prepare("SELECT 1 FROM app_settings WHERE key = 'class_fee_auto_lock'").get())) {
    await db.prepare("UPDATE payment_charges SET auto_park_family = true WHERE source_type = 'class_registration' AND status = 'pending'").run();
    await db.prepare("INSERT INTO app_settings (key, value) VALUES ('class_fee_auto_lock', '1')").run();
  }
  upgradeDone = true;
}

// Re-checks everyone with an unpaid auto-lock invoice, so a family whose
// invoice went past due since it was last touched is locked without
// waiting for the next payment or edit (Members > Locked runs this).
async function refreshAutoLocks() {
  await upgradeParkedToLocked();
  const candidates = await db.prepare('SELECT DISTINCT member_id FROM payment_charges WHERE auto_park_family = true').all();
  for (const c of candidates) await recalculateParkedStatus(c.member_id);
}

async function amountPaidForCharge(chargeId) {
  return Number((await db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payment_payments WHERE charge_id = ?').get(chargeId)).s);
}

// A real bug: a discount/credit/exemption adjustment (ADJUSTMENT_TYPES
// below, all stored as a negative payment_payments row same as a real
// refund) was treated by recalculateStatus/balanceForMember as if real
// money had been collected and handed back - a $30 discount on a
// never-paid $100 charge flipped it straight to 'refunded' and made the
// $70 still owed vanish from balanceForMember entirely, instead of
// reducing what's owed to $70. A discount/credit/exemption never
// involved real cash moving either direction, so it has to lower the
// EFFECTIVE amount owed on the charge instead of counting as money
// paid-then-refunded. Only a genuine 'refund' row represents real money
// actually given back.
async function effectiveChargeAmount(charge) {
  const reduced = Number(
    (
      await db
        .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payment_payments WHERE charge_id = ? AND adjustment_type IN ('discount', 'credit', 'exemption')")
        .get(charge.id)
    ).s
  );
  return charge.amount_cents + reduced; // reduced is already <= 0
}

async function netCashForCharge(chargeId) {
  return Number(
    (
      await db
        .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payment_payments WHERE charge_id = ? AND (adjustment_type IS NULL OR adjustment_type = 'refund')")
        .get(chargeId)
    ).s
  );
}

// Recomputes and saves a charge's own status from its real payment rows
// - never set directly by a route. A charge already 'cancelled' stays
// cancelled regardless of what's been paid against it (a cancelled
// order/registration shouldn't flip back to "paid" just because a
// payment row exists for it - that payment is a refund waiting to
// happen, tracked, but the charge itself is done).
async function recalculateStatus(chargeId) {
  const charge = await getCharge(chargeId);
  if (!charge || charge.status === 'cancelled') return;
  const effectiveAmount = await effectiveChargeAmount(charge);
  const netCash = await netCashForCharge(chargeId);
  // A genuine refund row (never a discount/credit/exemption - see
  // effectiveChargeAmount above) is what tells "not yet paid" apart from
  // "was paid, then refunded" - both can net to the same running total
  // otherwise.
  const hasRefund = await db
    .prepare("SELECT 1 FROM payment_payments WHERE charge_id = ? AND amount_cents < 0 AND (adjustment_type IS NULL OR adjustment_type = 'refund')")
    .get(chargeId);
  let status;
  if (netCash >= effectiveAmount) status = 'paid'; // includes a fully-discounted-to-zero charge - nothing left owed either way
  else if (netCash <= 0) status = hasRefund ? 'refunded' : 'pending';
  else status = hasRefund ? 'partially_refunded' : 'pending';
  await db.prepare('UPDATE payment_charges SET status = ?, updated_at = now_text() WHERE id = ?').run(status, chargeId);
  // A paid charge is never held for payment any more, and a paid online
  // store order moves to 'paid' (ready to fulfill) - however it was paid.
  if (status === 'paid') {
    await db.prepare('UPDATE payment_charges SET hold_until = NULL WHERE id = ? AND hold_until IS NOT NULL').run(chargeId);
    if (charge.source_type === 'store_order' && charge.source_id) {
      await db.prepare("UPDATE store_orders SET status = 'paid' WHERE id = ? AND status = 'pending'").run(charge.source_id);
    }
  }
  await recalculateParkedStatus(charge.member_id);
}

// A real request: "accounting adjustment categories refund, exemption,
// credit, discount." Only meaningful for a refund-direction row
// (amount_cents < 0) - null for a plain payment received.
const ADJUSTMENT_TYPES = ['refund', 'exemption', 'credit', 'discount'];

async function recordPayment(chargeId, amountCents, method, recordedByAccountId, note, adjustmentType) {
  const type = amountCents < 0 && ADJUSTMENT_TYPES.includes(adjustmentType) ? adjustmentType : null;
  await db
    .prepare('INSERT INTO payment_payments (charge_id, amount_cents, method, recorded_by_account_id, note, adjustment_type) VALUES (?, ?, ?, ?, ?, ?)')
    .run(chargeId, amountCents, method || 'manual', recordedByAccountId, note || null, type);
  await recalculateStatus(chargeId);
}

async function cancelCharge(chargeId) {
  const charge = await getCharge(chargeId);
  await db.prepare("UPDATE payment_charges SET status = 'cancelled', updated_at = now_text() WHERE id = ?").run(chargeId);
  // Unpaid parts split off this invoice go with it; a part that already
  // has money on it is left for an admin to settle.
  for (const part of await db.prepare("SELECT id FROM payment_charges WHERE split_from_charge_id = ? AND status = 'pending'").all(chargeId)) {
    if ((await netCashForCharge(part.id)) <= 0) await db.prepare("UPDATE payment_charges SET status = 'cancelled', updated_at = now_text() WHERE id = ?").run(part.id);
  }
  if (charge) await recalculateParkedStatus(charge.member_id);
}

// A real request: "add a trash icon" to Invoices/Adjustments rows - a
// genuine delete, not another way to cancel. Safe to remove outright:
// payment_payments.charge_id is ON DELETE CASCADE (its own rows go with
// it), and every source record that can point at a charge
// (store_orders/class_registrations/event_registrations/class_staff)
// does so with ON DELETE SET NULL, so deleting a charge here just clears
// that link rather than breaking anything.
async function deleteCharge(chargeId) {
  const charge = await getCharge(chargeId);
  await db.prepare('DELETE FROM payment_charges WHERE id = ?').run(chargeId);
  if (charge) await recalculateParkedStatus(charge.member_id);
}

async function getPayment(id) {
  return db.prepare('SELECT * FROM payment_payments WHERE id = ?').get(id);
}

// A real request: "add a trash button" to Payments/Adjustments rows -
// removing a mis-recorded payment or refund. recalculateStatus afterward
// puts the charge's own status back to whatever its remaining real
// payment rows say it should be (e.g. a charge goes back to 'pending'
// once the payment that made it 'paid' is deleted).
async function deletePayment(id) {
  const payment = await getPayment(id);
  if (!payment) return null;
  await db.prepare('DELETE FROM payment_payments WHERE id = ?').run(id);
  await recalculateStatus(payment.charge_id);
  return payment;
}

// A real request: "make sure all accounting dates are 9/12/2026, 12:15pm"
// - every Accounting page used to print created_at's own raw
// now_text()-shaped string ("2026-09-12 16:15:00", UTC, no AM/PM) straight
// through with no formatting at all. dateLabel reuses the same Eastern-
// zoned M/D/YYYY, h:mm AM/PM shape formatTimestamp already gives every
// other timestamp in this app (class registration windows, etc.), so
// Accounting's own invoices/payments/adjustments/logs all read the same
// way instead of each view rolling (or skipping) its own formatting.
async function chargesForMember(memberId) {
  const charges = await db.prepare('SELECT * FROM payment_charges WHERE member_id = ? ORDER BY created_at DESC').all(memberId);
  for (const c of charges) {
    c.amountPaid = await amountPaidForCharge(c.id);
    c.dateLabel = formatTimestamp(c.created_at);
  }
  return charges;
}

// Net balance owed across every still-pending charge for a member -
// always summed live from real rows, never a cached running total. Only
// 'pending' charges ever contribute: 'paid' is already fully settled
// (nothing left owed by definition), and any charge touched by a refund
// ('refunded'/'partially_refunded') is being actively unwound by an
// admin, not re-billed - the refund itself is the resolution, tracked in
// receiptHistoryForMember(), not a reason to show a balance due again.
async function balanceForMember(memberId) {
  const charges = await db.prepare("SELECT id, amount_cents FROM payment_charges WHERE member_id = ? AND status = 'pending'").all(memberId);
  let owed = 0;
  for (const c of charges) {
    const effectiveAmount = await effectiveChargeAmount(c);
    const netCash = await netCashForCharge(c.id);
    owed += Math.max(0, effectiveAmount - netCash);
  }
  return owed;
}

// A real request: "On the account page it is showing a new members
// invoice as past due. They have a set number of days before it is due
// ... on the accounts members page it says past due and it shouldn't."
// Only the part of the balance whose charge's due date has passed (Eastern
// calendar) is past due. A charge with no due date counts as due now.
async function pastDueForMember(memberId, today = require('./dates').todayISO()) {
  const charges = await db
    .prepare("SELECT id, amount_cents FROM payment_charges WHERE member_id = ? AND status = 'pending' AND (due_date IS NULL OR due_date = '' OR due_date < ?)")
    .all(memberId, today);
  let owed = 0;
  for (const c of charges) {
    owed += Math.max(0, (await effectiveChargeAmount(c)) - (await netCashForCharge(c.id)));
  }
  return owed;
}

// A real request: the parent homepage's Account Balance card "should have
// a credit row as well". A family's credit is money paid beyond what its
// charges came to (an overpayment, or a charge reduced by a discount/
// credit/exemption after it was already paid) and not yet refunded - on
// any charge that isn't cancelled.
// Credit a family can still use: credit an admin put on the account
// (account_credits, Accounting > Adjustments > Give a Credit with no
// invoice picked) minus what they've already applied at payment, plus
// any overpayment. Credit already promised to a payment that's still
// open (stripe_checkouts.credit_cents) isn't counted twice - except the
// one checkout being looked at (exceptCheckoutId), so its own box can be
// unticked and re-ticked.
async function creditForMember(memberId, exceptCheckoutId) {
  const charges = await db.prepare("SELECT id, amount_cents FROM payment_charges WHERE member_id = ? AND status <> 'cancelled'").all(memberId);
  let credit = 0;
  for (const c of charges) {
    const effectiveAmount = await effectiveChargeAmount(c);
    const netCash = await netCashForCharge(c.id);
    credit += Math.max(0, netCash - effectiveAmount);
  }
  const ledger = Number((await db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS s FROM account_credits WHERE member_id = ?').get(memberId)).s);
  const held = Number(
    (
      await db
        .prepare("SELECT COALESCE(SUM(credit_cents), 0) AS s FROM stripe_checkouts WHERE member_id = ? AND status = 'pending' AND credit_cents > 0 AND id <> ?")
        .get(memberId, exceptCheckoutId || 0)
    ).s
  );
  return Math.max(0, credit + ledger - held);
}

async function addAccountCredit({ memberId, amountCents, note, chargeId, checkoutId, accountId }) {
  await db
    .prepare('INSERT INTO account_credits (member_id, amount_cents, note, charge_id, checkout_id, recorded_by_account_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(memberId, amountCents, note || null, chargeId || null, checkoutId || null, accountId || null);
}

// Every charge across every member - Accounting's own Invoices subpage
// (one invoice per existing payment_charges row, per the answered design
// question: "one invoice per existing charge" rather than inventing a
// separate order/invoice table). `status` optionally narrows to one of
// payment_charges' own CHECK-constraint values.
async function allCharges(status) {
  const charges = status
    ? await db.prepare('SELECT c.*, m.name AS "memberName" FROM payment_charges c JOIN members m ON m.id = c.member_id WHERE c.status = ? ORDER BY c.created_at DESC').all(status)
    : await db.prepare('SELECT c.*, m.name AS "memberName" FROM payment_charges c JOIN members m ON m.id = c.member_id ORDER BY c.created_at DESC').all();
  for (const c of charges) {
    c.amountPaid = await amountPaidForCharge(c.id);
    c.dateLabel = formatTimestamp(c.created_at);
  }
  return charges;
}

// Every real payment/refund row across every member, for Accounting's own
// Payments and Adjustments subpages - "payments" (money actually
// received, amount_cents > 0) and "adjustments" (refunds/corrections,
// amount_cents < 0) read the exact same payment_payments table, just
// split by that sign the way recalculateStatus above already does to
// tell a refund apart from a payment.
async function allPayments(direction) {
  const cmp = direction === 'refund' ? '<' : '>';
  const rows = await db
    .prepare(
      `SELECT p.*, c.member_id AS "member_id", m.name AS "memberName", c.description AS "chargeDescription" FROM payment_payments p
       JOIN payment_charges c ON c.id = p.charge_id
       JOIN members m ON m.id = c.member_id
       WHERE p.amount_cents ${cmp} 0 ORDER BY p.created_at DESC`
    )
    .all();
  for (const p of rows) p.dateLabel = formatTimestamp(p.created_at);
  return rows;
}

// Every calendar year (newest first) a member has any charge or payment
// recorded in - backs the Account page's own "Current / All / a given
// year" filter dropdown (a real request). created_at is always
// now_text()'s own 'YYYY-MM-DD HH:MM:SS' shape, so slicing the first 4
// characters is a real year, not a guess.
async function yearsForMember(memberId) {
  const chargeYears = await db.prepare('SELECT DISTINCT substr(created_at, 1, 4) AS y FROM payment_charges WHERE member_id = ?').all(memberId);
  const paymentYears = await db
    .prepare('SELECT DISTINCT substr(p.created_at, 1, 4) AS y FROM payment_payments p JOIN payment_charges c ON c.id = p.charge_id WHERE c.member_id = ?')
    .all(memberId);
  const years = new Set([...chargeYears, ...paymentYears].map((r) => r.y));
  return [...years].sort((a, b) => b.localeCompare(a));
}

async function receiptHistoryForMember(memberId) {
  const rows = await db
    .prepare(
      `SELECT p.*, c.description AS "chargeDescription" FROM payment_payments p
       JOIN payment_charges c ON c.id = p.charge_id
       WHERE c.member_id = ? ORDER BY p.created_at DESC`
    )
    .all(memberId);
  for (const p of rows) p.dateLabel = formatTimestamp(p.created_at);
  return rows;
}

// The one member-level Account view (Invoices / Payments / Adjustments,
// Credits & Refunds, each narrowed by `yearFilter`) - shared by the Main
// Admin Account page and the member-facing /accounting page (a real
// request: "this will be the same account view on parent portal too"),
// so the two never drift. `yearFilter` is 'current' (default, this
// calendar year), 'all', or a 4-digit year string from yearsForMember.
//
// A real request: "There should be a drop down menu next to pdf and print
// icons for choosing a fiscal year, including all." `yearFilter` can also
// be 'fy<id>' (a fiscal_years row). 'current' means the fiscal year that
// holds today when one exists, otherwise this calendar year.
// A real request: "Payments should just say stripe for the method. It
// should also include the total amount with card processing fee as a
// column." An online checkout's card fee is charged once for the whole
// checkout, so it's shown on the first payment it covered (no double
// counting when one checkout paid several invoices).
const METHOD_LABELS = { stripe: 'Stripe', stripe_placeholder: 'Stripe', manual: 'Manual' };
async function addPaymentMethodAndFee(rows) {
  const feeByIntent = new Map();
  for (const p of rows) {
    p.methodLabel = METHOD_LABELS[p.method] || 'Manual';
    p.feeCents = 0;
    const intent = p.stripe_payment_intent;
    if (!intent) continue;
    if (!feeByIntent.has(intent)) {
      const co = await db.prepare('SELECT fee_cents FROM stripe_checkouts WHERE payment_intent = ?').get(intent);
      const first = await db.prepare('SELECT MIN(id) AS id FROM payment_payments WHERE stripe_payment_intent = ?').get(intent);
      feeByIntent.set(intent, { fee: (co && co.fee_cents) || 0, firstId: first && first.id });
    }
    const f = feeByIntent.get(intent);
    if (p.id === f.firstId) p.feeCents = f.fee;
  }
  for (const p of rows) p.totalCents = p.amount_cents + p.feeCents;
}

async function accountOverviewForMember(memberId, yearFilter = 'current') {
  const fiscalYears = await db.prepare('SELECT * FROM fiscal_years ORDER BY start_date DESC').all();
  const today = new Date().toISOString().slice(0, 10);
  if (yearFilter === 'current') {
    const fy = fiscalYears.find((f) => f.start_date <= today && today <= f.end_date);
    if (fy) yearFilter = `fy${fy.id}`;
  }
  const fyMatch = /^fy(\d+)$/.exec(yearFilter || '');
  const fiscalYear = fyMatch ? fiscalYears.find((f) => f.id === Number(fyMatch[1])) : null;
  if (fyMatch && !fiscalYear) yearFilter = 'all';
  const currentYear = String(new Date().getFullYear());
  const inYear = (createdAt) => {
    if (yearFilter === 'all') return true;
    if (fiscalYear) {
      const d = String(createdAt).slice(0, 10);
      return d >= fiscalYear.start_date && d <= fiscalYear.end_date;
    }
    return String(createdAt).slice(0, 4) === (yearFilter === 'current' ? currentYear : yearFilter);
  };

  const allCharges = await chargesForMember(memberId);
  const invoices = allCharges.filter((c) => inYear(c.created_at));
  const history = await receiptHistoryForMember(memberId);
  const paymentRows = history.filter((p) => p.amount_cents > 0 && inYear(p.created_at));
  await addPaymentMethodAndFee(paymentRows);
  const refundRows = history.filter((p) => p.amount_cents < 0 && inYear(p.created_at));
  const cancelledCharges = allCharges.filter((c) => c.status === 'cancelled' && inYear(c.created_at));

  return {
    invoices,
    paymentRows,
    refundRows,
    cancelledCharges,
    years: await yearsForMember(memberId),
    yearFilter,
    fiscalYears: fiscalYears.map((f) => ({ id: f.id, value: `fy${f.id}`, label: fiscalYearOptionLabel(f) })),
    yearLabel: yearFilter === 'all' ? 'All Years' : fiscalYear ? fiscalYearOptionLabel(fiscalYear) : yearFilter === 'current' ? 'Current Year' : yearFilter,
    balanceCents: await balanceForMember(memberId),
  };
}

function fiscalYearOptionLabel(f) {
  const a = String(f.start_date).slice(0, 4);
  const b = String(f.end_date).slice(0, 4);
  return `Fiscal Year ${a === b ? a : `${a}-${b}`}`;
}

// The one place this app formats a cents integer as a dollar string -
// every view uses this rather than each rolling its own toFixed(2).
function formatCents(cents) {
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

module.exports = {
  createCharge,
  splitCharge,
  chargeParts,
  getCharge,
  setChargeDetails,
  updateCharge,
  recalculateParkedStatus,
  familyParentAccountIds,
  refreshAutoLocks,
  upgradeParkedToLocked,
  overdueAutoLockCharge,
  pastDueForMember,
  amountPaidForCharge,
  effectiveChargeAmount,
  netCashForCharge,
  recalculateStatus,
  recordPayment,
  ADJUSTMENT_TYPES,
  cancelCharge,
  deleteCharge,
  getPayment,
  deletePayment,
  chargesForMember,
  balanceForMember,
  creditForMember,
  addAccountCredit,
  allCharges,
  allPayments,
  yearsForMember,
  receiptHistoryForMember,
  accountOverviewForMember,
  formatCents,
};
