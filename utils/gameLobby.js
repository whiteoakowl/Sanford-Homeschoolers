// Student Portal game lobby: who's online, invites, and two-player online
// matches. A real request: "Set up the games to where it will show other
// students online that you can play games with. If you select the name a
// notification will pop up on the other students portal to say, this
// person would like to play this game with you." Decisions made with the
// site owner:
//   - Real online play for Tic Tac Toe, Connect Four, Checkers and Chess
//     (each student on their own device, turns synced); for every other
//     game an accepted invite just opens the same game for both.
//   - Everyone in the list is a signed-in student, shown as first name +
//     last initial ("Emma R.").
//   - A student can hide themselves; a parent can turn invites off for a
//     child, and that wins.
// Everything is plain polling (public/js/game-lobby.js, game-online.js) -
// the site runs as serverless functions with no long-lived connections.
const db = require('../db');
const { GAMES } = require('./gamesCatalog');

const ONLINE_WINDOW_MS = 60 * 1000; // seen this recently = online
const INVITE_TTL_MS = 2 * 60 * 1000; // an unanswered invite expires
const MAX_INVITES_PER_MINUTE = 6;
const MAX_STATE_BYTES = 20000;
const MULTIPLAYER_GAMES = new Set(['tic-tac-toe', 'connect-four', 'checkers', 'chess']);
const GAME_TITLES = new Map(GAMES.map((g) => [g.key, g.title]));

function gameTitle(key) {
  return GAME_TITLES.get(key) || null;
}

function isMultiplayer(key) {
  return MULTIPLAYER_GAMES.has(key);
}

// "Emma Rose Smith" -> "Emma S."; a single name stays as it is.
function displayName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'A student';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

// The student (account + member) behind an account, or null if the
// account isn't an active student.
async function studentForAccount(accountId) {
  return db
    .prepare(
      `SELECT ma.id AS account_id, m.id AS member_id, m.name, m.family_id
       FROM member_accounts ma
       JOIN members m ON m.id = ma.member_id
       JOIN member_account_roles mar ON mar.member_account_id = ma.id
       JOIN roles r ON r.id = mar.role_id AND r.key = 'student'
       WHERE ma.id = ? AND ma.status = 'active' AND m.active = 1`
    )
    .get(accountId);
}

async function settingsForMember(memberId) {
  const row = await db.prepare('SELECT student_hidden, parent_blocked FROM game_invite_settings WHERE member_id = ?').get(memberId);
  return { studentHidden: !!(row && row.student_hidden), parentBlocked: !!(row && row.parent_blocked) };
}

async function setStudentHidden(memberId, hidden) {
  await db
    .prepare(
      `INSERT INTO game_invite_settings (member_id, student_hidden) VALUES (?, ?)
       ON CONFLICT (member_id) DO UPDATE SET student_hidden = excluded.student_hidden`
    )
    .run(memberId, hidden ? 1 : 0);
}

async function setParentBlocked(memberId, blocked) {
  await db
    .prepare(
      `INSERT INTO game_invite_settings (member_id, parent_blocked) VALUES (?, ?)
       ON CONFLICT (member_id) DO UPDATE SET parent_blocked = excluded.parent_blocked`
    )
    .run(memberId, blocked ? 1 : 0);
}

function invitable(settings) {
  return !settings.studentHidden && !settings.parentBlocked;
}

async function heartbeat(accountId, nowMs = Date.now()) {
  await db
    .prepare(
      `INSERT INTO game_presence (member_account_id, last_seen_ms) VALUES (?, ?)
       ON CONFLICT (member_account_id) DO UPDATE SET last_seen_ms = excluded.last_seen_ms`
    )
    .run(accountId, nowMs);
}

