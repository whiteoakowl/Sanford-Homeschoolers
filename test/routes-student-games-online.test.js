// Coverage for a real request: "Set up the games to where it will show
// other students online that you can play games with. If you select the
// name a notification will pop up on the other students portal to say,
// this person would like to play this game with you." With the site
// owner's choices: real online play for Tic Tac Toe / Connect Four /
// Checkers / Chess, names shown as first name + last initial, students
// can hide themselves and parents can turn invites off for a child.
// See utils/gameLobby.js and routes/student-games-online.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `games-online-test-db-${process.pid}.db`);
const testUploadsDir = path.join(os.tmpdir(), `games-online-test-uploads-${process.pid}`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = testUploadsDir;
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');

test.before(() => app.ready);
const db = require('../db');
const { hashPassword } = require('../utils/portalAuth');
const lobby = require('../utils/gameLobby');

test.after(() => {
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(testUploadsDir, { recursive: true, force: true });
});

let counter = 0;
async function createAccount(name, { type = 'student', role = 'student', familyId = null } = {}) {
  counter += 1;
  const code = `gamesonline${counter}`;
  const fam = familyId || (await db.prepare('INSERT INTO families (name) VALUES (?) RETURNING id').get(`${name} Family`)).id;
  const email = `${code}@example.com`;
  const memberId = (
    await db
      .prepare('INSERT INTO members (name, barcode, member_code, member_type, family_id, active) VALUES (?, ?, ?, ?, ?, 1) RETURNING id')
      .get(name, code, code, type, fam)
  ).id;
  const accountId = (
    await db
      .prepare("INSERT INTO member_accounts (member_id, email, password_hash, status, approved_at) VALUES (?, ?, ?, 'active', now_text()) RETURNING id")
      .get(memberId, email, hashPassword('testpassword123'))
  ).id;
  const r = await db.prepare('SELECT id FROM roles WHERE key = ?').get(role);
  await db.prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?)').run(accountId, r.id);
  const agent = request.agent(app);
  await agent.post('/login').type('form').send({ email, password: 'testpassword123' });
  const home = await agent.get(role === 'student' ? '/student/games' : '/parent/game-invites');
  const csrf = (home.text.match(/name="csrf-token" content="([^"]+)"/) || [])[1];
  return { memberId, accountId, familyId: fam, agent, csrf };
}

function post(user, url, body) {
  return user.agent.post(url).set('X-CSRF-Token', user.csrf).set('Accept', 'application/json').send(body || {});
}

test('display names are first name + last initial', () => {
  assert.equal(lobby.displayName('Emma Rose Smith'), 'Emma S.');
  assert.equal(lobby.displayName('Liam'), 'Liam');
  assert.equal(lobby.displayName(''), 'A student');
});

test('Games page shows the online panel and every Student Portal page loads the lobby script', async () => {
  const s = await createAccount('Panel Kid');
  const games = await s.agent.get('/student/games');
  assert.equal(games.status, 200);
  assert.match(games.text, /id="game-lobby-panel"/);
  assert.match(games.text, /Show me online for game invites/);
  assert.match(games.text, /Chess \(play together online\)/);
  assert.match(games.text, /src="\/js\/game-lobby.js(?:\?v=[0-9a-f]+)?"/);
  const home = await s.agent.get('/student');
  assert.match(home.text, /src="\/js\/game-lobby.js(?:\?v=[0-9a-f]+)?"/);
  const play = await s.agent.get('/student/games/play/chess');
  assert.match(play.text, /id="game-lobby-panel"[^>]*data-game="chess"/);
  assert.doesNotMatch(play.text, /game-online.js/);
});

