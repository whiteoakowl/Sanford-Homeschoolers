// Co-op Admin > Co-op Accounting > Co-op Enrollment Fees: one automatic
// invoice per family per semester, a due date, the lock option, and the
// billed/paid list with MM/DD/YYYY dates (utils/coopEnrollmentFees.js,
// routes/admin-coop-accounting.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `coop-enrollment-fees-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `coop-enrollment-fees-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');
const payments = require('../utils/payments');
const fees = require('../utils/coopEnrollmentFees');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

function extractCsrf(html) {
  return /name="csrf-token" content="([^"]*)"/.exec(html)[1];
}

async function loginAsAdmin() {
  const loginRes = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  return loginRes.headers['set-cookie'];
}

let counter = 0;
async function createFamily() {
  counter += 1;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`Fee Family ${counter}`)).id;
  const add = async (name, type, primary) => {
    const code = await generateMemberCode();
    return (
      await db
        .prepare('INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, ?, ?, ?, 1) RETURNING id')
        .get(name, code, code, type, familyId, primary ? 1 : 0)
    ).id;
  };
  const parentId = await add(`Parent Fee${counter}`, 'parent', true);
  const kid1 = await add(`Kid A Fee${counter}`, 'student', false);
  const kid2 = await add(`Kid B Fee${counter}`, 'student', false);
  return { parentId, kid1, kid2 };
}

async function createSemester(title) {
  return (await db.prepare('INSERT INTO semesters (title) VALUES (?) RETURNING id').get(title)).id;
}
async function createClass(semesterId, name) {
  return (await db.prepare("INSERT INTO classes (day, hour_position, class_name, semester_id, registration_open) VALUES ('monday', 1, ?, ?, 1) RETURNING id").get(name, semesterId)).id;
}
async function enroll(classId, studentId) {
  await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(classId, studentId);
}

test('bills each family once per semester, on the billing parent, with the due date', async () => {
  const semesterId = await createSemester('Fee Spring A');
  const c1 = await createClass(semesterId, 'Art');
  const c2 = await createClass(semesterId, 'Math');
  const fam = await createFamily();
  await enroll(c1, fam.kid1);
  await enroll(c2, fam.kid2);

  // Off: nothing happens.
  assert.equal((await fees.runForSemester(semesterId)).billed, 0);

  await fees.saveSettings(semesterId, { enabled: true, description: 'Spring Co-op Fee', amountCents: 5000, dueDate: '2026-12-12', lockUnpaid: true });
  assert.equal((await fees.runForSemester(semesterId)).billed, 1);
  // Second run (and the daily runAll) never bills them again.
  assert.equal((await fees.runForSemester(semesterId)).billed, 0);
  await fees.runAll();
  const charges = await db.prepare("SELECT * FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND source_id = ?").all(semesterId);
  assert.equal(charges.length, 1);
  assert.equal(charges[0].member_id, fam.parentId);
  assert.equal(Number(charges[0].amount_cents), 5000);
  assert.equal(charges[0].due_date, '2026-12-12');
  assert.equal(!!charges[0].auto_park_family, true);

  // Deleting the invoice doesn't make them get billed again.
  await db.prepare('DELETE FROM payment_charges WHERE id = ?').run(charges[0].id);
  assert.equal((await fees.runForSemester(semesterId)).billed, 0);
});

test('only a student registered for a class triggers the fee - a parent teaching or assisting (or on a roster) does not', async () => {
  const semesterId = await createSemester('Fee Staff Only');
  const c1 = await createClass(semesterId, 'Staffed Art');
  await fees.saveSettings(semesterId, { enabled: true, description: 'Staff Check Fee', amountCents: 2500, dueDate: '2026-12-12', lockUnpaid: false });

  // A parent who only teaches / assists, with no student in any class.
  const staffFam = await createFamily();
  await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'teacher')").run(c1, staffFam.parentId);
  // A parent somehow on the student roster still doesn't count.
  await enroll(c1, staffFam.parentId);
  assert.equal((await fees.runForSemester(semesterId)).billed, 0);

  // Their kid registers - now the family is billed, once.
  await enroll(c1, staffFam.kid1);
  assert.equal((await fees.runForSemester(semesterId)).billed, 1);
  const charge = await db.prepare("SELECT member_id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND source_id = ?").get(semesterId);
  assert.equal(charge.member_id, staffFam.parentId);
});

