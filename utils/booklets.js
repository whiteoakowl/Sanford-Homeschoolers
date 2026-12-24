// Flyers/Booklets - a real request: "Be able to create and download half
// page or full page booklets. Full design features should be created to
// add information to the booklet. This should be a flyer/booklet tab on
// main admin portal... To start we need a parent co-op orientation.
// Student co-op orientation. Teacher co-op orientation and about our
// group." Plus: "Be able to upload pdf or word doc pages to fill in the
// information for booklets as well."
//
// Every page is a Design Studio layout ({ background, elements: [...] },
// drawn by public/js/name-tag-render-core.js) at 96 px per inch, so the
// same designer used for name tags edits each page and the print/PDF
// pages draw exactly what was designed.
const db = require('../db');

const SIZES = {
  half: { key: 'half', label: 'Half page booklet (5.5 × 8.5 in)', short: 'Half page', width: 528, height: 816, widthIn: 5.5, heightIn: 8.5 },
  full: { key: 'full', label: 'Full page booklet (8.5 × 11 in)', short: 'Full page', width: 816, height: 1056, widthIn: 8.5, heightIn: 11 },
};
const GROUP_NAME = 'Sanford Homeschoolers';
const LOGO = '/img/logo.png';
const THEME = { navy: '#1c2a44', blue: '#4f86c6', orange: '#e6a977', cream: '#fff8ef', ink: '#1c2530', soft: '#eef4fb' };

function sizeOf(key) {
  return SIZES[key] || SIZES.half;
}

