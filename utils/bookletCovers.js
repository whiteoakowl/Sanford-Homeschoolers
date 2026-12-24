// Booklet cover designs - a real request with two sample sheets: "Use
// these as the cover templates." Six designs (Parent Handbook, Student
// Handbook, Event Guide, Class Catalog, Membership Guide, Resource
// Guide), each in a cream and a white version. The leaves, stars, waves,
// flowers, books and borders are separate pictures (public/img/
// booklet-art/, made by scripts/generate-booklet-art.js) so each one can
// be moved, resized or deleted in the designer; the logo, title and
// tagline stay editable.
const ART = '/img/booklet-art';
const SEAL = `${ART}/seal.png`;
const NAVY = '#1f3d6e';
const GOLD = '#e3a72f';
const TONES = { cream: { label: 'Cream', background: '#fbf4e4' }, white: { label: 'White', background: '#ffffff' } };

let seq = 0;
const id = (p) => { seq += 1; return `${p}-${Date.now().toString(36)}-c${seq}`; };
const R = Math.round;

function art(name, x, y, width, height, opts = {}) {
  return { id: id('image'), type: 'image', src: `${ART}/${name}`, x: R(x), y: R(y), width: R(width), height: R(height), fit: 'contain', ...opts };
}
function box(x, y, width, height, fill) {
  return { id: id('shape'), type: 'shape', shapeType: 'rectangle', x: R(x), y: R(y), width: R(width), height: R(height), fill, borderWidth: 0, borderColor: NAVY, borderRadius: 0, dash: 'solid' };
}
function words(x, y, width, height, value, opts) {
  return { id: id('text'), type: 'text', field: 'custom', text: value, x: R(x), y: R(y), width: R(width), height: R(height), color: NAVY, align: 'center', valign: 'top', ...opts };
}
// The owl seal on a clear background (made from logo-owl.png).
function seal(cx, y, d) {
  return { id: id('image'), type: 'image', src: SEAL, x: R(cx - d / 2), y: R(y), width: R(d), height: R(d), fit: 'contain' };
}

// Title, gold star rule and italic tagline, stacked under the seal.
function titleBlock(cx, top, width, W, title, tagline, opts = {}) {
  // Shrink the title so each designed line (or, with no line breaks, the
  // longest word) fits across without breaking.
  const value = String(title);
  const longest = Math.max(1, ...(value.includes('\n') ? value.split('\n') : value.split(/\s+/)).map((l) => l.length));
  const fs = Math.min(opts.titleSize || W * 0.105, width / (longest * 0.64));
  const perLine = Math.max(4, Math.floor(width / (fs * 0.6)));
  const lines = String(title).split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
  const titleH = R(lines * fs * 1.12 + 6);
  const tagFs = R(W * 0.037);
  const ruleW = Math.min(width * 0.8, W * 0.55);
  const els = [
    words(cx - width / 2, top, width, titleH, title, { fontSize: Math.floor(fs), bold: true, fontFamily: 'Merriweather', lineHeight: 1.12 }),
    art('divider-star.svg', cx - ruleW / 2, top + titleH + W * 0.012, ruleW, ruleW * 0.08),
    words(cx - width / 2, top + titleH + W * 0.012 + ruleW * 0.08 + W * 0.018, width, tagFs * 2.8, tagline, { fontSize: tagFs, italic: true, fontFamily: 'Merriweather', color: '#24324a', lineHeight: 1.3 }),
  ];
  return { els, bottom: top + titleH + W * 0.03 + ruleW * 0.08 + tagFs * 1.4 };
}

// Seal, title, rule and tagline centered in the open space between top
// and bottom (the artwork's edges), a little above the middle.
function stack(cx, top, bottom, width, W, title, tagline, opts = {}) {
  const d = opts.seal || W * 0.52;
  const gap = W * 0.05;
  const probe = titleBlock(cx, 0, width, W, title, tagline, opts);
  const total = d + gap + probe.bottom;
  const y0 = top + Math.max(0, (bottom - top - total) * 0.42);
  const t = titleBlock(cx, y0 + d + gap, width, W, title, tagline, opts);
  return { els: [seal(cx, y0, d), ...t.els], bottom: t.bottom };
}

