// A real request: "Be able to create a color key on the class schedule
// page. This will also show up in print. Colors should match the colors
// available for classes." One co-op-wide label per class palette color
// (utils/classSchedule.js's COLOR_PALETTE), kept in app_settings. Only
// colors that were given a label show in the key.
const { appSetting, setAppSetting } = require('./appSettings');

const KEY = 'class_color_key';
// A real request: "Be able to change the order of the color key. Drag and
// drop like the class schedule grid." The admin's chosen order of the
// palette colors (upper-case hex); colors not in it follow in palette order.
const ORDER_KEY = 'class_color_key_order';

async function getColorKeyOrder() {
  try {
    const parsed = JSON.parse((await appSetting(ORDER_KEY, '[]')) || '[]');
    return Array.isArray(parsed) ? parsed.map((c) => String(c).toUpperCase()) : [];
  } catch {
    return [];
  }
}
const MAX_LABEL = 60;

async function getColorKeyLabels() {
  try {
    const parsed = JSON.parse((await appSetting(KEY, '{}')) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Every palette color with its label ('' when none) and its palette
// index, in the admin's chosen order.
async function colorKeyRows(palette) {
  const labels = await getColorKeyLabels();
  const order = await getColorKeyOrder();
  const rank = (color) => {
    const i = order.indexOf(color.toUpperCase());
    return i === -1 ? order.length + palette.indexOf(color) : i;
  };
  return palette
    .map((color, index) => ({ color, index, label: String(labels[color.toUpperCase()] || '') }))
    .sort((a, b) => rank(a.color) - rank(b.color) || a.index - b.index);
}

// Just the labelled colors - what the key itself shows.
async function colorKeyEntries(palette) {
  return (await colorKeyRows(palette)).filter((r) => r.label);
}

// body: { ['label_' + index]: text } for each palette index, and
// optionally order: "3,0,1,..." - palette indexes in the dragged order.
async function saveColorKey(palette, body) {
  const labels = {};
  palette.forEach((color, i) => {
    const label = String((body && body[`label_${i}`]) || '').trim().slice(0, MAX_LABEL);
    if (label) labels[color.toUpperCase()] = label;
  });
  await setAppSetting(KEY, JSON.stringify(labels));
  if (body && typeof body.order === 'string' && body.order.trim()) {
    const seen = new Set();
    const order = [];
    for (const part of body.order.split(',')) {
      const color = palette[parseInt(part, 10)];
      if (color && !seen.has(color)) {
        seen.add(color);
        order.push(color.toUpperCase());
      }
    }
    await setAppSetting(ORDER_KEY, JSON.stringify(order));
  }
}

// A real request: "Class schedule should show the color key on the page
// on all portals and printing" - the labelled entries for the class
// palette, for every portal's class schedule page and its Print/PDF.
async function scheduleColorKey() {
  const { COLOR_PALETTE } = require('./classSchedule');
  return colorKeyEntries(COLOR_PALETTE);
}

module.exports = { colorKeyRows, colorKeyEntries, saveColorKey, scheduleColorKey };
