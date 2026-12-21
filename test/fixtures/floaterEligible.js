// The floater rule (utils/classSchedule.js mayFloat): a parent floats an
// hour only when their family has a student in a class that hour. Gives
// a test parent that: a family (if they have none) and a student in it
// enrolled in a class at each given hour of the day. Plain inserts, so
// nothing re-syncs until the test does. Returns { familyId, studentId }.
async function makeFloaterEligible(db, { parentId, day, positions, semesterId = null }) {
  let { family_id: familyId } = await db.prepare('SELECT family_id FROM members WHERE id = ?').get(parentId);
  if (!familyId) {
    familyId = (await db.prepare('INSERT INTO families (name) VALUES (?)').run(`Floater Test Family ${parentId}`)).lastInsertRowid;
    await db.prepare('UPDATE members SET family_id = ? WHERE id = ?').run(familyId, parentId);
  }
  const studentId = (
    await db
      .prepare("INSERT INTO members (name, barcode, member_type, family_id) VALUES ('Floater Test Student', ?, 'student', ?)")
      .run(`floater-student-${parentId}-${day}-${Date.now()}-${Math.random()}`, familyId)
  ).lastInsertRowid;
  for (const position of positions) {
    const classId = (
      await db
        .prepare('INSERT INTO classes (day, hour_position, class_name, semester_id) VALUES (?, ?, ?, ?)')
        .run(day, position, `Floater Test Class ${position}`, semesterId)
    ).lastInsertRowid;
    await db.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?)').run(classId, studentId);
  }
  return { familyId, studentId };
}

module.exports = { makeFloaterEligible };
