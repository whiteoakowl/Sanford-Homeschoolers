// A real request: "If i click archive semester it will archive the floater
// assignments, setup/cleanup assignments, attendance records, class
// attendance, playground attendance, schedule grid, everything about that
// semester goes to archive. That semester will also no longer appear in
// the dropdown choices for view on all the different pages."
//
// The pages' own semester pickers already leave archived semesters out
// (listSemesters / listScheduleCombos). This catches the other way in: an
// old link or bookmark still carrying ?semesterId=<an archived semester>.
// Any GET page asked for an archived semester is sent to the same page
// without it, so it opens on the current default semester instead. The
// archived semester's own read-only view (Settings > Semesters > Archived
// > View, /admin/schedule/semesters/:id/archive) is the one place it can
// still be seen - its own links (e.g. to that semester's day rosters,
// which open view-only) carry archived=1 and pass through.
const db = require('../db');

const ARCHIVE_VIEW = /\/semesters\/\d+\/archive/;

async function archivedSemesterRedirect(req, res, next) {
  if (req.method !== 'GET' || ARCHIVE_VIEW.test(req.path) || req.query.archived === '1') return next();
  const raw = req.query && req.query.semesterId;
  const id = typeof raw === 'string' && /^\d+$/.test(raw) ? parseInt(raw, 10) : null;
  if (!id) return next();
  try {
    const row = await db.prepare('SELECT archived_at FROM semesters WHERE id = ?').get(id);
    if (!row || !row.archived_at) return next();
  } catch (err) {
    return next();
  }
  const url = new URL(req.originalUrl, 'http://local');
  url.searchParams.delete('semesterId');
  const qs = url.searchParams.toString();
  return res.redirect(url.pathname + (qs ? `?${qs}` : ''));
}

module.exports = archivedSemesterRedirect;
