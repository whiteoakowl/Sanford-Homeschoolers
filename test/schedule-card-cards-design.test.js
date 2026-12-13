// A real request (with a picture of a two-day schedule card): "Change the
// schedule card for the back of the name tag to look like this but with
// orange and blue." public/js/name-tag-render-core.js draws each day as a
// tinted panel (calendar badge, day in capitals, CLASS / TIME / LOCATION,
// four numbered rows) and the parent phone as a bar with a phone icon.
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../public/js/name-tag-render-core');
const { DEFAULT_LAYOUT } = require('../utils/scheduleCardBadge');

const data = {
  allergy: 'Allergies/Medical: Peanuts',
  primaryParentPhone: 'Parent Phone: (555) 123-4567',
  mondaySchedule: [{ time: '8:30am', className: 'Pottery', room: 'Room 101' }],
  wednesdaySchedule: [],
};

test('each day is a tinted panel: badge, day name, CLASS / TIME / LOCATION and four numbered rows', () => {
  const html = core.renderBadgeLayout(DEFAULT_LAYOUT, data);
  assert.equal((html.match(/badge-el-table-cards/g) || []).length, 2);
  assert.match(html, />Monday<\/span>/);
  assert.match(html, />Wednesday<\/span>/);
  assert.match(html, /text-transform:uppercase; color:#1f5fa8/);
  assert.match(html, /text-transform:uppercase; color:#d9731f/);
  for (const t of ['CLASS', 'TIME', 'LOCATION']) assert.equal((html.match(new RegExp(`>${t}</span>`, 'g')) || []).length, 2, t);
  assert.match(html, />Pottery</);
  assert.match(html, />8:30am</);
  assert.match(html, />Room 101</);
  // Four numbered rows per day, blank ones shown as a dash.
  for (const n of [1, 2, 3, 4]) assert.equal((html.match(new RegExp(`tabular-nums;">${n}</span>`, 'g')) || []).length, 2, `row ${n}`);
  assert.match(html, />—</);
});

test('the parent phone bar has a phone icon, and draws nothing on a card with no parent phone', () => {
  const withPhone = core.renderBadgeLayout(DEFAULT_LAYOUT, data);
  assert.match(withPhone, /Parent Phone: \(555\) 123-4567/);
  assert.match(withPhone, /text-transform:uppercase/);
  assert.match(withPhone, /background:#d9731f; display:flex; align-items:center; justify-content:center;"><svg/);
  const phoneEl = DEFAULT_LAYOUT.elements.find((el) => el.field === 'primaryParentPhone');
  const empty = core.renderElement(phoneEl, { primaryParentPhone: '' });
  assert.doesNotMatch(empty, /<svg|background:/);
});

test('a plain table (older designs) still draws the old grid', () => {
  const html = core.renderElement({ id: 't', type: 'table', field: 'mondaySchedule', x: 0, y: 0, width: 300, height: 80, fontSize: 8 }, data);
  assert.match(html, /<table/);
  assert.match(html, />Class Name<\/th>/);
});
