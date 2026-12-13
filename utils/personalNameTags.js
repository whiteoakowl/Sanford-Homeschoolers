// Personal name tags (Parent Portal > Name Tags). A real request: themed
// name tags for members to print, titled with "their family school
// management school name" instead of the co-op's, chosen from a dropdown
// on the parent name tag page; the co-op's own design stays there as
// "Co-op Name Tag".
//
// Each theme is a fixed piece of artwork (public/img/name-tag-themes/*.svg)
// with spots for the photo, a name banner and a barcode panel. The text,
// photo, logo and barcode go on top as ordinary badge elements, so the
// shared renderer (public/js/name-tag-render-core.js) draws them and
// badge-autofit.js shrinks long names to fit, the same as every co-op tag.
// Same 3.5 x 2.25 in size as the co-op tag.
const NameTagRenderCore = require('../public/js/name-tag-render-core');
const { createStorageClient } = require('./storage');
const { urlForUpload } = require('./uploadBackend');
const { todayISO } = require('./dates');

const COOP_STYLE = 'coop';

// Colors for the text that sits on each theme's artwork, and which side of
// the school name the logo sits on (matching the reference designs).
const THEMES = [
  { key: 'meadow', label: 'Meadow', logo: 'right', school: '#1f3a5c', name: '#1f3a5c', info: '#1f3a5c', initialsBg: '#e7efd9' },
  { key: 'starry', label: 'Starry Night', logo: 'right', school: '#ffffff', name: '#14204a', info: '#ffffff', initialsBg: '#2a3f7a', initials: '#f7d354' },
  { key: 'rainbow', label: 'Rainbow', logo: 'left', schoolRight: 290, school: '#1f3a5c', name: '#1f3a5c', info: '#1f3a5c', initialsBg: '#f3ecfd' },
  { key: 'forest', label: 'Forest', logo: 'left', school: '#1f3a5c', name: '#1f4d26', info: '#1f3a5c', initialsBg: '#e9f2e4' },
  { key: 'lavender', label: 'Lavender', logo: 'left', schoolRight: 292, school: '#3d2a6e', name: '#3d2a6e', info: '#3d2a6e', initialsBg: '#e6dbf8' },
  { key: 'space', label: 'Outer Space', logo: 'left', schoolRight: 298, school: '#ffffff', name: '#14204a', info: '#ffffff', initialsBg: '#1c2f63', initials: '#7cc8f0' },
];
const THEME_KEYS = THEMES.map((t) => t.key);

const photosClient = createStorageClient();
function photoUrl(key) {
  return key ? urlForUpload({ client: photosClient, bucket: 'member-photos', webDir: '/uploads/members', key }) : null;
}

// August starts a new school year: Dec 2026 -> "2026–2027", Mar 2027 -> "2026–2027".
function schoolYearLabel(iso) {
  const [y, m] = String(iso || todayISO()).split('-').map((n) => parseInt(n, 10));
  const start = m >= 8 ? y : y - 1;
  return `${start}–${start + 1}`;
}

function gradeText(gradeLevel) {
  const g = (gradeLevel || '').trim();
  if (!g) return '';
  return /^\d+(st|nd|rd|th)$/i.test(g) ? `${g} Grade` : g;
}

// Splits a school name over as few lines as keep each one short (at most
// three), breaking between words, e.g. "Sanford / Homeschoolers / Co-op".
function schoolLines(text, maxChars = 13) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return words.join(' ');
  let best = null;
  for (let lines = 1; lines <= Math.min(3, words.length); lines++) {
    const split = bestSplit(words, lines);
    const longest = Math.max(...split.map((l) => l.length));
    if (!best || longest < best.longest) best = { split, longest };
    if (longest <= maxChars) return split.length === 1 ? split[0] : split;
  }
  return best.split.length === 1 ? best.split[0] : best.split;
}

// The way to break words into `lines` lines with the shortest longest line.
function bestSplit(words, lines) {
  if (lines === 1) return [words.join(' ')];
  let best = null;
  for (let i = 1; i <= words.length - lines + 1; i++) {
    const rest = bestSplit(words.slice(i), lines - 1);
    const split = [words.slice(0, i).join(' ')].concat(rest);
    const longest = Math.max(...split.map((l) => l.length));
    if (!best || longest < best.longest) best = { split, longest };
  }
  return best.split;
}

