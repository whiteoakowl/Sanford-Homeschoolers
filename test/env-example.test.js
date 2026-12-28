// DEP-006 (environment variables documented): every setting the app reads
// from process.env is listed in .env.example, so a new install or a
// rebuilt Netlify site knows everything it needs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// Set by the platform or the test runner, never by hand.
const PLATFORM = new Set(['URL', 'NODE_TEST_CONTEXT', 'LAMBDA_TASK_ROOT', 'PLAYWRIGHT_BROWSERS_PATH', 'NODE_ENV']);

function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'test', '.git', 'a11y'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('.env.example lists every setting the app reads', () => {
  const used = new Set();
  for (const file of jsFiles(ROOT)) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) used.add(m[1]);
  }
  const example = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const listed = new Set([...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
  const missing = [...used].filter((name) => !PLATFORM.has(name) && !listed.has(name)).sort();
  assert.deepEqual(missing, [], `add these to .env.example: ${missing.join(', ')}`);
  assert.ok(used.size > 20);
});
