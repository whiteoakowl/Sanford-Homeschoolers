// Flyers/Booklets (routes/booklets.js, utils/booklets.js). A real request:
// "Be able to create and download half page or full page booklets... a
// flyer/booklet tab on main admin portal... To start we need a parent
// co-op orientation. Student co-op orientation. Teacher co-op
// orientation and about our group." Plus "This tab will be on co-op admin
// portal as well" and "Be able to upload pdf or word doc pages to fill in
// the information for booklets as well."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `booklets-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';
process.env.MAIN_ADMIN_EMAIL = 'mainadmin@coop.local';
process.env.MAIN_ADMIN_PASSWORD = 'changeme123';

const request = require('supertest');
const JSZip = require('jszip');
const app = require('../server');
const db = require('../db');
const booklets = require('../utils/booklets');

test.before(() => app.ready);
test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
});

async function login(pagePath) {
  const loginRes = await request(app).post('/login').type('form').send({ email: process.env.MAIN_ADMIN_EMAIL, password: process.env.MAIN_ADMIN_PASSWORD });
  const cookie = loginRes.headers['set-cookie'];
  const page = await request(app).get(pagePath).set('Cookie', cookie);
  const csrfToken = /name="csrf-token" content="([^"]*)"/.exec(page.text)[1];
  return { cookie, csrfToken, page };
}

