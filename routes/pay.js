// Where Stripe sends a family back after paying for a held ticket or
// store cart (a real request: "Event calendar charges are immediate in
// order to book their ticket. Store charges are immediate and added to a
// cart for final purchases."). Mounted at /pay (server.js), signed-in
// accounts only - kept apart from /accounting so a family member who
// can book an event or shop but can't open Accounting still gets back.
const express = require('express');
const router = express.Router();
const { requirePortalAuth } = require('../middleware/portalAuth');
const { familyForAccount } = require('../utils/portalAuth');
const onlinePayments = require('../utils/onlinePayments');
const stripe = require('../utils/stripe');
const db = require('../db');
const payments = require('../utils/payments');

// A real request: "When completing payment it went to [the login]
// screen. It should go to a payment confirmation screen. All payments
// across the entire site should go to the payment complete screen."
// Stripe sends every checkout here. Open without signing in - a phone
// browser can come back from the payment without its login - because
// the Stripe session id in the link is the proof: it is unguessable and
// only ever handed to the person who paid. Records the payment if the
// webhook hasn't yet (which also emails the family their paid invoice).
router.get('/complete', async (req, res) => {
  const sessionId = String(req.query.session_id || '');
  const next = safeNext(req.query.next);
  let outcome = 'processing';
  try {
    const result = await onlinePayments.completeBySessionId(sessionId);
    if (result.recorded || result.reason === 'already_recorded') outcome = 'success';
  } catch (err) {
    console.error('Stripe return check failed:', err.message);
  }
  const receipt = await onlinePayments.receiptForSession(sessionId).catch(() => null);
  if (!receipt) outcome = 'unknown';
  else if (receipt.status === 'completed') outcome = 'success';
  const { formatFriendlyTimestamp } = require('../utils/dates');
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.render('pay-complete', {
    title: outcome === 'success' ? 'Payment Complete' : 'Payment Processing',
    outcome,
    receipt,
    paidAtLabel: receipt && receipt.paidAt ? formatFriendlyTimestamp(receipt.paidAt) : '',
    continueUrl: next === '/portal' ? '/accounting' : withParam(next, 'payment', outcome === 'success' ? 'success' : 'processing'),
    continueLabel: next === '/portal' ? 'Back to My Account' : next.startsWith('/store') ? 'Back to the Store' : 'Back to Events',
    signedIn: !!(req.session && req.session.portalAccountId),
    formatCents: payments.formatCents,
  });
});

// Older event/store checkouts were sent back here.
router.get('/return', (req, res) => {
  res.redirect('/pay/complete?session_id=' + encodeURIComponent(String(req.query.session_id || '')) + '&next=' + encodeURIComponent(safeNext(req.query.next)));
});

router.use(requirePortalAuth);

// Only ever a local event/store path on this site - never an open redirect.
function safeNext(value) {
  const v = String(value || '');
  return /^\/(events|store)(\/|\?|$)/.test(v) && !v.startsWith('//') ? v : '/portal';
}

function withParam(path, key, value) {
  return path + (path.includes('?') ? '&' : '?') + key + '=' + encodeURIComponent(value);
}

// A real request: "I don't want members to go to the stripe site to pay.
// I want it fully built into the site and stay in my site." The payment
// page for every online payment (Accounting, enrollment fee, event
// tickets, store): what's being paid, then Stripe's secure card form
// embedded right here. Only the account that started it can open it.
router.get('/checkout/:id', async (req, res) => {
  const row = await db.prepare('SELECT * FROM stripe_checkouts WHERE id = ? AND account_id = ?').get(parseInt(req.params.id, 10), req.portalAccount.id);
  if (!row || !row.session_id) return res.redirect('/accounting');
  const cancelUrl = row.cancel_url || '/accounting?payment=cancelled';
  const returnUrl = String(row.return_url || '/accounting/pay/return?session_id={CHECKOUT_SESSION_ID}').replace('{CHECKOUT_SESSION_ID}', encodeURIComponent(row.session_id));
  if (row.status !== 'pending') return res.redirect(returnUrl);
  let session;
  try {
    session = await stripe.retrieveCheckoutSession(row.session_id);
  } catch (err) {
    console.error('Stripe checkout lookup failed:', err.message);
    return res.redirect(cancelUrl);
  }
  if (session.status === 'complete') return res.redirect(returnUrl);
  if (session.status === 'expired' || !session.client_secret || !stripe.publishableKey()) return res.redirect(cancelUrl);
  const items = JSON.parse(row.charges_json || '[]');
  const descs = items.length ? await db.prepare('SELECT id, description FROM payment_charges WHERE id = ANY(?)').all(items.map((i) => i.id)) : [];
  const byId = new Map(descs.map((d) => [d.id, d.description]));
  res.render('pay-checkout', {
    title: 'Secure Payment',
    lines: items.map((i) => ({ label: byId.get(i.id) || 'Payment', cents: i.cents })),
    feeCents: row.fee_cents || 0,
    totalCents: (row.amount_cents || 0) + (row.fee_cents || 0),
    formatCents: payments.formatCents,
    publishableKey: stripe.publishableKey(),
    clientSecret: session.client_secret,
    cancelUrl,
  });
});


// Backed out on Stripe's page: release the held ticket/order.
router.get('/cancel', async (req, res) => {
  const next = safeNext(req.query.next);
  const family = await familyForAccount(req.portalAccount.id);
  const result = await onlinePayments.cancelHeldCheckout(parseInt(req.query.checkout, 10), family.map((m) => m.id));
  res.redirect(withParam(next, 'payment', result.paid ? 'success' : 'cancelled'));
});

module.exports = router;
