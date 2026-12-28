// A real request: "On the account page it is showing a new members
// invoice as past due. They have a set number of days before it is due
// ... on the accounts members page it says past due and it shouldn't."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `accounting-list-past-due-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `accounting-list-past-due-test-uploads-${process.pid}`);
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
const payments = require('../utils/payments');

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
    await db.prepare("INSERT INTO members (name, barcode, member_code, member_type, active) VALUES (?, ?, ?, 'parent', 1) RETURNING id").get(name || `Invoice Family ${memberCounter}`, code, code)
  ).id;
  const { hashPassword } = require('../utils/portalAuth');
  await db
    .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text())")
    .run(memberId, `invoice-family-${memberCounter}@example.com`, hashPassword('testpassword123'));
  return memberId;
}


const { todayISO, addDays } = require('../utils/dates');

async function addCharge(memberId, cents, dueDate) {
  await db
    .prepare("INSERT INTO payment_charges (member_id, description, amount_cents, status, due_date) VALUES (?, 'Membership Fee', ?, 'pending', ?)")
    .run(memberId, cents, dueDate);
}

function rowFor(html, name) {
  const re = new RegExp('<tr[^>]*>(?:(?!</tr>)[\\s\\S])*' + name + '(?:(?!</tr>)[\\s\\S])*</tr>');
  const m = re.exec(html);
  assert.ok(m, `row for ${name}`);
  return m[0];
}

test('Accounts list: Past Due only once a charge is past its due date', async () => {
  const admin = await loginAsMainAdmin();
  const today = todayISO();
  const notYet = await createMemberWithAccount('Zed NotYetDue');
  const dueToday = await createMemberWithAccount('Zed DueToday');
  const late = await createMemberWithAccount('Zed PastDueFam');
  const noDate = await createMemberWithAccount('Zed NoDueDate');
  await addCharge(notYet, 2000, addDays(today, 3));
  await addCharge(dueToday, 2000, today);
  await addCharge(late, 2000, addDays(today, -1));
  await addCharge(noDate, 2000, null);

  assert.equal(await payments.pastDueForMember(notYet), 0);
  assert.equal(await payments.pastDueForMember(dueToday), 0);
  assert.equal(await payments.pastDueForMember(late), 2000);
  assert.equal(await payments.pastDueForMember(noDate), 2000);

  for (const url of ['/main-admin/accounting?pageSize=all', '/main-admin/accounting/print']) {
    const page = await request(app).get(url).set('Cookie', admin.cookie);
    assert.equal(page.status, 200, url);
    for (const [name, past] of [['Zed NotYetDue', false], ['Zed DueToday', false], ['Zed PastDueFam', true], ['Zed NoDueDate', true]]) {
      const row = rowFor(page.text, name);
      assert.match(row, /\$20\.00/, `${url} ${name} balance`);
      assert.equal(/>Past Due</.test(row), past, `${url} ${name} past due`);
    }
  }

  const csrf = extractCsrf((await request(app).get('/main-admin/accounting').set('Cookie', admin.cookie)).text);
  const res = await request(app).post('/main-admin/accounting/email-all-past-due-invoices').set('Cookie', admin.cookie).type('form').send({ _csrf: csrf });
  assert.equal(res.status, 302);
  const campaign = await db.prepare("SELECT * FROM email_campaigns WHERE subject = 'Accounting Statement - Balance Due' ORDER BY id DESC").get();
  const recipients = JSON.parse(campaign.recipient_account_ids);
  const acct = async (id) => (await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(id)).id;
  assert.ok(recipients.includes(await acct(late)), 'past due gets the reminder');
  assert.ok(recipients.includes(await acct(noDate)), 'no due date counts as due now');
  assert.ok(!recipients.includes(await acct(notYet)), 'not yet due gets no past-due reminder');
  assert.ok(!recipients.includes(await acct(dueToday)), 'due today is not past due yet');
});
