// Sections - a real request: group members into named sections (e.g.
// "Teen Co-op", "Homeschool Group A") independent of Family, so Events
// and Classes can each optionally restrict who can see/register for
// them to specific sections (see supabase/migrations/
// 20260826010000_sections.sql). Sibling router at /main-admin/sections,
// gated by manage_sections - same "native to Main Admin" pattern as
// routes/main-admin-members.js and routes/main-admin-announcements.js.
const express = require('express');
const router = express.Router();
const db = require('../db');
const { addFamilySections, removeFamilySection, applySectionClassSemesterRules, applySectionGradeAgeRules, syncSectionTeacherAccess } = require('../utils/sections');
const { listSemesters, listClassSchedules, CLASS_DAYS, CLASS_DAY_LABELS_FULL, GRADE_LEVELS, AGE_OPTIONS } = require('../utils/classSchedule');

// A real request: a default section every new member joins, grade/age
// auto-add, and Co-op Teacher Portal access for the section's parents.
function ruleFieldsFrom(body) {
  const grades = [].concat(body.autoGradeLevels || []).filter((g) => GRADE_LEVELS.includes(g));
  const ages = [].concat(body.autoAges || []).filter((a) => AGE_OPTIONS.includes(String(a))).map(String);
  const teacherGrids = [...new Set([].concat(body.autoTeacherScheduleIds || []).map((v) => parseInt(v, 10)).filter((n) => Number.isInteger(n) && n > 0))];
  return { isDefault: body.isDefault === '1', grades, ages, teacherGrids, teacher: body.grantsTeacherPortal === '1' };
}

// Saves a section's rule fields, keeps only one default section, and
// applies every rule right away.
async function saveSectionRules(id, body) {
  const f = ruleFieldsFrom(body);
  if (f.isDefault) await db.prepare('UPDATE sections SET is_default = false WHERE id != ?').run(id);
  await db
    .prepare('UPDATE sections SET is_default = ?, auto_grade_levels = ?, auto_ages = ?, auto_teacher_schedule_ids = ?, grants_teacher_portal = ? WHERE id = ?')
    .run(f.isDefault, f.grades, f.ages, f.teacherGrids, f.teacher, id);
  await applySectionClassSemesterRules(id);
  await applySectionGradeAgeRules();
  await syncSectionTeacherAccess();
}

// The "auto-add families registered for classes on" schedule grid
// multi-select (a real request: "should show the semester and days like
// the schedule grid drop downs") - none checked means off.
function autoGridIdsFrom(body) {
  return [...new Set([].concat(body.autoClassScheduleIds || []).map((v) => parseInt(v, 10)).filter((n) => Number.isInteger(n) && n > 0))];
}

// Every non-archived semester's days, labeled "Wednesday (Spring 2027)",
// newest semester first, days in calendar order.
async function gridOptions() {
  const semesters = await listSemesters();
  const order = Object.fromEntries(CLASS_DAYS.map((d, i) => [d, i]));
  const grids = (await listClassSchedules()).filter((cs) => semesters.some((s) => s.id === cs.semester_id));
  return semesters.flatMap((s) =>
    grids
      .filter((cs) => cs.semester_id === s.id)
      .sort((a, b) => (order[a.day_of_week] ?? 99) - (order[b.day_of_week] ?? 99))
      .map((cs) => ({ value: cs.id, label: `${CLASS_DAY_LABELS_FULL[cs.day_of_week] || cs.day_of_week} (${s.title})` }))
  );
}
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { activeMemberOptions, byLastName } = require('../utils/members');

router.use(requirePortalAuth, requirePortal('main_admin'), requirePortalPermission('manage_sections'));

async function sectionsWithCounts() {
  return db
    .prepare(
      // A real request: "Sections count shows family count and counts the
      // number of families only." Active members only; a member with no
      // family counts as their own.
      `SELECT s.*, COUNT(DISTINCT COALESCE('f' || m.family_id, 'm' || m.id)) AS "familyCount"
       FROM sections s
       LEFT JOIN member_sections ms ON ms.section_id = s.id
       LEFT JOIN members m ON m.id = ms.member_id AND m.active = 1
       GROUP BY s.id ORDER BY LOWER(s.name)`
    )
    .all();
}