// W, H: the page. U: the size unit for artwork and type - the page width
// on a half page, a little less on a full page (which is wider for its
// height), so nothing crowds the title.
const DESIGNS = [
  {
    key: 'parent', name: 'Parent Handbook', title: 'Parent\nHandbook', tagline: 'Learn  •  Connect  •  Grow',
    build(W, H, U, tone, title, tagline) {
      const els = [];
      const s = U * 0.2;
      const band = W * 0.25;
      els.push(art('sprig.svg', -U * 0.01, H * 0.005, s, s * 2, { rotation: 200, flipH: true }));
      els.push(art('sprig.svg', W - s, H * 0.005, s, s * 2, { rotation: 160 }));
      els.push(art('star.svg', W * 0.84, H * 0.22, U * 0.04, U * 0.04), art('star.svg', W * 0.1, H * 0.3, U * 0.03, U * 0.03), art('star.svg', W * 0.9, H * 0.33, U * 0.03, U * 0.03));
      if (tone === 'cream') {
        els.push(art('sprig.svg', 0, H * 0.4, s * 0.9, s * 1.8, { flipH: true, rotation: 10 }));
        els.push(art('sprig.svg', W - s * 0.9, H * 0.42, s * 0.9, s * 1.8, { rotation: -10 }));
      } else {
        els.push(art('flower-sprig-gold.svg', W * 0.03, H - band - U * 0.24, U * 0.22, U * 0.25));
        els.push(art('flower-sprig-blue.svg', W * 0.97 - U * 0.22, H - band - U * 0.24, U * 0.22, U * 0.25, { flipH: true }));
      }
      els.push(...stack(W / 2, H * 0.04, H - band - (tone === 'cream' ? U * 0.04 : U * 0.24), W * 0.72, U, title, tagline).els);
      els.push(art('wave-band.svg', 0, H - band, W, band));
      return els;
    },
  },
  {
    key: 'student', name: 'Student Handbook', title: 'Student\nHandbook', tagline: 'Learn  •  Explore  •  Belong',
    build(W, H, U, tone, title, tagline) {
      const band = U * 0.15;
      const els = [box(0, 0, band, H, NAVY)];
      const vineH = band * 0.75 * 6;
      for (let y = -H * 0.02; y < H; y += vineH * 0.98) els.push(art('vine-pale.svg', band * 0.12, y, band * 0.75, vineH));
      els.push(box(band + U * 0.018, 0, Math.max(3, U * 0.009), H, GOLD));
      els.push(art('star.svg', band * 0.62, H * 0.1, U * 0.025, U * 0.025), art('star.svg', band * 0.2, H * 0.55, U * 0.022, U * 0.022));
      const cx = band + (W - band) / 2 + U * 0.01;
      const width = (W - band) * 0.84;
      const bookW = U * 0.38;
      const bookTop = H - bookW * 0.41 - H * 0.04;
      const t = stack(cx, H * 0.04, bookTop - U * 0.06, width, U, title, tagline, { titleSize: U * 0.1, seal: U * 0.48 });
      els.push(...t.els);
      els.push(art('open-book.svg', cx - bookW / 2, bookTop, bookW, bookW * 0.41));
      els.push(art('sprig-small.svg', cx - bookW / 2 - U * 0.17, H - U * 0.27, U * 0.13, U * 0.22, { rotation: -15, flipH: true }));
      els.push(art('sprig-small.svg', cx + bookW / 2 + U * 0.04, H - U * 0.27, U * 0.13, U * 0.22, { rotation: 15 }));
      if (tone === 'cream') els.push(art('star.svg', cx - U * 0.015, t.bottom + U * 0.02, U * 0.03, U * 0.03));
      return els;
    },
  },
  {
    key: 'event', name: 'Event Guide', title: 'Event\nGuide', tagline: 'Classes  •  Activities  •  Community',
    build(W, H, U, tone, title, tagline) {
      const meadow = W * 0.35;
      const els = [art('stars-scatter.svg', W * 0.03, H * 0.03, W * 0.94, Math.min(W * 0.94 * (360 / 410), H - meadow - H * 0.05), { fit: 'cover' })];
      els.push(...stack(W / 2, H * 0.04, H - meadow, W * 0.74, U, title, tagline).els);
      els.push(art('meadow.svg', 0, H - meadow, W, meadow));
      if (tone === 'white') els.push(art('star.svg', W / 2 - U * 0.015, H - meadow - U * 0.05, U * 0.03, U * 0.03));
      return els;
    },
  },
  {
    key: 'catalog', name: 'Class Catalog', title: 'Class\nCatalog', tagline: 'Explore. Learn. Grow.',
    build(W, H, U, tone, title, tagline, size) {
      const els = [];
      if (tone === 'cream') els.push(art(`arch-frame-${size}.svg`, 0, 0, W, H));
      const s = U * 0.17;
      const band = W * 0.25;
      const bw = U * 0.4;
      const booksTop = H - band - bw * 0.4;
      els.push(art('sprig.svg', -U * 0.01, H * 0.005, s, s * 2, { rotation: 200, flipH: true }));
      els.push(art('sprig.svg', W - s, H * 0.005, s, s * 2, { rotation: 160 }));
      els.push(...stack(W / 2, H * 0.06, booksTop - U * 0.03, W * 0.66, U, title, tagline, { seal: U * 0.48 }).els);
      els.push(art('sprig.svg', W * 0.02, H - band - s * 2.1 + U * 0.06, s * 1.05, s * 2.1, { flipH: true, rotation: 8 }));
      els.push(art('sprig.svg', W * 0.98 - s * 1.05, H - band - s * 2.1 + U * 0.06, s * 1.05, s * 2.1, { rotation: -8 }));
      els.push(art('wave-band.svg', 0, H - band, W, band, tone === 'cream' ? {} : { flipH: true }));
      els.push(art('book-stack.svg', W / 2 - bw / 2, booksTop, bw, bw * (120 / 220)));
      return els;
    },
  },
  {
    key: 'membership', name: 'Membership Guide', title: 'Membership\nGuide', tagline: 'Join Our Homeschool Community',
    build(W, H, U, tone, title, tagline) {
      const band = W * 0.25;
      const els = [art('corner-swoosh.svg', 0, 0, W * 0.62, W * 0.62 * 0.65)];
      els.push(art('sprig.svg', -U * 0.02, H * 0.42, U * 0.3, U * 0.6, { flipH: true, rotation: 12 }));
      const t = stack(W / 2 + U * 0.07, H * 0.05, H - band - U * 0.05, W * 0.72, U, title, tagline, { titleSize: U * 0.092, seal: U * 0.46 });
      els.push(...t.els);
      els.push(art('wave-band.svg', 0, H - band, W, band, { flipH: true }));
      if (tone === 'white') els.push(art('star.svg', W / 2 + U * 0.055, t.bottom + U * 0.03, U * 0.03, U * 0.03));
      return els;
    },
  },
  {
    key: 'resource', name: 'Resource Guide', title: 'Resource\nGuide', tagline: 'Tools  •  Tips  •  Support',
    build(W, H, U, tone, title, tagline, size) {
      const els = [art(`${tone === 'cream' ? 'gingham' : 'line'}-frame-${size}.svg`, 0, 0, W, H)];
      const bw = U * 0.44;
      const shelfTop = H - W * 0.12 - bw * 0.44;
      els.push(...stack(W / 2, H * 0.08, shelfTop - U * 0.06, W * 0.66, U, title, tagline, { titleSize: U * 0.1, seal: U * 0.46 }).els);
      els.push(art('bookshelf.svg', W / 2 - bw / 2, shelfTop, bw, bw * 0.44));
      els.push(art('sprig.svg', W / 2 - bw / 2 - U * 0.2, H - W * 0.12 - U * 0.33, U * 0.15, U * 0.3, { flipH: true, rotation: 5 }));
      els.push(art('sprig.svg', W / 2 + bw / 2 + U * 0.05, H - W * 0.12 - U * 0.33, U * 0.15, U * 0.3, { rotation: -5 }));
      return els;
    },
  },
];

function coverLayout(size, designKey, toneKey, { title, tagline } = {}) {
  const design = DESIGNS.find((d) => d.key === designKey) || DESIGNS[0];
  const tone = TONES[toneKey] ? toneKey : 'cream';
  return {
    background: TONES[tone].background,
    elements: design.build(size.width, size.height, Math.min(size.width, size.height * 0.647), tone, title || design.title, tagline == null ? design.tagline : tagline, size.key),
  };
}

// All twelve, for the designer's Templates panel.
function coverTemplates(size) {
  const list = [];
  for (const tone of Object.keys(TONES)) {
    for (const d of DESIGNS) list.push({ name: `${d.name}${tone === 'white' ? ' (white)' : ''}`, layout: coverLayout(size, d.key, tone) });
  }
  return list;
}

module.exports = { DESIGNS, TONES, coverLayout, coverTemplates };
