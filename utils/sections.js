// Shared "is this member allowed into this section-restricted thing"
// checks - reused by Parent/Student/Co-op Teacher Portal class registration
// (class_sections), member/public Events (event_sections), and Chat
// category visibility (forum_category_sections). A class/event/category
// with NO rows in its own join table is unrestricted (open to everyone) -
// that's the "empty means unrestricted" convention every one of those
// migrations documents on its own join table, checked here once instead
// of every call site re-deriving it.
const db = require('../db');

async function sectionIdsForMember(memberId) {
  const rows = await db.prepare('SELECT section_id FROM member_sections WHERE member_id = ?').all(memberId);
  return new Set(rows.map((r) => r.section_id));
}

// `joinTable` is 'class_sections', 'event_sections', or
// 'forum_category_sections' - all three share the exact same
// (thing_id, section_id) shape, just a different first column name, so
// this one function covers any of them.
async function restrictedSectionIds(joinTable, idColumn, thingId) {
  const rows = await db.prepare(`SELECT section_id FROM ${joinTable} WHERE ${idColumn} = ?`).all(thingId);
  return rows.map((r) => r.section_id);
}

async function classSectionIds(classId) {
  return restrictedSectionIds('class_sections', 'class_id', classId);
}

// Batch version of classSectionIds for the Student/Parent "Register for a
// Class" list (routes/student-portal.js) - that page used to call
// classSectionIds once per open class in a loop, a real N+1 (one query
// per class shown, on a page members hit often during registration
// windows). One IN (...) query instead, same shape as utils/
// adminPositions.js's own adminPositionTitlesForMembers. Returns
// { [classId]: [sectionId, ...] }; a class with no restriction rows is
// simply absent from the result (memberSatisfiesRestriction already
// treats "no entry"/undefined the same as an empty array - unrestricted).
async function classSectionIdsForClasses(classIds) {
  if (classIds.length === 0) return {};
  const placeholders = classIds.map(() => '?').join(',');
  const rows = await db.prepare(`SELECT class_id AS "classId", section_id AS "sectionId" FROM class_sections WHERE class_id IN (${placeholders})`).all(...classIds);
  const byClass = {};
  for (const row of rows) {
    if (!byClass[row.classId]) byClass[row.classId] = [];
    byClass[row.classId].push(row.sectionId);
  }
  return byClass;
}

async function eventSectionIds(eventId) {
  return restrictedSectionIds('event_sections', 'event_id', eventId);
}

async function forumCategorySectionIds(categoryId) {
  return restrictedSectionIds('forum_category_sections', 'category_id', categoryId);
}

// True if `memberSectionIds` (a Set, from sectionIdsForMember) satisfies
// `restrictionIds` (an array, from classSectionIds/eventSectionIds) -
// unrestricted (empty array) always passes; otherwise the member needs
// to hold at least one of the listed sections.
function memberSatisfiesRestriction(memberSectionIds, restrictionIds) {
  if (!restrictionIds || restrictionIds.length === 0) return true;
  return restrictionIds.some((id) => memberSectionIds.has(id));
}

// A real request: "Each member row currently shows what roster the family
// is on. It should just show what sections that family is assigned to."
// Sections are assigned per family (see setFamilySections) - for each of
// `members` (rows with id/family_id), the names of every section anyone
// in that member's family is in, sorted. A member with no family stands
// alone. { [memberId]: ['Section A', ...] }
async function familySectionNamesForMembers(members) {
  const result = {};
  members.forEach((m) => { result[m.id] = []; });
  if (members.length === 0) return result;
  const familyIds = [...new Set(members.map((m) => m.family_id).filter((id) => id != null))];
  const loneIds = members.filter((m) => m.family_id == null).map((m) => m.id);
  const clauses = [];
  const params = [];
  if (familyIds.length) { clauses.push(`m.family_id IN (${familyIds.map(() => '?').join(',')})`); params.push(...familyIds); }
  if (loneIds.length) { clauses.push(`m.id IN (${loneIds.map(() => '?').join(',')})`); params.push(...loneIds); }
  const rows = await db
    .prepare(
      `SELECT DISTINCT m.id AS "memberId", m.family_id AS "familyId", s.name AS "name"
       FROM member_sections ms JOIN members m ON m.id = ms.member_id JOIN sections s ON s.id = ms.section_id
       WHERE ${clauses.join(' OR ')}`
    )
    .all(...params);
  const byKey = {};
  rows.forEach((r) => {
    const key = r.familyId != null ? 'f' + r.familyId : 'm' + r.memberId;
    (byKey[key] = byKey[key] || new Set()).add(r.name);
  });
  members.forEach((m) => {
    const key = m.family_id != null ? 'f' + m.family_id : 'm' + m.id;
    result[m.id] = [...(byKey[key] || [])].sort((a, b) => a.localeCompare(b));
  });
  return result;
}

