// Main Admin's Custom Forms builder (Community & Commerce track, item
// 7) - mounted at /main-admin/forms (server.js), gated the same way
// every other Track B admin section is. One generic system: field
// types, assignments, submissions, and export all live here rather than
// a one-off table per form (the handoff's own explicit instruction).
//
// Jotform-style builder upgrade (a real request: "Main admin portal,
// forms tab. Should have full editing features and view just like
// jotform. Exactly.") adds: pages/sections with drag-reorder, a fuller
// field-type palette with full per-field editing (placeholder, default
// value, conditional "only show when" logic, which page it's on) and
// drag-reorder within a page, per-form theme (color + button style),
// and a sortable/filterable submissions list. See utils/customForms.js
// for the schema/logic this renders.
const express = require('express');
const router = express.Router();
const multer = require('../utils/stagedMulter');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { toCsvRow, sendCsv } = require('../utils/spreadsheet');
const customForms = require('../utils/customForms');
const supportRequests = require('../utils/supportRequests');
const auditLog = require('../utils/auditLog');
const { byLastName } = require('../utils/members');
const { paginate, parsePage, parsePageSize, DEFAULT_PAGE_SIZE } = require('../utils/pagination');
const { imageFileFilter } = require('../utils/uploads');
const { createStorageClient, uploadFile, deleteFile, generateKey } = require('../utils/storage');

router.use(requirePortalAuth, requirePortal('main_admin'), requirePortalPermission('manage_forms'));

// The Image field type's own decorative picture - same local-disk-or-
// Supabase-Storage upload shape as routes/admin-website.js's own
// saveBlockImageIfProvided (Public Homepage's image blocks).
const FORM_IMAGE_DIR = path.join(__dirname, '..', 'public', 'uploads', 'custom-forms');
if (!createStorageClient() && !fs.existsSync(FORM_IMAGE_DIR)) {
  try {
    fs.mkdirSync(FORM_IMAGE_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${FORM_IMAGE_DIR}:`, err.message);
  }
}
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES }, fileFilter: imageFileFilter });
function uploadFieldImage(req, res, next) {
  imageUpload.single('image')(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.redirect(`/main-admin/forms/${req.params.id}/builder?error=` + encodeURIComponent(`That image is too large - images are limited to ${MAX_IMAGE_BYTES / (1024 * 1024)}MB.`));
    }
    next(err);
  });
}
// Returns the existing key unchanged when no new file was chosen (same
// shape as routes/admin-website.js's own saveBlockImageIfProvided) -
// utils/customForms.js's updateField only ever overwrites image_path
// when this is actually called with a file, via its own data.imagePath
// !== undefined check below.
async function saveFieldImageIfProvided(file, existingKey) {
  if (!file) return existingKey;
  const client = createStorageClient();
  let key;
  if (client) {
    key = await uploadFile(client, customForms.CUSTOM_FORM_IMAGES_BUCKET, file.buffer, file.originalname, file.mimetype);
  } else {
    key = generateKey(file.originalname);
    fs.writeFileSync(path.join(FORM_IMAGE_DIR, key), file.buffer);
  }
  if (existingKey) {
    if (client) await deleteFile(client, customForms.CUSTOM_FORM_IMAGES_BUCKET, existingKey);
    else {
      const oldPath = path.join(FORM_IMAGE_DIR, existingKey);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
  }
  return key;
}

router.get('/', async (req, res) => {
  const forms = await customForms.listForms();
  res.render('admin-custom-forms-list', {
    title: 'Custom Forms',
    forms,
    notice: req.query.notice || null,
    // Each row's Share icon copies the form's own direct /forms/:id
    // link (the member-facing fill-out page, still gated by
    // requirePortalAuth there - this is just "the link to paste in an
    // email/text", not a public URL) - same req.protocol/req.get('host')
    // convention as memberLink/eventLink/publicOrigin elsewhere
    // (routes/main-admin-volunteers.js, routes/admin-events.js,
    // routes/main-admin-documents.js).
    baseUrl: `${req.protocol}://${req.get('host')}`,
  });
});

router.post('/', async (req, res) => {
  const title = (req.body.title || '').trim();
  if (!title) return res.redirect('/main-admin/forms?notice=' + encodeURIComponent('Title is required.'));
  const id = await customForms.createForm(title, req.portalAccount.id);
  res.redirect(`/main-admin/forms/${id}/builder`);
});

