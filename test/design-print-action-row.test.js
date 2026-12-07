// A real request: "Design/print tab. Printing subpage. Row should be filter
// button, print button and pdf download button. Fit to text side by side."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `design-print-action-row-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `design-print-action-row-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];
const binary = (res, cb) => { const d = []; res.on('data', (x) => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); };

test('every member print panel opens with Filter, Print and PDF in one row; Schedule Cards has a PDF now', async () => {
  const cookie = (await request(app).post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' })).headers['set-cookie'];
  for (const url of ['/admin/design?tab=print', '/main-admin/name-tags?tab=print']) {
    const page = await request(app).get(url).set('Cookie', cookie);
    assert.equal(page.status, 200);
    for (const prefix of ['schedule-print', 'name-tag-bulk', 'cards-duplex', 'barcodes', 'barcode-labels']) {
      assert.match(
        page.text,
        new RegExp(`<div class="print-action-row">\\s*<button type="button" class="roster-action-btn" id="${prefix}-filter-btn">Filter</button>\\s*<button type="submit" class="primary-btn">Print</button>\\s*<button type="submit" formaction="[^"]*download[^"]*\\.pdf"`),
        `${url} ${prefix}`
      );
    }
    assert.doesNotMatch(page.text, /name-tag-bulk-submit/, `${url}: no leftover full-width Print buttons`);
  }

  const memberId = (await db.prepare("INSERT INTO members (name, barcode, member_type, active) VALUES ('Card Kid', 'card-kid', 'student', 1) RETURNING id").get()).id;
  const page = await request(app).get('/admin/design?tab=print').set('Cookie', cookie);
  for (const url of ['/admin/schedule/print-cards/download.pdf', '/main-admin/name-tags/print-cards/download.pdf']) {
    const res = await request(app).post(url).set('Cookie', cookie).type('form').send({ _csrf: csrfOf(page.text), memberIds: String(memberId) }).buffer(true).parse(binary);
    assert.equal(res.status, 200, url);
    assert.match(res.headers['content-type'], /application\/pdf/);
    assert.equal(res.body.slice(0, 5).toString(), '%PDF-');
  }
});