// Sections belong to a whole family (a real request: "The sections should
// be per family not per member") - every member of memberId's family
// (or just them, with no family) gets exactly `sectionIds`.
async function familyMemberIds(memberId) {
  const me = await db.prepare('SELECT id, family_id FROM members WHERE id = ?').get(memberId);
  if (!me) return [];
  if (me.family_id == null) return [me.id];
  return (await db.prepare('SELECT id FROM members WHERE family_id = ?').all(me.family_id)).map((r) => r.id);
}

async function setFamilySections(memberId, sectionIds) {
  const ids = await familyMemberIds(memberId);
  await db.withTransaction(async (tx) => {
    for (const id of ids) {
      await tx.prepare('DELETE FROM member_sections WHERE member_id = ?').run(id);
      for (const sectionId of sectionIds) {
        await tx.prepare('INSERT INTO member_sections (member_id, section_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, sectionId);
      }
    }
  });
}

// Adds (never removes) sections for memberId's whole family.
async function addFamilySections(memberId, sectionIds) {
  for (const id of await familyMemberIds(memberId)) {
    for (const sectionId of sectionIds) {
      await db.prepare('INSERT INTO member_sections (member_id, section_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, sectionId);
    }
  }
}

// Removes one section from memberId's whole family.
async function removeFamilySection(memberId, sectionId) {
  for (const id of await familyMemberIds(memberId)) {
    await db.prepare('DELETE FROM member_sections WHERE member_id = ? AND section_id = ?').run(id, sectionId);
  }
}

// A real request: "Be able to have members automatically added to a
// section if they register for a class that semester, should be drop
// down to choose which semester its pulling from." For each section with
// schedule grids chosen (sections.auto_class_schedule_ids - a semester's days), every family with
// anyone enrolled in, teaching or assisting a class in that semester is
// added - the whole family, since sections are per family. Only ever
// adds: someone an admin added by hand, or who later withdraws, is never
// taken out here. Runs when the setting is saved and whenever class
// enrollment or staffing changes (utils/classSchedule.js
// syncDayMemberRosters). sectionId limits it to one section.
async function applySectionClassSemesterRules(sectionId) {
  try {
    await db
      .prepare(
        `INSERT INTO member_sections (member_id, section_id)
         SELECT DISTINCT fm.id, s.id
         FROM sections s
         JOIN class_schedules cs ON cs.id = ANY(s.auto_class_schedule_ids)
         JOIN classes c ON c.day = cs.day_of_week AND c.semester_id = cs.semester_id AND c.archived_at IS NULL
         JOIN (SELECT class_id, student_id AS member_id FROM class_enrollments
               UNION SELECT class_id, member_id FROM class_staff) reg ON reg.class_id = c.id
         JOIN members rm ON rm.id = reg.member_id
         JOIN members fm ON fm.id = rm.id OR (rm.family_id IS NOT NULL AND fm.family_id = rm.family_id)
         WHERE cardinality(s.auto_class_schedule_ids) > 0 ${sectionId ? 'AND s.id = ?' : ''}
         ON CONFLICT DO NOTHING`
      )
      .run(...(sectionId ? [sectionId] : []));
    // Parents registered to TEACH a class on a section's teacher-portal
    // days join it too (with their family) - see syncSectionTeacherAccess.
    await db
      .prepare(
        `INSERT INTO member_sections (member_id, section_id)
         SELECT DISTINCT fm.id, s.id
         FROM sections s
         JOIN class_schedules cs ON cs.id = ANY(s.auto_teacher_schedule_ids)
         JOIN classes c ON c.day = cs.day_of_week AND c.semester_id = cs.semester_id AND c.archived_at IS NULL
         JOIN class_staff st ON st.class_id = c.id AND st.role = 'teacher'
         JOIN members rm ON rm.id = st.member_id AND rm.member_type = 'parent'
         JOIN members fm ON fm.id = rm.id OR (rm.family_id IS NOT NULL AND fm.family_id = rm.family_id)
         WHERE cardinality(s.auto_teacher_schedule_ids) > 0 ${sectionId ? 'AND s.id = ?' : ''}
         ON CONFLICT DO NOTHING`
      )
      .run(...(sectionId ? [sectionId] : []));
  } catch (err) {
    console.error('applySectionClassSemesterRules failed:', err.message);
  }
}

// A real request: "Member sections individual settings. Be able to choose
// grade levels... As well as ages. The grades and or ages selected, those
// parents will be added automatically to those sections." The rule itself
// is SQL (supabase/migrations/20261231610000_section_auto_rules.sql
// apply_section_grade_age_rules - also run by a trigger whenever a
// member is added or their grade/birthday/family changes); this runs it
// for everyone, e.g. when a section's grades/ages are saved and daily
// (ages change on birthdays).
async function applySectionGradeAgeRules() {
  try {
    await db.prepare('SELECT public.apply_section_grade_age_rules(NULL)').get();
  } catch (err) {
    console.error('applySectionGradeAgeRules failed:', err.message);
  }
}

// A real request: "Sections add another setting, automatically add
// member to teacher portal if registered to teach a class that semester.
// Take off the check box for give access to teacher portal." (Replacing
// the earlier per-section checkbox.) Every active PARENT registered to
// teach a class (class_staff role 'teacher') on one of a section's
// teacher-portal days (sections.auto_teacher_schedule_ids, e.g.
// "Wednesday (Spring 2027)") gets the Co-op Teacher Portal role on their
// own login - never a student ("A parent who is a teacher... shouldn't
// give that student access to the teacher portal too"). A grant made
// here is remembered in section_teacher_grants, so a parent who stops
// teaching there loses it again - a teacher login an admin gave by hand
// is never taken away. memberId limits it to one member (e.g. at login).
async function syncSectionTeacherAccess({ memberId = null } = {}) {
  try {
    const role = await db.prepare("SELECT id FROM roles WHERE key = 'teacher'").get();
    if (!role) return;
    const filter = memberId ? ' AND m.id = ?' : '';
    const args = memberId ? [memberId] : [];
    const desired = await db
      .prepare(
        `SELECT DISTINCT m.id AS member_id, ma.id AS account_id
         FROM sections s
         JOIN class_schedules cs ON cs.id = ANY(s.auto_teacher_schedule_ids)
         JOIN classes c ON c.day = cs.day_of_week AND c.semester_id = cs.semester_id AND c.archived_at IS NULL
         JOIN class_staff st ON st.class_id = c.id AND st.role = 'teacher'
         JOIN members m ON m.id = st.member_id AND m.member_type = 'parent' AND m.active = 1
         JOIN member_accounts ma ON ma.member_id = m.id
         WHERE cardinality(s.auto_teacher_schedule_ids) > 0${filter}`
      )
      .all(...args);
    const want = new Set(desired.map((r) => r.member_id));
    for (const r of desired) {
      const added = await db
        .prepare('INSERT INTO member_account_roles (member_account_id, role_id) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING member_account_id')
        .get(r.account_id, role.id);
      if (added) await db.prepare('INSERT INTO section_teacher_grants (member_id) VALUES (?) ON CONFLICT DO NOTHING').run(r.member_id);
    }
    const grants = await db.prepare(`SELECT g.member_id FROM section_teacher_grants g${memberId ? ' WHERE g.member_id = ?' : ''}`).all(...args);
    for (const g of grants) {
      if (want.has(g.member_id)) continue;
      const account = await db.prepare('SELECT id FROM member_accounts WHERE member_id = ?').get(g.member_id);
      if (account) await db.prepare('DELETE FROM member_account_roles WHERE member_account_id = ? AND role_id = ?').run(account.id, role.id);
      await db.prepare('DELETE FROM section_teacher_grants WHERE member_id = ?').run(g.member_id);
    }
  } catch (err) {
    console.error('syncSectionTeacherAccess failed:', err.message);
  }
}

module.exports = {
  applySectionGradeAgeRules,
  syncSectionTeacherAccess,
  applySectionClassSemesterRules,
  familySectionNamesForMembers,
  familyMemberIds,
  setFamilySections,
  addFamilySections,
  removeFamilySection,
  sectionIdsForMember, classSectionIds, classSectionIdsForClasses, eventSectionIds, forumCategorySectionIds, memberSatisfiesRestriction };
