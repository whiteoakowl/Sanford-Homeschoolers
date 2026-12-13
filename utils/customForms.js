// Custom Forms (Community & Commerce track, item 7) - one generic,
// reusable form-builder system. See supabase/migrations/
// 20260825070000_custom_forms.sql for the original schema this
// implements, and supabase/migrations/20261225010000_custom_forms_
// builder_upgrade.sql for the Jotform-style upgrade below (pages,
// conditional logic, placeholder/default value, per-form theme) - a
// real request: "Main admin portal, forms tab. Should have full
// editing features and view just like jotform. Exactly."
const db = require('../db');
const { createStorageClient, publicUrl } = require('./storage');

// The Image field type's own uploaded picture - same local-disk-or-
// Supabase-Storage key convention as every other image upload in this
// app (homepage blocks, member photos, etc.). Storage/route wiring
// lives in routes/admin-custom-forms.js (saveFieldImageIfProvided), not
// here - this module stays DB-only, same split as the rest of it.
const CUSTOM_FORM_IMAGES_BUCKET = 'custom-form-images';
function customFormImageUrl(key) {
  if (!key) return null;
  return createStorageClient() ? publicUrl(CUSTOM_FORM_IMAGES_BUCKET, key) : `/uploads/custom-forms/${key}`;
}

// A real request, with a screenshot of Jotform's own "Form Elements"
// panel: "Add element should be a dropdown menu of options and should
// include all of jotform's basic options and widget options. However
// the widgets won't be called widgets it will just be one grand list of
// options." This used to be grouped by `group` and rendered as one
// button grid per group (views/admin-custom-forms-builder.ejs); the Add
// Field dialog now renders every one of these, in this order, as a
// single flat <select> instead - `group`/`icon` are kept only for the
// field-type badge already shown next to each field in the builder's
// own page/field list, not for any grouping in the picker itself.
// full_name/address/appointment/signature/fill_blank came from that
// first pass (supabase/migrations/20261225020000_custom_forms_more_
// field_types.sql); a follow-up request - "Look at all of the basic and
// widget list of elements to add on jotform. Include all of them" -
// asked for the rest of Jotform's own fixed "Basic Elements" (Jotform's
// "Widgets" category is an open-ended 300+ item third-party
// marketplace with no fixed list, scoped back to Basics + a few generic
// widget-style elements with the user's own go-ahead) - image,
// input_table, divider, video, spinner (supabase/migrations/
// 20261225030000_custom_forms_more_field_types_and_themes.sql).
const FIELD_TYPES = [
  { key: 'heading', label: 'Heading', group: 'Layout', icon: 'type' },
  { key: 'paragraph', label: 'Paragraph Text Block', group: 'Layout', icon: 'align-left' },
  { key: 'divider', label: 'Divider', group: 'Layout', icon: 'minus' },
  { key: 'image', label: 'Image', group: 'Layout', icon: 'image' },
  { key: 'video', label: 'Video', group: 'Layout', icon: 'video' },
  { key: 'short_text', label: 'Short Text', group: 'Text', icon: 'type' },
  { key: 'long_text', label: 'Paragraph Text', group: 'Text', icon: 'align-left' },
  { key: 'full_name', label: 'Full Name', group: 'Text', icon: 'user' },
  { key: 'email', label: 'Email', group: 'Text', icon: 'mail' },
  { key: 'phone', label: 'Phone Number', group: 'Text', icon: 'phone' },
  { key: 'address', label: 'Address', group: 'Text', icon: 'map-pin' },
  { key: 'url', label: 'Website / Link', group: 'Text', icon: 'link' },
  { key: 'number', label: 'Number', group: 'Text', icon: 'sliders' },
  { key: 'spinner', label: 'Spinner', group: 'Text', icon: 'sliders' },
  { key: 'date', label: 'Date', group: 'Text', icon: 'calendar-check' },
  { key: 'appointment', label: 'Appointment', group: 'Text', icon: 'calendar-check' },
  { key: 'single_choice', label: 'Single Choice', group: 'Choice', icon: 'circle' },
  { key: 'multiple_choice', label: 'Multiple Choice', group: 'Choice', icon: 'list-check' },
  { key: 'dropdown', label: 'Dropdown', group: 'Choice', icon: 'chevron-down' },
  { key: 'checkbox', label: 'Checkbox (yes/no)', group: 'Choice', icon: 'check-circle' },
  { key: 'input_table', label: 'Input Table / Matrix', group: 'Choice', icon: 'list-check' },
  { key: 'rating', label: 'Star Rating (1-5)', group: 'Rating', icon: 'star' },
  { key: 'scale', label: 'Opinion Scale (1-10)', group: 'Rating', icon: 'sliders' },
  { key: 'fill_blank', label: 'Fill in the Blank', group: 'Rating', icon: 'type' },
  { key: 'signature', label: 'Signature', group: 'File', icon: 'edit' },
  { key: 'file', label: 'File Upload', group: 'File', icon: 'upload' },
];
const CHOICE_TYPES = new Set(['single_choice', 'multiple_choice', 'dropdown']);
// Layout-only elements (Jotform's own "Heading"/"Text"/"Image"/"Video"/
// "Divider" widgets) - never collect an answer, never required, never
// shown in a submission or the CSV export. Everything else below treats
// these the same as any other field UNLESS it specifically checks this
// set first.
const DISPLAY_ONLY_TYPES = new Set(['heading', 'paragraph', 'divider', 'image', 'video']);
// Composite types - their answer is several inputs on the public form
// (views/partials/custom-form-field.ejs) combined into ONE stored value
// (routes/custom-forms.js), so the Add/Edit Field dialogs hide the
// single-value Placeholder/Default Value rows for these (public/js/
// custom-form-builder.js) - there's no one placeholder/default that
// makes sense across "Street, City, State, Zip" (or a whole table of
// rows/columns) at once.
const COMPOSITE_TYPES = new Set(['full_name', 'address', 'appointment', 'signature', 'fill_blank', 'input_table']);
const RATING_MAX = { rating: 5, scale: 10 };
const SPINNER_RANGE = { min: 0, max: 100, step: 1 };

