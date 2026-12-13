// Shared Schedule Card layout constants and defaults - the Schedule Card
// equivalent of utils/nameTagBadge.js. Same physical dimensions and
// element shape as a name tag (see that file for the element format), so
// shapes/fonts are reused directly rather than redefined.
const { SHAPE_TYPES, FONT_FAMILIES } = require('./nameTagBadge');

// 3.5in x 2.25in (landscape) at 96dpi - same card stock size as a name tag.
const CARD_WIDTH = 336;
const CARD_HEIGHT = 216;

// Fields available to place on the card. The two schedule fields are
// tables (exactly 4 rows), not plain text - see FONT_FAMILIES usage in
// the editor for how a table element's properties differ from a text
// element's.
const FIELDS = [
  { field: 'name', label: 'Member Name' },
  { field: 'allergy', label: 'Allergy' },
  { field: 'primaryParentPhone', label: 'Primary Parent Phone' },
];
const TABLE_FIELDS = [
  { field: 'mondaySchedule', label: 'Monday Schedule', day: 'monday' },
  { field: 'wednesdaySchedule', label: 'Wednesday Schedule', day: 'wednesday' },
];

// One shared layout for every member - the member's allergy (if any) top
// left in red, matching how the name tag's own Allergies field is styled,
// with the family's primary parent phone on the same line at the right,
// then both day tables stacked one above the other (full card width each)
// rather than side by side. Freeing that second row gives both tables
// more height to work with, so a full 4-row table has real room instead
// of being squeezed - see tableColumnWidths in name-tag-render-core.js
// for how each table's own column widths adapt to fit their content
// within that fixed box. The card's own size (CARD_WIDTH/CARD_HEIGHT)
// never changes.
//
// A real request: "make sure there is some space division between
// Monday and Wednesday schedule. Expand the schedule grids just a bit
// still leaving a strong boarder of space to help with any print
// issues." The two tables used to sit just 2px apart (wed-label started
// essentially right against mon-table's own bottom edge, reading as one
// continuous grid rather than two days), with an uneven 5/8/8px margin
// on top/sides/bottom. A uniform 6px margin on every edge frees a little
// extra width for both tables (320->324) while still leaving the same
// kind of solid border print-shrink-to-fit relies on elsewhere; trimming
// the header row and the two day labels by a couple px each (autoFitText
// only ever shrinks a field to fit its box's WIDTH, and badge-autofit.js's
// own real-browser height correction already guards every field against
// clipping regardless - see name-tag-render-core.js's fitFontSize) funds
// both a genuinely wider Monday/Wednesday gap (2px -> 7px) and a little
// extra height on each table, with the outer border left just as solid
// as before.
// A real request (with a picture of a two-day card): "Change the schedule
// card for the back of the name tag to look like this but with orange and
// blue" - Monday in a soft blue panel and Wednesday in a soft orange one,
// side by side, each with a round calendar badge, the day in capitals,
// CLASS / TIME / LOCATION titles and four numbered rows (tableStyle
// 'cards' in public/js/name-tag-render-core.js); the allergy line in red
// under them; and a rounded PARENT PHONE bar with a phone icon along the
// bottom (shown only on a student's card - a parent's own card has no
// parent phone). designVersion marks a saved template as already on this
// look (db/bootstrapPg.js moves older saved templates onto it once).
const SCHEDULE_BLUE = '#1f5fa8';
const SCHEDULE_ORANGE = '#d9731f';
const DEFAULT_LAYOUT = {
  designVersion: 2,
  background: '#ffffff',
  backgroundOpacity: 1,
  elements: [
    { id: 'mon-table', type: 'table', tableStyle: 'cards', field: 'mondaySchedule', dayLabel: 'Monday', x: 6, y: 6, width: 159, height: 160, fontSize: 7, accentColor: SCHEDULE_BLUE, tintColor: '#e8f0fa', borderColor: '#000000', headerColor: '#eaf4fd' },
    { id: 'wed-table', type: 'table', tableStyle: 'cards', field: 'wednesdaySchedule', dayLabel: 'Wednesday', x: 171, y: 6, width: 159, height: 160, fontSize: 7, accentColor: SCHEDULE_ORANGE, tintColor: '#fdefe2', borderColor: '#000000', headerColor: '#fdefe2' },
    { id: 'allergy', type: 'text', field: 'allergy', x: 8, y: 168, width: 320, height: 11, fontSize: 8, color: '#dc2626', bold: true, align: 'center', valign: 'middle', autoFitText: true },
    { id: 'parent-phone', type: 'text', field: 'primaryParentPhone', x: 6, y: 181, width: 324, height: 29, fontSize: 10, color: SCHEDULE_BLUE, bold: true, align: 'center', valign: 'middle', textCase: 'uppercase', letterSpacing: 0.2, highlight: '#fdefe2', highlightRadius: 9, icon: 'phone', iconColor: SCHEDULE_ORANGE, autoFitText: true },
  ],
};

module.exports = { CARD_WIDTH, CARD_HEIGHT, FIELDS, TABLE_FIELDS, SHAPE_TYPES, FONT_FAMILIES, DEFAULT_LAYOUT };
