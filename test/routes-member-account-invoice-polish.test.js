// Coverage for a real request batch: "Main admin portal, accounts, click
// account icon next to member. On each invoice on the table, it should
// only say the name of the event on the invoice, it should not say
// event registration... Remove record payment and red delete button on
// invoices that have been paid. Be able to click on each invoice name
// and view the invoice." "Add print button to member account pages on
// parent portal and main admin portal."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `member-account-invoice-polish-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `member-account-invoice-polish-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.ADMIN_USERNAME = 'testadmin';
process.env.ADMIN_PASSWORD = 'testpassword123';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

function extractCsrf(html) {
  return /name="csrf-token" content="([^"]*)"/.exec(html)[1];
}

async function loginAsMainAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/main-admin').set('Cookie', cookie);
  return { cookie, csrfToken: extractCsrf(page.text) };
}

let memberCounter = 0;
async function createMemberWithAccount(name) {
  memberCounter += 1;
  const code = await generateMemberCode();
  const memberId = (
    await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES (?, ?, ?, 'parent', 1) RETURNING id").get(name || `Invoice Polish Family ${memberCounter}`, code, code)
  ).id;
  await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(memberId, `invoice-polish-${memberCounter}@example.com`, hashPassword('testpassword123'));
  return memberId;
}

test('Member account page: invoice name is a clickable link to the invoice, and Print button is present', async () => {
  const admin = await loginAsMainAdmin();
  const memberId = await createMemberWithAccount();
  const newInvoicePage = await request(app).get(`/main-admin/accounting/invoices/new?memberId=${memberId}`).set('Cookie', admin.cookie);
  await request(app)
    .post('/main-admin/accounting/invoices')
    .set('Cookie', admin.cookie)
    .type('form')
    .send({ memberId: String(memberId), description: 'Fall Festival', amount: '10.00', _csrf: extractCsrf(newInvoicePage.text) });
  const charge = await db.prepare('SELECT * FROM payment_charges WHERE member_id = ?').get(memberId);

  const memberPage = await request(app).get(`/main-admin/accounting/members/${memberId}`).set('Cookie', admin.cookie);
  assert.equal(memberPage.status, 200);
  assert.match(memberPage.text, new RegExp(`<a href="/main-admin/accounting/invoices/${charge.id}/edit">Fall Festival</a>`));
  assert.match(memberPage.text, new RegExp(`class="icon-btn" href="/main-admin/accounting/members/${memberId}/print[^"]*" target="_blank" aria-label="Print"`));
});

test('Member account page: a paid invoice drops Record Payment and the red Delete icon, keeping Edit and Cancel', async () => {
  const admin = await loginAsMainAdmin();
  const memberId = await createMemberWithAccount();
  const newInvoicePage = await request(app).get(`/main-admin/accounting/invoices/new?memberId=${memberId}`).set('Cookie', admin.cookie);
  await request(app)
    .post('/main-admin/accounting/invoices')
    .set('Cookie', admin.cookie)
    .type('form')
    .send({ memberId: String(memberId), description: 'Workshop Fee', amount: '30.00', _csrf: extractCsrf(newInvoicePage.text) });
  const charge = await db.prepare('SELECT * FROM payment_charges WHERE member_id = ?').get(memberId);

  const beforePay = await request(app).get(`/main-admin/accounting/members/${memberId}`).set('Cookie', admin.cookie);
  assert.match(beforePay.text, /Record Payment/);
  assert.match(beforePay.text, new RegExp(`aria-label="Delete invoice #${charge.id}"`));

  const memberPage = await request(app).get(`/main-admin/accounting/members/${memberId}`).set('Cookie', admin.cookie);
  await request(app)
    .post(`/main-admin/accounting/charges/${charge.id}/payments`)
    .set('Cookie', admin.cookie)
    .type('form')
    .send({ direction: 'payment', amount: '30.00', _csrf: extractCsrf(memberPage.text) });

  const afterPay = await request(app).get(`/main-admin/accounting/members/${memberId}`).set('Cookie', admin.cookie);
  assert.doesNotMatch(afterPay.text, /Record Payment/, 'a fully paid invoice should not offer Record Payment anymore');
  assert.doesNotMatch(afterPay.text, new RegExp(`aria-label="Delete invoice #${charge.id}"`), 'a fully paid invoice should not offer to delete its own payment history');
  assert.match(afterPay.text, new RegExp(`aria-label="Edit invoice #${charge.id}"`), 'Edit should still be available on a paid invoice');
  assert.match(afterPay.text, /Cancel/, 'Cancel should still be available on a paid invoice');
});

