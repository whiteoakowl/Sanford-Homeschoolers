// Assignments/grading, diplomas, and transcripts - shared by Teacher
// Portal (creating/grading), Student/Parent Portal (viewing), and Main
// Admin (issuing diplomas). See the academic_records migration's own
// header comment for the schema rationale, especially
// student_academic_history's "only written going forward" limitation.
const db = require('../db');
const fs = require('fs');
const path = require('path');
const { formatDateLabel, formatFriendlyTimestamp, todayISO } = require('./dates');
const { lastNameOf } = require('./members');
const { createStorageClient, uploadFile, deleteFile, generateKey, downloadFile } = require('./storage');
const { signedFileUrl } = require('./signedFileUrl');

// Ordered by each lesson's own drag-reordered position (see the lesson
// content/quizzes migration's own backfill) rather than due date now that
// one exists - a lesson with no due date at all no longer needs the old
// "due_date IS NULL, due_date DESC" tiebreak to sort sensibly.
async function assignmentsForClass(classId) {
  const rows = await db.prepare('SELECT * FROM class_assignments WHERE class_id = ? ORDER BY position, due_date IS NULL, due_date DESC, created_at DESC').all(classId);
  return rows.map(withNormalizedStatus);
}

async function getAssignment(id) {
  return withNormalizedStatus(await db.prepare('SELECT * FROM class_assignments WHERE id = ?').get(id));
}