test('billed list shows paid status and payment date as MM/DD/YYYY', async () => {
  const semesterId = await createSemester('Fee Spring B');
  const cls = await createClass(semesterId, 'Science');
  const paid = await createFamily();
  const unpaid = await createFamily();
  await enroll(cls, paid.kid1);
  await enroll(cls, unpaid.kid1);
  await fees.saveSettings(semesterId, { enabled: true, description: 'Fee', amountCents: 2500, dueDate: '2027-01-15', lockUnpaid: false });
  await fees.runForSemester(semesterId);
  const charge = await db.prepare("SELECT id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND member_id = ?").get(paid.parentId);
  await payments.recordPayment(charge.id, 2500, 'manual', null, '');
  await db.prepare("UPDATE payment_payments SET created_at = '2026-12-12T15:00:00Z' WHERE charge_id = ?").run(charge.id);

  const rows = await fees.billedList(semesterId);
  const p = rows.find((r) => r.member_id === paid.parentId);
  const u = rows.find((r) => r.member_id === unpaid.parentId);
  assert.equal(p.statusLabel, 'Paid');
  assert.equal(p.paidLabel, '12-12-2026');
  assert.equal(p.dueLabel, '1-15-2027');
  assert.equal(u.statusLabel, 'Unpaid');
  assert.equal(u.paidLabel, '');

  const cookie = await loginAsAdmin();
  const page = await request(app).get(`/admin/coop-accounting/enrollment-fees?semesterId=${semesterId}`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /Co-op Enrollment Fees/);
  assert.match(page.text, /12-12-2026/);
  assert.match(page.text, /enrollment-fees\/print\?semesterId=/);
  assert.match(page.text, /enrollment-fees\/download\.pdf\?semesterId=/);
  assert.match(page.text, /name="semesterId"/);
  // The new tab holds Class Fees and Teacher Reimbursements.
  assert.match(page.text, /Co-op Accounting/);
  const print = await request(app).get(`/admin/coop-accounting/enrollment-fees/print?semesterId=${semesterId}`).set('Cookie', cookie);
  assert.equal(print.status, 200);
  assert.match(print.text, /print-page/);
});

test('settings form saves and Check Now bills', async () => {
  const semesterId = await createSemester('Fee Spring C');
  const cls = await createClass(semesterId, 'Music');
  const fam = await createFamily();
  await enroll(cls, fam.kid1);
  const cookie = await loginAsAdmin();
  const page = await request(app).get(`/admin/coop-accounting/enrollment-fees?semesterId=${semesterId}`).set('Cookie', cookie);
  const _csrf = extractCsrf(page.text);
  const save = await request(app)
    .post('/admin/coop-accounting/enrollment-fees/settings')
    .set('Cookie', cookie)
    .type('form')
    .send({ _csrf, semesterId: String(semesterId), enabled: '1', description: 'Music Semester Fee', amount: '40.00', dueDate: '2027-02-01', lockUnpaid: '1' });
  assert.equal(save.status, 302);
  const s = await fees.getSettings(semesterId);
  assert.equal(s.enabled, true);
  assert.equal(s.amountCents, 4000);
  assert.equal(s.lockUnpaid, true);
  const run = await request(app).post('/admin/coop-accounting/enrollment-fees/run').set('Cookie', cookie).type('form').send({ _csrf, semesterId: String(semesterId) });
  assert.equal(run.status, 302);
  assert.match(decodeURIComponent(run.headers.location), /Sent 1 new invoice/);
});

