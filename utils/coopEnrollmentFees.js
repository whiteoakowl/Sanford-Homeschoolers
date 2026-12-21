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
// is the same Auto-Lock/Unlock option every other invoice has: once it is
// past due and unpaid the family is locked and shows on Main Admin >
// Members > Locked until it is paid.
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
// A real request: "The automated co-op enrollment fee should only be
// checking and sending an invoice if a student in that family is
// registered for a class. It will not check for a parent registered as a
// teacher or assistant." Only a STUDENT on a class roster counts: class
// staff (class_staff - teachers/assistants) are never looked at, and a
// parent or admin who ends up on a student roster doesn't count either.
async function membersToBill(semesterId) {
  const students = await db
    .prepare(
      `SELECT DISTINCT ce.student_id FROM class_enrollments ce
       JOIN classes c ON c.id = ce.class_id
       JOIN members m ON m.id = ce.student_id
       WHERE c.semester_id = ? AND m.active = 1 AND m.member_type = 'student'`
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

// 12-15-2026 (the site-wide date format).
function mdy(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return m ? `${+m[2]}-${+m[3]}-${m[1]}` : '';
}

// Everyone billed for a semester (or every semester when semesterId is
// null): billed date, amount, paid status and the date it was paid.
async function billedList(semesterId) {
  // Fresh locks: a fee that went past due since it was billed.
  const pending = await db
    .prepare("SELECT DISTINCT c.member_id FROM coop_enrollment_fee_billing b JOIN payment_charges c ON c.id = b.charge_id WHERE c.status = 'pending' AND c.auto_park_family = true")
    .all();
  for (const p of pending) await payments.recalculateParkedStatus(p.member_id);
  await clearStaleAgreements();
  const rows = await db
    .prepare(
      `SELECT b.id, b.semester_id, b.member_id, b.charge_id, b.billed_at, m.name AS member_name, m.parked, s.title AS semester_title,
              c.amount_cents, c.status, c.due_date, c.description, a.signed_date AS policies_signed_date
       FROM coop_enrollment_fee_billing b
       LEFT JOIN coop_enrollment_policy_agreements a ON a.semester_id = b.semester_id AND a.member_id = b.member_id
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
    // Submitted = every policy checked and signed AND the fee paid in full.
    r.policiesSubmitted = !!r.policies_signed_date && r.status === 'paid';
    r.policiesLabel = !r.policies_signed_date ? '' : r.policiesSubmitted ? 'Submitted ' + (r.paidLabel || mdy(r.policies_signed_date)) : 'Signed ' + mdy(r.policies_signed_date) + ', awaiting payment';
    r.statusLabel = !r.charge_id ? 'Invoice deleted' : r.status === 'paid' ? 'Paid' : r.status === 'cancelled' ? 'Cancelled' : paidCents > 0 ? 'Partly paid' : 'Unpaid';
  }
  return rows;
}

// ---- Policies ("Co-op Enrollment Fee and Policies") ----
// A real request: "Add the ability to add policies to this invoice. Member
// will need to check off each policy which will show their initials, and
// sign and date at the bottom with selected signature drop down, they must
// then also pay to submit the entire form."

// The signature styles a family can pick from (all Google fonts already
// loaded for diplomas).
const SIGNATURE_STYLES = [
  { key: 'pinyon', label: 'Classic Script', font: "'Pinyon Script', cursive" },
  { key: 'greatvibes', label: 'Flowing Script', font: "'Great Vibes', cursive" },
  { key: 'italianno', label: 'Light Script', font: "'Italianno', cursive" },
  { key: 'print', label: 'Printed', font: "Georgia, 'Times New Roman', serif" },
];

function signatureStyle(key) {
  return SIGNATURE_STYLES.find((s) => s.key === key) || SIGNATURE_STYLES[0];
}

// "Ana Maria Lopez" -> "AML"
function initialsFor(name) {
  return String(name || '')
    .split(/[\s-]+/)
    .filter((w) => /[A-Za-z]/.test(w))
    .map((w) => w.replace(/[^A-Za-z]/g, '').charAt(0).toUpperCase())
    .join('')
    .slice(0, 4);
}

// The form's Setup/Cleanup section (a real request): the question and the
// options families check, editable per semester on the editor page.
const DEFAULT_SETUP_QUESTION = 'Which setup/cleanup position would you prefer? Check all that apply.';
const DEFAULT_SETUP_OPTIONS = [
  '8:30am Setup',
  '1pm Cleanup',
  '2pm Cleanup',
  'Take trash to dump 2:30pm (Dump pass provided)',
  'Supervise Playground while parents cleanup 2-2:30pm',
];

async function getSetupSection(semesterId) {
  const row = semesterId ? await db.prepare('SELECT setup_question, setup_options_json FROM coop_enrollment_fee_settings WHERE semester_id = ?').get(semesterId) : null;
  let options = null;
  if (row && row.setup_options_json != null) {
    try {
      options = JSON.parse(row.setup_options_json);
    } catch (_) {
      options = null;
    }
  }
  return {
    question: (row && row.setup_question) || DEFAULT_SETUP_QUESTION,
    options: Array.isArray(options) ? options.map(String) : DEFAULT_SETUP_OPTIONS.slice(),
  };
}

// optionsText: one option per line. An empty list hides the section.
async function saveSetupSection(semesterId, { question, optionsText }) {
  const options = String(optionsText || '')
    .split(/\r?\n/)
    .map((line) => line.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 30);
  const q = String(question || '').trim().slice(0, 300) || DEFAULT_SETUP_QUESTION;
  await db
    .prepare(
      `INSERT INTO coop_enrollment_fee_settings (semester_id, setup_question, setup_options_json) VALUES (?, ?, ?)
       ON CONFLICT (semester_id) DO UPDATE SET setup_question = excluded.setup_question, setup_options_json = excluded.setup_options_json, updated_at = now_text()`
    )
    .run(semesterId, q, JSON.stringify(options));
  return options;
}

async function listPolicies(semesterId) {
  if (!semesterId) return [];
  return db.prepare('SELECT * FROM coop_enrollment_policies WHERE semester_id = ? ORDER BY position, id').all(semesterId);
}

async function addPolicy(semesterId, { title, description }) {
  const t = String(title || '').trim().slice(0, 200);
  if (!t) return null;
  const max = await db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM coop_enrollment_policies WHERE semester_id = ?').get(semesterId);
  const row = await db
    .prepare('INSERT INTO coop_enrollment_policies (semester_id, title, description, position) VALUES (?, ?, ?, ?) RETURNING id')
    .get(semesterId, t, String(description || '').trim().slice(0, 50000), Number(max.p) + 1);
  return row.id;
}

async function updatePolicy(id, { title, description }) {
  const t = String(title || '').trim().slice(0, 200);
  if (!t) return false;
  await db.prepare('UPDATE coop_enrollment_policies SET title = ?, description = ? WHERE id = ?').run(t, String(description || '').trim().slice(0, 50000), id);
  return true;
}

// A real request: "be able to move and reorder the policies just like
// moving classes on the schedule grid" - ids in their new order; only
// that semester's own policies move.
async function reorderPolicies(semesterId, ids) {
  const list = [...new Set([].concat(ids || []).map((v) => parseInt(v, 10)).filter((n) => n > 0))];
  await db.withTransaction(async (tx) => {
    for (let i = 0; i < list.length; i += 1) {
      await tx.prepare('UPDATE coop_enrollment_policies SET position = ? WHERE id = ? AND semester_id = ?').run(i + 1, list[i], semesterId);
    }
  });
}

async function deletePolicy(id) {
  await db.prepare('DELETE FROM coop_enrollment_policies WHERE id = ?').run(id);
}

function parseAgreement(row) {
  if (!row) return null;
  let policies;
  try {
    policies = JSON.parse(row.policies_json || '[]');
  } catch (_) {
    policies = [];
  }
  let setupChoices;
  try {
    setupChoices = JSON.parse(row.setup_choices_json || '[]');
  } catch (_) {
    setupChoices = [];
  }
  return { ...row, policies, setupChoices: Array.isArray(setupChoices) ? setupChoices : [], signedLabel: mdy(row.signed_date), style: signatureStyle(row.signature_style) };
}

async function getAgreement(semesterId, memberId) {
  return parseAgreement(await db.prepare('SELECT * FROM coop_enrollment_policy_agreements WHERE semester_id = ? AND member_id = ?').get(semesterId, memberId));
}

// The enrollment fee charge plus everything its form needs, or null if
// the charge isn't an enrollment fee of this family.
// A real request: "The form cannot be submitted unless all policies are
// checked, it is signed and the invoice is fully paid." A signature on a
// still-unpaid invoice that is missing a policy added since (the family
// never checked it) no longer counts - they check and sign again before
// paying. A paid form is never touched (it keeps what they agreed to).
async function clearStaleAgreements(memberId = null) {
  await db
    .prepare(
      `DELETE FROM coop_enrollment_policy_agreements a
       WHERE ${memberId ? 'a.member_id = ? AND' : ''}
         NOT EXISTS (SELECT 1 FROM payment_charges c WHERE c.id = a.charge_id AND c.status IN ('paid', 'partially_refunded'))
         AND EXISTS (
           SELECT 1 FROM coop_enrollment_policies p
           WHERE p.semester_id = a.semester_id
             AND NOT EXISTS (SELECT 1 FROM json_array_elements(a.policies_json::json) e WHERE (e->>'id')::int = p.id)
         )`
    )
    .run(...(memberId ? [memberId] : []));
}

async function formForCharge(chargeId, memberId) {
  await clearStaleAgreements(memberId);
  const charge = await db.prepare("SELECT * FROM payment_charges WHERE id = ? AND member_id = ? AND source_type = 'coop_enrollment_fee'").get(chargeId, memberId);
  if (!charge) return null;
  const semester = await db.prepare('SELECT id, title FROM semesters WHERE id = ?').get(charge.source_id);
  return {
    charge,
    semester,
    policies: await listPolicies(charge.source_id),
    setupSection: await getSetupSection(charge.source_id),
    agreement: await getAgreement(charge.source_id, memberId),
  };
}

// Enrollment fee invoices that still need their policies signed - open
// ones before they can be paid, and paid ones too (e.g. an admin recorded
// the payment by hand): the form isn't submitted until it's signed.
async function chargesNeedingSignature(memberId) {
  await clearStaleAgreements(memberId);
  const rows = await db
    .prepare(
      `SELECT c.id, c.source_id, c.description, c.status FROM payment_charges c
       WHERE c.member_id = ? AND c.source_type = 'coop_enrollment_fee' AND c.status IN ('pending', 'partially_refunded', 'paid')
         AND EXISTS (SELECT 1 FROM coop_enrollment_policies p WHERE p.semester_id = c.source_id)
         AND NOT EXISTS (SELECT 1 FROM coop_enrollment_policy_agreements a WHERE a.semester_id = c.source_id AND a.member_id = c.member_id)
       ORDER BY c.id`
    )
    .all(memberId);
  return rows;
}

// Saves the signed form. Every policy must be checked; returns { error }
// or { ok: true }.
async function signAgreement({ chargeId, memberId, accountId, signerName, checkedPolicyIds, signatureName, signatureStyleKey, signedDate, setupChoices }) {
  const form = await formForCharge(chargeId, memberId);
  if (!form) return { error: 'That invoice was not found.' };
  if (form.agreement) return { ok: true, already: true };
  const checked = new Set((Array.isArray(checkedPolicyIds) ? checkedPolicyIds : [checkedPolicyIds]).filter(Boolean).map(Number));
  if (form.policies.some((p) => !checked.has(p.id))) return { error: 'Please check every policy to agree to it.' };
  const name = String(signatureName || '').trim().slice(0, 120);
  if (!name) return { error: 'Please type your name to sign.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(signedDate || ''))) return { error: 'Please enter the date.' };
  const initials = initialsFor(name) || initialsFor(signerName);
  const snapshot = form.policies.map((p) => ({ id: p.id, title: p.title, description: p.description, initials }));
  // Only options this semester's form actually offers (by their text, so
  // later edits never change what was picked).
  const picked = new Set([].concat(setupChoices || []).map(String));
  const choices = form.setupSection.options.filter((o) => picked.has(o));
  await db
    .prepare(
      `INSERT INTO coop_enrollment_policy_agreements (semester_id, member_id, charge_id, account_id, policies_json, initials, signature_name, signature_style, signed_date, setup_choices_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (semester_id, member_id) DO NOTHING`
    )
    .run(form.charge.source_id, memberId, chargeId, accountId || null, JSON.stringify(snapshot), initials, name, signatureStyle(signatureStyleKey).key, signedDate, JSON.stringify(choices));
  return { ok: true };
}

module.exports = {
  getSettings,
  getSetupSection,
  saveSetupSection,
  DEFAULT_SETUP_OPTIONS,
  saveSettings,
  membersToBill,
  runForSemester,
  runAll,
  billedList,
  mdy,
  SIGNATURE_STYLES,
  signatureStyle,
  initialsFor,
  listPolicies,
  addPolicy,
  updatePolicy,
  deletePolicy,
  reorderPolicies,
  getAgreement,
  clearStaleAgreements,
  formForCharge,
  chargesNeedingSignature,
  signAgreement,
};