router.get('/', async (req, res) => {
  res.render('main-admin-sections', {
    title: 'Sections',
    sections: await sectionsWithCounts(),
    gridOptions: await gridOptions(),
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

router.post('/new', async (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return res.redirect('/main-admin/sections?error=' + encodeURIComponent('Section name is required.'));
  const exists = await db.prepare('SELECT 1 FROM sections WHERE LOWER(name) = LOWER(?)').get(name);
  if (exists) return res.redirect('/main-admin/sections?error=' + encodeURIComponent(`"${name}" already exists.`));
  const created = await db
    .prepare('INSERT INTO sections (name, description, auto_class_schedule_ids) VALUES (?, ?, ?) RETURNING id')
    .get(name, (req.body.description || '').trim() || null, autoGridIdsFrom(req.body));
  await saveSectionRules(created.id, req.body);
  res.redirect('/main-admin/sections?notice=' + encodeURIComponent(`"${name}" created.`));
});

router.post('/:id/edit', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const name = (req.body.name || '').trim();
  if (!name) return res.redirect('/main-admin/sections?error=' + encodeURIComponent('Section name is required.'));
  const clash = await db.prepare('SELECT 1 FROM sections WHERE LOWER(name) = LOWER(?) AND id != ?').get(name, id);
  if (clash) return res.redirect('/main-admin/sections?error=' + encodeURIComponent(`"${name}" already exists.`));
  await db.prepare('UPDATE sections SET name = ?, description = ?, auto_class_schedule_ids = ? WHERE id = ?').run(name, (req.body.description || '').trim() || null, autoGridIdsFrom(req.body), id);
  await saveSectionRules(id, req.body);
  res.redirect(`/main-admin/sections/${id}?notice=` + encodeURIComponent('Section updated.'));
});

router.post('/:id/delete', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const section = await db.prepare('SELECT * FROM sections WHERE id = ?').get(id);
  await db.prepare('DELETE FROM sections WHERE id = ?').run(id);
  await syncSectionTeacherAccess();
  res.redirect('/main-admin/sections?notice=' + encodeURIComponent(section ? `Deleted "${section.name}".` : 'Section deleted.'));
});

router.get('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const section = await db.prepare('SELECT * FROM sections WHERE id = ?').get(id);
  if (!section) return res.status(404).send('Not found');

  const members = (
    await db
      .prepare(`SELECT m.* FROM members m JOIN member_sections ms ON ms.member_id = m.id WHERE ms.section_id = ? AND m.active = 1`)
      .all(id)
  ).sort(byLastName);
  const memberIds = new Set(members.map((m) => m.id));
  // A real request: "The member list for each section should be organized
  // alphabetically by the primary parent last name. Students and other
  // parents become a dropdown from each family." One row per family,
  // headed by its primary parent (or first parent, or first member).
  const familyGroups = new Map();
  for (const m of members) {
    const key = m.family_id != null ? `f${m.family_id}` : `m${m.id}`;
    if (!familyGroups.has(key)) familyGroups.set(key, []);
    familyGroups.get(key).push(m);
  }
  const typeOrder = { parent: 0, admin: 0, student: 2 };
  const families = [...familyGroups.values()]
    .map((list) => {
      // "Even if someone is listed as admin they should still be listed as
      // the first in sections if they are the primary."
      const isAdult = (m) => m.member_type === 'parent' || m.member_type === 'admin';
      const head = list.find((m) => m.is_primary_parent && isAdult(m)) || list.find(isAdult) || list[0];
      const others = list.filter((m) => m !== head).sort((a, b) => (typeOrder[a.member_type] ?? 3) - (typeOrder[b.member_type] ?? 3) || byLastName(a, b));
      return { head, others };
    })
    .sort((a, b) => byLastName(a.head, b.head));
  const available = (await activeMemberOptions()).filter((m) => !memberIds.has(m.id));

  res.render('main-admin-section-detail', {
    title: section.name,
    section,
    gridOptions: await gridOptions(),
    gradeLevels: GRADE_LEVELS,
    ageOptions: AGE_OPTIONS,
    members,
    families,
    available,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
});

router.post('/:id/members/add', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const memberId = parseInt(req.body.memberId, 10);
  // Sections are per family (a real request) - the member's whole
  // family joins.
  if (memberId) await addFamilySections(memberId, [id]);
  await syncSectionTeacherAccess();
  res.redirect(`/main-admin/sections/${id}`);
});

router.post('/:id/members/:memberId/remove', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await removeFamilySection(parseInt(req.params.memberId, 10), id);
  await syncSectionTeacherAccess();
  res.redirect(`/main-admin/sections/${id}`);
});

module.exports = router;
