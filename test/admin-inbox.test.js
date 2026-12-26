// Admin Inbox (utils/adminInbox.js, routes/admin-inbox.js) - a real
// request: "add admin inbox tab on main admin portal and co-op admin
// portal. Include in help features etc. When members message that
// department it will go to the on-site inbox. And there will be a check
// box at the top of their inbox and reply page for do you want to receive
// email notifications for messages and replies."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `admin-inbox-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const emailProvider = require('../utils/emailProvider');
const { hashPassword } = require('../utils/portalAuth');
const { addAdminPosition, addAdminPositionForMember } = require('../utils/adminPositions');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const sent = [];
const realSend = emailProvider.send;
test.beforeEach(() => {
  sent.length = 0;
  emailProvider.send = async (to, subject, body) => {
    sent.push({ to, subject, body });
    return { status: 'sent' };
  };
});
test.afterEach(() => { emailProvider.send = realSend; });

let n = 0;
async function account(roleKey, { memberType = 'parent' } = {}) {
  n += 1;
  const email = `inbox-${roleKey}-${n}@example.com`;
  const memberId = (await db.prepare('INSERT INTO members (name, barcode, member_type, email, active) VALUES (?, ?, ?, ?, 1) RETURNING id').get(`Inbox ${roleKey} ${n}`, `inbox-${roleKey}-${n}`, memberType, email)).id;
  const acctId = (await db.prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id").get(memberId, email, hashPassword('testpassword123'))).id;
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, (SELECT id FROM roles WHERE key = ?))').run(acctId, roleKey);
  const login = await request(app).post('/login').type('form').send({ email, password: 'testpassword123' });
  return { cookie: login.headers['set-cookie'], memberId, acctId, email };
}

async function csrf(cookie, url) {
  const page = await request(app).get(url).set('Cookie', cookie);
  return { page, token: /name="csrf-token" content="([^"]*)"/.exec(page.text)[1] };
}