async function tinyDocx() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const para = (t, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${t}</w:t></w:r></w:p>`;
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${para('Field Day', 'Heading1')}${para('Bring water and sunscreen.')}${para('Schedule', 'Heading2')}${para('Games start at ten.')}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('the four starter booklets are added once and listed on Main Admin and Co-op Admin', async () => {
  const titles = (await db.prepare('SELECT title FROM booklets ORDER BY id').all()).map((r) => r.title);
  for (const t of ['Parent Co-op Orientation', 'Student Co-op Orientation', 'Teacher Co-op Orientation', 'About Our Group']) assert.ok(titles.includes(t), t);
  assert.equal(await booklets.addStarterBookletsOnce(), 0, 'runs only once');

  const { page } = await login('/main-admin/booklets');
  assert.equal(page.status, 200);
  assert.match(page.text, /Flyers\/Booklets/);
  assert.match(page.text, /Parent Co-op Orientation/);
  assert.match(page.text, /href="\/main-admin\/booklets"/, 'Main Admin nav link');

  const coop = await login('/admin/booklets');
  assert.equal(coop.page.status, 200);
  assert.match(coop.page.text, /Teacher Co-op Orientation/);
  assert.match(coop.page.text, /action="\/admin\/booklets\/new"/);
});

test('create a full page booklet, design a page, add/move/delete pages, change size', async () => {
  const { cookie, csrfToken } = await login('/main-admin/booklets');
  const created = await request(app).post('/main-admin/booklets/new').set('Cookie', cookie).type('form').send({ _csrf: csrfToken, title: 'Spring Flyer', size: 'full', starter: 'flyer' });
  assert.equal(created.status, 302);
  const id = Number(/\/main-admin\/booklets\/(\d+)$/.exec(created.headers.location)[1]);
  const booklet = await booklets.getBooklet(id);
  assert.equal(booklet.page_size, 'full');
  let pages = await booklets.getPages(id);
  assert.equal(pages.length, 1);
  assert.ok(pages[0].layout.elements.some((e) => e.text === 'Event Name'), 'starts from the flyer design');

  const editor = await request(app).get(`/main-admin/booklets/${id}`).set('Cookie', cookie);
  assert.equal(editor.status, 200);
  assert.match(editor.text, /id="booklet-data"/);
  assert.match(editor.text, /8\.5 × 11 in/);
  assert.match(editor.text, /data-action="page-add"/);

  const layout = { background: '#fdf6e3', elements: [{ id: 't1', type: 'text', field: 'custom', text: 'Hello\nWorld', x: 10, y: 10, width: 300, height: 80, fontSize: 20 }] };
  const saved = await request(app).post(`/main-admin/booklets/${id}/pages/${pages[0].id}`).set('Cookie', cookie).set('X-CSRF-Token', csrfToken).set('Accept', 'application/json').send({ layout });
  assert.equal(saved.status, 200);
  assert.deepEqual((await booklets.getPages(id))[0].layout, layout);
  const bad = await request(app).post(`/main-admin/booklets/${id}/pages/${pages[0].id}`).set('Cookie', cookie).set('X-CSRF-Token', csrfToken).set('Accept', 'application/json').send({ layout: { nope: 1 } });
  assert.equal(bad.status, 400);

  const act = (pageId, action) => request(app).post(`/main-admin/booklets/${id}/pages/${pageId}/action`).set('Cookie', cookie).set('X-CSRF-Token', csrfToken).set('Accept', 'application/json').send({ action });
  const dup = await act(pages[0].id, 'duplicate');
  assert.equal(dup.body.ok, true);
  const added = await act(pages[0].id, 'add');
  pages = await booklets.getPages(id);
  assert.deepEqual(pages.map((p) => p.id), [pages[0].id, added.body.pageId, dup.body.pageId]);
  await act(added.body.pageId, 'later');
  pages = await booklets.getPages(id);
  assert.equal(pages[2].id, added.body.pageId);
  await act(added.body.pageId, 'delete');
  assert.equal((await booklets.getPages(id)).length, 2);

  await request(app).post(`/main-admin/booklets/${id}/settings`).set('Cookie', cookie).type('form').send({ _csrf: csrfToken, title: 'Spring Flyer', size: 'half' });
  const scaled = (await booklets.getPages(id))[0].layout.elements[0];
  assert.equal(scaled.width, Math.round(300 * 528 / 816));
  assert.equal((await booklets.getBooklet(id)).page_size, 'half');

  const print = await request(app).get(`/main-admin/booklets/${id}/print`).set('Cookie', cookie);
  assert.equal(print.status, 200);
  assert.match(print.text, /@page \{ size: 5\.5in 8\.5in/);
  assert.match(print.text, /white-space: pre-wrap/, 'line breaks kept');
  const folded = await request(app).get(`/main-admin/booklets/${id}/print?layout=booklet`).set('Cookie', cookie);
  assert.match(folded.text, /@page \{ size: 11in 8\.5in/);
  assert.equal((folded.text.match(/booklet-sheet booklet-sheet-spread/g) || []).length, 2, 'two pages pad to one sheet, two sides');

  const copy = await request(app).post(`/main-admin/booklets/${id}/duplicate`).set('Cookie', cookie).type('form').send({ _csrf: csrfToken });
  const copyId = Number(/booklets\/(\d+)/.exec(copy.headers.location)[1]);
  assert.equal((await booklets.getPages(copyId)).length, 2);
  await request(app).post(`/main-admin/booklets/${copyId}/delete`).set('Cookie', cookie).type('form').send({ _csrf: csrfToken });
  assert.equal(await booklets.getBooklet(copyId), undefined);
});

test('Word and PDF text import add designed pages', async () => {
  const { cookie, csrfToken } = await login('/admin/booklets');
  const created = await request(app).post('/admin/booklets/new').set('Cookie', cookie).type('form').send({ _csrf: csrfToken, title: 'Imported', size: 'half', starter: '' });
  const id = Number(/\/admin\/booklets\/(\d+)$/.exec(created.headers.location)[1]);

  const docx = await request(app).post(`/admin/booklets/${id}/import?_csrf=${csrfToken}`).set('Cookie', cookie)
    .field('mode', 'replace').attach('file', await tinyDocx(), 'field-day.docx');
  assert.equal(docx.status, 302);
  assert.match(decodeURIComponent(docx.headers.location), /Imported 1 page/);
  const pages = await booklets.getPages(id);
  assert.equal(pages.length, 1);
  const texts = pages[0].layout.elements.filter((e) => e.type === 'text').map((e) => e.text);
  assert.ok(texts.includes('Field Day') && texts.includes('Bring water and sunscreen.') && texts.includes('Schedule'));

  const long = Array.from({ length: 40 }, (_, i) => ({ type: i % 8 === 0 ? 'heading' : 'para', text: `Line ${i} `.repeat(30) }));
  const pdf = await request(app).post(`/admin/booklets/${id}/import-blocks`).set('Cookie', cookie).set('X-CSRF-Token', csrfToken).set('Accept', 'application/json').send({ mode: 'append', blocks: long });
  assert.equal(pdf.body.ok, true);
  assert.ok(pdf.body.count > 3, 'long text flows over several pages');
  const all = await booklets.getPages(id);
  assert.equal(all.length, 1 + pdf.body.count);
  for (const p of all) {
    for (const el of p.layout.elements) assert.ok(el.y + el.height <= 816, 'nothing runs off the page');
  }

  const pics = await request(app).post(`/admin/booklets/${id}/import-blocks`).set('Cookie', cookie).set('X-CSRF-Token', csrfToken).set('Accept', 'application/json').send({ mode: 'append', pictures: ['/uploads/booklets/a.jpg', 'javascript:alert(1)'] });
  assert.equal(pics.body.count, 1, 'only uploaded pictures are used');
});

test('folded booklet page order', () => {
  assert.deepEqual(booklets.bookletSpreads(8), [
    { left: 7, right: 0 }, { left: 1, right: 6 }, { left: 5, right: 2 }, { left: 3, right: 4 },
  ]);
  assert.deepEqual(booklets.bookletSpreads(3), [{ left: null, right: 0 }, { left: 1, right: 2 }]);
});

test('cover designs: twelve templates, artwork files exist, titles fit, Create form starts from one', async () => {
  const covers = require('../utils/bookletCovers');
  for (const sizeKey of ['half', 'full']) {
    const size = booklets.sizeOf(sizeKey);
    const list = covers.coverTemplates(size);
    assert.equal(list.length, 12, 'six designs, cream and white');
    assert.ok(booklets.pageTemplates(sizeKey).slice(0, 12).every((t, i) => t.name === list[i].name));
    for (const t of list) {
      for (const el of t.layout.elements) {
        if (el.type === 'image') assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', el.src)), el.src);
        if (el.type === 'text') assert.ok(el.x >= 0 && el.x + el.width <= size.width, `${t.name} text inside the page`);
      }
    }
  }
  const long = covers.coverLayout(booklets.sizeOf('half'), 'catalog', 'white', { title: 'Teacher Co-op\nOrientation' });
  const title = long.elements.find((e) => e.type === 'text');
  assert.ok(title.fontSize * 0.7 * 'Teacher Co-op'.length <= title.width + 1, 'title shrinks to fit its line');

  const { cookie, csrfToken } = await login('/main-admin/booklets');
  const page = await request(app).get('/main-admin/booklets').set('Cookie', cookie);
  assert.match(page.text, /value="cover:resource:white"/);
  const created = await request(app).post('/main-admin/booklets/new').set('Cookie', cookie).type('form').send({ _csrf: csrfToken, title: 'Fall Event Guide', size: 'half', starter: 'cover:event:cream' });
  const id = Number(/booklets\/(\d+)$/.exec(created.headers.location)[1]);
  const pages = await booklets.getPages(id);
  assert.equal(pages.length, 3, 'cover, text page, back cover');
  assert.ok(pages[0].layout.elements.some((e) => e.text === 'Fall Event Guide'));
  assert.ok(pages[0].layout.elements.some((e) => e.src === '/img/booklet-covers/event-cream-half.jpg'));
});
