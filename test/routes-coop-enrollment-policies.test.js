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
  assert.equal(ok.headers.location, `/accounting/enrollment-policies/${charge.id}`, 'step 1 done: on to step 2');
  const step2 = await request(app).get(ok.headers.location).set('Cookie', fam.cookie);
  assert.match(step2.text, /Step 2: Payment/);
  assert.match(step2.text, /Step 1 done/);
  assert.match(step2.text, /Amount due: <strong>\$40\.00<\/strong>/);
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
  assert.match(adminPage.text, /Signed 12-13-2026, awaiting payment/, 'not submitted until paid in full');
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

// A real request: "The form cannot be submitted unless all policies are
// checked, it is signed and the invoice is fully paid."
test('a form is submitted only once signed AND paid in full; a policy added before paying needs a new signature', async () => {
  const semesterId = (await db.prepare('INSERT INTO semesters (title) VALUES (?) RETURNING id').get('Policy Fall D')).id;
  const p1 = await fees.addPolicy(semesterId, { title: 'Safety' });
  const fam = await familyWithLogin(semesterId);
  await fees.saveSettings(semesterId, { enabled: true, description: 'Fee D', amountCents: 3000, dueDate: '2099-01-01', lockUnpaid: false });
  await fees.runForSemester(semesterId);
  const charge = await db.prepare("SELECT id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND member_id = ?").get(fam.parentId);

  const step1 = await request(app).get(`/accounting/enrollment-policies/${charge.id}`).set('Cookie', fam.cookie);
  assert.match(step1.text, /Step 1: Policy Agreement/);
  assert.match(step1.text, /Sign &amp; Continue to Step 2: Payment/);
  const sign = (ids) => fees.signAgreement({ chargeId: charge.id, memberId: fam.parentId, checkedPolicyIds: ids, signatureName: 'Pat Doe', signatureStyleKey: 'print', signedDate: '2026-12-14' });
  assert.deepEqual(await sign([p1]), { ok: true });

  // A new policy before paying: the old signature no longer counts.
  const p2 = await fees.addPolicy(semesterId, { title: 'Photos' });
  assert.deepEqual((await fees.chargesNeedingSignature(fam.parentId)).map((c) => c.id), [charge.id]);
  assert.equal(await fees.getAgreement(semesterId, fam.parentId), null);
  assert.match((await sign([p1])).error, /every policy/);
  assert.deepEqual(await sign([p1, p2]), { ok: true });

  let row = (await fees.billedList(semesterId)).find((r) => r.member_id === fam.parentId);
  assert.equal(row.policiesSubmitted, false);
  assert.match(row.policiesLabel, /awaiting payment/);

  // Paid in full: submitted, and a later policy doesn't undo it.
  await db.prepare("INSERT INTO payment_payments (charge_id, amount_cents) VALUES (?, 3000)").run(charge.id);
  await db.prepare("UPDATE payment_charges SET status = 'paid' WHERE id = ?").run(charge.id);
  await fees.addPolicy(semesterId, { title: 'Late Policy' });
  row = (await fees.billedList(semesterId)).find((r) => r.member_id === fam.parentId);
  assert.equal(row.policiesSubmitted, true);
  assert.match(row.policiesLabel, /^Submitted /);
  const done = await request(app).get(`/accounting/enrollment-policies/${charge.id}`).set('Cookie', fam.cookie);
  assert.match(done.text, /Paid in full\. Your form is submitted\./);
});

test('paid by hand before signing: the family is still asked to sign, and signing submits the form', async () => {
  const semesterId = (await db.prepare('INSERT INTO semesters (title) VALUES (?) RETURNING id').get('Policy Fall E')).id;
  const p1 = await fees.addPolicy(semesterId, { title: 'Rules' });
  const fam = await familyWithLogin(semesterId);
  await fees.saveSettings(semesterId, { enabled: true, description: 'Fee E', amountCents: 2000, dueDate: '2099-01-01', lockUnpaid: false });
  await fees.runForSemester(semesterId);
  const charge = await db.prepare("SELECT id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND member_id = ?").get(fam.parentId);
  await db.prepare("INSERT INTO payment_payments (charge_id, amount_cents) VALUES (?, 2000)").run(charge.id);
  await db.prepare("UPDATE payment_charges SET status = 'paid' WHERE id = ?").run(charge.id);

  const acct = await request(app).get('/accounting').set('Cookie', fam.cookie);
  assert.match(acct.text, />Sign Policies</);
  const form = await request(app).get(`/accounting/enrollment-policies/${charge.id}`).set('Cookie', fam.cookie);
  assert.match(form.text, /Sign &amp; Submit/);
  const res = await request(app).post(`/accounting/enrollment-policies/${charge.id}`).set('Cookie', fam.cookie).type('form')
    .send({ _csrf: extractCsrf(form.text), policyIds: [p1], signatureName: 'Pat Doe', signatureStyle: 'print', signedDate: '2026-12-14' });
  assert.equal(res.headers.location, '/accounting?policies=submitted');
});