// Other students online right now who can be invited.
async function onlineStudents(viewerAccountId, nowMs = Date.now()) {
  const rows = await db
    .prepare(
      `SELECT ma.id AS account_id, m.name
       FROM game_presence p
       JOIN member_accounts ma ON ma.id = p.member_account_id AND ma.status = 'active'
       JOIN members m ON m.id = ma.member_id AND m.active = 1
       JOIN member_account_roles mar ON mar.member_account_id = ma.id
       JOIN roles r ON r.id = mar.role_id AND r.key = 'student'
       LEFT JOIN game_invite_settings s ON s.member_id = m.id
       WHERE p.last_seen_ms >= ? AND ma.id <> ?
         AND COALESCE(s.student_hidden, 0) = 0 AND COALESCE(s.parent_blocked, 0) = 0
       ORDER BY m.name`
    )
    .all(nowMs - ONLINE_WINDOW_MS, viewerAccountId);
  const seen = new Set();
  return rows
    .filter((r) => (seen.has(r.account_id) ? false : seen.add(r.account_id)))
    .map((r) => ({ accountId: r.account_id, name: displayName(r.name) }));
}

async function isOnline(accountId, nowMs = Date.now()) {
  const row = await db.prepare('SELECT last_seen_ms FROM game_presence WHERE member_account_id = ?').get(accountId);
  return !!row && Number(row.last_seen_ms) >= nowMs - ONLINE_WINDOW_MS;
}

// Returns { ok: true, inviteId } or { ok: false, error } with a message
// fit to show a student.
async function sendInvite(fromAccountId, toAccountId, gameKey, nowMs = Date.now()) {
  if (!gameTitle(gameKey)) return { ok: false, error: 'That game doesn\'t exist.' };
  if (fromAccountId === toAccountId) return { ok: false, error: 'You can\'t invite yourself.' };
  const from = await studentForAccount(fromAccountId);
  const to = await studentForAccount(toAccountId);
  if (!from || !to) return { ok: false, error: 'That student isn\'t available.' };
  const fromSettings = await settingsForMember(from.member_id);
  if (fromSettings.parentBlocked) return { ok: false, error: 'Game invites are turned off for your account.' };
  const toSettings = await settingsForMember(to.member_id);
  if (!invitable(toSettings) || !(await isOnline(toAccountId, nowMs))) return { ok: false, error: 'That student isn\'t online right now.' };

  const recent = await db
    .prepare('SELECT COUNT(*) AS n FROM game_invites WHERE from_account_id = ? AND created_ms > ?')
    .get(fromAccountId, nowMs - 60 * 1000);
  if (Number(recent.n) >= MAX_INVITES_PER_MINUTE) return { ok: false, error: 'Slow down! Wait a minute before sending more invites.' };

  const pending = await db
    .prepare("SELECT id FROM game_invites WHERE from_account_id = ? AND to_account_id = ? AND status = 'pending' AND created_ms > ?")
    .get(fromAccountId, toAccountId, nowMs - INVITE_TTL_MS);
  if (pending) return { ok: false, error: 'You already invited them. Wait for an answer.' };

  const row = await db
    .prepare('INSERT INTO game_invites (from_account_id, to_account_id, game_key, created_ms) VALUES (?, ?, ?, ?) RETURNING id')
    .get(fromAccountId, toAccountId, gameKey, nowMs);
  return { ok: true, inviteId: row.id };
}

