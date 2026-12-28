// DB-009 (transactions) and DB-010 (repeat-safe): a card payment is saved
// all at once. If any part fails, nothing is saved and the checkout stays
// pending so it can be recorded cleanly later; recording the same Stripe
// session twice records it once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `payment-all-or-nothing-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const app = require('../server');
const db = require('../db');
const payments = require('../utils/payments');
const onlinePayments = require('../utils/onlinePayments');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('a payment that fails halfway leaves nothing behind, and a repeat records it once', async () => {
  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Pay Parent', 'pay-aon', 'parent', 1) RETURNING id").get()).id;
  const chargeA = await payments.createCharge(memberId, null, 'manual', null, 'Spring supplies', 500);
  const chargeB = await payments.createCharge(memberId, null, 'manual', null, 'Field trip', 300);
  const missing = 99999999;

  // The second line points at an invoice that doesn't exist, so saving it fails.
  const checkoutId = (await db
    .prepare("INSERT INTO stripe_checkouts (member_id, charges_json, amount_cents, fee_cents, session_id, status) VALUES (?, ?, 800, 0, 'cs_aon', 'pending') RETURNING id")
    .get(memberId, JSON.stringify([{ id: chargeA, cents: 500 }, { id: missing, cents: 300 }]))).id;
  const session = { id: 'cs_aon', status: 'complete', payment_status: 'paid', payment_intent: 'pi_aon', metadata: { checkout_id: String(checkoutId) } };

  await assert.rejects(() => onlinePayments.completeCheckoutSession(session));
  const paymentsSaved = await db.prepare('SELECT COUNT(*) AS n FROM payment_payments WHERE charge_id = ?').get(chargeA);
  assert.equal(Number(paymentsSaved.n), 0, 'the first invoice was not half-paid');
  assert.equal((await db.prepare('SELECT status FROM stripe_checkouts WHERE id = ?').get(checkoutId)).status, 'pending', 'the checkout can still be recorded later');

  // Fixed up, it records - once, however many times Stripe sends it.
  await db.prepare('UPDATE stripe_checkouts SET charges_json = ? WHERE id = ?').run(JSON.stringify([{ id: chargeA, cents: 500 }, { id: chargeB, cents: 300 }]), checkoutId);
  const first = await onlinePayments.completeCheckoutSession(session);
  assert.equal(first.recorded, true);
  const again = await onlinePayments.completeCheckoutSession(session);
  assert.equal(again.recorded, false);
  assert.equal(again.reason, 'already_recorded');
  const rows = await db.prepare('SELECT charge_id, amount_cents, stripe_payment_intent FROM payment_payments WHERE charge_id IN (?, ?) ORDER BY charge_id').all(chargeA, chargeB);
  assert.deepEqual(rows.map((r) => [r.charge_id, r.amount_cents, r.stripe_payment_intent]), [[chargeA, 500, 'pi_aon'], [chargeB, 300, 'pi_aon']]);
  assert.equal((await payments.getCharge(chargeA)).status, 'paid');
  assert.equal((await payments.getCharge(chargeB)).status, 'paid');
});
