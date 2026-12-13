// Member-facing Accounting (Community & Commerce track, item 9), mounted
// at /accounting (server.js). Would naturally live as a tab inside the
// Parent Portal, but routes/parent-portal.js and views/parent-*.ejs are
// on Track A's hard-boundary list - a sibling top-level page instead,
// same reasoning as Member Directory/Forums/Custom Forms. Open to any
// signed-in portal account, not just parents, since a student or any
// other role's family could carry a charge too (an event registration
// fee, a store order).
const express = require('express');
const router = express.Router();
const db = require('../db');
const { requirePortalAuth, blockTeacherOnlyAccounts, requireAnyPortalPermission } = require('../middleware/portalAuth');
const { memberForAccount } = require('../utils/portalAuth');
const { primaryParentForBilling } = require('../utils/members');
const payments = require('../utils/payments');
const { renderViewToPdf, publicOrigin } = require('../utils/pdfRender');
const onlinePayments = require('../utils/onlinePayments');
const stripe = require('../utils/stripe');
const enrollmentFees = require('../utils/coopEnrollmentFees');

function sendPdf(res, filename, pdfBuffer) {
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(pdfBuffer);
}

router.use(requirePortalAuth);
// A real request: "Teacher portal... remove ... accounting..." - see
// blockTeacherOnlyAccounts' own comment.
router.use(blockTeacherOnlyAccounts);
// A real request: "permission to view each of these pages and
// subpages... unchecking removes the permission and the page
// disappears." Only Parent Portal lists Accounting as its own nav
// entry today - see routes/directory.js's identical comment.
router.use(requireAnyPortalPermission([{ role: 'parent', key: 'view_parent_accounting' }]));

// A real request: "this will be the same account view on parent portal
// too" - same Invoices/Payments/Adjustments tables and year filter as
// the Main Admin Account page (utils/payments.js's own
// accountOverviewForMember), just read-only and always scoped to this
// account's own family. Only the family's primaryParentForBilling ever
// carries a real charge now ("only primary parent is billed... for the
// entire family"), so there's exactly one account to show here, not one
// per family member.
// A real request: "total for payments, invoices and adjustments should
// be bottom right of each of those sections" - summed over exactly the
// rows shown (already narrowed to the picked yearFilter).
function sumCents(rows, field) {
  return rows.reduce((sum, r) => sum + Math.abs(r[field]), 0);
}

router.get('/', async (req, res) => {
  const self = await memberForAccount(req.portalAccount.id);
  const member = self ? await db.prepare('SELECT * FROM members WHERE id = ?').get(await primaryParentForBilling(self.id)) : null;
  const overview = member ? await payments.accountOverviewForMember(member.id, req.query.year || 'current') : null;
  // Pay Now (utils/onlinePayments.js): the family's open charges, each
  // for what's still owed, when online payments are on.
  const onlineEnabled = member ? await onlinePayments.isEnabled() : false;
  // Enrollment fee invoices whose policies still need signing: signing
  // and paying happen together on the policy form, so they're left out
  // of Pay Online here.
  const needsSignature = member ? await enrollmentFees.chargesNeedingSignature(member.id) : [];
  const unsignedIds = new Set(needsSignature.map((c) => c.id));
  res.render('accounting-home', {
    needsSignature,
    policiesSigned: req.query.policies === 'signed',
    title: 'Accounting',
    locked: req.query.locked === '1',
    // Locked by an overdue Auto-Lock invoice (utils/payments.js) rather
    // than by an admin: the message says paying it unlocks them.
    lockedForBalance: !!(member && member.parked && req.portalAccount.status === 'suspended'),
    onlineEnabled,
    payableCharges: onlineEnabled ? (await onlinePayments.payableCharges(member.id)).filter((c) => !unsignedIds.has(c.id)) : [],
    cardFee: stripe.feeConfig(),
    paymentNotice: req.query.payment === 'success' ? 'success' : req.query.payment === 'cancelled' ? 'cancelled' : req.query.payment === 'processing' ? 'processing' : null,
    paymentError: req.query.payError || null,
    member,
    ...(overview || {}),
    invoicesTotalCents: overview ? sumCents(overview.invoices, 'amount_cents') : 0,
    paymentsTotalCents: overview ? sumCents(overview.paymentRows, 'amount_cents') : 0,
    adjustmentsTotalCents: overview ? sumCents(overview.refundRows, 'amount_cents') + sumCents(overview.cancelledCharges, 'amount_cents') : 0,
    formatCents: payments.formatCents,
  });
});

