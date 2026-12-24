// Generates public/img/booklet-art/*.svg - the booklet cover decorations
// (utils/bookletCovers.js). Run: node scripts/generate-booklet-art.js
// seal.png is logo-owl.png cropped with its white background made clear.
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', 'public', 'img', 'booklet-art');
fs.mkdirSync(out, { recursive: true });
const NAVY = '#1f3d6e', GOLD = '#e3a72f', SAGE = '#7f9b6c', SAGE2 = '#98b084', SAGE3 = '#61804f', PALE = '#b9c9dc';
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const svg = (w, h, body, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"${extra}>${body}</svg>\n`;
const write = (name, s) => fs.writeFileSync(path.join(out, name), s);
const f = (n) => Math.round(n * 10) / 10;

// A pointed leaf at (x,y), angle deg, length L.
function leaf(x, y, ang, L, fill, vein = true) {
  const w = L * 0.36;
  const d = `M0 0 C ${f(L * 0.3)} ${f(-w)}, ${f(L * 0.75)} ${f(-w * 0.8)}, ${f(L)} 0 C ${f(L * 0.75)} ${f(w * 0.8)}, ${f(L * 0.3)} ${f(w)}, 0 0 Z`;
  return `<g transform="translate(${f(x)} ${f(y)}) rotate(${f(ang)})"><path d="${d}" fill="${fill}"/>${vein ? `<path d="M${f(L * 0.08)} 0 L${f(L * 0.85)} 0" stroke="#ffffff" stroke-opacity="0.35" stroke-width="${f(L * 0.03)}"/>` : ''}</g>`;
}
// A curved sprig along a quadratic bezier.
function sprig(w, h, colors, n = 9, leafLen = 34) {
  const p0 = [w * 0.15, h * 0.98], p1 = [w * 0.1, h * 0.4], p2 = [w * 0.85, h * 0.03];
  const at = (t) => [(1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t * t * p2[0], (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1]];
  const tan = (t) => { const dx = 2 * (1 - t) * (p1[0] - p0[0]) + 2 * t * (p2[0] - p1[0]); const dy = 2 * (1 - t) * (p1[1] - p0[1]) + 2 * t * (p2[1] - p1[1]); return Math.atan2(dy, dx) * 180 / Math.PI; };
  let body = `<path d="M${f(p0[0])} ${f(p0[1])} Q ${f(p1[0])} ${f(p1[1])} ${f(p2[0])} ${f(p2[1])}" fill="none" stroke="${colors[2]}" stroke-width="3" stroke-linecap="round"/>`;
  for (let i = 0; i < n; i += 1) {
    const t = 0.12 + i * (0.86 / n);
    const [x, y] = at(t);
    const a = tan(t);
    const L = leafLen * (1 - t * 0.35);
    body += leaf(x, y, a - 50, L, colors[i % 2]);
    body += leaf(x, y, a + 50, L * 0.95, colors[(i + 1) % 2]);
  }
  const [tx, ty] = at(1);
  body += leaf(tx, ty, tan(1), leafLen * 0.7, colors[0]);
  return svg(w, h, body);
}
write('sprig.svg', sprig(120, 240, [SAGE, SAGE2, SAGE3]));
write('sprig-small.svg', sprig(90, 150, [SAGE, SAGE2, SAGE3], 6, 26));
write('vine-pale.svg', (() => {
  let body = '';
  const W = 70, H = 420;
  body += `<path d="M35 ${H} C 10 330, 60 260, 35 200 S 10 70, 38 0" fill="none" stroke="${PALE}" stroke-width="2.5"/>`;
  for (let i = 0; i < 13; i += 1) {
    const y = H - 18 - i * 31;
    const x = 35 + Math.sin(i * 0.9) * 10;
    body += leaf(x, y, -140 + (i % 2) * 10, 26, PALE, false) + leaf(x, y - 8, -40 - (i % 2) * 10, 24, '#9fb3cc', false);
  }
  return svg(W, H, body);
})());
const starPath = (cx, cy, r, fill) => {
  let d = '';
  for (let i = 0; i < 10; i += 1) {
    const rr = i % 2 ? r * 0.45 : r;
    const a = -Math.PI / 2 + i * Math.PI / 5;
    d += `${i ? 'L' : 'M'}${f(cx + rr * Math.cos(a))} ${f(cy + rr * Math.sin(a))} `;
  }
  return `<path d="${d}Z" fill="${fill}"/>`;
};
write('star.svg', svg(40, 40, starPath(20, 21, 19, GOLD)));
write('stars-scatter.svg', (() => {
  let body = '';
  const spots = [[30, 40, 10], [370, 30, 9], [55, 150, 6], [345, 140, 7], [20, 250, 8], [385, 250, 9], [90, 60, 5], [310, 75, 5], [60, 330, 6], [340, 330, 6], [15, 110, 5], [392, 200, 5]];
  spots.forEach(([x, y, r]) => { body += starPath(x, y, r, GOLD); });
  return svg(410, 360, body);
})());
write('divider-star.svg', svg(300, 24, `<rect x="0" y="11" width="125" height="2" fill="${GOLD}"/><rect x="175" y="11" width="125" height="2" fill="${GOLD}"/>${starPath(150, 12.5, 11, GOLD)}`));
write('wave-band.svg', svg(600, 150, `<path d="M0 60 C 150 20, 330 120, 600 40 L600 70 C 330 150, 160 50, 0 95 Z" fill="${GOLD}"/><path d="M0 92 C 160 50, 340 150, 600 66 L600 150 L0 150 Z" fill="${NAVY}"/>`));
write('corner-swoosh.svg', svg(400, 260, `<path d="M0 0 L400 0 C 250 15, 90 90, 0 230 Z" fill="${NAVY}"/><path d="M0 255 C 80 120, 240 30, 400 6" fill="none" stroke="${GOLD}" stroke-width="9" stroke-linecap="round"/>`));
write('open-book.svg', svg(220, 90, `<g fill="none" stroke="${NAVY}" stroke-width="3" stroke-linejoin="round">
<path d="M110 22 C 80 8, 40 8, 12 18 L12 76 C 40 66, 80 66, 110 80 Z" fill="#ffffff"/><path d="M110 22 C 140 8, 180 8, 208 18 L208 76 C 180 66, 140 66, 110 80 Z" fill="#ffffff"/>
<path d="M4 26 L4 84 C 40 74, 80 74, 110 88 C 140 74, 180 74, 216 84 L216 26"/>
${[0, 1, 2, 3, 4].map((i) => `<path d="M24 ${30 + i * 8} C 50 ${24 + i * 8}, 80 ${25 + i * 8}, 100 ${33 + i * 8}"/><path d="M120 ${33 + i * 8} C 140 ${25 + i * 8}, 170 ${24 + i * 8}, 196 ${30 + i * 8}"/>`).join('')}
<path d="M110 22 L110 80"/></g>`));
const book = (x, y, w, h, color, band) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="${color}"/><rect x="${x + 6}" y="${y + 4}" width="${w - 6}" height="${h - 8}" fill="#f7efdc"/><rect x="${x + 6}" y="${y + h - 6}" width="${w - 6}" height="2" fill="#d9ccae"/><rect x="${x}" y="${y}" width="10" height="${h}" rx="3" fill="${color}"/><rect x="${x + 22}" y="${y + 3}" width="10" height="${h - 6}" fill="${band}" opacity="0.55"/>`;
write('book-stack.svg', svg(220, 120, `${book(30, 6, 150, 34, '#3e6796', '#e3a72f')}${book(14, 42, 170, 36, '#6f8e63', '#e3a72f')}${book(22, 80, 180, 36, '#e09a32', '#3e6796')}`));
write('bookshelf.svg', (() => {
  const cols = ['#3e6796', '#e3a72f', '#3e6796', '#6f8e63', '#e3a72f', '#3e6796', '#e09a32', '#3e6796'];
  let x = 6; let body = '';
  cols.forEach((c, i) => {
    const w = 22 + (i % 3) * 4; const h = 82 + ((i * 37) % 26);
    const y = 112 - h;
    const lean = i === 6 ? ` transform="rotate(-14 ${x + w} 112)"` : '';
    body += `<g${lean}><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${c}"/><rect x="${x + 4}" y="${y + 12}" width="${w - 8}" height="3" fill="#ffffff" opacity="0.5"/><rect x="${x + 4}" y="${y + h - 16}" width="${w - 8}" height="3" fill="#ffffff" opacity="0.5"/></g>`;
    x += w + 4;
  });
  return svg(x + 6, 116, body + `<rect x="0" y="112" width="${x + 6}" height="4" fill="#c9b78f"/>`);
})());
write('meadow.svg', (() => {
  seed = 11; let body = '';
  const W = 600, H = 210;
  for (let i = 0; i < 46; i += 1) {
    const x = 8 + i * 13 + rnd() * 6; const top = 60 + rnd() * 110;
    body += `<path d="M${f(x)} ${H} Q ${f(x + (rnd() - 0.5) * 30)} ${f((H + top) / 2)} ${f(x + (rnd() - 0.5) * 16)} ${f(top)}" stroke="${i % 2 ? SAGE : SAGE3}" stroke-width="2" fill="none"/>`;
    if (i % 3 === 0) body += leaf(x, H - 30 - rnd() * 40, -60 - rnd() * 40, 22, SAGE2, false) + leaf(x, H - 40 - rnd() * 40, -110 - rnd() * 30, 20, SAGE, false);
  }
  const daisy = (cx, cy, r, petal, center) => { let s = ''; for (let k = 0; k < 12; k += 1) s += `<ellipse cx="${f(cx)}" cy="${f(cy - r * 0.62)}" rx="${f(r * 0.2)}" ry="${f(r * 0.48)}" fill="${petal}" transform="rotate(${k * 30} ${f(cx)} ${f(cy)})"/>`; return s + `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r * 0.3)}" fill="${center}"/>`; };
  const spike = (x, y, n, c) => { let s = `<path d="M${x} ${H} L${x} ${y}" stroke="${SAGE3}" stroke-width="2"/>`; for (let k = 0; k < n; k += 1) s += `<ellipse cx="${x + (k % 2 ? 4 : -4)}" cy="${y + k * 8}" rx="4" ry="6" fill="${c}"/>`; return s; };
  [[40, 70, 10], [565, 50, 11], [300, 95, 7], [470, 110, 8], [140, 120, 7]].forEach(([x, y, n]) => { body += spike(x, y, n, '#5b74b3'); });
  [[90, 100, 22, '#e9a23a', '#8a5a22'], [235, 140, 13, '#e9a23a', '#8a5a22'], [410, 120, 18, '#e9a23a', '#8a5a22'], [520, 150, 12, '#f0b54a', '#8a5a22'],
    [180, 95, 14, '#7f9fd0', '#1f3d6e'], [360, 150, 12, '#7f9fd0', '#1f3d6e'], [455, 85, 16, '#6f8fc4', '#1f3d6e'], [30, 150, 11, '#7f9fd0', '#1f3d6e'], [270, 165, 9, '#e9a23a', '#8a5a22'], [590, 125, 10, '#e9a23a', '#8a5a22']]
    .forEach(([x, y, r, p, c]) => { body += `<path d="M${x} ${H} Q ${x - 6} ${(H + y) / 2} ${x} ${y}" stroke="${SAGE3}" stroke-width="2.4" fill="none"/>` + daisy(x, y, r, p, c); });
  for (let i = 0; i < 18; i += 1) body += `<circle cx="${f(rnd() * W)}" cy="${f(120 + rnd() * 70)}" r="${f(2 + rnd() * 2)}" fill="${i % 2 ? '#f0b54a' : '#9db4dc'}"/>`;
  return svg(W, H, body);
})());
const flowerSprig = (flip) => {
  let body = `<path d="M20 120 Q 30 70 60 30" stroke="${SAGE3}" stroke-width="2" fill="none"/><path d="M20 120 Q 50 90 90 70" stroke="${SAGE3}" stroke-width="2" fill="none"/>`;
  body += leaf(30, 95, -80, 22, SAGE) + leaf(40, 100, -20, 20, SAGE2) + leaf(55, 85, -40, 18, SAGE);
  const fl = (x, y, c) => { let s = ''; for (let k = 0; k < 5; k += 1) s += `<ellipse cx="${x}" cy="${y - 6}" rx="4" ry="7" fill="${c}" transform="rotate(${k * 72} ${x} ${y})"/>`; return s + `<circle cx="${x}" cy="${y}" r="3" fill="#8a5a22"/>`; };
  body += fl(60, 28, flip ? '#7f9fd0' : '#e9a23a') + fl(90, 68, flip ? '#6f8fc4' : '#f0b54a') + fl(74, 50, flip ? '#9db4dc' : '#e9a23a');
  return svg(110, 125, body);
};
write('flower-sprig-gold.svg', flowerSprig(false));
write('flower-sprig-blue.svg', flowerSprig(true));
// Full-page frames per page size.
for (const [name, W, H] of [['half', 528, 816], ['full', 816, 1056]]) {
  // Gingham border with a cream window and gold inner rule.
  const b = Math.round(W * 0.06);
  const c = Math.round(b / 3);
  write(`gingham-frame-${name}.svg`, svg(W, H, `<defs><pattern id="g" width="${c * 2}" height="${c * 2}" patternUnits="userSpaceOnUse"><rect width="${c * 2}" height="${c * 2}" fill="#ffffff"/><rect width="${c}" height="${c * 2}" fill="${NAVY}" opacity="0.45"/><rect width="${c * 2}" height="${c}" fill="${NAVY}" opacity="0.45"/></pattern></defs>
<path d="M0 0 H${W} V${H} H0 Z M${b} ${b} V${H - b} H${W - b} V${b} Z" fill="url(#g)" fill-rule="evenodd"/>
<rect x="${b + 5}" y="${b + 5}" width="${W - 2 * b - 10}" height="${H - 2 * b - 10}" fill="none" stroke="${GOLD}" stroke-width="3"/>`));
  const lm = Math.round(W * 0.035);
  write(`line-frame-${name}.svg`, svg(W, H, `<rect x="${lm}" y="${lm}" width="${W - 2 * lm}" height="${H - 2 * lm}" fill="none" stroke="${NAVY}" stroke-width="4"/><rect x="${lm + 10}" y="${lm + 10}" width="${W - 2 * lm - 20}" height="${H - 2 * lm - 20}" fill="none" stroke="${GOLD}" stroke-width="2"/>`));
  const m = Math.round(W * 0.07);
  write(`arch-frame-${name}.svg`, svg(W, H, `<path d="M${m} ${H} V${Math.round(W * 0.5)} A ${W / 2 - m} ${W / 2 - m} 0 0 1 ${W - m} ${Math.round(W * 0.5)} V${H}" fill="none" stroke="${SAGE3}" stroke-width="3"/><path d="M${m + 9} ${H} V${Math.round(W * 0.5)} A ${W / 2 - m - 9} ${W / 2 - m - 9} 0 0 1 ${W - m - 9} ${Math.round(W * 0.5)} V${H}" fill="none" stroke="${SAGE3}" stroke-width="1.2"/>`));
}
console.log(fs.readdirSync(out).join(' '));
