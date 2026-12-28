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
  const signedIn = !!(req.session && req.session.portalAccountId);
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.render('pay-complete', {
    title: outcome === 'success' ? 'Payment Complete' : 'Payment Processing',
    outcome,
    receipt,
    paidAtLabel: receipt && receipt.paidAt ? formatFriendlyTimestamp(receipt.paidAt) : '',
    continueUrl: (function () {
      const dest = next === '/portal' ? '/accounting' : withParam(next, 'payment', outcome === 'success' ? 'success' : 'processing');
      // Signed out (the payment finished in a different browser window):
      // the button signs the payer back in on the way.
      if (signedIn || outcome !== 'success') return dest;
      return '/pay/resume?session_id=' + encodeURIComponent(sessionId) + '&next=' + encodeURIComponent(dest);
    })(),
    accountUrl: signedIn || outcome !== 'success' ? '/accounting' : '/pay/resume?session_id=' + encodeURIComponent(sessionId) + '&next=%2Faccounting',
    continueLabel: next === '/portal' ? 'Back to My Account' : next.startsWith('/store') ? 'Back to the Store' : 'Back to Events',
    signedIn,
    formatCents: payments.formatCents,
  });
});

// A real report: "when i clicked go back to account it redirected me to
// the log in page. It should go back to the member account." A phone can
// finish a payment in a separate browser window that doesn't share the
// app's login. The Payment Complete page's button then signs the payer
// back in - once, only within 30 minutes of paying, only the account that
// paid, and never an admin account (those just log in as usual).
const RESUME_MINUTES = 30;
const ADMIN_ROLE_KEYS = ['main_admin', 'coop_admin'];

function minutesSince(text) {
  const t = Date.parse(String(text || '').replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(text || '')) ? '' : 'Z'));
  return Number.isFinite(t) ? (Date.now() - t) / 60000 : Infinity;
}

router.get('/resume', async (req, res) => {
  const sessionId = String(req.query.session_id || '');
  const next = req.query.next ? safeNext(req.query.next) : '/accounting';
  const dest = next === '/portal' ? '/accounting' : next;
  const already = req.session && req.session.portalAccountId;
  const row = sessionId ? await db.prepare("SELECT * FROM stripe_checkouts WHERE session_id = ? AND status = 'completed'").get(sessionId) : null;
  if (already && row && already === row.account_id) return res.redirect(dest);
  const toLogin = () => res.redirect('/login?next=' + encodeURIComponent(dest));
  if (!row || !row.account_id || row.resume_used_at || minutesSince(row.completed_at) > RESUME_MINUTES) return toLogin();
  const account = await db.prepare('SELECT id, status FROM member_accounts WHERE id = ?').get(row.account_id);
  if (!account || account.status === 'pending' || account.status === 'denied') return toLogin();
  const admin = await db
    .prepare('SELECT 1 FROM member_account_roles mar JOIN roles r ON r.id = mar.role_id WHERE mar.member_account_id = ? AND r.key = ANY(?) LIMIT 1')
    .get(account.id, ADMIN_ROLE_KEYS);
  if (admin) return toLogin();
  const claimed = await db.prepare('UPDATE stripe_checkouts SET resume_used_at = now_text() WHERE id = ? AND resume_used_at IS NULL RETURNING id').get(row.id);
  if (!claimed) return toLogin();
  await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
  req.session.portalAccountId = account.id;
  req.session.portalSessionVersion = Number(account.session_version) || 0;
  await new Promise((resolve) => req.session.save(() => resolve()));
  res.redirect(dest);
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
  // Not embedded (no publishable key): this page still shows what's
  // being paid and the credit box, then a button on to Stripe's page.
  const embedded = !!(session.client_secret && stripe.publishableKey());
  if (session.status === 'expired' || (!embedded && !session.url)) return res.redirect(cancelUrl);
  const items = JSON.parse(row.charges_json || '[]');
  // A real request: "If members have a credit on their account, when they
  // pay for anything it will show the credit and a check box asking would
  // you like to apply this credit."
  const availableCreditCents = row.member_id ? await payments.creditForMember(row.member_id, row.id) : 0;
  const descs = items.length ? await db.prepare('SELECT id, description FROM payment_charges WHERE id = ANY(?)').all(items.map((i) => i.id)) : [];
  const byId = new Map(descs.map((d) => [d.id, d.description]));
  // Held tickets/orders keep their 10-minute pay-by countdown here, now
  // that event Register comes straight to this page.
  const holds = items.length ? await db.prepare('SELECT hold_until FROM payment_charges WHERE id = ANY(?) AND hold_until IS NOT NULL').all(items.map((i) => i.id)) : [];
  const holdUntil = holds.map((h) => h.hold_until).sort()[0] || null;
  // "When timer is up it ... takes them back to the event calendar."
  // Store: back to the Store's main page, the same way.
  const expiredUrl = holdUntil
    ? cancelUrl
      .replace(/([?&]next=)%2Fevents%2F\d+(?=&|$)/, '$1' + encodeURIComponent('/events?view=calendar'))
      .replace(/([?&]next=)%2Fstore%2Fcart(?=&|$)/, '$1' + encodeURIComponent('/store'))
    : cancelUrl;
  res.render('pay-checkout', {
    holdUntil,
    expiredUrl,
    title: 'Secure Payment',
    lines: items.map((i) => ({ label: byId.get(i.id) || 'Payment', cents: i.cents + (i.credit || 0) })),
    creditCents: row.credit_cents || 0,
    availableCreditCents,
    subtotalCents: items.reduce((sum, i) => sum + i.cents + (i.credit || 0), 0),
    checkoutId: row.id,
    hostedUrl: embedded ? null : session.url,
    paymentNotice: req.query.credit === 'error' ? 'Your credit could not be applied right now. Please try again.' : null,
    feeCents: row.fee_cents || 0,
    totalCents: (row.amount_cents || 0) + (row.fee_cents || 0),
    formatCents: payments.formatCents,
    publishableKey: embedded ? stripe.publishableKey() : '',
    clientSecret: embedded ? session.client_secret : '',
    cancelUrl,
  });
});


// The "Apply my credit" box on the payment page (ticked or unticked).
router.post('/checkout/:id/credit', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = await db.prepare('SELECT * FROM stripe_checkouts WHERE id = ? AND account_id = ?').get(id, req.portalAccount.id);
  if (!row) return res.redirect('/accounting');
  const returnUrl = () => String(row.return_url || '').replace('{CHECKOUT_SESSION_ID}', encodeURIComponent(row.session_id || ''));
  try {
    const result = await onlinePayments.applyCreditToCheckout(id, req.portalAccount.id, req.body.applyCredit === '1');
    if (result.status === 'paid' || result.status === 'closed') return res.redirect(returnUrl() || '/accounting');
  } catch (err) {
    console.error('Applying account credit failed:', err.message);
    return res.redirect(`/pay/checkout/${id}?credit=error`);
  }
  res.redirect(`/pay/checkout/${id}`);
});

// Backed out on Stripe's page: release the held ticket/order.
router.get('/cancel', async (req, res) => {
  const next = safeNext(req.query.next);
  const family = await familyForAccount(req.portalAccount.id);
  const result = await onlinePayments.cancelHeldCheckout(parseInt(req.query.checkout, 10), family.map((m) => m.id));
  res.redirect(withParam(next, 'payment', result.paid ? 'success' : 'cancelled'));
});

module.exports = router;
