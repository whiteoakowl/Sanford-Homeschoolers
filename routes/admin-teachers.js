// Co-op Admin Portal > Teachers/Assistants - a real request: "Add a tab
// called Teachers/Assistants after the classes tab. Teachers/assistants
// shows a lost of Teachers and assistants organized by schedule grid
// semester with a dropdown filter. If a teacher teaches multiple classes
// they will all be listed under the members name with a dropdown arrow
// and minimize feature. You can click on the class and it will go to the
// class. Organized alphabetical by last name. Subpage, instructor
// profiles, list of members who are signed up as teachers with check
// mark for enable/disable instructors profile. Click on each member and
// you can edit their instructor profile. It asks email, phone number,
// about me, experience/qualifications (check box for include this).
// Teachers can edit their instructor profile on the teacher portal if
// they are given permission to view that portal and if their profile has
// been enabled." See routes/teacher-portal.js's own GET/POST /teacher/
// instructor-profile for that self-edit side of the same feature.
//
// A later real request: "Teachers/assistants. Separate into two
// different pages. One for assistants and one for teachers. Count the
// classes for each member separately based off if they teach or
// assistant" - GET /teachers and GET /teachers/assistants below now each
// only ever see ONE role's own class_staff rows, so a member who both
// teaches some classes and assists on others gets two independent counts
// (and two independent collapsible entries, one per page) instead of one
// combined list with a per-class Teacher/Assistant tag.
const express = require('express');
const router = express.Router();
const requireAdmin = require('../middleware/requireAdmin');
const db = require('../db');
const { byLastName } = require('../utils/members');
const { CLASS_DAY_ORDER } = require('../utils/classDays');
const { allClassesList, staffForClass, listSemesters } = require('../utils/classSchedule');
const { getActiveKioskSemesterId } = require('../utils/kioskSettings');
const { instructorProfilesByMemberIds, instructorProfile, setInstructorProfileEnabled, saveInstructorProfile } = require('../utils/instructorProfiles');
const multer = require('../utils/stagedMulter');
const reimb = require('../utils/reimbursements');
const { toCsvRow, sendCsv, buildTemplateWorkbook, readRowsFromFile } = require('../utils/spreadsheet');
const { renderViewToPdf, publicOrigin } = require('../utils/pdfRender');
const { spreadsheetFileFilter } = require('../utils/uploads');
const { formatTimestamp, formatDateShort, formatTimeOnly } = require('../utils/dates');
const { renderForm: renderReimbursementForm, submit: submitReimbursement, uploadReceipts, queryErrors } = require('./teacher-reimbursements');

const reimbursementImportUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 }, fileFilter: spreadsheetFileFilter });

// "Schedule grid semester" is the same active-semester concept the Kiosk
// Settings dropdown drives everywhere else (Classes grid default,
// Volunteers/Setup-Cleanup/Check-in) - defaulting to it here means this
// page opens already scoped to whichever semester is "current" instead of
// an admin having to pick it by hand every time, same as admin-schedule.js's
// own resolveSemesterId. ?semesterId= (including the literal empty string
// from "All Semesters") always wins when present.
async function resolveSemesterId(req) {
  if (req.query.semesterId !== undefined) {
    return req.query.semesterId ? parseInt(req.query.semesterId, 10) : null;
  }
  return getActiveKioskSemesterId();
}

