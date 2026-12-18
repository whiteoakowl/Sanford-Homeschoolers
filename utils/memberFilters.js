// The Filter popup on both Members pages (Main Admin and Co-op Admin) - a
// real request: "Child grade and age should be dropdown menus to choose
// multiple like other pages. Add dropdown for multiple choice again with
// parent, primary parent, student, teacher and admin. Include choose a
// family dropdown. Include choosing a member dropdown. Add dropdown to
// choose the semester they are signed up for."
// Each dropdown with several boxes checked matches ANY of them; separate
// dropdowns combine (a member must match every dropdown that's set).
const db = require('../db');
const { GRADE_LEVELS } = require('./classSchedule');
const { teacherMemberIds, assistantMemberIds } = require('./members');

const MEMBER_TYPE_OPTIONS = [
  { value: 'parent', label: 'Parent' },
  { value: 'primary_parent', label: 'Primary Parent' },
  { value: 'student', label: 'Student' },
  { value: 'teacher', label: 'Teacher' },
  { value: 'assistant', label: 'Class Assistant' },
  { value: 'admin', label: 'Admin' },
];
const TYPE_VALUES = MEMBER_TYPE_OPTIONS.map((o) => o.value);
const CHILD_AGE_OPTIONS = Array.from({ length: 19 }, (_, a) => ({ value: String(a), label: String(a) }));

const list = (v) => [].concat(v == null ? [] : v).map((x) => String(x).trim()).filter(Boolean);

// Reads the filter from a query string. The older single ?type= and
// ?role= links keep working.
function parseMemberFilters(query) {
  const q = query || {};
  const types = [...new Set([...list(q.types), ...list(q.type), ...list(q.role)].filter((t) => TYPE_VALUES.includes(t)))];
  return {
    types,
    grades: list(q.grades).filter((g) => GRADE_LEVELS.includes(g)),
    ages: list(q.ages).map((a) => parseInt(a, 10)).filter((a) => Number.isInteger(a) && a >= 0 && a <= 120),
    familyId: parseInt(q.family, 10) || null,
    memberId: parseInt(q.memberId, 10) || null,
    semesterId: parseInt(q.signedUpSemesterId, 10) || null,
  };
}

// Members signed up for a semester: students enrolled in one of its
// classes, everyone in those students' families, and its teachers and
// class assistants.
async function signedUpMemberIds(semesterId) {
  const rows = await db
    .prepare(
      `SELECT ce.student_id AS id, m.family_id AS "familyId" FROM class_enrollments ce
       JOIN classes c ON c.id = ce.class_id JOIN members m ON m.id = ce.student_id
       WHERE c.semester_id = ?`
    )
    .all(semesterId);
  const ids = new Set(rows.map((r) => r.id));
  const familyIds = [...new Set(rows.map((r) => r.familyId).filter(Boolean))];
  for (const fid of familyIds) {
    for (const r of await db.prepare('SELECT id FROM members WHERE family_id = ?').all(fid)) ids.add(r.id);
  }
  for (const r of await db.prepare('SELECT DISTINCT cs.member_id AS id FROM class_staff cs JOIN classes c ON c.id = cs.class_id WHERE c.semester_id = ?').all(semesterId)) ids.add(r.id);
  return ids;
}

// members: rows with member_type, is_primary_parent, grade_level, family_id
// and age (already worked out from the birthday). staffSemesterId: which
// semester's teachers/assistants count (null = any).
async function applyMemberFilters(members, filters, { staffSemesterId = null } = {}) {
  let out = members;
  const f = filters;
  if (f.types.length) {
    const semesterForStaff = f.semesterId || staffSemesterId;
    const teachers = f.types.includes('teacher') ? await teacherMemberIds(semesterForStaff) : new Set();
    const assistants = f.types.includes('assistant') ? await assistantMemberIds(semesterForStaff) : new Set();
    out = out.filter((m) =>
      f.types.some((t) => {
        if (t === 'parent') return m.member_type === 'parent' || m.member_type === 'admin';
        if (t === 'primary_parent') return m.member_type !== 'student' && Number(m.is_primary_parent) === 1;
        if (t === 'student') return m.member_type === 'student';
        if (t === 'admin') return m.member_type === 'admin';
        if (t === 'teacher') return teachers.has(m.id);
        if (t === 'assistant') return assistants.has(m.id);
        return false;
      })
    );
  }
  if (f.grades.length) out = out.filter((m) => f.grades.includes(m.grade_level));
  if (f.ages.length) out = out.filter((m) => m.age != null && f.ages.includes(Number(m.age)));
  if (f.familyId) out = out.filter((m) => m.family_id === f.familyId);
  if (f.memberId) out = out.filter((m) => m.id === f.memberId);
  if (f.semesterId) {
    const ids = await signedUpMemberIds(f.semesterId);
    out = out.filter((m) => ids.has(m.id));
  }
  return out;
}

// Query-string pieces for links that keep the filter (pagination etc.).
function memberFilterQuery(f) {
  const parts = [];
  f.types.forEach((t) => parts.push(`types=${encodeURIComponent(t)}`));
  f.grades.forEach((g) => parts.push(`grades=${encodeURIComponent(g)}`));
  f.ages.forEach((a) => parts.push(`ages=${a}`));
  if (f.familyId) parts.push(`family=${f.familyId}`);
  if (f.memberId) parts.push(`memberId=${f.memberId}`);
  if (f.semesterId) parts.push(`signedUpSemesterId=${f.semesterId}`);
  return parts.join('&');
}

// Short words for the Filter button, e.g. "Filter: Student, 2 Grades".
function memberFilterLabelParts(f, { families = [], members = [], semesters = [] } = {}) {
  const parts = [];
  if (f.types.length === 1) parts.push(MEMBER_TYPE_OPTIONS.find((o) => o.value === f.types[0]).label);
  else if (f.types.length > 1) parts.push(`${f.types.length} Types`);
  if (f.grades.length === 1) parts.push(f.grades[0]);
  else if (f.grades.length > 1) parts.push(`${f.grades.length} Grades`);
  if (f.ages.length === 1) parts.push(`Age ${f.ages[0]}`);
  else if (f.ages.length > 1) parts.push(`${f.ages.length} Ages`);
  const fam = families.find((x) => x.id === f.familyId);
  if (fam) parts.push(`${fam.name} Family`);
  const mem = members.find((x) => x.id === f.memberId);
  if (mem) parts.push(mem.name);
  const sem = semesters.find((x) => x.id === f.semesterId);
  if (sem) parts.push(sem.title);
  return parts;
}

module.exports = { MEMBER_TYPE_OPTIONS, CHILD_AGE_OPTIONS, GRADE_OPTIONS: GRADE_LEVELS.map((g) => ({ value: g, label: g })), parseMemberFilters, applyMemberFilters, memberFilterQuery, memberFilterLabelParts, signedUpMemberIds };
