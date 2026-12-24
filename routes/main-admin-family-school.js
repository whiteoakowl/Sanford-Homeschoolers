// Family School Management (Main Admin side) - a real request: "On main
// admin the family school management tab simply has settings. Leave
// settings for that blank for now." routes/main-admin-family-school.js
// used to render nothing but a blank placeholder page here.
// A later real request: "Main admin portal. Family school management
// tab should simply have two subpages. One for transcript creation and
// one for diploma creation. Same pages and features as the family
// school management portal for transcripts and diplomas." Parent
// Portal's own Transcripts/Diplomas pages (routes/parent-portal.js's
// own /academics and /academics/diplomas) are a parent's SELF-SERVICE
// tool, always scoped to "my own children" (childrenForAccount there).
// Main Admin needs the exact same builder/designer, just scoped to ANY
// active student in the co-op instead - a student picker (a plain
// <select>, same onchange="window.location.href = ...?studentId=" GET-
// navigation convention as e.g. views/admin-orientation.ejs's own
// semester picker) stands in for "which family" a parent never has to
// ask. Rather than hand-copy that whole designer a second time, the
// actual per-student markup+JS lives in two shared partials (views/
// partials/transcript-student-builder.ejs, views/partials/diploma-
// student-builder.ejs) that both this file and routes/parent-portal.js
// render, and the GPA-builder data for one student comes from the same
// utils/academics.js helper (transcriptBuilderDataForStudent) both
// routes call - see that function's own header comment.
const express = require('express');
const { diplomaFieldsFromBody } = require('../utils/diplomaDesign');
const { awardFromQuery, awardQuery } = require('../utils/gradeAwards');
const router = express.Router();
const db = require('../db');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { byLastName } = require('../utils/members');
const { listSemesters } = require('../utils/classSchedule');
const { todayISO } = require('../utils/dates');
const {
  transcriptBuilderForStudent,
  transcriptDetailsFor,
  saveTranscriptDetails,
  TRANSCRIPT_COURSE_LEVELS,
  TRANSCRIPT_GRADE_LEVELS,
  transcriptBuilderDataForStudent,
  createTranscriptEntry,
  getTranscriptEntry,
  updateTranscriptEntry,
  deleteTranscriptEntry,
  TRANSCRIPT_GRADE_LETTERS,
  diplomaForStudent,
  issueDiploma,
  exampleTranscript,
} = require('../utils/academics');
const { renderViewToPdf } = require('../utils/pdfRender');
const {
  classesForStudent: familySchoolClassesForStudent,
  getFamilySchoolSettings,
  familySettingsForPdf,
  schoolYearOptions,
  currentSchoolYear,
} = require('../utils/familySchool');

router.use(requirePortalAuth, requirePortal('main_admin'));

// Every active student in the co-op, regardless of family - the picker
// both subpages below use. Unlike Parent Portal's own childrenForAccount,
// this never scopes to one family; Main Admin can build a transcript or
// design a diploma for anyone.
async function allActiveStudents() {
  return (await db.prepare("SELECT * FROM members WHERE member_type = 'student' AND active = 1").all()).sort(byLastName);
}

async function requireStudent(studentId) {
  if (!Number.isFinite(studentId)) return null;
  return db.prepare("SELECT * FROM members WHERE id = ? AND member_type = 'student' AND active = 1").get(studentId) || null;
}

function sendPdf(res, filename, pdfBuffer) {
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(pdfBuffer);
}

// --- Transcripts ---

