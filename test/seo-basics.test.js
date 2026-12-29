// Command Center findings ISS-0045..0051: long-lived caching with
// fingerprinted file addresses, page descriptions, canonical addresses,
// a sharing picture, the sign-in page kept out of search, a modern logo
// format, and schema.org data describing the group.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `seo-basics-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const { versionAssetLinks, buildManifest } = require('../utils/assetVersion');
const { textSummary } = require('../routes/public-site');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('caching: pages link to fingerprinted files, and files may be kept a day', async () => {
  const page = await request(app).get('/login');
  assert.match(page.text, /src="\/js\/csrf\.js\?v=[0-9a-f]{10}"/);
  assert.match(page.text, /href="\/css\/styles\.css\?v=[0-9a-f]{10}"/);
  const file = await request(app).get('/js/csrf.js');
  assert.match(file.headers['cache-control'], /max-age=86400/);
  const toml = fs.readFileSync(path.join(__dirname, '..', 'netlify.toml'), 'utf8');
  assert.match(toml, /for = "\/js\/\*"\s+\[headers\.values\]\s+Cache-Control = "public, max-age=86400/);
  assert.match(toml, /command = "npm ci && node scripts\/build-asset-versions\.js"/);
  // A changed file gets a new address; unknown files and links with a query are left alone.
  assert.equal(versionAssetLinks('<script src="/js/nope-missing.js"></script>'), '<script src="/js/nope-missing.js"></script>');
  assert.equal(versionAssetLinks('<link href="/css/styles.css?x=1">'), '<link href="/css/styles.css?x=1">');
  const manifest = buildManifest();
  assert.ok(manifest['/js/site-runtime.js'] && manifest['/js/shrink-title-to-fit.js']);
});

test('the sign-in page stays out of search', async () => {
  const page = await request(app).get('/login');
  assert.equal(page.headers['x-robots-tag'], 'noindex, nofollow');
  assert.match(page.text, /<meta name="robots" content="noindex, nofollow" \/>/);
  const robots = await request(app).get('/robots.txt');
  assert.doesNotMatch(robots.text, /Disallow: \/login/, 'search engines must be able to read the noindex rule');
});

test('the events page has a description and a canonical address', async () => {
  const page = await request(app).get('/events?view=list');
  assert.match(page.text, /<meta name="description" content="Upcoming field trips[^"]+" \/>/);
  assert.match(page.text, /<link rel="canonical" href="http:\/\/127\.0\.0\.1:\d+\/events" \/>/);
});

test('the home page has a description, a sharing picture, a modern logo and structured data', async () => {
  const page = await request(app).get('/');
  assert.match(page.text, /<meta name="description" content="[^"]{40,}" \/>/);
  assert.match(page.text, /<meta property="og:image" content="http:\/\/[^"]+\/img\/icon-512\.png" \/>/);
  assert.doesNotMatch(page.text, /logo\.png/);
  const ld = /<script type="application\/ld\+json">([^<]+)<\/script>/.exec(page.text);
  assert.ok(ld, 'structured data present');
  const data = JSON.parse(ld[1]);
  assert.equal(data['@type'], 'EducationalOrganization');
  assert.equal(data.name, 'Sanford Homeschoolers');
  assert.ok(data.url && data.logo && data.description);
  const logo = await request(app).get('/img/logo.webp');
  assert.equal(logo.status, 200);
  assert.match(logo.headers['content-type'], /image\/webp/);
});

test('a site page with no description of its own gets one from its text, without banners', () => {
  const html = '<div class="wx-announcement wx-ann-scroll"><span class="wx-sr-only">3 days free trial!</span><div class="wx-ann-track" aria-hidden="true"><span class="wx-ann-item" aria-hidden="true">3 days free trial!</span></div></div>'
    + '<section><h1>Pricing</h1><p>Membership is $40 per family each year and covers every class, park day and field trip we offer to our families.</p></section>';
  const text = textSummary(html);
  assert.ok(text.startsWith('Pricing Membership is $40'));
  assert.ok(!text.includes('free trial'));
  assert.ok(text.length <= 156);
});

test('on Netlify the fingerprints are read from the build file in the function folder', () => {
  // Netlify bundles the code into one file, so the build file is found
  // through LAMBDA_TASK_ROOT, like views/ (server.js).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lambda-root-'));
  fs.writeFileSync(path.join(root, 'asset-versions.json'), JSON.stringify({ '/js/csrf.js': 'abc123def0' }));
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, ['-e', "console.log(require('./utils/assetVersion').versionAssetLinks('<script src=\"/js/csrf.js\"></script>'))"], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, LAMBDA_TASK_ROOT: root },
  }).toString().trim();
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(out, '<script src="/js/csrf.js?v=abc123def0"></script>');
});
