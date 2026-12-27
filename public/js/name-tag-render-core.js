// Single source of truth for turning a badge layout ({ background,
// backgroundOpacity, elements }) into markup. Used by BOTH the design
// editor canvas (browser, builds innerHTML) and the print routes (Node,
// builds the same HTML string server-side via require()) so what you
// design is guaranteed to be exactly what prints - no separate
// hand-duplicated rendering path to keep in sync.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.NameTagRenderCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VALIGN_FLEX = { top: 'flex-start', middle: 'center', bottom: 'flex-end' };

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function num(n, fallback) {
    return typeof n === 'number' && !isNaN(n) ? n : fallback;
  }

  function hexToRgb(hex) {
    var m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
    if (!m) return { r: 255, g: 255, b: 255 };
    return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
  }

  // Turns { background, backgroundOpacity } into a CSS background-color -
  // opacity 0 renders fully transparent (the editor's checkerboard shows
  // through), used both for the live canvas and the printed badge.
  // Only plain color values are ever written into style attributes from a
  // saved layout - anything else falls back.
  function safeColor(value, fallback) {
    var v = String(value == null ? '' : value).trim();
    if (/^#[0-9a-f]{3,8}$/i.test(v) || /^rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(,\s*[\d.]+\s*)?\)$/i.test(v) || v === 'transparent') return v;
    return fallback;
  }

  function clampNum(n, min, max, fallback) {
    var v = typeof n === 'number' && !isNaN(n) ? n : fallback;
    return Math.max(min, Math.min(max, v));
  }

  // { from, to, angle } -> a CSS linear-gradient, or null when unset.
  function gradientCss(g) {
    if (!g || !g.from || !g.to) return null;
    return 'linear-gradient(' + clampNum(g.angle, 0, 360, 135) + 'deg, ' + safeColor(g.from, '#ffffff') + ' 0%, ' + safeColor(g.to, '#ffffff') + ' 100%)';
  }

  // A design's own background: a gradient (backgroundGradient) wins over
  // the plain color when set.
  function backgroundCss(background, backgroundOpacity, backgroundGradient) {
    var gradient = gradientCss(backgroundGradient);
    if (gradient) return gradient;
    background = safeColor(background, '#ffffff');
    var opacity = backgroundOpacity == null ? 1 : backgroundOpacity;
    if (opacity >= 1) return background || '#ffffff';
    var rgb = hexToRgb(background || '#ffffff');
    return 'rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',' + opacity + ')';
  }

  function elementBaseStyle(el) {
    var rotation = num(el.rotation, 0);
    var opacity = el.opacity == null ? 1 : el.opacity;
    var style =
      'left:' + el.x + 'px; top:' + el.y + 'px; width:' + el.width + 'px; height:' + el.height + 'px; opacity:' + opacity + ';';
    var transforms = [];
    if (rotation) transforms.push('rotate(' + rotation + 'deg)');
    if (el.flipH) transforms.push('scaleX(-1)');
    if (el.flipV) transforms.push('scaleY(-1)');
    if (transforms.length) style += ' transform: ' + transforms.join(' ') + ';';
    // Text gets text-shadow instead (see renderTextEl).
    if (el.shadow && el.type !== 'text') style += ' filter: drop-shadow(' + shadowParts(el.shadow) + ');';
    return style;
  }

  function shadowParts(sh) {
    return clampNum(sh.x, -50, 50, 2) + 'px ' + clampNum(sh.y, -50, 50, 2) + 'px ' + clampNum(sh.blur, 0, 50, 4) + 'px ' + safeColor(sh.color, 'rgba(0,0,0,0.35)');
  }

  // SVG gradient for a shape's fill, as a <defs> block plus the fill
  // attribute that points at it.
  function svgGradient(el) {
    var g = el.fillGradient;
    if (!g || !g.from || !g.to) return null;
    var id = 'grad-' + String(el.id || 'x').replace(/[^a-z0-9_-]/gi, '');
    var a = (clampNum(g.angle, 0, 360, 135) - 90) * Math.PI / 180;
    var x1 = 50 - Math.cos(a) * 50, y1 = 50 - Math.sin(a) * 50, x2 = 50 + Math.cos(a) * 50, y2 = 50 + Math.sin(a) * 50;
    return {
      defs: '<defs><linearGradient id="' + id + '" x1="' + x1.toFixed(1) + '%" y1="' + y1.toFixed(1) + '%" x2="' + x2.toFixed(1) + '%" y2="' + y2.toFixed(1) + '%">' +
        '<stop offset="0%" stop-color="' + safeColor(g.from, '#ffffff') + '"/><stop offset="100%" stop-color="' + safeColor(g.to, '#ffffff') + '"/></linearGradient></defs>',
      fill: 'url(#' + id + ')',
    };
  }

  function pointsToStr(points) {
    return points.map(function (p) { return p[0].toFixed(2) + ',' + p[1].toFixed(2); }).join(' ');
  }

  function starPoints(w, h) {
    var cx = w / 2, cy = h / 2, outerR = Math.min(w, h) / 2, innerR = outerR * 0.382;
    var pts = [];
    for (var i = 0; i < 10; i++) {
      var r = i % 2 === 0 ? outerR : innerR;
      var angle = (Math.PI / 5) * i - Math.PI / 2;
      pts.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
    }
    return pointsToStr(pts);
  }

  function regularPolygonPoints(w, h, sides) {
    var cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2;
    var pts = [];
    for (var i = 0; i < sides; i++) {
      var angle = ((2 * Math.PI) / sides) * i - Math.PI / 2;
      pts.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
    }
    return pointsToStr(pts);
  }

  function arrowPoints(w, h) {
    var shaftTop = h * 0.3, shaftBottom = h * 0.7, headW = Math.min(w * 0.4, h);
    return pointsToStr([
      [0, shaftTop], [w - headW, shaftTop], [w - headW, 0],
      [w, h / 2], [w - headW, h], [w - headW, shaftBottom], [0, shaftBottom],
    ]);
  }

  function dashArrayFor(dash, borderWidth) {
    var bw = borderWidth || 2;
    if (dash === 'dashed') return 'stroke-dasharray="' + Math.max(6, bw * 3) + ' ' + Math.max(4, bw * 2) + '"';
    if (dash === 'dotted') return 'stroke-dasharray="' + Math.max(2, bw) + ' ' + Math.max(4, bw * 2) + '"';
    return '';
  }

  // Given a shape element's true width/height, returns the inner SVG markup
  // (rect/ellipse/polygon/line) for its shapeType. Falls back to inferring
  // a type from old-format saved shapes that predate the shapeType field
  // (a circle used to be borderRadius:999, a line used to be height:4).
  function shapeMarkup(el) {
    var w = el.width, h = el.height;
    var shapeType = el.shapeType || (el.borderRadius >= 999 ? 'circle' : h <= 6 ? 'line' : 'rectangle');
    var borderWidth = num(el.borderWidth, 0);
    var fill = el.fill && el.fill !== 'transparent' ? safeColor(el.fill, 'none') : 'none';
    var gradient = shapeType !== 'line' ? svgGradient(el) : null;
    var fillAttr = 'fill="' + esc(gradient ? gradient.fill : fill) + '"';
    var strokeAttr = borderWidth > 0 ? 'stroke="' + esc(el.borderColor || '#1c2530') + '" stroke-width="' + borderWidth + '"' : 'stroke="none"';
    var dashAttr = dashArrayFor(el.dash, borderWidth);
    var inset = borderWidth / 2;

    switch (shapeType) {
      case 'roundedRect':
        return '<rect x="' + inset + '" y="' + inset + '" width="' + Math.max(0, w - borderWidth) + '" height="' + Math.max(0, h - borderWidth) + '" rx="' + num(el.borderRadius, 14) + '" ' + fillAttr + ' ' + strokeAttr + ' ' + dashAttr + '/>';
      case 'circle':
      case 'ellipse':
        return '<ellipse cx="' + w / 2 + '" cy="' + h / 2 + '" rx="' + Math.max(0, w / 2 - inset) + '" ry="' + Math.max(0, h / 2 - inset) + '" ' + fillAttr + ' ' + strokeAttr + ' ' + dashAttr + '/>';
      case 'triangle':
        return '<polygon points="' + pointsToStr([[w / 2, inset], [w - inset, h - inset], [inset, h - inset]]) + '" ' + fillAttr + ' ' + strokeAttr + ' ' + dashAttr + '/>';
      case 'diamond':
        return '<polygon points="' + pointsToStr([[w / 2, inset], [w - inset, h / 2], [w / 2, h - inset], [inset, h / 2]]) + '" ' + fillAttr + ' ' + strokeAttr + ' ' + dashAttr + '/>';
      case 'star':
        return '<polygon points="' + starPoints(w, h) + '" ' + fillAttr + ' ' + strokeAttr + ' ' + dashAttr + '/>';
      case 'polygon':
        return '<polygon points="' + regularPolygonPoints(w, h, 6) + '" ' + fillAttr + ' ' + strokeAttr + ' ' + dashAttr + '/>';
      case 'arrow':
        return '<polygon points="' + arrowPoints(w, h) + '" ' + fillAttr + ' ' + strokeAttr + ' ' + dashAttr + '/>';
      case 'line':
        return '<line x1="0" y1="' + h / 2 + '" x2="' + w + '" y2="' + h / 2 + '" stroke="' + esc(fill !== 'none' ? fill : el.borderColor || '#1c2530') + '" stroke-width="' + (borderWidth || h || 4) + '" stroke-linecap="round" ' + dashAttr + '/>';
      case 'rectangle':
      default:
        return '<rect x="' + inset + '" y="' + inset + '" width="' + Math.max(0, w - borderWidth) + '" height="' + Math.max(0, h - borderWidth) + '" ' + fillAttr + ' ' + strokeAttr + ' ' + dashAttr + '/>';
    }
  }

  // Rough "does this text fit on one line at this font size" estimate -
  // there's no real text-measurement API available in both the browser
  // editor AND the Node print route this same module runs in, so this
  // approximates each character as a fraction of the font size (wider
  // for bold) rather than laying it out for real. Good enough to catch
  // "Alexandria Montgomery-Whitfield" overflowing a name tag sized for
  // "Sam Lee" and scale it back down for the FIRST paint; exact kerning
  // isn't the point, because it isn't the last word either - a real
  // browser's actual glyph widths (and whichever webfont is actually
  // loaded - see public/js/badge-autofit.js's own comment) can still
  // disagree with this estimate, and disagreeing in the "should have
  // shrunk more" direction is exactly the failure a real bug report hit:
  // a name tag that looked fine in this estimate still wrapped onto a
  // second line and got clipped by the box's fixed height. So this is
  // only ever the STARTING guess; renderTextEl below forces autoFitText
  // onto a single line (no wrap to clip) and badge-autofit.js's real
  // browser measurement corrects the font size further down if this
  // estimate still wasn't small enough - the two together are what
  // actually guarantee "always fits," not this function alone.
  var AVG_CHAR_WIDTH_RATIO = { regular: 0.56, bold: 0.62 };
  var MIN_FONT_SIZE_RATIO = 0.55;

  function fitFontSize(text, el) {
    var baseFontSize = num(el.fontSize, 14);
    if (!text) return baseFontSize;
    var ratio = el.bold ? AVG_CHAR_WIDTH_RATIO.bold : AVG_CHAR_WIDTH_RATIO.regular;
    var available = Math.max(10, num(el.width, 100) - 6);
    var estimated = text.length * baseFontSize * ratio + text.length * num(el.letterSpacing, 0);
    if (estimated <= available) return baseFontSize;
    var scaled = baseFontSize * (available / estimated);
    var minFontSize = Math.max(7, baseFontSize * MIN_FONT_SIZE_RATIO);
    return Math.max(minFontSize, Math.round(scaled * 10) / 10);
  }

  // A bound field's value is normally a plain string (one line). The one
  // exception is a field like setupCleanupDays (utils/nameTagData.js's
  // setupCleanupJobLabels) that hands back an ARRAY of lines - a real
  // request: a parent's Monday and Wednesday setup/cleanup jobs should
  // "share a text space" (one shared element/box) instead of sitting as
  // two separately-positioned elements, while still reading as two
  // distinct, individually labeled lines rather than being smashed onto
  // one. renderTextEl below treats every field uniformly as "however many
  // lines it hands back" (1 for everything else, 2 here) rather than
  // having a separate code path just for this one field.
  function textLines(el, data) {
    var value = el.field === 'custom' ? (el.text || '') : (data && data[el.field]);
    if (Array.isArray(value)) return value.length ? value : [''];
    return [value || ''];
  }

  // A small round icon in front of a text field (el.icon, colored
  // el.iconColor) - the schedule card's phone bar. A field with an icon
  // and nothing to say (a parent's own card has no parent phone) draws
  // nothing at all, not an empty bar.
  var TEXT_ICONS = {
    phone: '<svg viewBox="0 0 24 24" style="width:56%; height:56%; display:block;" fill="#ffffff"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/></svg>',
  };
  function renderTextEl(el, data) {
    var lines = textLines(el, data);
    var icon = el.icon && TEXT_ICONS[el.icon] ? TEXT_ICONS[el.icon] : '';
    if (icon && !lines.join('').trim()) return '<div class="badge-el badge-el-text" data-id="' + esc(el.id) + '" data-type="text" style="' + elementBaseStyle(el) + '"></div>';
    var multiline = lines.length > 1;
    var valign = VALIGN_FLEX[el.valign] || 'center';
    var align = el.align || 'center';
    var deco = [];
    if (el.underline) deco.push('underline');
    if (el.strikethrough) deco.push('line-through');
    var fontFamily = el.fontFamily ? "'" + String(el.fontFamily).replace(/'/g, '') + "', sans-serif" : 'inherit';
    // A single-line field centers itself vertically within the box
    // (align-items on the flex row); a multi-line field instead stacks
    // its lines top-to-bottom (flex-direction:column) and centers/aligns
    // that whole stack, same valign meaning either way. A real request
    // (admin name tags with two stacked position titles): the stacked
    // lines should read as visually distinct entries "with a space
    // between," not touching - a small fixed gap rather than something
    // font-size-relative, since public/js/badge-autofit.js's own height
    // correction already measures box.scrollHeight (which includes this
    // gap) as ground truth and shrinks further if the gap ever pushes a
    // tight box past its own height, so a fixed value can't cause an
    // otherwise-avoidable clip.
    var highlight = el.highlight ? safeColor(el.highlight, null) : null;
    var style = elementBaseStyle(el) + ' display:flex; font-family:' + fontFamily + ';' +
      (highlight ? ' background:' + highlight + '; border-radius:' + clampNum(el.highlightRadius, 0, 200, 6) + 'px; padding:0 4px; box-sizing:border-box;' : '') +
      (multiline ? ' flex-direction:column; justify-content:' + valign + '; gap:4px;' : ' align-items:' + valign + ';');
    // A real request: "can we not update the template so these features
    // of wrap text and shrink to fit will always work no matter what we
    // create?" - autoFitText/autoFitWrap used to be per-element flags
    // that had to be explicitly set (by hand, or by a one-time DB
    // backfill) on every saved template - which is exactly why this kept
    // recurring: a template saved before a flag existed, or a field
    // nobody remembered to flag, silently clipped instead of shrinking.
    // Every BOUND field (anything except the two exceptions below - see
    // FIELDS_BY_TYPE in utils/nameTagBadge.js for the full list per badge
    // type: name, adminPosition, gradeLevel, allergies, setupCleanupDays,
    // memberCode, ...) now always gets autofit+wrap, derived from what the
    // field IS rather than from data that can go stale - true for any
    // current field, and for any future one added to FIELDS_BY_TYPE with
    // zero extra work. Two fields keep the old opt-in toggle (see name-
    // tag-editor.js's "Auto-fit text" checkbox, which now only shows for
    // these) instead of being forced on:
    //   - 'custom' text - an admin's own typed label/caption on the
    //     canvas, not real member/badge data whose length varies member to
    //     member, so a deliberately fixed size is a genuinely different
    //     case from a data field.
    //   - 'description' (the Setup/Cleanup badge's Task text, and the
    //     Custom badge's own Description) - a real, EXPLICIT prior
    //     request: "do not reduce the font size to keep it all on one
    //     line... simply continue the task description on the next line
    //     below it" (test/routes-admin-misc-badges-print.test.js). Unlike
    //     every other field here, this one is genuinely long-form prose
    //     where shrinking to force a fit can land on illegibly tiny text -
    //     the deliberate choice for THIS field is "wrap at a fixed,
    //     readable size, let the box grow instead" over "always fits, at
    //     whatever size that takes."
    var isBoundField = el.field !== 'custom' && el.field !== 'description';
    var autoFit = isBoundField || !!el.autoFitText;
    // autoFitWrap: lets the line actually wrap instead of forcing
    // nowrap+ellipsis - the fix for a real bug report, live screenshot: a
    // long single Admin Position ("Community Service Coordinator")
    // wrapped onto 2-3 lines and got clipped at the box's own top edge,
    // because plain autoFitText alone forces a field onto ONE
    // ever-shrinking line (right for Name, wrong for a position title -
    // "the admin positions should never be more than two stacked text
    // lines" is a request for real wrap, not endless shrinking).
    //
    // A real regression this caused, the very next morning: this used to
    // read `isBoundField || ...`, forcing wrap onto EVERY bound field
    // including 'name' and 'gradeLevel' - directly contradicting this
    // comment's own "right for Name" reasoning two lines above. Both of
    // those fields' values (utils/nameTagData.js's splitNameLines/
    // gradeLevelLabel) are deliberately pre-split into short, single-word-
    // ish lines ("Alexandria" / "Montgomery-Whitfield", "3rd" / "Grade")
    // specifically so each line can grow into a BIGGER single-line font
    // (see splitNameLines's own comment) - wrap mode instead starts each
    // line at its full configured fontSize with NO width pre-shrink
    // (badge-autofit.js's shrinkToFit skips computeLineFontSize for a
    // wrap-mode box on purpose), relying entirely on the box's fixed
    // HEIGHT to notice an overflow and shrink back down. For a name/grade
    // box sized for exactly its normal 1-2 lines, a single long unbroken
    // word wrapping mid-word inflates the line count before any shrink
    // ever kicks in, and the result is worse, not better, than the old
    // "just shrink it, one line, no matter how small" behavior these two
    // fields were always designed around. Name and Grade Level are
    // excluded here for that reason - every OTHER bound field (adminPosition,
    // allergies, setupCleanupDays, memberCode, and any future field) keeps
    // the "always wrap" default, same "no matter what we create" reasoning
    // as above; a 'custom' caption with autoFitText on can still opt into
    // wrap via its own el.autoFitWrap. public/js/badge-autofit.js's real-
    // browser height correction (already proven for 2+ actual stacked
    // positions) is what keeps however many lines any of this wraps to
    // inside the box, shrinking the font until they fit.
    var NEVER_WRAP_FIELDS = { name: true, gradeLevel: true, fullName: true, gradeLine: true, positionLine: true, schoolYear: true };
    var autoFitWrap = (isBoundField && !NEVER_WRAP_FIELDS[el.field]) || (autoFit && !!el.autoFitWrap);
    // autoFitText's whole point (outside of autoFitWrap) is "stay on one
    // line, never clip" - a wrapped second line would just get cut off by
    // this element's own overflow:hidden (see public/css/styles.css's
    // .badge-el-text) since the box height never grows to fit a wrap.
    // Forcing nowrap here turns "wraps then gets silently clipped" into
    // "browser measures it as still too wide" - the signal public/js/
    // badge-autofit.js's real measurement pass (see its own comment) needs
    // to correct fontSize further when this function's estimate above
    // wasn't small enough; text-overflow: ellipsis is the static fallback
    // if that JS doesn't run at all, same convention as the barcode-only
    // sheet's .barcode-cell-name (see barcode-print-shrink-name.js).
    // Typed text with line breaks (a booklet's bullet list) keeps them.
    var keepBreaks = !autoFit && el.field === 'custom' && /\n/.test(el.text || '');
    var wrapStyle = autoFit && !autoFitWrap
      ? ' white-space: nowrap; overflow: hidden; text-overflow: ellipsis;'
      : ' overflow-wrap: break-word;' + (keepBreaks ? ' white-space: pre-wrap;' : '');
    var spans = lines.map(function (lineText) {
      // fitFontSize's own estimate assumes a single line, so it isn't the
      // right starting guess for a field that's meant to wrap - starting
      // at the box's own configured fontSize and letting badge-autofit.js's
      // real height measurement shrink it from there (same as a plain,
      // non-autofit field's static size) is what actually lets it settle
      // on 2 full-width lines instead of estimating itself down to fit
      // one.
      var fontSize = autoFit && !autoFitWrap ? fitFontSize(lineText, el) : num(el.fontSize, 14);
      var spanStyle =
        'display:block; width:100%; font-size:' + fontSize + 'px; color:' + safeColor(el.color, '#1c2530') + ';' +
        (el.shadow ? ' text-shadow:' + shadowParts(el.shadow) + ';' : '') +
        (el.outline && el.outline.width ? ' -webkit-text-stroke:' + clampNum(el.outline.width, 0, 10, 1) + 'px ' + safeColor(el.outline.color, '#000000') + '; paint-order: stroke fill;' : '') +
        ' font-weight:' + (el.bold ? 700 : 400) + ';' +
        ' font-style:' + (el.italic ? 'italic' : 'normal') + ';' +
        ' text-decoration:' + (deco.length ? deco.join(' ') : 'none') + ';' +
        ' letter-spacing:' + num(el.letterSpacing, 0) + 'px;' +
        ' line-height:' + num(el.lineHeight, 1.15) + ';' +
        ' text-align:' + align + ';' +
        ' text-transform:' + (el.textCase || 'none') + ';' +
        wrapStyle;
      // badge-autofit.js's real-measurement pass needs to know the
      // fontSize fitFontSize actually settled on for THIS line (its own
      // search starts from there, shrinking further only if still too
      // wide) - stamped per-span (not per-box) so a multi-line field's two
      // lines, which can each need a different amount of shrinking, are
      // corrected independently rather than sharing one value.
      var lineAttr = autoFit ? ' data-base-font-size="' + fontSize + '"' : '';
      return '<span class="badge-el-text-inner"' + lineAttr + ' style="' + spanStyle + '">' + esc(lineText) + '</span>';
    });
    // data-autofit="1" stays on the outer box (badge-autofit.js's own
    // document.querySelectorAll('[data-autofit="1"]') entry point finds
    // boxes, then shrinks every .badge-el-text-inner line inside - see
    // that file's own comment). data-autofit-wrap="1" tells that same
    // script to skip its normal per-line WIDTH shrink for this box (which
    // assumes a single line and would just shrink the text down to fit
    // ONE line's worth of width, defeating the point of letting it wrap)
    // and rely on its height correction alone.
    var autoFitAttr = autoFit ? ' data-autofit="1"' + (autoFitWrap ? ' data-autofit-wrap="1"' : '') : '';
    if (icon) {
      var iconSize = Math.round(Math.min(el.height * 0.72, num(el.fontSize, 14) * 2.1));
      var iconHtml = '<span style="flex:none; width:' + iconSize + 'px; height:' + iconSize + 'px; margin-right:' + Math.round(iconSize * 0.4) + 'px; border-radius:50%; background:' + safeColor(el.iconColor, '#1f5fa8') + '; display:flex; align-items:center; justify-content:center;">' + icon + '</span>';
      // The icon and the words sit together as one centered group.
      style += ' justify-content:' + (align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center') + ';';
      spans = spans.map(function (sp) { return sp.replace('display:block; width:100%;', 'display:block; width:auto; min-width:0;'); });
      return '<div class="badge-el badge-el-text" data-id="' + esc(el.id) + '" data-type="text"' + autoFitAttr + ' style="' + style + '">' + iconHtml + spans.join('') + '</div>';
    }
    return '<div class="badge-el badge-el-text" data-id="' + esc(el.id) + '" data-type="text"' + autoFitAttr + ' style="' + style + '">' + spans.join('') + '</div>';
  }

  function renderShapeEl(el) {
    var shapeType = el.shapeType || (el.borderRadius >= 999 ? 'circle' : el.height <= 6 ? 'line' : 'rectangle');
    var style = elementBaseStyle(el);
    return (
      '<svg class="badge-el badge-el-shape" data-id="' + esc(el.id) + '" data-type="shape" data-shape-type="' + esc(shapeType) + '" style="' + style + '" viewBox="0 0 ' + el.width + ' ' + el.height + '" preserveAspectRatio="none">' +
      ((svgGradient(el) || {}).defs || '') +
      shapeMarkup(el) +
      '</svg>'
    );
  }

  // An image element with a field (e.g. 'photo') shows that member's own
  // picture from the badge data, and nothing when they have none.
  function renderImageEl(el, data) {
    if (el.field) el = Object.assign({}, el, { src: (data && data[el.field]) || '' });
    var style = elementBaseStyle(el) + ' overflow:hidden;';
    if (el.borderRadius) style += ' border-radius:' + (el.borderRadius >= 999 ? '50%' : clampNum(el.borderRadius, 0, 500, 0) + 'px') + ';';
    if (el.borderWidth) style += ' box-sizing:border-box; border:' + clampNum(el.borderWidth, 0, 20, 0) + 'px solid ' + safeColor(el.borderColor, '#1c2530') + ';';
    var f = el.filters || {};
    var filterParts = [];
    if (f.brightness != null && f.brightness !== 100) filterParts.push('brightness(' + clampNum(f.brightness, 0, 200, 100) + '%)');
    if (f.contrast != null && f.contrast !== 100) filterParts.push('contrast(' + clampNum(f.contrast, 0, 200, 100) + '%)');
    if (f.saturate != null && f.saturate !== 100) filterParts.push('saturate(' + clampNum(f.saturate, 0, 200, 100) + '%)');
    if (f.grayscale) filterParts.push('grayscale(' + clampNum(f.grayscale, 0, 100, 0) + '%)');
    if (f.sepia) filterParts.push('sepia(' + clampNum(f.sepia, 0, 100, 0) + '%)');
    if (f.blur) filterParts.push('blur(' + clampNum(f.blur, 0, 10, 0) + 'px)');
    var imgFilter = filterParts.length ? ' filter:' + filterParts.join(' ') + ';' : '';
    if (!el.src) return '<div class="badge-el badge-el-image" data-id="' + esc(el.id) + '" data-type="image" style="' + style + '"></div>';
    var inner;
    if (el.cropW && el.naturalWidth) {
      var scale = el.width / el.cropW;
      var imgW = el.naturalWidth * scale;
      var imgH = el.naturalHeight * scale;
      var offX = -(el.cropX || 0) * scale;
      var offY = -(el.cropY || 0) * scale;
      inner = '<img src="' + esc(el.src) + '" alt="" style="position:absolute; left:' + offX + 'px; top:' + offY + 'px; width:' + imgW + 'px; height:' + imgH + 'px; max-width:none; max-height:none;' + imgFilter + '" />';
    } else {
      inner = '<img src="' + esc(el.src) + '" alt="" style="width:100%; height:100%; object-fit:' + (el.fit === 'cover' ? 'cover' : 'contain') + ';' + imgFilter + '" />';
    }
    return '<div class="badge-el badge-el-image" data-id="' + esc(el.id) + '" data-type="image" style="' + style + '">' + inner + '</div>';
  }

  function renderBarcodeEl(el, data) {
    var style = elementBaseStyle(el);
    var value = (data && data.barcodeValue) || '';
    return '<svg class="badge-el badge-el-barcode" data-id="' + esc(el.id) + '" data-type="barcode" data-barcode-value="' + esc(value) + '" style="' + style + '"></svg>';
  }

  // Schedule Card-only element: a fixed 4-row Class/Time/Class Name/Room
  // table, bound (via el.field) to an array of up to 4 {time, className,
  // room} rows - always renders exactly 4 rows, blank ones show an em
  // dash, matching the schedule editor's "always 4 rows" convention.
  // The table itself is always exactly the card's own fixed box (never
  // changes size - width:100%/height:100% of el.width/el.height,
  // overflow:hidden as a last-resort guard), but the 4 columns split
  // that fixed width by how much room their actual content needs this
  // time (a short room number doesn't need as many px as a long class
  // name) rather than a one-size-fits-all percentage - see
  // tableColumnWidths below.
  var TABLE_MIN_COLUMN_PCT = [5, 12, 30, 10]; // #, Time, Class Name, Room - floor so no column vanishes

  function tableColumnWidths(headers, colValues) {
    var weights = headers.map(function (label, i) {
      var maxLen = label.length;
      colValues[i].forEach(function (v) { maxLen = Math.max(maxLen, String(v || '').length); });
      return Math.max(1, maxLen);
    });
    var total = weights.reduce(function (a, b) { return a + b; }, 0);
    var pct = weights.map(function (w) { return (w / total) * 100; });
    // Apply floors, then renormalize so everything still sums to 100 -
    // whatever a floor bump takes is pulled back proportionally from the
    // columns that were already above their floor.
    var floors = TABLE_MIN_COLUMN_PCT;
    var deficit = 0;
    pct = pct.map(function (p, i) {
      if (p < floors[i]) { deficit += floors[i] - p; return floors[i]; }
      return p;
    });
    if (deficit > 0) {
      var aboveFloorTotal = 0;
      pct.forEach(function (p, i) { if (p > floors[i]) aboveFloorTotal += p - floors[i]; });
      if (aboveFloorTotal > 0) {
        pct = pct.map(function (p, i) {
          if (p <= floors[i]) return p;
          return p - deficit * ((p - floors[i]) / aboveFloorTotal);
        });
      }
    }
    var sum = pct.reduce(function (a, b) { return a + b; }, 0);
    return pct.map(function (p) { return (p / sum) * 100 + '%'; });
  }

  // A real request (with a picture): "Change the schedule card for the
  // back of the name tag to look like this but with orange and blue" -
  // each day is a soft tinted panel: a round calendar badge and the day
  // name in capitals, CLASS / TIME / LOCATION column titles, then four
  // rounded rows, each led by a numbered circle. el.tableStyle 'cards'
  // picks this look; el.accentColor colors the badge, titles and number
  // circles, el.tintColor the panel. The day name comes from el.dayLabel
  // (or the field: mondaySchedule -> MONDAY).
  var CALENDAR_ICON = '<svg viewBox="0 0 24 24" style="width:58%; height:58%; display:block;" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17.2h.01M12 17.2h.01" stroke-width="2.6"/></svg>';
  function dayLabelFor(el) {
    if (el.dayLabel) return String(el.dayLabel);
    var m = /^([a-z]+)Schedule$/.exec(el.field || '');
    return m ? m[1] : '';
  }
  // Font size (px) that lets text fit a cell `width` px wide on up to
  // `lines` lines (words never split), never above `base` - a measured-
  // free estimate with a generous per-character width so it errs small.
  var CHAR_W = 0.55;
  // "12:30pm-1:45pm" / "9:00 am – 9:50 am" / "9:00am to 9:50am" -> the
  // start and end times; anything else stays as one piece.
  function splitTimeRange(text) {
    var parts = String(text || '').split(/\s*(?:-|\u2013|\u2014|\bto\b)\s*/);
    return parts.length === 2 && /\d/.test(parts[0]) && /\d/.test(parts[1]) ? [parts[0].trim(), parts[1].trim()] : [String(text || '')];
  }

  function fitCellText(text, width, lines, base, rowH) {
    text = String(text || '');
    if (!text || width <= 0) return base;
    var size = base;
    var words = text.split(/\s+/);
    var longest = Math.max.apply(null, words.map(function (w) { return w.length; }));
    size = Math.min(size, width / (longest * CHAR_W));
    if (lines <= 1) {
      size = Math.min(size, width / (text.length * CHAR_W));
    } else {
      // Fits on one line at this size? Otherwise make sure two lines hold
      // it (greedy wrap at the size, shrinking until it does).
      for (var guard = 0; guard < 40; guard++) {
        var perLine = Math.floor(width / (size * CHAR_W));
        var used = 1;
        var len = 0;
        words.forEach(function (w) {
          if (!len) { len = w.length; return; }
          if (len + 1 + w.length <= perLine) len += 1 + w.length;
          else { used += 1; len = w.length; }
        });
        if (used <= lines && used * size * 1.08 <= rowH - 1) break;
        size *= 0.94;
      }
    }
    return Math.max(3, Math.round(size * 10) / 10);
  }
  function rgbaOf(hex, alpha) {
    var m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return 'rgba(0,0,0,' + alpha + ')';
    var n = parseInt(m[1], 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
  }

  function renderCardsTableEl(el, data) {
    var rows = (data && data[el.field]) || [];
    var fs = num(el.fontSize, 7);
    var accent = safeColor(el.accentColor, '#1f5fa8');
    var tint = safeColor(el.tintColor, '#e9f1fb');
    var ink = '#1c2530';
    var style = elementBaseStyle(el) + ' overflow:hidden; box-sizing:border-box; display:flex; flex-direction:column; gap:' + (fs * 0.3) + 'px;' +
      ' padding:' + (fs * 0.55) + 'px ' + (fs * 0.55) + 'px ' + (fs * 0.6) + 'px; background:' + tint + '; border-radius:' + (fs * 1.1) + 'px; font-family:inherit; color:' + ink + ';';
    var badge = fs * 2.6;
    var head =
      '<div style="flex:0 0 auto; display:flex; align-items:center; justify-content:center; gap:' + (fs * 0.6) + 'px; padding:' + (fs * 0.15) + 'px 0 ' + (fs * 0.1) + 'px;">' +
      '<span style="flex:none; width:' + badge + 'px; height:' + badge + 'px; border-radius:50%; background:' + accent + '; display:flex; align-items:center; justify-content:center;">' + CALENDAR_ICON + '</span>' +
      '<span style="font-size:' + (fs * 1.6) + 'px; font-weight:800; letter-spacing:0.02em; text-transform:uppercase; color:' + accent + '; white-space:nowrap; line-height:1;">' + esc(dayLabelFor(el)) + '</span></div>';
    // A real request: "Time column should be first." Each row: the
    // numbered circle and the time, then the class, then the location.
    // A real request: "Add lines for columns. Make sure the full time is
    // always able to be seen and the class name. Shrink all to fit." Thin
    // lines split each row's columns, and nothing is cut off: the time and
    // location shrink until they fit, and the class name wraps onto at
    // most two lines and shrinks until every word fits.
    var COLS = [0.33, 0.43, 0.24];
    var cols = COLS.map(function (c) { return c * 100 + '%'; });
    var line = rgbaOf(accent, 0.35);
    var cellPad = fs * 0.35;
    var rowPad = fs * 0.4;
    var innerW = num(el.width, 159) - 2 * fs * 0.55 - 2 * rowPad;
    var rowH = (num(el.height, 160) - fs * 0.55 - fs * 0.6 - fs * 2.9 - fs * 1.1 - 5 * fs * 0.3) / 4;
    var dot = Math.round(Math.min(fs * 1.7, rowH * 0.7));
    var colW = [
      innerW * COLS[0] - cellPad - dot - fs * 0.35,
      innerW * COLS[1] - 2 * cellPad,
      innerW * COLS[2] - 2 * cellPad,
    ];
    function cell(i, extra) {
      return 'width:' + cols[i] + '; min-width:0; box-sizing:border-box; align-self:stretch; display:flex; align-items:center;' +
        ' justify-content:' + (i === 2 ? 'center' : 'flex-start') + '; text-align:' + (i === 2 ? 'center' : 'left') + ';' +
        ' padding:0 ' + cellPad + 'px;' + (i > 0 ? ' border-left:1px solid ' + line + ';' : '') + (extra || '');
    }
    var titleStyle = 'font-size:' + (fs * 0.85) + 'px; font-weight:800; letter-spacing:0.03em; color:' + accent + '; white-space:nowrap;';
    // A column title shrinks if a larger panel print would otherwise run
    // it past its column (bold capitals with letter spacing run about a
    // quarter wider than CHAR_W's average).
    function title(i, text) {
      var room = innerW * COLS[i] - 2 * cellPad;
      var size = Math.max(3, Math.round(Math.min(fs * 0.85, room / (text.length * CHAR_W * 1.3)) * 10) / 10);
      return '<span style="width:' + cols[i] + '; box-sizing:border-box; padding:0 ' + cellPad + 'px; text-align:' + (i === 2 ? 'center' : 'left') + '; ' + titleStyle + ' font-size:' + size + 'px;">' + text + '</span>';
    }
    var titles =
      '<div style="flex:0 0 auto; display:flex; align-items:center; padding:0 ' + rowPad + 'px;">' +
      title(0, 'TIME') + title(1, 'CLASS') + title(2, 'LOCATION') + '</div>';
    var oneLine = ' white-space:nowrap; line-height:1.05;';
    var twoLines = ' white-space:normal; overflow-wrap:normal; word-break:normal; line-height:1.08;';
    var body = '';
    for (var i = 0; i < 4; i++) {
      var r = rows[i] || {};
      var time = String(r.time || '—');
      var cls = String(r.className || '—');
      var room = String(r.room || '—');
      // A real request: "Start time should be one row and end time the 2nd
      // row so that the font doesn't have to shrink so much."
      var timeParts = splitTimeRange(time);
      var timeSize = timeParts.length === 2
        ? Math.max(3, Math.round(Math.min(fitCellText(timeParts[0], colW[0], 1, fs, rowH), fitCellText(timeParts[1], colW[0], 1, fs, rowH), (rowH - 1) / (2 * 1.05)) * 10) / 10)
        : fitCellText(time, colW[0], 1, fs, rowH);
      var timeHtml = timeParts.length === 2
        ? '<span style="display:flex; flex-direction:column; align-items:flex-start; min-width:0;">' +
          '<span style="font-size:' + timeSize + 'px;' + oneLine + '">' + esc(timeParts[0]) + '</span>' +
          '<span style="font-size:' + timeSize + 'px;' + oneLine + '">' + esc(timeParts[1]) + '</span></span>'
        : '<span style="font-size:' + timeSize + 'px;' + oneLine + '">' + esc(time) + '</span>';
      // Class and location stay on one line when that only needs a small
      // shrink; otherwise they wrap onto two.
      var classOne = fitCellText(cls, colW[1], 1, fs, rowH);
      var roomOne = fitCellText(room, colW[2], 1, fs, rowH);
      var classWrap = classOne < fs * 0.8;
      var roomWrap = roomOne < fs * 0.8;
      var classSize = classWrap ? fitCellText(cls, colW[1], 2, fs, rowH) : classOne;
      var roomSize = roomWrap ? fitCellText(room, colW[2], 2, fs, rowH) : roomOne;
      // A real request: "Keep the teacher or assistant tags" - a staffed
      // class's row (row.roleTag, on-screen member schedule cards only)
      // shows a small Teaching/Assisting pill under the class name.
      var tag = r.roleTag ? String(r.roleTag) : '';
      var classHtml;
      if (tag) {
        var tagSize = Math.max(3, Math.round(Math.min(fs * 0.75, rowH * 0.32) * 10) / 10);
        // The name wraps onto two lines (above the tag) rather than
        // shrinking a long class name down to one tiny line.
        var nameRoom = rowH - tagSize * 1.6;
        var nameOne = fitCellText(cls, colW[1], 1, fs, nameRoom);
        var nameWrap = nameOne < fs * 0.8;
        var nameSize = nameWrap ? fitCellText(cls, colW[1], 2, fs, nameRoom) : nameOne;
        classHtml = '<span style="display:flex; flex-direction:column; align-items:flex-start; gap:' + (fs * 0.12) + 'px; min-width:0;">' +
          '<span style="font-size:' + nameSize + 'px;' + (nameWrap ? twoLines : oneLine) + '">' + esc(cls) + '</span>' +
          '<span class="badge-role-tag" style="font-size:' + tagSize + 'px; font-weight:800; line-height:1.15; letter-spacing:0.03em; text-transform:uppercase; color:#ffffff; background:' + accent + '; border-radius:' + tagSize + 'px; padding:0 ' + (tagSize * 0.45) + 'px; white-space:nowrap;">' + esc(tag) + '</span></span>';
      } else {
        classHtml = '<span style="font-size:' + classSize + 'px;' + (classWrap ? twoLines : oneLine) + '">' + esc(cls) + '</span>';
      }
      body +=
        '<div style="flex:1 1 0; min-height:0; display:flex; align-items:center; padding:0 ' + rowPad + 'px; background:rgba(255,255,255,0.9); border-radius:' + (fs * 0.5) + 'px;">' +
        '<span style="' + cell(0, ' gap:' + (fs * 0.35) + 'px;') + '">' +
        '<span style="flex:none; width:' + dot + 'px; height:' + dot + 'px; border-radius:50%; background:' + accent + '; color:#ffffff; font-weight:800; font-size:' + (dot * 0.56) + 'px; line-height:1; display:flex; align-items:center; justify-content:center; font-variant-numeric:tabular-nums;">' + (i + 1) + '</span>' +
        timeHtml + '</span>' +
        '<span style="' + cell(1) + '">' + classHtml + '</span>' +
        '<span style="' + cell(2) + '"><span style="font-size:' + roomSize + 'px;' + (roomWrap ? twoLines : oneLine) + '">' + esc(room) + '</span></span></div>';
    }
    return '<div class="badge-el badge-el-table badge-el-table-cards" data-id="' + esc(el.id) + '" data-type="table" style="' + style + '">' + head + titles + body + '</div>';
  }

  function renderTableEl(el, data) {
    if (el.tableStyle === 'cards') return renderCardsTableEl(el, data);
    var style = elementBaseStyle(el) + ' overflow:hidden;';
    var rows = (data && data[el.field]) || [];
    var fontSize = num(el.fontSize, 8);
    // A real request: "make the lines on the table of the schedule cards
    // black... make the font black." Neither is admin-configurable (the
    // table properties panel only ever offered Grid line color/Header
    // background - see design-studio.js), so the font color is
    // set unconditionally here rather than reading an el.color field that
    // doesn't exist; el.borderColor's own default only matters for a
    // template saved before the shared DEFAULT_LAYOUT default changed.
    var borderColor = el.borderColor || '#000000';
    var headerBg = el.headerColor || '#eaf4fd';
    var headers = ['#', 'Time', 'Class Name', 'Room'];
    var colValues = [
      [1, 2, 3, 4],
      [0, 1, 2, 3].map(function (i) { return (rows[i] || {}).time || '—'; }),
      [0, 1, 2, 3].map(function (i) { return (rows[i] || {}).className || '—'; }),
      [0, 1, 2, 3].map(function (i) { return (rows[i] || {}).room || '—'; }),
    ];
    var colWidths = tableColumnWidths(headers, colValues);
    function cellStyle(colIndex) {
      return 'width:' + colWidths[colIndex] + '; padding:1px 3px; border:1px solid ' + esc(borderColor) + '; font-size:' + fontSize + 'px; color:#000000; text-align:left; overflow:hidden; white-space:nowrap; text-overflow:ellipsis;';
    }
    var html = '<table style="width:100%; height:100%; border-collapse:collapse; table-layout:fixed; font-family:inherit;"><thead><tr style="background:' + esc(headerBg) + ';">';
    headers.forEach(function (label, colIndex) {
      html += '<th style="' + cellStyle(colIndex) + '">' + esc(label) + '</th>';
    });
    html += '</tr></thead><tbody>';
    for (var i = 0; i < 4; i++) {
      var r = rows[i] || {};
      html +=
        '<tr><td style="' + cellStyle(0) + '">' + (i + 1) + '</td>' +
        '<td style="' + cellStyle(1) + '">' + esc(r.time || '—') + '</td>' +
        '<td style="' + cellStyle(2) + '">' + esc(r.className || '—') + '</td>' +
        '<td style="' + cellStyle(3) + '">' + esc(r.room || '—') + '</td></tr>';
    }
    html += '</tbody></table>';
    return '<div class="badge-el badge-el-table" data-id="' + esc(el.id) + '" data-type="table" style="' + style + '">' + html + '</div>';
  }

  function renderElement(el, data) {
    if (!el || el.hidden) return '';
    if (el.type === 'text') return renderTextEl(el, data);
    if (el.type === 'shape') return renderShapeEl(el);
    if (el.type === 'image') return renderImageEl(el, data);
    if (el.type === 'barcode') return renderBarcodeEl(el, data);
    if (el.type === 'table') return renderTableEl(el, data);
    return '';
  }

  // Renders every element in stacking (array) order - array order IS
  // z-order, front-most last - into one HTML string.
  function renderBadgeElements(elements, data) {
    return (elements || []).map(function (el) { return renderElement(el, data); }).join('');
  }

  // A whole layout. A portrait layout (layout.orientation === 'portrait')
  // is designed upright at height x width, and printed turned a quarter
  // turn inside the usual landscape badge box - the same 3.5 x 2.25 in
  // piece of card stock, so every print sheet and front/back pairing
  // stays exactly as it is.
  // The schedule card follows the semester's own class days (a real
  // request: "Show me an example if there is only one day that semester.
  // Not two"). When the card's data lists the days (data.scheduleDays,
  // with data.daySchedules[day] = that day's rows), the day panels
  // (tableStyle 'cards', left to right) show those days in order: one
  // day fills the whole width the panels share, two days sit side by
  // side, and a panel with no day left over isn't drawn.
  var DAY_NAMES = { monday: 'Monday', tuesday: 'Tuesday', wednesday: 'Wednesday', thursday: 'Thursday', friday: 'Friday', saturday: 'Saturday', sunday: 'Sunday' };
  function followScheduleDays(elements, data) {
    var days = data && data.scheduleDays;
    if (!Array.isArray(days) || !days.length || !elements) return elements;
    var panels = elements.filter(function (el) { return el && el.type === 'table' && el.tableStyle === 'cards' && !el.hidden; })
      .sort(function (a, b) { return a.x - b.x || a.y - b.y; });
    if (!panels.length) return elements;
    var left = Math.min.apply(null, panels.map(function (el) { return el.x; }));
    var right = Math.max.apply(null, panels.map(function (el) { return el.x + el.width; }));
    var shown = Math.min(days.length, panels.length);
    var swap = {};
    panels.forEach(function (el, i) {
      if (i >= shown) { swap[el.id] = null; return; }
      var day = days[i];
      var field = '__day_' + day;
      var next = Object.assign({}, el, { field: field, dayLabel: DAY_NAMES[day] || day });
      // One day: centered at 80% of the width the panels share, not edge
      // to edge - a real request: "Single schedule cards should not fill
      // the whole card. We still need adequate border for errors in
      // printing alignment when printing back and front."
      if (shown === 1) {
        var span = right - left;
        var w = Math.round(span * 0.8);
        next = Object.assign(next, { x: left + Math.round((span - w) / 2), width: w });
      }
      swap[el.id] = next;
    });
    // The full-width rows (allergy, parent phone) line up with that one
    // centered panel too, so the whole card keeps the same side border.
    // A later request: "The margin repair for schedule cards should
    // include moving the parent contact line as well." So the whole
    // stack (panel, allergy line, parent phone) also moves in from the
    // top and bottom edges, keeping its own spacing.
    if (shown === 1) {
      var only = swap[panels[0].id];
      var stack = [only];
      elements.forEach(function (el) {
        if (!el || el.id in swap || el.hidden) return;
        if (el.x <= left + 3 && el.x + el.width >= right - 3) {
          swap[el.id] = Object.assign({}, el, { x: only.x, width: only.width });
          stack.push(swap[el.id]);
        }
      });
      var top = Math.min.apply(null, stack.map(function (el) { return el.y; }));
      var bottom = Math.max.apply(null, stack.map(function (el) { return el.y + el.height; }));
      var inset = Math.min(10, Math.round((bottom - top) * 0.05));
      var scale = (bottom - top - 2 * inset) / (bottom - top);
      stack.forEach(function (el) {
        el.y = Math.round(top + inset + (el.y - top) * scale);
        el.height = Math.round(el.height * scale);
      });
    }
    return elements.map(function (el) {
      if (!el || !(el.id in swap)) return el;
      return swap[el.id] ? swap[el.id] : Object.assign({}, el, { hidden: true });
    });
  }
  function withDayRows(data) {
    if (!data || !data.daySchedules) return data;
    var out = Object.assign({}, data);
    Object.keys(data.daySchedules).forEach(function (day) { out['__day_' + day] = data.daySchedules[day]; });
    return out;
  }

  function renderBadgeLayout(layout, data, size) {
    layout = layout || {};
    var html = renderBadgeElements(followScheduleDays(layout.elements, data), withDayRows(data));
    if (layout.orientation !== 'portrait') return html;
    var w = (size && size.width) || 336;
    var h = (size && size.height) || 216;
    var bg = backgroundCss(layout.background, layout.backgroundOpacity, layout.backgroundGradient);
    return '<div class="badge-portrait" style="position:absolute; left:' + (w - h) / 2 + 'px; top:' + (h - w) / 2 + 'px; width:' + h + 'px; height:' + w + 'px; transform:rotate(-90deg); background:' + bg + '; overflow:hidden;">' + html + '</div>';
  }

  return {
    renderElement: renderElement,
    renderBadgeElements: renderBadgeElements,
    renderBadgeLayout: renderBadgeLayout,
    backgroundCss: backgroundCss,
    gradientCss: gradientCss,
    safeColor: safeColor,
    shapeMarkup: shapeMarkup,
    esc: esc,
  };
});