// A real request: "Build the connection" (Stripe). Pay Now sends the
// family to Stripe's own secure Checkout page for the charges they
// picked plus the card fee; no card details ever touch this site.
router.post('/pay', async (req, res) => {
  const self = await memberForAccount(req.portalAccount.id);
  const memberId = self ? await primaryParentForBilling(self.id) : null;
  if (!memberId) return res.redirect('/accounting');
  const unsignedIds = new Set((await enrollmentFees.chargesNeedingSignature(memberId)).map((c) => c.id));
  try {
    const result = await onlinePayments.startCheckout({
      memberId,
      accountId: req.portalAccount.id,
      chargeIds: [].concat(req.body.chargeIds || []).filter((id) => !unsignedIds.has(Number(id))),
      amounts: Object.fromEntries(Object.entries(req.body).filter(([k]) => /^amount_\d+$/.test(k)).map(([k, v]) => [k.slice(7), v])),
      email: req.portalAccount.email,
      baseUrl: publicOrigin(req),
    });
    if (result.error) return res.redirect('/accounting?payError=' + encodeURIComponent(result.error));
    res.redirect(303, result.url);
  } catch (err) {
    console.error('Stripe checkout failed:', err.message);
    res.redirect('/accounting?payError=' + encodeURIComponent('Online payment is not available right now. Please try again later.'));
  }
});

// A real request: "Member will need to check off each policy which will
// show their initials, and sign and date at the bottom with selected
// signature drop down, they must then also pay to submit the entire
// form." The Co-op Enrollment Fee and Policies form for one enrollment
// fee invoice (utils/coopEnrollmentFees.js).
async function policyFormLocals(req, memberId, chargeId) {
  const form = await enrollmentFees.formForCharge(chargeId, memberId);
  if (!form) return null;
  const self = await memberForAccount(req.portalAccount.id);
  const signerName = (self && self.name) || '';
  const onlineEnabled = await onlinePayments.isEnabled();
  const owed = (await onlinePayments.payableCharges(memberId)).find((c) => c.id === form.charge.id);
  return {
    title: 'Co-op Enrollment Fee and Policies',
    ...form,
    signerName,
    initials: enrollmentFees.initialsFor(signerName),
    signatureStyles: enrollmentFees.SIGNATURE_STYLES,
    today: new Date().toISOString().slice(0, 10),
    onlineEnabled,
    owedCents: owed ? owed.owedCents : 0,
    cardFee: stripe.feeConfig(),
    formatCents: payments.formatCents,
    error: req.query.error || null,
  };
}

router.get('/enrollment-policies/:chargeId', async (req, res) => {
  const self = await memberForAccount(req.portalAccount.id);
  const memberId = self ? await primaryParentForBilling(self.id) : null;
  const locals = memberId ? await policyFormLocals(req, memberId, parseInt(req.params.chargeId, 10)) : null;
  if (!locals) return res.redirect('/accounting');
  res.render('accounting-enrollment-policies', locals);
});

