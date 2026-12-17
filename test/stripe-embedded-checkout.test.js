// A real request: "I don't want members to go to the stripe site to pay.
// I want it fully built into the site and stay in my site." With a
// publishable key set, every online payment opens this site's own
// /pay/checkout/:id page with Stripe's Embedded Checkout inside it.
// Stripe is stubbed (global fetch) - no keys, no network, no money.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `stripe-embedded-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `stripe-embedded-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_fake';
process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_fake';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const payments = require('../utils/payments');
const stripe = require('../utils/stripe');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const calls = [];
let sessionStatus = 'open';
global.fetch = async (url, opts = {}) => {
  calls.push({ url, method: opts.method, body: opts.body || '' });
  const json = (data) => ({ ok: true, status: 200, json: async () => data });
  if (url.endsWith('/checkout/sessions') && opts.method === 'POST') {
    const ref = /client_reference_id=(\d+)/.exec(opts.body)[1];
    const embedded = /ui_mode=embedded_page/.test(opts.body);
    return json({ id: `cs_test_${ref}`, url: embedded ? null : `https://checkout.stripe.com/c/pay/cs_test_${ref}`, client_secret: embedded ? `cs_test_${ref}_secret_abc` : null });
  }
  if (/\/checkout\/sessions\/cs_test_/.test(url)) {
    const ref = /cs_test_(\d+)/.exec(url)[1];
    return json({ id: `cs_test_${ref}`, status: sessionStatus, client_secret: `cs_test_${ref}_secret_abc`, payment_status: sessionStatus === 'complete' ? 'paid' : 'unpaid', payment_intent: 'pi_test_9', client_reference_id: ref, metadata: { checkout_id: ref } });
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

test('the publishable key must match the secret key mode', () => {
  assert.equal(stripe.publishableKey(), 'pk_test_fake');
  assert.equal(stripe.embeddedEnabled(), true);
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_live_wrong_mode';
  assert.equal(stripe.embeddedEnabled(), false);
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_fake';
});

test('Pay Online opens the payment page on this site, with Stripe\'s form embedded; only the payer can open it', async () => {
  await require('../utils/onlinePayments').setEnabled(true);
  const fam = await family('embedded-payer@example.com');
  const c1 = await payments.createCharge(fam.parent, fam.acct, 'manual', null, 'Spring Pottery', 2500);
  const page = await fam.agent.get('/accounting');
  assert.match(page.text, /secure payment page/);

  const pay = await fam.agent.post('/accounting/pay').type('form').send({ _csrf: csrfOf(page.text), chargeIds: [String(c1)] });
  assert.equal(pay.status, 303);
  assert.match(pay.headers.location, /^\/pay\/checkout\/\d+$/, 'stays on this site');
  const body = decodeURIComponent(calls.find((c) => c.url.endsWith('/checkout/sessions')).body);
  assert.match(body, /ui_mode=embedded_page/, 'Stripe renamed "embedded" to "embedded_page"');
  assert.equal(calls.find((c) => c.url.endsWith('/checkout/sessions')).method, 'POST');
  assert.match(body, /return_url=http[^&]*\/pay\/complete\?session_id=\{CHECKOUT_SESSION_ID\}/);
  assert.doesNotMatch(body, /success_url|cancel_url/, 'embedded checkout takes return_url only');

  const checkout = await fam.agent.get(pay.headers.location);
  assert.equal(checkout.status, 200);
  assert.match(checkout.text, /<h1>Secure Payment<\/h1>/);
  assert.match(checkout.text, /Spring Pottery/);
  assert.match(checkout.text, /\$25\.00/);
  assert.match(checkout.text, /Card processing fee/);
  assert.match(checkout.text, /<script src="https:\/\/js\.stripe\.com\/endive\/stripe\.js"><\/script>/);
  assert.match(checkout.text, /data-key="pk_test_fake"/);
  assert.match(checkout.text, /data-secret="cs_test_\d+_secret_abc"/);
  assert.match(checkout.text, /createEmbeddedCheckoutPage/);
  assert.match(checkout.text, /href="\/accounting\?payment=cancelled"/);

  const other = await family('embedded-other@example.com');
  const peek = await other.agent.get(pay.headers.location);
  assert.equal(peek.status, 302);
  assert.equal(peek.headers.location, '/accounting', 'another family can\'t open it');

  // Paid: the page hands off to the return step, which records it once.
  sessionStatus = 'complete';
  const done = await fam.agent.get(pay.headers.location);
  assert.match(done.headers.location, /\/pay\/complete\?session_id=cs_test_\d+$/);
  // A real report: the phone came back from paying on the login page.
  // The Payment Complete page opens even without the login cookie.
  const back = await request(app).get(done.headers.location.replace(/^https?:\/\/[^/]+/, ''));
  assert.equal(back.status, 200);
  assert.match(back.text, /<h1>Payment Complete<\/h1>/);
  assert.match(back.text, /Spring Pottery/);
  assert.match(back.text, /SH-0+\d+/);
  assert.match(back.text, /emailed to your family/);
  assert.equal(await payments.amountPaidForCharge(c1), 2500);
  // ...and the family gets their paid invoice by email, exactly once.
  const sent = await db.prepare("SELECT * FROM email_campaigns WHERE subject LIKE 'Payment Received - Paid Invoice%'").all();
  assert.equal(sent.length, 1);
  assert.ok(JSON.parse(sent[0].recipient_account_ids).includes(fam.acct));
  assert.match(sent[0].body_html, /Spring Pottery/);
  assert.match(sent[0].body_html, /PAID/);
  assert.match(sent[0].body_html, /\$25\.00/);
  await request(app).get(done.headers.location.replace(/^https?:\/\/[^/]+/, ''));
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM email_campaigns WHERE subject LIKE 'Payment Received - Paid Invoice%'").get()).n, 1);
  assert.equal((await request(app).get('/pay/complete?session_id=cs_test_nope')).status, 200, 'an unknown session shows a status page, nothing else');

  // A real report: "when i clicked go back to account it redirected me
  // to the log in page." Signed out, the button signs the payer back in -
  // once, straight to their account.
  const phone = request.agent(app);
  const completeUrl = done.headers.location.replace(/^https?:\/\/[^/]+/, '');
  const shown = await phone.get(completeUrl);
  const resume = /href="(\/pay\/resume\?[^"]+)">Back to My Account</.exec(shown.text);
  assert.ok(resume, 'signed-out button goes through the one-time sign-in');
  const resumeUrl = resume[1].replace(/&amp;/g, '&');
  const signedBack = await phone.get(resumeUrl);
  assert.equal(signedBack.headers.location, '/accounting');
  const acct = await phone.get('/accounting');
  assert.equal(acct.status, 200, 'back in the member account, no login page');
  assert.match(acct.text, /Spring Pottery/);
  // Payments log: method just "Stripe", plus a Total column with the card fee.
  assert.match(acct.text, /<th>Method<\/th>/);
  assert.match(acct.text, /<td>Stripe<\/td>/);
  assert.doesNotMatch(acct.text, /Paid online by card \(Stripe\)/);
  const fee = (await db.prepare("SELECT fee_cents FROM stripe_checkouts WHERE session_id = ?").get(/session_id=([^&]+)/.exec(completeUrl)[1])).fee_cents;
  assert.ok(fee > 0);
  assert.ok(acct.text.includes(payments.formatCents(2500 + fee)), 'total with card fee shown');
  const again = await request(app).get(resumeUrl);
  assert.equal(again.headers.location, '/login?next=%2Faccounting', 'works only once');
  // A signed-in payer just goes straight to their account.
  assert.match((await fam.agent.get(completeUrl)).text, /href="\/accounting">Back to My Account</);
  sessionStatus = 'open';
});