// A real request: "Be able to add fun visual themes to custom forms,
// holidays, activities, sports etc." A preset is a starting point, not
// a locked mode: picking one just pre-fills the existing
// theme_primary_color field (still freely editable after, same color
// picker the builder already has) and shows its own decorative emoji
// next to the form's title (custom-forms-fill.ejs and the builder's own
// preview panel both read it from here, by key, off the form's stored
// theme_preset - there's no separate emoji/color column to keep in
// sync). "None" is the default for every form created before this
// existed, and renders exactly as it always has - no emoji, whatever
// primary color was already set.
// 30 themes (a real request with a reference sheet: "30 Beautiful Form
// Themes"). Each one paints the form's page: a soft gradient
// background (bg), a big "hero" picture in the corner plus a few
// smaller sprinkles around the edges (art), a script title font, and a
// matching button color (primaryColor - still freely editable after
// picking one). dark: the background is dark, so text drawn straight
// on it (outside the white form card) turns light.
const T = (key, label, emoji, art, primaryColor, bg, dark = false) => ({ key, label, emoji, art, primaryColor, bg, dark });
const THEME_PRESETS = [
  { key: 'none', label: 'None (custom)', emoji: '', art: [], primaryColor: '#2e6da4', bg: null, dark: false },
  T('mystical_moon', 'Mystical Moon', '\u{1F319}', ['\u{2728}', '\u{2B50}', '\u{1F31F}'], '#4338ca', ['#1e1b4b', '#4c1d95', '#7c3aed'], true),
  T('forest_woodland', 'Forest Woodland', '\u{1F98C}', ['\u{1F332}', '\u{1F333}', '\u{1F343}'], '#2f6b3a', ['#f7fee7', '#d9f99d', '#86efac']),
  T('botanical_herbs', 'Botanical Herbs', '\u{1F33F}', ['\u{1F490}', '\u{1F343}', '\u{1F338}'], '#7c4dbd', ['#faf5ff', '#e9d5ff', '#c4b5fd']),
  T('sunflower_fields', 'Sunflower Fields', '\u{1F33B}', ['\u{1F33B}', '\u{1F33C}', '\u{1F41D}'], '#ca8a04', ['#fefce8', '#fef08a', '#fcd34d']),
  T('pumpkin_spice', 'Pumpkin Spice', '\u{1F341}', ['\u{1F383}', '\u{1F342}', '\u{2615}'], '#c2410c', ['#fff7ed', '#fed7aa', '#fdba74']),
  T('christmas', 'Christmas Cheer', '\u{1F384}', ['\u{1F381}', '\u{2744}\u{FE0F}', '\u{2B50}'], '#c81e1e', ['#fff1f2', '#fecaca', '#f87171']),
  T('winter_wonderland', 'Winter Wonderland', '\u{2603}\u{FE0F}', ['\u{2744}\u{FE0F}', '\u{1F332}', '\u{1F328}\u{FE0F}'], '#1e4e8c', ['#f8fafc', '#dbeafe', '#93c5fd']),
  T('halloween', 'Happy Halloween', '\u{1F383}', ['\u{1F987}', '\u{1F47B}', '\u{1F578}\u{FE0F}'], '#ea580c', ['#2e1065', '#6b21a8', '#f97316'], true),
  T('thanksgiving', 'Thanksgiving Blessings', '\u{1F983}', ['\u{1F342}', '\u{1F341}', '\u{1F33D}'], '#9a3412', ['#fffbeb', '#fde68a', '#fb923c']),
  T('easter_joy', 'Easter Joy', '\u{1F430}', ['\u{1F95A}', '\u{1F337}', '\u{1F423}'], '#d946ef', ['#fdf4ff', '#f5d0fe', '#e9d5ff']),
  T('valentines', "Valentine's Day", '\u{1F49D}', ['\u{1F495}', '\u{1F497}', '\u{1F339}'], '#e11d48', ['#fff1f2', '#fecdd3', '#fda4af']),
  T('st_patricks', "St. Patrick's Day", '\u{1F340}', ['\u{2618}\u{FE0F}', '\u{1F308}', '\u{1F4B0}'], '#15803d', ['#f0fdf4', '#bbf7d0', '#4ade80']),
  T('fourth_of_july', '4th of July', '\u{1F1FA}\u{1F1F8}', ['\u{1F386}', '\u{1F387}', '\u{2B50}'], '#c81e1e', ['#eff6ff', '#e0e7ff', '#fecaca']),
  T('birthday_party', 'Birthday Party', '\u{1F388}', ['\u{1F389}', '\u{1F382}', '\u{1F381}'], '#7c3aed', ['#faf5ff', '#e0e7ff', '#fbcfe8']),
  T('princess', 'Princess', '\u{1F451}', ['\u{1F3F0}', '\u{1F496}', '\u{2728}'], '#db2777', ['#fdf2f8', '#fbcfe8', '#f9a8d4']),
  T('superhero', 'Superhero', '\u{1F9B8}', ['\u{1F4A5}', '\u{1F3D9}\u{FE0F}', '\u{26A1}'], '#1d4ed8', ['#eff6ff', '#bfdbfe', '#60a5fa']),
  T('space_adventure', 'Space Adventure', '\u{1F9D1}\u{200D}\u{1F680}', ['\u{1FA90}', '\u{1F680}', '\u{2B50}'], '#1e40af', ['#0f172a', '#1e3a8a', '#3730a3'], true),
  T('dinosaur_roar', 'Dinosaur Roar', '\u{1F996}', ['\u{1F995}', '\u{1F334}', '\u{1F33F}'], '#166534', ['#f0fdf4', '#d9f99d', '#a3e635']),
  T('mermaid_dreams', 'Mermaid Dreams', '\u{1F9DC}\u{200D}\u{2640}\u{FE0F}', ['\u{1F41A}', '\u{1F420}', '\u{1F30A}'], '#0e9aa7', ['#ecfeff', '#a5f3fc', '#67e8f9']),
  T('unicorn_magic', 'Unicorn Magic', '\u{1F984}', ['\u{1F308}', '\u{2728}', '\u{1F49C}'], '#9333ea', ['#fdf4ff', '#e9d5ff', '#bae6fd']),
  T('summer', 'Beach Vacation', '\u{1F334}', ['\u{1F576}\u{FE0F}', '\u{1F30A}', '\u{1F41A}'], '#0891b2', ['#e0f2fe', '#bae6fd', '#fde68a']),
  T('tropical_luau', 'Tropical Luau', '\u{1F33A}', ['\u{1F34D}', '\u{1F334}', '\u{1F965}'], '#ea580c', ['#fff7ed', '#fecaca', '#fde68a']),
  T('candy_land', 'Candy Land', '\u{1F36D}', ['\u{1F36C}', '\u{1F9C1}', '\u{1F308}'], '#ec4899', ['#fdf2f8', '#fce7f3', '#bae6fd']),
  T('spa_self_care', 'Spa & Self Care', '\u{1F9D8}', ['\u{1F38B}', '\u{1F338}', '\u{1F56F}\u{FE0F}'], '#4d7c0f', ['#f7fee7', '#ecfccb', '#d9f99d']),
  T('sports', 'Sports Fan', '\u{1F3C0}', ['\u{26BD}', '\u{1F3C8}', '\u{26BE}'], '#1d4ed8', ['#eff6ff', '#dbeafe', '#93c5fd']),
  T('music_festival', 'Music Festival', '\u{1F3B8}', ['\u{1F3B5}', '\u{1F3B6}', '\u{1F3A4}'], '#6d28d9', ['#312e81', '#6d28d9', '#a855f7'], true),
  T('movie_night', 'Movie Night', '\u{1F37F}', ['\u{1F3AC}', '\u{2B50}', '\u{1F39F}\u{FE0F}'], '#dc2626', ['#0f172a', '#1e293b', '#7f1d1d'], true),
  T('spring', 'Garden Party', '\u{1F337}', ['\u{1FAB4}', '\u{1F98B}', '\u{1F338}'], '#3f7d20', ['#f7fee7', '#ecfccb', '#bbf7d0']),
  T('masquerade_ball', 'Masquerade Ball', '\u{1F3AD}', ['\u{2728}', '\u{1F3B6}', '\u{1F49C}'], '#6b21a8', ['#2e1065', '#581c87', '#a21caf'], true),
  T('fiesta', 'Fiesta Celebration', '\u{1F335}', ['\u{1F38A}', '\u{1F336}\u{FE0F}', '\u{1F389}'], '#ea580c', ['#fff7ed', '#fef08a', '#fdba74']),
  T('back_to_school', 'Back to School', '\u{1F34E}', ['\u{270F}\u{FE0F}', '\u{1F4DA}', '\u{1F58D}\u{FE0F}'], '#b4281f', ['#fefce8', '#fef3c7', '#fecaca']),
];
// Per-form design choices (Design tab) and per-field appearance
// (Field Properties > Advanced).
const FORM_STYLES = [
  { key: 'card', label: 'Card with Shadow' },
  { key: 'bordered', label: 'Bordered Card' },
  { key: 'flat', label: 'Flat (no card)' },
];
const TITLE_FONTS = [
  { key: 'theme', label: 'Match Theme' },
  { key: 'script', label: 'Script' },
  { key: 'serif', label: 'Serif' },
  { key: 'sans', label: 'Plain' },
];
const FIELD_WIDTHS = [
  { key: 'full', label: 'Full Width' },
  { key: 'half', label: 'Half Width' },
];
const FIELD_STYLES = [
  { key: 'rounded', label: 'Rounded' },
  { key: 'square', label: 'Square' },
  { key: 'pill', label: 'Pill' },
  { key: 'underline', label: 'Underline' },
];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
function hexOrNull(value) {
  return HEX_COLOR.test(value || '') ? value : null;
}
function keyOr(list, value, fallback) {
  return list.some((o) => o.key === value) ? value : fallback;
}
const BUTTON_RADIUS = { rounded: '10px', square: '4px', pill: '999px' };