// A later real request: "Print button should be an icon. And pdf icons
// should both be next to account year dropdown on the same row. Amount
// due on the far right on the same row." - the text Print button became
// an icon link, alongside the year dropdown and the PDF icon.
test('Parent Portal Accounting page has a Print icon next to the Account Year dropdown', async () => {
  const familyId = (await db.prepare("INSERT INTO families (name) VALUES ('PrintBtnFamily') RETURNING id").get()).id;
  const code = await generateMemberCode();
  const memberId = (
    await db
      .prepare("INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES ('Print Btn Parent', ?, ?, 'parent', ?, 1, 1) RETURNING id")
      .get(code, code, familyId)
  ).id;
  const email = 'print-btn-parent@example.com';
  await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(memberId, email, hashPassword('testpassword123'));
  const loginRes = await request(app).post('/login').type('form').send({ email, password: 'testpassword123', next: '/accounting' });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get('/accounting').set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /class="icon-btn accounting-toolbar-print no-print" href="\/accounting\/print" target="_blank" aria-label="Print"/);
  assert.match(page.text, /accounting-toolbar-pdf/);
  assert.match(page.text, /accounting-toolbar-year-form/);
});

test('Data cleanup migration: an existing event-registration charge with the old verbose "Event Registration" description is stripped down to just the event title', async () => {
  const memberId = await createMemberWithAccount();
  const eventId = (await db.prepare("INSERT INTO events (title, slug, starts_at, ends_at) VALUES ('Fall Carnival', 'fall-carnival-cleanup-test', now_text(), now_text()) RETURNING id").get()).id;
  await db
    .prepare("INSERT INTO payment_charges (member_id, source_type, source_id, description, amount_cents) VALUES (?, 'event_registration', ?, 'Event Registration - Fall Carnival', 1500)")
    .run(memberId, eventId);
  await db
    .prepare("INSERT INTO payment_charges (member_id, source_type, source_id, description, amount_cents) VALUES (?, 'manual', NULL, 'Event Registration fee waived (manual note)', 0)")
    .run(memberId);

  // Re-apply the cleanup migration's own statement directly (it already
  // ran once at db bootstrap for this test db, so this just re-confirms
  // the exact SQL is idempotent and correctly scoped - a 'manual' charge
  // that merely mentions the phrase must not be touched).
  await db.prepare(
    `update payment_charges
     set description = trim(regexp_replace(description, '^Event Registration\\s*[-:–—]*\\s*', '', 'i'))
     where source_type = 'event_registration'
       and description ~* '^Event Registration'
       and trim(regexp_replace(description, '^Event Registration\\s*[-:–—]*\\s*', '', 'i')) <> ''`
  ).run();

  const cleaned = await db.prepare("SELECT description FROM payment_charges WHERE source_type = 'event_registration' AND member_id = ?").get(memberId);
  assert.equal(cleaned.description, 'Fall Carnival');
  const untouched = await db.prepare("SELECT description FROM payment_charges WHERE source_type = 'manual' AND member_id = ?").get(memberId);
  assert.equal(untouched.description, 'Event Registration fee waived (manual note)', 'a manual charge that merely mentions the phrase should be left alone');
});