test('without a publishable key members still go to Stripe\'s own page', async () => {
  delete process.env.STRIPE_PUBLISHABLE_KEY;
  try {
    const fam = await family('hosted-payer@example.com');
    const c1 = await payments.createCharge(fam.parent, fam.acct, 'manual', null, 'Hosted Fee', 1000);
    const page = await fam.agent.get('/accounting');
    const pay = await fam.agent.post('/accounting/pay').type('form').send({ _csrf: csrfOf(page.text), chargeIds: [String(c1)] });
    assert.match(pay.headers.location, /^https:\/\/checkout\.stripe\.com\//);
  } finally {
    process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_fake';
  }
});

test('every Stripe request pins the API version; a test-mode failure shows Stripe\'s reason', async () => {
  const stripeApi = require('../utils/stripe');
  const seen = [];
  const prev = global.fetch;
  global.fetch = async (url, opts = {}) => {
    seen.push(opts.headers || {});
    return { ok: false, status: 400, json: async () => ({ error: { message: 'The ui_mode value is no longer supported.' } }) };
  };
  try {
    await assert.rejects(stripeApi.createCheckoutSession({ mode: 'payment' }));
    assert.equal(seen[0]['Stripe-Version'], '2026-11-18.endive');
    const fam = await family('error-payer@example.com');
    const c1 = await payments.createCharge(fam.parent, fam.acct, 'manual', null, 'Error Fee', 1000);
    global.fetch = prev;
    const page = await fam.agent.get('/accounting');
    global.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'The ui_mode value is no longer supported.' } }) });
    const pay = await fam.agent.post('/accounting/pay').type('form').send({ _csrf: csrfOf(page.text), chargeIds: [String(c1)] });
    const shown = await fam.agent.get(pay.headers.location);
    assert.match(shown.text, /Test mode - Stripe said: The ui_mode value is no longer supported\./);
  } finally {
    global.fetch = prev;
  }
});

