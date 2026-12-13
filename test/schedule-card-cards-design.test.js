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

// A real request: "Time column should be first."
test('each day panel lists Time first, then Class, then Location', () => {
  const html = core.renderBadgeLayout(DEFAULT_LAYOUT, data);
  const panel = html.slice(html.indexOf('badge-el-table-cards'));
  assert.ok(panel.indexOf('>TIME<') < panel.indexOf('>CLASS<') && panel.indexOf('>CLASS<') < panel.indexOf('>LOCATION<'));
  assert.ok(panel.indexOf('>8:30am<') < panel.indexOf('>Pottery<'), 'the time comes before the class in each row');
});

// A real request: "Show me an example if there is only one day that
// semester. Not two." The panels follow the semester's own days.
test('a one-day semester gets one full-width panel for that day; two days sit side by side', () => {
  const rows = [{ time: '9:00am', className: 'Drama', room: 'Hall' }];
  const one = core.renderBadgeLayout(DEFAULT_LAYOUT, { ...data, scheduleDays: ['wednesday'], daySchedules: { wednesday: rows } });
  assert.equal((one.match(/badge-el-table-cards/g) || []).length, 1, 'only one panel is drawn');
  assert.match(one, />Wednesday<\/span>/);
  assert.doesNotMatch(one, />Monday<\/span>/);
  assert.match(one, />Drama</);
  const mon = DEFAULT_LAYOUT.elements.find((el) => el.id === 'mon-table');
  const wed = DEFAULT_LAYOUT.elements.find((el) => el.id === 'wed-table');
  assert.match(one, new RegExp(`left:${mon.x}px; top:${mon.y}px; width:${wed.x + wed.width - mon.x}px;`), 'it spans both panels\' width');

  const two = core.renderBadgeLayout(DEFAULT_LAYOUT, { ...data, scheduleDays: ['tuesday', 'thursday'], daySchedules: { tuesday: rows, thursday: [] } });
  assert.equal((two.match(/badge-el-table-cards/g) || []).length, 2);
  assert.match(two, />Tuesday<\/span>/);
  assert.match(two, />Thursday<\/span>/);
});

// A real request: "Add lines for columns. Make sure the full time is
// always able to be seen and the class name. Shrink all to fit."
test('rows have column lines, and long times and class names shrink instead of being cut off', () => {
  const long = { time: '12:30pm-1:45pm', className: 'Advanced Environmental Science Laboratory', room: 'Playground Pavilion B' };
  const html = core.renderBadgeLayout(DEFAULT_LAYOUT, { ...data, scheduleDays: ['monday', 'wednesday'], daySchedules: { monday: [long], wednesday: [] } });
  assert.match(html, /border-left:1px solid rgba\(31,95,168,0\.35\)/, 'thin lines between the columns');
  assert.doesNotMatch(html, /text-overflow:ellipsis|line-clamp/, 'nothing is cut off with "..."');
  assert.match(html, />12:30pm-1:45pm</);
  assert.match(html, />Advanced Environmental Science Laboratory</);
  const size = (text) => parseFloat(new RegExp(`font-size:([0-9.]+)px;[^"]*">${text}<`).exec(html)[1]);
  assert.ok(size('12:30pm-1:45pm') < 7, 'a long time shrinks');
  assert.ok(size('Advanced Environmental Science Laboratory') < 7, 'a long class name shrinks');
  assert.equal(size('—'), 7, 'short text keeps the normal size');
});