// Every active member staffed in the given ROLE on at least one class in
// scope, grouped under their own member record - one entry per class
// they're staffed on, not one entry per class_staff row rendered flat,
// since the real request was explicit: "they will all be listed under
// the members name." allClassesList's own semesterId matching is an
// EXACT match (no semester given means no filter at all - see its own
// comment) - a dedicated "who's teaching this semester" report reading
// that literally is simpler and less surprising than the Classes grid's
// own "selected semester OR untagged" fallback would be here.
//
// role-scoped (not "every teacher/assistant combined") - a real request:
// "Separate into two different pages. One for assistants and one for
// teachers. Count the classes for each member separately based off if
// they teach or assistant." A member staffed as both teacher on some
// classes and assistant on others now gets two separate entries, one per
// page this is called from, each with its own independent class count -
// never one member with a single combined count spanning both roles.
// A real request: "teacher and assistant subpages are seperate and should
// be combined, with a pill toggle to switch between teachers and
// assistants. Teacher page when you click on a teacher and the dropdown
// shows the classes they are teaching it will also show any classes they
// are assisting in so that we know their full schedule." role picks who
// is listed (anyone with at least one class in that role); each person's
// classes include every class they staff, either role, tagged with it.
async function staffForSemesterByRole(semesterId, role) {
  const classes = await allClassesList(null, semesterId);
  const byMember = new Map();
  for (const cls of classes) {
    const staff = await staffForClass(cls.id);
    for (const s of staff) {
      if (s.role !== 'teacher' && s.role !== 'assistant') continue;
      if (!byMember.has(s.id)) byMember.set(s.id, { id: s.id, name: s.name, classes: [] });
      byMember.get(s.id).classes.push({
        id: cls.id,
        className: cls.class_name,
        day: cls.day,
        dayLabel: cls.dayLabel,
        hourPosition: cls.hour_position,
        room: cls.room,
        timeLabel: cls.timeLabel,
        role: s.role,
        roleLabel: s.role === 'teacher' ? 'Teaching' : 'Assisting',
      });
    }
  }
  const members = [...byMember.values()].filter((m) => m.classes.some((c) => c.role === role));
  members.forEach((m) => {
    m.classes.sort((a, b) => CLASS_DAY_ORDER[a.day] - CLASS_DAY_ORDER[b.day] || a.hourPosition - b.hourPosition);
    m.teachingCount = m.classes.filter((c) => c.role === 'teacher').length;
    m.assistingCount = m.classes.filter((c) => c.role === 'assistant').length;
  });
  return members.sort(byLastName);
}

const STAFF_ROLES = ['teacher', 'assistant'];

router.get('/teachers', requireAdmin, async (req, res) => {
  const semesterId = await resolveSemesterId(req);
  const role = STAFF_ROLES.includes(req.query.role) ? req.query.role : 'teacher';
  res.render('admin-teachers', {
    title: 'Teachers & Assistants',
    role,
    roleLabel: role,
    basePath: '/admin/teachers',
    members: await staffForSemesterByRole(semesterId, role),
    semesters: await listSemesters(),
    selectedSemesterId: semesterId,
  });
});

// The old separate Assistants page - same page, Assistants selected.
router.get('/teachers/assistants', requireAdmin, (req, res) => {
  const params = new URLSearchParams({ role: 'assistant' });
  if (req.query.semesterId !== undefined) params.set('semesterId', req.query.semesterId);
  res.redirect(`/admin/teachers?${params.toString()}`);
});

async function classFeesLocals(req) {
  const semesterId = await resolveSemesterId(req);
  const teachers = await reimb.classFeesByTeacher(semesterId);
  const seen = new Map();
  teachers.forEach((t) => t.classes.forEach((c) => seen.set(c.id, c)));
  const all = [...seen.values()];
  const grand = reimb.summaryLabels(
    all.reduce((s, c) => s + c.availableCents, 0),
    all.reduce((s, c) => s + c.payoutCents, 0)
  );
  const semesters = await listSemesters();
  const semester = semesters.find((s) => s.id === semesterId);
  return {
    title: 'Class Supply Fees',
    teachers,
    grand,
    semesters,
    selectedSemesterId: semesterId,
    semesterLabel: semester ? semester.title : 'All Semesters',
    filterQuery: `?semesterId=${semesterId || ''}`,
  };
}

router.get('/teachers/class-fees', requireAdmin, async (req, res) => {
  res.render('admin-teachers-class-fees', { ...(await classFeesLocals(req)), printMode: false });
});

router.get('/teachers/class-fees/export.csv', requireAdmin, async (req, res) => {
  const { teachers } = await classFeesLocals(req);
  const lines = [toCsvRow(['Teacher', 'Class', 'Day', 'Time', 'Semester', 'Supply Fee Total', 'Payout Total', 'Leftover'])];
  const money = (c) => (c / 100).toFixed(2);
  teachers.forEach((t) =>
    t.classes.forEach((c) => {
      lines.push(toCsvRow([t.name, c.className, c.dayLabel, c.timeLabel, c.semesterTitle, money(c.availableCents), money(c.payoutCents), money(c.leftoverCents)]));
    })
  );
  sendCsv(res, 'class-fees.csv', lines);
});