test('full flow: online list, invite popup data, accept opens a match for both', async () => {
  const a = await createAccount('Ava Online Jones');
  const b = await createAccount('Ben Online Carter');
  await post(a, '/student/games/online/poll');
  await post(b, '/student/games/online/poll');

  const list = await a.agent.get('/student/games/online/players');
  const names = list.body.players.map((p) => p.name);
  assert.ok(names.includes('Ben C.'), names.join());
  assert.ok(!names.includes('Ava J.'), 'never lists yourself');
  assert.ok(!names.some((n) => n.includes('Carter')), 'full last name never shown');

  const inv = await post(a, '/student/games/online/invite', { to: b.accountId, game: 'chess' });
  assert.equal(inv.status, 200, JSON.stringify(inv.body));

  const dup = await post(a, '/student/games/online/invite', { to: b.accountId, game: 'chess' });
  assert.equal(dup.status, 400);

  const bPoll = await post(b, '/student/games/online/poll');
  assert.equal(bPoll.body.incoming.length, 1);
  assert.equal(bPoll.body.incoming[0].fromName, 'Ava J.');
  assert.equal(bPoll.body.incoming[0].gameTitle, 'Chess');

  // Someone else can't answer Ben's invite.
  const c = await createAccount('Cal Online Diaz');
  const steal = await post(c, `/student/games/online/invites/${bPoll.body.incoming[0].id}/respond`, { accept: true });
  assert.equal(steal.status, 400);

  const acc = await post(b, `/student/games/online/invites/${bPoll.body.incoming[0].id}/respond`, { accept: true });
  assert.equal(acc.status, 200);
  const m = acc.body.url.match(/^\/student\/games\/play\/chess\?match=(\d+)$/);
  assert.ok(m, acc.body.url);
  const matchId = m[1];

  const aPoll = await post(a, '/student/games/online/poll');
  assert.equal(aPoll.body.answers.length, 1);
  assert.equal(aPoll.body.answers[0].status, 'accepted');
  assert.equal(aPoll.body.answers[0].url, acc.body.url);
  // Shown once only.
  assert.equal((await post(a, '/student/games/online/poll')).body.answers.length, 0);

  // The play page with ?match= loads the online script and bar.
  const page = await b.agent.get(acc.body.url);
  assert.match(page.text, /id="game-online-bar" class="game-online-bar" data-match="\d+"/);
  assert.match(page.text, /game-online.js/);

  // Turns: Ava (player 1, inviter) moves first.
  const view = (await a.agent.get(`/student/games/online/match/${matchId}`)).body.match;
  assert.equal(view.you, 1);
  assert.equal(view.turn, 1);
  assert.deepEqual(view.names, { 1: 'Ava J.', 2: 'Ben C.' });

  const early = await post(b, `/student/games/online/match/${matchId}/move`, { version: 0, state: { x: 1 } });
  assert.equal(early.status, 409, 'not your turn');
  const mv = await post(a, `/student/games/online/match/${matchId}/move`, { version: 0, state: { grid: [], turn: 'b' } });
  assert.equal(mv.status, 200);
  assert.equal(mv.body.version, 1);
  const stale = await post(b, `/student/games/online/match/${matchId}/move`, { version: 0, state: {} });
  assert.equal(stale.status, 409, 'stale version');
  const bView = (await b.agent.get(`/student/games/online/match/${matchId}`)).body.match;
  assert.equal(bView.turn, 2);
  assert.deepEqual(bView.state, { grid: [], turn: 'b' });

  const win = await post(b, `/student/games/online/match/${matchId}/move`, { version: 1, state: { done: true }, winner: 2 });
  assert.equal(win.status, 200);
  const done = (await a.agent.get(`/student/games/online/match/${matchId}`)).body.match;
  assert.equal(done.status, 'finished');
  assert.equal(done.winner, 2);
  assert.equal((await post(a, `/student/games/online/match/${matchId}/move`, { version: 2, state: {} })).status, 409);

  const re = await post(a, `/student/games/online/match/${matchId}/rematch`);
  assert.equal(re.status, 200);
  const again = (await a.agent.get(`/student/games/online/match/${matchId}`)).body.match;
  assert.equal(again.status, 'active');
  assert.equal(again.turn, 1);
  assert.equal(again.state, null);

  // Outsiders can't see or play the match.
  assert.equal((await c.agent.get(`/student/games/online/match/${matchId}`)).status, 404);
  assert.equal((await post(c, `/student/games/online/match/${matchId}/move`, { version: 3, state: {} })).status, 404);

  await post(b, `/student/games/online/match/${matchId}/leave`);
  const left = (await a.agent.get(`/student/games/online/match/${matchId}`)).body.match;
  assert.equal(left.status, 'abandoned');
  assert.equal(left.leftBy, 2);
});

