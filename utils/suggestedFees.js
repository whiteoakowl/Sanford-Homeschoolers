// A real request: "Teacher is creating lesson plans they can also add a
// suggested per student fee that is submitted for approval." A class's
// suggested fee is saved as a draft from the teacher's Lesson Plan page,
// sent along with the lessons on Submit for Admin Approval (like
// substitute plans), and decided with the lesson it was sent with.
// Approving it becomes the class's per-student fee.
const db = require('../db');

async function saveSuggestedFee(classId, { cents, note }) {
  if (cents == null) {
    await db
      .prepare("UPDATE classes SET suggested_fee_cents = NULL, suggested_fee_note = NULL, suggested_fee_status = NULL, suggested_fee_review_note = NULL WHERE id = ? AND COALESCE(suggested_fee_status, '') <> 'pending'")
      .run(classId);
    return;
  }
  await db
    .prepare("UPDATE classes SET suggested_fee_cents = ?, suggested_fee_note = ?, suggested_fee_status = 'draft' WHERE id = ? AND COALESCE(suggested_fee_status, '') <> 'pending'")
    .run(cents, note || null, classId);
}

async function hasUnsubmittedSuggestedFee(classId) {
  const row = await db.prepare("SELECT 1 AS x FROM classes WHERE id = ? AND suggested_fee_status IN ('draft', 'rejected') AND suggested_fee_cents IS NOT NULL").get(classId);
  return !!row;
}

async function submitSuggestedFee(classId, assignmentId, accountId) {
  const info = await db
    .prepare(
      "UPDATE classes SET suggested_fee_status = 'pending', suggested_fee_submitted_with_assignment_id = ?, suggested_fee_submitted_by_account_id = ?, suggested_fee_review_note = NULL WHERE id = ? AND suggested_fee_status IN ('draft', 'rejected') AND suggested_fee_cents IS NOT NULL"
    )
    .run(assignmentId, accountId, classId);
  return Number(info.changes) > 0;
}

// The class whose fee suggestion was sent with this lesson (any status).
async function suggestedFeeSubmittedWith(assignmentId) {
  return (
    (await db
      .prepare('SELECT id, class_name, price_cents, price_per, suggested_fee_cents, suggested_fee_note, suggested_fee_status, suggested_fee_review_note, suggested_fee_submitted_by_account_id FROM classes WHERE suggested_fee_submitted_with_assignment_id = ?')
      .get(assignmentId)) || null
  );
}

// Decided together with the lesson it was sent with. Approving sets the
// class's per-student fee. Returns the class row when it changed.
async function reviewSuggestedFeeWith(assignmentId, { approve, note }) {
  const cls = await db.prepare("SELECT * FROM classes WHERE suggested_fee_submitted_with_assignment_id = ? AND suggested_fee_status = 'pending'").get(assignmentId);
  if (!cls) return null;
  if (approve) {
    await db
      .prepare("UPDATE classes SET suggested_fee_status = 'approved', suggested_fee_review_note = NULL, price_cents = suggested_fee_cents WHERE id = ?")
      .run(cls.id);
  } else {
    await db.prepare("UPDATE classes SET suggested_fee_status = 'rejected', suggested_fee_review_note = ? WHERE id = ?").run(note || null, cls.id);
  }
  return cls;
}

module.exports = { saveSuggestedFee, hasUnsubmittedSuggestedFee, submitSuggestedFee, suggestedFeeSubmittedWith, reviewSuggestedFeeWith };
