'use strict';

// Booklet cover templates, made from the club's own cover sheets. Each cover
// is the original artwork (public/img/booklet-covers/<design>-<tone>-<size>.jpg)
// with the title and tagline wording taken out, plus editable title and
// tagline text laid back in the same place. The divider under the title is a
// separate picture (<design>-<tone>-rule.png) so it can move with the text.
// bookletCoverMeta.json holds where the title, tagline and divider sat on
// each cover, as fractions of the page.

const META = require('./bookletCoverMeta.json');

const DIR = '/img/booklet-covers';
const NAVY = '#1f3d6e';
const TONES = { cream: { label: 'Cream', background: '#fbf4e4' }, white: { label: 'White', background: '#ffffff' } };

const DESIGNS = [
  { key: 'parent', name: 'Parent Handbook', title: 'Parent\nHandbook', tagline: 'Learn  •  Connect  •  Grow' },
  // The left vine band takes about a quarter of the page.
  { key: 'student', name: 'Student Handbook', title: 'Student\nHandbook', tagline: 'Learn  •  Explore  •  Belong', left: 0.27 },
  { key: 'event', name: 'Event Guide', title: 'Event\nGuide', tagline: 'Classes  •  Activities  •  Community' },
  { key: 'catalog', name: 'Class Catalog', title: 'Class\nCatalog', tagline: 'Explore. Learn. Grow.' },
  { key: 'membership', name: 'Membership Guide', title: 'Membership\nGuide', tagline: 'Join Our Homeschool Community', left: 0.16 },
  { key: 'resource', name: 'Resource Guide', title: 'Resource\nGuide', tagline: 'Tools  •  Tips  •  Support' },
];

let seq = 0;
const id = (p) => { seq += 1; return `${p}-${Date.now().toString(36)}-c${seq}`; };
const R = Math.round;

function text(x, y, width, height, value, opts) {
  return { id: id('text'), type: 'text', field: 'custom', text: value, x: R(x), y: R(y), width: R(width), height: R(height), color: NAVY, align: 'center', valign: 'top', fontFamily: 'Merriweather', ...opts };
}

function coverLayout(size, designKey, toneKey, { title, tagline } = {}) {
  const design = DESIGNS.find((d) => d.key === designKey) || DESIGNS[0];
  const tone = TONES[toneKey] ? toneKey : 'cream';
  const sizeKey = size.key === 'full' ? 'full' : 'half';
  const meta = META[`${design.key}-${tone}-${sizeKey}`];
  const W = size.width;
  const H = size.height;
  const value = title || design.title;
  const tag = tagline == null ? design.tagline : tagline;

  // Text area: centred on where the original title sat, as wide as the
  // artwork allows.
  const [tx0, ty0, tx1, ty1] = meta.title;
  const cx = ((tx0 + tx1) / 2) * W;
  const leftLimit = (design.left || 0.09) * W;
  const half = Math.min(cx - leftLimit, W * 0.95 - cx);
  const width = half * 2;

  // The original titles are two lines; size the text to match, then shrink
  // it if a line is too long to fit across.
  const lines = String(value).split('\n');
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const fs = Math.floor(Math.min(((ty1 - ty0) * H) / 1.95, width / (longest * 0.7)));
  const titleTop = ty0 * H - fs * 0.22;
  const titleH = R(Math.max(lines.length, 1) * fs * 1.08 + fs * 0.3);

  // The tagline sits under the title at about a third of its size (the
  // white sheet's measurements are the cleanest, so both tones use them).
  const gy0 = meta.tagline[1];
  const white = META[`${design.key}-white-${sizeKey}`].tagline;
  const tagFs = Math.max(10, Math.floor(Math.min(((white[3] - white[1]) * H) / 1.0, W * 0.048)));
  const gcx = cx;
  const tagHalf = half;

  const elements = [
    { id: id('image'), type: 'image', src: `${DIR}/${design.key}-${tone}-${sizeKey}.jpg`, x: 0, y: 0, width: W, height: H, fit: 'cover' },
  ];
  if (meta.rule) {
    const [rx0, ry0, rx1, ry1] = meta.rule;
    elements.push({ id: id('image'), type: 'image', src: `${DIR}/${design.key}-${tone}-rule.png`, x: R(rx0 * W), y: R(ry0 * H), width: R((rx1 - rx0) * W), height: Math.max(4, R((ry1 - ry0) * H)), fit: 'contain' });
  }
  elements.push(text(cx - half, titleTop, width, titleH, value, { fontSize: fs, bold: true, lineHeight: 1.08 }));
  if (tag) elements.push(text(gcx - tagHalf, gy0 * H - tagFs * 0.3, tagHalf * 2, R(tagFs * 1.6), tag, { fontSize: tagFs, italic: true, color: '#24324a', lineHeight: 1.3 }));

  return { background: TONES[tone].background, elements };
}

function coverTemplates(size) {
  const list = [];
  for (const tone of Object.keys(TONES)) {
    for (const d of DESIGNS) list.push({ name: `${d.name}${tone === 'white' ? ' (white)' : ''}`, layout: coverLayout(size, d.key, tone) });
  }
  return list;
}

module.exports = { DESIGNS, TONES, coverLayout, coverTemplates };