test('declining tells the sender; solo games open without a match', async () => {
  const a = await createAccount('Dee Solo Evans');
  const b = await createAccount('Eli Solo Fox');
  await post(b, '/student/games/online/poll');
  await post(a, '/student/games/online/invite', { to: b.accountId, game: 'snake' });
  let inc = (await post(b, '/student/games/online/poll')).body.incoming[0];
  await post(b, `/student/games/online/invites/${inc.id}/respond`, { accept: false });
  const ans = (await post(a, '/student/games/online/poll')).body.answers;
  assert.equal(ans[0].status, 'declined');
  assert.equal(ans[0].toName, 'Eli F.');

  await post(a, '/student/games/online/invite', { to: b.accountId, game: 'snake' });
  inc = (await post(b, '/student/games/online/poll')).body.incoming[0];
  const acc = await post(b, `/student/games/online/invites/${inc.id}/respond`, { accept: true });
  assert.equal(acc.body.url, '/student/games/play/snake');
});

test('hidden students and parent-blocked children are never listed or invitable', async () => {
  const a = await createAccount('Fay Hide Green');
  const hidden = await createAccount('Gus Hide Hall');
  await post(a, '/student/games/online/poll');
  await post(hidden, '/student/games/online/poll');
  const set = await post(hidden, '/student/games/online/settings', { hidden: true });
  assert.equal(set.body.hidden, true);
  let names = (await a.agent.get('/student/games/online/players')).body.players.map((p) => p.name);
  assert.ok(!names.includes('Gus H.'));
  assert.equal((await post(a, '/student/games/online/invite', { to: hidden.accountId, game: 'chess' })).status, 400);
  await post(hidden, '/student/games/online/settings', { hidden: false });
  names = (await a.agent.get('/student/games/online/players')).body.players.map((p) => p.name);
  assert.ok(names.includes('Gus H.'));

  // A parent in Gus's family turns invites off; Gus can't undo it.
  const parent = await createAccount('Hal Parent Hall', { type: 'parent', role: 'parent', familyId: hidden.familyId });
  const page = await parent.agent.get('/parent/game-invites');
  assert.equal(page.status, 200);
  assert.match(page.text, /Gus Hide Hall/);
  const save = await parent.agent.post('/parent/game-invites').type('form').send({ _csrf: parent.csrf });
  assert.equal(save.status, 302);
  assert.equal((await lobby.settingsForMember(hidden.memberId)).parentBlocked, true);
  await post(hidden, '/student/games/online/settings', { hidden: false });
  names = (await a.agent.get('/student/games/online/players')).body.players.map((p) => p.name);
  assert.ok(!names.includes('Gus H.'));
  const gusPlayers = (await hidden.agent.get('/student/games/online/players')).body;
  assert.equal(gusPlayers.blocked, true);
  assert.deepEqual(gusPlayers.players, []);
  assert.equal((await post(hidden, '/student/games/online/invite', { to: a.accountId, game: 'chess' })).status, 400);

  // A parent can only change their own children.
  const otherParent = await createAccount('Ivy Other Parent', { type: 'parent', role: 'parent' });
  await otherParent.agent.post('/parent/game-invites').type('form').send({ _csrf: otherParent.csrf, allowed: String(hidden.memberId) });
  assert.equal((await lobby.settingsForMember(hidden.memberId)).parentBlocked, true);

  await parent.agent.post('/parent/game-invites').type('form').send({ _csrf: parent.csrf, allowed: String(hidden.memberId) });
  assert.equal((await lobby.settingsForMember(hidden.memberId)).parentBlocked, false);
});

