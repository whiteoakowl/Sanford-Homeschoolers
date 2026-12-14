// A real request: "I need the instructions for setting up email" / "I
// want to use the same company as I do for text" / "Keep all of telnyx
// email settings. Not the other program." - utils/emailProvider.js sends
// through the Telnyx Email API with the same TELNYX_API_KEY texting uses.
const test = require('node:test');
const assert = require('node:assert/strict');

const ENV_KEYS = ['TELNYX_API_KEY', 'EMAIL_FROM', 'EMAIL_FROM_NAME', 'EMAIL_REPLY_TO'];
let savedEnv;
let savedFetch;
// The banner lookup reads the database; these unit tests stub it instead.
let stubBannerUrl = null;
const bannerPath = require.resolve('../utils/newsletterBanner');
require.cache[bannerPath] = { id: bannerPath, filename: bannerPath, loaded: true, exports: { bannerUrl: async () => stubBannerUrl } };

test.beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  savedFetch = global.fetch;
  delete require.cache[require.resolve('../utils/emailProvider')];
});

test.afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  global.fetch = savedFetch;
});

function mockFetch(responder) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
    const { status = 200, body = {} } = responder(url, opts) || {};
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return calls;
}

test('not configured (and nothing is sent) until both the Telnyx key and EMAIL_FROM are set', async () => {
  const emailProvider = require('../utils/emailProvider');
  const calls = mockFetch(() => ({}));
  assert.equal(emailProvider.isConfigured(), false);
  process.env.TELNYX_API_KEY = 'test-key';
  assert.equal(emailProvider.isConfigured(), false);
  assert.equal((await emailProvider.send('a@example.com', 'Hi', 'Hello')).status, 'skipped');
  process.env.EMAIL_FROM = 'hello@sanfordhomeschoolers.org';
  assert.equal(emailProvider.isConfigured(), true);
  assert.equal((await emailProvider.send('', 'Hi', 'Hello')).status, 'skipped');
  assert.equal(calls.length, 0);
});

test('a plain-text message is sent to Telnyx as both HTML and text, from the co-op name, with reply-to', async () => {
  process.env.TELNYX_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'hello@sanfordhomeschoolers.org';
  process.env.EMAIL_REPLY_TO = 'sanfordhomeschoolers@gmail.com';
  const emailProvider = require('../utils/emailProvider');
  const calls = mockFetch(() => ({ status: 202, body: { data: { id: 'msg-1', status: 'queued' } } }));
  const out = await emailProvider.send('parent@example.com', 'Class update', 'Ages 5 < 8 & up\nBring snacks');
  assert.deepEqual(out, { status: 'sent', detail: null, messageId: 'msg-1' });
  assert.equal(calls[0].url, 'https://api.telnyx.com/v2/email_messages');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Authorization, 'Bearer test-key');
  const b = calls[0].body;
  assert.deepEqual(b.from, { email: 'hello@sanfordhomeschoolers.org', name: 'Sanford Homeschoolers' });
  assert.deepEqual(b.to, ['parent@example.com']);
  assert.equal(b.subject, 'Class update');
  assert.equal(b.text_body, 'Ages 5 < 8 & up\nBring snacks');
  assert.match(b.html_body, /Ages 5 &lt; 8 &amp; up<br>Bring snacks/);
  assert.match(b.html_body, /<h1[^>]*>Class update<\/h1>/);
  assert.equal(b.reply_to, 'sanfordhomeschoolers@gmail.com');
});

test('an HTML newsletter keeps its HTML and gets a plain-text copy; Telnyx errors come back as failed with the reason', async () => {
  process.env.TELNYX_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'hello@sanfordhomeschoolers.org';
  process.env.EMAIL_FROM_NAME = 'Sanford Co-op';
  const emailProvider = require('../utils/emailProvider');
  const calls = mockFetch(() => ({ status: 202, body: { data: { id: 'msg-2' } } }));
  await emailProvider.send('parent@example.com', 'News', '<h1>Spring News</h1><p>Park day &amp; picnic</p>');
  assert.match(calls[0].body.html_body, /<h1>Spring News<\/h1><p>Park day &amp; picnic<\/p>/);
  assert.equal(calls[0].body.text_body, 'Spring News\nPark day & picnic');
  assert.equal(calls[0].body.from.name, 'Sanford Co-op');
  assert.equal(calls[0].body.reply_to, undefined);

  mockFetch(() => ({ status: 403, body: { errors: [{ code: '10007', title: 'Forbidden', detail: 'Sending domain is not verified.' }] } }));
  assert.deepEqual(await emailProvider.send('parent@example.com', 'News', 'Hi'), { status: 'failed', detail: 'Sending domain is not verified.' });
});