// A real request: "Print button should be an icon next to the pdf button.
// Add invoice, add payment and add credit/adjustment should be buttons
// side by side at the top of the page. There should be a drop down menu
// next to pdf and print icons for choosing a fiscal year, including all."
test('Member account page: PDF/Print icons, fiscal year menu, and the three Add buttons', async () => {
  const admin = await loginAsMainAdmin();
  const memberId = await createMemberWithAccount();
  const fy = await db.prepare("INSERT INTO fiscal_years (start_date, end_date) VALUES ('2019-08-01', '2020-07-31') RETURNING id").get();
  const page = await request(app).get(`/main-admin/accounting/members/${memberId}`).set('Cookie', admin.cookie);
  const tools = page.text.slice(page.text.indexOf('acct-member-tools'), page.text.indexOf('</select>', page.text.indexOf('acct-member-tools')));
  assert.ok(tools.indexOf('#icon-pdf') < tools.indexOf('#icon-printer'));
  assert.match(tools, /<option value="all"[^>]*>All Years<\/option>/);
  assert.match(tools, new RegExp(`<option value="fy${fy.id}"[^>]*>Fiscal Year 2019-2020</option>`));
  assert.match(page.text, /acct-member-add-row[\s\S]*?\+ Add Invoice[\s\S]*?\+ Add Payment[\s\S]*?\+ Add Credit\/Adjustment/);

  // A fiscal year narrows the tables to dates inside it.
  const charge = (await db.prepare("INSERT INTO payment_charges (member_id, source_type, description, amount_cents, created_at) VALUES (?, 'manual', 'Old Year Fee', 500, '2020-01-15 10:00:00') RETURNING id").get(memberId)).id;
  const inFy = await request(app).get(`/main-admin/accounting/members/${memberId}?year=fy${fy.id}`).set('Cookie', admin.cookie);
  assert.match(inFy.text, /Old Year Fee/);
  const all = await request(app).get(`/main-admin/accounting/members/${memberId}?year=all`).set('Cookie', admin.cookie);
  assert.match(all.text, /Old Year Fee/);
  const thisYear = await request(app).get(`/main-admin/accounting/members/${memberId}?year=${new Date().getFullYear()}`).set('Cookie', admin.cookie);
  assert.doesNotMatch(thisYear.text, /Old Year Fee/);
  await db.prepare('DELETE FROM payment_charges WHERE id = ?').run(charge);
  await db.prepare('DELETE FROM fiscal_years WHERE id = ?').run(fy.id);
});

test('Add Invoice from the member page returns to the member page after saving', async () => {
  const admin = await loginAsMainAdmin();
  const memberId = await createMemberWithAccount();
  const form = await request(app).get(`/main-admin/accounting/invoices/new?memberId=${memberId}&back=member`).set('Cookie', admin.cookie);
  assert.match(form.text, /name="back" value="member"/);
  const res = await request(app)
    .post('/main-admin/accounting/invoices')
    .set('Cookie', admin.cookie)
    .type('form')
    .send({ memberId: String(memberId), description: 'Back Fee', amount: '5.00', back: 'member', _csrf: extractCsrf(form.text) });
  assert.match(res.headers.location, new RegExp(`^/main-admin/accounting/members/${memberId}\\?`));
});

