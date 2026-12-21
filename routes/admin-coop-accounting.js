// Co-op Admin Portal > Co-op Accounting - a real request: "add a tab
// called co-op accounting. Move class fees subpage under this tab, move
// teacher reimbursement subpage under this tab. Add a subpage for co-op
// enrollment fees." Class Fees and Teacher Reimbursements keep their own
// routes (routes/admin-teachers.js); only the menu moved. This file is
// the new Co-op Enrollment Fees page - see utils/coopEnrollmentFees.js.
const express = require('express');
const router = express.Router();
const requireAdmin = require('../middleware/requireAdmin');
const db = require('../db');
const fees = require('../utils/coopEnrollmentFees');
const payments = require('../utils/payments');
const emailComposer = require('../utils/emailComposer');
const { listSemesters } = require('../utils/classSchedule');
const { getActiveKioskSemesterId } = require('../utils/kioskSettings');
const { renderViewToPdf } = require('../utils/pdfRender');
const { listAccountingCategories } = require('../utils/events');

const BASE = '/admin/coop-accounting/enrollment-fees';

async function resolveSemesterId(req) {
  if (req.query.semesterId !== undefined) return req.query.semesterId ? parseInt(req.query.semesterId, 10) : null;
  return getActiveKioskSemesterId();
}

// Tells the billed family about their new invoice (same in-app
// notification + email every other invoice email uses).
function familyNotifier(sentByAccountId) {
  return async (memberId, settings) => {
    const recipientAccountIds = (await db.prepare("SELECT id FROM member_accounts WHERE member_id = ? AND status IN ('active', 'pending')").all(memberId)).map((a) => a.id);
    if (!recipientAccountIds.length) return;
    const due = settings.dueDate ? ` It is due ${fees.mdy(settings.dueDate)}.` : '';
    const lock = settings.lockUnpaid ? ' If it is not paid by the due date, your family will be locked and only able to use the Accounting page until it is paid.' : '';
    await emailComposer.createAndSend({
      subject: 'New Invoice - ' + settings.description,
      bodyHtml: `<p>A new invoice has been added to your account: <strong>${settings.description}</strong> &mdash; ${payments.formatCents(settings.amountCents)}.${due}${lock} Visit the Accounting page in your portal to pay.</p>`,
      recipientAccountIds,
      sentByAccountId,
      sentByPortal: 'coop_admin',
    });
  };
}

async function pageLocals(req) {
  const semesterId = await resolveSemesterId(req);
  const semesters = await listSemesters();
  const semester = semesters.find((s) => s.id === semesterId);
  const rows = await fees.billedList(semesterId);
  const settings = semesterId ? await fees.getSettings(semesterId) : null;
  if (settings && !settings.dueDate && semester && semester.fees_due_date) settings.dueDate = semester.fees_due_date;
  const totals = rows.reduce(
    (t, r) => {
      if (r.charge_id && r.status !== 'cancelled') t.billedCents += Number(r.amount_cents || 0);
      t.paidCents += r.paidCents;
      if (r.statusLabel === 'Paid') t.paidCount += 1;
      return t;
    },
    { billedCents: 0, paidCents: 0, paidCount: 0 }
  );
  return {
    title: 'Co-op Enrollment Fee and Policies',
    policies: await fees.listPolicies(semesterId),
    setupSection: await fees.getSetupSection(semesterId),
    semesters,
    selectedSemesterId: semesterId,
    semesterLabel: semester ? semester.title : 'All Semesters',
    filterQuery: `?semesterId=${semesterId || ''}`,
    settings,
    rows,
    totals,
    formatCents: payments.formatCents,
    accountingCategories: await listAccountingCategories(),
    error: req.query.error || null,
    notice: req.query.notice || null,
  };
}

router.get('/coop-accounting', requireAdmin, (req, res) => res.redirect(BASE));

router.get('/coop-accounting/enrollment-fees', requireAdmin, async (req, res) => {
  res.render('admin-coop-enrollment-fees', { ...(await pageLocals(req)), printMode: false });
});

router.get('/coop-accounting/enrollment-fees/print', requireAdmin, async (req, res) => {
  res.render('admin-coop-enrollment-fees', { ...(await pageLocals(req)), printMode: true });
});

router.get('/coop-accounting/enrollment-fees/download.pdf', requireAdmin, async (req, res) => {
  const pdf = await renderViewToPdf(req, 'admin-coop-enrollment-fees', { ...(await pageLocals(req)), printMode: true, isFullAdmin: !!res.locals.isFullAdmin });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', 'attachment; filename="coop-enrollment-fees.pdf"');
  res.send(pdf);
});

function back(semesterId, key, message) {
  return `${BASE}?semesterId=${semesterId || ''}&${key}=${encodeURIComponent(message)}`;
}

