// Online payments - Pay Now on the parent Accounting page through Stripe
// Checkout (utils/stripe.js). A family picks open charges, pays them in
// full plus the card fee (a real request: "Members will pay the card
// fees"), and when Stripe confirms the payment each charge gets a
// method 'stripe' payment row through utils/payments.js's recordPayment,
// so its status, balance and receipts update exactly like a payment an
// admin records. Refunds to the card go back through Stripe the same way.
const db = require('../db');
const stripe = require('./stripe');
const payments = require('./payments');
const { appSetting, setAppSetting } = require('./appSettings');

const ENABLED_KEY = 'online_payments_enabled';

// On by default once Stripe keys are set; Main Admin can switch it off.
async function isEnabled() {
  if (!stripe.isConfigured()) return false;
  return (await appSetting(ENABLED_KEY, '0')) === '1';
}

async function setEnabled(on) {
  await setAppSetting(ENABLED_KEY, on ? '1' : '0');
}

// What's still owed on a charge (discounts/credits lower it, payments and
// refunds move cash) - 0 for anything paid, cancelled or refunded.
async function amountOwed(charge) {
  if (!charge || !['pending', 'partially_refunded'].includes(charge.status)) return 0;
  const owed = (await payments.effectiveChargeAmount(charge)) - (await payments.netCashForCharge(charge.id));
  return Math.max(0, owed);
}

async function payableCharges(memberId) {
  const rows = await db.prepare("SELECT * FROM payment_charges WHERE member_id = ? AND status IN ('pending', 'partially_refunded') ORDER BY created_at, id").all(memberId);
  const out = [];
  for (const c of rows) {
    const owed = await amountOwed(c);
    if (owed > 0) out.push({ ...c, owedCents: owed });
  }
  return out;
}

// Starts a Stripe Checkout for the chosen charges (only this member's
// own, each for exactly what's still owed). Returns { url } to send the
// family to, or { error }.
// successPath/cancelPath (optional) send the family back somewhere other
// than Accounting - an event page or the store. held: true (booking a
// ticket / checking out the cart) makes the Stripe page expire after
// HOLD_CHECKOUT_MINUTES, so it can never be paid after the hold is gone.
// amounts (optional, Accounting's Pay Online): { chargeId: dollars } to
// pay only part of a charge now and the rest later - never more than
// what's owed, never less than 50 cents (Stripe's minimum).
// What a family sees when Stripe turns a payment down before it starts.
// In test mode Stripe's own reason is added, so whoever is testing can
// see what to fix; in live mode members only get the plain message.
function checkoutErrorMessage(err, base = 'Online payment is not available right now. Please try again later.') {
  return stripe.mode() === 'test' && err && err.message ? `${base} (Test mode - Stripe said: ${err.message})` : base;
}