// Everything the themed page needs to draw one form (public fill page,
// the editor canvas, Preview, Design tab) from its stored columns - one
// place, so all four always match.
function themeView(form) {
  const preset = themePresetByKey(form.theme_preset);
  const showArt = preset.key !== 'none' && Number(form.show_theme_art ?? 1) === 1;
  const backgroundColor = hexOrNull(form.background_color);
  const style = [`--cf-primary: ${form.theme_primary_color || '#2e6da4'}`, `--cf-radius: ${BUTTON_RADIUS[form.theme_button_style] || BUTTON_RADIUS.rounded}`];
  if (showArt) style.push(`--cf-bg: linear-gradient(160deg, ${preset.bg.join(', ')})`);
  else if (backgroundColor) style.push(`--cf-bg: ${backgroundColor}`);
  const font = form.title_font && form.title_font !== 'theme' ? form.title_font : preset.key === 'none' ? 'sans' : 'script';
  return {
    preset,
    showArt,
    hasBackground: showArt || !!backgroundColor,
    dark: showArt && preset.dark,
    formStyle: keyOr(FORM_STYLES, form.form_style, 'card'),
    font,
    style: style.join('; '),
    // Hero picture first, then the sprinkles (drawn at fixed spots
    // around the edges - see .cf-art-* in styles.css).
    art: showArt ? [preset.emoji, ...preset.art, preset.art[0], preset.art[1]].filter(Boolean) : [],
  };
}
// Events use the same themes (events.theme_preset / theme_title_font,
// picked on the event's Settings tab) - shown as a themed banner at the
// top of the event's own page.
function eventThemeView(event) {
  const preset = themePresetByKey(event && event.theme_preset);
  if (preset.key === 'none') return null;
  return themeView({ theme_preset: preset.key, theme_primary_color: preset.primaryColor, title_font: event.theme_title_font || 'theme', show_theme_art: 1 });
}
const THEME_PRESET_KEYS = new Set(THEME_PRESETS.map((p) => p.key));
function themePresetByKey(key) {
  return THEME_PRESETS.find((p) => p.key === key) || THEME_PRESETS[0];
}

