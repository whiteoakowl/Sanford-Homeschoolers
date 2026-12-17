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
const { listSemesters, GRADE_LEVELS, AGE_OPTIONS } = require('../utils/classSchedule');

// A real request: a default section every new member joins, grade/age
// auto-add, and Co-op Teacher Portal access for the section's parents.
function ruleFieldsFrom(body) {
  const grades = [].concat(body.autoGradeLevels || []).filter((g) => GRADE_LEVELS.includes(g));
  const ages = [].concat(body.autoAges || []).filter((a) => AGE_OPTIONS.includes(String(a))).map(String);
  return { isDefault: body.isDefault === '1', grades, ages, teacher: body.grantsTeacherPortal === '1' };
}

// Saves a section's rule fields, keeps only one default section, and
// applies every rule right away.
async function saveSectionRules(id, body) {
  const f = ruleFieldsFrom(body);
  if (f.isDefault) await db.prepare('UPDATE sections SET is_default = false WHERE id != ?').run(id);
  await db
    .prepare('UPDATE sections SET is_default = ?, auto_grade_levels = ?, auto_ages = ?, grants_teacher_portal = ? WHERE id = ?')
    .run(f.isDefault, f.grades, f.ages, f.teacher, id);
  await applySectionClassSemesterRules(id);
  await applySectionGradeAgeRules();
  await syncSectionTeacherAccess();
}

// The "auto-add families registered for classes in" semester dropdown -
// blank/invalid means off.
function autoSemesterFrom(body) {
  const n = parseInt(body.autoClassSemesterId, 10);
  return Number.isNaN(n) ? null : n;
}
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { activeMemberOptions, byLastName } = require('../utils/members');

router.use(requirePortalAuth, requirePortal('main_admin'), requirePortalPermission('manage_sections'));

async function sectionsWithCounts() {
  return db
    .prepare(
      `SELECT s.*, COUNT(ms.member_id) AS "memberCount"
       FROM sections s LEFT JOIN member_sections ms ON ms.section_id = s.id
       GROUP BY s.id ORDER BY LOWER(s.name)`
    )
    .all();
}

router.get('/', async (req, res) => {
  res.render('main-admin-sections', {
    title: 'Sections',
    sections: await sectionsWithCounts(),
    semesters: await listSemesters(),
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
    .prepare('INSERT INTO sections (name, description, auto_class_semester_id) VALUES (?, ?, ?) RETURNING id')
    .get(name, (req.body.description || '').trim() || null, autoSemesterFrom(req.body));
  await saveSectionRules(created.id, req.body);
  res.redirect('/main-admin/sections?notice=' + encodeURIComponent(`"${name}" created.`));
});

router.post('/:id/edit', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const name = (req.body.name || '').trim();
  if (!name) return res.redirect('/main-admin/sections?error=' + encodeURIComponent('Section name is required.'));
  const clash = await db.prepare('SELECT 1 FROM sections WHERE LOWER(name) = LOWER(?) AND id != ?').get(name, id);
  if (clash) return res.redirect('/main-admin/sections?error=' + encodeURIComponent(`"${name}" already exists.`));
  await db.prepare('UPDATE sections SET name = ?, description = ?, auto_class_semester_id = ? WHERE id = ?').run(name, (req.body.description || '').trim() || null, autoSemesterFrom(req.body), id);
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
  const available = (await activeMemberOptions()).filter((m) => !memberIds.has(m.id));

  res.render('main-admin-section-detail', {
    title: section.name,
    section,
    semesters: await listSemesters({ includeArchived: true }),
    gradeLevels: GRADE_LEVELS,
    ageOptions: AGE_OPTIONS,
    members,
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
