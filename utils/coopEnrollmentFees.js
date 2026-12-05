// Co-op Admin > Co-op Accounting > Co-op Enrollment Fees. A real request:
// "Here you can create an automated invoice that checks once a day for
// someone who has signed up for their first class of the semester and it
// will send them an invoice for the semester fee. This will have a due
// date. Option to lock members if it isn't paid. Only invoice the member
// if they have not been charged this invoice. Show a list of everyone
// billed and who paid and the payment date with 12/12/2026 date
// formatting."
//
// One setting row per semester. runForSemester() bills the family's
// billing parent (the same primaryParentForBilling every class charge
// already goes to) once per semester - coop_enrollment_fee_billing records
// who has been billed, so nobody is ever invoiced twice, even if an admin
// later deletes or cancels that invoice. "Lock members if it isn't paid"
// is the same Auto-Park/Unpark option every other invoice has: once it is
// past due and unpaid the family is parked and shows on Main Admin >
// Accounting > Parked until it is paid.
const db = require('../db');
const payments = require('./payments');
const { primaryParentForBilling } = require('./members');

// Before a semester is set up, the "Co-op Enrollment Fees" category
// (created by the 20261231400000 migration) is preselected.
async function defaultCategoryId() {
  const row = await db.prepare("SELECT id FROM event_accounting_categories WHERE lower(name) = 'co-op enrollment fees' ORDER BY id LIMIT 1").get();
  return row ? row.id : null;
}

async function getSettings(semesterId) {
  const row = semesterId ? await db.prepare('SELECT * FROM coop_enrollment_fee_settings WHERE semester_id = ?').get(semesterId) : null;
  return {
    semesterId,
    enabled: !!(row && row.enabled),
    description: (row && row.description) || 'Co-op Enrollment Fee',
    amountCents: row ? Number(row.amount_cents) : 0,
    dueDate: (row && row.due_date) || '',
    lockUnpaid: !!(row && row.lock_unpaid),
    categoryId: row ? row.accounting_category_id || null : await defaultCategoryId(),
  };
}

async function saveSettings(semesterId, { enabled, description, amountCents, dueDate, lockUnpaid, categoryId = null }) {
  await db
    .prepare(
      `INSERT INTO coop_enrollment_fee_settings (semester_id, enabled, description, amount_cents, due_date, lock_unpaid, accounting_category_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, now_text())
       ON CONFLICT (semester_id) DO UPDATE SET enabled = excluded.enabled, description = excluded.description,
         amount_cents = excluded.amount_cents, due_date = excluded.due_date, lock_unpaid = excluded.lock_unpaid,
         accounting_category_id = excluded.accounting_category_id, updated_at = now_text()`
    )
    .run(semesterId, enabled ? 1 : 0, (description || '').trim() || 'Co-op Enrollment Fee', amountCents, dueDate || null, lockUnpaid ? 1 : 0, categoryId || null);
  // Invoices already sent for this semester move to the chosen category
  // too, so reports file every enrollment fee the same way.
  await db
    .prepare("UPDATE payment_charges SET accounting_category_id = ? WHERE source_type = 'coop_enrollment_fee' AND source_id = ?")
    .run(categoryId || null, semesterId);
}

// Billing parents with at least one student enrolled in a class of this
// semester, who haven't been billed for it yet.
async function membersToBill(semesterId) {
  const students = await db
    .prepare(
      `SELECT DISTINCT ce.student_id FROM class_enrollments ce
       JOIN classes c ON c.id = ce.class_id
       JOIN members m ON m.id = ce.student_id
       WHERE c.semester_id = ? AND m.active = 1`
    )
    .all(semesterId);
  const billed = new Set((await db.prepare('SELECT member_id FROM coop_enrollment_fee_billing WHERE semester_id = ?').all(semesterId)).map((r) => r.member_id));
  const out = new Set();
  for (const s of students) {
    const payer = await primaryParentForBilling(s.student_id);
    if (payer && !billed.has(payer)) out.add(payer);
  }
  return [...out];
}