test('an unpaid past-due fee with Auto-Lock on locks the family and lists them on Members > Locked', async () => {
  const semesterId = await createSemester('Fee Spring D');
  const first = await createClass(semesterId, 'Drama');
  const fam = await createFamily();
  await enroll(first, fam.kid1);
  const accountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id")
      .get(fam.parentId, `locked-fee-${counter}@example.com`, hashPassword('testpassword123'))
  ).id;
  await fees.saveSettings(semesterId, { enabled: true, description: 'Drama Semester Fee', amountCents: 1000, dueDate: '2020-01-01', lockUnpaid: true });
  await fees.runForSemester(semesterId);
  await fees.runAll();
  assert.equal(!!(await db.prepare('SELECT parked FROM members WHERE id = ?').get(fam.parentId)).parked, true);
  assert.equal((await db.prepare('SELECT status FROM member_accounts WHERE id = ?').get(accountId)).status, 'suspended');

  const cookie = await loginAsAdmin();
  const feesPage = await request(app).get(`/admin/coop-accounting/enrollment-fees?semesterId=${semesterId}`).set('Cookie', cookie);
  assert.match(feesPage.text, /Auto-Lock\/Unlock Family if\/when Unpaid\/Paid\?/);
  assert.match(feesPage.text, /Locked<\/span>/);
  const locked = await request(app).get('/main-admin/members?tab=locked').set('Cookie', cookie);
  assert.equal(locked.status, 200);
  assert.match(locked.text, new RegExp(`Parent Fee${counter}`));
  assert.match(locked.text, /Past-due invoice/);
  // The old Accounting > Parked page is gone; its link lands on Locked.
  const parked = await request(app).get('/main-admin/accounting/parked').set('Cookie', cookie);
  assert.equal(parked.headers.location, '/main-admin/members?tab=locked');

  const charge = await db.prepare("SELECT id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND member_id = ?").get(fam.parentId);
  await payments.recordPayment(charge.id, 1000, 'manual', null, '');
  assert.equal((await db.prepare('SELECT status FROM member_accounts WHERE id = ?').get(accountId)).status, 'active');
  const after = await request(app).get('/main-admin/members?tab=locked').set('Cookie', cookie);
  assert.doesNotMatch(after.text, new RegExp(`Parent Fee${counter}`));
});

test('a parent locked by a past-due fee can only use the Accounting page until it is paid', async () => {
  const semesterId = await createSemester('Fee Spring E');
  const cls = await createClass(semesterId, 'Robotics');
  const fam = await createFamily();
  await enroll(cls, fam.kid1);
  const email = `parked-parent-${counter}@example.com`;
  const accountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id")
      .get(fam.parentId, email, hashPassword('testpassword123'))
  ).id;
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, role.id);
  const login = await request(app).post('/login').type('form').send({ email, password: 'testpassword123' });
  const cookie = login.headers['set-cookie'];

  // Not locked yet: the parent portal opens.
  assert.equal((await request(app).get('/parent').set('Cookie', cookie)).status, 200);

  await fees.saveSettings(semesterId, { enabled: true, description: 'Robotics Fee', amountCents: 2000, dueDate: '2020-01-01', lockUnpaid: true });
  await fees.runForSemester(semesterId);
  const blocked = await request(app).get('/parent').set('Cookie', cookie);
  assert.equal(blocked.status, 302);
  assert.equal(blocked.headers.location, '/accounting?locked=1');
  assert.equal((await db.prepare('SELECT status FROM member_accounts WHERE id = ?').get(accountId)).status, 'suspended');
  const acct = await request(app).get('/accounting?locked=1').set('Cookie', cookie);
  assert.equal(acct.status, 200);
  assert.match(acct.text, /locked because of a past-due balance/);

  const charge = await db.prepare("SELECT id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND member_id = ?").get(fam.parentId);
  await payments.recordPayment(charge.id, 2000, 'manual', null, '');
  assert.equal((await request(app).get('/parent').set('Cookie', cookie)).status, 200);
});

test('enrollment fee invoices are filed under the chosen accounting category', async () => {
  const semesterId = await createSemester('Fee Spring F');
  const cls = await createClass(semesterId, 'Latin');
  const fam = await createFamily();
  await enroll(cls, fam.kid1);
  // The migration's ready-made category is preselected for a new semester.
  const catId = (await db.prepare("SELECT id FROM event_accounting_categories WHERE name = 'Co-op Enrollment Fees'").get()).id;
  assert.equal((await fees.getSettings(semesterId)).categoryId, catId);
  const cookie = await loginAsAdmin();
  const page = await request(app).get(`/admin/coop-accounting/enrollment-fees?semesterId=${semesterId}`).set('Cookie', cookie);
  assert.match(page.text, /name="accountingCategoryId"/);
  assert.match(page.text, new RegExp(`value="${catId}" selected>Co-op Enrollment Fees</option>`));
  const _csrf = extractCsrf(page.text);
  await request(app)
    .post('/admin/coop-accounting/enrollment-fees/settings')
    .set('Cookie', cookie)
    .type('form')
    .send({ _csrf, semesterId: String(semesterId), enabled: '1', description: 'Latin Fee', amount: '15.00', dueDate: '2027-02-01', accountingCategoryId: String(catId) });
  assert.equal((await fees.getSettings(semesterId)).categoryId, catId);
  await fees.runForSemester(semesterId);
  const charge = await db.prepare("SELECT accounting_category_id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND source_id = ?").get(semesterId);
  assert.equal(charge.accounting_category_id, catId);
});

