// Co-op Enrollment Fee and Policies: admins add/edit/delete policies per
// semester; the family checks off each one (initials show), signs with a
// chosen signature style and date, then pays to submit
// (utils/coopEnrollmentFees.js, routes/admin-coop-accounting.js,
// routes/accounting.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `coop-enrollment-policies-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `coop-enrollment-policies-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const { generateMemberCode } = require('../utils/members');
const { hashPassword } = require('../utils/portalAuth');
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
async function familyWithLogin(semesterId) {
  counter += 1;
  const familyId = (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`Policy Family ${counter}`)).id;
  const add = async (name, type, primary) => {
    const code = await generateMemberCode();
    return (
      await db
        .prepare('INSERT INTO members (name, barcode, member_code, member_type, family_id, is_primary_parent, active) VALUES (?, ?, ?, ?, ?, ?, 1) RETURNING id')
        .get(name, code, code, type, familyId, primary ? 1 : 0)
    ).id;
  };
  const parentId = await add(`Jane Marie Policy${counter}`, 'parent', true);
  const kid = await add(`Kid Policy${counter}`, 'student', false);
  const cls = (await db.prepare("INSERT INTO classes (day, hour_position, class_name, semester_id, registration_open) VALUES ('monday', 1, 'Art', ?, 1) RETURNING id").get(semesterId)).id;
  await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(cls, kid);
  const email = `policy-parent-${counter}@example.com`;
  const accountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id")
      .get(parentId, email, hashPassword('testpassword123'))
  ).id;
  const role = await db.prepare("SELECT id FROM roles WHERE key = 'parent'").get();
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, role.id);
  const login = await request(app).post('/login').type('form').send({ email, password: 'testpassword123' });
  return { parentId, accountId, cookie: login.headers['set-cookie'] };
}

test('initials come from the name', () => {
  assert.equal(fees.initialsFor('Ana Maria Lopez'), 'AML');
  assert.equal(fees.initialsFor('jo smith-jones'), 'JSJ');
  assert.equal(fees.initialsFor(''), '');
});

test('admin page is titled Co-op Enrollment Fee and Policies and adds, edits and deletes policies', async () => {
  const semesterId = (await db.prepare('INSERT INTO semesters (title) VALUES (?) RETURNING id').get('Policy Fall A')).id;
  const cookie = await loginAsAdmin();
  const page = await request(app).get(`/admin/coop-accounting/enrollment-fees?semesterId=${semesterId}`).set('Cookie', cookie);
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Co-op Enrollment Fee and Policies<\/h1>/);
  assert.match(page.text, /Add a Policy/);
  const csrf = extractCsrf(page.text);

  const add = await request(app)
    .post('/admin/coop-accounting/enrollment-fees/policies')
    .set('Cookie', cookie)
    .type('form')
    .send({ _csrf: csrf, semesterId, title: 'Drop-off Policy', description: 'Students must be signed in by a parent.' });
  assert.equal(add.status, 302);
  await fees.addPolicy(semesterId, { title: 'Phone Policy', description: 'No phones in class.' });
  let list = await fees.listPolicies(semesterId);
  assert.deepEqual(list.map((p) => p.title), ['Drop-off Policy', 'Phone Policy']);

  await request(app)
    .post(`/admin/coop-accounting/enrollment-fees/policies/${list[0].id}`)
    .set('Cookie', cookie)
    .type('form')
    .send({ _csrf: csrf, title: 'Drop-off & Pick-up Policy', description: 'Updated.' });
  await request(app).post(`/admin/coop-accounting/enrollment-fees/policies/${list[1].id}/delete`).set('Cookie', cookie).type('form').send({ _csrf: csrf });
  list = await fees.listPolicies(semesterId);
  assert.deepEqual(list.map((p) => [p.title, p.description]), [['Drop-off & Pick-up Policy', 'Updated.']]);

  const again = await request(app).get(`/admin/coop-accounting/enrollment-fees?semesterId=${semesterId}`).set('Cookie', cookie);
  assert.match(again.text, /Drop-off &amp; Pick-up Policy/);
});

