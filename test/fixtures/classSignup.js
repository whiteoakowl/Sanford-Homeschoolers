// Member Schedules lists only families teaching, assisting or with a
// student in a class (utils/memberScheduleCards.js participatingMembers).
// Puts a test member in a class not tied to any semester (so it counts
// for every semester): a student is enrolled, an adult assists.
async function signUpForClass(db, memberId) {
  const { member_type: type } = await db.prepare('SELECT member_type FROM members WHERE id = ?').get(memberId);
  const classId = (
    await db.prepare("INSERT INTO classes (day, hour_position, class_name) VALUES ('monday', 1, ?)").run(`Signup Class ${memberId}`)
  ).lastInsertRowid;
  if (type === 'student') await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(classId, memberId);
  else await db.prepare("INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, 'assistant')").run(classId, memberId);
  return classId;
}

module.exports = { signUpForClass };
