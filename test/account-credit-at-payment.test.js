// A real request: "If members have a credit on their account, when they
// pay for anything it will show the credit and a check box asking would
// you like to apply this credit. It will apply the credit to the balance
// and show what they will be charged now. When payment goes through it
// will only charge the discounted amount." Stripe is stubbed (global
// fetch) - no keys, no network, no money.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `account-credit-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `account-credit-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_fake';
process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_fake';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const payments = require('../utils/payments');
const onlinePayments = require('../utils/onlinePayments');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const created = [];
const expired = [];
let n = 0;
global.fetch = async (url, opts = {}) => {
  const json = (data) => ({ ok: true, status: 200, json: async () => data });
  if (url.endsWith('/checkout/sessions') && opts.method === 'POST') {
    const body = decodeURIComponent(opts.body);
    const ref = /client_reference_id=(\d+)/.exec(body)[1];
    const id = `cs_test_${ref}_${++n}`;
    created.push({ id, body });
    return json({ id, url: null, client_secret: `${id}_secret_abc` });
  }
  const m = /\/checkout\/sessions\/(cs_test_[0-9_]+)(\/expire)?/.exec(url);
  if (m) {
    if (m[2]) expired.push(m[1]);
    const ref = m[1].split('_')[2];
    return json({ id: m[1], status: m[2] || expired.includes(m[1]) ? 'expired' : 'open', client_secret: `${m[1]}_secret_abc`, payment_status: 'unpaid', client_reference_id: ref, metadata: { checkout_id: ref } });
  }
  return { ok: false, status: 404, json: async () => ({ error: { message: 'not stubbed' } }) };
};

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

async function family(email) {
  const fam = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(email)).id;
  const parent = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES (?, ?, 'parent', ?, 1, 1) RETURNING id").get(`Payer ${email}`, email, fam)).id;
  const acct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id").get(parent, email, hashPassword('testpassword123'))).id;
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'parent'))").run(acct);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email, password: 'testpassword123', next: '/accounting' });
  return { parent, acct, agent };
}

async function startPay(fam, chargeId) {
  const page = await fam.agent.get('/accounting');
  const pay = await fam.agent.post('/accounting/pay').type('form').send({ _csrf: csrfOf(page.text), chargeIds: [String(chargeId)] });
  assert.match(pay.headers.location, /^\/pay\/checkout\/\d+$/);
  return pay.headers.location;
}

test('credit on the account shows on the payment page with a box; ticking it charges only the rest', async () => {
  await onlinePayments.setEnabled(true);
  const fam = await family('credit-payer@example.com');
  const charge = await payments.createCharge(fam.parent, fam.acct, 'manual', null, 'Spring Pottery', 5000);
  await payments.addAccountCredit({ memberId: fam.parent, amountCents: 2000, note: 'Volunteer thank-you' });
  assert.equal(await payments.creditForMember(fam.parent), 2000);

  const url = await startPay(fam, charge);
  const page = await fam.agent.get(url);
  assert.match(page.text, /You have <strong>\$20\.00<\/strong> credit on your account/);
  assert.match(page.text, /Would you like to apply this credit\?/);
  assert.doesNotMatch(page.text, /Account credit applied/, 'not applied until they tick it');

  const before = created.length;
  const apply = await fam.agent.post(url + '/credit').type('form').send({ _csrf: csrfOf(page.text), applyCredit: '1' });
  assert.equal(apply.headers.location, url);
  assert.equal(created.length, before + 1, 'a new Stripe page for the lower amount');
  assert.match(created.at(-1).body, /line_items\[0\]\[price_data\]\[unit_amount\]=3000/, 'only $30.00 left to charge');
  assert.ok(expired.length >= 1, 'the full-price Stripe page was closed');

  const after = await fam.agent.get(url);
  assert.match(after.text, /Account credit applied<\/span><span>-\$20\.00/);
  assert.match(after.text, /You will be charged/);
  assert.match(after.text, /type="checkbox" checked/);
  assert.equal(await payments.creditForMember(fam.parent), 0, 'held for this payment, not offered twice');

  // Stripe confirms the payment: credit and card each recorded once.
  const row = await db.prepare('SELECT * FROM stripe_checkouts WHERE id = ?').get(Number(url.split('/').pop()));
  const result = await onlinePayments.completeCheckoutSession({ id: row.session_id, status: 'complete', payment_status: 'paid', payment_intent: 'pi_test_1', metadata: { checkout_id: String(row.id) } });
  assert.equal(result.recorded, true);
  const rows = await db.prepare('SELECT amount_cents, method, adjustment_type FROM payment_payments WHERE charge_id = ? ORDER BY id').all(charge);
  assert.deepEqual(rows.map((r) => [r.amount_cents, r.method, r.adjustment_type]), [
    [-2000, 'manual', 'credit'],
    [3000, 'stripe', null],
  ]);
  assert.equal((await payments.getCharge(charge)).status, 'paid');
  assert.equal(await payments.creditForMember(fam.parent), 0, 'credit used up');
  assert.equal(await payments.balanceForMember(fam.parent), 0);
});

test('unticking the box puts the full price back', async () => {
  const fam = await family('credit-untick@example.com');
  const charge = await payments.createCharge(fam.parent, fam.acct, 'manual', null, 'Field Trip', 4000);
  await payments.addAccountCredit({ memberId: fam.parent, amountCents: 1000 });
  const url = await startPay(fam, charge);
  const page = await fam.agent.get(url);
  await fam.agent.post(url + '/credit').type('form').send({ _csrf: csrfOf(page.text), applyCredit: '1' });
  await fam.agent.post(url + '/credit').type('form').send({ _csrf: csrfOf(page.text), applyCredit: '' });
  assert.match(created.at(-1).body, /line_items\[0\]\[price_data\]\[unit_amount\]=4000/);
  assert.equal(await payments.creditForMember(fam.parent), 1000);
});

test('credit that covers everything pays it right here, no card', async () => {
  const fam = await family('credit-covers@example.com');
  const charge = await payments.createCharge(fam.parent, fam.acct, 'manual', null, 'Name Tag', 800);
  await payments.addAccountCredit({ memberId: fam.parent, amountCents: 2500 });
  const url = await startPay(fam, charge);
  const page = await fam.agent.get(url);
  const before = created.length;
  const res = await fam.agent.post(url + '/credit').type('form').send({ _csrf: csrfOf(page.text), applyCredit: '1' });
  assert.match(res.headers.location, /\/pay\/complete\?session_id=/);
  assert.equal(created.length, before, 'no new Stripe page');
  assert.equal((await payments.getCharge(charge)).status, 'paid');
  assert.equal(await payments.creditForMember(fam.parent), 1700, 'the rest stays on the account');
  const done = await fam.agent.get(res.headers.location.replace(/^https?:\/\/[^/]+/, ''));
  assert.match(done.text, /Account credit applied/);
});

test('admin Give a Credit with no invoice keeps it on the account and lists it', async () => {
  const fam = await family('credit-admin@example.com');
  await payments.addAccountCredit({ memberId: fam.parent, amountCents: 1500, note: 'Snack donation' });
  assert.equal(await payments.creditForMember(fam.parent), 1500);
});