// Everything a student's portal needs on each check-in: invites waiting
// for them, and answers to invites they sent that they haven't seen yet.
async function pollFor(accountId, nowMs = Date.now()) {
  // Now and then, clear out old invites and games nobody is playing so
  // these tables stay small (each check-in is one of a few hundred students).
  if (Math.random() < 0.02) await cleanup(nowMs);
  await db
    .prepare("UPDATE game_invites SET status = 'expired' WHERE status = 'pending' AND created_ms <= ?")
    .run(nowMs - INVITE_TTL_MS);
  const incoming = await db
    .prepare(
      `SELECT i.id, i.game_key, m.name AS from_name
       FROM game_invites i
       JOIN member_accounts ma ON ma.id = i.from_account_id
       JOIN members m ON m.id = ma.member_id
       WHERE i.to_account_id = ? AND i.status = 'pending'
       ORDER BY i.created_ms`
    )
    .all(accountId);
  const answered = await db
    .prepare(
      `SELECT i.id, i.game_key, i.status, i.match_id, m.name AS to_name
       FROM game_invites i
       JOIN member_accounts ma ON ma.id = i.to_account_id
       JOIN members m ON m.id = ma.member_id
       WHERE i.from_account_id = ? AND i.status IN ('accepted', 'declined', 'expired') AND i.seen_by_sender = 0`
    )
    .all(accountId);
  if (answered.length) {
    await db.prepare(`UPDATE game_invites SET seen_by_sender = 1 WHERE id IN (${answered.map(() => '?').join(',')})`).run(...answered.map((a) => a.id));
  }
  return {
    incoming: incoming.map((i) => ({ id: i.id, gameKey: i.game_key, gameTitle: gameTitle(i.game_key), fromName: displayName(i.from_name) })),
    answers: answered.map((a) => ({
      id: a.id,
      gameKey: a.game_key,
      gameTitle: gameTitle(a.game_key),
      status: a.status,
      toName: displayName(a.to_name),
      url: a.status === 'accepted' ? playUrl(a.game_key, a.match_id) : null,
    })),
  };
}

async function cleanup(nowMs = Date.now()) {
  const DAY = 24 * 60 * 60 * 1000;
  await db.prepare('DELETE FROM game_invites WHERE created_ms < ?').run(nowMs - DAY);
  await db.prepare('DELETE FROM game_matches WHERE updated_ms < ?').run(nowMs - 7 * DAY);
  await db.prepare('DELETE FROM game_presence WHERE last_seen_ms < ?').run(nowMs - 30 * DAY);
}

function playUrl(gameKey, matchId) {
  return `/student/games/play/${encodeURIComponent(gameKey)}${matchId ? `?match=${matchId}` : ''}`;
}

// Accept or decline an invite addressed to this account. Accepting a
// two-player game creates the match (the inviter plays first).
async function respond(accountId, inviteId, accept, nowMs = Date.now()) {
  const invite = await db.prepare('SELECT * FROM game_invites WHERE id = ? AND to_account_id = ?').get(inviteId, accountId);
  if (!invite) return { ok: false, error: 'That invite wasn\'t found.' };
  if (invite.status !== 'pending' || Number(invite.created_ms) <= nowMs - INVITE_TTL_MS) return { ok: false, error: 'That invite has expired.' };
  if (!accept) {
    await db.prepare("UPDATE game_invites SET status = 'declined', responded_ms = ? WHERE id = ?").run(nowMs, invite.id);
    return { ok: true };
  }
  let matchId = null;
  if (isMultiplayer(invite.game_key)) {
    const match = await db
      .prepare(
        `INSERT INTO game_matches (game_key, player1_account_id, player2_account_id, created_ms, updated_ms)
         VALUES (?, ?, ?, ?, ?) RETURNING id`
      )
      .get(invite.game_key, invite.from_account_id, invite.to_account_id, nowMs, nowMs);
    matchId = match.id;
  }
  await db.prepare("UPDATE game_invites SET status = 'accepted', responded_ms = ?, match_id = ? WHERE id = ?").run(nowMs, matchId, invite.id);
  return { ok: true, url: playUrl(invite.game_key, matchId) };
}

// ---- Matches --------------------------------------------------------------

async function matchForPlayer(matchId, accountId) {
  const match = await db.prepare('SELECT * FROM game_matches WHERE id = ?').get(matchId);
  if (!match) return null;
  const player = match.player1_account_id === accountId ? 1 : match.player2_account_id === accountId ? 2 : 0;
  return player ? { match, player } : null;
}