// A real request: a print/PDF copy of one class's reimbursement records.
function adminClassRecordLocals(record) {
  return {
    title: `Reimbursement Record - ${record.cls.className}`,
    record,
    pendingLabel: record.pendingLabel,
    shell: 'admin',
    backHref: '/admin/teachers/class-fees',
    pdfHref: `/admin/teachers/class-fees/classes/${record.cls.id}/download.pdf`,
    printedOn: require('../utils/dates').formatDateMDY(new Date()),
  };
}
router.get('/teachers/class-fees/classes/:classId/print', requireAdmin, async (req, res) => {
  const record = await reimb.classRecord(parseInt(req.params.classId, 10));
  if (!record) return res.status(404).send('Not found');
  res.render('reimbursement-class-record-print', adminClassRecordLocals(record));
});
router.get('/teachers/class-fees/classes/:classId/download.pdf', requireAdmin, async (req, res) => {
  const record = await reimb.classRecord(parseInt(req.params.classId, 10));
  if (!record) return res.status(404).send('Not found');
  const pdf = await renderViewToPdf(req, 'reimbursement-class-record-print', { ...adminClassRecordLocals(record), isFullAdmin: !!res.locals.isFullAdmin });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="reimbursements-${String(record.cls.className).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pdf"`);
  res.send(pdf);
});

router.get('/teachers/class-fees/print', requireAdmin, async (req, res) => {
  res.render('admin-teachers-class-fees', { ...(await classFeesLocals(req)), printMode: true });
});

router.get('/teachers/class-fees/download.pdf', requireAdmin, async (req, res) => {
  const pdf = await renderViewToPdf(req, 'admin-teachers-class-fees', { ...(await classFeesLocals(req)), printMode: true, isFullAdmin: !!res.locals.isFullAdmin });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', 'attachment; filename="class-fees.pdf"');
  res.send(pdf);
});

// Registered ahead of GET /teachers/instructor-profiles/:id below so
// "instructor-profiles" itself is never swallowed as a member id, same
// reasoning every other admin list's own literal-subpath-before-:id
// route ordering already documents (e.g. routes/main-admin-members.js's
// own grade-level-report).
router.get('/teachers/instructor-profiles', requireAdmin, async (req, res) => {
  const rows = await db
    .prepare(
      `SELECT DISTINCT m.id, m.name FROM members m
       JOIN class_staff cs ON cs.member_id = m.id
       WHERE m.active = 1`
    )
    .all();
  const members = rows.sort(byLastName);
  const profiles = await instructorProfilesByMemberIds(members.map((m) => m.id));
  res.render('admin-teachers-instructor-profiles', {
    title: 'Instructor Profiles',
    members: members.map((m) => ({ ...m, profile: profiles[m.id] || null })),
    notice: req.query.notice || null,
  });
});

router.post('/teachers/instructor-profiles/:id/enabled', requireAdmin, async (req, res) => {
  const memberId = parseInt(req.params.id, 10);
  await setInstructorProfileEnabled(memberId, !!req.body.enabled);
  // A real request: "When clicking the check box for enable teach
  // profile the page should not refresh." The checkbox saves with
  // fetch() and gets JSON back.
  if (req.get('X-Requested-With') === 'fetch') return res.json({ ok: true, enabled: !!req.body.enabled });
  res.redirect('/admin/teachers/instructor-profiles');
});

router.get('/teachers/instructor-profiles/:id/edit', requireAdmin, async (req, res) => {
  const memberId = parseInt(req.params.id, 10);
  const member = await db.prepare('SELECT * FROM members WHERE id = ?').get(memberId);
  if (!member) return res.status(404).send('Not found');
  res.render('admin-teachers-instructor-profile-edit', {
    title: `Instructor Profile - ${member.name}`,
    member,
    profile: (await instructorProfile(memberId)) || {},
    backTo: '/admin/teachers/instructor-profiles',
    formAction: `/admin/teachers/instructor-profiles/${memberId}/edit`,
  });
});

router.post('/teachers/instructor-profiles/:id/edit', requireAdmin, async (req, res) => {
  const memberId = parseInt(req.params.id, 10);
  await saveInstructorProfile(memberId, {
    email: (req.body.email || '').trim(),
    phone: (req.body.phone || '').trim(),
    aboutMe: (req.body.aboutMe || '').trim(),
    qualifications: (req.body.qualifications || '').trim(),
    qualificationsVisible: !!req.body.qualificationsVisible,
  });
  res.redirect('/admin/teachers/instructor-profiles?notice=' + encodeURIComponent('Instructor profile saved.'));
});

// --- Teacher Reimbursements - a real request: "add a subpage called
// teacher reimbursements. This will be a log of reimbursement forms that
// have been submitted for approval. There should be import, export,
// print, and PDF icons on this page lined up on the same row. There will
// also be a button that says edit form." See utils/reimbursements.js;
// the teacher-facing form is routes/teacher-reimbursements.js. Every
// literal subpath is registered ahead of /teachers/reimbursements/:id.

function reimbursementFilters(req) {
  const status = reimb.STATUS_LABELS[req.query.status] ? req.query.status : '';
  const semesterId = parseInt(req.query.semesterId, 10) || null;
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (semesterId) params.set('semesterId', String(semesterId));
  const qs = params.toString();
  return { status, semesterId, query: qs ? `?${qs}` : '' };
}

async function filteredReimbursements(req) {
  const filters = reimbursementFilters(req);
  const requests = await reimb.listRequests(filters);
  const grandTotalLabel = reimb.formatCents(requests.reduce((sum, r) => sum + Number(r.total_cents || 0), 0));
  return { filters, requests, grandTotalLabel };
}

async function reimbursementFilterLabel(filters) {
  const parts = [];
  if (filters.status) parts.push(reimb.STATUS_LABELS[filters.status]);
  if (filters.semesterId) {
    const sem = (await listSemesters()).find((s) => s.id === filters.semesterId);
    if (sem) parts.push(sem.title);
  }
  return parts.join(', ');
}

async function renderReimbursementLog(req, res, extra = {}) {
  const { filters, requests, grandTotalLabel } = await filteredReimbursements(req);
  res.render('admin-teacher-reimbursements', {
    title: 'Teacher Reimbursements',
    requests,
    grandTotalLabel,
    filters,
    filterQuery: filters.query,
    statusLabels: reimb.STATUS_LABELS,
    semesters: await listSemesters(),
    notice: req.query.notice || null,
    error: req.query.error || null,
    importErrors: [],
    formatTimestamp,
    formatTimeOnly,
    ...extra,
  });
}

router.get('/teachers/reimbursements', requireAdmin, async (req, res) => {
  await renderReimbursementLog(req, res);
});

router.get('/teachers/reimbursements/export.csv', requireAdmin, async (req, res) => {
  const { requests } = await filteredReimbursements(req);
  const lines = [toCsvRow(['Submitted', 'Name', 'Semester', 'Day', 'Class', 'Items', 'Receipts', 'Total', 'Status', 'Check Number', 'Check Date', 'Approved By'])];
  requests.forEach((r) => {
    lines.push(
      toCsvRow([
        r.submitted_at,
        r.member_name,
        r.semester_title,
        r.dayLabel,
        r.class_name,
        r.itemCount,
        r.receiptCount,
        (Number(r.total_cents) / 100).toFixed(2),
        r.statusLabel,
        r.check_number || '',
        r.check_date || '',
        r.approved_by_name || '',
      ])
    );
  });
  sendCsv(res, 'teacher-reimbursements.csv', lines);
});

// One row per item line, in the same columns the Import template uses,
// so an export can be re-imported elsewhere.
router.get('/teachers/reimbursements/export-items.csv', requireAdmin, async (req, res) => {
  const { requests } = await filteredReimbursements(req);
  const items = await reimb.itemsForRequests(requests.map((r) => r.id));
  const byId = new Map(requests.map((r) => [r.id, r]));
  const lines = [toCsvRow(reimb.IMPORT_HEADERS)];
  items.forEach((it) => {
    const r = byId.get(it.request_id);
    lines.push(
      toCsvRow([
        r.member_name,
        r.semester_title,
        r.dayLabel,
        r.class_name,
        it.description,
        it.purchase_date || '',
        (it.amount_cents / 100).toFixed(2),
        (r.submitted_at || '').slice(0, 10),
        r.check_number || '',
        r.check_date || '',
        r.approved_by_name || '',
      ])
    );
  });
  sendCsv(res, 'teacher-reimbursement-items.csv', lines);
});

async function reimbursementPrintLocals(req) {
  const { filters, requests, grandTotalLabel } = await filteredReimbursements(req);
  return {
    title: 'Teacher Reimbursements',
    requests,
    grandTotalLabel,
    filterLabel: await reimbursementFilterLabel(filters),
    formatTimestamp,
    formatDateShort,
  };
}

router.get('/teachers/reimbursements/print', requireAdmin, async (req, res) => {
  res.render('admin-teacher-reimbursements-print', await reimbursementPrintLocals(req));
});

router.get('/teachers/reimbursements/download.pdf', requireAdmin, async (req, res) => {
  // req.app.render() never sees this request's res.locals, so the nav's
  // isFullAdmin has to be passed explicitly (same as admin-design.js).
  const pdf = await renderViewToPdf(req, 'admin-teacher-reimbursements-print', { ...(await reimbursementPrintLocals(req)), isFullAdmin: !!res.locals.isFullAdmin });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', 'attachment; filename="teacher-reimbursements.pdf"');
  res.send(pdf);
});

router.get('/teachers/reimbursements/import-template.xlsx', requireAdmin, (req, res) => {
  const buffer = buildTemplateWorkbook(reimb.IMPORT_HEADERS, [
    ['Jane Smith', 'Fall 2026', 'Monday', 'Art', 'Construction paper', '2026-09-01', '12.50', '2026-09-05', '', '', ''],
    ['Jane Smith', 'Fall 2026', 'Monday', 'Art', 'Glue sticks', '2026-09-01', '6.00', '2026-09-05', '', '', ''],
  ]);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="teacher-reimbursements-import-template.xlsx"');
  res.send(buffer);
});

router.post('/teachers/reimbursements/import', requireAdmin, reimbursementImportUpload.single('file'), async (req, res) => {
  if (!req.file) return res.redirect('/admin/teachers/reimbursements?error=' + encodeURIComponent('Please choose a file to import.'));
  let rows;
  try {
    rows = await readRowsFromFile(req.file.buffer);
  } catch {
    return res.redirect('/admin/teachers/reimbursements?error=' + encodeURIComponent('Could not read that file. Please use the template format.'));
  }
  const { imported, errors } = await reimb.importRows(rows, req.portalAccount ? req.portalAccount.id : null);
  const notice = `Imported ${imported} reimbursement form${imported === 1 ? '' : 's'}.`;
  if (errors.length === 0) return res.redirect('/admin/teachers/reimbursements?notice=' + encodeURIComponent(notice));
  await renderReimbursementLog(req, res, { notice, importErrors: errors });
});

router.get('/teachers/reimbursements/form-settings', requireAdmin, async (req, res) => {
  res.render('admin-teacher-reimbursements-form-settings', {
    title: 'Edit Reimbursement Form',
    settings: await reimb.formSettings(),
    teacherFormUrl: `${publicOrigin(req)}/reimbursement-form`,
    maxReceiptMb: reimb.MAX_RECEIPT_BYTES / (1024 * 1024),
    notice: req.query.notice || null,
  });
});

router.post('/teachers/reimbursements/form-settings', requireAdmin, async (req, res) => {
  await reimb.saveFormSettings({ title: req.body.title, intro: req.body.intro, footer: req.body.footer });
  res.redirect('/admin/teachers/reimbursements/form-settings?notice=' + encodeURIComponent('Form saved.'));
});

const ADMIN_FORM = { shell: 'admin', formAction: '/admin/teachers/reimbursements', backHref: '/admin/teachers/reimbursements', backLabel: 'Teacher Reimbursements' };

router.get('/teachers/reimbursements/new', requireAdmin, async (req, res) => {
  await renderReimbursementForm(res, { ...ADMIN_FORM, errors: queryErrors(req), values: {} });
});

router.post('/teachers/reimbursements', requireAdmin, uploadReceipts('/admin/teachers/reimbursements/new'), async (req, res) => {
  await submitReimbursement(req, res, {
    ...ADMIN_FORM,
    onSuccess: (id) => res.redirect(`/admin/teachers/reimbursements/${id}?notice=` + encodeURIComponent('Reimbursement form submitted.')),
  });
});

// Admin Only money panel - the class's available/paid-out/left figures
// (utils/reimbursements.js's classFeeSummary) plus what would be left if
// THIS request were approved (already counted once it's Approved/Paid).
async function classMoneyForRequest(request) {
  if (!request.class_id) return null;
  const summary = (await reimb.classFeeSummary([request.class_id]))[request.class_id];
  const pending = request.status === 'approved' ? 0 : Number(request.total_cents);
  return { ...summary, thisRequestLabel: request.totalLabel, ifApproved: reimb.summaryLabels(summary.availableCents, summary.payoutCents + pending) };
}

async function reimbursementDetailLocals(request, { notice, error } = {}) {
  return {
    title: 'Reimbursement',
    shell: 'admin',
    backHref: '/admin/teachers/reimbursements',
    backLabel: 'Teacher Reimbursements',
    settings: await reimb.formSettings(),
    request,
    admins: await reimb.adminMembers(),
    classMoney: await classMoneyForRequest(request),
    notice: notice || null,
    error: error || null,
    formatTimestamp,
    formatDateShort,
    printHref: `/admin/teachers/reimbursements/${request.id}?print=1`,
    pdfHref: `/admin/teachers/reimbursements/${request.id}/download.pdf`,
  };
}

async function renderReimbursementDetail(req, res, request, { notice, error, status } = {}) {
  res.status(status || 200).render('reimbursement-detail', await reimbursementDetailLocals(request, { notice, error }));
}

// A real request: "When you click on each row in the table you can
// individually print or download pdf there and read the full
// reimbursement and see the receipts, add the note and approve or reject."
// ?print=1 is the one-page print preview (read-only, no forms).
router.get('/teachers/reimbursements/:id', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const request = id ? await reimb.getRequest(id) : null;
  if (!request) return res.status(404).send('Not found');
  if (req.query.print === '1') {
    res.locals.printPreview = true;
    return res.render('reimbursement-detail', { ...(await reimbursementDetailLocals(request)), printMode: true });
  }
  await renderReimbursementDetail(req, res, request, { notice: req.query.notice });
});

// The PDF can't load the login-protected receipt links, so image
// receipts are embedded in it directly.
router.get('/teachers/reimbursements/:id/download.pdf', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const request = id ? await reimb.getRequest(id) : null;
  if (!request) return res.status(404).send('Not found');
  const receipts = await Promise.all(request.receipts.map(async (rc) => {
    if (!rc.isThumbnail) return rc;
    const buffer = await reimb.receiptBuffer(rc).catch(() => null);
    return buffer ? { ...rc, url: `data:${rc.mime_type};base64,${Buffer.from(buffer).toString('base64')}` } : { ...rc, isThumbnail: false };
  }));
  const locals = await reimbursementDetailLocals({ ...request, receipts });
  const pdf = await renderViewToPdf(req, 'reimbursement-detail', { ...locals, printMode: true, pdfMode: true, isFullAdmin: !!res.locals.isFullAdmin });
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="reimbursement-${request.id}.pdf"`);
  res.send(pdf);
});