test('domain setup: finds the EMAIL_FROM domain, adds it, lists its DNS records and verifies it', async () => {
  process.env.TELNYX_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'hello@SanfordHomeschoolers.org';
  const emailProvider = require('../utils/emailProvider');
  const calls = mockFetch((url, opts) => {
    if (url.includes('/email_domains?')) return { body: { data: [{ id: 'shared-1', domain: 'mail.telnyx.com', type: 'shared' }, { id: 'd1', domain: 'sanfordhomeschoolers.org', status: 'pending', type: 'custom' }] } };
    if (url.endsWith('/dns_records')) return { body: { data: [{ record_type: 'TXT', host: 'sanfordhomeschoolers.org', value: 'telnyx-domain-verification=d1', required: true, status: 'pending' }] } };
    if (url.endsWith('/verify')) return { body: { data: { id: 'd1', status: 'verified' } } };
    if (opts.method === 'POST') return { status: 201, body: { data: { id: 'd1', domain: 'sanfordhomeschoolers.org', status: 'pending' } } };
    return {};
  });
  assert.equal(emailProvider.fromDomain(), 'sanfordhomeschoolers.org');
  assert.equal((await emailProvider.findDomain()).domain.id, 'd1');
  assert.equal((await emailProvider.addDomain()).domain.id, 'd1');
  assert.deepEqual(calls[1].body, { domain: 'sanfordhomeschoolers.org' });
  const { records } = await emailProvider.dnsRecords('d1');
  assert.deepEqual(records, [{ type: 'TXT', host: 'sanfordhomeschoolers.org', value: 'telnyx-domain-verification=d1', priority: undefined, required: true, status: 'pending' }]);
  assert.equal((await emailProvider.verifyDomain('d1')).domain.status, 'verified');
});

// A real request: "Be able to upload a banner image for weekly newsletter
// and emails."
test('the banner image (when one is uploaded) leads every email', async () => {
  process.env.TELNYX_API_KEY = 'KEY_test';
  process.env.EMAIL_FROM = 'news@example.org';
  const calls = mockFetch(() => ({ status: 200, body: { data: { id: 'm1' } } }));
  const emailProvider = require('../utils/emailProvider');
  stubBannerUrl = 'https://cdn.example.org/banner.png';
  await emailProvider.send('a@example.org', 'Hello', 'Plain body');
  assert.match(calls[0].body.html_body, /<img src="https:\/\/cdn\.example\.org\/banner\.png" alt=""/);
  await emailProvider.send('a@example.org', 'Hello', 'Plain body', { banner: false });
  assert.doesNotMatch(calls[1].body.html_body, /<img/);
  stubBannerUrl = null;
  await emailProvider.send('a@example.org', 'Hello', 'Plain body');
  assert.doesNotMatch(calls[2].body.html_body, /<img/);
});

test('EMAIL_FROM can carry the name too: "Sanford Co-op <hello@site.org>"', async () => {
  process.env.TELNYX_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'Sanford Co-op <hello@SanfordHomeschoolers.org>';
  const emailProvider = require('../utils/emailProvider');
  assert.equal(emailProvider.fromAddress(), 'hello@SanfordHomeschoolers.org');
  assert.equal(emailProvider.fromName(), 'Sanford Co-op');
  assert.equal(emailProvider.fromDomain(), 'sanfordhomeschoolers.org');
  process.env.EMAIL_FROM_NAME = 'Override';
  assert.equal(emailProvider.fromName(), 'Override');
});
