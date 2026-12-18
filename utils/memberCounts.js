// Member counts shown on Main Admin's Homepage and its Members page (a
// real request: "Member count should be on member page as well. Make
// sure it's truly updated - it's showing 137 families and there are 134
// families"). One place for both pages, so they always agree.
//
// Families counts only families with at least one active member - the
// families table also keeps empty ones (everyone moved to another family,
// archived or deleted), which are not real families anymore.
const db = require('../db');
const { getActiveKioskSemesterId } = require('./kioskSettings');
const { NOT_IN_ARCHIVED_SEMESTER_SQL } = require('./classSchedule');

async function memberCounts() {
  // A real request: "Member count on all admin portals only count teachers
  // for the default semester set in co-op admin portal" - Settings >
  // Semesters' current default (same setting as Settings > Kiosk). With
  // none set, teachers on any class in a semester that isn't archived.
  const defaultSemesterId = await getActiveKioskSemesterId();
  const teacherSql = defaultSemesterId
    ? `SELECT COUNT(DISTINCT cs.member_id) AS c FROM class_staff cs JOIN members m ON m.id = cs.member_id JOIN classes c ON c.id = cs.class_id
       WHERE cs.role = 'teacher' AND m.active = 1 AND c.archived_at IS NULL AND c.semester_id = ?`
    : `SELECT COUNT(DISTINCT cs.member_id) AS c FROM class_staff cs JOIN members m ON m.id = cs.member_id JOIN classes c ON c.id = cs.class_id
       WHERE cs.role = 'teacher' AND m.active = 1 AND ${NOT_IN_ARCHIVED_SEMESTER_SQL}`;
  const [families, parents, students, teachers, admins] = await Promise.all([
    db.prepare('SELECT COUNT(DISTINCT family_id) AS c FROM members WHERE active = 1 AND family_id IS NOT NULL').get(),
    db.prepare("SELECT COUNT(*) AS c FROM members WHERE active = 1 AND member_type IN ('parent', 'admin')").get(),
    db.prepare("SELECT COUNT(*) AS c FROM members WHERE active = 1 AND member_type = 'student'").get(),
    // Members staffed as a teacher on a class this semester, each counted once.
    db.prepare(teacherSql).get(...(defaultSemesterId ? [defaultSemesterId] : [])),
    // Members holding an Admin Position (Settings > Admins).
    db.prepare('SELECT COUNT(DISTINCT map.member_id) AS c FROM member_admin_positions map JOIN members m ON m.id = map.member_id WHERE m.active = 1').get(),
  ]);
  return {
    familyCount: Number(families.c),
    parentCount: Number(parents.c),
    studentCount: Number(students.c),
    teacherCount: Number(teachers.c),
    adminCount: Number(admins.c),
  };
}

module.exports = { memberCounts };
