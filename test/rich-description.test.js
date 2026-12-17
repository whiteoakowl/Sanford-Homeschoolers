// A real request: "Description box should be like creating a real
// document. Formatting titles, paragraphs, sections, click expand to edit
// in more realistic document editing" - every Description box. The boxes
// save the shared editor's HTML (public/js/rich-description.js); pages
// show it with richText()/plainText() (utils/richText.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `rich-description-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `rich-description-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const { richText, plainText } = require('../utils/richText');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('richText keeps headings/paragraphs, strips anything unsafe, and turns old plain text into paragraphs', () => {
  assert.equal(richText('<h2>Rules</h2><p>Walk, <strong>do not</strong> run.</p>'), '<h2>Rules</h2><p>Walk, <strong>do not</strong> run.</p>');
  const evil = richText('<p onclick="x()">Hi<script>alert(1)</script><img src="javascript:alert(1)"></p>');
  assert.doesNotMatch(evil, /script|onclick|javascript/);
  assert.equal(richText('Line one\nline two\n\nNew <para> & more'), '<p>Line one<br />line two</p><p>New &lt;para&gt; &amp; more</p>');
  assert.equal(richText('<p></p>'), '');
  assert.equal(richText(null), '');
});

test('plainText gives one readable line from editor HTML and leaves plain text alone', () => {
  assert.equal(plainText('<h2>Rules</h2><p>Walk &amp; talk.</p>'), 'Rules Walk & talk.');
  assert.equal(plainText('a < b and c > d'), 'a < b and c > d');
  assert.equal(plainText(undefined), '');
});

test('every page loads the description editor, the toolbar is served, and short fields stay plain', async () => {
  const head = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'head.ejs'), 'utf8');
  assert.match(head, /\/js\/rich-description\.js/);
  const bar = await request(app).get('/editor/toolbar');
  assert.equal(bar.status, 200);
  assert.match(bar.text, /forum-editor-toolbar/);
  assert.match(bar.text, /data-forum-cmd="formatBlock"/);
  assert.doesNotMatch(bar.text, /<symbol id="icon-maximize"/);
  assert.match((await request(app).get('/editor/toolbar?sprite=1')).text, /<symbol id="icon-maximize"/);
  for (const f of ['admin-accounting-invoice-form.ejs', 'name-tag.ejs', 'student-nature-news.ejs']) {
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'views', f), 'utf8'), /name="description" data-plain-text/, f);
  }
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'forum-editor.js'), 'utf8');
  assert.match(js, /forum-editor-expand/, 'editor bundle has the Expand button');
  assert.match(js, /ForumEditor/, 'editor bundle exposes ForumEditor.init');
});
