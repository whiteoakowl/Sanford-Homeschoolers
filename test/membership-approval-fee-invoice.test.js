// A real request: "Someone just requested membership and it has been
// approved. It is not showing the membership fee invoice on their
// account." Approving bills the Membership Fee once per family, to the
// family's billing parent; and a one-time catch-up bills families
// approved in the week before this shipped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `membership-fee-invoice-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `membership-fee-invoice-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const membershipHandbook = require('../utils/membershipHandbook');
const membershipApprovals = require('../utils/membershipApprovals');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

async function pendingFamily(name) {
  const fam = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`${name} Family`)).id;
  const mom = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, is_primary_parent, active) VALUES (?, ?, 'parent', ?, 1, 1) RETURNING id").get(`${name} Mom`, `${name}-mom`, fam)).id;
  const dad = (await db.prepare("INSERT INTO members (name, barcode, member_type, family_id, active) VALUES (?, ?, 'parent', ?, 1) RETURNING id").get(`${name} Dad`, `${name}-dad`, fam)).id;
  const momAcct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, ?, 'x', 'pending') RETURNING id").get(mom, `${name}-mom@test.local`)).id;
  const dadAcct = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status) VALUES (?, ?, 'x', 'pending') RETURNING id").get(dad, `${name}-dad@test.local`)).id;
  return { mom, dad, momAcct, dadAcct };
}
const feeCharges = (memberId) => db.prepare("SELECT * FROM payment_charges WHERE member_id = ? AND source_type = 'membership_fee'").all(memberId);

test('approving a membership request adds the membership fee invoice, once per family', async () => {
  await membershipHandbook.setPaymentInfo(5000, 'Pay by check', null);
  const fam = await pendingFamily('Newby');

  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = login.headers['set-cookie'];
  const page = await request(app).get('/main-admin/members?tab=approvals').set('Cookie', cookie);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  const res = await request(app).post(`/main-admin/members/approvals/${fam.dadAcct}/approve`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.equal(res.status, 302);
  assert.match(decodeURIComponent(res.headers.location), /Membership fee invoice added/);

  // Billed to the family's primary parent, not the dad who was approved.
  const charges = await feeCharges(fam.mom);
  assert.equal(charges.length, 1);
  assert.equal(Number(charges[0].amount_cents), 5000);
  assert.equal(charges[0].status, 'pending');
  assert.ok(charges[0].due_date);
  assert.equal((await feeCharges(fam.dad)).length, 0);

  // The other parent's approval doesn't bill the family again.
  await membershipApprovals.approveRequest(fam.momAcct, null);
  assert.equal((await feeCharges(fam.mom)).length, 1);
});

test('no membership fee set means no invoice', async () => {
  await membershipHandbook.setPaymentInfo(0, '', null);
  const fam = await pendingFamily('Freebie');
  await membershipApprovals.approveRequest(fam.momAcct, null);
  assert.equal((await feeCharges(fam.mom)).length, 0);
});

test('the one-time catch-up bills only families approved in the last week', async () => {
  await membershipHandbook.setPaymentInfo(5000, '', null);
  await db.prepare("DELETE FROM app_settings WHERE key = 'backfill_membership_fee_invoices_v1'").run();
  const recent = await pendingFamily('Recent');
  const old = await pendingFamily('Oldtimer');
  await db.prepare("UPDATE member_accounts SET status = 'active', created_at = to_char((now() - interval '3 days') at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS'), approved_at = to_char((now() - interval '2 days') at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?").run(recent.momAcct);
  await db.prepare("UPDATE member_accounts SET status = 'active', created_at = '2025-01-01 12:00:00', approved_at = '2025-01-05 12:00:00' WHERE id = ?").run(old.momAcct);
  // A login an admin created directly for an existing member (approved
  // the moment it was created) is not a membership request.
  const existing = await pendingFamily('Existing');
  await db.prepare("UPDATE member_accounts SET status = 'active', approved_at = created_at WHERE id = ?").run(existing.momAcct);
  // Earlier tests' families are out of the picture.
  await db.prepare("UPDATE member_accounts SET approved_at = '2025-01-01 00:00:00' WHERE email LIKE 'Freebie-%' OR email LIKE 'Newby-%'").run();

  assert.equal(await membershipApprovals.backfillRecentMembershipFeeInvoices(), 1);
  assert.equal((await feeCharges(recent.mom)).length, 1);
  assert.equal((await feeCharges(old.mom)).length, 0);
  assert.equal((await feeCharges(existing.mom)).length, 0);
  assert.equal(await membershipApprovals.backfillRecentMembershipFeeInvoices(), 0);
});

test('Membership Fee & Payment settings pick how many days after approval the invoice is due', async () => {
  const login = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD, next: '/main-admin' });
  const cookie = login.headers['set-cookie'];
  let page = await request(app).get('/main-admin/members?tab=settings&settingsTab=fee-payment').set('Cookie', cookie);
  assert.match(page.text, /name="dueDays"/);
  assert.match(page.text, /<option value="30" selected>30 days after approval/);
  const csrf = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  await request(app).post('/main-admin/members/settings/payment').set('Cookie', cookie).type('form').send({ _csrf: csrf, feeDollars: '75', categoryId: '', instructions: '', dueDays: '7' });
  page = await request(app).get('/main-admin/members?tab=settings&settingsTab=fee-payment').set('Cookie', cookie);
  assert.match(page.text, /<option value="7" selected>7 days after approval/);

  const fam = await pendingFamily('Weekly');
  await membershipApprovals.approveRequest(fam.momAcct, null);
  const [charge] = await feeCharges(fam.mom);
  assert.equal(Number(charge.amount_cents), 7500);
  assert.equal(charge.due_date, new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
});