router.post('/enrollment-policies/:chargeId', async (req, res) => {
  const chargeId = parseInt(req.params.chargeId, 10);
  const self = await memberForAccount(req.portalAccount.id);
  const memberId = self ? await primaryParentForBilling(self.id) : null;
  if (!memberId) return res.redirect('/accounting');
  const back = (msg) => `/accounting/enrollment-policies/${chargeId}?error=${encodeURIComponent(msg)}`;
  const signed = await enrollmentFees.signAgreement({
    chargeId,
    memberId,
    accountId: req.portalAccount.id,
    signerName: self.name,
    checkedPolicyIds: req.body.policyIds,
    signatureName: req.body.signatureName,
    signatureStyleKey: req.body.signatureStyle,
    signedDate: req.body.signedDate,
  });
  if (signed.error) return res.redirect(back(signed.error));
  // Paying submits the form: straight on to Stripe when online payments
  // are on and something is still owed.
  if (await onlinePayments.isEnabled()) {
    try {
      const result = await onlinePayments.startCheckout({ memberId, accountId: req.portalAccount.id, chargeIds: [chargeId], email: req.portalAccount.email, baseUrl: publicOrigin(req) });
      if (result.url) return res.redirect(303, result.url);
    } catch (err) {
      console.error('Stripe checkout failed:', err.message);
      return res.redirect('/accounting?policies=signed&payError=' + encodeURIComponent('Online payment is not available right now. Please try again later.'));
    }
  }
  res.redirect('/accounting?policies=signed');
});

// Stripe sends the family back here after paying. The webhook normally
// records the payment first; this records it too if the webhook hasn't
// arrived yet (each Checkout is only ever recorded once).
router.get('/pay/return', async (req, res) => {
  try {
    const result = await onlinePayments.completeBySessionId(String(req.query.session_id || ''));
    return res.redirect('/accounting?payment=' + (result.recorded || result.reason === 'already_recorded' ? 'success' : 'processing'));
  } catch (err) {
    console.error('Stripe return check failed:', err.message);
    return res.redirect('/accounting?payment=processing');
  }
});

// Dedicated print-preview route for the Print button above - same
// filtered data as the live page, read-only, same pattern as every
// other print button in this app (see views/admin-rosters-print.ejs's
// own route).
router.get('/print', async (req, res) => {
  const self = await memberForAccount(req.portalAccount.id);
  const member = self ? await db.prepare('SELECT * FROM members WHERE id = ?').get(await primaryParentForBilling(self.id)) : null;
  const overview = member ? await payments.accountOverviewForMember(member.id, req.query.year || 'current') : null;
  res.render('accounting-home-print', {
    title: 'Accounting Print Preview',
    member,
    ...(overview || {}),
    invoicesTotalCents: overview ? sumCents(overview.invoices, 'amount_cents') : 0,
    paymentsTotalCents: overview ? sumCents(overview.paymentRows, 'amount_cents') : 0,
    adjustmentsTotalCents: overview ? sumCents(overview.refundRows, 'amount_cents') + sumCents(overview.cancelledCharges, 'amount_cents') : 0,
    formatCents: payments.formatCents,
  });
});

// A real request: "the download should be a pdf of exactly how it
// would also look when printing" - a PDF built from the exact same
// -print.ejs view the Print button above opens. sharedPortalTitle is
// passed explicitly since renderViewToPdf renders through
// req.app.render(), which never sees this request's own res.locals
// (where loadPortalSession normally puts it).
router.get('/download.pdf', async (req, res) => {
  const self = await memberForAccount(req.portalAccount.id);
  const member = self ? await db.prepare('SELECT * FROM members WHERE id = ?').get(await primaryParentForBilling(self.id)) : null;
  const overview = member ? await payments.accountOverviewForMember(member.id, req.query.year || 'current') : null;
  const pdf = await renderViewToPdf(req, 'accounting-home-print', {
    title: 'Accounting Print Preview',
    member,
    ...(overview || {}),
    invoicesTotalCents: overview ? sumCents(overview.invoices, 'amount_cents') : 0,
    paymentsTotalCents: overview ? sumCents(overview.paymentRows, 'amount_cents') : 0,
    adjustmentsTotalCents: overview ? sumCents(overview.refundRows, 'amount_cents') + sumCents(overview.cancelledCharges, 'amount_cents') : 0,
    formatCents: payments.formatCents,
    sharedPortalTitle: res.locals.sharedPortalTitle,
  });
  sendPdf(res, 'accounting-statement.pdf', pdf);
});

module.exports = router;