router.post('/teachers/reimbursements/:id/admin', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const existing = id ? await reimb.getRequest(id) : null;
  if (!existing) return res.status(404).send('Not found');
  const error = await reimb.saveAdminSection(id, {
    checkNumber: req.body.checkNumber,
    checkDate: req.body.checkDate,
    approvedByMemberId: req.body.approvedByMemberId,
    adminNote: req.body.adminNote,
  });
  if (error) return renderReimbursementDetail(req, res, existing, { error, status: 400 });
  const saved = await reimb.getRequest(id);
  const notice = saved.status === 'approved' ? 'Saved - marked Approved/Paid.' : 'Saved. Fill in the check number, check date and approver to mark it Approved/Paid.';
  res.redirect(`/admin/teachers/reimbursements/${id}?notice=` + encodeURIComponent(notice));
});

router.post('/teachers/reimbursements/:id/reject', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const existing = id ? await reimb.getRequest(id) : null;
  if (!existing) return res.status(404).send('Not found');
  const error = await reimb.rejectRequest(id, req.body.message, req.portalAccount ? req.portalAccount.id : null);
  if (error) return renderReimbursementDetail(req, res, existing, { error, status: 400 });
  res.redirect(`/admin/teachers/reimbursements/${id}?notice=` + encodeURIComponent('Rejected - the teacher was notified and can edit and resubmit it.'));
});

router.post('/teachers/reimbursements/:id/delete', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (id) await reimb.deleteRequest(id);
  res.redirect('/admin/teachers/reimbursements?notice=' + encodeURIComponent('Reimbursement form deleted.'));
});

module.exports = router;
