// A real request: "Add a membership renewal subpage under members on main
// admin portal... send renewal invoice... lock all accounts until
// membership renewal is paid" and "When someone's account is locked
// because of a past due balance they can still log in and see their
// account page and pay... As soon as the balance is paid their account
// will automatically unlock."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `membership-renewal-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `membership-renewal-test-uploads-${process.pid}`);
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
const payments = require('../utils/payments');
const membershipHandbook = require('../utils/membershipHandbook');
const membershipRenewal = require('../utils/membershipRenewal');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

function extractCsrf(html) {
  return /name="csrf-token" content="([^"]*)"/.exec(html)[1];
}

async function loginAs(email, password, next) {
  const res = await request(app).post('/login').type('form').send({ email, password, next });
  return res.headers['set-cookie'];
}

let n = 0;
async function createParentFamily(name) {
  n += 1;
  const fam = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`Renewal Fam ${n}`)).id;
  const code = await generateMemberCode();
  const parentId = (
    await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active, family_id, is_primary_parent) VALUES (?, ?, ?, 'parent', 1, ?, 1) RETURNING id").get(name, code, code, fam)
  ).id;
  const email = `renewal-${n}@example.com`;
  const accountId = (
    await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id").get(parentId, email, hashPassword('testpassword123'))
  ).id;
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, role.id);
  return { parentId, accountId, email };
}

test('renewal year label is the coming school year', () => {
  assert.equal(membershipRenewal.renewalYearLabel('2026-12-13'), '2027–2028');
  assert.equal(membershipRenewal.renewalYearLabel('2027-07-01'), '2027–2028');
});

test('Membership Renewal page: send to every family, lock until paid, paying unlocks', async () => {
  const fam = await createParentFamily('Rena Renew');
  const other = await createParentFamily('Otto Other');
  const admin = await loginAs(process.env.MAIN_ADMIN_EMAIL, process.env.MAIN_ADMIN_PASSWORD, '/main-admin');

  // No fee set yet: the page says so and sending is refused.
  let page = await request(app).get('/main-admin/members/renewal').set('Cookie', admin);
  assert.equal(page.status, 200);
  assert.match(page.text, /Send Renewal Invoice/);
  assert.match(page.text, /Are you sure you want to send all members a renewal invoice\?/);
  assert.match(page.text, /name="lockUntilPaid"/);
  assert.match(page.text, /Set the membership fee first/);
  const nav = await request(app).get('/main-admin/members').set('Cookie', admin);
  assert.match(nav.text, /href="\/main-admin\/members\/renewal"/);

  await membershipHandbook.setPaymentInfo(5000, '', null);
  page = await request(app).get('/main-admin/members/renewal').set('Cookie', admin);
  const send = await request(app)
    .post('/main-admin/members/renewal/send')
    .set('Cookie', admin)
    .type('form')
    .send({ _csrf: extractCsrf(page.text), description: 'Membership Renewal Test Year', lockUntilPaid: '1' });
  assert.match(decodeURIComponent(send.headers.location), /Sent \d+ renewal invoice/);

  const charge = await db.prepare("SELECT * FROM payment_charges WHERE member_id = ? AND source_type = 'membership_renewal'").get(fam.parentId);
  assert.equal(charge.amount_cents, 5000);
  assert.equal(charge.auto_park_family, true);
  assert.ok(await db.prepare("SELECT 1 FROM payment_charges WHERE member_id = ? AND source_type = 'membership_renewal'").get(other.parentId));
  assert.equal((await db.prepare('SELECT status FROM member_accounts WHERE id = ?').get(fam.accountId)).status, 'suspended');
  // The main admin is never locked.
  const master = await db.prepare("SELECT status FROM member_accounts WHERE email = 'mainadmin@coop.local'").get();
  assert.equal(master.status, 'active');

  // Sending again never bills a family twice.
  const again = await request(app)
    .post('/main-admin/members/renewal/send')
    .set('Cookie', admin)
    .type('form')
    .send({ _csrf: extractCsrf(page.text), description: 'Membership Renewal Test Year' });
  assert.match(decodeURIComponent(again.headers.location), /Sent 0 renewal invoices/);

  // Locked parent: can sign in, sees and can pay their account, nothing else.
  const parent = await loginAs(fam.email, 'testpassword123');
  const blocked = await request(app).get('/parent').set('Cookie', parent);
  assert.equal(blocked.status, 302);
  assert.equal(blocked.headers.location, '/accounting?locked=1');
  const acct = await request(app).get('/accounting?locked=1').set('Cookie', parent);
  assert.equal(acct.status, 200);
  assert.match(acct.text, /locked because of a past-due balance/);
  assert.match(acct.text, /Membership Renewal Test Year/);

  const locked = await request(app).get('/main-admin/members?tab=locked').set('Cookie', admin);
  assert.match(locked.text, /Rena Renew/);

  // Paying it unlocks them on the spot.
  await payments.recordPayment(charge.id, 5000, 'manual', null, '');
  assert.equal((await db.prepare('SELECT status FROM member_accounts WHERE id = ?').get(fam.accountId)).status, 'active');
  assert.equal((await request(app).get('/parent').set('Cookie', parent)).status, 200);

  const after = await request(app).get('/main-admin/members/renewal').set('Cookie', admin);
  assert.match(after.text, /Rena Renew/);
  assert.match(after.text, />Paid</);
});