// A real request: "Co-op enrollment fee form. At the bottom of the form add
// setup/cleanup section. Ask which setup/position would you prefer? Check
// all that apply. Be able to customize the options in the editor."
test('the form ends with a Setup/Cleanup check-all-that-apply section the editor customizes; picks show on the signed form', async () => {
  const semesterId = (await db.prepare('INSERT INTO semesters (title) VALUES (?) RETURNING id').get('Setup Pref Fall')).id;
  await fees.addPolicy(semesterId, { title: 'Attendance', description: '' });
  const fam = await familyWithLogin(semesterId);
  await fees.saveSettings(semesterId, { enabled: true, description: 'Fee', amountCents: 4000, dueDate: '2099-01-01', lockUnpaid: false });
  await fees.runForSemester(semesterId);
  const charge = await db.prepare("SELECT id FROM payment_charges WHERE source_type = 'coop_enrollment_fee' AND member_id = ?").get(fam.parentId);

  // The standard options until the editor changes them.
  const form = await request(app).get(`/accounting/enrollment-policies/${charge.id}`).set('Cookie', fam.cookie);
  assert.match(form.text, /Which setup\/cleanup position would you prefer\? Check all that apply\./);
  for (const opt of fees.DEFAULT_SETUP_OPTIONS) assert.ok(form.text.includes(`value="${opt}"`), opt);
  assert.ok(form.text.indexOf('name="setupChoices"') < form.text.indexOf('<legend>Signature</legend>'), 'just above the signature');

  // The editor's own options.
  const cookie = await loginAsAdmin();
  const page = await request(app).get(`/admin/coop-accounting/enrollment-fees?semesterId=${semesterId}`).set('Cookie', cookie);
  assert.match(page.text, /id="setup-options"/);
  assert.match(page.text, /8:30am Setup\n1pm Cleanup/);
  const save = await request(app)
    .post('/admin/coop-accounting/enrollment-fees/setup-options')
    .set('Cookie', cookie)
    .type('form')
    .send({ _csrf: extractCsrf(page.text), semesterId, question: 'Pick your jobs', options: '8:30am Setup\r\n\r\nLunch Helper\r\n' });
  assert.equal(save.status, 302);
  assert.deepEqual((await fees.getSetupSection(semesterId)).options, ['8:30am Setup', 'Lunch Helper']);

  const form2 = await request(app).get(`/accounting/enrollment-policies/${charge.id}`).set('Cookie', fam.cookie);
  assert.match(form2.text, /Pick your jobs/);
  assert.ok(form2.text.includes('value="Lunch Helper"'));
  assert.ok(!form2.text.includes('value="2pm Cleanup"'));

  const policies = await fees.listPolicies(semesterId);
  await request(app)
    .post(`/accounting/enrollment-policies/${charge.id}`)
    .set('Cookie', fam.cookie)
    .type('form')
    .send({ _csrf: extractCsrf(form2.text), policyIds: policies.map((p) => p.id), setupChoices: ['Lunch Helper', 'Not An Option'], signatureName: 'Jane Policy', signatureStyle: 'print', signedDate: '2026-12-21' });
  const agreement = await fees.getAgreement(semesterId, fam.parentId);
  assert.deepEqual(agreement.setupChoices, ['Lunch Helper'], 'only offered options are saved');
  const signed = await request(app).get(`/admin/coop-accounting/enrollment-fees/signed/${semesterId}/${fam.parentId}`).set('Cookie', cookie);
  assert.match(signed.text, /Setup\/Cleanup Preferences/);
  assert.match(signed.text, /<li>Lunch Helper<\/li>/);

  // An empty list (the form then hides the section) stays empty, not the
  // standard options again.
  await fees.saveSetupSection(semesterId, { question: '', optionsText: '' });
  assert.deepEqual((await fees.getSetupSection(semesterId)).options, []);
});