// A real request: "When deleting invoices, payments, adjustments and
// credits ... Should not refresh the page" and "When you delete these
// accounting items off the members account page it should also delete
// them on the subpages for invoices, payments, credits".
test('Deleting from the member page answers JSON and the item is gone from every subpage', async () => {
  const admin = await loginAsMainAdmin();
  const memberId = await createMemberWithAccount('Ajax Delete Family');
  const chargeId = (await db.prepare("INSERT INTO payment_charges (member_id, source_type, description, amount_cents) VALUES (?, 'manual', 'Ajax Fee', 4000) RETURNING id").get(memberId)).id;
  const payId = (await db.prepare("INSERT INTO payment_payments (charge_id, amount_cents, method, note) VALUES (?, 1234, 'manual', 'ajax-pay') RETURNING id").get(chargeId)).id;
  const creditId = (await db.prepare("INSERT INTO payment_payments (charge_id, amount_cents, method, note, adjustment_type) VALUES (?, -777, 'manual', 'ajax-credit', 'credit') RETURNING id").get(chargeId)).id;

  const page = await request(app).get(`/main-admin/accounting/members/${memberId}?year=all`).set('Cookie', admin.cookie);
  assert.match(page.text, new RegExp(`payments/${payId}/delete" class="inline-block-form" data-ajax-delete`));
  const csrf = extractCsrf(page.text);
  const send = (url) => request(app).post(url).set('Cookie', admin.cookie).set('Accept', 'application/json').type('form').send({ back: 'member', _csrf: csrf });

  const delPay = await send(`/main-admin/accounting/payments/${payId}/delete`);
  assert.equal(delPay.status, 200);
  assert.deepEqual(delPay.body, { ok: true });
  const delCredit = await send(`/main-admin/accounting/payments/${creditId}/delete`);
  assert.equal(delCredit.status, 200);

  const payments = await request(app).get('/main-admin/accounting/payments?pageSize=all').set('Cookie', admin.cookie);
  assert.doesNotMatch(payments.text, new RegExp(`payments/${payId}/delete`));
  const adjustments = await request(app).get('/main-admin/accounting/adjustments?refundsPageSize=all').set('Cookie', admin.cookie);
  assert.doesNotMatch(adjustments.text, new RegExp(`payments/${creditId}/delete`));

  const delInvoice = await send(`/main-admin/accounting/invoices/${chargeId}/delete`);
  assert.deepEqual(delInvoice.body, { ok: true });
  const invoices = await request(app).get('/main-admin/accounting/invoices?pageSize=all').set('Cookie', admin.cookie);
  assert.doesNotMatch(invoices.text, new RegExp(`invoices/${chargeId}/delete`));
  const again = await send(`/main-admin/accounting/invoices/${chargeId}/delete`);
  assert.equal(again.status, 404);
});

// A real request: "Main admin portal adjustments page should have a
// credit section for giving someone a credit".
test('Adjustments page: Give a Credit records a credit on an open invoice and lists it under Credits', async () => {
  const admin = await loginAsMainAdmin();
  const memberId = await createMemberWithAccount('Credit Section Family');
  const chargeId = (await db.prepare("INSERT INTO payment_charges (member_id, source_type, description, amount_cents) VALUES (?, 'manual', 'Credit Fee', 5000) RETURNING id").get(memberId)).id;
  const page = await request(app).get('/main-admin/accounting/adjustments').set('Cookie', admin.cookie);
  assert.match(page.text, /<h2>Credits<\/h2>/);
  assert.match(page.text, /action="\/main-admin\/accounting\/credits"/);

  const open = await request(app).get(`/main-admin/accounting/members/${memberId}/open-charges.json`).set('Cookie', admin.cookie);
  assert.equal(open.body.charges[0].id, chargeId);

  const res = await request(app)
    .post('/main-admin/accounting/credits')
    .set('Cookie', admin.cookie)
    .type('form')
    .send({ memberId: String(memberId), chargeId: String(chargeId), amount: '12.50', note: 'Volunteer thanks', _csrf: extractCsrf(page.text) });
  assert.match(res.headers.location, /adjustments\?notice=/);
  const row = await db.prepare('SELECT * FROM payment_payments WHERE charge_id = ?').get(chargeId);
  assert.equal(row.amount_cents, -1250);
  assert.equal(row.adjustment_type, 'credit');

  const after = await request(app).get('/main-admin/accounting/adjustments').set('Cookie', admin.cookie);
  const creditsSection = after.text.slice(after.text.indexOf('<h2>Credits</h2>'), after.text.indexOf('<h2>Refunds</h2>'));
  assert.match(creditsSection, /Volunteer thanks/);
});