// Conditional logic ("only show this field/section when...") - stored as
// one JSON column (conditional_logic, on both custom_form_fields and
// custom_form_pages): {"fieldId": <id>, "operator": "<key below>",
// "value": "<string>"}. The same five operators drive both the admin's
// own rule-builder dropdown and the public fill-out page's plain-JS
// evaluator (public/js/custom-form-runtime.js mirrors evaluateCondition
// below exactly, by design, so the two can never disagree).
const CONDITION_OPERATORS = [
  { key: 'equals', label: 'is' },
  { key: 'not_equals', label: 'is not' },
  { key: 'contains', label: 'contains' },
  { key: 'is_answered', label: 'is answered' },
  { key: 'is_blank', label: 'is blank' },
];
const THEME_BUTTON_STYLES = ['rounded', 'square', 'pill'];

// system_key forms (the Website Feedback / Support contact form's own
// extra fields - utils/supportRequests.js) are built in this same
// builder but managed from Main Admin > Support, never listed here or
// fillable at /forms/:id on their own.
async function listForms() {
  return db
    .prepare(
      `SELECT f.*, (SELECT COUNT(*) FROM custom_form_submissions s WHERE s.form_id = f.id) AS "submissionCount"
       FROM custom_forms f WHERE f.system_key IS NULL ORDER BY f.created_at DESC`
    )
    .all();
}

async function getForm(id) {
  return db.prepare('SELECT * FROM custom_forms WHERE id = ?').get(id);
}

// Every new form starts with exactly one page ("Page 1") so the builder
// always has somewhere to put a field, and a form nobody ever turns into
// a real multi-page wizard just renders as the single page it always
// did (addPage below is what a "fuller" form actually uses).
async function createForm(title, accountId) {
  const info = await db.prepare('INSERT INTO custom_forms (title, created_by_account_id) VALUES (?, ?)').run(title, accountId);
  const formId = info.lastInsertRowid;
  await db.prepare('INSERT INTO custom_form_pages (form_id, title, position) VALUES (?, ?, 0)').run(formId, 'Page 1');
  return formId;
}

async function updateForm(id, data) {
  const existing = await getForm(id);
  if (!existing) return;
  // Only the fields actually sent change (the Design tab, the title
  // pencil and the old Settings & Theme form each send a different
  // subset).
  const has = (k) => data[k] !== undefined;
  const title = has('title') && String(data.title).trim() ? String(data.title).trim() : existing.title;
  const description = has('description') ? data.description || null : existing.description;
  const subtitle = has('subtitle') ? data.subtitle || null : existing.subtitle;
  const buttonStyle = has('themeButtonStyle') ? (THEME_BUTTON_STYLES.includes(data.themeButtonStyle) ? data.themeButtonStyle : 'rounded') : existing.theme_button_style;
  const primaryColor = has('themePrimaryColor') ? hexOrNull(data.themePrimaryColor) || '#2e6da4' : existing.theme_primary_color;
  const preset = has('themePreset') ? (THEME_PRESET_KEYS.has(data.themePreset) ? data.themePreset : 'none') : existing.theme_preset;
  const formStyle = has('formStyle') ? keyOr(FORM_STYLES, data.formStyle, 'card') : existing.form_style || 'card';
  const titleFont = has('titleFont') ? keyOr(TITLE_FONTS, data.titleFont, 'theme') : existing.title_font || 'theme';
  const showThemeArt = has('showThemeArt') ? (data.showThemeArt ? 1 : 0) : existing.show_theme_art ?? 1;
  const backgroundColor = has('backgroundColor') ? hexOrNull(data.backgroundColor) : existing.background_color;
  await db
    .prepare(
      `UPDATE custom_forms SET title = ?, description = ?, subtitle = ?, theme_primary_color = ?, theme_button_style = ?, theme_preset = ?,
         form_style = ?, title_font = ?, show_theme_art = ?, background_color = ?, updated_at = now_text() WHERE id = ?`
    )
    .run(title, description, subtitle, primaryColor, buttonStyle, preset, formStyle, titleFont, showThemeArt, backgroundColor, id);
}

async function setFormStatus(id, status) {
  await db.prepare('UPDATE custom_forms SET status = ?, updated_at = now_text() WHERE id = ?').run(status, id);
}

