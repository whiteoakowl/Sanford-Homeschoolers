// Security (ACC-014/ACC-015): every Co-op Admin address is covered by a
// page permission in utils/portalPageCatalog.js, so a co-op admin whose
// position doesn't include a page (rosters, name tags with allergy notes,
// accounting...) can't reach it by typing the address, an export link,
// or a form post. Only the addresses below are open to every co-op admin
// on purpose.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { coopAdminKeysForUrl } = require('../utils/portalPageCatalog');

const ROOT = path.join(__dirname, '..');
const OPEN_ON_PURPOSE = new Set([
  'GET /admin/absence-list', // forwards to Logs, which is checked
  'GET /admin/checkinout-log', // forwards to Logs, which is checked
  'GET /admin/search', // names and ID numbers only
  // The Admin Inbox: messages members send to the co-op's admins.
  'GET /admin/inbox', 'POST /admin/inbox/email-settings', 'GET /admin/inbox/1', 'POST /admin/inbox/1/reply', 'POST /admin/inbox/1/status',
]);

test('every Co-op Admin address needs a page permission', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const open = [];
  let checked = 0;
  for (const file of fs.readdirSync(path.join(ROOT, 'routes'))) {
    if (!file.startsWith('admin-') || !file.endsWith('.js')) continue;
    const name = file.replace(/\.js$/, '');
    const bases = [];
    const variable = new RegExp(`const (\\w+) = require\\('\\./routes/${name}'\\)`).exec(server);
    if (variable) for (const m of server.matchAll(new RegExp(`app\\.use\\('([^']+)'[^\\n]*\\b${variable[1]}\\b`, 'g'))) bases.push(m[1]);
    for (const m of server.matchAll(new RegExp(`app\\.use\\('([^']+)'[^\\n]*require\\('\\./routes/${name}'\\)`, 'g'))) bases.push(m[1]);
    const src = fs.readFileSync(path.join(ROOT, 'routes', file), 'utf8');
    for (const base of bases.filter((b) => b === '/admin' || b.startsWith('/admin/'))) {
      for (const m of src.matchAll(/router\.(get|post)\('([^']+)'/g)) {
        const url = (base + m[2]).replace(/:[a-zA-Z]+/g, '1').replace(/\/+$/, '');
        if (!url || url === '/admin') continue;
        checked += 1;
        const label = `${m[1].toUpperCase()} ${url}`;
        if (coopAdminKeysForUrl(url).length === 0 && !OPEN_ON_PURPOSE.has(label)) open.push(`${label} (routes/${file})`);
      }
    }
  }
  assert.ok(checked > 200, `checked ${checked} addresses`);
  assert.deepEqual(open, [], 'add these to a page in utils/portalPageCatalog.js');
});
