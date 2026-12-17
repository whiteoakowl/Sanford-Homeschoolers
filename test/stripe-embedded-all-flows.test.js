// A real request: "Make sure events ticket purchase, class supply fee,
// co-op enrollment fees, store purchases all [have] the updated stripe
// edits for checkout." With a publishable key set (the live setup), every
// one of them opens this site's own /pay/checkout/:id page with Stripe's
// card form embedded, returns to the same site address it was paid from,
// and ends on the Payment Complete page with the paid-invoice email.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `stripe-all-flows-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `stripe-all-flows-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_fake';
process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_fake';
process.env.URL = 'https://sanfordhomeschoolers.netlify.app';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const payments = require('../utils/payments');
const onlinePayments = require('../utils/onlinePayments');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const created = [];
const paid = new Set();
global.fetch = async (url, opts = {}) => {
  const json = (data) => ({ ok: true, status: 200, json: async () => data });
  if (url.endsWith('/checkout/sessions') && opts.method === 'POST') {
    const ref = /client_reference_id=(\d+)/.exec(opts.body)[1];
    created.push(decodeURIComponent(opts.body));
    return json({ id: `cs_test_${ref}`, url: null, client_secret: `cs_test_${ref}_secret` });
  }
  if (/\/expire$/.test(url)) return json({ status: 'expired' });
  if (/\/checkout\/sessions\/cs_test_/.test(url)) {
    const ref = /cs_test_(\d+)/.exec(url)[1];
    const done = paid.has(ref);
    return json({ id: `cs_test_${ref}`, status: done ? 'complete' : 'open', payment_status: done ? 'paid' : 'unpaid', client_secret: `cs_test_${ref}_secret`, payment_intent: `pi_${ref}`, client_reference_id: ref, metadata: { checkout_id: ref } });
  }
  return { ok: false, status: 404, json: async () => ({ error: { message: 'not stubbed' } }) };
};

const HOST = 'sanfordhomeschoolers.com';
const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

let n = 0;
async function family() {
  n += 1;
  const email = `flow${n}@example.com`;
  const fam = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(email)).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES (?, ?, 'parent', ?, 1, 1) RETURNING id").get(`Flow Parent ${n}`, `FP${n}`, fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id").get(parent, email, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').set('Host', HOST).type('form').send({ email, password: 'testpassword123' });
  return { parent, acct, agent };
}

// The in-site payment page, then "paid", then the Payment Complete page.
async function payThroughSite(agent, startLocation, { next, label }) {
  assert.match(startLocation, /^\/pay\/checkout\/\d+$/, `${label}: stays on this site`);
  const body = created.at(-1);
  assert.match(body, /ui_mode=embedded_page/, `${label}: Stripe's form embedded in the page`);
  const expectedReturn = `return_url=https://${HOST}/pay/complete?session_id={CHECKOUT_SESSION_ID}${next ? `&next=${encodeURIComponent(next)}` : ''}`;
  assert.ok(body.includes(expectedReturn), `${label}: returns to the same site address (not the Netlify one): ${body}`);
  const page = await agent.get(startLocation).set('Host', HOST);
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Secure Payment<\/h1>/);
  assert.match(page.text, /createEmbeddedCheckoutPage/);
  const ref = /cs_test_(\d+)_secret/.exec(page.text)[1];
  paid.add(ref);
  const done = await agent.get(`/pay/complete?session_id=cs_test_${ref}${next ? `&next=${encodeURIComponent(next)}` : ''}`).set('Host', HOST);
  assert.equal(done.status, 200);
  assert.match(done.text, /<h1>Payment Complete<\/h1>/, `${label}: ends on the Payment Complete page`);
  return ref;
}

async function paidInvoiceEmails(acct) {
  const rows = await db.prepare("SELECT recipient_account_ids FROM email_campaigns WHERE subject LIKE 'Payment Received - Paid Invoice%'").all();
  return rows.filter((r) => JSON.parse(r.recipient_account_ids).includes(acct)).length;
}

test('class fee and co-op enrollment fee: Pay Online uses the in-site checkout and ends on Payment Complete', async () => {
  await onlinePayments.setEnabled(true);
  const fam = await family();
  const classFee = await payments.createCharge(fam.parent, fam.acct, 'class_registration', null, 'Art Class Supply Fee', 3000);
  const enrollFee = await payments.createCharge(fam.parent, fam.acct, 'coop_enrollment_fee', null, 'Fall Enrollment Fee', 5000);
  for (const [chargeId, label] of [[classFee, 'class fee'], [enrollFee, 'enrollment fee']]) {
    const page = await fam.agent.get('/accounting').set('Host', HOST);
    const res = await fam.agent.post('/accounting/pay').set('Host', HOST).type('form').send({ _csrf: csrfOf(page.text), chargeIds: [String(chargeId)] });
    assert.equal(res.status, 303, label);
    await payThroughSite(fam.agent, res.headers.location, { label });
    assert.equal((await payments.getCharge(chargeId)).status, 'paid', `${label} paid`);
  }
  assert.equal(await paidInvoiceEmails(fam.acct), 2, 'a paid-invoice email for each payment');
  const policies = fs.readFileSync(path.join(__dirname, '..', 'views', 'accounting-enrollment-policies.ejs'), 'utf8');
  assert.match(policies, /<form method="POST" action="\/accounting\/pay" data-no-background>/, 'the enrollment step-2 Pay button uses the same checkout');
});

