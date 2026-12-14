// A real request: "I need the instructions for setting up email" - Main
// Admin > Settings > Email Setup adds the Telnyx sending domain, shows
// the DNS records to copy, checks verification and sends a test email.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `email-setup-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const app = require('../server');

let savedFetch;
test.before(() => app.ready);
test.beforeEach(() => {
  savedFetch = global.fetch;
});
test.afterEach(() => {
  global.fetch = savedFetch;
  delete process.env.TELNYX_API_KEY;
  delete process.env.EMAIL_FROM;
});
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
});

async function login() {
  const res = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = res.headers['set-cookie'];
  const page = await request(app).get('/main-admin/notifications/email-setup').set('Cookie', cookie);
  return { cookie, page, csrf: /name="csrf-token" content="([^"]*)"/.exec(page.text)[1] };
}

test('Settings has an Email Setup card; with nothing configured the page says which settings are missing', async () => {
  const { cookie, page } = await login();
  const hub = await request(app).get('/main-admin/settings').set('Cookie', cookie);
  assert.match(hub.text, /href="\/main-admin\/notifications\/email-setup"/);
  assert.equal(page.status, 200);
  assert.match(page.text, /Email Setup/);
  assert.match(page.text, /TELNYX_API_KEY<\/code>\) is not set/);
  assert.match(page.text, /EMAIL_FROM<\/code>\): not set/);
  assert.doesNotMatch(page.text, /Send Test Email/);
});

test('with the key and address set: add the domain, see its DNS records, verify, and send a test email', async () => {
  process.env.TELNYX_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'hello@sanfordhomeschoolers.org';
  let domains = [];
  const sent = [];
  global.fetch = async (url, opts = {}) => {
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (url.includes('/email_domains?')) return reply(200, { data: domains });
    if (url.endsWith('/dns_records')) return reply(200, { data: [{ record_type: 'TXT', host: 'telnyx1._domainkey.sanfordhomeschoolers.org', value: 'v=DKIM1; k=rsa; p=ABC123', required: true }] });
    if (url.endsWith('/verify')) return reply(200, { data: { id: 'd1', status: 'verified' } });
    if (url.endsWith('/email_domains') && opts.method === 'POST') {
      domains = [{ id: 'd1', domain: 'sanfordhomeschoolers.org', status: 'pending', type: 'custom' }];
      return reply(201, { data: domains[0] });
    }
    if (url.endsWith('/email_messages')) {
      sent.push(JSON.parse(opts.body));
      return reply(202, { data: { id: 'm1' } });
    }
    return reply(404, {});
  };
  const { cookie, page, csrf } = await login();
  assert.match(page.text, /Add sanfordhomeschoolers.org to Telnyx/);

  let res = await request(app).post('/main-admin/notifications/email-setup/add-domain').set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.equal(res.status, 302);
  assert.match(decodeURIComponent(res.headers.location), /Domain added/);
  const after = await request(app).get('/main-admin/notifications/email-setup').set('Cookie', cookie);
  assert.match(after.text, /telnyx1._domainkey.sanfordhomeschoolers.org/);
  assert.match(after.text, /v=DKIM1; k=rsa; p=ABC123/);
  assert.match(after.text, /Check Verification/);

  res = await request(app).post('/main-admin/notifications/email-setup/verify').set('Cookie', cookie).type('form').send({ _csrf: csrf });
  assert.match(decodeURIComponent(res.headers.location), /Verified!/);

  res = await request(app).post('/main-admin/notifications/email-setup/test').set('Cookie', cookie).type('form').send({ _csrf: csrf, to: 'me@example.com' });
  assert.match(decodeURIComponent(res.headers.location), /Test email sent to me@example.com/);
  assert.deepEqual(sent[0].to, ['me@example.com']);
});
