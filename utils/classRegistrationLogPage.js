// Everything views/partials/class-registration-log.ejs needs - the shared
// Class Registration Log table on Classes > Class Registration Log
// (routes/admin-schedule.js) and Logs > Class Registration (routes/
// admin-logs.js). ?q= searches student/class/family names, ?date= is the day it
// was registered, paginated per family.
const { classRegistrationLogRows, classRegistrationLogCounts, groupClassRegistrationLogByFamily, combineClassLogRows } = require('./classRegistration');
const { paginate, parsePage, parsePageSize, DEFAULT_PAGE_SIZE } = require('./pagination');
const { formatDateLabel } = require('./dates');
const { getActiveKioskSemesterId } = require('./kioskSettings');

// ?semesterId= picks the semester shown (a real request: "Make sure all
// co-op admin portal Filter buttons include a semester choice"); with
// none, the current semester from Semester Settings.
async function logSemester(req) {
  const { listSemesters } = require('./classSchedule');
  const semesters = await listSemesters();
  const asked = parseInt(req.query.semesterId, 10);
  const semesterId = semesters.some((s) => s.id === asked) ? asked : (await getActiveKioskSemesterId()) || null;
  return { semesters, semesterId };
}

async function classRegistrationLogLocals(req, { formAction, tabParam, exportBase, isFullAdmin }) {
  const dateFilter = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : '';
  const search = String(req.query.q || '').trim().slice(0, 100);
  const { semesters, semesterId } = await logSemester(req);
  const rows = await classRegistrationLogRows({ dateFilter, search }, semesterId ? { semesterId } : {});
  const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
  // Paginated by family, so a family's registrations never split across pages.
  const pagination = paginate(groupClassRegistrationLogByFamily(combineClassLogRows(rows)), parsePage(req.query.page), pageSize);
  const params = new URLSearchParams({ tab: tabParam });
  if (dateFilter) params.set('date', dateFilter);
  if (search) params.set('q', search);
  if (semesterId) params.set('semesterId', String(semesterId));
  return {
    semesters,
    semesterId,
    families: pagination.items,
    counts: classRegistrationLogCounts(rows),
    search,
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateLabel(dateFilter) : 'All dates',
    formAction,
    tabParam,
    exportBase,
    pagination,
    viewingAll: pageSize === Infinity,
    baseHref: `${formAction}?${params.toString()}&`,
    canCancel: Boolean(isFullAdmin),
    // Where the trash button comes back to - this view, minus any notice/error.
    returnTo: `${formAction}?${params.toString()}${pagination.currentPage > 1 ? `&page=${pagination.currentPage}` : ''}`,
  };
}

// A real request: "Let's seperate the pages. One for student class
// registration log and a teacher/assistant registration log" - what
// views/partials/staff-registration-log.ejs needs (Classes > Teacher/
// Assistant Registration Log), same search/date/family paging as above.
async function staffRegistrationLogLocals(req, { formAction, tabParam, exportBase }) {
  const { staffRegistrationLogRows, staffRegistrationLogCounts } = require('./classRegistration');
  const dateFilter = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : '';
  const search = String(req.query.q || '').trim().slice(0, 100);
  const { semesters, semesterId } = await logSemester(req);
  const rows = await staffRegistrationLogRows({ dateFilter, search }, semesterId ? { semesterId } : {});
  const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
  const pagination = paginate(groupClassRegistrationLogByFamily(combineClassLogRows(rows)), parsePage(req.query.page), pageSize);
  const params = new URLSearchParams({ tab: tabParam });
  if (dateFilter) params.set('date', dateFilter);
  if (search) params.set('q', search);
  if (semesterId) params.set('semesterId', String(semesterId));
  return {
    semesters,
    semesterId,
    families: pagination.items,
    counts: staffRegistrationLogCounts(rows),
    search,
    dateFilter,
    dateFilterLabel: dateFilter ? formatDateLabel(dateFilter) : 'All dates',
    formAction,
    tabParam,
    exportBase,
    pagination,
    viewingAll: pageSize === Infinity,
    baseHref: `${formAction}?${params.toString()}&`,
  };
}

module.exports = { classRegistrationLogLocals, staffRegistrationLogLocals };
