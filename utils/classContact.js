// Class roster Email/Text columns, shared by the Teacher Portal class page
// (routes/teacher-portal.js) and Co-op Admin's class page Attendance tab
// (routes/admin-class-schedule.js): find an enrolled student, their
// parents, and the parent accounts to message for a set of students.
const db = require('../db');

async function enrolledStudent(classId, studentId) {
  return db
    .prepare(
      `SELECT m.* FROM class_enrollments ce JOIN members m ON m.id = ce.student_id
       WHERE ce.class_id = ? AND ce.student_id = ? AND m.active = 1`
    )
    .get(classId, studentId);
}

async function parentsOfStudent(student) {
  if (!student || !student.family_id) return [];
  return db
    .prepare(
      `SELECT m.id, m.name, m.phone, COALESCE(NULLIF(TRIM(m.email), ''), ma.email) AS email, ma.id AS "accountId", ma.status AS "accountStatus"
       FROM members m LEFT JOIN member_accounts ma ON ma.member_id = m.id
       WHERE m.family_id = ? AND m.member_type IN ('parent', 'admin') AND m.active = 1
       ORDER BY m.is_primary_parent DESC, m.name`
    )
    .all(student.family_id);
}

// Active parent portal accounts for the picked students (only students
// enrolled in this class count).
async function parentAccountIdsFor(classId, studentIds) {
  const accountIds = new Set();
  for (const id of studentIds) {
    const student = await enrolledStudent(classId, id);
    if (!student) continue;
    for (const p of await parentsOfStudent(student)) {
      if (p.accountId && p.accountStatus === 'active') accountIds.add(p.accountId);
    }
  }
  return [...accountIds];
}

async function enrolledStudentIds(classId) {
  return (await db.prepare('SELECT student_id FROM class_enrollments WHERE class_id = ?').all(classId)).map((r) => r.student_id);
}

module.exports = { enrolledStudent, parentsOfStudent, parentAccountIdsFor, enrolledStudentIds };