test('event ticket: Pay Now uses the in-site checkout, books the ticket and ends on Payment Complete', async () => {
  const fam = await family();
  const eventId = (await db.prepare("INSERT INTO events (title, starts_at, status, price_cents) VALUES ('Museum Day', to_char(now() + interval '10 days', 'YYYY-MM-DD HH24:MI:SS'), 'published', 1500) RETURNING id").get()).id;
  const page = await fam.agent.get(`/events/${eventId}`).set('Host', HOST);
  const reg0 = await fam.agent.post(`/events/${eventId}/register`).set('Host', HOST).set('Accept', 'application/json').type('form').send({ _csrf: csrfOf(page.text), memberId: fam.parent });
  // Register goes straight to the Secure Payment page (no popup, no extra summary page).
  assert.equal(reg0.body.payUrl, `/events/${eventId}/pay`);
  const res = await fam.agent.get(`/events/${eventId}/pay`).set('Host', HOST);
  const payPage = await fam.agent.get(res.headers.location.replace(/^https:\/\/[^/]+/, '')).set('Host', HOST);
  assert.match(payPage.text, /Time left to pay/);
  assert.match(payPage.text, /data-expired-href="\/pay\/cancel\?checkout=\d+&amp;next=%2Fevents%3Fview%3Dcalendar"/);
  assert.equal(res.status, 303);
  await payThroughSite(fam.agent, res.headers.location, { next: `/events/${eventId}`, label: 'event ticket' });
  const reg = await db.prepare('SELECT * FROM event_registrations WHERE event_id = ? AND member_id = ?').get(eventId, fam.parent);
  assert.equal(reg.status, 'confirmed');
  assert.equal((await payments.getCharge(reg.charge_id)).status, 'paid');
  assert.equal(await paidInvoiceEmails(fam.acct), 1);
});

test('store purchase: checkout uses the in-site checkout, places the order and ends on Payment Complete', async () => {
  const admin = request.agent(app);
  await admin.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const adminPage = await admin.get('/main-admin');
  const made = await admin.post('/main-admin/store').type('form').send({ _csrf: csrfOf(adminPage.text), name: 'Co-op T-Shirt', price: '18.00', availability: 'both', inventoryCount: '5' });
  const productId = /\/main-admin\/store\/(\d+)\/edit/.exec(made.headers.location)[1];
  await admin.post(`/main-admin/store/${productId}/status`).type('form').send({ _csrf: csrfOf(adminPage.text), status: 'active' });
  await db.prepare('UPDATE store_settings SET store_enabled = 1').run();

  const fam = await family();
  const csrf = csrfOf((await fam.agent.get('/store').set('Host', HOST)).text);
  await fam.agent.post(`/store/${productId}/buy`).set('Host', HOST).type('form').send({ _csrf: csrf, memberId: fam.parent, quantity: '1' });
  const placed = await fam.agent.post('/store/cart/checkout').set('Host', HOST).type('form').send({ _csrf: csrf });
  // Same sequence as event tickets: Checkout goes straight to the Secure
  // Payment page, with the timer, and back to the Store when it runs out.
  assert.equal(placed.headers.location, '/store/checkout/pay');
  const res = await fam.agent.get('/store/checkout/pay').set('Host', HOST);
  assert.equal(res.status, 303);
  const payPage = await fam.agent.get(res.headers.location.replace(/^https:\/\/[^/]+/, '')).set('Host', HOST);
  assert.match(payPage.text, /Time left to pay/);
  assert.match(payPage.text, /data-expired-href="\/pay\/cancel\?checkout=\d+&amp;next=%2Fstore"/);
  await payThroughSite(fam.agent, res.headers.location, { next: '/store/orders', label: 'store order' });
  const order = await db.prepare('SELECT * FROM store_orders WHERE member_id = ? ORDER BY id DESC LIMIT 1').get(fam.parent);
  assert.equal((await payments.getCharge(order.charge_id)).status, 'paid');
  assert.equal(await paidInvoiceEmails(fam.acct), 1);
});