function initialsOf(name) {
  return String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase())
    .slice(0, 2)
    .join('');
}

// The family's school name from Family School Management, or
// "<Family> Homeschool" until one is set.
function schoolNameFor(settings, familyName) {
  if (settings && settings.school_name && settings.school_name.trim()) return settings.school_name.trim();
  const base = String(familyName || '').replace(/\s+family$/i, '').trim();
  return base ? `${base} Family Homeschool` : 'Our Homeschool';
}

function themeLayout(theme, member, { logoUrl }) {
  const photo = photoUrl(member.photo_path);
  const font = 'Baloo 2';
  const logo = theme.logo === 'right'
    ? { x: 266, y: 6, width: 64, height: 58 }
    : { x: 120, y: 6, width: 64, height: 58 };
  const school = theme.logo === 'right'
    ? { x: 124, y: 3, width: 142, height: 64 }
    : { x: 184, y: 3, width: (theme.schoolRight || 328) - 184, height: 64 };
  const elements = [
    { id: 'art', type: 'image', src: `/img/name-tag-themes/${theme.key}.svg`, x: 0, y: 0, width: 336, height: 216, fit: 'cover' },
    photo
      ? { id: 'photo', type: 'image', src: photo, x: 15, y: 39, width: 100, height: 146, fit: 'cover', borderRadius: 8 }
      : { id: 'initials', type: 'text', field: 'initials', x: 15, y: 39, width: 100, height: 146, fontSize: 42, bold: true, color: theme.initials || theme.name, highlight: theme.initialsBg, highlightRadius: 8, fontFamily: font, align: 'center', valign: 'middle' },
    // Artwork that overlaps the photo's edges (vines, sprigs, hearts...).
    { id: 'art-front', type: 'image', src: `/img/name-tag-themes/${theme.key}-front.svg`, x: 0, y: 0, width: 336, height: 216, fit: 'cover' },
    { id: 'logo', type: 'image', src: logoUrl || '/img/name-tag-themes/tree-book.svg', ...logo, fit: 'contain' },
    { id: 'school', type: 'text', field: 'schoolName', ...school, fontSize: 21, bold: true, color: theme.school, fontFamily: font, align: 'center', valign: 'middle', autoFitText: true, lineHeight: 0.98 },
    { id: 'name', type: 'text', field: 'name', x: 142, y: 72, width: 170, height: 40, fontSize: 28, bold: true, color: theme.name, fontFamily: font, align: 'center', valign: 'middle', autoFitText: true },
    { id: 'info', type: 'text', field: 'info', x: 124, y: 117, width: 206, height: 24, fontSize: 15, bold: true, color: theme.info, fontFamily: font, align: 'center', valign: 'middle', autoFitText: true },
    { id: 'barcode', type: 'barcode', x: 146, y: 146, width: theme.key === 'space' ? 154 : 162, height: 39 },
  ];
  return { background: '#ffffff', elements };
}

// { html, bgCss } for one member's tag in the chosen theme - the same
// shape every badge print view takes.
function renderPersonalTag(themeKey, member, { schoolName, logoUrl, today } = {}) {
  const theme = THEMES.find((t) => t.key === themeKey) || THEMES[0];
  const layout = themeLayout(theme, member, { logoUrl });
  const role = member.member_type === 'student' ? gradeText(member.grade_level) : 'Parent';
  const data = {
    schoolName: schoolLines(schoolName),
    name: String(member.name || '').trim(),
    info: [role, schoolYearLabel(today)].filter(Boolean).join(' • '),
    initials: initialsOf(member.name),
    barcodeValue: member.barcode || '',
  };
  return { html: NameTagRenderCore.renderBadgeElements(layout.elements, data), bgCss: NameTagRenderCore.backgroundCss(layout.background, 1) };
}

module.exports = { COOP_STYLE, THEMES, THEME_KEYS, renderPersonalTag, schoolNameFor, schoolYearLabel, schoolLines };