// Bills everyone due for this semester's fee. `notify(memberId, settings)`
// lets the caller tell the family (email/notification).
async function runForSemester(semesterId, { accountId = null, notify = null } = {}) {
  const settings = await getSettings(semesterId);
  if (!settings.enabled || settings.amountCents <= 0) return { billed: 0 };
  // No due date of its own: the semester's Fees Due Date, like class fees.
  if (!settings.dueDate) {
    const sem = await db.prepare('SELECT fees_due_date FROM semesters WHERE id = ?').get(semesterId);
    settings.dueDate = (sem && sem.fees_due_date) || '';
  }
  let billed = 0;
  for (const memberId of await membersToBill(semesterId)) {
    // Claim the row first so two runs at once can't both bill.
    const claim = await db
      .prepare('INSERT INTO coop_enrollment_fee_billing (semester_id, member_id) VALUES (?, ?) ON CONFLICT (semester_id, member_id) DO NOTHING RETURNING id')
      .get(semesterId, memberId);
    if (!claim) continue;
    const chargeId = await payments.createCharge(memberId, accountId, 'coop_enrollment_fee', semesterId, settings.description, settings.amountCents);
    await payments.setChargeDetails(chargeId, { categoryId: settings.categoryId, dueDate: settings.dueDate || null, autoParkFamily: settings.lockUnpaid, emailFamily: false });
    await db.prepare('UPDATE coop_enrollment_fee_billing SET charge_id = ? WHERE id = ?').run(chargeId, claim.id);
    billed += 1;
    if (notify) {
      try {
        await notify(memberId, settings);
      } catch (err) {
        console.error('Enrollment fee notice failed:', err.message);
      }
    }
  }
  return { billed };
}

// The daily check (netlify/functions/coop-enrollment-fees.js): every enabled
// semester, plus re-checking whether unpaid past-due invoices should
// park their family.
async function runAll(opts = {}) {
  const rows = await db.prepare('SELECT semester_id FROM coop_enrollment_fee_settings WHERE enabled = 1').all();
  let billed = 0;
  for (const r of rows) billed += (await runForSemester(r.semester_id, opts)).billed;
  const parkable = await db
    .prepare("SELECT DISTINCT member_id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND auto_park_family = true AND status = 'pending'")
    .all();
  for (const p of parkable) await payments.recalculateParkedStatus(p.member_id);
  return { semesters: rows.length, billed };
}

// MM/DD/YYYY ("12/12/2026 date formatting").
function mdy(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return m ? `${m[2]}/${m[3]}/${m[1]}` : '';
}

// Everyone billed for a semester (or every semester when semesterId is
// null): billed date, amount, paid status and the date it was paid.
async function billedList(semesterId) {
  // Fresh Parked badges: a fee that went past due since it was billed.
  const pending = await db
    .prepare("SELECT DISTINCT c.member_id FROM coop_enrollment_fee_billing b JOIN payment_charges c ON c.id = b.charge_id WHERE c.status = 'pending' AND c.auto_park_family = true")
    .all();
  for (const p of pending) await payments.recalculateParkedStatus(p.member_id);
  const rows = await db
    .prepare(
      `SELECT b.id, b.semester_id, b.member_id, b.charge_id, b.billed_at, m.name AS member_name, m.parked, s.title AS semester_title,
              c.amount_cents, c.status, c.due_date, c.description
       FROM coop_enrollment_fee_billing b
       JOIN members m ON m.id = b.member_id
       JOIN semesters s ON s.id = b.semester_id
       LEFT JOIN payment_charges c ON c.id = b.charge_id
       ${semesterId ? 'WHERE b.semester_id = ?' : ''}
       ORDER BY b.billed_at DESC, b.id DESC`
    )
    .all(...(semesterId ? [semesterId] : []));
  for (const r of rows) {
    let paidCents = 0;
    let lastPaid = null;
    if (r.charge_id) {
      const pay = await db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS cents, MAX(created_at) AS last FROM payment_payments WHERE charge_id = ? AND amount_cents > 0').get(r.charge_id);
      paidCents = Number(pay.cents);
      lastPaid = pay.last;
    }
    r.paidCents = paidCents;
    r.billedLabel = mdy(r.billed_at);
    r.dueLabel = mdy(r.due_date);
    r.paidLabel = r.status === 'paid' && lastPaid ? mdy(lastPaid) : '';
    r.statusLabel = !r.charge_id ? 'Invoice deleted' : r.status === 'paid' ? 'Paid' : r.status === 'cancelled' ? 'Cancelled' : paidCents > 0 ? 'Partly paid' : 'Unpaid';
  }
  return rows;
}

module.exports = { getSettings, saveSettings, membersToBill, runForSemester, runAll, billedList, mdy };