async function loadBuilder(req, res) {
  const form = await customForms.getForm(req.params.id);
  if (!form) return res.status(404).render('404', { title: 'Not Found' });
  const pages = await customForms.pagesWithFields(form.id);
  // Every field in the form, flattened, for the "depends on" dropdown a
  // conditional-logic rule picks its controlling field from - a rule can
  // point at a field on any other page, not just its own.
  const allFields = pages.flatMap((p) => p.fields);
  for (const page of pages) {
    for (const field of page.fields) {
      field.conditionalLogicParsed = customForms.parseConditionalLogic(field.conditional_logic);
      field.matrixColumnsParsed = customForms.parseMatrixColumns(field.matrix_columns);
    }
    page.conditionalLogicParsed = customForms.parseConditionalLogic(page.conditional_logic);
  }
  const assignments = await customForms.assignmentsForForm(form.id);
  const roles = await db.prepare('SELECT id, key, label FROM roles ORDER BY label').all();
  const members = (await db.prepare('SELECT id, name FROM members WHERE active = 1').all()).sort(byLastName);
  res.render('admin-custom-forms-builder', {
    title: form.title,
    form,
    pages,
    allFields,
    assignments,
    roles,
    members,
    fieldTypes: customForms.FIELD_TYPES,
    choiceTypes: [...customForms.CHOICE_TYPES],
    displayOnlyTypes: [...customForms.DISPLAY_ONLY_TYPES],
    conditionOperators: customForms.CONDITION_OPERATORS,
    themeButtonStyles: customForms.THEME_BUTTON_STYLES,
    themePresets: customForms.THEME_PRESETS,
    themeCategories: customForms.THEME_CATEGORIES,
    formStyles: customForms.FORM_STYLES,
    titleFonts: customForms.TITLE_FONTS,
    fieldWidths: customForms.FIELD_WIDTHS,
    fieldStyles: customForms.FIELD_STYLES,
    theme: customForms.themeView(form),
    selectedFieldId: allFields.some((f) => String(f.id) === String(req.query.field)) ? Number(req.query.field) : null,
    saved: req.query.saved === '1',
    ratingMax: customForms.RATING_MAX,
    spinnerRange: customForms.SPINNER_RANGE,
    customFormImageUrl: customForms.customFormImageUrl,
    // A real request: "Make each form have tabs called details,
    // submissions, settings... Move assigned to and draft/publish under
    // the settings tab." Same server-rendered ?tab= convention this
    // app's other per-record sub-tabs already use (e.g. Member
    // Profile's own ?tab=schedule) - a real page, not a client-side
    // toggle, so Settings' own Save/Publish/Assign actions are plain
    // form POSTs that redirect right back to the tab they came from
    // (see the routes below, each redirect already appends ?tab=... to
    // its own notice/error query string - only loadBuilder's own
    // GET needs to read it).
    // Build (default) / Design / Settings; Submissions is its own page.
    activeTab: form.system_key === 'membership_application' ? (req.query.tab === 'design' ? 'design' : 'details') : form.system_key ? 'details' : ['design', 'settings'].includes(req.query.tab) ? req.query.tab : 'details',
    // Main Admin > Members > Membership Form (utils/
    // membershipApplicationForm.js): Build, Design and Submissions, but
    // never published/assigned/deleted by hand.
    isMembershipForm: form.system_key === 'membership_application',
    // A Main Admin > Support type's own backing form (custom_forms.
    // system_key) - the view swaps its back link to that Support page
    // and drops the Submissions/Settings tabs, since its answers land in
    // the Support log and it's never published/assigned/deleted by hand.
    supportType: form.system_key ? supportRequests.typeBySystemKey(form.system_key) : null,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
}
router.get('/:id/builder', loadBuilder);

// Saves whichever form-level settings were sent: the Design tab (theme,
// colors, background, style, fonts, subtitle), the title pencil, or the
// old full Settings & Theme set. returnTab sends you back where you were.
router.post('/:id', async (req, res) => {
  const b = req.body;
  const returnTab = ['details', 'design', 'settings'].includes(b.returnTab) ? b.returnTab : 'settings';
  const tabQuery = returnTab === 'details' ? '' : `tab=${returnTab}&`;
  if (b.title !== undefined && !String(b.title).trim()) {
    return res.redirect(`/main-admin/forms/${req.params.id}/builder?${tabQuery}error=` + encodeURIComponent('Title is required.'));
  }
  const data = {};
  if (b.title !== undefined) data.title = String(b.title).trim();
  if (b.description !== undefined) data.description = String(b.description).trim();
  if (b.subtitle !== undefined) data.subtitle = String(b.subtitle).trim();
  for (const key of ['themePrimaryColor', 'themeButtonStyle', 'themePreset', 'formStyle', 'titleFont', 'backgroundColor']) {
    if (b[key] !== undefined) data[key] = b[key];
  }
  // Checkbox: only meaningful when the Design form (which always sends
  // designForm=1) was the one submitted.
  if (b.designForm) data.showThemeArt = !!b.showThemeArt;
  await customForms.updateForm(req.params.id, data);
  res.redirect(`/main-admin/forms/${req.params.id}/builder?${tabQuery}saved=1&notice=` + encodeURIComponent('Saved.'));
});

// Preview: the real fill-out page, themed exactly as members will see
// it, with Submit turned off.
router.get('/:id/preview', async (req, res) => {
  const form = await customForms.getForm(req.params.id);
  if (!form) return res.status(404).render('404', { title: 'Not Found' });
  const pages = await customForms.pagesWithFields(form.id);
  for (const page of pages) {
    page.conditionalLogicParsed = customForms.parseConditionalLogic(page.conditional_logic);
    for (const field of page.fields) {
      field.conditionalLogicParsed = customForms.parseConditionalLogic(field.conditional_logic);
      field.matrixColumnsParsed = customForms.parseMatrixColumns(field.matrix_columns);
    }
  }
  res.render('custom-forms-fill', {
    title: `Preview - ${form.title}`,
    form,
    pages,
    preview: true,
    ratingMax: customForms.RATING_MAX,
    spinnerRange: customForms.SPINNER_RANGE,
    displayOnlyTypes: [...customForms.DISPLAY_ONLY_TYPES],
    themePreset: customForms.themePresetByKey(form.theme_preset),
    theme: customForms.themeView(form),
    customFormImageUrl: customForms.customFormImageUrl,
    family: [{ id: 0, name: 'Family member' }],
    error: null,
  });
});

router.post('/:id/status', async (req, res) => {
  const existing = await customForms.getForm(req.params.id);
  if (existing && existing.system_key) return res.redirect(`/main-admin/forms/${existing.id}/builder`);
  const status = req.body.status;
  if (!['draft', 'published', 'closed'].includes(status)) return res.redirect(`/main-admin/forms/${req.params.id}/builder?tab=settings`);
  await customForms.setFormStatus(req.params.id, status);
  // The editor's top bar (Publish / More) sends returnTab so you stay on
  // the tab you were on.
  const tabQuery = req.body.returnTab === 'details' ? '' : `tab=${['design', 'settings'].includes(req.body.returnTab) ? req.body.returnTab : 'settings'}&`;
  res.redirect(`/main-admin/forms/${req.params.id}/builder?${tabQuery}notice=` + encodeURIComponent(`Marked ${status}.`));
});

router.post('/:id/delete', async (req, res) => {
  const form = await customForms.getForm(req.params.id);
  if (form && form.system_key) return res.redirect(`/main-admin/forms/${form.id}/builder`);
  await customForms.deleteForm(req.params.id);
  await auditLog.record(req.portalAccount.id, 'form_deleted', 'custom_form', req.params.id, form?.title);
  res.redirect('/main-admin/forms?notice=' + encodeURIComponent('Form deleted.'));
});

// --- Pages / Sections ---

router.post('/:id/pages', async (req, res) => {
  await customForms.addPage(req.params.id, {
    title: req.body.title,
    description: req.body.description,
    conditionalLogic: customForms.conditionalLogicFromBody(req.body),
  });
  res.redirect(`/main-admin/forms/${req.params.id}/builder?notice=` + encodeURIComponent('Page added.'));
});

router.post('/:id/pages/:pageId/update', async (req, res) => {
  await customForms.updatePage(req.params.pageId, {
    title: req.body.title,
    description: req.body.description,
    conditionalLogic: customForms.conditionalLogicFromBody(req.body),
  });
  res.redirect(`/main-admin/forms/${req.params.id}/builder?notice=` + encodeURIComponent('Page saved.'));
});

router.post('/:id/pages/:pageId/delete', async (req, res) => {
  const deleted = await customForms.deletePage(req.params.pageId, req.params.id);
  const notice = deleted ? 'Page removed; its fields moved to the remaining page.' : "A form must have at least one page - add another page before removing this one.";
  res.redirect(`/main-admin/forms/${req.params.id}/builder?notice=` + encodeURIComponent(notice));
});

// Drag-reorder, AJAX - same shape (and literally the same client script,
// public/js/homepage-block-reorder.js) as the Public Homepage builder's
// own block/menu-item reordering: only ever the final on-screen order is
// sent, a failed save is a silent no-op.
router.post('/:id/pages/reorder', express.json(), async (req, res) => {
  const pageIds = [].concat(req.body.blockIds || []).map((v) => parseInt(v, 10)).filter(Boolean);
  await customForms.reorderPages(req.params.id, pageIds);
  res.json({ ok: true });
});

function parseOptionLabels(raw) {
  return (raw || '').split('\n').map((l) => l.trim()).filter(Boolean);
}

function fieldDataFromBody(body) {
  return {
    helpText: (body.helpText || '').trim(),
    placeholder: (body.placeholder || '').trim(),
    defaultValue: (body.defaultValue || '').trim(),
    isRequired: !!body.isRequired,
    pageId: body.pageId,
    conditionalLogic: customForms.conditionalLogicFromBody(body),
    matrixColumns: (body.matrixColumns || '').trim(),
    fieldWidth: body.fieldWidth,
    fieldStyle: body.fieldStyle,
    textColor: body.textColor,
    bgColor: body.bgColor,
  };
}

// Adding from the editor's "Add a Field" palette sends only a type (and
// page) - the label starts as the type's own name and the new field opens
// selected in Field Properties, ready to rename.
router.post('/:id/fields', uploadFieldImage, async (req, res) => {
  const fieldType = req.body.fieldType;
  const typeDef = customForms.FIELD_TYPES.find((f) => f.key === fieldType);
  const label = (req.body.label || '').trim() || (typeDef ? typeDef.label : '');
  if (!label || !typeDef) {
    return res.redirect(`/main-admin/forms/${req.params.id}/builder?error=` + encodeURIComponent('Label and a valid element type are required.'));
  }
  let optionLabels = parseOptionLabels(req.body.options);
  if (!optionLabels.length && (customForms.CHOICE_TYPES.has(fieldType) || fieldType === 'input_table')) optionLabels = ['Option 1', 'Option 2', 'Option 3'];
  const data = { fieldType, label, ...fieldDataFromBody(req.body) };
  if (fieldType === 'input_table' && !data.matrixColumns) data.matrixColumns = 'Column 1\nColumn 2';
  data.imagePath = fieldType === 'image' ? await saveFieldImageIfProvided(req.file, null) : null;
  const newId = await customForms.addField(req.params.id, data, optionLabels);
  res.redirect(`/main-admin/forms/${req.params.id}/builder?field=${newId}&notice=` + encodeURIComponent('Element added.'));
});

router.post('/:id/fields/:fieldId/update', uploadFieldImage, async (req, res) => {
  const label = (req.body.label || '').trim();
  if (!label) return res.redirect(`/main-admin/forms/${req.params.id}/builder?field=${req.params.fieldId}&error=` + encodeURIComponent('Label is required.'));
  const existing = await customForms.getField(req.params.fieldId);
  let imagePath;
  if (existing && existing.field_type === 'image' && req.file) {
    // A duplicated Image field shares its picture with the original -
    // only remove the old file once nothing else points at it.
    const shared = existing.image_path && (await db.prepare('SELECT COUNT(*) AS n FROM custom_form_fields WHERE image_path = ? AND id <> ?').get(existing.image_path, existing.id));
    imagePath = await saveFieldImageIfProvided(req.file, shared && Number(shared.n) > 0 ? null : existing.image_path);
  }
  await customForms.updateField(req.params.fieldId, { label, imagePath, ...fieldDataFromBody(req.body) }, parseOptionLabels(req.body.options));
  res.redirect(`/main-admin/forms/${req.params.id}/builder?field=${req.params.fieldId}&saved=1&notice=` + encodeURIComponent('Element updated.'));
});

router.post('/:id/fields/:fieldId/duplicate', async (req, res) => {
  const field = await customForms.getField(req.params.fieldId);
  if (!field || String(field.form_id) !== String(req.params.id)) return res.redirect(`/main-admin/forms/${req.params.id}/builder`);
  const newId = await customForms.duplicateField(field.id);
  res.redirect(`/main-admin/forms/${req.params.id}/builder?field=${newId}&notice=` + encodeURIComponent('Element duplicated.'));
});

router.post('/:id/fields/:fieldId/delete', async (req, res) => {
  await customForms.deleteField(req.params.fieldId);
  res.redirect(`/main-admin/forms/${req.params.id}/builder?notice=` + encodeURIComponent('Element removed.'));
});

// Drag-reorder within one page - the dragged container's own
// data-reorder-url carries both the form id (the route) and the page id
// (the body), so fields never jump between pages just by being dragged.
router.post('/:id/fields/reorder', express.json(), async (req, res) => {
  const fieldIds = [].concat(req.body.blockIds || []).map((v) => parseInt(v, 10)).filter(Boolean);
  const pageId = parseInt(req.body.pageId, 10);
  await customForms.reorderFields(req.params.id, pageId, fieldIds);
  res.json({ ok: true });
});

router.post('/:id/assignments', async (req, res) => {
  if (req.body.memberId) await customForms.assignToMember(req.params.id, req.body.memberId);
  else if (req.body.roleId) await customForms.assignToRole(req.params.id, req.body.roleId);
  else return res.redirect(`/main-admin/forms/${req.params.id}/builder?tab=settings&error=` + encodeURIComponent('Choose a person or a role.'));
  res.redirect(`/main-admin/forms/${req.params.id}/builder?tab=settings&notice=` + encodeURIComponent('Assigned.'));
});

router.post('/:id/assignments/:assignmentId/delete', async (req, res) => {
  await customForms.deleteAssignment(req.params.assignmentId);
  res.redirect(`/main-admin/forms/${req.params.id}/builder?tab=settings&notice=` + encodeURIComponent('Assignment removed.'));
});

router.get('/:id/submissions', async (req, res) => {
  const form = await customForms.getForm(req.params.id);
  if (!form) return res.status(404).render('404', { title: 'Not Found' });
  const sort = req.query.sort === 'member' ? 'member' : 'submitted_at';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  const q = (req.query.q || '').trim();
  // Grows every time someone submits that form - paginated in-memory
  // the same way as every other ongoing list/log (utils/pagination.js),
  // on top of the sort/filter custom_forms applies in SQL first.
  const allSubmissions = await customForms.submissionsForForm(form.id, { sort, dir, q });
  const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
  const pagination = paginate(allSubmissions, parsePage(req.query.page), pageSize);
  const qParam = q ? `q=${encodeURIComponent(q)}&` : '';
  res.render('admin-custom-forms-submissions', {
    title: `Submissions - ${form.title}`,
    form,
    activeTab: 'submissions',
    submissions: pagination.items,
    pagination,
    viewingAll: pageSize === Infinity,
    baseHref: `/main-admin/forms/${form.id}/submissions?${qParam}sort=${sort}&dir=${dir}&`,
    sort,
    dir,
    q,
  });
});

// A real latent bug this upgrade surfaces and fixes: this route MUST
// come before the generic '/:id/submissions/:submissionId' below, or
// Express matches the literal path segment "export" as a :submissionId
// first (route matching is by definition order, not by specificity -
// routes/custom-forms.js's own '/files/:answerId' vs '/:id' ordering
// note says the same thing) - getSubmission('export') then 500s trying
// to use that string as an integer id. The CSV export link has been on
// admin-custom-forms-submissions.ejs since this module shipped, so it
// never actually worked until this reorder.
router.get('/:id/submissions/export', async (req, res) => {
  const form = await customForms.getForm(req.params.id);
  if (!form) return res.status(404).render('404', { title: 'Not Found' });
  const fields = (await customForms.fieldsForForm(form.id)).filter((f) => !customForms.DISPLAY_ONLY_TYPES.has(f.field_type));
  const submissions = await customForms.submissionsForForm(form.id);
  const lines = [toCsvRow(['Member', 'Submitted At', ...fields.map((f) => f.label)])];
  for (const s of submissions) {
    const answers = await customForms.answersForSubmission(s.id);
    const byField = new Map(answers.map((a) => [a.field_id, a]));
    const row = [s.memberName, s.submitted_at];
    for (const f of fields) {
      const a = byField.get(f.id);
      if (!a) row.push('');
      else if (f.field_type === 'multiple_choice') row.push((a.choiceLabels || []).join('; '));
      else if (f.field_type === 'signature') row.push(a.value_text ? 'Signed' : '');
      else if (f.field_type === 'fill_blank') row.push(customForms.parseFillBlankAnswer(a.value_text).join('; '));
      else if (f.field_type === 'input_table') {
        const matrix = customForms.parseInputTableAnswer(a.value_text);
        row.push(Object.entries(matrix).map(([r, c]) => `${r}: ${c}`).join('; '));
      } else row.push(a.value_text || '');
    }
    lines.push(toCsvRow(row));
  }
  sendCsv(res, `${form.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-submissions.csv`, lines);
});

router.get('/:id/submissions/:submissionId', async (req, res) => {
  const submission = await customForms.getSubmission(req.params.submissionId);
  if (!submission || String(submission.form_id) !== req.params.id) return res.status(404).render('404', { title: 'Not Found' });
  const form = await customForms.getForm(submission.form_id);
  const answers = await customForms.answersForSubmission(submission.id);
  res.render('admin-custom-forms-submission-detail', { title: `Submission - ${form.title}`, form, submission, answers, customForms });
});

module.exports = router;