// A real request: "Add pdf and print icons side by side on the same row on
// all accounting pages for main admin and members." and the Profit and
// Loss date row: From, To and Apply on one row.
test('Every accounting page has the PDF + Print icon pair, and ?pdf=1 returns a PDF', async () => {
  const admin = await loginAsMainAdmin();
  for (const u of ['adjustments', 'categories', 'invoices', 'logs', 'payments', 'receipts', 'refunds', 'reports', 'reports/profit-and-loss', 'reports/cash-flow', 'reports/balance-sheet', 'transactions']) {
    const page = await request(app).get(`/main-admin/accounting/${u}`).set('Cookie', admin.cookie);
    assert.equal(page.status, 200, u);
    assert.match(page.text, new RegExp(`class="acct-page-icons no-print">\\s*<a class="icon-btn" href="/main-admin/accounting/${u}\\?pdf=1"[\\s\\S]*?#icon-printer`), u);
  }
  const pl = await request(app).get('/main-admin/accounting/reports/profit-and-loss').set('Cookie', admin.cookie);
  assert.match(pl.text, /class="acct-date-filter">[\s\S]*?name="startDate"[\s\S]*?name="endDate"[\s\S]*?>Apply<\/button>/);
  const pdf = await request(app).get('/main-admin/accounting/reports/profit-and-loss?pdf=1').set('Cookie', admin.cookie);
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers['content-type'], /application\/pdf/);
});

// A real request: "Receipts, there should be an add a receipt button on
// that page and be able to link it to a transaction. Transaction page be
// able to link a receipt that has been uploaded. Should be able to take a
// picture of the receipt or upload the image or pdf file."
test('Receipts: add a photo or PDF, link it from Receipts or from Transactions', async () => {
  const admin = await loginAsMainAdmin();
  const page = await request(app).get('/main-admin/accounting/receipts').set('Cookie', admin.cookie);
  assert.match(page.text, /\+ Add Receipt/);
  assert.match(page.text, /name="receiptPhoto" accept="image\/\*" capture="environment"/);
  assert.match(page.text, /name="receipt" accept="image\/\*,application\/pdf,\.pdf"/);
  const csrf = extractCsrf(page.text);
  const txn = (await db.prepare("INSERT INTO accounting_transactions (type, name, transaction_date, amount_cents) VALUES ('expense', 'Craft Supplies', '2026-11-02', 4210) RETURNING id").get()).id;
  const txn2 = (await db.prepare("INSERT INTO accounting_transactions (type, name, transaction_date, amount_cents) VALUES ('expense', 'Paper Order', '2026-11-03', 999) RETURNING id").get()).id;

  // A PDF uploaded with no transaction waits under Not Linked Yet.
  const pdfRes = await request(app)
    .post('/main-admin/accounting/receipts?_csrf=' + encodeURIComponent(csrf))
    .set('Cookie', admin.cookie)
    .field('_csrf', csrf)
    .field('label', 'Staples PDF receipt')
    .attach('receipt', Buffer.from('%PDF-1.4\n%%EOF'), { filename: 'staples.pdf', contentType: 'application/pdf' });
  assert.match(pdfRes.headers.location, /notice=Receipt%20added/);
  const unlinked = await db.prepare("SELECT * FROM accounting_receipts WHERE label = 'Staples PDF receipt'").get();
  assert.equal(unlinked.receipt_content_type, 'application/pdf');
  const listed = await request(app).get('/main-admin/accounting/receipts').set('Cookie', admin.cookie);
  assert.match(listed.text, /Not Linked Yet[\s\S]*Staples PDF receipt/);
  const file = await request(app).get(`/main-admin/accounting/receipts/${unlinked.id}/file`).set('Cookie', admin.cookie);
  assert.equal(file.status, 200);

  // Transactions page offers it, and linking moves it onto the transaction.
  const txPage = await request(app).get('/main-admin/accounting/transactions').set('Cookie', admin.cookie);
  assert.match(txPage.text, new RegExp(`<option value="${unlinked.id}">Staples PDF receipt</option>`));
  await request(app).post(`/main-admin/accounting/transactions/${txn}/receipt?_csrf=` + encodeURIComponent(csrf)).set('Cookie', admin.cookie).field('_csrf', csrf).field('receiptId', String(unlinked.id));
  const linked = await db.prepare('SELECT * FROM accounting_transactions WHERE id = ?').get(txn);
  assert.equal(linked.receipt_key, unlinked.receipt_key);
  assert.equal(await db.prepare('SELECT id FROM accounting_receipts WHERE id = ?').get(unlinked.id), undefined);

  // A camera photo with a transaction chosen links straight away.
  await request(app)
    .post('/main-admin/accounting/receipts?_csrf=' + encodeURIComponent(csrf))
    .set('Cookie', admin.cookie)
    .field('_csrf', csrf)
    .field('transactionId', String(txn2))
    .attach('receiptPhoto', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), { filename: 'photo.jpg', contentType: 'image/jpeg' });
  assert.ok((await db.prepare('SELECT receipt_key FROM accounting_transactions WHERE id = ?').get(txn2)).receipt_key);

  // Link from the Receipts page's own menu.
  await request(app).post('/main-admin/accounting/receipts?_csrf=' + encodeURIComponent(csrf)).set('Cookie', admin.cookie).field('_csrf', csrf).attach('receipt', Buffer.from([0x89, 0x50]), { filename: 'r.png', contentType: 'image/png' });
  const r2 = await db.prepare("SELECT * FROM accounting_receipts WHERE receipt_name = 'r.png'").get();
  await request(app).post(`/main-admin/accounting/receipts/${r2.id}/link`).set('Cookie', admin.cookie).type('form').send({ transactionId: String(txn2), _csrf: csrf });
  assert.equal((await db.prepare('SELECT receipt_name FROM accounting_transactions WHERE id = ?').get(txn2)).receipt_name, 'r.png');
});