// approvalStatus: see the lesson_plan_approval migration. Defaults to
// 'approved' because every caller except Co-op Teacher Portal's own "New
// Assignment" form is a Co-op Admin (the class's Lessons tab, Lesson
// Plans' "Assign to Class") - only a teacher-created lesson starts as a
// 'draft' that needs a Co-op Admin's approval before students see it.
async function createAssignment({ classId, className, title, description, dueDate, openDate, closeDate, pointsPossible, createdByAccountId, approvalStatus = 'approved' }) {
  const { next_position: nextPosition } = await db
    .prepare('SELECT COALESCE(MAX(position), 0) + 1 AS next_position FROM class_assignments WHERE class_id = ?')
    .get(classId);
  const info = await db
    .prepare(
      'INSERT INTO class_assignments (class_id, class_name, title, description, due_date, open_date, close_date, points_possible, position, created_by_account_id, approval_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(classId, className, title, description || null, dueDate || null, openDate || null, closeDate || null, pointsPossible || null, nextPosition, createdByAccountId, approvalStatus);
  return info.lastInsertRowid;
}

// --- Lesson plan approval (teacher submits -> Co-op Admin approves or
// rejects with a required message). Only 'approved' lessons are ever
// shown to students/parents (lessonsForStudentView, assignmentsForStudent*,
// below). A real request: edits to an already-approved lesson keep it
// approved - pulling a lesson away from students mid-class over a typo
// fix would be worse than the risk of an unreviewed correction. Every
// submit/approve/reject is also logged to lesson_approval_events so a
// resubmit never loses earlier rejection messages. ---

const APPROVAL_STATUS_LABELS = { draft: 'Draft', pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };

// 'declined' is the pre-rename spelling of 'rejected' (see the
// lesson_plan_rejections migration) - read it as 'rejected' so a
// row written mid-deploy still behaves correctly.
function normalizeApprovalStatus(status) {
  return status === 'declined' ? 'rejected' : status;
}
function withNormalizedStatus(row) {
  return row ? { ...row, approval_status: normalizeApprovalStatus(row.approval_status) } : row;
}

async function actorNameForAccount(accountId) {
  if (!accountId) return null;
  const row = await db.prepare('SELECT m.name, ma.email FROM member_accounts ma LEFT JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(accountId);
  return row ? row.name || row.email : null;
}

async function recordApprovalEvent(assignmentId, action, { message = null, accountId = null } = {}) {
  await db
    .prepare('INSERT INTO lesson_approval_events (assignment_id, action, message, actor_account_id, actor_name) VALUES (?, ?, ?, ?, ?)')
    .run(assignmentId, action, message, accountId, await actorNameForAccount(accountId));
}

async function approvalEventsForAssignment(assignmentId) {
  const rows = await db.prepare('SELECT * FROM lesson_approval_events WHERE assignment_id = ? ORDER BY id').all(assignmentId);
  return rows.map((r) => ({ ...r, createdAtLabel: formatFriendlyTimestamp(r.created_at) }));
}

// Only a draft or rejected lesson can be (re)submitted; it goes back to
// pending. The lesson's own review_note is cleared (the rejection
// message itself stays in lesson_approval_events). Returns true when the
// status actually changed.
async function submitAssignmentForApproval(id, accountId) {
  const info = await db
    .prepare(
      "UPDATE class_assignments SET approval_status = 'pending', submitted_at = now_text(), submitted_by_account_id = ?, reviewed_at = NULL, reviewed_by_account_id = NULL, review_note = NULL WHERE id = ? AND approval_status IN ('draft', 'rejected', 'declined')"
    )
    .run(accountId, id);
  const changed = Number(info.changes) > 0;
  if (changed) await recordApprovalEvent(id, 'submitted', { accountId });
  return changed;
}

// Approve/reject only act on a lesson that's actually pending, so a
// stale double-click (or a replayed POST) can't flip a lesson twice. A
// rejection requires a message (the caller validates it too).
async function reviewAssignment(id, { approve, note, accountId }) {
  const message = approve ? null : (note || '').trim();
  if (!approve && !message) return false;
  const info = await db
    .prepare("UPDATE class_assignments SET approval_status = ?, reviewed_at = now_text(), reviewed_by_account_id = ?, review_note = ? WHERE id = ? AND approval_status = 'pending'")
    .run(approve ? 'approved' : 'rejected', accountId, message, id);
  const changed = Number(info.changes) > 0;
  if (changed) await recordApprovalEvent(id, approve ? 'approved' : 'rejected', { message, accountId });
  return changed;
}

const APPROVAL_QUEUE_FILTERS = ['pending', 'approved', 'rejected', 'all'];

// The Co-op Admin "Lesson Plan Approval" list. status is one of
// APPROVAL_QUEUE_FILTERS. Only lessons that were actually submitted by
// a teacher are listed (submitted_at set) - not every lesson that was
// simply backfilled/admin-created as approved.
// A real request: substitute plans are sent for approval together with a
// lesson (utils/substitutePlans.js) - a lesson with substitute plans
// waiting on it counts as pending here even when the lesson itself was
// already approved (plans added later ride along with the class's most
// recent lesson).
// A suggested per-student fee (utils/suggestedFees.js) rides along the
// same way, so it counts too.
const HAS_PENDING_SUB_PLANS =
  "(EXISTS (SELECT 1 FROM class_substitute_plans sp WHERE sp.submitted_with_assignment_id = ca.id AND sp.approval_status = 'pending') OR EXISTS (SELECT 1 FROM classes fc WHERE fc.suggested_fee_submitted_with_assignment_id = ca.id AND fc.suggested_fee_status = 'pending'))";
const HAS_SUB_PLANS =
  '(EXISTS (SELECT 1 FROM class_substitute_plans sp WHERE sp.submitted_with_assignment_id = ca.id) OR EXISTS (SELECT 1 FROM classes fc WHERE fc.suggested_fee_submitted_with_assignment_id = ca.id))';

async function lessonsForApprovalQueue(status) {
  const statusClause = {
    pending: `(ca.approval_status = 'pending' OR ${HAS_PENDING_SUB_PLANS})`,
    approved: `ca.approval_status = 'approved' AND NOT ${HAS_PENDING_SUB_PLANS}`,
    rejected: "ca.approval_status IN ('rejected', 'declined')",
    all: "ca.approval_status IN ('pending', 'approved', 'rejected', 'declined')",
  }[status];
  const rows = await db
    .prepare(
      `SELECT ca.*, m.name AS submitted_by_name, cl.day AS class_day,
         (SELECT COUNT(*) FROM class_substitute_plans sp WHERE sp.submitted_with_assignment_id = ca.id) AS sub_plan_count,
         (SELECT MAX(sp.submitted_at) FROM class_substitute_plans sp WHERE sp.submitted_with_assignment_id = ca.id) AS sub_plan_submitted_at
       FROM class_assignments ca
       LEFT JOIN member_accounts ma ON ma.id = ca.submitted_by_account_id
       LEFT JOIN members m ON m.id = ma.member_id
       LEFT JOIN classes cl ON cl.id = ca.class_id
       WHERE (cl.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM semesters arch WHERE arch.id = cl.semester_id AND arch.archived_at IS NOT NULL)) AND ${statusClause} AND (ca.submitted_at IS NOT NULL OR ${HAS_SUB_PLANS})
       ORDER BY ${status === 'pending' ? 'COALESCE(ca.submitted_at, (SELECT MAX(sp.submitted_at) FROM class_substitute_plans sp WHERE sp.submitted_with_assignment_id = ca.id)) ASC' : 'COALESCE(ca.reviewed_at, ca.submitted_at) DESC'}
       LIMIT 200`
    )
    .all();
  return rows.map((r) => ({
    ...withNormalizedStatus(r),
    subPlanCount: Number(r.sub_plan_count) || 0,
    submittedAtLabel: r.submitted_at || r.sub_plan_submitted_at ? formatFriendlyTimestamp(r.submitted_at || r.sub_plan_submitted_at) : null,
    reviewedAtLabel: r.reviewed_at ? formatFriendlyTimestamp(r.reviewed_at) : null,
  }));
}

// Lesson Plan Approval's class grid - a real request: "Should list all
// of the classes by semester/day... Hour sections, class name, teacher
// name, lesson plan column, substitute plan column. Bubbles under each
// column and each row and it says approved, rejected, submitted or
// nothing. Button at the end of each row that says view submission if
// something has been submitted." Per class, one status each for its
// lesson plans and its substitute plans: 'pending' (Submitted) if
// anything is waiting, else the most recently decided one's
// 'approved'/'rejected', else null; plus which submitted lesson View
// Submission opens (the waiting one, else the most recent).
async function lessonApprovalStatusByClass(classIds) {
  const out = {};
  if (!classIds.length) return out;
  const ph = classIds.map(() => '?').join(',');
  const lessons = await db
    .prepare(
      `SELECT id, class_id, title, approval_status, submitted_at, reviewed_at FROM class_assignments
       WHERE class_id IN (${ph}) AND submitted_at IS NOT NULL AND approval_status IN ('pending', 'approved', 'rejected', 'declined')
       ORDER BY COALESCE(reviewed_at, submitted_at) DESC, id DESC`
    )
    .all(...classIds);
  const subs = await db
    .prepare(
      `SELECT id, class_id, approval_status, submitted_with_assignment_id, submitted_at, reviewed_at FROM class_substitute_plans
       WHERE class_id IN (${ph}) AND approval_status IN ('pending', 'approved', 'rejected', 'declined') AND submitted_with_assignment_id IS NOT NULL
       ORDER BY COALESCE(reviewed_at, submitted_at) DESC, id DESC`
    )
    .all(...classIds);
  const norm = (st) => (st === 'declined' ? 'rejected' : st);
  const summarize = (rows) => {
    if (!rows.length) return null;
    const waiting = rows.find((r) => r.approval_status === 'pending');
    return waiting ? { status: 'pending', row: waiting } : { status: norm(rows[0].approval_status), row: rows[0] };
  };
  for (const id of classIds) {
    const l = summarize(lessons.filter((r) => r.class_id === id));
    const sp = summarize(subs.filter((r) => r.class_id === id));
    const viewId = (l && l.status === 'pending' && l.row.id) || (sp && sp.status === 'pending' && sp.row.submitted_with_assignment_id) || (l && l.row.id) || (sp && sp.row.submitted_with_assignment_id) || null;
    out[id] = {
      lessonStatus: l ? l.status : null,
      lessonTitle: l ? l.row.title : null,
      lessonCount: lessons.filter((r) => r.class_id === id).length,
      subStatus: sp ? sp.status : null,
      viewAssignmentId: viewId,
    };
  }
  return out;
}

async function pendingApprovalCount() {
  const { c } = await db.prepare(`SELECT COUNT(*) AS c FROM class_assignments ca WHERE ca.approval_status = 'pending' OR ${HAS_PENDING_SUB_PLANS}`).get();
  return Number(c);
}

async function updateAssignment(id, { title, description, dueDate, openDate, closeDate, pointsPossible }) {
  await db
    .prepare('UPDATE class_assignments SET title = ?, description = ?, due_date = ?, open_date = ?, close_date = ?, points_possible = ? WHERE id = ?')
    .run(title, description || null, dueDate || null, openDate || null, closeDate || null, pointsPossible || null, id);
}

// A real bug report: "there is no manage or trash button at the end of
// each class assignment in co-op admin portal" - the Lessons tab's own
// delete action didn't exist at all yet. lesson_content_items,
// assignment_grades, and (transitively) quiz_questions/choices/attempts
// and lesson_item_completions all reference class_assignments with
// "on delete cascade" (see the lesson_content_and_quizzes and
// academic_records migrations), so one delete here is enough.
async function deleteAssignment(id) {
  await db.prepare('DELETE FROM class_assignments WHERE id = ?').run(id);
}

// Drag-and-drop reorder (public/js/lesson-drag-reorder.js) - same
// "trust only the final on-screen order, scoped to one class" shape as
// utils/taskList.js's own section reorder.
async function reorderAssignments(classId, orderedIds) {
  for (let i = 0; i < orderedIds.length; i++) {
    await db.prepare('UPDATE class_assignments SET position = ? WHERE id = ? AND class_id = ?').run(i + 1, orderedIds[i], classId);
  }
}

// Every enrolled student for the assignment's own class, left-joined to
// whatever grade row (if any) already exists - lets the gradebook render
// one row per student even before anyone's been graded yet.
async function gradebookForAssignment(assignmentId) {
  const assignment = await getAssignment(assignmentId);
  if (!assignment) return null;
  const rows = (
    await db
      .prepare(
        `SELECT m.id AS student_id, m.name AS student_name, ag.points_earned, ag.feedback
         FROM class_enrollments ce
         JOIN members m ON m.id = ce.student_id
         LEFT JOIN assignment_grades ag ON ag.assignment_id = ? AND ag.student_id = m.id
         WHERE ce.class_id = ? AND m.active = 1`
      )
      .all(assignmentId, assignment.class_id)
  ).sort((a, b) => lastNameOf(a.student_name).localeCompare(lastNameOf(b.student_name), undefined, { sensitivity: 'base' }) || a.student_name.localeCompare(b.student_name, undefined, { sensitivity: 'base' }));
  return { assignment, rows };
}

async function saveGrade({ assignmentId, studentId, pointsEarned, feedback, gradedByAccountId }) {
  await db
    .prepare(
      `INSERT INTO assignment_grades (assignment_id, student_id, points_earned, feedback, graded_at, graded_by_account_id)
       VALUES (?, ?, ?, ?, now_text(), ?)
       ON CONFLICT (assignment_id, student_id) DO UPDATE SET points_earned = ?, feedback = ?, graded_at = now_text(), graded_by_account_id = ?`
    )
    .run(assignmentId, studentId, pointsEarned, feedback || null, gradedByAccountId, pointsEarned, feedback || null, gradedByAccountId);
}

// Every assignment for a student: current, ungraded work from a class
// they're still enrolled in, PLUS every assignment they've ever been
// graded on - including ones whose class has since been archived (that's
// why this can't just filter by "currently enrolled class ids" the way
// gradebookForAssignment does; a student's own grade history has to
// outlive the class the same way student_academic_history does). Reads
// class_assignments.class_name directly (a snapshot, not a live join to
// classes) for the same reason.
async function assignmentsForStudent(studentId, currentClassIds) {
  const placeholders = currentClassIds.length ? currentClassIds.map(() => '?').join(',') : 'NULL';
  const rows = await db
    .prepare(
      `SELECT ca.*, ag.points_earned, ag.feedback
       FROM class_assignments ca
       LEFT JOIN assignment_grades ag ON ag.assignment_id = ca.id AND ag.student_id = ?
       WHERE (ca.class_id IN (${placeholders})
          OR ca.id IN (SELECT assignment_id FROM assignment_grades WHERE student_id = ?))
         AND ca.approval_status = 'approved'
       ORDER BY ca.due_date IS NULL, ca.due_date DESC, ca.created_at DESC`
    )
    .all(studentId, ...currentClassIds, studentId);
  return rows.map((r) => ({
    ...r,
    dueDateLabel: r.due_date ? formatDateLabel(r.due_date) : null,
    graded: r.points_earned != null,
  }));
}

// Every assignment for ONE class, joined to this student's own grade (if
// any) for it - unlike assignmentsForStudent above, this is correctly
// scoped to a single class_id and can't pull in an assignment from a
// different class the student happened to be graded on once. Used by the
// Student Portal's own class detail page (routes/student-portal.js) for
// both its Assignments tab (every assignment, graded or not) and its
// Grades tab (the same rows, just rendered filtered to graded ones).
async function assignmentsForStudentInClass(studentId, classId) {
  const rows = await db
    .prepare(
      `SELECT ca.*, ag.points_earned, ag.feedback
       FROM class_assignments ca
       LEFT JOIN assignment_grades ag ON ag.assignment_id = ca.id AND ag.student_id = ?
       WHERE ca.class_id = ? AND ca.approval_status = 'approved'
       ORDER BY ca.due_date IS NULL, ca.due_date DESC, ca.created_at DESC`
    )
    .all(studentId, classId);
  return rows.map((r) => ({
    ...r,
    dueDateLabel: r.due_date ? formatDateLabel(r.due_date) : null,
    graded: r.points_earned != null,
  }));
}

async function diplomaForStudent(studentId) {
  return db.prepare('SELECT * FROM diplomas WHERE student_id = ?').get(studentId);
}

async function allDiplomas() {
  return db
    .prepare(`SELECT d.*, m.name AS student_name FROM diplomas d JOIN members m ON m.id = d.student_id ORDER BY d.issued_date DESC`)
    .all();
}

// Diplomas are entirely a Parent Portal self-service feature (routes/
// parent-portal.js's own /academics/diplomas - a parent designs/edits
// their own child's diploma, never anyone else's). template/color
// default to the migration's own fallback values when a caller doesn't
// pass one; every other design field is nullable (no signature 2
// entered just means no signature 2 on the printed certificate).
async function issueDiploma(f) {
  // A real request: four diploma designs with school name/city/state, a
  // header line, seal/logo choices and three signatures with roles - see
  // utils/diplomaDesign.js's own diplomaFieldsFromBody for where each of
  // these comes from.
  const cols = [
    ['title', f.title], ['issued_date', f.issuedDate], ['body_text', f.bodyText || null], ['issued_by_account_id', f.issuedByAccountId],
    ['template', f.template || 'design1'], ['color', f.color || '#2e6da4'], ['display_name', f.displayName || null],
    ['school_name', f.schoolName || null], ['school_city', f.schoolCity || null], ['school_state', f.schoolState || null],
    ['header_text', f.headerText || null], ['course_text', f.courseText || null], ['title_font', f.titleFont || null], ['body_font', f.bodyFont || null], ['seal1', f.seal1 || null], ['seal2', f.seal2 || null],
    ['signature1_name', f.signature1Name || null], ['signature1_title', f.signature1Title || null],
    ['signature2_name', f.signature2Name || null], ['signature2_title', f.signature2Title || null],
    ['signature3_name', f.signature3Name || null], ['signature3_title', f.signature3Title || null],
  ];
  await db
    .prepare(
      `INSERT INTO diplomas (student_id, ${cols.map((c) => c[0]).join(', ')})
       VALUES (?, ${cols.map(() => '?').join(', ')})
       ON CONFLICT (student_id) DO UPDATE SET
         ${cols.map((c) => `${c[0]} = EXCLUDED.${c[0]}`).join(', ')}, created_at = now_text()`
    )
    .run(f.studentId, ...cols.map((c) => c[1]));
}

const DIPLOMA_TEMPLATES = ['design1', 'design2', 'design3', 'design4'];

// Past-term history (see the migration's own comment on why this only
// covers terms archived after this feature existed) plus, so the page
// reads as a real transcript and not just a history log, this term's
// live enrollments.
async function transcriptForStudent(studentId) {
  const historyRows = await db
    .prepare('SELECT * FROM student_academic_history WHERE student_id = ? ORDER BY term_ended_at DESC').all(studentId);
  const history = historyRows.map((r) => ({ ...r, termEndedLabel: formatFriendlyTimestamp(r.term_ended_at) }));

  const current = await db
    .prepare(
      `SELECT c.class_name, c.day, c.age_group,
              (SELECT string_agg(m.name, ', ') FROM class_staff cs JOIN members m ON m.id = cs.member_id WHERE cs.class_id = c.id AND cs.role = 'teacher') AS teacher_names
       FROM class_enrollments ce JOIN classes c ON c.id = ce.class_id
       WHERE ce.student_id = ? AND (c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM semesters arch WHERE arch.id = c.semester_id AND arch.archived_at IS NOT NULL))
       ORDER BY LOWER(c.class_name)`
    )
    .all(studentId);

  return { current, history };
}

// All student_academic_history rows, across every student, newest term
// first - most rows come from generateTranscriptsForEndedClasses below
// (automatic, once a class's own end_date passes); the Academics page's
// own "manually add a past term" form writes here directly too, for
// history predating this feature or transfer students.
async function allTranscriptEntries() {
  const rows = await db
    .prepare(`SELECT h.*, m.name AS student_name FROM student_academic_history h JOIN members m ON m.id = h.student_id ORDER BY h.term_ended_at DESC`)
    .all();
  return rows.map((r) => ({ ...r, termEndedLabel: formatFriendlyTimestamp(r.term_ended_at) }));
}

async function addTranscriptEntry({ studentId, className, day, ageGroup, teacherNames, termEndedAt }) {
  const info = await db
    .prepare(
      `INSERT INTO student_academic_history (student_id, class_name, day, age_group, teacher_names, term_ended_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(studentId, className, day || null, ageGroup || null, teacherNames || null, termEndedAt);
  return info.lastInsertRowid;
}

// Automatically backfills a Transcript entry (student_academic_history)
// for every student enrolled in a class whose own end_date has passed -
// the replacement for archiveClasses' old side effect, now that the
// Class Archive feature (and the manual "archive this class" step that
// used to trigger it) has been removed entirely: "everything is
// connected to semesters now, we don't need individual archiving
// anymore." A class simply stays in place once its term ends (no more
// snapshot-then-delete), so this just needs to notice the date has
// passed and backfill, same idea as the other lazy self-heal-on-load
// checks elsewhere in this app. Idempotent via the (student_id, class_id)
// unique index on student_academic_history - a class already backfilled
// on an earlier call is silently skipped, not duplicated, on every later
// one, so this is safe to call on every Academics page load.
async function generateTranscriptsForEndedClasses() {
  const today = todayISO();
  const endedClasses = await db.prepare('SELECT * FROM classes WHERE end_date IS NOT NULL AND end_date < ?').all(today);
  for (const cls of endedClasses) {
    const studentIds = (await db.prepare('SELECT student_id FROM class_enrollments WHERE class_id = ?').all(cls.id)).map((r) => r.student_id);
    if (studentIds.length === 0) continue;
    const alreadyDone = new Set(
      (await db.prepare('SELECT student_id FROM student_academic_history WHERE class_id = ?').all(cls.id)).map((r) => r.student_id)
    );
    const stillNeeded = studentIds.filter((id) => !alreadyDone.has(id));
    if (stillNeeded.length === 0) continue;
    const teacherNames =
      (
        await db
          .prepare("SELECT m.name FROM class_staff cs JOIN members m ON m.id = cs.member_id WHERE cs.class_id = ? AND cs.role = 'teacher'")
          .all(cls.id)
      )
        .map((r) => r.name)
        .join(', ') || null;
    for (const studentId of stillNeeded) {
      await db
        .prepare(
          `INSERT INTO student_academic_history (student_id, class_name, day, age_group, teacher_names, term_ended_at, class_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(studentId, cls.class_name, cls.day, cls.age_group, teacherNames, cls.end_date, cls.id);
    }
  }
}

// --- Transcript builder (a real request: "On transcripts you can
// create and print a transcript for each student. You can add classes
// from co-op classes or family management classes or manually add an
// entirely new class. Then calculate the GPA per school year and for
// the entire 4 years.") Replaces the old read-only current/history
// summary above for the Academics > Transcripts page - see the
// parent_transcript_entries migration's own header comment for why
// every entry snapshots its own class_name rather than a live FK.
// Standard US unweighted 4.0 scale with +/- - this app's own choice
// (not literally specified in the request), used because it's the
// scale a transcript reader actually expects, unlike Family School
// Management's own simpler A/B/C/D/F-only grade (computed from a raw
// percent, a different subsystem with a different job).
const TRANSCRIPT_GRADE_POINTS = {
  'A+': 4.0, A: 4.0, 'A-': 3.7,
  'B+': 3.3, B: 3.0, 'B-': 2.7,
  'C+': 2.3, C: 2.0, 'C-': 1.7,
  'D+': 1.3, D: 1.0, 'D-': 0.7,
  F: 0.0,
  // S = Satisfactory (the transcript's own grading scale): earns its
  // credits but isn't part of the GPA.
  S: null,
};
const TRANSCRIPT_GRADE_LETTERS = Object.keys(TRANSCRIPT_GRADE_POINTS);
// Honors (*) / College Course (**) - a transcript class's course_level.
const TRANSCRIPT_COURSE_LEVELS = [
  ['', 'Regular'],
  ['honors', 'Honors'],
  ['college', 'College Course'],
];
const TRANSCRIPT_GRADE_LEVELS = ['6th', '7th', '8th', '9th', '10th', '11th', '12th'];

// totalCredits: the credits behind the GPA; creditsEarned: every graded
// class except an F (an S counts too).
function gpaOf(entries) {
  const graded = entries.filter((e) => e.grade_letter && TRANSCRIPT_GRADE_POINTS[e.grade_letter] != null);
  const totalCredits = graded.reduce((sum, e) => sum + Number(e.credit_hours), 0);
  const gpa = totalCredits > 0 ? graded.reduce((sum, e) => sum + Number(e.credit_hours) * TRANSCRIPT_GRADE_POINTS[e.grade_letter], 0) / totalCredits : null;
  const creditsEarned = entries.filter((e) => e.grade_letter && e.grade_letter !== 'F').reduce((sum, e) => sum + Number(e.credit_hours), 0);
  return { gpa, totalCredits, creditsEarned };
}

// One group per distinct school_year (in the order entries were first
// added, not re-sorted alphabetically - a parent's own "Year 1"/"Year
// 2" labels, or real calendar years, both already read correctly typed
// in order), each with its own GPA, plus the cumulative GPA across
// every entry regardless of year ("for the entire 4 years" - not
// hardcoded to exactly 4; however many school years this student
// actually has entries for).
// Each year also carries its Grade Level and the cumulative GPA through
// the end of that year (the transcript's own per-year footer).
async function transcriptBuilderForStudent(studentId) {
  const rows = await db.prepare('SELECT * FROM parent_transcript_entries WHERE student_id = ? ORDER BY id').all(studentId);
  const levels = await db.prepare('SELECT school_year, grade_level FROM transcript_year_levels WHERE student_id = ?').all(studentId);
  const levelOf = new Map(levels.map((l) => [l.school_year, l.grade_level]));
  const bySchoolYear = new Map();
  for (const r of rows) {
    if (!bySchoolYear.has(r.school_year)) bySchoolYear.set(r.school_year, []);
    bySchoolYear.get(r.school_year).push(r);
  }
  const soFar = [];
  const schoolYears = Array.from(bySchoolYear.entries()).map(([schoolYear, entries]) => {
    soFar.push(...entries);
    return { schoolYear, gradeLevel: levelOf.get(schoolYear) || '', entries, ...gpaOf(entries), cumulativeGpaToDate: gpaOf(soFar).gpa };
  });
  const { gpa: cumulativeGpa, totalCredits: cumulativeCredits, creditsEarned: cumulativeCreditsEarned } = gpaOf(rows);
  return { schoolYears, cumulativeGpa, cumulativeCredits, cumulativeCreditsEarned };
}

// A real request: "Add a button to all transcript pages that says example
// transcript ... the full transcript with a mock name, information and
// full classes with grades, gpa for 4 school years like a high school
// student using the template already created ... and using the families
// already saved header ... will say example somewhere in capital
// letters." Mock data only - nothing is read from or saved to the
// database except the family's own school name for the School box.
function exampleTranscript(familySettings) {
  const year = new Date().getFullYear();
  const start = year - 4;
  const C = (name, credit, grade, level) => ({ class_name: name, credit_hours: credit, grade_letter: grade, course_level: level || 'standard' });
  const years = [
    ['9th', [C('English 9', 1, 'A'), C('Algebra I', 1, 'B'), C('Biology', 1, 'A'), C('World History', 1, 'A'), C('Spanish I', 1, 'B'), C('Physical Education', 0.5, 'A'), C('Art I', 0.5, 'A')]],
    ['10th', [C('English 10', 1, 'A', 'honors'), C('Geometry', 1, 'B'), C('Chemistry', 1, 'B'), C('U.S. History', 1, 'A'), C('Spanish II', 1, 'A'), C('Health', 0.5, 'A'), C('Music Appreciation', 0.5, 'A')]],
    ['11th', [C('American Literature', 1, 'A', 'honors'), C('Algebra II', 1, 'A'), C('Physics', 1, 'B'), C('Civics & Economics', 1, 'A'), C('Spanish III', 1, 'B'), C('Personal Finance', 0.5, 'A'), C('Computer Science', 1, 'A')]],
    ['12th', [C('British Literature', 1, 'A'), C('Pre-Calculus', 1, 'B'), C('Anatomy & Physiology', 1, 'A'), C('Psychology', 1, 'A', 'college'), C('English Composition', 1, 'A', 'college'), C('Public Speaking', 0.5, 'A'), C('Senior Project', 0.5, 'A')]],
  ];
  const all = [];
  const schoolYears = years.map(([gradeLevel, entries], i) => {
    all.push(...entries);
    return { schoolYear: `${start + i}-${start + i + 1}`, gradeLevel, entries, ...gpaOf(entries), cumulativeGpaToDate: gpaOf(all).gpa };
  });
  const { gpa: cumulativeGpa, totalCredits: cumulativeCredits, creditsEarned: cumulativeCreditsEarned } = gpaOf(all);
  const schoolName = (familySettings && familySettings.school_name) || 'Example Family Homeschool';
  return {
    member: { id: 0, name: 'Jordan A. Example' },
    builder: { schoolYears, cumulativeGpa, cumulativeCredits, cumulativeCreditsEarned },
    details: {
      studentAddress: '123 Example Lane, Sanford, NC 27330',
      studentPhone: '(919) 555-0100',
      studentEmail: 'jordan@example.com',
      birthday: `${start - 14}-04-15`,
      graduationDate: `${year}-05-30`,
      attendance: '180 days',
      testScores: 'SAT: 1310\nACT: 28 Composite',
      activities: 'Student Council (2 years)\n4-H Club\nLibrary Volunteer (120 hours)\nVarsity Soccer',
      diplomaName: 'High School Diploma',
      schoolName,
      schoolAddress: '123 Example Lane, Sanford, NC 27330',
      schoolPhone: '(919) 555-0100',
      schoolEmail: 'school@example.com',
    },
  };
}

// Everything on the printed transcript besides the classes. Saved
// values win; blank student contact fields fall back to the student's
// own member record, then the family's primary parent; the School
// Information box comes from Family School Management's settings (its
// school name, plus the address/phone/email saved here), falling back
// to the primary parent's contact details.
async function transcriptDetailsFor(student) {
  const saved = (await db.prepare('SELECT * FROM transcript_details WHERE student_id = ?').get(student.id)) || {};
  const member = (await db.prepare('SELECT * FROM members WHERE id = ?').get(student.id)) || student;
  const parent = member.family_id
    ? await db.prepare("SELECT * FROM members WHERE family_id = ? AND member_type IN ('parent', 'admin') ORDER BY is_primary_parent DESC, id LIMIT 1").get(member.family_id)
    : null;
  const school = member.family_id ? (await db.prepare('SELECT * FROM family_school_settings WHERE family_id = ?').get(member.family_id)) || {} : {};
  const family = member.family_id ? await db.prepare('SELECT name FROM families WHERE id = ?').get(member.family_id) : null;
  const pick = (...vals) => vals.find((v) => v != null && String(v).trim() !== '') || '';
  return {
    saved,
    studentAddress: pick(saved.student_address, member.address, parent && parent.address),
    studentPhone: pick(saved.student_phone, member.phone, parent && parent.phone),
    studentEmail: pick(saved.student_email, member.email, parent && parent.email),
    birthday: pick(saved.birthday, member.birthday),
    graduationDate: pick(saved.graduation_date),
    attendance: pick(saved.attendance),
    testScores: pick(saved.test_scores),
    activities: pick(saved.activities),
    diplomaName: pick(saved.diploma_name, 'High School Diploma'),
    schoolName: pick(school.school_name, family ? `${family.name} Homeschool` : ''),
    schoolAddress: pick(school.school_address, parent && parent.address),
    schoolPhone: pick(school.school_phone, parent && parent.phone),
    schoolEmail: pick(school.school_email, parent && parent.email),
    savedSchool: school,
  };
}

// Saves the Transcript Details form: the student's own fields, each
// school year's Grade Level (body.gradeLevel[<school year>]), and the
// family's School Information (address/phone/email on its Family School
// Management settings).
async function saveTranscriptDetails(student, body) {
  const t = (v) => (v == null ? null : String(v).trim() || null);
  await db
    .prepare(
      `INSERT INTO transcript_details (student_id, student_address, student_phone, student_email, birthday, graduation_date, attendance, test_scores, activities, diploma_name, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now_text())
       ON CONFLICT (student_id) DO UPDATE SET student_address = excluded.student_address, student_phone = excluded.student_phone, student_email = excluded.student_email,
         birthday = excluded.birthday, graduation_date = excluded.graduation_date, attendance = excluded.attendance, test_scores = excluded.test_scores,
         activities = excluded.activities, diploma_name = excluded.diploma_name, updated_at = now_text()`
    )
    .run(student.id, t(body.studentAddress), t(body.studentPhone), t(body.studentEmail), t(body.birthday), t(body.graduationDate), t(body.attendance), t(body.testScores), t(body.activities), t(body.diplomaName));
  const levels = body.gradeLevel && typeof body.gradeLevel === 'object' ? body.gradeLevel : {};
  for (const [schoolYear, level] of Object.entries(levels)) {
    const value = TRANSCRIPT_GRADE_LEVELS.includes(level) ? level : null;
    await db
      .prepare('INSERT INTO transcript_year_levels (student_id, school_year, grade_level) VALUES (?, ?, ?) ON CONFLICT (student_id, school_year) DO UPDATE SET grade_level = excluded.grade_level')
      .run(student.id, String(schoolYear), value);
  }
  if (student.family_id) {
    const existing = await db.prepare('SELECT family_id FROM family_school_settings WHERE family_id = ?').get(student.family_id);
    if (existing) {
      await db
        .prepare('UPDATE family_school_settings SET school_name = COALESCE(?, school_name), school_address = ?, school_phone = ?, school_email = ?, updated_at = now_text() WHERE family_id = ?')
        .run(t(body.schoolName), t(body.schoolAddress), t(body.schoolPhone), t(body.schoolEmail), student.family_id);
    } else {
      await db
        .prepare('INSERT INTO family_school_settings (family_id, school_name, school_address, school_phone, school_email) VALUES (?, ?, ?, ?, ?)')
        .run(student.family_id, t(body.schoolName), t(body.schoolAddress), t(body.schoolPhone), t(body.schoolEmail));
    }
  }
}

function transcriptCourseLevel(value) {
  return TRANSCRIPT_COURSE_LEVELS.some(([v]) => v && v === value) ? value : null;
}

async function createTranscriptEntry({ studentId, schoolYear, className, creditHours, gradeLetter, courseLevel, createdByAccountId }) {
  const info = await db
    .prepare(
      `INSERT INTO parent_transcript_entries (student_id, school_year, class_name, credit_hours, grade_letter, course_level, created_by_account_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(studentId, schoolYear, className, creditHours, gradeLetter || null, transcriptCourseLevel(courseLevel), createdByAccountId);
  return info.lastInsertRowid;
}

async function getTranscriptEntry(id) {
  return db.prepare('SELECT * FROM parent_transcript_entries WHERE id = ?').get(id);
}

async function updateTranscriptEntry(id, { schoolYear, className, creditHours, gradeLetter, courseLevel }) {
  await db
    .prepare('UPDATE parent_transcript_entries SET school_year = ?, class_name = ?, credit_hours = ?, grade_letter = ?, course_level = ?, updated_at = now_text() WHERE id = ?')
    .run(schoolYear, className, creditHours, gradeLetter || null, transcriptCourseLevel(courseLevel), id);
}

async function deleteTranscriptEntry(id) {
  await db.prepare('DELETE FROM parent_transcript_entries WHERE id = ?').run(id);
}

// A real request: "Add class should have dropdown or year choices.
// Choose year and semester, then it will have three buttons saying,
// add co-op class, add family class, add manual class. If choosing
// co-op class it will then show a list of that students co-op classes
// for that school year." Scoped to a specific semester (utils/
// classSchedule.js's own semesters table, already the only "term"
// concept a co-op class carries - classes.semester_id) rather than
// coopClassNamesForStudent's own all-time list above. Only currently-
// enrolled classes can be scoped this way - student_academic_history's
// own class_id goes null the moment its class is archived/deleted (see
// that table's own migration comment), so a past, ended class's
// semester can't be recovered here.
// Everything the Transcripts page's own per-student builder needs for
// ONE student, computed once and shared by both callers that build that
// same page: Parent Portal's own GET /academics (looping over "my own
// children") and Main Admin's Family School Management > Transcripts
// page (routes/main-admin-family-school.js, scoped to whichever student
// its own picker selects instead of a family). Family classes are left
// out here on purpose - that's a separate utils/familySchool.js lookup
// each caller already does for its own child/student list, and pulling
// it in here would give this module a new cross-module dependency for
// no real benefit.
async function transcriptBuilderDataForStudent(studentId, semesters) {
  const coopClassesBySemester = {};
  for (const semester of semesters) {
    coopClassesBySemester[semester.id] = await coopClassesForStudentAndSemester(studentId, semester.id);
  }
  return { builder: await transcriptBuilderForStudent(studentId), coopClassesBySemester };
}

async function coopClassesForStudentAndSemester(studentId, semesterId) {
  if (!semesterId) return [];
  const rows = await db
    .prepare(
      `SELECT class_name FROM (
         SELECT DISTINCT c.class_name FROM class_enrollments ce
         JOIN classes c ON c.id = ce.class_id
         WHERE ce.student_id = ? AND c.semester_id = ?
       ) combined
       ORDER BY class_name COLLATE "C"`
    )
    .all(studentId, semesterId);
  return rows.map((r) => r.class_name);
}

// --- Lesson content items (video/text/file/quiz/assignment_upload) ---
// A real request: "Classes, lessons. Button to add lessons. Could be link
// to video, text description, file link, quiz with scoring... drop down
// of the different links and activities." One lesson (class_assignments)
// can carry several content blocks, each its own row (see the migration's
// own header comment for why - a lesson isn't limited to one of each).

// A later real request: "add a description area [to Link to Video/Link
// to File], an option for assignment upload, text box with word count
// and full editing features, also be able to upload a file such as doc,
// pdf, jpg etc." - assignment_upload's own attachment, shared between
// Co-op Admin's and Co-op Teacher Portal's identical Add Assignments form
// (views/partials/lesson-content-manage.ejs), same public-bucket-or-
// local-disk shape utils/classSchedule.js's own CLASS_IMAGES_BUCKET/
// classImageUrl already use for a class's own photo.
const LESSON_ATTACHMENTS_BUCKET = 'lesson-attachments';
const LESSON_ATTACHMENT_DIR = path.join(__dirname, '..', 'public', 'uploads', 'lesson-attachments');
if (!createStorageClient() && !fs.existsSync(LESSON_ATTACHMENT_DIR)) {
  try {
    fs.mkdirSync(LESSON_ATTACHMENT_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${LESSON_ATTACHMENT_DIR}:`, err.message);
  }
}

function lessonAttachmentUrl(key) {
  if (!key) return null;
  // Private bucket - server-signed app link (utils/signedFileUrl.js).
  return createStorageClient() ? signedFileUrl(LESSON_ATTACHMENTS_BUCKET, key) : `/uploads/lesson-attachments/${key}`;
}

async function saveLessonAttachment(file, existingKey) {
  const client = createStorageClient();
  let key;
  if (client) {
    key = await uploadFile(client, LESSON_ATTACHMENTS_BUCKET, file.buffer, file.originalname, file.mimetype);
  } else {
    key = generateKey(file.originalname);
    fs.writeFileSync(path.join(LESSON_ATTACHMENT_DIR, key), file.buffer);
  }
  if (existingKey) {
    if (client) await deleteFile(client, LESSON_ATTACHMENTS_BUCKET, existingKey);
    else {
      const oldPath = path.join(LESSON_ATTACHMENT_DIR, existingKey);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
  }
  return key;
}

// Students' handed-in work (Assignment Upload / Assignment Submission
// files) lives in its own PRIVATE bucket, not the public
// lesson-attachments bucket teachers' own handouts use - a child's
// homework should never be reachable by anyone who just has the link.
// Served only through GET /class-submissions/:key
// (routes/class-submission-files.js), which checks the viewer is the
// student, someone in the student's family, a teacher of the class, or
// a Co-op Admin. Submissions saved before this change still have their
// key in lesson-attachments; submissionFileBuffer() falls back to it.
const SUBMISSIONS_BUCKET = 'assignment-submissions';
const SUBMISSIONS_DIR = path.join(__dirname, '..', 'private-uploads', 'assignment-submissions');

function submissionFileUrl(key) {
  if (!key) return null;
  return `/class-submissions/${encodeURIComponent(key)}`;
}

async function saveSubmissionFile(file, existingKey) {
  const client = createStorageClient();
  let key;
  if (client) {
    key = await uploadFile(client, SUBMISSIONS_BUCKET, file.buffer, file.originalname, file.mimetype);
  } else {
    fs.mkdirSync(SUBMISSIONS_DIR, { recursive: true });
    key = generateKey(file.originalname);
    fs.writeFileSync(path.join(SUBMISSIONS_DIR, key), file.buffer);
  }
  if (existingKey && existingKey !== key) await removeSubmissionFile(existingKey);
  return key;
}

// Best-effort: the old file is removed from whichever bucket holds it
// (new private bucket, or the legacy public one). A failure here must
// never block the student's new submission from saving.
async function removeSubmissionFile(key) {
  if (!key) return;
  const client = createStorageClient();
  try {
    if (client) {
      await deleteFile(client, SUBMISSIONS_BUCKET, key);
      await deleteFile(client, LESSON_ATTACHMENTS_BUCKET, key);
    } else {
      for (const dir of [SUBMISSIONS_DIR, LESSON_ATTACHMENT_DIR]) {
        const p = path.join(dir, path.basename(key));
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  } catch (err) {
    console.error(`Could not remove old submission file ${key}:`, err.message);
  }
}

async function submissionFileBuffer(key) {
  if (!key) return null;
  const client = createStorageClient();
  if (client) {
    try {
      return await downloadFile(client, SUBMISSIONS_BUCKET, key);
    } catch {
      return downloadFile(client, LESSON_ATTACHMENTS_BUCKET, key);
    }
  }
  for (const dir of [SUBMISSIONS_DIR, LESSON_ATTACHMENT_DIR]) {
    const p = path.join(dir, path.basename(key));
    if (fs.existsSync(p)) return fs.readFileSync(p);
  }
  return null;
}

// Which bucket actually holds `key` - the private one for anything
// handed in after the storage audit, the legacy public one for older
// submissions.
async function submissionBucketForKey(client, key) {
  const { data } = await client.storage.from(SUBMISSIONS_BUCKET).list('', { search: key, limit: 1 });
  return data && data.some((f) => f.name === key) ? SUBMISSIONS_BUCKET : LESSON_ATTACHMENTS_BUCKET;
}

// The submission row behind a stored file key, with the class and
// student it belongs to - the input to the download route's own
// authorization check.
async function submissionForFileKey(key) {
  if (!key) return null;
  return db
    .prepare(
      `SELECT s.student_id, s.file_name, a.class_id, m.family_id AS student_family_id
       FROM assignment_submissions s
       JOIN lesson_content_items ci ON ci.id = s.content_item_id
       JOIN class_assignments a ON a.id = ci.assignment_id
       JOIN members m ON m.id = s.student_id
       WHERE s.file_url = ?`
    )
    .get(key);
}

async function existingSubmissionFileKey(contentItemId, studentId) {
  const row = await db.prepare('SELECT file_url FROM assignment_submissions WHERE content_item_id = ? AND student_id = ?').get(contentItemId, studentId);
  return row ? row.file_url : null;
}

async function getContentItem(id) {
  return db.prepare('SELECT * FROM lesson_content_items WHERE id = ?').get(id);
}

// For Student/Parent routes: a teacher-only item behaves as if it didn't
// exist (no viewing, completing, quiz-taking or submitting by direct URL).
async function getStudentVisibleContentItem(id) {
  const item = await getContentItem(id);
  return item && !item.teacher_only ? item : undefined;
}

// includeAnswerKey=true (Co-op Admin/Teacher editing) attaches each
// question's own choices WITH is_correct; false (Student/Parent viewing
// or quiz-taking) strips is_correct off every choice so a browser
// devtools poke at the page's own JSON/DOM can't leak the answer key.
// includeTeacherOnly (defaults to includeAnswerKey - i.e. the staff
// views): a real request: "mark them teacher only... only available to
// teachers, subs and admins. It won't be available for students or
// parents." Student/Parent views never get a teacher-only item at all.
async function contentItemsForAssignment(assignmentId, { includeAnswerKey = false, includeTeacherOnly = includeAnswerKey } = {}) {
  const items = await db
    .prepare(`SELECT * FROM lesson_content_items WHERE assignment_id = ?${includeTeacherOnly ? '' : ' AND teacher_only = false'} ORDER BY position, id`)
    .all(assignmentId);
  return Promise.all(
    items.map(async (item) => {
      const withAttachment = { ...item, attachmentUrl: lessonAttachmentUrl(item.attachment_url) };
      if (withAttachment.type !== 'quiz') return withAttachment;
      return { ...withAttachment, questions: await questionsForContentItem(item.id, { includeAnswerKey }) };
    })
  );
}

// pointsPossible: only ever set for the 'assignment_submission' type - a
// real request: "the lesson itself should not have points. Points can be
// attached to each assignment instead." (every other type passes
// undefined/null here, same as before).
// dueDate: a real request: "Due dates should be on the assignments, not
// on the lesson" - every content item (any type) can carry its own now,
// instead of only the parent lesson having one.
async function createContentItem({ assignmentId, type, title, videoUrl, body, fileUrl, description, attachmentUrl, attachmentName, pointsPossible, dueDate, teacherOnly }) {
  const { next_position: nextPosition } = await db
    .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM lesson_content_items WHERE assignment_id = ?')
    .get(assignmentId);
  const info = await db
    .prepare(
      'INSERT INTO lesson_content_items (assignment_id, type, position, title, video_url, body, file_url, description, attachment_url, attachment_name, points_possible, due_date, teacher_only) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(assignmentId, type, nextPosition, title || null, videoUrl || null, body || null, fileUrl || null, description || null, attachmentUrl || null, attachmentName || null, pointsPossible != null ? pointsPossible : null, dueDate || null, !!teacherOnly);
  return info.lastInsertRowid;
}

// A real bug report: "I have zero way of managing the quizzes or any
// other created assignments" - this function already existed but was
// never called from any route (routes/admin-class-schedule.js and
// routes/teacher-portal.js each imported it, unused), so a content
// item's own title/url/body/due date/points could never be changed once
// added - only deleted and recreated from scratch. attachmentUrl/
// attachmentName are passed through as whatever the caller already has
// (the existing stored one, or a freshly uploaded replacement) rather
// than cleared, since not every edit replaces the file.
async function updateContentItem(id, { title, videoUrl, body, fileUrl, description, attachmentUrl, attachmentName, pointsPossible, dueDate, teacherOnly }) {
  if (teacherOnly !== undefined) await db.prepare('UPDATE lesson_content_items SET teacher_only = ? WHERE id = ?').run(!!teacherOnly, id);
  await db
    .prepare(
      'UPDATE lesson_content_items SET title = ?, video_url = ?, body = ?, file_url = ?, description = ?, attachment_url = ?, attachment_name = ?, points_possible = ?, due_date = ? WHERE id = ?'
    )
    .run(
      title || null,
      videoUrl || null,
      body || null,
      fileUrl || null,
      description || null,
      attachmentUrl || null,
      attachmentName || null,
      pointsPossible != null ? pointsPossible : null,
      dueDate || null,
      id
    );
}

async function deleteContentItem(id) {
  await db.prepare('DELETE FROM lesson_content_items WHERE id = ?').run(id);
}

// --- Assignment Submission (a real request: "there should be a
// assignment submit option... the student will see an upload link") -
// distinct from the pre-existing 'assignment_upload' type, which is an
// admin/teacher posting materials TO students (read-only on the student
// side). This is the reverse: the student uploads their OWN file back,
// and a teacher/admin reviews it with points + a letter/percentage grade
// + feedback (a real clarification on what "grade" meant here). ---

async function getAssignmentSubmission(contentItemId, studentId) {
  return db.prepare('SELECT * FROM assignment_submissions WHERE content_item_id = ? AND student_id = ?').get(contentItemId, studentId);
}

// Re-uploading replaces the file and resets grading back to 'submitted'
// with every grade field cleared, so a teacher/admin reviewing the queue
// knows this one needs a fresh look rather than showing a stale grade
// against a file that's no longer what was graded.
// responseBody - the student's typed (rich-text, already sanitized)
// answer. A resubmission without a new file keeps the earlier file.
async function submitAssignment({ contentItemId, studentId, fileUrl, fileName, responseBody }) {
  await db
    .prepare(
      `INSERT INTO assignment_submissions (content_item_id, student_id, file_url, file_name, response_body, submitted_at, status, points_earned, grade_letter, feedback, graded_at)
       VALUES (?, ?, ?, ?, ?, now(), 'submitted', NULL, NULL, NULL, NULL)
       ON CONFLICT (content_item_id, student_id) DO UPDATE SET
         file_url = COALESCE(excluded.file_url, assignment_submissions.file_url),
         file_name = COALESCE(excluded.file_name, assignment_submissions.file_name),
         response_body = excluded.response_body, submitted_at = now(),
         status = 'submitted', points_earned = NULL, grade_letter = NULL, feedback = NULL, graded_at = NULL`
    )
    .run(contentItemId, studentId, fileUrl || null, fileName || null, responseBody || null);
}

// Every enrolled student for the content item's own class, left-joined to
// whatever submission (if any) already exists - same "one row per
// student even before they've done anything" shape gradebookForAssignment
// above uses for the whole-lesson gradebook.
async function submissionsForContentItem(contentItemId) {
  const contentItem = await getContentItem(contentItemId);
  if (!contentItem) return null;
  const assignment = await getAssignment(contentItem.assignment_id);
  if (!assignment) return null;
  const rawRows = (
    await db
      .prepare(
        `SELECT m.id AS student_id, m.name AS student_name, s.id AS submission_id, s.file_url, s.file_name, s.response_body, s.submitted_at, s.status, s.points_earned, s.grade_letter, s.feedback
         FROM class_enrollments ce
         JOIN members m ON m.id = ce.student_id
         LEFT JOIN assignment_submissions s ON s.content_item_id = ? AND s.student_id = m.id
         WHERE ce.class_id = ? AND m.active = 1`
      )
      .all(contentItemId, assignment.class_id)
  ).sort((a, b) => lastNameOf(a.student_name).localeCompare(lastNameOf(b.student_name), undefined, { sensitivity: 'base' }) || a.student_name.localeCompare(b.student_name, undefined, { sensitivity: 'base' }));
  // file_url in the DB is actually the storage KEY (same convention
  // lesson_content_items.attachment_url already uses) - resolved to a
  // real URL here the same way lessonAttachmentUrl() does for that column.
  const rows = rawRows.map((r) => ({ ...r, fileUrl: submissionFileUrl(r.file_url) }));
  return { contentItem, assignment, rows };
}

async function gradeAssignmentSubmission({ contentItemId, studentId, pointsEarned, gradeLetter, feedback }) {
  await db
    .prepare(
      `UPDATE assignment_submissions SET status = 'graded', points_earned = ?, grade_letter = ?, feedback = ?, graded_at = now()
       WHERE content_item_id = ? AND student_id = ?`
    )
    .run(pointsEarned != null ? pointsEarned : null, gradeLetter || null, feedback || null, contentItemId, studentId);
}

async function reorderContentItems(assignmentId, orderedIds) {
  for (let i = 0; i < orderedIds.length; i++) {
    await db.prepare('UPDATE lesson_content_items SET position = ? WHERE id = ? AND assignment_id = ?').run(i, orderedIds[i], assignmentId);
  }
}

// --- Quiz questions/choices (the 'quiz' content item type's own data) ---

async function questionsForContentItem(contentItemId, { includeAnswerKey = false } = {}) {
  const questions = await db.prepare('SELECT * FROM quiz_questions WHERE content_item_id = ? ORDER BY position, id').all(contentItemId);
  return Promise.all(
    questions.map(async (q) => {
      if (q.type !== 'multiple_choice') return { ...q, choices: [] };
      const choices = await db.prepare('SELECT * FROM quiz_choices WHERE question_id = ? ORDER BY position, id').all(q.id);
      return { ...q, choices: includeAnswerKey ? choices : choices.map(({ is_correct: _is_correct, ...c }) => c) };
    })
  );
}

// choices: array of { label, isCorrect } - only used for a multiple_choice
// question; a short_answer question gets none (see the migration's own
// comment: "a short_answer question has no rows here at all").
async function createQuizQuestion({ contentItemId, type, prompt, pointsPossible, choices }) {
  const { next_position: nextPosition } = await db
    .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM quiz_questions WHERE content_item_id = ?')
    .get(contentItemId);
  const info = await db
    .prepare('INSERT INTO quiz_questions (content_item_id, type, prompt, points_possible, position) VALUES (?, ?, ?, ?, ?)')
    .run(contentItemId, type, prompt, pointsPossible || 1, nextPosition);
  const questionId = info.lastInsertRowid;
  if (type === 'multiple_choice') {
    let position = 0;
    for (const choice of choices || []) {
      if (!choice.label || !choice.label.trim()) continue;
      await db
        .prepare('INSERT INTO quiz_choices (question_id, label, is_correct, position) VALUES (?, ?, ?, ?)')
        .run(questionId, choice.label.trim(), choice.isCorrect ? 1 : 0, position++);
    }
  }
  return questionId;
}

async function deleteQuizQuestion(id) {
  await db.prepare('DELETE FROM quiz_questions WHERE id = ?').run(id);
}

// --- Quiz attempts (student-only submission, per the confirmed access
// model: a parent can view a child's own attempt but never submit one). ---

async function getQuizAttempt(contentItemId, studentId) {
  return db.prepare('SELECT * FROM quiz_attempts WHERE content_item_id = ? AND student_id = ?').get(contentItemId, studentId);
}

// A real request: "Student and parent portal you can't click on class
// lessons to complete them." A quiz content item is "completed" by
// submitting it (quiz_attempts above) - a video/text/file item had no
// equivalent action at all, nothing to click. This is that same "Mark
// Complete" click for every other content type, recorded in its own
// table (lesson_item_completions) rather than quiz_attempts since there's
// no attempt/score data to go with it, just a timestamp.
async function getLessonItemCompletion(contentItemId, studentId) {
  return db.prepare('SELECT * FROM lesson_item_completions WHERE content_item_id = ? AND student_id = ?').get(contentItemId, studentId);
}

async function markLessonItemComplete(contentItemId, studentId) {
  await db
    .prepare(
      `INSERT INTO lesson_item_completions (content_item_id, student_id) VALUES (?, ?)
       ON CONFLICT (content_item_id, student_id) DO NOTHING`
    )
    .run(contentItemId, studentId);
}

// answers: array of { questionId, choiceId?, answerText? }. multiple_choice
// answers auto-score immediately against quiz_choices.is_correct;
// short_answer answers are stored with is_correct/points_earned left null
// until a teacher/admin reviews them (see scoreAnswer below). The whole
// attempt stays 'pending_review' as long as the quiz has ANY short_answer
// question (even one the student left blank) and flips to 'graded' the
// moment every one of them has been scored.
async function submitQuizAttempt({ contentItemId, studentId, answers }) {
  const questions = await db.prepare('SELECT * FROM quiz_questions WHERE content_item_id = ?').all(contentItemId);
  const questionsById = new Map(questions.map((q) => [q.id, q]));
  const pointsPossible = questions.reduce((sum, q) => sum + Number(q.points_possible), 0);
  const hasShortAnswer = questions.some((q) => q.type === 'short_answer');

  const info = await db
    .prepare(
      `INSERT INTO quiz_attempts (content_item_id, student_id, status, points_possible)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (content_item_id, student_id) DO UPDATE SET status = ?, points_possible = ?, submitted_at = now_text(), score_points = NULL, graded_at = NULL, graded_by_account_id = NULL
       RETURNING id`
    )
    .get(contentItemId, studentId, hasShortAnswer ? 'pending_review' : 'graded', pointsPossible, hasShortAnswer ? 'pending_review' : 'graded', pointsPossible);
  const attemptId = info.id;
  await db.prepare('DELETE FROM quiz_answers WHERE attempt_id = ?').run(attemptId);

  let scoreSoFar = 0;
  for (const answer of answers || []) {
    const question = questionsById.get(answer.questionId);
    if (!question) continue;
    if (question.type === 'multiple_choice') {
      const choice = answer.choiceId ? await db.prepare('SELECT * FROM quiz_choices WHERE id = ? AND question_id = ?').get(answer.choiceId, question.id) : null;
      const isCorrect = choice ? Number(choice.is_correct) === 1 : false;
      const pointsEarned = isCorrect ? Number(question.points_possible) : 0;
      scoreSoFar += pointsEarned;
      await db
        .prepare('INSERT INTO quiz_answers (attempt_id, question_id, choice_id, is_correct, points_earned) VALUES (?, ?, ?, ?, ?)')
        .run(attemptId, question.id, choice ? choice.id : null, isCorrect ? 1 : 0, pointsEarned);
    } else {
      await db
        .prepare('INSERT INTO quiz_answers (attempt_id, question_id, answer_text, is_correct, points_earned) VALUES (?, ?, ?, NULL, NULL)')
        .run(attemptId, question.id, (answer.answerText || '').trim() || null);
    }
  }

  if (!hasShortAnswer) {
    await db.prepare('UPDATE quiz_attempts SET score_points = ? WHERE id = ?').run(scoreSoFar, attemptId);
  }
  return getQuizAttempt(contentItemId, studentId);
}

// Every short_answer quiz_answers row still awaiting a teacher/admin's
// score, across every class (Co-op Admin) or scoped to one teacher's own
// classes (classIds passed in) - joined all the way out to the student's
// name and the class/lesson/quiz it belongs to so a review queue can
// render without N further lookups.
async function pendingReviewAnswers(classIds) {
  const placeholders = classIds ? classIds.map(() => '?').join(',') : null;
  const rows = await db
    .prepare(
      `SELECT qa.id AS answer_id, qa.attempt_id, qa.answer_text, qq.id AS question_id, qq.prompt, qq.points_possible,
              lci.id AS content_item_id, lci.title AS content_item_title,
              ca.id AS assignment_id, ca.title AS assignment_title, ca.class_id, ca.class_name,
              qat.student_id, m.name AS student_name, qat.submitted_at
       FROM quiz_answers qa
       JOIN quiz_questions qq ON qq.id = qa.question_id
       JOIN quiz_attempts qat ON qat.id = qa.attempt_id
       JOIN lesson_content_items lci ON lci.id = qat.content_item_id
       JOIN class_assignments ca ON ca.id = lci.assignment_id
       JOIN members m ON m.id = qat.student_id
       WHERE qq.type = 'short_answer' AND qa.is_correct IS NULL
       ${placeholders ? `AND ca.class_id IN (${placeholders})` : ''}
       ORDER BY qat.submitted_at`
    )
    .all(...(classIds || []));
  return rows;
}

// Scores one short_answer answer, then recomputes its whole attempt: once
// every short_answer answer in that attempt has a score, the attempt
// flips from 'pending_review' to 'graded' and its score_points becomes
// the sum of every answer's own points_earned (multiple_choice answers
// were already scored at submission).
async function scoreAnswer({ answerId, isCorrect, pointsEarned, gradedByAccountId }) {
  const answer = await db.prepare('SELECT * FROM quiz_answers WHERE id = ?').get(answerId);
  if (!answer) return;
  await db.prepare('UPDATE quiz_answers SET is_correct = ?, points_earned = ? WHERE id = ?').run(isCorrect ? 1 : 0, pointsEarned, answerId);

  const stillPending = await db.prepare('SELECT COUNT(*) AS n FROM quiz_answers WHERE attempt_id = ? AND is_correct IS NULL').get(answer.attempt_id);
  if (Number(stillPending.n) === 0) {
    const { total } = await db.prepare('SELECT COALESCE(SUM(points_earned), 0) AS total FROM quiz_answers WHERE attempt_id = ?').get(answer.attempt_id);
    await db
      .prepare("UPDATE quiz_attempts SET status = 'graded', score_points = ?, graded_at = now_text(), graded_by_account_id = ? WHERE id = ?")
      .run(total, gradedByAccountId, answer.attempt_id);
  }
}

// Every lesson in a class, its own content items (no answer key - see
// contentItemsForAssignment), and - for a quiz item - this one student's
// own attempt (or null), for the Student/Parent Portal's own Lessons tab.
// A lesson whose open_date is still in the future is included (so its
// due date etc. still shows) but flagged isOpen: false so the page can
// hide its content instead of a blank/confusing lesson row; a parent
// passes their child's own studentId and gets the exact same shape back
// - the only difference is which portal renders a "Take Quiz" link at
// all (never Parent Portal, per the confirmed student-only access model).
// includeUnapproved: only Co-op Teacher Portal's own views of a teacher's
// own class pass true - every student/parent caller gets approved lessons
// only (see the lesson_plan_approval migration), which also keeps a
// not-yet-approved lesson out of the sequencing gate below and makes
// isLessonLockedForStudent treat it as not found.
async function lessonsForStudentView(classId, studentId, { includeUnapproved = false } = {}) {
  const assignments = (await assignmentsForClass(classId)).filter((a) => includeUnapproved || a.approval_status === 'approved');
  const today = todayISO();
  const lessons = await Promise.all(
    assignments.map(async (a) => {
      // A real request: "add a close date to lesson details" - the
      // symmetric hard cutoff to open_date's own gate: once past
      // close_date, a lesson locks again exactly like one that hasn't
      // opened yet (isLessonLockedForStudent below reuses this same
      // isOpen for the content-item routes' own "no bypassing via a
      // direct URL" check too). isClosed is tracked separately from
      // isOpen so a closed-but-never-finished lesson doesn't also
      // permanently block every later lesson in the sequencing gate
      // below - there's no way for the student to still complete it, so
      // (unlike one that just hasn't opened yet) it's treated the same
      // as a no-content lesson there: satisfied, not blocking.
      const isPastClose = !!(a.close_date && a.close_date < today);
      const isOpen = (!a.open_date || a.open_date <= today) && !isPastClose;
      const contentItems = isOpen ? await contentItemsForAssignment(a.id, { includeAnswerKey: false }) : [];
      // A real request: "Due dates should be on the assignments, not on
      // the lesson" - each content item ("assignment" in the Parent/
      // Student portal's own wording) carries its own due_date now, not
      // just the parent lesson. "Marking complete on an assignment...
      // Each lesson should be a bar... shows number of assignments. As
      // you mark assignments complete the lesson bar shows 1/5" - a quiz
      // counts done once attempted (its own existing semantics - see
      // lessons-view.ejs's own quiz branch), an Assignment Submission
      // counts done once the student has uploaded a file (that upload IS
      // the completion action for this type), everything else via the
      // pre-existing Mark Complete click.
      const withAttempts = await Promise.all(
        contentItems.map(async (item) => {
          const dueDateLabel = item.due_date ? formatDateLabel(item.due_date) : null;
          if (item.type === 'quiz') {
            const attempt = await getQuizAttempt(item.id, studentId);
            return { ...item, dueDateLabel, attempt: attempt || null, completed: !!attempt };
          }
          // A real request: students can also hand in work for an
          // "Assignment Upload" item (type a response or upload a file).
          if (item.type === 'assignment_submission' || item.type === 'assignment_upload') {
            const submission = await getAssignmentSubmission(item.id, studentId);
            const completion = item.type === 'assignment_upload' && !submission ? await getLessonItemCompletion(item.id, studentId) : null;
            return { ...item, dueDateLabel, submission: submission ? { ...submission, fileUrl: submissionFileUrl(submission.file_url) } : null, completed: !!submission || !!completion };
          }
          const completion = await getLessonItemCompletion(item.id, studentId);
          return { ...item, dueDateLabel, completed: !!completion };
        })
      );
      const completedCount = withAttempts.filter((item) => item.completed).length;
      return { ...a, isOpen, isPastClose, contentItems: withAttempts, completedCount, totalCount: withAttempts.length };
    })
  );
  // A real request: "If no dates are added, it still won't let you go to
  // the next lesson until the first one is complete" - lessons must be
  // worked in order regardless of whether open_date gating alone would
  // already separate them. A lesson with no content (totalCount === 0,
  // including one that isn't open yet) can't be "completed" by the
  // student, so it's treated as satisfied for this purpose rather than
  // permanently blocking every lesson after it. Skipped entirely in the
  // generic/no-student review mode (studentId null - Parent Portal's own
  // ?viewer=parent-<id> staff mode, which isn't tracking any one
  // student's progress to sequence against) so that read-only view keeps
  // showing every lesson's content, same as before this feature existed.
  if (!studentId) return lessons.map((lesson) => ({ ...lesson, locked: false }));
  let previousComplete = true;
  return lessons.map((lesson) => {
    const locked = !lesson.isOpen || !previousComplete;
    previousComplete = lesson.isPastClose || (lesson.isOpen && (lesson.totalCount === 0 || lesson.completedCount === lesson.totalCount));
    return { ...lesson, locked };
  });
}

// Whether a lesson is currently off-limits to a given student - the same
// combined open_date + "previous lesson complete" gate lessonsForStudentView
// computes for the Lessons tab, reused by the content-item routes below so
// a student/parent can't bypass "complete lessons in order" by just
// visiting a content item's URL directly once it's no longer the one at
// the front of the line.
async function isLessonLockedForStudent(classId, studentId, assignmentId) {
  const lessons = await lessonsForStudentView(classId, studentId);
  const lesson = lessons.find((l) => l.id === assignmentId);
  return !lesson || lesson.locked;
}

// A real request: "Parent/student clicks on an assignment, on the
// assignment page there should be a next button with arrow to go to the
// next assignment." `lessons` is the same lessonsForStudentView() result
// the calling route already has in hand (every open, unlocked lesson's
// own contentItems, in lesson order then each lesson's own drag-reordered
// position) - flattened into one continuous sequence so "next" carries
// on into the next lesson once the current one's items run out, same as
// working through a course front to back. A locked lesson contributes no
// items at all (lessonsForStudentView already leaves contentItems empty
// for one that isn't open), so this naturally stops offering "next" right
// at the edge of what's actually reachable, never a dead link into
// something still locked.
function nextContentItemAfter(lessons, currentItemId) {
  const flattened = lessons.flatMap((lesson) => lesson.contentItems);
  const index = flattened.findIndex((item) => item.id === currentItemId);
  if (index === -1 || index === flattened.length - 1) return null;
  const next = flattened[index + 1];
  return { id: next.id, type: next.type, title: next.title };
}

// A real request: "On lesson list show percentage of how many people in
// the class completed the assignments." A quiz content item counts as
// complete once the student has a quiz_attempts row; every other content
// type (video/text/file/assignment_upload) now has its own "Mark
// Complete" click (lesson_item_completions - see the real request this
// answers: "you can't click on class lessons to complete them", nothing
// was clickable for those types before). A lesson counts as complete for
// one student once EVERY content item in it - quiz or not - is done.
// Returns { [assignmentId]: percent|null } - null for a lesson with no
// content items at all, or a class with no enrolled students, rather
// than a misleading 0%/100%.
async function completionStatsForAssignments(classId) {
  const enrolled = await db
    .prepare(
      `SELECT ce.student_id FROM class_enrollments ce JOIN members m ON m.id = ce.student_id WHERE ce.class_id = ? AND m.active = 1`
    )
    .all(classId);
  const studentIds = enrolled.map((r) => r.student_id);
  const assignments = await assignmentsForClass(classId);
  const stats = {};
  for (const a of assignments) {
    if (studentIds.length === 0) {
      stats[a.id] = null;
      continue;
    }
    // Teacher-only items are never shown to students, so they never count
    // toward a student's progress either.
    const items = await db.prepare('SELECT id, type FROM lesson_content_items WHERE assignment_id = ? AND teacher_only = false').all(a.id);
    if (items.length === 0) {
      stats[a.id] = null;
      continue;
    }
    const quizIds = items.filter((i) => i.type === 'quiz').map((i) => i.id);
    const otherIds = items.filter((i) => i.type !== 'quiz').map((i) => i.id);
    let completedCount = 0;
    for (const studentId of studentIds) {
      let doneCount = 0;
      if (quizIds.length) {
        const { c } = await db
          .prepare(`SELECT COUNT(*) AS c FROM quiz_attempts WHERE student_id = ? AND content_item_id IN (${quizIds.map(() => '?').join(',')})`)
          .get(studentId, ...quizIds);
        doneCount += Number(c);
      }
      if (otherIds.length) {
        const { c } = await db
          .prepare(
            `SELECT COUNT(*) AS c FROM lesson_item_completions WHERE student_id = ? AND content_item_id IN (${otherIds.map(() => '?').join(',')})`
          )
          .get(studentId, ...otherIds);
        doneCount += Number(c);
      }
      if (doneCount === items.length) completedCount++;
    }
    stats[a.id] = Math.round((completedCount / studentIds.length) * 100);
  }
  return stats;
}

module.exports = {
  exampleTranscript,
  lessonApprovalStatusByClass,
  TRANSCRIPT_COURSE_LEVELS,
  TRANSCRIPT_GRADE_LEVELS,
  transcriptDetailsFor,
  saveTranscriptDetails,
  assignmentsForClass,
  getAssignment,
  createAssignment,
  APPROVAL_STATUS_LABELS,
  APPROVAL_QUEUE_FILTERS,
  normalizeApprovalStatus,
  submitAssignmentForApproval,
  reviewAssignment,
  approvalEventsForAssignment,
  lessonsForApprovalQueue,
  pendingApprovalCount,
  updateAssignment,
  deleteAssignment,
  reorderAssignments,
  gradebookForAssignment,
  saveGrade,
  assignmentsForStudent,
  assignmentsForStudentInClass,
  diplomaForStudent,
  allDiplomas,
  issueDiploma,
  DIPLOMA_TEMPLATES,
  transcriptForStudent,
  allTranscriptEntries,
  addTranscriptEntry,
  generateTranscriptsForEndedClasses,
  TRANSCRIPT_GRADE_LETTERS,
  transcriptBuilderForStudent,
  createTranscriptEntry,
  getTranscriptEntry,
  updateTranscriptEntry,
  deleteTranscriptEntry,
  coopClassesForStudentAndSemester,
  transcriptBuilderDataForStudent,
  getContentItem,
  contentItemsForAssignment,
  getStudentVisibleContentItem,
  createContentItem,
  updateContentItem,
  deleteContentItem,
  getAssignmentSubmission,
  submitAssignment,
  submissionsForContentItem,
  saveSubmissionFile,
  submissionFileUrl,
  submissionFileBuffer,
  submissionBucketForKey,
  submissionForFileKey,
  existingSubmissionFileKey,
  gradeAssignmentSubmission,
  reorderContentItems,
  lessonAttachmentUrl,
  saveLessonAttachment,
  completionStatsForAssignments,
  questionsForContentItem,
  createQuizQuestion,
  deleteQuizQuestion,
  getQuizAttempt,
  submitQuizAttempt,
  getLessonItemCompletion,
  markLessonItemComplete,
  pendingReviewAnswers,
  scoreAnswer,
  lessonsForStudentView,
  isLessonLockedForStudent,
  nextContentItemAfter,
};
