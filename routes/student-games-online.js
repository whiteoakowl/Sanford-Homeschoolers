// Student Portal game lobby + online two-player matches (JSON only). See
// utils/gameLobby.js for the rules; public/js/game-lobby.js (every
// Student Portal page) and public/js/games/game-online.js (the four
// two-player games) are the callers. Mounted at /student/games/online.
const express = require('express');
const router = express.Router();
const lobby = require('../utils/gameLobby');
const { requirePortal, requirePortalPermission } = require('../middleware/portalAuth');

function json403(req, res, next) {
  if (!req.portalAccount) return res.status(401).json({ ok: false, error: 'Please sign in again.' });
  next();
}

router.use(json403, requirePortal('student'), requirePortalPermission('view_student_games'));

async function me(req) {
  return lobby.studentForAccount(req.portalAccount.id);
}

// The portal's check-in: marks this student online and returns invites
// waiting for them plus answers to invites they sent.
router.post('/poll', async (req, res) => {
  const student = await me(req);
  if (!student) return res.json({ ok: true, incoming: [], answers: [] });
  const settings = await lobby.settingsForMember(student.member_id);
  if (settings.parentBlocked) return res.json({ ok: true, incoming: [], answers: [], blocked: true });
  await lobby.heartbeat(student.account_id);
  const data = await lobby.pollFor(student.account_id);
  // A hidden student still gets answers to invites they sent, but nobody
  // can invite them, so there's never anything incoming to show.
  res.json({ ok: true, ...data });
});

router.get('/players', async (req, res) => {
  const student = await me(req);
  if (!student) return res.json({ ok: true, players: [], hidden: true, blocked: false });
  const settings = await lobby.settingsForMember(student.member_id);
  const players = settings.parentBlocked ? [] : await lobby.onlineStudents(student.account_id);
  res.json({ ok: true, players, hidden: settings.studentHidden, blocked: settings.parentBlocked });
});

router.post('/settings', async (req, res) => {
  const student = await me(req);
  if (!student) return res.status(403).json({ ok: false });
  const hidden = req.body.hidden === true || req.body.hidden === '1' || req.body.hidden === 'true';
  await lobby.setStudentHidden(student.member_id, hidden);
  res.json({ ok: true, hidden });
});

router.post('/invite', async (req, res) => {
  const student = await me(req);
  if (!student) return res.status(403).json({ ok: false, error: 'Only students can send game invites.' });
  const result = await lobby.sendInvite(student.account_id, Number(req.body.to), String(req.body.game || ''));
  res.status(result.ok ? 200 : 400).json(result);
});

router.post('/invites/:id/respond', async (req, res) => {
  const accept = req.body.accept === true || req.body.accept === '1' || req.body.accept === 'true';
  const result = await lobby.respond(req.portalAccount.id, Number(req.params.id), accept);
  res.status(result.ok ? 200 : 400).json(result);
});

router.get('/match/:id', async (req, res) => {
  const view = await lobby.matchView(Number(req.params.id), req.portalAccount.id);
  if (!view) return res.status(404).json({ ok: false, error: 'Game not found.' });
  res.json({ ok: true, match: view });
});

router.post('/match/:id/move', async (req, res) => {
  const winner = req.body.winner === null || req.body.winner === undefined ? null : Number(req.body.winner);
  const result = await lobby.makeMove(Number(req.params.id), req.portalAccount.id, {
    version: req.body.version,
    state: req.body.state,
    winner,
  });
  res.status(result.ok ? 200 : result.status || 400).json(result);
});

router.post('/match/:id/rematch', async (req, res) => {
  const result = await lobby.rematch(Number(req.params.id), req.portalAccount.id);
  res.status(result.ok ? 200 : result.status || 400).json(result);
});

router.post('/match/:id/leave', async (req, res) => {
  const result = await lobby.leave(Number(req.params.id), req.portalAccount.id);
  res.status(result.ok ? 200 : result.status || 400).json(result);
});

module.exports = router;