// ---------- Element builders ----------
let idSeq = 0;
function newId(prefix) {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeq}`;
}
function text(x, y, width, height, value, opts = {}) {
  return {
    id: newId('text'), type: 'text', field: 'custom', text: value,
    x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height),
    fontSize: 12, color: THEME.ink, align: 'left', valign: 'top', fontFamily: 'Open Sans', lineHeight: 1.35,
    ...opts,
  };
}
function rect(x, y, width, height, fill, opts = {}) {
  return {
    id: newId('shape'), type: 'shape', shapeType: 'rectangle',
    x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height),
    fill, borderWidth: 0, borderColor: THEME.ink, borderRadius: 0, dash: 'solid',
    ...opts,
  };
}
function circle(x, y, d, fill, opts = {}) {
  return rect(x, y, d, d, fill, { shapeType: 'circle', borderRadius: 999, ...opts });
}
function logo(x, y, d) {
  return image(x, y, d, d, LOGO, { borderRadius: 999, fit: 'cover' });
}
function image(x, y, width, height, src, opts = {}) {
  return { id: newId('image'), type: 'image', src, x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height), fit: 'contain', ...opts };
}

// Rough height a block of wrapped text needs (Open Sans averages a bit
// over half an em per character). A little extra room so nothing clips.
function textHeight(value, width, fontSize, lineHeight = 1.35) {
  const perLine = Math.max(1, Math.floor(width / (fontSize * 0.55)));
  const lines = String(value || '').split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return Math.ceil(lines * fontSize * lineHeight * 1.08 + 4);
}

function metrics(size) {
  const full = size.key === 'full';
  return {
    margin: full ? 64 : 40,
    body: full ? 14 : 11.5,
    heading: full ? 26 : 19,
    subheading: full ? 17 : 13.5,
    title: full ? 40 : 28,
    gap: full ? 12 : 9,
  };
}

// ---------- Page designs ----------
function coverPage(size, { title, tagline }) {
  const W = size.width;
  const H = size.height;
  const m = metrics(size);
  const band = Math.round(H * 0.56);
  const logoD = Math.round(W * 0.3);
  return {
    background: THEME.cream,
    elements: [
      rect(0, 0, W, band, THEME.navy, { fillGradient: { from: THEME.navy, to: THEME.blue, angle: 160 } }),
      circle(-W * 0.18, band - W * 0.2, W * 0.42, THEME.orange, { opacity: 0.35 }),
      circle(W * 0.78, -W * 0.12, W * 0.36, '#ffffff', { opacity: 0.12 }),
      circle(W / 2 - logoD / 2 - 8, band * 0.1 - 8, logoD + 16, '#ffffff'),
      logo(W / 2 - logoD / 2, band * 0.1, logoD),
      text(m.margin, band * 0.1 + logoD + 22, W - m.margin * 2, m.body * 2, GROUP_NAME, { fontSize: m.body + 1, bold: true, color: THEME.orange, align: 'center', fontFamily: 'Montserrat', letterSpacing: 2, textCase: 'uppercase' }),
      text(m.margin, band * 0.1 + logoD + 22 + m.body * 2.2, W - m.margin * 2, m.title * 2.6, title, { fontSize: m.title, bold: true, color: '#ffffff', align: 'center', fontFamily: 'Montserrat', lineHeight: 1.15 }),
      rect(W / 2 - 34, band + 40, 68, 5, THEME.orange, { shapeType: 'roundedRect', borderRadius: 3 }),
      text(m.margin * 1.2, band + 64, W - m.margin * 2.4, m.subheading * 5, tagline || '', { fontSize: m.subheading + 2, color: THEME.navy, align: 'center', fontFamily: 'Montserrat', bold: true, lineHeight: 1.35 }),
      rect(0, H - 46, W, 46, THEME.orange),
      text(0, H - 46, W, 46, GROUP_NAME, { fontSize: m.body + 2, bold: true, color: THEME.navy, align: 'center', valign: 'middle', fontFamily: 'Montserrat', letterSpacing: 1 }),
    ],
  };
}

function backPage(size, { heading, lines }) {
  const W = size.width;
  const H = size.height;
  const m = metrics(size);
  const logoD = Math.round(W * 0.22);
  const body = (lines || []).join('\n');
  return {
    background: THEME.navy,
    backgroundGradient: { from: THEME.navy, to: '#2b4a7a', angle: 180 },
    elements: [
      circle(W * 0.7, H * 0.72, W * 0.5, THEME.orange, { opacity: 0.18 }),
      text(m.margin, H * 0.16, W - m.margin * 2, m.heading * 2.6, heading || 'Questions?', { fontSize: m.heading + 4, bold: true, color: '#ffffff', align: 'center', fontFamily: 'Montserrat' }),
      rect(W / 2 - 30, H * 0.16 + m.heading * 2.6 + 4, 60, 4, THEME.orange),
      text(m.margin, H * 0.16 + m.heading * 2.6 + 28, W - m.margin * 2, textHeight(body, W - m.margin * 2, m.body + 1, 1.6) + 20, body, { fontSize: m.body + 1, color: '#ffffff', align: 'center', lineHeight: 1.6 }),
      circle(W / 2 - logoD / 2 - 6, H - logoD - 96, logoD + 12, '#ffffff'),
      logo(W / 2 - logoD / 2, H - logoD - 90, logoD),
      text(0, H - 70, W, 30, GROUP_NAME, { fontSize: m.body + 1, bold: true, color: THEME.orange, align: 'center', fontFamily: 'Montserrat', letterSpacing: 1 }),
    ],
  };
}

// A content page's frame: a slim colored bar on top and the group's name
// at the bottom. Returns the area left for text.
function contentFrame(size, footerText) {
  const W = size.width;
  const H = size.height;
  const m = metrics(size);
  const elements = [
    rect(0, 0, W, 10, THEME.blue),
    rect(0, 10, W * 0.35, 4, THEME.orange),
    rect(m.margin, H - m.margin + 6, W - m.margin * 2, 1, '#c9d3df'),
    text(m.margin, H - m.margin + 12, W - m.margin * 2, 18, footerText || GROUP_NAME, { fontSize: Math.max(8, m.body - 3), color: '#6b7684', align: 'center', letterSpacing: 1, textCase: 'uppercase' }),
  ];
  return { elements, top: m.margin, bottom: H - m.margin - 6, left: m.margin, width: W - m.margin * 2 };
}

const BLOCK_TYPES = new Set(['title', 'heading', 'subheading', 'para', 'bullet', 'pagebreak']);

function cleanBlocks(blocks) {
  return [].concat(blocks || [])
    .filter((b) => b && BLOCK_TYPES.has(b.type))
    .map((b) => ({ type: b.type, text: String(b.text || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, 6000) }))
    .filter((b) => b.type === 'pagebreak' || b.text)
    .slice(0, 3000);
}

// Lays text blocks out onto as many content pages as they need: headings
// stay with the text after them, bullet lists become one text box per
// run, and a long paragraph continues onto the next page.
function flowPages(size, blocks, opts = {}) {
  const m = metrics(size);
  const pages = [];
  let frame = null;
  let y = 0;
  const startPage = () => {
    frame = contentFrame(size, opts.footer);
    pages.push({ background: '#ffffff', elements: frame.elements });
    y = frame.top;
  };
  const room = () => frame.bottom - y;
  const place = (el) => {
    pages[pages.length - 1].elements.push(el);
    y += el.height + m.gap;
  };
  const styleFor = (type) => {
    if (type === 'title') return { fontSize: m.heading + 6, bold: true, color: THEME.navy, fontFamily: 'Montserrat', lineHeight: 1.2 };
    if (type === 'heading') return { fontSize: m.heading, bold: true, color: THEME.navy, fontFamily: 'Montserrat', lineHeight: 1.2 };
    if (type === 'subheading') return { fontSize: m.subheading, bold: true, color: THEME.blue, fontFamily: 'Montserrat', lineHeight: 1.25 };
    return { fontSize: m.body, color: THEME.ink, lineHeight: 1.45 };
  };
  const list = cleanBlocks(blocks);
  // Runs of bullets become one block.
  const merged = [];
  list.forEach((b) => {
    const last = merged[merged.length - 1];
    if (b.type === 'bullet' && last && last.type === 'bullets') last.items.push(b.text);
    else if (b.type === 'bullet') merged.push({ type: 'bullets', items: [b.text] });
    else merged.push(b);
  });
  startPage();
  merged.forEach((b, i) => {
    if (b.type === 'pagebreak') { if (y > frame.top) startPage(); return; }
    const isHead = b.type === 'title' || b.type === 'heading' || b.type === 'subheading';
    const style = styleFor(isHead ? b.type : 'para');
    if (isHead) {
      const h = textHeight(b.text, frame.width, style.fontSize, style.lineHeight);
      const next = merged[i + 1];
      const keep = next && next.type !== 'pagebreak' ? m.body * 3 * 1.45 : 0;
      if (h + keep > room() && y > frame.top) startPage();
      if (b.type === 'heading' && y > frame.top) y += m.gap;
      place(text(frame.left, y, frame.width, h, b.text, style));
      if (b.type !== 'subheading') { pages[pages.length - 1].elements.push(rect(frame.left, y - m.gap + 2, 44, 3, THEME.orange)); y += 6; }
      return;
    }
    const pieces = b.type === 'bullets' ? b.items.map((t) => `•  ${t}`) : [b.text];
    if (b.type === 'bullets') {
      // Bullets fill the page together, starting a new box on the next page.
      let run = [];
      const flush = () => {
        if (!run.length) return;
        const value = run.join('\n');
        place(text(frame.left + 6, y, frame.width - 6, textHeight(value, frame.width - 6, style.fontSize, style.lineHeight), value, style));
        run = [];
      };
      pieces.forEach((item) => {
        const tryValue = run.concat(item).join('\n');
        if (textHeight(tryValue, frame.width - 6, style.fontSize, style.lineHeight) > room()) {
          flush();
          if (textHeight(item, frame.width - 6, style.fontSize, style.lineHeight) > room()) startPage();
        }
        run.push(item);
      });
      flush();
      return;
    }
    // A paragraph: as much as fits here, the rest on the next page.
    let words = b.text.split(/\s+/);
    while (words.length) {
      const whole = words.join(' ');
      const h = textHeight(whole, frame.width, style.fontSize, style.lineHeight);
      if (h <= room()) { place(text(frame.left, y, frame.width, h, whole, style)); break; }
      const lineH = style.fontSize * style.lineHeight;
      if (room() < lineH * 3) { startPage(); continue; }
      let lo = 1;
      let hi = words.length - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (textHeight(words.slice(0, mid).join(' '), frame.width, style.fontSize, style.lineHeight) <= room()) lo = mid;
        else hi = mid - 1;
      }
      const part = words.slice(0, lo).join(' ');
      place(text(frame.left, y, frame.width, textHeight(part, frame.width, style.fontSize, style.lineHeight), part, style));
      words = words.slice(lo);
      startPage();
    }
  });
  return pages.filter((p, i) => i === 0 || p.elements.length > 4);
}

// One page per picture (a PDF's own pages), filling the page.
function picturePages(size, urls) {
  return [].concat(urls || []).filter((u) => typeof u === 'string' && /^(https?:\/\/|\/uploads\/)/.test(u)).slice(0, 200)
    .map((src) => ({ background: '#ffffff', elements: [image(0, 0, size.width, size.height, src, { fit: 'contain' })] }));
}

// Page designs offered in the designer's Templates panel.
function pageTemplates(sizeKey) {
  const size = sizeOf(sizeKey);
  const W = size.width;
  const H = size.height;
  const m = metrics(size);
  const lorem = 'Type your information here. Click any text to change it, drag things to move them, and use the tools on the left to add pictures, shapes and more.';
  const section = flowPages(size, [
    { type: 'heading', text: 'Section Heading' },
    { type: 'para', text: lorem },
    { type: 'subheading', text: 'A smaller heading' },
    { type: 'para', text: 'Add more details here. Keep sentences short so they are easy to read.' },
    { type: 'bullet', text: 'First point' },
    { type: 'bullet', text: 'Second point' },
    { type: 'bullet', text: 'Third point' },
  ])[0];
  const colW = (W - m.margin * 2 - 24) / 2;
  const twoCol = contentFrame(size);
  twoCol.elements.push(
    text(m.margin, m.margin, W - m.margin * 2, m.heading * 1.6, 'Two Column Page', { fontSize: m.heading, bold: true, color: THEME.navy, fontFamily: 'Montserrat' }),
    rect(m.margin, m.margin + m.heading * 1.6, 44, 3, THEME.orange),
    text(m.margin, m.margin + m.heading * 2.2, colW, m.subheading * 1.6, 'Left column', { fontSize: m.subheading, bold: true, color: THEME.blue, fontFamily: 'Montserrat' }),
    text(m.margin, m.margin + m.heading * 2.2 + m.subheading * 1.8, colW, H * 0.5, lorem, { fontSize: m.body, lineHeight: 1.45 }),
    text(m.margin + colW + 24, m.margin + m.heading * 2.2, colW, m.subheading * 1.6, 'Right column', { fontSize: m.subheading, bold: true, color: THEME.blue, fontFamily: 'Montserrat' }),
    text(m.margin + colW + 24, m.margin + m.heading * 2.2 + m.subheading * 1.8, colW, H * 0.5, lorem, { fontSize: m.body, lineHeight: 1.45 })
  );
  const checklist = flowPages(size, [
    { type: 'heading', text: 'What to Bring' },
    { type: 'para', text: 'Check off each item as you pack.' },
    ...['Water bottle with your name', 'Lunch and snacks', 'Pencils and supplies', 'Indoor shoes', 'A great attitude!'].map((t) => ({ type: 'bullet', text: t })),
  ])[0];
  checklist.elements = checklist.elements.map((el) => (el.type === 'text' && /^•/.test(el.text || '') ? { ...el, text: el.text.replace(/• {2}/g, '☐  ') } : el));
  const flyer = {
    background: '#ffffff',
    elements: [
      rect(0, 0, W, H * 0.42, THEME.orange, { fillGradient: { from: THEME.orange, to: '#f4c79b', angle: 135 } }),
      circle(W * 0.72, -W * 0.1, W * 0.4, '#ffffff', { opacity: 0.25 }),
      text(m.margin, H * 0.08, W - m.margin * 2, m.body * 2, 'YOU ARE INVITED', { fontSize: m.body + 2, bold: true, color: THEME.navy, align: 'center', letterSpacing: 4, fontFamily: 'Montserrat' }),
      text(m.margin, H * 0.13, W - m.margin * 2, m.title * 2.6, 'Event Name', { fontSize: m.title + 8, bold: true, color: '#ffffff', align: 'center', fontFamily: 'Lilita One', shadow: { x: 0, y: 3, blur: 0, color: THEME.navy } }),
      text(m.margin, H * 0.3, W - m.margin * 2, m.subheading * 2, 'Date · Time', { fontSize: m.subheading + 2, bold: true, color: THEME.navy, align: 'center', fontFamily: 'Montserrat' }),
      text(m.margin, H * 0.48, W - m.margin * 2, m.subheading * 2, 'Where', { fontSize: m.subheading + 2, bold: true, color: THEME.blue, align: 'center', fontFamily: 'Montserrat' }),
      text(m.margin, H * 0.48 + m.subheading * 2.2, W - m.margin * 2, H * 0.22, 'Tell everyone what the event is about, what to bring, and how to sign up.', { fontSize: m.body + 2, align: 'center', lineHeight: 1.5 }),
      rect(m.margin * 2, H * 0.78, W - m.margin * 4, m.body * 3.6, THEME.navy, { shapeType: 'roundedRect', borderRadius: 30 }),
      text(m.margin * 2, H * 0.78, W - m.margin * 4, m.body * 3.6, 'Sign up today!', { fontSize: m.body + 4, bold: true, color: '#ffffff', align: 'center', valign: 'middle', fontFamily: 'Montserrat' }),
      logo(W / 2 - 32, H - 84, 64),
    ],
  };
  return [
    { name: 'Cover', layout: coverPage(size, { title: 'Booklet Title', tagline: 'A welcome line for your readers.' }) },
    { name: 'Text page', layout: section },
    { name: 'Two columns', layout: { background: '#ffffff', elements: twoCol.elements } },
    { name: 'Checklist', layout: checklist },
    { name: 'Flyer', layout: flyer },
    { name: 'Back cover', layout: backPage(size, { heading: 'Questions?', lines: ['Email: [your email]', 'Phone: [your phone]', 'Website: [your website]'] }) },
  ];
}

// ---------- The four starter booklets ----------
const STARTERS = [
  {
    key: 'parent_orientation',
    title: 'Parent Co-op Orientation',
    cover: { tagline: 'Everything you need to know for a great co-op year.' },
    blocks: [
      { type: 'heading', text: 'Welcome to Co-op!' },
      { type: 'para', text: `We are so glad your family is part of ${GROUP_NAME}. Our co-op runs because parents work together: every family teaches, assists or helps keep the day running smoothly. This booklet walks you through how a co-op day works and what we ask of each family.` },
      { type: 'heading', text: 'Co-op Day Schedule' },
      { type: 'bullet', text: 'Arrival and check-in: [time]' },
      { type: 'bullet', text: 'Morning classes: [time]' },
      { type: 'bullet', text: 'Lunch: [time]' },
      { type: 'bullet', text: 'Afternoon classes: [time]' },
      { type: 'bullet', text: 'Cleanup and dismissal: [time]' },
      { type: 'heading', text: 'Checking In and Out' },
      { type: 'para', text: 'Sign your family in at the front desk kiosk when you arrive and sign out before you leave. A parent or approved guardian must stay on campus for the whole co-op day.' },
      { type: 'heading', text: 'Your Volunteer Role' },
      { type: 'para', text: 'Each parent teaches a class, assists in a class, or serves on a setup/cleanup team or as a floater. You can see your assignments any time in the Parent Portal.' },
      { type: 'bullet', text: 'Arrive 15 minutes before your class to set up.' },
      { type: 'bullet', text: 'Let us know as early as possible if you will be absent, using the Absence/Late Form.' },
      { type: 'bullet', text: 'Help your setup/cleanup team on your assigned day.' },
      { type: 'heading', text: 'Fees and Payments' },
      { type: 'para', text: 'Membership and class fees are billed to your account. Visit the Accounting page in the Parent Portal to view invoices and pay online.' },
      { type: 'heading', text: 'Communication' },
      { type: 'para', text: 'Announcements, the event calendar and chat are all in the Parent Portal. Turn on notifications so you never miss an update.' },
      { type: 'heading', text: 'Policies' },
      { type: 'para', text: 'Please read the Group Policy Handbook. It covers safety, behavior, illness, dress code and what to do if a concern comes up.' },
    ],
    back: { heading: 'Questions?', lines: ['Contact our co-op leaders:', '[name] · [email]', '[name] · [phone]', '', 'Parent Portal: [website]'] },
  },
  {
    key: 'student_orientation',
    title: 'Student Co-op Orientation',
    cover: { tagline: 'Welcome! Here is how co-op works.' },
    blocks: [
      { type: 'heading', text: 'Welcome, Students!' },
      { type: 'para', text: 'Co-op is a place to learn, make friends and have fun. Here are the things you need to know to have a great day.' },
      { type: 'heading', text: 'Your Co-op Day' },
      { type: 'bullet', text: 'Check in with your parent when you arrive.' },
      { type: 'bullet', text: 'Go to your first class on time. Your schedule is in the Student Portal.' },
      { type: 'bullet', text: 'Eat lunch in the lunch area and clean up after yourself.' },
      { type: 'bullet', text: 'Stay with your class until a grown-up dismisses you.' },
      { type: 'heading', text: 'Our Co-op Rules' },
      { type: 'bullet', text: 'Be kind and respectful to everyone.' },
      { type: 'bullet', text: 'Listen to your teachers and helpers.' },
      { type: 'bullet', text: 'Walk inside the building.' },
      { type: 'bullet', text: 'Take care of the building and supplies.' },
      { type: 'bullet', text: 'Stay where a grown-up can see you.' },
      { type: 'heading', text: 'What to Bring' },
      { type: 'bullet', text: 'Your name tag' },
      { type: 'bullet', text: 'A water bottle and lunch' },
      { type: 'bullet', text: 'Supplies for your classes' },
      { type: 'heading', text: 'The Student Portal' },
      { type: 'para', text: 'Log in to see your classes, lessons, grades, the Word of the Week, games and more.' },
    ],
    back: { heading: 'Have a Great Year!', lines: ['If you need help, ask any teacher', 'or co-op helper.', '', 'We are glad you are here!'] },
  },
  {
    key: 'teacher_orientation',
    title: 'Teacher Co-op Orientation',
    cover: { tagline: 'Thank you for sharing your gifts with our students.' },
    blocks: [
      { type: 'heading', text: 'Thank You for Teaching!' },
      { type: 'para', text: `Our teachers and assistants are the heart of ${GROUP_NAME}. This booklet covers what to expect, how to prepare and where to find help.` },
      { type: 'heading', text: 'Before the Semester' },
      { type: 'bullet', text: 'Complete your class description and supply list in the Co-op Teacher Portal.' },
      { type: 'bullet', text: 'Review your class roster, including allergies and notes.' },
      { type: 'bullet', text: 'Plan your lessons and post them in Lesson Plans.' },
      { type: 'heading', text: 'Each Co-op Day' },
      { type: 'bullet', text: 'Arrive at least 15 minutes early to set up your room.' },
      { type: 'bullet', text: 'Take attendance at the start of class.' },
      { type: 'bullet', text: 'Keep students in your room until class ends.' },
      { type: 'bullet', text: 'Leave the room clean and ready for the next class.' },
      { type: 'heading', text: 'Classroom Management' },
      { type: 'para', text: 'Set clear expectations on the first day and keep them consistent. Your assistant can help with small groups, supplies and students who need extra attention.' },
      { type: 'heading', text: 'If You Will Be Absent' },
      { type: 'para', text: 'Submit the Absence/Late Form as early as possible so a substitute can be arranged, and share your lesson plan.' },
      { type: 'heading', text: 'Safety' },
      { type: 'para', text: 'Know where the exits, first aid kit and emergency plan are. Report any injury or concern to a co-op leader right away.' },
    ],
    back: { heading: 'Questions?', lines: ['Teacher coordinator:', '[name] · [email]', '', 'Co-op Teacher Portal: [website]'] },
  },
  {
    key: 'about_group',
    title: 'About Our Group',
    cover: { tagline: 'A community of homeschool families learning together.' },
    blocks: [
      { type: 'heading', text: 'Who We Are' },
      { type: 'para', text: `${GROUP_NAME} is a community of homeschooling families who learn, serve and grow together. We meet for co-op classes, field trips, events and friendship.` },
      { type: 'heading', text: 'What We Offer' },
      { type: 'bullet', text: 'Co-op classes for every age, taught by parents' },
      { type: 'bullet', text: 'Field trips and group events' },
      { type: 'bullet', text: 'Clubs, games and reading challenges' },
      { type: 'bullet', text: 'Family school tools: planners, attendance, grades and transcripts' },
      { type: 'bullet', text: 'Support and encouragement from other families' },
      { type: 'heading', text: 'How Co-op Works' },
      { type: 'para', text: 'Every family helps. Parents teach or assist in classes and serve on teams so the day runs smoothly. Together we offer more than any one family could alone.' },
      { type: 'heading', text: 'Membership' },
      { type: 'para', text: 'Families join by filling out the membership form on our website. Once approved, you will get access to the Parent Portal, class registration and everything our group offers.' },
      { type: 'heading', text: 'Visit Us' },
      { type: 'para', text: 'Come see us at an open house or schedule a tour. We would love to meet your family!' },
    ],
    back: { heading: 'Join Us!', lines: ['Website: [website]', 'Email: [email]', 'Location: [address]'] },
  },
];

function starterPages(starter, sizeKey) {
  const size = sizeOf(sizeKey);
  return [
    coverPage(size, { title: starter.title, tagline: starter.cover.tagline }),
    ...flowPages(size, starter.blocks, { footer: `${GROUP_NAME} · ${starter.title}` }),
    backPage(size, starter.back),
  ];
}

// ---------- Saved layouts ----------
function parseLayout(json) {
  try {
    const layout = JSON.parse(json || '{}');
    if (!layout || !Array.isArray(layout.elements)) return { background: '#ffffff', elements: [] };
    return layout;
  } catch {
    return { background: '#ffffff', elements: [] };
  }
}

// A layout posted from the designer: must be an object with an elements
// array, and not huge.
function cleanLayout(raw) {
  let layout = raw;
  if (typeof raw === 'string') {
    try { layout = JSON.parse(raw); } catch { return null; }
  }
  if (!layout || typeof layout !== 'object' || !Array.isArray(layout.elements)) return null;
  const json = JSON.stringify(layout);
  if (json.length > 1024 * 1024) return null;
  return layout;
}

// Moving between half and full page: everything scales with the page.
function scaleLayout(layout, from, to) {
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  const sf = Math.min(sx, sy);
  return {
    ...layout,
    elements: (layout.elements || []).map((el) => {
      const out = { ...el, x: Math.round((el.x || 0) * sx), y: Math.round((el.y || 0) * sy), width: Math.round((el.width || 0) * sx), height: Math.round((el.height || 0) * sy) };
      if (typeof el.fontSize === 'number') out.fontSize = Math.round(el.fontSize * sf * 10) / 10;
      return out;
    }),
  };
}

async function listBooklets() {
  return db.prepare(
    `SELECT b.*, (SELECT COUNT(*) FROM booklet_pages p WHERE p.booklet_id = b.id) AS "pageCount",
       (SELECT p.layout_json FROM booklet_pages p WHERE p.booklet_id = b.id ORDER BY p.position, p.id LIMIT 1) AS "coverJson"
     FROM booklets b ORDER BY b.updated_at DESC, b.id DESC`
  ).all();
}

async function getBooklet(id) {
  return db.prepare('SELECT * FROM booklets WHERE id = ?').get(id);
}

async function getPages(bookletId) {
  const rows = await db.prepare('SELECT id, position, layout_json FROM booklet_pages WHERE booklet_id = ? ORDER BY position, id').all(bookletId);
  return rows.map((r, i) => ({ id: r.id, number: i + 1, layout: parseLayout(r.layout_json) }));
}

async function touch(bookletId) {
  await db.prepare('UPDATE booklets SET updated_at = now_text() WHERE id = ?').run(bookletId);
}

async function insertPages(bookletId, layouts, afterPosition) {
  const rows = await db.prepare('SELECT id FROM booklet_pages WHERE booklet_id = ? ORDER BY position, id').all(bookletId);
  const ids = rows.map((r) => r.id);
  const insertAt = afterPosition == null ? ids.length : Math.max(0, Math.min(ids.length, afterPosition));
  const created = [];
  for (const layout of layouts) {
    const row = await db.prepare('INSERT INTO booklet_pages (booklet_id, position, layout_json) VALUES (?, 0, ?) RETURNING id').get(bookletId, JSON.stringify(layout));
    created.push(row.id);
  }
  const order = [...ids.slice(0, insertAt), ...created, ...ids.slice(insertAt)];
  for (let i = 0; i < order.length; i += 1) {
    await db.prepare('UPDATE booklet_pages SET position = ? WHERE id = ?').run(i + 1, order[i]);
  }
  await touch(bookletId);
  return created;
}

async function createBooklet({ title, size, starterKey = null, layouts = null }) {
  const sizeKey = SIZES[size] ? size : 'half';
  const t = String(title || '').trim().slice(0, 150) || 'Untitled booklet';
  const row = await db.prepare('INSERT INTO booklets (title, page_size, starter_key) VALUES (?, ?, ?) RETURNING id').get(t, sizeKey, starterKey);
  const starter = STARTERS.find((s) => s.key === starterKey);
  const pages = layouts || (starter ? starterPages(starter, sizeKey) : [{ background: '#ffffff', elements: [] }]);
  await insertPages(row.id, pages);
  return row.id;
}

async function updateBooklet(id, { title, size }) {
  const booklet = await getBooklet(id);
  if (!booklet) return false;
  const t = String(title || '').trim().slice(0, 150) || booklet.title;
  const sizeKey = SIZES[size] ? size : booklet.page_size;
  if (sizeKey !== booklet.page_size) {
    const from = sizeOf(booklet.page_size);
    const to = sizeOf(sizeKey);
    for (const p of await getPages(id)) {
      await db.prepare('UPDATE booklet_pages SET layout_json = ? WHERE id = ?').run(JSON.stringify(scaleLayout(p.layout, from, to)), p.id);
    }
  }
  await db.prepare('UPDATE booklets SET title = ?, page_size = ?, updated_at = now_text() WHERE id = ?').run(t, sizeKey, id);
  return true;
}

async function duplicateBooklet(id) {
  const booklet = await getBooklet(id);
  if (!booklet) return null;
  const pages = await getPages(id);
  return createBooklet({ title: `${booklet.title} (copy)`, size: booklet.page_size, layouts: pages.map((p) => p.layout) });
}

async function deleteBooklet(id) {
  await db.prepare('DELETE FROM booklets WHERE id = ?').run(id);
}

async function pageInBooklet(bookletId, pageId) {
  return db.prepare('SELECT * FROM booklet_pages WHERE id = ? AND booklet_id = ?').get(pageId, bookletId);
}

async function savePage(bookletId, pageId, layout) {
  const page = await pageInBooklet(bookletId, pageId);
  if (!page) return false;
  await db.prepare('UPDATE booklet_pages SET layout_json = ?, updated_at = now_text() WHERE id = ?').run(JSON.stringify(layout), pageId);
  await touch(bookletId);
  return true;
}

// Page actions from the designer's menu. Each returns the page id to show
// next.
async function pageAction(bookletId, pageId, action) {
  const pages = await getPages(bookletId);
  const index = pages.findIndex((p) => p.id === pageId);
  if (index === -1) return null;
  if (action === 'add') return (await insertPages(bookletId, [{ background: '#ffffff', elements: [] }], index + 1))[0];
  if (action === 'duplicate') return (await insertPages(bookletId, [pages[index].layout], index + 1))[0];
  if (action === 'delete') {
    if (pages.length <= 1) return pageId;
    await db.prepare('DELETE FROM booklet_pages WHERE id = ?').run(pageId);
    await touch(bookletId);
    return (pages[index + 1] || pages[index - 1]).id;
  }
  if (action === 'earlier' || action === 'later') {
    const to = action === 'earlier' ? index - 1 : index + 1;
    if (to < 0 || to >= pages.length) return pageId;
    const order = pages.map((p) => p.id);
    [order[index], order[to]] = [order[to], order[index]];
    for (let i = 0; i < order.length; i += 1) await db.prepare('UPDATE booklet_pages SET position = ? WHERE id = ?').run(i + 1, order[i]);
    await touch(bookletId);
    return pageId;
  }
  return pageId;
}

// Word (.docx) HTML from mammoth -> text blocks.
function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)));
}
function blocksFromHtml(html) {
  const blocks = [];
  const re = /<(h[1-6]|p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  let sawTitle = false;
  while ((m = re.exec(String(html || '')))) {
    const tag = m[1].toLowerCase();
    const inner = m[2];
    const value = decodeEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t]+/g, ' ').trim();
    if (!value) continue;
    if (tag === 'h1') { blocks.push({ type: sawTitle ? 'heading' : 'title', text: value }); sawTitle = true; }
    else if (tag === 'h2') blocks.push({ type: 'heading', text: value });
    else if (/^h[3-6]$/.test(tag)) blocks.push({ type: 'subheading', text: value });
    else if (tag === 'li') blocks.push({ type: 'bullet', text: value });
    else if (/^\s*<(strong|b)>[\s\S]*<\/(strong|b)>\s*$/i.test(inner) && value.length < 90) blocks.push({ type: 'subheading', text: value });
    else blocks.push({ type: 'para', text: value });
  }
  return blocks;
}

// Saddle-stitch order for printing a half page booklet two pages per
// sheet (landscape letter, print both sides, flip on the short edge, fold
// in half): returns sheet sides, each { left, right } page index or null
// for a blank.
function bookletSpreads(pageCount) {
  const total = Math.max(4, Math.ceil(pageCount / 4) * 4);
  const idx = (n) => (n <= pageCount ? n - 1 : null);
  const sides = [];
  for (let s = 0; s < total / 4; s += 1) {
    sides.push({ left: idx(total - 2 * s), right: idx(1 + 2 * s) });
    sides.push({ left: idx(2 + 2 * s), right: idx(total - 1 - 2 * s) });
  }
  return sides;
}

// One time: the four starter booklets, so admins have something to edit
// right away.
async function addStarterBookletsOnce() {
  const { appSetting, setAppSetting } = require('./appSettings');
  const FLAG = 'booklet_starters_v1';
  if (await appSetting(FLAG, '')) return 0;
  let made = 0;
  for (const s of STARTERS) {
    const exists = await db.prepare('SELECT id FROM booklets WHERE starter_key = ?').get(s.key);
    if (exists) continue;
    await createBooklet({ title: s.title, size: 'half', starterKey: s.key });
    made += 1;
  }
  await setAppSetting(FLAG, '1');
  return made;
}

module.exports = {
  SIZES, STARTERS, sizeOf, pageTemplates, flowPages, picturePages, cleanBlocks, blocksFromHtml, starterPages,
  cleanLayout, scaleLayout, listBooklets, getBooklet, getPages, createBooklet, updateBooklet, duplicateBooklet, deleteBooklet,
  savePage, pageAction, insertPages, bookletSpreads, addStarterBookletsOnce, parseLayout,
};