test('Category page: add transactions to a category and take them back out', async () => {
  const transactions = require('../utils/accountingTransactions');
  const catId = (await db.prepare("INSERT INTO event_accounting_categories (name, code) VALUES ('Supplies', 'SUP') RETURNING id").get()).id;
  const t1 = await transactions.createTransaction({ type: 'expense', name: 'Paper Order', transactionDate: '2026-11-02', amountCents: 2500 });
  const t2 = await transactions.createTransaction({ type: 'expense', name: 'Glue Sticks', transactionDate: '2026-11-03', amountCents: 800 });
  const cookie = await loginAsAdmin();
  const page = await request(app).get('/main-admin/accounting/categories').set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, new RegExp(`category-transactions-dialog-${catId}`));
  assert.match(page.text, /Paper Order/);
  const _csrf = extractCsrf(page.text);
  const save = await request(app)
    .post(`/main-admin/accounting/accounting-categories/${catId}/transactions`)
    .set('Cookie', cookie)
    .type('form')
    .send(`_csrf=${_csrf}&transactionIds=${t1}&transactionIds=${t2}`);
  assert.equal(save.status, 302);
  assert.equal((await transactions.getTransaction(t1)).accounting_category_id, catId);
  assert.equal((await transactions.getTransaction(t2)).accounting_category_id, catId);
  await request(app).post(`/main-admin/accounting/accounting-categories/${catId}/transactions`).set('Cookie', cookie).type('form').send(`_csrf=${_csrf}&transactionIds=${t1}`);
  assert.equal((await transactions.getTransaction(t1)).accounting_category_id, catId);
  assert.equal((await transactions.getTransaction(t2)).accounting_category_id, null);
});

// A real request: "When deleting a policy it should disappear immediately.
// Should also be able to move and reorder the policies just like moving
// classes on the schedule grid" (and "Its not deleting at all" - the
// background save was posting Delete to the form's Save address).
test('policies: drag handles reorder them (saved right away) and Delete removes one', async () => {
  const semesterId = await createSemester('Policy Order Fall');
  const cookie = await loginAsAdmin();
  const fees = require('../utils/coopEnrollmentFees');
  const a = await fees.addPolicy(semesterId, { title: 'Order A' });
  const b = await fees.addPolicy(semesterId, { title: 'Order B' });
  const c = await fees.addPolicy(semesterId, { title: 'Order C' });
  const page = await request(app).get(`/admin/coop-accounting/enrollment-fees?semesterId=${semesterId}`).set('Cookie', cookie);
  const _csrf = extractCsrf(page.text);
  assert.match(page.text, new RegExp(`data-policy-row="${a}"`));
  assert.match(page.text, /class="policy-drag-handle"/);
  assert.match(page.text, /\/js\/policy-reorder\.js/);

  const res = await request(app).post('/admin/coop-accounting/enrollment-fees/policies/reorder').set('Cookie', cookie).set('X-CSRF-Token', _csrf)
    .send({ semesterId: String(semesterId), ids: [String(c), String(a), String(b)] });
  assert.equal(res.status, 200);
  assert.deepEqual((await fees.listPolicies(semesterId)).map((p) => p.title), ['Order C', 'Order A', 'Order B']);

  await request(app).post(`/admin/coop-accounting/enrollment-fees/policies/${a}/delete`).set('Cookie', cookie).type('form').send({ _csrf });
  assert.deepEqual((await fees.listPolicies(semesterId)).map((p) => p.title), ['Order C', 'Order B']);
});

test('background save posts to the clicked button\'s own formaction (e.g. Delete inside an edit form)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'js', 'background-save.js'), 'utf8');
  assert.match(src, /submitter && submitter\.hasAttribute\('formaction'\) \? submitter\.formAction : form\.action/);
});