test('the Pay Online card: full-page form, amounts in pills, info note and Pay button', async () => {
  const fam = await family('card-payer@example.com');
  await payments.createCharge(fam.parent, fam.acct, 'manual', null, 'Card Fee', 1000);
  const page = await fam.agent.get('/accounting');
  assert.match(page.text, /class="pay-now-form" data-no-background/);
  assert.match(page.text, /class="pay-now-head"/);
  assert.match(page.text, /#icon-credit-card/);
  assert.match(page.text, /class="pay-now-total-pill" data-pay-total/);
  assert.match(page.text, /class="pay-now-info"/);
  assert.match(page.text, /class="pay-now-btn" data-pay-button/);
});

test('Stripe sends the family back to the exact site address they paid from, so the payment stays in the same app window', () => {
  const { checkoutOrigin } = require('../utils/onlinePayments');
  const req = (host) => ({ get: () => host, protocol: 'http' });
  const saved = process.env.URL;
  process.env.URL = 'https://sanfordhomeschoolers.netlify.app';
  try {
    assert.equal(checkoutOrigin(req('sanfordhomeschoolers.com')), 'https://sanfordhomeschoolers.com', 'not the Netlify address');
    assert.equal(checkoutOrigin(req('www.sanfordhomeschoolers.com')), 'https://www.sanfordhomeschoolers.com');
    assert.equal(checkoutOrigin(req('127.0.0.1:3000')), 'http://127.0.0.1:3000');
  } finally {
    if (saved === undefined) delete process.env.URL;
    else process.env.URL = saved;
  }
});

test('the one-time sign-in expires 30 minutes after paying and never signs in an admin', async () => {
  const fam = await family('resume-late@example.com');
  await db.prepare("INSERT INTO stripe_checkouts (account_id, member_id, charges_json, amount_cents, fee_cents, session_id, status, completed_at) VALUES (?, ?, '[]', 100, 0, 'cs_late', 'completed', '2000-01-01 00:00:00')").run(fam.acct, fam.parent);
  assert.equal((await request(app).get('/pay/resume?session_id=cs_late')).headers.location, '/login?next=%2Faccounting');
  const adm = await family('resume-admin@example.com');
  await db.prepare("INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = 'main_admin'))").run(adm.acct);
  await db.prepare("INSERT INTO stripe_checkouts (account_id, member_id, charges_json, amount_cents, fee_cents, session_id, status, completed_at) VALUES (?, ?, '[]', 100, 0, 'cs_admin', 'completed', now_text())").run(adm.acct, adm.parent);
  assert.equal((await request(app).get('/pay/resume?session_id=cs_admin')).headers.location, '/login?next=%2Faccounting');
  assert.equal((await request(app).get('/pay/resume?session_id=cs_nothing')).headers.location, '/login?next=%2Faccounting');
});
