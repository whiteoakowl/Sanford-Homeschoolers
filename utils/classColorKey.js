// A real request: "Be able to create a color key on the class schedule
// page. This will also show up in print. Colors should match the colors
// available for classes." One co-op-wide label per class palette color
// (utils/classSchedule.js's COLOR_PALETTE), kept in app_settings. Only
// colors that were given a label show in the key.
const { appSetting, setAppSetting } = require('./appSettings');

const KEY = 'class_color_key';
const MAX_LABEL = 60;

async function getColorKeyLabels() {
  try {
    const parsed = JSON.parse((await appSetting(KEY, '{}')) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Every palette color with its label ('' when none), in palette order.
async function colorKeyRows(palette) {
  const labels = await getColorKeyLabels();
  return palette.map((color) => ({ color, label: String(labels[color.toUpperCase()] || '') }));
}

// Just the labelled colors - what the key itself shows.
async function colorKeyEntries(palette) {
  return (await colorKeyRows(palette)).filter((r) => r.label);
}

// body: { ['label_' + index]: text } for each palette index.
async function saveColorKey(palette, body) {
  const labels = {};
  palette.forEach((color, i) => {
    const label = String((body && body[`label_${i}`]) || '').trim().slice(0, MAX_LABEL);
    if (label) labels[color.toUpperCase()] = label;
  });
  await setAppSetting(KEY, JSON.stringify(labels));
}

// A real request: "Class schedule should show the color key on the page
// on all portals and printing" - the labelled entries for the class
// palette, for every portal's class schedule page and its Print/PDF.
async function scheduleColorKey() {
  const { COLOR_PALETTE } = require('./classSchedule');
  return colorKeyEntries(COLOR_PALETTE);
}

module.exports = { colorKeyRows, colorKeyEntries, saveColorKey, scheduleColorKey };