async function startCheckout({ memberId, accountId, chargeIds, email, baseUrl, successPath, cancelPath, held, amounts }) {
  if (!(await isEnabled())) return { error: 'Online payments are not turned on.' };
  const wanted = new Set((Array.isArray(chargeIds) ? chargeIds : [chargeIds]).map(Number).filter(Boolean));
  const charges = (await payableCharges(memberId)).filter((c) => wanted.has(c.id));
  if (!charges.length) return { error: 'Choose at least one charge to pay.' };
  if (amounts) {
    for (const c of charges) {
      const raw = amounts[String(c.id)];
      if (raw === undefined || raw === '') continue;
      const cents = Math.round(parseFloat(raw) * 100);
      if (!Number.isFinite(cents) || cents < 50) return { error: `Enter at least $0.50 for "${c.description}".` };
      if (cents > c.owedCents) return { error: `"${c.description}" only has ${payments.formatCents(c.owedCents)} left to pay.` };
      c.owedCents = cents;
    }
  }
  const amount = charges.reduce((s, c) => s + c.owedCents, 0);
  const fee = stripe.cardFeeCents(amount);
  const expiresAt = held ? Math.floor(Date.now() / 1000) + HOLD_CHECKOUT_MINUTES * 60 : null;
  const row = await db
    .prepare('INSERT INTO stripe_checkouts (account_id, member_id, charges_json, amount_cents, fee_cents, customer_email, expires_at_unix) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .get(accountId || null, memberId, JSON.stringify(charges.map((c) => ({ id: c.id, cents: c.owedCents }))), amount, fee, email || null, expiresAt);
  // A real request: "All payments across the entire site should go to the
  // payment complete screen." Every checkout (Accounting, enrollment fee,
  // event tickets, store) returns to /pay/complete (routes/pay.js).
  const returnUrl = `${baseUrl}/pay/complete?session_id={CHECKOUT_SESSION_ID}${successPath ? `&next=${encodeURIComponent(successPath)}` : ''}`;
  const cancelUrl = cancelPath ? `/pay/cancel?checkout=${row.id}&next=${encodeURIComponent(cancelPath)}` : '/accounting?payment=cancelled';
  await db.prepare('UPDATE stripe_checkouts SET return_url = ?, cancel_url = ? WHERE id = ?').run(returnUrl, cancelUrl, row.id);
  const session = await createSessionFor({ ...row, account_id: accountId || null, member_id: memberId, return_url: returnUrl, cancel_url: cancelUrl, customer_email: email || null, expires_at_unix: expiresAt }, charges.map((c) => ({ id: c.id, cents: c.owedCents, label: c.description })), fee, `checkout-${row.id}`, baseUrl);
  // A family with credit on their account always comes to this site's own
  // payment page first, where they can tick "apply my credit".
  const hasCredit = (await payments.creditForMember(memberId, row.id)) > 0;
  return { url: stripe.embeddedEnabled() || hasCredit ? `/pay/checkout/${row.id}` : session.url, checkoutId: row.id };
}

// The Stripe page for a checkout row: one line per charge for the cash
// part (cents), plus the card fee. Saves the new session id on the row.
// A real request: "I don't want members to go to the stripe site to
// pay. I want it fully built into the site and stay in my site." With a
// publishable key set, Checkout is embedded in this site's own
// /pay/checkout/:id page (Stripe's secure card form in a frame - card
// details still never touch this server); without one it falls back to
// Stripe's hosted page.
async function createSessionFor(row, lines, fee, idempotencyKey, baseUrl) {
  const embedded = stripe.embeddedEnabled();
  const lineItems = lines
    .filter((l) => l.cents > 0)
    .map((l) => ({ quantity: 1, price_data: { currency: 'usd', unit_amount: l.cents, product_data: { name: l.label || 'Payment' } } }));
  if (fee > 0) lineItems.push({ quantity: 1, price_data: { currency: 'usd', unit_amount: fee, product_data: { name: 'Card processing fee' } } });
  const origin = baseUrl || String(row.return_url || '').replace(/\/pay\/complete.*$/, '');
  const session = await stripe.createCheckoutSession(
    {
      mode: 'payment',
      ...(embedded ? { ui_mode: 'embedded_page', return_url: row.return_url } : { success_url: row.return_url, cancel_url: `${origin}${row.cancel_url}` }),
      line_items: lineItems,
      customer_email: row.customer_email || undefined,
      client_reference_id: String(row.id),
      metadata: { checkout_id: String(row.id), member_id: String(row.member_id) },
      payment_intent_data: { metadata: { checkout_id: String(row.id) } },
      expires_at: row.expires_at_unix ? Number(row.expires_at_unix) : undefined,
    },
    idempotencyKey
  );
  await db.prepare('UPDATE stripe_checkouts SET session_id = ? WHERE id = ?').run(session.id, row.id);
  return session;
}

// A real request: "If members have a credit on their account, when they
// pay for anything it will show the credit and a check box asking would
// you like to apply this credit. It will apply the credit to the balance
// and show what they will be charged now. When payment goes through it
// will only charge the discounted amount." Ticking (apply) or unticking
// the box on /pay/checkout/:id: the open Stripe page is closed and a new
// one made for only what's left to pay (card fee on that part only). If
// the credit covers everything, it's paid right here with no card.
// Returns { status: 'updated' | 'paid' | 'unchanged' | 'closed' }.
async function applyCreditToCheckout(checkoutId, accountId, apply) {
  const row = await db.prepare("SELECT * FROM stripe_checkouts WHERE id = ? AND account_id = ? AND status = 'pending'").get(checkoutId, accountId);
  if (!row) return { status: 'closed' };
  const items = JSON.parse(row.charges_json || '[]').map((i) => ({ id: i.id, full: i.cents + (i.credit || 0) }));
  const total = items.reduce((s, i) => s + i.full, 0);
  let use = 0;
  if (apply) {
    use = Math.min(await payments.creditForMember(row.member_id, row.id), total);
    // Stripe won't take a card payment under 50 cents: leave at least
    // that much to pay by card (or use the credit for all of it).
    if (use < total && total - use < 50) use = Math.max(0, total - 50);
  }
  if (use === (row.credit_cents || 0)) return { status: 'unchanged' };
  let left = use;
  const next = items.map((i) => {
    const credit = Math.min(left, i.full);
    left -= credit;
    return credit ? { id: i.id, cents: i.full - credit, credit } : { id: i.id, cents: i.full };
  });
  const cash = total - use;
  const fee = cash > 0 ? stripe.cardFeeCents(cash) : 0;
  // Close the page they were about to pay on first, so it can't be paid too.
  if (row.session_id) {
    try {
      await stripe.expireCheckoutSession(row.session_id);
    } catch (err) {
      const session = await stripe.retrieveCheckoutSession(row.session_id).catch(() => null);
      if (session && session.status === 'complete') {
        await completeCheckoutSession(session);
        return { status: 'closed' };
      }
      if (!session || session.status !== 'expired') throw err;
    }
  }
  const updated = await db
    .prepare("UPDATE stripe_checkouts SET charges_json = ?, amount_cents = ?, fee_cents = ?, credit_cents = ? WHERE id = ? AND status = 'pending' RETURNING *")
    .get(JSON.stringify(next), cash, fee, use, row.id);
  if (!updated) return { status: 'closed' };
  if (cash === 0) {
    const claimed = await claimAndRecordCheckout(
      (tx) => tx.prepare("UPDATE stripe_checkouts SET status = 'completed', completed_at = now_text() WHERE id = ? AND status = 'pending' RETURNING *").get(row.id),
      null
    );
    if (!claimed) return { status: 'closed' };
    await afterCheckoutRecorded(claimed);
    return { status: 'paid' };
  }
  const descs = await db.prepare('SELECT id, description FROM payment_charges WHERE id = ANY(?)').all(next.map((i) => i.id));
  const byId = new Map(descs.map((d) => [d.id, d.description]));
  await createSessionFor(updated, next.map((i) => ({ ...i, label: byId.get(i.id) })), fee, `checkout-${row.id}-credit-${use}-${Date.now()}`);
  return { status: 'updated' };
}

// Records a paid Checkout exactly once: the first caller to flip its row
// from 'pending' to 'completed' records a 'stripe' payment for each
// charge it covered. Safe to call from both the webhook and the return
// page, in either order, any number of times.
async function completeCheckoutSession(session) {
  if (session && session.status === 'complete' && session.payment_status === 'unpaid') {
    // A bank payment still clearing: keep any held ticket/order booked
    // while it does (async_payment_succeeded records it; _failed releases).
    const pendingRow = await db.prepare('SELECT charges_json FROM stripe_checkouts WHERE session_id = ?').get(session.id);
    if (pendingRow) {
      const until = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
      for (const it of JSON.parse(pendingRow.charges_json)) {
        await db.prepare('UPDATE payment_charges SET hold_until = ? WHERE id = ? AND hold_until IS NOT NULL').run(until, it.id);
      }
    }
  }
  if (!session || session.payment_status !== 'paid') return { recorded: false, reason: 'not_paid' };
  const checkoutId = parseInt((session.metadata && session.metadata.checkout_id) || session.client_reference_id, 10);
  // Not one of this site's checkouts (e.g. Stripe's "Send test event"):
  // acknowledge it rather than erroring, so Stripe doesn't keep retrying.
  if (!checkoutId) return { recorded: false, reason: 'unknown_checkout' };
  const claimed = await claimAndRecordCheckout(
    (tx) => tx
      .prepare("UPDATE stripe_checkouts SET status = 'completed', completed_at = now_text(), payment_intent = ?, session_id = COALESCE(session_id, ?) WHERE id = ? AND status = 'pending' RETURNING *")
      .get(session.payment_intent || null, session.id, checkoutId),
    session.payment_intent || null
  );
  if (!claimed) return { recorded: false, reason: 'already_recorded' };
  const items = await afterCheckoutRecorded(claimed);
  return { recorded: true, chargeIds: items.map((i) => i.id), amountCents: claimed.amount_cents };
}

// Everything a paid checkout records, once (DB-009, all or nothing): the
// checkout is marked completed together with every money row it creates -
// account credit applied (a 'credit' adjustment on each charge and the
// matching use of the account's credit) and the card payment for the
// rest - in ONE transaction. If anything fails, none of it is saved and
// the checkout stays pending, so Stripe's retry (or the family's return
// to the Payment Complete page) records it cleanly later. `claim` runs
// the claiming UPDATE on the transaction and returns the claimed row.
async function claimAndRecordCheckout(claim, paymentIntent) {
  return db.withTransaction(async (tx) => {
    const claimed = await claim(tx);
    if (!claimed) return null;
    for (const it of JSON.parse(claimed.charges_json)) {
      if (it.credit > 0) {
        await tx
          .prepare("INSERT INTO payment_payments (charge_id, amount_cents, method, recorded_by_account_id, note, adjustment_type) VALUES (?, ?, 'manual', ?, 'Account credit applied at payment', 'credit')")
          .run(it.id, -it.credit, claimed.account_id);
        await tx
          .prepare("INSERT INTO account_credits (member_id, amount_cents, note, charge_id, checkout_id, recorded_by_account_id) VALUES (?, ?, 'Applied at payment', ?, ?, ?)")
          .run(claimed.member_id, -it.credit, it.id, claimed.id, claimed.account_id || null);
      }
      if (!(it.cents > 0)) continue;
      const note = `Paid online by card (Stripe)${claimed.fee_cents ? ` - card fee ${payments.formatCents(claimed.fee_cents)} paid by family` : ''}`;
      await tx
        .prepare("INSERT INTO payment_payments (charge_id, amount_cents, method, recorded_by_account_id, note, adjustment_type, stripe_payment_intent) VALUES (?, ?, 'stripe', ?, ?, NULL, ?)")
        .run(it.id, it.cents, claimed.account_id, note, paymentIntent);
    }
    return claimed;
  });
}

// After the money is saved: each invoice's status (worked out from the
// saved payments, so safe to redo), holds, ticket confirmations, emails.
async function afterCheckoutRecorded(claimed) {
  const items = JSON.parse(claimed.charges_json);
  for (const it of items) {
    try {
      await payments.recalculateStatus(it.id);
    } catch (err) {
      require('./logger').logError(`Invoice status update after payment (charge ${it.id})`, err);
    }
  }
  await clearHolds(items.map((i) => i.id));
  await confirmPaidEventTickets(items.map((i) => i.id), claimed.account_id);
  await emailAdminsOnlinePayment(claimed, items);
  await emailFamilyPaidInvoice(claimed);
  return items;
}

// A real request: "When signing for an event, they should receive an
// email confirmation." A ticket that has to be paid online sends the
// family to Stripe before routes/events.js's own confirmation runs, so
// the confirmation goes out here once the payment is recorded.
// Settings > Website Settings > Transaction notifications.
async function emailAdminsOnlinePayment(claimed, items) {
  try {
    const account = claimed.account_id ? await db.prepare('SELECT ma.email, m.name FROM member_accounts ma LEFT JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(claimed.account_id) : null;
    const lines = [`Online payment received: ${payments.formatCents(claimed.amount_cents)}`, `From: ${(account && account.name) || 'Unknown'}${account && account.email ? ` (${account.email})` : ''}`];
    if (claimed.fee_cents) lines.push(`Card fee paid by family: ${payments.formatCents(claimed.fee_cents)}`);
    if (claimed.credit_cents) lines.push(`Account credit applied: ${payments.formatCents(claimed.credit_cents)}`);
    lines.push('', 'Charges paid:');
    for (const it of items) {
      const charge = await payments.getCharge(it.id).catch(() => null);
      lines.push(`- ${(charge && charge.description) || `Charge #${it.id}`}: ${payments.formatCents(it.cents + (it.credit || 0))}`);
    }
    await require('./websiteSettings').emailAdmins('transactions', `Online payment received - ${payments.formatCents(claimed.amount_cents)}`, lines.join('\n'), { linkUrl: null });
  } catch (err) {
    console.error('Admin payment email failed:', err.message);
  }
}

// What a completed (or still-processing) checkout paid for: the Payment
// Complete page and the family's emailed copy of their paid invoice both
// read it. Each line shows the charge, what this payment put toward it
// and anything still owed on it afterward.
async function checkoutReceipt(row) {
  if (!row) return null;
  const items = JSON.parse(row.charges_json || '[]');
  const lines = [];
  for (const it of items) {
    const charge = await payments.getCharge(it.id).catch(() => null);
    const owed = charge ? await amountOwed(charge) : 0;
    lines.push({
      id: it.id,
      description: (charge && charge.description) || 'Payment',
      chargeCents: charge ? charge.amount_cents : it.cents,
      paidCents: it.cents + (it.credit || 0),
      balanceCents: Math.max(0, owed),
    });
  }
  const account = row.account_id
    ? await db.prepare('SELECT ma.email, m.name FROM member_accounts ma LEFT JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(row.account_id)
    : null;
  const member = row.member_id ? await db.prepare('SELECT name FROM members WHERE id = ?').get(row.member_id) : null;
  return {
    id: row.id,
    status: row.status,
    lines,
    amountCents: row.amount_cents || 0,
    feeCents: row.fee_cents || 0,
    creditCents: row.credit_cents || 0,
    totalCents: (row.amount_cents || 0) + (row.fee_cents || 0),
    paidAt: row.completed_at || null,
    confirmation: 'SH-' + String(row.id).padStart(6, '0'),
    paidBy: (account && account.name) || (member && member.name) || '',
    email: (account && account.email) || '',
    memberId: row.member_id,
  };
}

function escapeHtml(text) {
  return String(text == null ? '' : text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// A real request: "When payment is completed the family will receive an
// email with a copy of their paid invoice." Sent once, when the payment
// is first recorded (webhook or return page, whichever is first), to the
// paying account and the family's other parents.
async function emailFamilyPaidInvoice(claimed) {
  try {
    const receipt = await checkoutReceipt(claimed);
    const ids = new Set(await payments.familyParentAccountIds(claimed.member_id));
    if (claimed.account_id) ids.add(claimed.account_id);
    if (!ids.size || !receipt) return;
    const fc = payments.formatCents;
    const { formatFriendlyTimestamp } = require('./dates');
    const when = formatFriendlyTimestamp(receipt.paidAt) || '';
    const cell = 'padding:8px 10px;border-bottom:1px solid #e6e0d4;';
    const rows = receipt.lines
      .map((l) => `<tr><td style="${cell}">${escapeHtml(l.description)}</td><td style="${cell}text-align:right;">${fc(l.chargeCents)}</td><td style="${cell}text-align:right;">${fc(l.paidCents)}</td><td style="${cell}text-align:right;">${fc(l.balanceCents)}</td></tr>`)
      .join('');
    const fee = receipt.feeCents
      ? `<tr><td style="${cell}color:#5b6475;" colspan="2">Card processing fee</td><td style="${cell}text-align:right;color:#5b6475;">${fc(receipt.feeCents)}</td><td style="${cell}"></td></tr>`
      : '';
    const credit = receipt.creditCents
      ? `<tr><td style="${cell}color:#2f7a3d;" colspan="2">Account credit applied</td><td style="${cell}text-align:right;color:#2f7a3d;">-${fc(receipt.creditCents)}</td><td style="${cell}"></td></tr>`
      : '';
    const head = 'padding:8px 10px;background:#1f4e79;color:#fff;text-align:left;';
    const bodyHtml = `
<p>Thank you! Your payment was received. Here is a copy of your paid invoice.</p>
<table style="border-collapse:collapse;margin:0 0 12px;">
  <tr><td style="padding:2px 12px 2px 0;color:#5b6475;">Status</td><td style="padding:2px 0;"><strong style="color:#1e6b2e;">PAID</strong></td></tr>
  <tr><td style="padding:2px 12px 2px 0;color:#5b6475;">Confirmation</td><td style="padding:2px 0;"><strong>${receipt.confirmation}</strong></td></tr>
  ${when ? `<tr><td style="padding:2px 12px 2px 0;color:#5b6475;">Date paid</td><td style="padding:2px 0;">${escapeHtml(when)}</td></tr>` : ''}
  ${receipt.paidBy ? `<tr><td style="padding:2px 12px 2px 0;color:#5b6475;">Paid by</td><td style="padding:2px 0;">${escapeHtml(receipt.paidBy)}</td></tr>` : ''}
  <tr><td style="padding:2px 12px 2px 0;color:#5b6475;">Method</td><td style="padding:2px 0;">${receipt.totalCents ? `Card (paid online)${receipt.creditCents ? ' and account credit' : ''}` : 'Account credit'}</td></tr>
</table>
<table style="border-collapse:collapse;width:100%;max-width:560px;font-size:14px;">
  <tr><th style="${head}">Item</th><th style="${head}text-align:right;">Amount</th><th style="${head}text-align:right;">Paid</th><th style="${head}text-align:right;">Balance</th></tr>
  ${rows}${credit}${fee}
  <tr><td style="padding:10px;font-weight:700;" colspan="2">Total paid</td><td style="padding:10px;text-align:right;font-weight:700;">${fc(receipt.totalCents)}</td><td></td></tr>
</table>
<p>You can see your full account anytime on the Accounting page in your portal.</p>`;
    await require('./emailComposer').createAndSend({
      subject: `Payment Received - Paid Invoice ${receipt.confirmation} (${fc(receipt.totalCents)})`,
      bodyHtml,
      recipientAccountIds: [...ids],
      sentByAccountId: null,
      sentByPortal: 'main_admin',
    });
  } catch (err) {
    console.error('Family paid-invoice email failed:', err.message);
  }
}

async function confirmPaidEventTickets(chargeIds, fallbackAccountId) {
  if (!chargeIds.length) return;
  try {
    const regs = await db
      .prepare(
        `SELECT er.event_id, er.registered_by_account_id, e.title, m.name AS member_name
         FROM event_registrations er
         JOIN events e ON e.id = er.event_id
         JOIN members m ON m.id = er.member_id
         JOIN payment_charges pc ON pc.id = er.charge_id
         WHERE pc.source_type = 'event_registration' AND er.status = 'confirmed'
           AND er.charge_id IN (${chargeIds.map(() => '?').join(',')})
         ORDER BY er.id`
      )
      .all(...chargeIds);
    if (!regs.length) return;
    const { renderTemplate } = require('./notificationTemplates');
    const notifications = require('./notifications');
    const sent = new Set();
    for (const r of regs) {
      const accountId = r.registered_by_account_id || fallbackAccountId;
      const key = `${accountId}:${r.event_id}`;
      if (!accountId || sent.has(key)) continue;
      sent.add(key);
      const names = regs.filter((x) => x.event_id === r.event_id && (x.registered_by_account_id || fallbackAccountId) === accountId).map((x) => x.member_name);
      const rendered = await renderTemplate('event_registration_confirmed', { eventTitle: r.title, memberName: names.join(', ') });
      await notifications.notify(accountId, 'event_registration', { title: rendered.subject, body: rendered.body, linkUrl: '/events/' + r.event_id });
    }
  } catch (err) {
    console.error('Paid event confirmation failed:', err.message);
  }
}

// --- Pay-to-book holds (a real request: "Event calendar charges are
// immediate in order to book their ticket. Store charges are immediate
// and added to a cart for final purchases.") A ticket or store order
// that needs paying is created right away (so the seat/stock is
// reserved) with its charge held until hold_until. Paying clears the
// hold; backing out of Stripe's page, or the hold running out, releases
// it - the registration is cancelled (seat freed, waitlist moves up) or
// the order cancelled (stock put back), and the unpaid charge cancelled.
// Stripe's own page closes after HOLD_CHECKOUT_MINUTES (its minimum is
// 30), always before the hold itself runs out, so a released hold can
// never be paid afterwards.
// A real request: "There should be a 10 minute countdown timer for events
// and shop purchase on the checkout. If they don't pay by the end of the
// timer their tickets are available again and their cart is cleared."
// Stripe won't close its own page sooner than 30 minutes, so releasing a
// hold always closes the Stripe page first (closeOpenCheckoutsFor) - a
// released ticket/order can never be paid afterwards.
const HOLD_CHECKOUT_MINUTES = 31;
const HOLD_MINUTES = 10;

function nowIso() {
  return new Date().toISOString();
}

async function holdCharges(chargeIds) {
  const ids = [...new Set((chargeIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return;
  const until = new Date(Date.now() + HOLD_MINUTES * 60 * 1000).toISOString();
  await db.prepare(`UPDATE payment_charges SET hold_until = ? WHERE status = 'pending' AND id IN (${ids.map(() => '?').join(',')})`).run(until, ...ids);
}

async function clearHolds(chargeIds) {
  const ids = [...new Set((chargeIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return;
  await db.prepare(`UPDATE payment_charges SET hold_until = NULL WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
}

// Closes every still-open Stripe page covering this charge. Returns
// 'paid' if Stripe says one was actually paid (it's recorded instead),
// 'error' if Stripe couldn't be reached, otherwise 'closed'.
async function closeOpenCheckoutsFor(chargeId) {
  const rows = await db.prepare("SELECT * FROM stripe_checkouts WHERE status = 'pending' AND charges_json LIKE ?").all(`%"id":${Number(chargeId)},%`);
  for (const row of rows) {
    if (row.session_id) {
      try {
        await stripe.expireCheckoutSession(row.session_id);
      } catch (err) {
        // Stripe refuses to close a page that's no longer open: either it
        // already expired on its own (fine - carry on releasing) or it was
        // paid (record it and keep the booking).
        const session = await stripe.retrieveCheckoutSession(row.session_id).catch(() => null);
        if (session && session.status === 'expired') {
          await db.prepare("UPDATE stripe_checkouts SET status = 'expired' WHERE id = ? AND status = 'pending'").run(row.id);
          continue;
        }
        if (session && session.status === 'complete') {
          const result = await completeCheckoutSession(session);
          if (result.recorded || result.reason === 'already_recorded' || session.payment_status !== 'paid') return 'paid';
        }
        console.error('Could not close Stripe checkout:', err.message);
        return 'error';
      }
    }
    await db.prepare("UPDATE stripe_checkouts SET status = 'expired' WHERE id = ? AND status = 'pending'").run(row.id);
  }
  return 'closed';
}

// Releases one held charge's ticket(s)/order. Only an unpaid charge is
// ever released - anything paid stays booked.
async function releaseHeldCharge(chargeId) {
  const current = await payments.getCharge(chargeId);
  if (!current || !current.hold_until || current.status !== 'pending') return false;
  if ((await closeOpenCheckoutsFor(chargeId)) !== 'closed') return false;
  const claimed = await db
    .prepare("UPDATE payment_charges SET hold_until = NULL WHERE id = ? AND hold_until IS NOT NULL AND status = 'pending' RETURNING *")
    .get(chargeId);
  if (!claimed) return false;
  if ((await payments.netCashForCharge(chargeId)) > 0) return false;
  if (claimed.source_type === 'event_registration') {
    // A real request: "When timer is up it deletes their registration/
    // invoice" - an unpaid held ticket leaves nothing behind: the
    // registration and its invoice are removed, not kept as Cancelled.
    const events = require('./events');
    const parts = await payments.chargeParts(chargeId);
    const regs = await db
      .prepare("SELECT id FROM event_registrations WHERE charge_id = ? AND status IN ('confirmed', 'waitlisted')")
      .all(chargeId);
    for (const r of regs) await events.deleteRegistrationCompletely(r.id);
    for (const id of parts) {
      if ((await payments.netCashForCharge(id)) <= 0) await payments.deleteCharge(id);
    }
    return true;
  } else if (claimed.source_type === 'store_order' && claimed.source_id) {
    // Same as event tickets: an unpaid held order is put back in stock,
    // then the order and its invoice are deleted outright.
    await require('./store').cancelOrder(claimed.source_id);
    if ((await payments.netCashForCharge(chargeId)) <= 0) {
      await db.prepare('DELETE FROM store_orders WHERE id = ?').run(claimed.source_id);
      await payments.deleteCharge(chargeId);
      return true;
    }
  }
  const after = await payments.getCharge(chargeId);
  if (after && after.status === 'pending') await payments.cancelCharge(chargeId);
  return true;
}

// Every hold whose time ran out - run whenever someone books a ticket,
// opens an event/the store, or Stripe reports a closed checkout, so an
// abandoned hold never blocks a seat or stock for long.
async function releaseExpiredHolds() {
  const rows = await db.prepare("SELECT id FROM payment_charges WHERE hold_until IS NOT NULL AND hold_until < ? AND status = 'pending'").all(nowIso());
  for (const r of rows) await releaseHeldCharge(r.id);
  return rows.length;
}

// A Checkout that ended without payment (Stripe's checkout.session.expired
// webhook, or the family pressing Back on Stripe's page): release every
// held charge it covered.
async function releaseCheckout(checkoutId) {
  const row = await db.prepare("UPDATE stripe_checkouts SET status = 'expired' WHERE id = ? AND status = 'pending' RETURNING *").get(checkoutId);
  if (!row) return false;
  for (const it of JSON.parse(row.charges_json)) await releaseHeldCharge(it.id);
  return true;
}

async function releaseExpiredCheckoutSession(session) {
  const checkoutId = parseInt((session && session.metadata && session.metadata.checkout_id) || (session && session.client_reference_id), 10);
  if (!checkoutId) return false;
  return releaseCheckout(checkoutId);
}

// The family pressed Back/cancel on Stripe's page. Closes that Checkout
// at Stripe first so it can't be paid later, then releases the holds. If
// Stripe says it was actually paid, it's recorded instead.
async function cancelHeldCheckout(checkoutId, memberIds) {
  const row = await db.prepare('SELECT * FROM stripe_checkouts WHERE id = ?').get(checkoutId);
  if (!row || !memberIds.includes(row.member_id)) return { released: false };
  if (row.status === 'completed') return { released: false, paid: true };
  let released = false;
  for (const it of JSON.parse(row.charges_json)) {
    if (await releaseHeldCharge(it.id)) released = true;
  }
  const after = await db.prepare('SELECT status FROM stripe_checkouts WHERE id = ?').get(checkoutId);
  return { released, paid: after && after.status === 'completed' };
}

// Releases a list of this family's held charges (Cancel on the checkout
// page, or the countdown running out).
async function releaseHeldCharges(chargeIds) {
  for (const id of chargeIds) await releaseHeldCharge(id);
}

// For the Payment Complete page: the checkout behind a Stripe session id
// (unguessable, only ever handed to the payer by Stripe's redirect).
async function receiptForSession(sessionId) {
  if (!sessionId) return null;
  const row = await db.prepare('SELECT * FROM stripe_checkouts WHERE session_id = ?').get(sessionId);
  return checkoutReceipt(row);
}

// The site address Stripe sends the family back to: always the exact
// address they're paying from. A real report: "Payment should not be
// completed in a separate browser. It should simply be another page of
// the site." The return used to go to the site's configured address
// (the Netlify one); the installed app treats any other address as
// outside itself and opened it in a separate browser window without the
// member's login. Same address = same window, still signed in.
function checkoutOrigin(req) {
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (!host) return String(process.env.URL || '').replace(/\/$/, '');
  const local = /^(localhost|127\.|\[::1\])/.test(host);
  return `${local ? req.protocol : 'https'}://${host}`;
}

async function completeBySessionId(sessionId) {
  const session = await stripe.retrieveCheckoutSession(sessionId);
  return completeCheckoutSession(session);
}

// Card payments on a charge that can still be refunded: what was paid
// through Stripe minus any card refunds already made.
async function refundableToCard(chargeId) {
  const paid = await db
    .prepare("SELECT stripe_payment_intent AS pi, SUM(amount_cents) AS cents FROM payment_payments WHERE charge_id = ? AND method = 'stripe' AND stripe_payment_intent IS NOT NULL GROUP BY stripe_payment_intent")
    .all(chargeId);
  return paid.map((p) => ({ paymentIntent: p.pi, cents: Number(p.cents) })).filter((p) => p.cents > 0);
}

// Refunds up to amountCents back to the card(s) this charge was paid
// with, then records the refund (method 'stripe', a negative row) so the
// charge's status and the family's balance update. The card fee isn't
// refunded - it went to Stripe.
async function refundToCard({ chargeId, amountCents, adminAccountId, note }) {
  const sources = await refundableToCard(chargeId);
  const available = sources.reduce((s, p) => s + p.cents, 0);
  if (!sources.length) return { error: 'This charge has no card payment to refund.' };
  if (!(amountCents > 0) || amountCents > available) return { error: `You can refund up to ${payments.formatCents(available)} to the card.` };
  let left = amountCents;
  for (const src of sources) {
    if (left <= 0) break;
    const part = Math.min(left, src.cents);
    const refund = await stripe.createRefund({ paymentIntent: src.paymentIntent, amountCents: part, reason: note || 'Co-op refund' }, `refund-${chargeId}-${src.paymentIntent}-${part}-${Date.now()}`);
    await db
      .prepare("INSERT INTO payment_payments (charge_id, amount_cents, method, recorded_by_account_id, note, adjustment_type, stripe_payment_intent) VALUES (?, ?, 'stripe', ?, ?, 'refund', ?)")
      .run(chargeId, -part, adminAccountId || null, `Refunded to card (Stripe ${refund.id})${note ? ' - ' + note : ''}`, src.paymentIntent);
    left -= part;
  }
  await payments.recalculateStatus(chargeId);
  return { ok: true };
}

module.exports = {
  receiptForSession,
  checkoutReceipt,
  checkoutOrigin,
  emailFamilyPaidInvoice,
  checkoutErrorMessage,
  HOLD_MINUTES,
  holdCharges,
  clearHolds,
  releaseHeldCharge,
  releaseExpiredHolds,
  releaseCheckout,
  releaseExpiredCheckoutSession,
  cancelHeldCheckout,
  releaseHeldCharges,
  isEnabled,
  setEnabled,
  amountOwed,
  payableCharges,
  startCheckout,
  applyCreditToCheckout,
  completeCheckoutSession,
  completeBySessionId,
  refundableToCard,
  refundToCard,
};
