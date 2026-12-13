// Co-op ID name tag templates for the admin Design Studio (Templates
// panel). A real request: six ready-made co-op name tag designs - three
// landscape, three portrait - in the co-op's own orange and blue, with the
// barcode centered under the member's information.
//
// Each design is a fixed piece of background artwork
// (public/img/name-tag-templates/*.svg, added as a locked image so it
// can't be dragged by accident) plus ordinary, editable badge elements:
// the owl logo, the co-op name, the member photo, name, a grade/position
// pill, the school year and the barcode. Portrait designs set
// layout.orientation = 'portrait' (see NameTagRenderCore.renderBadgeLayout).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CoopIdTemplates = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var NAVY = '#1f4e7a';
  var BLUE = '#2e6da4';
  var ORANGE = '#E7AA7B';
  var PHOTO_BG = '#e6ebf1';
  var SERIF = 'Merriweather';
  var SANS = 'Open Sans';
  var LOGO = '/img/logo-owl.png';
  var SCHOOL = 'Sanford Homeschoolers';

  function art(key, w, h) {
    return { id: 'coop-art', type: 'image', src: '/img/name-tag-templates/' + key + '.svg', x: 0, y: 0, width: w, height: h, fit: 'cover', locked: true };
  }
  function logo(x, y, size) {
    return { id: 'coop-logo', type: 'image', src: LOGO, x: x, y: y, width: size, height: size, fit: 'contain' };
  }
  function text(id, field, x, y, w, h, size, color, more) {
    var el = { id: id, type: 'text', field: field, x: x, y: y, width: w, height: h, fontSize: size, color: color, bold: true, fontFamily: SERIF, align: 'center', valign: 'middle', autoFitText: true };
    for (var k in more || {}) el[k] = more[k];
    return el;
  }
  function custom(id, value, x, y, w, h, size, color, more) {
    var el = text(id, 'custom', x, y, w, h, size, color, more);
    el.text = value;
    return el;
  }
  function box(id, x, y, w, h, fill, more) {
    var el = { id: id, type: 'shape', shapeType: 'roundedRect', x: x, y: y, width: w, height: h, fill: fill, borderWidth: 0, borderColor: NAVY, borderRadius: 0, dash: 'solid' };
    for (var k in more || {}) el[k] = more[k];
    return el;
  }
  // Gray photo box with a border, and the member's photo on top of it
  // (the photo element draws nothing when a member has no photo).
  function photo(x, y, w, h, border, radius) {
    return [
      box('coop-photo-frame', x, y, w, h, PHOTO_BG, { borderWidth: 3, borderColor: border, borderRadius: radius }),
      { id: 'coop-photo', type: 'image', field: 'photo', x: x + 3, y: y + 3, width: w - 6, height: h - 6, fit: 'cover', borderRadius: Math.max(0, radius - 3) },
    ];
  }
  // The pill under the name: grade for students, position for admins,
  // "Parent" for parents.
  function pill(type, x, y, w, h, fill, color) {
    var label = type === 'student'
      ? text('coop-pill-text', 'gradeLine', x, y, w, h, 14, color, { fontFamily: SANS })
      : type === 'admin'
        ? text('coop-pill-text', 'positionLine', x + 6, y, w - 12, h, 14, color, { fontFamily: SANS })
        : custom('coop-pill-text', 'Parent', x, y, w, h, 14, color, { fontFamily: SANS });
    return [box('coop-pill', x, y, w, h, fill, { borderRadius: h / 2 }), label];
  }
  function barcode(x, y, w, h) {
    return { id: 'coop-barcode', type: 'barcode', x: x, y: y, width: w, height: h };
  }

  var DESIGNS = [
    {
      key: 'swoosh',
      name: 'Blue Swoosh',
      build: function (type) {
        return {
          background: '#ffffff',
          elements: [art('swoosh', 336, 216), logo(12, 2, 96)]
            .concat(photo(20, 100, 92, 104, '#ffffff', 12))
            .concat([
              custom('coop-school', SCHOOL, 158, 8, 172, 72, 21, NAVY, { lineHeight: 1.1, autoFitText: false }),
              box('coop-rule', 172, 84, 146, 2.5, ORANGE),
              text('coop-name', 'fullName', 156, 89, 178, 32, 22, NAVY),
            ])
            .concat(pill(type, 182, 124, 128, 24, BLUE, '#ffffff'))
            .concat([
              text('coop-year', 'schoolYear', 170, 150, 152, 20, 14, NAVY),
              box('coop-barcode-bg', 166, 172, 158, 40, '#ffffff', { borderRadius: 4 }),
              barcode(171, 174, 148, 36),
            ]),
        };
      },
    },
    {
      key: 'banner',
      name: 'Mountain Banner',
      build: function (type) {
        return {
          background: '#ffffff',
          elements: [art('banner', 336, 216), logo(2, -2, 102)]
            .concat([custom('coop-school', SCHOOL, 104, 5, 226, 36, 20, '#ffffff', { autoFitText: true })])
            .concat(photo(16, 94, 98, 108, NAVY, 12))
            .concat([text('coop-name', 'fullName', 120, 80, 192, 32, 23, NAVY)])
            .concat(pill(type, 150, 115, 132, 26, ORANGE, NAVY))
            .concat([
              text('coop-year', 'schoolYear', 138, 143, 156, 20, 15, NAVY),
              box('coop-barcode-bg', 138, 166, 156, 44, '#ffffff', { borderRadius: 4 }),
              barcode(142, 169, 148, 38),
            ]),
        };
      },
    },
    {
      key: 'diagonal',
      name: 'Corner Stripes',
      build: function (type) {
        return {
          background: '#ffffff',
          elements: [art('diagonal', 336, 216), logo(34, 2, 100)]
            .concat(photo(24, 104, 98, 98, NAVY, 12))
            .concat([
              custom('coop-school', SCHOOL, 148, 8, 182, 72, 22, NAVY, { lineHeight: 1.1, autoFitText: false }),
              box('coop-rule', 160, 86, 164, 2.5, ORANGE),
              text('coop-name', 'fullName', 148, 91, 188, 32, 22, NAVY),
            ])
            .concat(pill(type, 180, 126, 124, 24, BLUE, '#ffffff'))
            .concat([
              text('coop-year', 'schoolYear', 166, 151, 152, 20, 14, NAVY),
              box('coop-barcode-bg', 168, 172, 148, 40, '#ffffff', { borderRadius: 4 }),
              barcode(172, 174, 140, 36),
            ]),
        };
      },
    },
    {
      key: 'laurel',
      name: 'Navy Leaves',
      portrait: true,
      build: function (type) {
        return {
          orientation: 'portrait',
          background: NAVY,
          elements: [art('laurel', 216, 336), logo(58, 0, 100)]
            .concat([
              custom('coop-school', SCHOOL, 8, 98, 200, 22, 17, '#ffffff'),
              box('coop-rule', 70, 124, 76, 2, ORANGE),
            ])
            .concat(photo(60, 134, 96, 92, '#ffffff', 12))
            .concat([text('coop-name', 'fullName', 8, 229, 200, 26, 21, NAVY)])
            .concat(pill(type, 46, 257, 124, 22, ORANGE, NAVY))
            .concat([
              text('coop-year', 'schoolYear', 40, 281, 136, 18, 14, NAVY),
              barcode(32, 301, 152, 31),
            ]),
        };
      },
    },
    {
      key: 'stripes',
      name: 'Side Stripes',
      portrait: true,
      build: function (type) {
        return {
          orientation: 'portrait',
          background: '#ffffff',
          elements: [art('stripes', 216, 336), logo(58, 2, 100)]
            .concat([
              custom('coop-school', SCHOOL, 34, 93, 148, 38, 16, NAVY, { lineHeight: 1.1, autoFitText: false }),
            ])
            .concat(photo(62, 138, 92, 94, NAVY, 12))
            .concat([text('coop-name', 'fullName', 34, 236, 148, 26, 20, NAVY)])
            .concat(pill(type, 46, 263, 124, 22, NAVY, '#ffffff'))
            .concat([
              text('coop-year', 'schoolYear', 40, 287, 136, 17, 14, NAVY),
              barcode(38, 305, 140, 28),
            ]),
        };
      },
    },
    {
      key: 'crystals',
      name: 'Starry Crystals',
      portrait: true,
      build: function (type) {
        return {
          orientation: 'portrait',
          background: NAVY,
          elements: [art('crystals', 216, 336), logo(0, 0, 98)]
            .concat([custom('coop-school', SCHOOL, 92, 32, 116, 52, 14.5, '#ffffff', { lineHeight: 1.15, autoFitText: false })])
            .concat(photo(58, 96, 100, 106, '#ffffff', 14))
            .concat([text('coop-name', 'fullName', 14, 207, 188, 28, 21, '#ffffff')])
            .concat(pill(type, 50, 238, 116, 23, ORANGE, NAVY))
            .concat([
              text('coop-year', 'schoolYear', 40, 263, 136, 18, 14, '#ffffff'),
              box('coop-barcode-bg', 28, 285, 160, 45, '#ffffff', { borderRadius: 10 }),
              barcode(36, 289, 144, 37),
            ]),
        };
      },
    },
  ];

  function build(key, type) {
    for (var i = 0; i < DESIGNS.length; i++) if (DESIGNS[i].key === key) return DESIGNS[i].build(type);
    return null;
  }

  return { DESIGNS: DESIGNS, build: build, COLORS: { navy: NAVY, blue: BLUE, orange: ORANGE } };
});