async function deleteForm(id) {
  await db.prepare('DELETE FROM custom_forms WHERE id = ?').run(id);
}

// --- Pages / Sections ---
// "Multi-page/section forms... while a short form still works exactly
// as a single page." A page IS a section here - the builder's own
// progress indicator (custom-forms-fill.ejs) only ever shows once a
// form has more than one.

async function listPagesForForm(formId) {
  return db.prepare('SELECT * FROM custom_form_pages WHERE form_id = ? ORDER BY position, id').all(formId);
}

async function getPage(id) {
  return db.prepare('SELECT * FROM custom_form_pages WHERE id = ?').get(id);
}

async function addPage(formId, data) {
  const position = Number((await db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM custom_form_pages WHERE form_id = ?').get(formId)).p) + 1;
  const info = await db
    .prepare('INSERT INTO custom_form_pages (form_id, title, description, position, conditional_logic) VALUES (?, ?, ?, ?, ?)')
    .run(formId, (data.title || '').trim() || null, (data.description || '').trim() || null, position, data.conditionalLogic || null);
  return info.lastInsertRowid;
}

async function updatePage(id, data) {
  await db
    .prepare('UPDATE custom_form_pages SET title = ?, description = ?, conditional_logic = ? WHERE id = ?')
    .run((data.title || '').trim() || null, (data.description || '').trim() || null, data.conditionalLogic || null, id);
}

// Refuses to delete a form's only page (a form must always have
// somewhere for its fields to live) - returns false rather than
// throwing, so the route can show a plain notice instead of a 500.
// Any field still on the deleted page moves to whichever page is left
// with the lowest position, never silently losing its place in the
// form.
async function deletePage(id, formId) {
  const pages = await listPagesForForm(formId);
  if (pages.length <= 1) return false;
  const fallback = pages.find((p) => p.id !== Number(id));
  await db.prepare('UPDATE custom_form_fields SET page_id = ? WHERE page_id = ?').run(fallback.id, id);
  await db.prepare('DELETE FROM custom_form_pages WHERE id = ?').run(id);
  return true;
}

async function reorderPages(formId, pageIds) {
  await db.withTransaction(async (tx) => {
    for (let i = 0; i < pageIds.length; i += 1) {
      await tx.prepare('UPDATE custom_form_pages SET position = ? WHERE id = ? AND form_id = ?').run(i, pageIds[i], formId);
    }
  });
}

// Pages (ordered), each carrying its own `.fields` (ordered) - the one
// shape both the builder's field list and the public fill-out page's
// per-page rendering are built from, so they can never drift apart. Any
// field whose page_id doesn't resolve (shouldn't happen post-backfill,
// but cheap to guard) falls back onto the form's first page rather than
// vanishing from the builder entirely.
async function pagesWithFields(formId) {
  const pages = await listPagesForForm(formId);
  const fields = await fieldsForForm(formId);
  const byPageId = new Map(pages.map((p) => [p.id, p]));
  for (const page of pages) page.fields = [];
  for (const field of fields) {
    const page = byPageId.get(field.page_id) || pages[0];
    if (page) page.fields.push(field);
  }
  return pages;
}

// Every field for a form, each with its options (choice-type fields,
// plus input_table's own rows, reusing the same table - empty array for
// everything else, never null, so a view never needs to guard against a
// missing array).
async function fieldsForForm(formId) {
  const fields = await db.prepare('SELECT * FROM custom_form_fields WHERE form_id = ? ORDER BY position, id').all(formId);
  for (const field of fields) {
    field.options = CHOICE_TYPES.has(field.field_type) || field.field_type === 'input_table' ? await db.prepare('SELECT * FROM custom_form_field_options WHERE field_id = ? ORDER BY position, id').all(field.id) : [];
  }
  return fields;
}

// Input Table/Matrix's own column headers - a plain "one per line"
// textarea, same convention as every options list in this builder
// (parseOptionLabels in routes/admin-custom-forms.js already splits/
// trims/drops-blanks the same way for the Add/Edit Field dialog's own
// submission; this is the read-side counterpart for rendering).
function parseMatrixColumns(raw) {
  return (raw || '').split('\n').map((l) => l.trim()).filter(Boolean);
}

// Input Table/Matrix stores its answer as a JSON object of {rowLabel:
// selectedColumnLabel} - shared parsing for every place that needs to
// display it back, same "never throw on malformed/legacy data" shape
// parseFillBlankAnswer already follows.
function parseInputTableAnswer(valueText) {
  if (!valueText) return {};
  try {
    const parsed = JSON.parse(valueText);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    return {};
  }
}

async function getField(id) {
  return db.prepare('SELECT * FROM custom_form_fields WHERE id = ?').get(id);
}

// optionLabels is a plain array of strings (parsed from one-per-line
// textarea input by the route) - ignored entirely for a non-choice field
// type, same as fieldsForForm never returning options for one.
async function addField(formId, data, optionLabels) {
  const pageId = await resolvePageId(formId, data.pageId);
  const position = Number((await db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM custom_form_fields WHERE form_id = ? AND page_id = ?').get(formId, pageId)).p) + 1;
  const info = await db
    .prepare(
      `INSERT INTO custom_form_fields (form_id, page_id, field_type, label, help_text, placeholder, default_value, is_required, position, conditional_logic, image_path, matrix_columns,
         field_width, field_style, text_color, bg_color)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      formId,
      pageId,
      data.fieldType,
      data.label,
      data.helpText || null,
      data.placeholder || null,
      data.defaultValue || null,
      data.isRequired ? 1 : 0,
      position,
      data.conditionalLogic || null,
      data.imagePath || null,
      data.matrixColumns || null,
      keyOr(FIELD_WIDTHS, data.fieldWidth, 'full'),
      keyOr(FIELD_STYLES, data.fieldStyle, 'rounded'),
      hexOrNull(data.textColor),
      hexOrNull(data.bgColor)
    );
  const fieldId = info.lastInsertRowid;
  // input_table's own rows reuse the exact same options table/UI
  // choice-type fields already use for their options - see this
  // module's own COMPOSITE_TYPES comment.
  if (CHOICE_TYPES.has(data.fieldType) || data.fieldType === 'input_table') await setFieldOptions(fieldId, optionLabels);
  return fieldId;
}

// Falls back to the form's first page when no valid pageId was given
// (e.g. an older /fields POST that predates the page picker, or a
// pageId from a different form entirely) - a field is never left
// without a page.
async function resolvePageId(formId, pageId) {
  const id = parseInt(pageId, 10);
  if (id) {
    const page = await db.prepare('SELECT id FROM custom_form_pages WHERE id = ? AND form_id = ?').get(id, formId);
    if (page) return page.id;
  }
  const pages = await listPagesForForm(formId);
  return pages[0] ? pages[0].id : null;
}

async function updateField(id, data, optionLabels) {
  const field = await getField(id);
  const pageId = await resolvePageId(field.form_id, data.pageId ?? field.page_id);
  let position = field.position;
  if (pageId !== field.page_id) {
    position = Number((await db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM custom_form_fields WHERE form_id = ? AND page_id = ?').get(field.form_id, pageId)).p) + 1;
  }
  // An Image field's own upload is optional on every save (same "only
  // replace it if a new file was actually chosen" shape every other
  // image upload in this app already follows) - data.imagePath is only
  // ever set by the route when a new file came in, so a plain field
  // edit with no new upload keeps the field's existing image untouched.
  const imagePath = data.imagePath !== undefined ? data.imagePath : field.image_path;
  await db
    .prepare(
      `UPDATE custom_form_fields SET label = ?, help_text = ?, placeholder = ?, default_value = ?, is_required = ?, page_id = ?, position = ?, conditional_logic = ?, image_path = ?, matrix_columns = ?,
         field_width = ?, field_style = ?, text_color = ?, bg_color = ? WHERE id = ?`
    )
    .run(
      data.label,
      data.helpText || null,
      data.placeholder || null,
      data.defaultValue || null,
      data.isRequired ? 1 : 0,
      pageId,
      position,
      data.conditionalLogic || null,
      imagePath,
      data.matrixColumns !== undefined ? data.matrixColumns || null : field.matrix_columns,
      data.fieldWidth !== undefined ? keyOr(FIELD_WIDTHS, data.fieldWidth, 'full') : field.field_width || 'full',
      data.fieldStyle !== undefined ? keyOr(FIELD_STYLES, data.fieldStyle, 'rounded') : field.field_style || 'rounded',
      data.textColor !== undefined ? hexOrNull(data.textColor) : field.text_color,
      data.bgColor !== undefined ? hexOrNull(data.bgColor) : field.bg_color,
      id
    );
  if (CHOICE_TYPES.has(field.field_type) || field.field_type === 'input_table') await setFieldOptions(id, optionLabels);
}

// Fill in the Blank stores its answer as a JSON array of blanks
// (routes/custom-forms.js's own submit handler) - shared parsing for
// every place that needs to display it back (CSV export, the admin/
// member submission-detail views) so a malformed or pre-this-feature
// value never 500s, just renders as no blanks.
function parseFillBlankAnswer(valueText) {
  if (!valueText) return [];
  try {
    const parsed = JSON.parse(valueText);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch (err) {
    return [];
  }
}

async function setFieldOptions(fieldId, optionLabels) {
  await db.prepare('DELETE FROM custom_form_field_options WHERE field_id = ?').run(fieldId);
  let position = 0;
  for (const label of optionLabels) {
    const trimmed = label.trim();
    if (!trimmed) continue;
    await db.prepare('INSERT INTO custom_form_field_options (field_id, label, position) VALUES (?, ?, ?)').run(fieldId, trimmed, position);
    position += 1;
  }
}

// Duplicate (the floating toolbar's copy button): an exact copy, options
// included, placed right below the original on the same page.
async function duplicateField(id) {
  const field = await getField(id);
  if (!field) return null;
  await db.prepare('UPDATE custom_form_fields SET position = position + 1 WHERE form_id = ? AND page_id = ? AND position > ?').run(field.form_id, field.page_id, field.position);
  const info = await db
    .prepare(
      `INSERT INTO custom_form_fields (form_id, page_id, field_type, label, help_text, placeholder, default_value, is_required, position, conditional_logic, image_path, matrix_columns,
         field_width, field_style, text_color, bg_color)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      field.form_id, field.page_id, field.field_type, `${field.label} (copy)`, field.help_text, field.placeholder, field.default_value, field.is_required,
      Number(field.position) + 1, field.conditional_logic, field.image_path, field.matrix_columns,
      field.field_width || 'full', field.field_style || 'rounded', field.text_color, field.bg_color
    );
  const newId = info.lastInsertRowid;
  const options = await db.prepare('SELECT label FROM custom_form_field_options WHERE field_id = ? ORDER BY position, id').all(id);
  if (options.length) await setFieldOptions(newId, options.map((o) => o.label));
  return newId;
}

async function deleteField(id) {
  await db.prepare('DELETE FROM custom_form_fields WHERE id = ?').run(id);
}

// Drag-and-drop reordering (public/js/homepage-block-reorder.js, reused
// as-is - see the builder view's own comment on why nothing new was
// written for this). Only ever the final on-screen order is sent, same
// "a failed save is a silent no-op" tradeoff every other drag-reorder
// route in this app already makes. Scoped to (formId, pageId) in the
// WHERE clause so a stale or tampered id from a different form/page can
// never move a field it doesn't own.
async function reorderFields(formId, pageId, fieldIds) {
  await db.withTransaction(async (tx) => {
    for (let i = 0; i < fieldIds.length; i += 1) {
      await tx.prepare('UPDATE custom_form_fields SET position = ? WHERE id = ? AND form_id = ? AND page_id = ?').run(i, fieldIds[i], formId, pageId);
    }
  });
}

// --- Conditional logic ---

// Parses + validates a stored conditional_logic JSON string (or an
// already-parsed object, for callers building a rule fresh) - anything
// malformed, or naming an operator CONDITION_OPERATORS doesn't
// recognize, is treated as "no rule" (always visible) rather than
// throwing, since this runs on every page render.
function parseConditionalLogic(raw) {
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || !parsed.fieldId || !CONDITION_OPERATORS.some((o) => o.key === parsed.operator)) return null;
    return { fieldId: Number(parsed.fieldId), operator: parsed.operator, value: parsed.value != null ? String(parsed.value) : '' };
  } catch (err) {
    return null;
  }
}

// Builds the JSON string to store from the builder's own rule-builder
// fields (conditionFieldId/conditionOperator/conditionValue) - returns
// null (no rule, i.e. "always show") when the admin left the controlling
// field unset.
function conditionalLogicFromBody(body) {
  const fieldId = parseInt(body.conditionFieldId, 10);
  const operator = body.conditionOperator;
  if (!fieldId || !CONDITION_OPERATORS.some((o) => o.key === operator)) return null;
  return JSON.stringify({ fieldId, operator, value: (body.conditionValue || '').trim() });
}

// The one evaluator both the submit route's server-side required-field
// check AND the public fill-out/builder-preview's plain-JS live hide/show
// (public/js/custom-form-runtime.js) are built from - deliberately kept
// this small and pure (no DB access) so it's trivial to mirror in client
// JS and to unit-test directly. valuesByFieldId maps a fieldId to either
// a single string (most field types - the submitted text/selected
// label) or an array of strings (multiple_choice's selected option
// labels).
function evaluateCondition(rule, valuesByFieldId) {
  if (!rule) return true;
  const raw = valuesByFieldId ? valuesByFieldId[rule.fieldId] : undefined;
  const values = (Array.isArray(raw) ? raw : [raw]).map((v) => (v === undefined || v === null ? '' : String(v)));
  const needle = (rule.value || '').toLowerCase();
  switch (rule.operator) {
    case 'equals':
      return values.some((v) => v.toLowerCase() === needle);
    case 'not_equals':
      return !values.some((v) => v.toLowerCase() === needle);
    case 'contains':
      return values.some((v) => v.toLowerCase().includes(needle));
    case 'is_answered':
      return values.some((v) => v.trim() !== '');
    case 'is_blank':
      return !values.some((v) => v.trim() !== '');
    default:
      return true;
  }
}

// A field is visible only when BOTH its own conditional_logic rule AND
// its page's own section-level rule evaluate true - a field on a hidden
// page is never visible on its own. `pages` is the array
// pagesWithFields/listPagesForForm already returns; passing it in
// (rather than re-querying per field) is what lets the submit route
// check every field's visibility in one pass over data it already has.
function isFieldVisible(field, valuesByFieldId, pages) {
  if (!evaluateCondition(parseConditionalLogic(field.conditional_logic), valuesByFieldId)) return false;
  if (pages && field.page_id) {
    const page = pages.find((p) => p.id === field.page_id);
    if (page && !isPageVisible(page, valuesByFieldId)) return false;
  }
  return true;
}

function isPageVisible(page, valuesByFieldId) {
  return evaluateCondition(parseConditionalLogic(page.conditional_logic), valuesByFieldId);
}

// --- Assignments ("specific people or groups") ---

async function assignmentsForForm(formId) {
  return db
    .prepare(
      `SELECT a.*, m.name AS "memberName", r.label AS "roleLabel" FROM custom_form_assignments a
       LEFT JOIN members m ON m.id = a.member_id
       LEFT JOIN roles r ON r.id = a.role_id
       WHERE a.form_id = ? ORDER BY a.created_at`
    )
    .all(formId);
}

async function assignToMember(formId, memberId) {
  await db.prepare('INSERT INTO custom_form_assignments (form_id, member_id) VALUES (?, ?)').run(formId, memberId);
}

async function assignToRole(formId, roleId) {
  await db.prepare('INSERT INTO custom_form_assignments (form_id, role_id) VALUES (?, ?)').run(formId, roleId);
}

async function deleteAssignment(id) {
  await db.prepare('DELETE FROM custom_form_assignments WHERE id = ?').run(id);
}

// A form with no assignment rows at all is open to any signed-in
// account, any role. Otherwise the acting account's own family + roles
// are checked against the assignment rows (a member directly assigned,
// OR any role the account holds assigned) - same "does my family/my
// roles satisfy this" shape canAccessCategory uses for private class
// forums.
async function canAccessForm(formId, family, roleIds) {
  const assignments = await db.prepare('SELECT member_id, role_id FROM custom_form_assignments WHERE form_id = ?').all(formId);
  if (assignments.length === 0) return true;
  const familyIds = new Set(family.map((m) => m.id));
  return assignments.some((a) => (a.member_id && familyIds.has(a.member_id)) || (a.role_id && roleIds.includes(a.role_id)));
}

async function formsVisibleTo(family, roleIds) {
  const published = await db.prepare("SELECT * FROM custom_forms WHERE status = 'published' AND system_key IS NULL ORDER BY created_at DESC").all();
  const out = [];
  for (const f of published) {
    if (await canAccessForm(f.id, family, roleIds)) out.push(f);
  }
  return out;
}

// --- Submissions ---

async function submissionFor(formId, memberId) {
  return db.prepare('SELECT * FROM custom_form_submissions WHERE form_id = ? AND member_id = ?').get(formId, memberId);
}

async function getSubmission(id) {
  return db.prepare('SELECT s.*, m.name AS "memberName" FROM custom_form_submissions s JOIN members m ON m.id = s.member_id WHERE s.id = ?').get(id);
}

// A real submissions experience: sortable (by submitted date or member
// name) and filterable (by member name) - the same ?sort=/?dir=/?q=
// query-string shape the pagination helper already layers underneath
// (routes/admin-custom-forms.js paginates whatever this returns). Still
// an in-memory-friendly single query, same "a co-op's own data is never
// large enough for this to be the bottleneck" reasoning utils/
// pagination.js's own header comment gives.
async function submissionsForForm(formId, options = {}) {
  const sortColumn = options.sort === 'member' ? 'm.name' : 's.submitted_at';
  const sortDir = options.dir === 'asc' ? 'ASC' : 'DESC';
  const needle = (options.q || '').trim();
  let sql = `SELECT s.*, m.name AS "memberName" FROM custom_form_submissions s JOIN members m ON m.id = s.member_id WHERE s.form_id = ?`;
  const params = [formId];
  if (needle) {
    sql += ' AND LOWER(m.name) LIKE ?';
    params.push(`%${needle.toLowerCase()}%`);
  }
  sql += ` ORDER BY ${sortColumn} ${sortDir}`;
  return db.prepare(sql).all(...params);
}

// answers: [{ fieldId, valueText, optionIds }] - optionIds only used for
// a multiple_choice field, ignored otherwise. A DISPLAY_ONLY_TYPES field
// (heading/paragraph) is never passed in here at all - routes/custom-
// forms.js skips it entirely before building this array, so it never
// gets an answer row.
async function submitForm(formId, memberId, accountId, answers) {
  const info = await db.prepare('INSERT INTO custom_form_submissions (form_id, member_id, submitted_by_account_id) VALUES (?, ?, ?)').run(formId, memberId, accountId);
  const submissionId = info.lastInsertRowid;
  for (const answer of answers) {
    const answerInfo = await db.prepare('INSERT INTO custom_form_answers (submission_id, field_id, value_text) VALUES (?, ?, ?)').run(submissionId, answer.fieldId, answer.valueText ?? null);
    if (answer.optionIds && answer.optionIds.length) {
      for (const optionId of answer.optionIds) {
        await db.prepare('INSERT INTO custom_form_answer_choices (answer_id, option_id) VALUES (?, ?)').run(answerInfo.lastInsertRowid, optionId);
      }
    }
  }
  return submissionId;
}

// Every answer for a submission, each with its field (so a view can
// render label/type alongside the value without a second round trip)
// and, for a multiple_choice answer, the selected option labels.
async function answersForSubmission(submissionId) {
  const answers = await db
    .prepare(
      `SELECT a.*, f.label AS "fieldLabel", f.field_type AS "fieldType" FROM custom_form_answers a
       JOIN custom_form_fields f ON f.id = a.field_id
       WHERE a.submission_id = ? ORDER BY f.position, f.id`
    )
    .all(submissionId);
  for (const answer of answers) {
    if (answer.fieldType === 'multiple_choice') {
      const rows = await db
        .prepare(
          `SELECT o.label FROM custom_form_answer_choices c
           JOIN custom_form_field_options o ON o.id = c.option_id
           WHERE c.answer_id = ? ORDER BY o.position`
        )
        .all(answer.id);
      answer.choiceLabels = rows.map((r) => r.label);
    }
  }
  return answers;
}

module.exports = {
  FIELD_TYPES,
  CHOICE_TYPES,
  DISPLAY_ONLY_TYPES,
  COMPOSITE_TYPES,
  RATING_MAX,
  SPINNER_RANGE,
  THEME_PRESETS,
  themePresetByKey,
  FORM_STYLES,
  TITLE_FONTS,
  themeView,
  eventThemeView,
  isThemePresetKey: (key) => THEME_PRESET_KEYS.has(key),
  FIELD_WIDTHS,
  FIELD_STYLES,
  duplicateField,
  CUSTOM_FORM_IMAGES_BUCKET,
  customFormImageUrl,
  parseFillBlankAnswer,
  parseMatrixColumns,
  parseInputTableAnswer,
  CONDITION_OPERATORS,
  THEME_BUTTON_STYLES,
  listForms,
  getForm,
  createForm,
  updateForm,
  setFormStatus,
  deleteForm,
  listPagesForForm,
  getPage,
  addPage,
  updatePage,
  deletePage,
  reorderPages,
  pagesWithFields,
  fieldsForForm,
  getField,
  addField,
  updateField,
  deleteField,
  reorderFields,
  parseConditionalLogic,
  conditionalLogicFromBody,
  evaluateCondition,
  isFieldVisible,
  isPageVisible,
  assignmentsForForm,
  assignToMember,
  assignToRole,
  deleteAssignment,
  canAccessForm,
  formsVisibleTo,
  submissionFor,
  getSubmission,
  submissionsForForm,
  submitForm,
  answersForSubmission,
};