async function matchView(matchId, accountId) {
  const found = await matchForPlayer(matchId, accountId);
  if (!found) return null;
  const { match, player } = found;
  const names = await db
    .prepare('SELECT ma.id, m.name FROM member_accounts ma JOIN members m ON m.id = ma.member_id WHERE ma.id IN (?, ?)')
    .all(match.player1_account_id, match.player2_account_id);
  const nameOf = (id) => displayName((names.find((n) => n.id === id) || {}).name);
  let state = null;
  try {
    state = match.state_json ? JSON.parse(match.state_json) : null;
  } catch {
    state = null;
  }
  return {
    id: match.id,
    gameKey: match.game_key,
    you: player,
    names: { 1: nameOf(match.player1_account_id), 2: nameOf(match.player2_account_id) },
    state,
    turn: match.turn,
    version: match.version,
    status: match.status,
    winner: match.winner == null ? null : Number(match.winner),
    leftBy: match.left_by == null ? null : Number(match.left_by),
  };
}

// A player's move. The client sends the whole new board; the server only
// checks it's their turn and nobody moved first (version), then hands the
// turn to the other player. winner: 1, 2, 0 (draw) or null (game goes on).
async function makeMove(matchId, accountId, { version, state, winner }, nowMs = Date.now()) {
  const found = await matchForPlayer(matchId, accountId);
  if (!found) return { ok: false, status: 404, error: 'Game not found.' };
  const { match, player } = found;
  if (match.status !== 'active') return { ok: false, status: 409, error: 'This game is over.' };
  if (match.turn !== player) return { ok: false, status: 409, error: 'It\'s not your turn.' };
  if (Number(version) !== match.version) return { ok: false, status: 409, error: 'The board changed. Reloading it.' };
  const json = JSON.stringify(state);
  if (!json || json.length > MAX_STATE_BYTES) return { ok: false, status: 400, error: 'That move couldn\'t be saved.' };
  const validWinner = winner === 1 || winner === 2 || winner === 0 ? winner : null;
  const result = await db
    .prepare(
      `UPDATE game_matches SET state_json = ?, version = version + 1, turn = ?, status = ?, winner = ?, updated_ms = ?
       WHERE id = ? AND version = ? AND status = 'active'`
    )
    .run(json, player === 1 ? 2 : 1, validWinner === null ? 'active' : 'finished', validWinner, nowMs, match.id, match.version);
  if (!result.changes) return { ok: false, status: 409, error: 'The board changed. Reloading it.' };
  return { ok: true, version: match.version + 1 };
}

// Either player can start a new round once a game ends. Player 1 (the
// inviter) always plays the side that moves first in each game (X,
// yellow, white...), so a new round starts on player 1's turn.
async function rematch(matchId, accountId, nowMs = Date.now()) {
  const found = await matchForPlayer(matchId, accountId);
  if (!found) return { ok: false, status: 404 };
  const { match } = found;
  if (match.status !== 'finished') return { ok: false, status: 409, error: 'Finish this game first.' };
  await db
    .prepare(
      `UPDATE game_matches SET state_json = NULL, version = version + 1, status = 'active', winner = NULL,
         turn = 1, updated_ms = ? WHERE id = ? AND status = 'finished'`
    )
    .run(nowMs, match.id);
  return { ok: true };
}

async function leave(matchId, accountId, nowMs = Date.now()) {
  const found = await matchForPlayer(matchId, accountId);
  if (!found) return { ok: false, status: 404 };
  await db
    .prepare("UPDATE game_matches SET status = 'abandoned', left_by = ?, updated_ms = ? WHERE id = ? AND status <> 'abandoned'")
    .run(found.player, nowMs, found.match.id);
  return { ok: true };
}

module.exports = {
  ONLINE_WINDOW_MS,
  INVITE_TTL_MS,
  MAX_INVITES_PER_MINUTE,
  MULTIPLAYER_GAMES,
  displayName,
  isMultiplayer,
  gameTitle,
  studentForAccount,
  settingsForMember,
  setStudentHidden,
  setParentBlocked,
  heartbeat,
  onlineStudents,
  sendInvite,
  pollFor,
  cleanup,
  respond,
  matchView,
  makeMove,
  rematch,
  leave,
};