test('offline students, unknown games, self-invites and spam are refused', async () => {
  const a = await createAccount('Jo Limit King');
  const offline = await createAccount('Kim Limit Lee');
  assert.equal((await post(a, '/student/games/online/invite', { to: offline.accountId, game: 'chess' })).status, 400, 'offline');
  await post(offline, '/student/games/online/poll');
  assert.equal((await post(a, '/student/games/online/invite', { to: offline.accountId, game: 'not-a-game' })).status, 400);
  assert.equal((await post(a, '/student/games/online/invite', { to: a.accountId, game: 'chess' })).status, 400);

  // Stale presence = offline.
  await db.prepare('UPDATE game_presence SET last_seen_ms = ? WHERE member_account_id = ?').run(Date.now() - lobby.ONLINE_WINDOW_MS - 1000, offline.accountId);
  assert.equal((await post(a, '/student/games/online/invite', { to: offline.accountId, game: 'chess' })).status, 400);

  // Rate limit: at most MAX_INVITES_PER_MINUTE a minute.
  const targets = [];
  for (let i = 0; i < lobby.MAX_INVITES_PER_MINUTE + 1; i++) {
    const t = await createAccount(`Spam Target${i} Moe`);
    await post(t, '/student/games/online/poll');
    targets.push(t);
  }
  const statuses = [];
  for (const t of targets) statuses.push((await post(a, '/student/games/online/invite', { to: t.accountId, game: 'chess' })).status);
  assert.deepEqual(statuses.slice(0, lobby.MAX_INVITES_PER_MINUTE), new Array(lobby.MAX_INVITES_PER_MINUTE).fill(200));
  assert.equal(statuses[lobby.MAX_INVITES_PER_MINUTE], 400);
});

test('invites expire after two minutes', async () => {
  const a = await createAccount('Lu Expire Nash');
  const b = await createAccount('Max Expire Ortiz');
  await post(b, '/student/games/online/poll');
  await post(a, '/student/games/online/invite', { to: b.accountId, game: 'connect-four' });
  await db.prepare('UPDATE game_invites SET created_ms = created_ms - ? WHERE from_account_id = ?').run(lobby.INVITE_TTL_MS + 1000, a.accountId);
  const bPoll = await post(b, '/student/games/online/poll');
  assert.equal(bPoll.body.incoming.length, 0);
  const ans = (await post(a, '/student/games/online/poll')).body.answers;
  assert.equal(ans[0].status, 'expired');
});

test('only signed-in students reach the lobby; a move can\'t be huge', async () => {
  const anon = await request(app).get('/student/games/online/players');
  assert.notEqual(anon.status, 200);
  const parent = await createAccount('Ned Only Parent', { type: 'parent', role: 'parent' });
  assert.equal((await parent.agent.get('/student/games/online/players')).status, 403);

  const a = await createAccount('Oli Big Park');
  const b = await createAccount('Pia Big Quinn');
  await post(b, '/student/games/online/poll');
  await post(a, '/student/games/online/invite', { to: b.accountId, game: 'tic-tac-toe' });
  const inc = (await post(b, '/student/games/online/poll')).body.incoming[0];
  const acc = await post(b, `/student/games/online/invites/${inc.id}/respond`, { accept: true });
  const matchId = acc.body.url.split('match=')[1];
  const big = await post(a, `/student/games/online/match/${matchId}/move`, { version: 0, state: { junk: 'x'.repeat(30000) } });
  assert.equal(big.status, 400);
});

test('cleanup removes day-old invites and week-old games', async () => {
  const a = await createAccount('Quin Clean Ross');
  const b = await createAccount('Rae Clean Shaw');
  await post(b, '/student/games/online/poll');
  await post(a, '/student/games/online/invite', { to: b.accountId, game: 'chess' });
  const inc = (await post(b, '/student/games/online/poll')).body.incoming[0];
  const acc = await post(b, `/student/games/online/invites/${inc.id}/respond`, { accept: true });
  const matchId = Number(acc.body.url.split('match=')[1]);
  const later = Date.now() + 8 * 24 * 60 * 60 * 1000;
  await lobby.cleanup(later);
  assert.equal(await db.prepare('SELECT id FROM game_invites WHERE id = ?').get(inc.id), undefined);
  assert.equal(await db.prepare('SELECT id FROM game_matches WHERE id = ?').get(matchId), undefined);
});
