// A real request: "Event calendar charges are immediate in order to book
// their ticket. Store charges are immediate and added to a cart for final
// purchases." With online payments on, a priced ticket / the store cart is
// held while the family pays on Stripe right away: paid -> booked, backed
// out or ran out of time -> released (seat/stock freed, charge cancelled).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `stripe-hold-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `stripe-hold-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_fake';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const payments = require('../utils/payments');
const onlinePayments = require('../utils/onlinePayments');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const calls = [];
global.fetch = async (url, opts = {}) => {
  calls.push({ url, method: opts.method, body: opts.body || '' });
  const json = (data) => ({ ok: true, status: 200, json: async () => data });
  if (url.endsWith('/checkout/sessions') && opts.method === 'POST') {
    const ref = /client_reference_id=(\d+)/.exec(opts.body)[1];
    return json({ id: `cs_test_${ref}`, url: `https://checkout.stripe.com/c/pay/cs_test_${ref}` });
  }
  if (/\/checkout\/sessions\/cs_test_\d+\/expire$/.test(url)) return json({ id: 'x', status: 'expired' });
  if (/\/checkout\/sessions\/cs_test_/.test(url)) {
    const ref = /cs_test_(\d+)/.exec(url)[1];
    return json({ id: `cs_test_${ref}`, payment_status: 'paid', payment_intent: 'pi_hold', client_reference_id: ref, metadata: { checkout_id: ref } });
  }
  return { ok: false, status: 404, json: async () => ({ error: { message: 'not stubbed' } }) };
};

function signed(payload) {
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(`${t}.${payload}`).digest('hex');
  return `t=${t},v1=${sig}`;
}
async function webhook(type, checkoutId) {
  const body = JSON.stringify({ type, data: { object: { id: `cs_test_${checkoutId}`, status: type.endsWith('completed') ? 'complete' : 'expired', payment_status: type.endsWith('completed') ? 'paid' : 'unpaid', payment_intent: 'pi_hold', client_reference_id: String(checkoutId), metadata: { checkout_id: String(checkoutId) } } } });
  const res = await request(app).post('/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', signed(body)).send(body);
  assert.equal(res.status, 200);
}
const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

async function family() {
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Hold') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES ('Hana Hold', 'HH1', 'parent', ?, 1, 1) RETURNING id").get(fam)).id;
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Kit Hold', 'KH1', 'student', ?, 1) RETURNING id").get(fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'hold@example.com', ?, 'active', now_text()) RETURNING id").get(parent, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'hold@example.com', password: 'testpassword123' });
  return { parent, kid, agent };
}