router.post('/coop-accounting/enrollment-fees/settings', requireAdmin, async (req, res) => {
  const semesterId = parseInt(req.body.semesterId, 10);
  if (!semesterId || !(await db.prepare('SELECT 1 FROM semesters WHERE id = ?').get(semesterId))) return res.redirect(back('', 'error', 'Choose a semester first.'));
  const amountCents = Math.round(parseFloat(req.body.amount) * 100);
  const enabled = req.body.enabled === '1';
  if (enabled && !(amountCents > 0)) return res.redirect(back(semesterId, 'error', 'Enter the fee amount before turning automatic invoices on.'));
  const categories = await listAccountingCategories();
  const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body.dueDate || '') ? req.body.dueDate : '';
  await fees.saveSettings(semesterId, {
    enabled,
    description: req.body.description,
    amountCents: amountCents > 0 ? amountCents : 0,
    dueDate,
    lockUnpaid: req.body.lockUnpaid === '1',
    categoryId: categories.some((c) => c.id === Number(req.body.accountingCategoryId)) ? Number(req.body.accountingCategoryId) : null,
  });
  res.redirect(back(semesterId, 'notice', 'Enrollment fee settings saved.'));
});

// "Check now" - the same check the daily job runs, for this semester.
router.post('/coop-accounting/enrollment-fees/run', requireAdmin, async (req, res) => {
  const semesterId = parseInt(req.body.semesterId, 10);
  if (!semesterId) return res.redirect(back('', 'error', 'Choose a semester first.'));
  const settings = await fees.getSettings(semesterId);
  if (!settings.enabled) return res.redirect(back(semesterId, 'error', 'Turn on automatic invoices for this semester first.'));
  const accountId = (req.portalAccount && req.portalAccount.id) || null;
  const { billed } = await fees.runForSemester(semesterId, { accountId, notify: familyNotifier(accountId) });
  res.redirect(back(semesterId, 'notice', billed ? `Sent ${billed} new invoice${billed === 1 ? '' : 's'}.` : 'Everyone signed up for a class has already been invoiced.'));
});

// Policies families agree to (and sign) with the semester's enrollment
// fee - added, edited or deleted one at a time.
router.post('/coop-accounting/enrollment-fees/policies', requireAdmin, async (req, res) => {
  const semesterId = parseInt(req.body.semesterId, 10);
  if (!semesterId || !(await db.prepare('SELECT 1 FROM semesters WHERE id = ?').get(semesterId))) return res.redirect(back('', 'error', 'Choose a semester first.'));
  const id = await fees.addPolicy(semesterId, { title: req.body.title, description: req.body.description });
  res.redirect(back(semesterId, id ? 'notice' : 'error', id ? 'Policy added.' : 'Enter a policy title.') + '#policies');
});

// Drag-and-drop order (public/js/policy-reorder.js). Registered before
// /policies/:id so "reorder" isn't read as a policy id.
router.post('/coop-accounting/enrollment-fees/policies/reorder', requireAdmin, async (req, res) => {
  const semesterId = parseInt(req.body.semesterId, 10);
  if (!semesterId) return res.status(400).json({ ok: false, error: 'Choose a semester first.' });
  await fees.reorderPolicies(semesterId, req.body.ids);
  res.json({ ok: true });
});

router.post('/coop-accounting/enrollment-fees/policies/:id', requireAdmin, async (req, res) => {
  const policy = await db.prepare('SELECT * FROM coop_enrollment_policies WHERE id = ?').get(parseInt(req.params.id, 10));
  if (!policy) return res.redirect(back('', 'error', 'That policy was not found.'));
  const ok = await fees.updatePolicy(policy.id, { title: req.body.title, description: req.body.description });
  res.redirect(back(policy.semester_id, ok ? 'notice' : 'error', ok ? 'Policy saved.' : 'Enter a policy title.') + '#policies');
});

router.post('/coop-accounting/enrollment-fees/policies/:id/delete', requireAdmin, async (req, res) => {
  const policy = await db.prepare('SELECT * FROM coop_enrollment_policies WHERE id = ?').get(parseInt(req.params.id, 10));
  if (!policy) return res.redirect(back('', 'error', 'That policy was not found.'));
  await fees.deletePolicy(policy.id);
  res.redirect(back(policy.semester_id, 'notice', 'Policy deleted.') + '#policies');
});

// The form's Setup/Cleanup section: its question and options (one per
// line) for this semester.
router.post('/coop-accounting/enrollment-fees/setup-options', requireAdmin, async (req, res) => {
  const semesterId = parseInt(req.body.semesterId, 10);
  if (!semesterId || !(await db.prepare('SELECT 1 FROM semesters WHERE id = ?').get(semesterId))) return res.redirect(back('', 'error', 'Choose a semester first.'));
  await fees.saveSetupSection(semesterId, { question: req.body.question, optionsText: req.body.options });
  res.redirect(back(semesterId, 'notice', 'Setup/Cleanup options saved.') + '#setup-options');
});

// A family's signed policy form, read-only.
router.get('/coop-accounting/enrollment-fees/signed/:semesterId/:memberId', requireAdmin, async (req, res) => {
  const semesterId = parseInt(req.params.semesterId, 10);
  const memberId = parseInt(req.params.memberId, 10);
  const agreement = await fees.getAgreement(semesterId, memberId);
  if (!agreement) return res.redirect(back(semesterId, 'error', 'That family has not signed the policies yet.'));
  const member = await db.prepare('SELECT id, name FROM members WHERE id = ?').get(memberId);
  const semester = await db.prepare('SELECT id, title FROM semesters WHERE id = ?').get(semesterId);
  res.render('admin-coop-enrollment-signed', { title: 'Signed Enrollment Policies', agreement, member, semester, backUrl: `${BASE}?semesterId=${semesterId}` });
});

module.exports = router;
module.exports.familyNotifier = familyNotifier;