test('family must check every policy, sign and date before paying; signing records initials and shows on the admin list', async () => {
  const semesterId = (await db.prepare('INSERT INTO semesters (title) VALUES (?) RETURNING id').get('Policy Fall B')).id;
  await fees.addPolicy(semesterId, { title: 'Attendance', description: 'Come every week.' });
  await fees.addPolicy(semesterId, { title: 'Conduct', description: 'Be kind.' });
  const fam = await familyWithLogin(semesterId);
  await fees.saveSettings(semesterId, { enabled: true, description: 'Fall Enrollment Fee', amountCents: 4000, dueDate: '2099-01-01', lockUnpaid: false });
  await fees.runForSemester(semesterId);
  const charge = await db.prepare("SELECT id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND member_id = ?").get(fam.parentId);

  // Accounting asks them to sign first.
  const acct = await request(app).get('/accounting').set('Cookie', fam.cookie);
  assert.equal(acct.status, 200);
  assert.match(acct.text, /Action Needed: Enrollment Policies/);
  assert.match(acct.text, new RegExp(`/accounting/enrollment-policies/${charge.id}`));

  const form = await request(app).get(`/accounting/enrollment-policies/${charge.id}`).set('Cookie', fam.cookie);
  assert.equal(form.status, 200);
  assert.match(form.text, /Attendance/);
  assert.match(form.text, /Conduct/);
  assert.match(form.text, /name="signatureStyle"/);
  assert.match(form.text, /name="signedDate"/);
  assert.match(form.text, /data-initials="JMP\d*"|data-initials="JMP"/);
  const csrf = extractCsrf(form.text);
  const policies = await fees.listPolicies(semesterId);

  // Missing a policy: refused.
  const partial = await request(app)
    .post(`/accounting/enrollment-policies/${charge.id}`)
    .set('Cookie', fam.cookie)
    .type('form')
    .send({ _csrf: csrf, policyIds: [policies[0].id], signatureName: 'Jane Marie Policy', signatureStyle: 'greatvibes', signedDate: '2026-12-13' });
  assert.match(partial.headers.location, /error=/);
  assert.equal(await fees.getAgreement(semesterId, fam.parentId), null);

  const ok = await request(app)
    .post(`/accounting/enrollment-policies/${charge.id}`)
    .set('Cookie', fam.cookie)
    .type('form')
    .send({ _csrf: csrf, policyIds: policies.map((p) => p.id), signatureName: 'Jane Marie Policy', signatureStyle: 'greatvibes', signedDate: '2026-12-13' });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.location, '/accounting?policies=signed');
  const agreement = await fees.getAgreement(semesterId, fam.parentId);
  assert.equal(agreement.signature_name, 'Jane Marie Policy');
  assert.equal(agreement.signature_style, 'greatvibes');
  assert.equal(agreement.initials, 'JMP');
  assert.deepEqual(agreement.policies.map((p) => [p.title, p.initials]), [['Attendance', 'JMP'], ['Conduct', 'JMP']]);

  // Later edits to the policies don't change what they signed.
  await fees.updatePolicy(policies[0].id, { title: 'Attendance (new)', description: 'x' });
  assert.equal((await fees.getAgreement(semesterId, fam.parentId)).policies[0].title, 'Attendance');

  const after = await request(app).get('/accounting').set('Cookie', fam.cookie);
  assert.doesNotMatch(after.text, /Action Needed: Enrollment Policies/);

  const cookie = await loginAsAdmin();
  const adminPage = await request(app).get(`/admin/coop-accounting/enrollment-fees?semesterId=${semesterId}`).set('Cookie', cookie);
  assert.match(adminPage.text, /Signed 12-13-2026/);
  const signed = await request(app).get(`/admin/coop-accounting/enrollment-fees/signed/${semesterId}/${fam.parentId}`).set('Cookie', cookie);
  assert.equal(signed.status, 200);
  assert.match(signed.text, /Jane Marie Policy/);
  assert.match(signed.text, /Great Vibes/);
});

test('a semester without policies needs no signature', async () => {
  const semesterId = (await db.prepare('INSERT INTO semesters (title) VALUES (?) RETURNING id').get('Policy Fall C')).id;
  const fam = await familyWithLogin(semesterId);
  await fees.saveSettings(semesterId, { enabled: true, description: 'No Policy Fee', amountCents: 1000, dueDate: '2099-01-01', lockUnpaid: false });
  await fees.runForSemester(semesterId);
  assert.deepEqual(await fees.chargesNeedingSignature(fam.parentId), []);
});