router.get('/family-school', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  const students = await allActiveStudents();
  const selectedStudent = (await requireStudent(parseInt(req.query.studentId, 10))) || null;
  const semesters = await listSemesters();
  const yearOptions = schoolYearOptions(currentSchoolYear());
  let rec = null;
  if (selectedStudent) {
    const { builder, coopClassesBySemester } = await transcriptBuilderDataForStudent(selectedStudent.id, semesters);
    rec = {
      child: selectedStudent,
      builder,
      details: await transcriptDetailsFor(selectedStudent),
      familyClasses: (await familySchoolClassesForStudent(selectedStudent.id)).map((c) => c.class_name),
      coopClassesBySemester,
    };
  }
  res.render('main-admin-family-school-transcripts', {
    title: 'Family School Management',
    students,
    selectedStudent,
    rec,
    semesters,
    yearOptions,
    currentSchoolYearValue: currentSchoolYear(),
    gradeLetters: TRANSCRIPT_GRADE_LETTERS,
    courseLevels: TRANSCRIPT_COURSE_LEVELS,
    gradeLevels: TRANSCRIPT_GRADE_LEVELS,
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

router.post('/family-school/transcripts', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  const studentId = parseInt(req.body.studentId, 10);
  const student = await requireStudent(studentId);
  if (!student) return res.status(404).send('Not found');
  const schoolYear = (req.body.schoolYear || '').trim();
  const className = (req.body.className || '').trim();
  if (!schoolYear || !className) {
    return res.redirect(`/main-admin/family-school?studentId=${studentId}&error=` + encodeURIComponent('A school year and class name are required.'));
  }
  const creditHours = parseFloat(req.body.creditHours);
  const gradeLetter = TRANSCRIPT_GRADE_LETTERS.includes(req.body.gradeLetter) ? req.body.gradeLetter : null;
  await createTranscriptEntry({
    studentId,
    schoolYear,
    className,
    creditHours: Number.isFinite(creditHours) && creditHours > 0 ? creditHours : 1,
    gradeLetter,
    courseLevel: req.body.courseLevel,
    createdByAccountId: req.portalAccount.id,
  });
  res.redirect(`/main-admin/family-school?studentId=${studentId}&notice=` + encodeURIComponent('Class added to transcript.'));
});

router.post('/family-school/transcripts/:studentId/details', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  const studentId = parseInt(req.params.studentId, 10);
  const student = await requireStudent(studentId);
  if (!student) return res.status(404).send('Not found');
  await saveTranscriptDetails(student, req.body);
  res.redirect(`/main-admin/family-school?studentId=${studentId}&notice=` + encodeURIComponent('Transcript details saved.'));
});

router.post('/family-school/transcripts/:id/edit', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  const entry = await getTranscriptEntry(parseInt(req.params.id, 10));
  if (!entry) return res.status(404).send('Not found');
  const schoolYear = (req.body.schoolYear || '').trim();
  const className = (req.body.className || '').trim();
  if (!schoolYear || !className) {
    return res.redirect(`/main-admin/family-school?studentId=${entry.student_id}&error=` + encodeURIComponent('A school year and class name are required.'));
  }
  const creditHours = parseFloat(req.body.creditHours);
  const gradeLetter = TRANSCRIPT_GRADE_LETTERS.includes(req.body.gradeLetter) ? req.body.gradeLetter : null;
  await updateTranscriptEntry(entry.id, { schoolYear, className, creditHours: Number.isFinite(creditHours) && creditHours > 0 ? creditHours : 1, gradeLetter, courseLevel: req.body.courseLevel });
  res.redirect(`/main-admin/family-school?studentId=${entry.student_id}&notice=` + encodeURIComponent('Transcript entry updated.'));
});

router.post('/family-school/transcripts/:id/delete', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  const entry = await getTranscriptEntry(parseInt(req.params.id, 10));
  if (!entry) return res.status(404).send('Not found');
  const studentId = entry.student_id;
  await deleteTranscriptEntry(entry.id);
  res.redirect(`/main-admin/family-school?studentId=${studentId}&notice=` + encodeURIComponent('Entry removed.'));
});

// A real request: "Add a button to all transcript pages that says example
// transcript" - mock four-year transcript on the real template, with the
// chosen student's family header (if one is chosen), marked EXAMPLE.
async function adminExampleSettings(req) {
  const studentId = parseInt(req.query.studentId, 10);
  const student = studentId ? await requireStudent(studentId) : null;
  return student ? getFamilySchoolSettings(student.family_id) : null;
}
function adminExampleLocals(familySettings, req) {
  const q = req.query.studentId ? `?studentId=${parseInt(req.query.studentId, 10)}` : '';
  return {
    title: 'Example Transcript',
    ...exampleTranscript(familySettings),
    courseLevels: TRANSCRIPT_COURSE_LEVELS,
    familySettings,
    exampleMode: true,
    portalTitle: 'Main Admin',
    backHref: `/main-admin/family-school${q}`,
    pdfHref: `/main-admin/family-school/transcripts/example/download.pdf${q}`,
  };
}
router.get('/family-school/transcripts/example/print', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  res.render('parent-academics-transcript-print', adminExampleLocals(await adminExampleSettings(req), req));
});
router.get('/family-school/transcripts/example/download.pdf', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  const pdf = await renderViewToPdf(req, 'parent-academics-transcript-print', adminExampleLocals(await familySettingsForPdf(await adminExampleSettings(req)), req));
  sendPdf(res, 'example-transcript.pdf', pdf);
});

router.get('/family-school/transcripts/:studentId/print', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  const studentId = parseInt(req.params.studentId, 10);
  const student = await requireStudent(studentId);
  if (!student) return res.status(404).render('404', { title: 'Not Found' });
  res.render('parent-academics-transcript-print', {
    title: 'Transcript',
    member: student,
    builder: await transcriptBuilderForStudent(studentId),
    details: await transcriptDetailsFor(student),
    courseLevels: TRANSCRIPT_COURSE_LEVELS,
    familySettings: await getFamilySchoolSettings(student.family_id),
    portalTitle: 'Main Admin',
    backHref: `/main-admin/family-school?studentId=${studentId}`,
  });
});

router.get('/family-school/transcripts/:studentId/download.pdf', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  const studentId = parseInt(req.params.studentId, 10);
  const student = await requireStudent(studentId);
  if (!student) return res.status(404).send('Not found');
  const pdf = await renderViewToPdf(req, 'parent-academics-transcript-print', {
    title: 'Transcript',
    member: student,
    builder: await transcriptBuilderForStudent(studentId),
    details: await transcriptDetailsFor(student),
    courseLevels: TRANSCRIPT_COURSE_LEVELS,
    familySettings: await familySettingsForPdf(await getFamilySchoolSettings(student.family_id)),
    portalTitle: 'Main Admin',
    backHref: `/main-admin/family-school?studentId=${studentId}`,
  });
  sendPdf(res, `${student.name.replace(/[^a-z0-9]+/gi, '-')}-transcript.pdf`, pdf);
});