test('a member message goes to the department inbox, and replies go both ways', async () => {
  const treasurer = await addAdminPosition('Treasurer (Inbox Test)');
  const president = await addAdminPosition('President (Inbox Test)');
  const coop = await account('coop_admin');
  await addAdminPositionForMember(coop.memberId, treasurer);
  const otherAdmin = await account('coop_admin');
  await addAdminPositionForMember(otherAdmin.memberId, president);
  const parent = await account('parent');

  // The member sends a message to Treasurer.
  let { token } = await csrf(parent.cookie, '/contact-admins');
  await request(app).post('/contact-admins').set('Cookie', parent.cookie).type('form')
    .send({ _csrf: token, positionId: treasurer, title: 'Question about my invoice', message: 'Why is there a late fee?' })
    .expect(302);
  const msg = await db.prepare("SELECT id FROM contact_admin_messages WHERE title = 'Question about my invoice'").get();
  assert.ok(msg);
  assert.ok(sent.some((e) => e.to === coop.email && /Why is there a late fee\?/.test(e.body) && /\/admin-inbox\//.test(e.body)), 'the treasurer got an email notice');

  // It's in the Treasurer's Co-op Admin inbox, marked new, with the tab badge.
  const inboxPage = await request(app).get('/admin/inbox').set('Cookie', coop.cookie);
  assert.equal(inboxPage.status, 200);
  assert.match(inboxPage.text, /Question about my invoice/);
  assert.match(inboxPage.text, /inbox-new-badge/);
  assert.match(inboxPage.text, /Email me when a member sends a new message or reply/);
  assert.match(inboxPage.text, /Admin Inbox <span class="badge-pill badge-pill-orange">1/);

  // ...but not in the President's, who can't open it either.
  const other = await request(app).get('/admin/inbox').set('Cookie', otherAdmin.cookie);
  assert.doesNotMatch(other.text, /Question about my invoice/);
  const blocked = await request(app).get(`/admin/inbox/${msg.id}`).set('Cookie', otherAdmin.cookie);
  assert.equal(blocked.status, 302);
  assert.match(blocked.headers.location, /error=/);

  // The master Main Admin sees every department.
  const main = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const mainInbox = await request(app).get('/main-admin/inbox').set('Cookie', main.headers['set-cookie']);
  assert.equal(mainInbox.status, 200);
  assert.match(mainInbox.text, /Question about my invoice/);

  // The treasurer replies.
  sent.length = 0;
  ({ token } = await csrf(coop.cookie, `/admin/inbox/${msg.id}`));
  await request(app).post(`/admin/inbox/${msg.id}/reply`).set('Cookie', coop.cookie).type('form')
    .send({ _csrf: token, body: 'It was added because the invoice was 10 days late.' })
    .expect(302);
  assert.ok(sent.some((e) => e.to === parent.email && /10 days late/.test(e.body)), 'the member got an email about the reply');

  // The member sees the reply under My Messages and in the conversation.
  const contact = await request(app).get('/contact-admins').set('Cookie', parent.cookie);
  assert.match(contact.text, /My Messages/);
  assert.match(contact.text, /New reply/);
  assert.match(contact.text, /Email me when an admin replies to my messages/);
  const thread = await request(app).get(`/contact-admins/messages/${msg.id}`).set('Cookie', parent.cookie);
  assert.equal(thread.status, 200);
  assert.match(thread.text, /10 days late/);
  assert.match(thread.text, /Email me when an admin replies to my messages/);

  // Another member can't open it.
  const stranger = await account('parent');
  const nope = await request(app).get(`/contact-admins/messages/${msg.id}`).set('Cookie', stranger.cookie);
  assert.equal(nope.status, 302);

  // The member turns email off, then replies: no email to them later,
  // and the reply reopens a closed conversation for the admin.
  ({ token } = await csrf(parent.cookie, `/contact-admins/messages/${msg.id}`));
  await request(app).post('/contact-admins/email-settings').set('Cookie', parent.cookie).type('form')
    .send({ _csrf: token, messageId: msg.id, emailNotifyShown: '1' }).expect(302);
  assert.equal((await db.prepare('SELECT inbox_email_notify AS v FROM member_accounts WHERE id = ?').get(parent.acctId)).v, 0);

  ({ token } = await csrf(coop.cookie, `/admin/inbox/${msg.id}`));
  await request(app).post(`/admin/inbox/${msg.id}/status`).set('Cookie', coop.cookie).type('form').send({ _csrf: token, status: 'closed' }).expect(302);
  ({ token } = await csrf(parent.cookie, `/contact-admins/messages/${msg.id}`));
  await request(app).post(`/contact-admins/messages/${msg.id}/reply`).set('Cookie', parent.cookie).type('form')
    .send({ _csrf: token, body: 'Thanks, I will pay it today.' }).expect(302);
  const reopened = await db.prepare('SELECT status, admin_unread FROM contact_admin_messages WHERE id = ?').get(msg.id);
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.admin_unread, 1);

  // The treasurer turns email off: their next notice is skipped.
  ({ token } = await csrf(coop.cookie, '/admin/inbox'));
  await request(app).post('/admin/inbox/email-settings').set('Cookie', coop.cookie).type('form').send({ _csrf: token, emailNotifyShown: '1' }).expect(302);
  sent.length = 0;
  ({ token } = await csrf(parent.cookie, `/contact-admins/messages/${msg.id}`));
  await request(app).post(`/contact-admins/messages/${msg.id}/reply`).set('Cookie', parent.cookie).type('form')
    .send({ _csrf: token, body: 'Paid!' }).expect(302);
  assert.equal(sent.filter((e) => e.to === coop.email).length, 0);
  ({ token } = await csrf(coop.cookie, `/admin/inbox/${msg.id}`));
  sent.length = 0;
  await request(app).post(`/admin/inbox/${msg.id}/reply`).set('Cookie', coop.cookie).type('form').send({ _csrf: token, body: 'Got it, thank you.' }).expect(302);
  assert.equal(sent.filter((e) => e.to === parent.email).length, 0, 'the member turned email off');
});

test('email links open the right admin portal, and help covers the inbox', async () => {
  const coop = await account('coop_admin');
  const res = await request(app).get('/admin-inbox/5').set('Cookie', coop.cookie);
  assert.equal(res.headers.location, '/admin/inbox/5');
  const main = await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const res2 = await request(app).get('/admin-inbox/5').set('Cookie', main.headers['set-cookie']);
  assert.equal(res2.headers.location, '/main-admin/inbox/5');
  const help = await request(app).get('/admin-help/a/admin-inbox').set('Cookie', coop.cookie);
  assert.equal(help.status, 200);
  assert.match(help.text, /Email me when a member sends a new message or reply/);
});