// A real request: "Be able to delete rows from accounting log with trash
// icon. Select all button and check boxes on the left of each line item to
// delete multiple."
test('Accounting Logs: trash one row, or delete several selected rows', async () => {
  const admin = await loginAsMainAdmin();
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    ids.push((await db.prepare("INSERT INTO audit_log (action, target_type, target_id, detail) VALUES ('payment_recorded', 'payment_charge', 1, ?) RETURNING id").get(`log-row-${i}`)).id);
  }
  const other = (await db.prepare("INSERT INTO audit_log (action, target_type, target_id, detail) VALUES ('member_added', 'member', 1, 'not accounting') RETURNING id").get()).id;
  const page = await request(app).get('/main-admin/accounting/logs?pageSize=all').set('Cookie', admin.cookie);
  assert.match(page.text, /id="logs-select-all"/);
  assert.match(page.text, new RegExp(`name="ids" value="${ids[0]}" form="logs-bulk-form"`));
  assert.match(page.text, new RegExp(`/main-admin/accounting/logs/${ids[0]}/delete" class="inline-block-form" data-ajax-delete`));
  const csrf = extractCsrf(page.text);
  const one = await request(app).post(`/main-admin/accounting/logs/${ids[0]}/delete`).set('Cookie', admin.cookie).set('Accept', 'application/json').type('form').send({ _csrf: csrf });
  assert.deepEqual(one.body, { ok: true });
  const bulk = await request(app)
    .post('/main-admin/accounting/logs/bulk-delete')
    .set('Cookie', admin.cookie)
    .set('Accept', 'application/json')
    .type('form')
    .send(`ids=${ids[1]}&ids=${ids[2]}&ids=${other}&_csrf=${encodeURIComponent(csrf)}`);
  assert.equal(bulk.body.removed, 2);
  assert.ok(await db.prepare('SELECT id FROM audit_log WHERE id = ?').get(other), 'non-accounting rows are never deleted here');
});