// --- Diplomas ---

router.get('/family-school/diplomas', requirePortalPermission('view_family_school_diplomas_main_admin'), async (req, res) => {
  const students = await allActiveStudents();
  const selectedStudent = (await requireStudent(parseInt(req.query.studentId, 10))) || null;
  const diploma = selectedStudent ? await diplomaForStudent(selectedStudent.id) : null;
  res.render('main-admin-family-school-diplomas', {
    title: 'Family School Management',
    students,
    selectedStudent,
    diploma,
    familySettings: selectedStudent ? await getFamilySchoolSettings(selectedStudent.family_id) : null,
    todayISO: todayISO(),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

router.post('/family-school/diplomas', requirePortalPermission('view_family_school_diplomas_main_admin'), async (req, res) => {
  const studentId = parseInt(req.body.studentId, 10);
  const student = await requireStudent(studentId);
  if (!student) return res.redirect('/main-admin/family-school/diplomas?error=' + encodeURIComponent('Choose a student.'));
  const fields = diplomaFieldsFromBody(req.body);
  await issueDiploma({ ...fields, studentId, issuedDate: fields.issuedDate || todayISO(), issuedByAccountId: req.portalAccount.id });
  if (req.body.next === 'print') return res.redirect(`/main-admin/family-school/diplomas/${studentId}/print`);
  res.redirect(`/main-admin/family-school/diplomas?studentId=${studentId}&notice=` + encodeURIComponent('Diploma saved - preview updated.') + '#diploma-preview');
});

router.get('/family-school/diplomas/:studentId/print', requirePortalPermission('view_family_school_diplomas_main_admin'), async (req, res) => {
  const studentId = parseInt(req.params.studentId, 10);
  const student = await requireStudent(studentId);
  if (!student) return res.status(404).render('404', { title: 'Not Found' });
  const diploma = await diplomaForStudent(studentId);
  if (!diploma) return res.redirect(`/main-admin/family-school/diplomas?studentId=${studentId}&error=` + encodeURIComponent('Design a diploma for this student first.'));
  res.render('parent-academics-diploma-print', {
    title: 'Diploma',
    member: student,
    diploma,
    familySettings: await getFamilySchoolSettings(student.family_id),
    portalTitle: 'Main Admin',
    backHref: `/main-admin/family-school/diplomas?studentId=${studentId}`,
  });
});

router.get('/family-school/diplomas/:studentId/download.pdf', requirePortalPermission('view_family_school_diplomas_main_admin'), async (req, res) => {
  const studentId = parseInt(req.params.studentId, 10);
  const student = await requireStudent(studentId);
  if (!student) return res.status(404).send('Not found');
  const diploma = await diplomaForStudent(studentId);
  if (!diploma) return res.redirect(`/main-admin/family-school/diplomas?studentId=${studentId}&error=` + encodeURIComponent('Design a diploma for this student first.'));
  const pdf = await renderViewToPdf(req, 'parent-academics-diploma-print', {
    title: 'Diploma',
    member: student,
    diploma,
    familySettings: await familySettingsForPdf(await getFamilySchoolSettings(student.family_id)),
    portalTitle: 'Main Admin',
    backHref: `/main-admin/family-school/diplomas?studentId=${studentId}`,
  });
  sendPdf(res, `${student.name.replace(/[^a-z0-9]+/gi, '-')}-diploma.pdf`, pdf);
});

// --- Grade Level Awards (same builder as Family School Management) ---

// Usage Analytics - "how many people are using the different features,
// full analytics with counts and charts... Simply tracking usage."
// Counts only (utils/featureUsage.js); no member content is shown.
router.get('/family-school/usage', requirePortalPermission('view_family_school_main_admin'), async (req, res) => {
  const { usageReport, RANGES } = require('../utils/featureUsage');
  const report = await usageReport(Number(req.query.days) || 30);
  res.render('main-admin-family-school-usage', { title: 'Usage Analytics', portalTitle: 'Main Admin', report, ranges: RANGES });
});

router.get('/family-school/awards', requirePortalPermission('view_family_school_certificates_main_admin'), async (req, res) => {
  res.render('grade-awards', {
    title: 'Rewards Certificates',
    portalTitle: 'Main Admin',
    award: awardFromQuery(req.query),
    basePath: '/main-admin/family-school/awards',
    studentNames: (await allActiveStudents()).map((s) => s.name),
  });
});

router.get('/family-school/awards/print', requirePortalPermission('view_family_school_certificates_main_admin'), (req, res) => {
  const award = awardFromQuery(req.query);
  res.render('grade-award-print', { title: 'Rewards Certificate', award, backHref: '/main-admin/family-school/awards?' + awardQuery(award) });
});

module.exports = router;
