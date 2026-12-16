// A real request: "Every portal should say hello, [members name]".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `portal-greeting-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `portal-greeting-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));

test('Main Admin and Co-op Admin home pages greet the member by name', async () => {
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  for (const url of ['/main-admin', '/admin']) {
    const res = await agent.get(url);
    assert.equal(res.status, 200, url);
    assert.match(res.text, /class="portal-greeting">Hello, Main Admin</, url);
  }
});

test('Parent, Student and Teacher home pages say Hello, not Welcome', () => {
  for (const view of ['parent-home', 'student-home', 'teacher-home']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'views', `${view}.ejs`), 'utf8');
    assert.match(src, /<h1>Hello, <%= member\.name %><\/h1>/, view);
  }
});