test('a priced event ticket is paid at booking: held, then booked when paid or released when not', async () => {
  await onlinePayments.setEnabled(true);
  const { parent, kid, agent } = await family();
  const eventId = (await db.prepare("INSERT INTO events (title, starts_at, status, price_cents) VALUES ('Zoo Trip', to_char(now() + interval '10 days', 'YYYY-MM-DD HH24:MI:SS'), 'published', 1500) RETURNING id").get()).id;
  const page = await agent.get(`/events/${eventId}`);
  // No in-page Payment popup: Register goes straight to the Secure Payment page.
  assert.doesNotMatch(page.text, /Continue to Payment/);
  const csrf = csrfOf(page.text);
  const regOf = (m) => db.prepare('SELECT * FROM event_registrations WHERE event_id = ? AND member_id = ? ORDER BY id DESC LIMIT 1').get(eventId, m);

  // Book -> held -> Stripe -> back out: released.
  let res = await agent.post(`/events/${eventId}/register`).set('Accept', 'application/json').type('form').send({ _csrf: csrf, memberId: parent });
  assert.equal(res.body.needsPayment, true);
  let reg = await regOf(parent);
  assert.equal(reg.status, 'confirmed');
  assert.ok((await payments.getCharge(reg.charge_id)).hold_until, 'charge held while paying');
  assert.equal(res.body.payUrl, `/events/${eventId}/pay`);
  const checkoutPage = await agent.get(`/events/${eventId}/checkout`);
  assert.match(checkoutPage.text, /data-hold-until="\d{4}-/);
  assert.match(checkoutPage.text, /Time left to pay/);
  assert.match(checkoutPage.text, /\$15\.00/);
  const holdMs = Date.parse((await payments.getCharge(reg.charge_id)).hold_until) - Date.now();
  assert.ok(holdMs > 9 * 60 * 1000 && holdMs <= 10 * 60 * 1000, 'a 10 minute hold');
  res = await agent.get(`/events/${eventId}/pay`);
  assert.equal(res.status, 303);
  assert.match(res.headers.location, /^https:\/\/checkout\.stripe\.com\//);
  const body = decodeURIComponent(calls.at(-1).body);
  assert.match(body, /expires_at=\d+/);
  assert.match(body, /success_url=[^&]*\/pay\/complete\?session_id=/);
  let checkoutId = /cs_test_(\d+)/.exec(res.headers.location)[1];
  res = await agent.get(`/pay/cancel?checkout=${checkoutId}&next=${encodeURIComponent(`/events/${eventId}`)}`);
  assert.equal(res.headers.location, `/events/${eventId}?payment=cancelled`);
  assert.ok(calls.some((c) => c.url.endsWith(`/checkout/sessions/cs_test_${checkoutId}/expire`)), 'Stripe page closed so it cannot be paid later');
  // Unpaid hold: the registration and its invoice are deleted outright.
  assert.equal(await regOf(parent), undefined, 'seat released, registration deleted');
  assert.equal(await payments.getCharge(reg.charge_id), undefined, 'invoice deleted');

  // Book again -> pay -> booked, and the family gets its confirmation
  // (email/text/in-app) only once the payment goes through.
  const confirmations = () => db.prepare("SELECT * FROM notifications WHERE type_key = 'event_registration' AND link_url = ?").all(`/events/${eventId}`);
  assert.equal((await confirmations()).length, 0, 'no confirmation for a held, unpaid ticket');
  await agent.post(`/events/${eventId}/register`).set('Accept', 'application/json').type('form').send({ _csrf: csrf, memberId: parent });
  res = await agent.get(`/events/${eventId}/pay`);
  checkoutId = /cs_test_(\d+)/.exec(res.headers.location)[1];
  await webhook('checkout.session.completed', checkoutId);
  const sentConfirmations = await confirmations();
  assert.equal(sentConfirmations.length, 1, 'paid ticket sends one confirmation');
  assert.match(sentConfirmations[0].body, /Zoo Trip/);
  await webhook('checkout.session.completed', checkoutId);
  assert.equal((await confirmations()).length, 1, 'a repeated webhook does not send it twice');
  reg = await regOf(parent);
  assert.equal(reg.status, 'confirmed');
  const paid = await payments.getCharge(reg.charge_id);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.hold_until, null);
  res = await agent.get(`/pay/complete?session_id=cs_test_${checkoutId}&next=${encodeURIComponent(`/events/${eventId}`)}`);
  assert.equal(res.status, 200);
  assert.match(res.text, /<h1>Payment Complete<\/h1>/);
  assert.ok(res.text.includes(`href="/events/${eventId}?payment=success">Back to Events<`));
  assert.match((await agent.get(`/events/${eventId}?payment=success`)).text, /your ticket is booked/);

  // Book a second ticket but never pay: released once the hold runs out,
  // or when Stripe reports the page expired.
  await agent.post(`/events/${eventId}/register`).set('Accept', 'application/json').type('form').send({ _csrf: csrf, memberId: kid });
  const kidCharge = (await regOf(kid)).charge_id;
  await db.prepare("UPDATE payment_charges SET hold_until = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(kidCharge);
  await agent.get(`/events/${eventId}`);
  assert.equal(await regOf(kid), undefined);
  assert.equal(await payments.getCharge(kidCharge), undefined);
  assert.equal((await regOf(parent)).status, 'confirmed', 'the paid ticket is untouched');

  await agent.post(`/events/${eventId}/register`).set('Accept', 'application/json').type('form').send({ _csrf: csrf, memberId: kid });
  res = await agent.get(`/events/${eventId}/pay`);
  await webhook('checkout.session.expired', /cs_test_(\d+)/.exec(res.headers.location)[1]);
  assert.equal(await regOf(kid), undefined);

  // Online payments off: booked straight away, owed on the account.
  await onlinePayments.setEnabled(false);
  res = await agent.post(`/events/${eventId}/register`).set('Accept', 'application/json').type('form').send({ _csrf: csrf, memberId: kid });
  assert.equal(res.body.ok, true);
  assert.equal(res.body.needsPayment, undefined);
  const k = await regOf(kid);
  assert.equal(k.status, 'confirmed');
  assert.equal((await payments.getCharge(k.charge_id)).hold_until, null);
});

test('the store cart is paid at checkout on a 10-minute hold: paid -> order placed, not paid -> cancelled and restocked', async () => {
  await onlinePayments.setEnabled(true);
  const admin = request.agent(app);
  await admin.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const adminPage = await admin.get('/main-admin');
  const created = await admin.post('/main-admin/store').type('form').send({ _csrf: csrfOf(adminPage.text), name: 'Tote Bag', price: '12.00', availability: 'both', inventoryCount: '5' });
  const productId = /\/main-admin\/store\/(\d+)\/edit/.exec(created.headers.location)[1];
  await admin.post(`/main-admin/store/${productId}/status`).type('form').send({ _csrf: csrfOf(adminPage.text), status: 'active' });
  await db.prepare("UPDATE store_settings SET store_enabled = 1").run();

  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Shop') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES ('Sam Shop', 'SS1', 'parent', ?, 1, 1) RETURNING id").get(fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'shop@example.com', ?, 'active', now_text()) RETURNING id").get(parent, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const shopper = request.agent(app);
  await shopper.post('/login').type('form').send({ email: 'shop@example.com', password: 'testpassword123' });
  const csrf = csrfOf((await shopper.get('/store')).text);
  const stock = async () => (await db.prepare('SELECT inventory_count FROM store_products WHERE id = ?').get(productId)).inventory_count;
  const addTwo = () => shopper.post(`/store/${productId}/buy`).type('form').send({ _csrf: csrf, memberId: parent, quantity: '2' });

  // Add to cart: nothing reserved or owed yet.
  let res = await addTwo();
  assert.match(res.headers.location, /^\/store\/cart\?notice=/);
  const cartPage = await shopper.get('/store/cart');
  assert.match(cartPage.text, /Tote Bag/);
  assert.match(cartPage.text, /\$24\.00/);
  assert.match(cartPage.text, /10 minutes to pay/);
  assert.equal(await stock(), 5);

  // Checkout -> held order -> straight to the Secure Payment page
  // (timer there) -> Cancel: restocked, order and invoice deleted.
  res = await shopper.post('/store/cart/checkout').type('form').send({ _csrf: csrf });
  assert.equal(res.headers.location, '/store/checkout/pay');
  assert.equal(await stock(), 3, 'stock reserved while paying');
  let order = await db.prepare('SELECT * FROM store_orders WHERE member_id = ? ORDER BY id DESC LIMIT 1').get(parent);
  res = await shopper.get('/store/checkout/pay');
  assert.equal(res.status, 303);
  const cancelHref = (await db.prepare('SELECT cancel_url FROM stripe_checkouts ORDER BY id DESC LIMIT 1').get()).cancel_url;
  res = await shopper.get(cancelHref);
  assert.equal(res.headers.location, '/store/cart?payment=cancelled');
  assert.equal(await stock(), 5);
  assert.equal(await db.prepare('SELECT * FROM store_orders WHERE id = ?').get(order.id), undefined, 'order deleted');
  assert.equal(await payments.getCharge(order.charge_id), undefined, 'invoice deleted');
  assert.equal((await shopper.get('/store/cart')).text.includes('Your cart is empty'), true, 'cart cleared');

  // Checkout, then the 10 minutes run out: released and deleted, and the
  // timer's own redirect lands on the Store.
  await addTwo();
  await shopper.post('/store/cart/checkout').type('form').send({ _csrf: csrf });
  order = await db.prepare('SELECT * FROM store_orders WHERE member_id = ? ORDER BY id DESC LIMIT 1').get(parent);
  res = await shopper.get('/store/checkout/pay');
  const expiredCheckout = /cs_test_(\d+)/.exec(res.headers.location)[1];
  await db.prepare("UPDATE payment_charges SET hold_until = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(order.charge_id);
  res = await shopper.get(`/pay/cancel?checkout=${expiredCheckout}&next=%2Fstore`);
  assert.equal(res.headers.location, '/store?payment=cancelled');
  assert.equal(await db.prepare('SELECT * FROM store_orders WHERE id = ?').get(order.id), undefined);
  assert.equal(await stock(), 5);

  // Checkout and pay: order paid, charge paid, stock stays taken.
  await addTwo();
  await shopper.post('/store/cart/checkout').type('form').send({ _csrf: csrf });
  res = await shopper.get('/store/checkout/pay');
  assert.equal(res.status, 303);
  const checkoutId = /cs_test_(\d+)/.exec(res.headers.location)[1];
  await webhook('checkout.session.completed', checkoutId);
  order = await db.prepare('SELECT * FROM store_orders WHERE member_id = ? ORDER BY id DESC LIMIT 1').get(parent);
  assert.equal(order.status, 'paid');
  assert.equal((await payments.getCharge(order.charge_id)).status, 'paid');
  assert.equal(await stock(), 3);
  res = await shopper.get(`/pay/return?session_id=cs_test_${checkoutId}&next=${encodeURIComponent('/store/orders')}`);
  assert.equal(res.headers.location, `/pay/complete?session_id=cs_test_${checkoutId}&next=${encodeURIComponent('/store/orders')}`);
  res = await shopper.get(res.headers.location);
  assert.match(res.text, /<h1>Payment Complete<\/h1>/);
  assert.ok(res.text.includes('href="/store/orders?payment=success">Back to the Store<'));
  assert.match((await shopper.get('/store/orders?payment=success')).text, /Your payment went through/);
});

test('a parent can register their child even when kids cannot sign themselves up', async () => {
  const fam = (await db.prepare("INSERT INTO families (name) VALUES ('Kidreg') RETURNING id").get()).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES ('Kara Reg', 'KR1', 'parent', ?, 1, 1) RETURNING id").get(fam)).id;
  const kid = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES ('Kip Reg', 'KR2', 'student', ?, 1) RETURNING id").get(fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, 'kidreg@example.com', ?, 'active', now_text()) RETURNING id").get(parent, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'kidreg@example.com', password: 'testpassword123' });
  const eventId = (await db.prepare("INSERT INTO events (title, starts_at, status, allow_child_register) VALUES ('Park Day', to_char(now() + interval '10 days', 'YYYY-MM-DD HH24:MI:SS'), 'published', 0) RETURNING id").get()).id;
  const page = await agent.get(`/events/${eventId}`);
  const res = await agent.post(`/events/${eventId}/register`).set('Accept', 'application/json').type('form').send({ _csrf: csrfOf(page.text), memberId: kid });
  assert.equal(res.body.ok, true, JSON.stringify(res.body));
});
