// A real request: "Customize the public homepage. Using the information
// in this photo [the Sanford Homeschoolers welcome flyer]. List the key
// features such as homeschool management, diplomas, transcripts, rewards,
// resources, reading challenges, student portal activities. List group
// features such as field trips, classes, community, park days, holiday
// parties etc. Link for more class information. Link for more group
// community information (activities and events). Contact button and
// page. Co-op classes are only on Wednesdays 9am-2pm."
//
// Builds ready-made Home, Co-op Classes, Community and Contact pages in
// the site editor's own format. Main Admin > Public Homepage > "Load the
// Sanford Homeschoolers pages" puts them in the DRAFT only - nothing goes
// live until an admin previews and clicks Publish in the editor, and every
// word stays editable there. Each element carries its own mobile layout
// (stacked in reading order) so the feature grids read correctly on
// phones.
const crypto = require('crypto');
const R = require('../public/js/site-render');

const MW = 320;
const id = (p) => `${p}_${crypto.randomBytes(6).toString('hex')}`;
const esc = (s) => R.esc(s);

// Headings use a wide display font, so allow more width per character.
// `mobile`: phones scale the layout up to the screen (320 units -> ~375-390px)
// but not the text, so in layout units text is about 1/1.15 of its size.
function textH(plain, width, size, lh, mobile) {
  const s = mobile ? size / 1.15 : size;
  // Body text measures about 0.47em per character on the live site; on
  // phones it's estimated at 0.5em (a real request: "On all the public
  // pages some of the text is falling out of the boxes" - narrower phones
  // fit fewer characters a line than the old estimate assumed).
  const cpl = Math.max(8, Math.floor(width / (s * (size >= 20 ? 0.66 : mobile ? 0.56 : 0.47))));
  const lines = String(plain).split('\n').reduce((n, para) => n + Math.max(1, Math.ceil(para.length / cpl)), 0);
  return Math.ceil(lines * s * lh) + 10;
}
const SIZES = { h1: [48, 1.15], h2: [36, 1.2], h3: [26, 1.25], p: [17, 1.6], small: [14, 1.5] };

// One element; `plain` (for text) sizes it on desktop and mobile.
function text(html, tag, style, x, y, w, extraStyle, plain) {
  const [size, lh] = SIZES[style];
  const p = plain || html.replace(/<[^>]+>/g, '');
  return { id: id('e'), type: 'text', name: tag === 'p' ? 'Paragraph' : 'Heading', layout: { desktop: { x, y, w, h: textH(p, w, size, lh) } }, props: { tag, textStyle: style, html }, style: { ...(extraStyle || {}) }, _plain: p, _size: style };
}
const button = (label, href, x, y, w, extra) => ({ id: id('e'), type: 'button', name: 'Button', layout: { desktop: { x, y, w: w || 220, h: 52 } }, props: { label, link: { href } }, style: { ...(extra || {}) } });
// A real request: "Buttons for each category ... should be smaller, fit to
// text." A shorter button sized to its own label (about 8.4px a character
// at 15px), centered on cx; it keeps that width on phones too.
const SMALL_BTN_H = 40;
const smallButton = (label, href, cx, y) => {
  const w = Math.round(String(label).length * 8.4 + 40);
  const b = button(label, href, Math.round(cx - w / 2), y, w, { fontSize: 15 });
  b.layout.desktop.h = SMALL_BTN_H;
  b._fit = true;
  return b;
};
const icon = (name, x, y, color, size) => ({ id: id('e'), type: 'icon', name: 'Icon', layout: { desktop: { x, y, w: size || 48, h: size || 48 } }, props: { icon: name }, style: { color: color || 'theme:primary' } });
// A bordered card (white, thin border, rounded) drawn behind content.
const box = (x, y, w, h) => ({ id: id('e'), type: 'shape', name: 'Card', layout: { desktop: { x, y, w, h } }, props: {}, style: { bg: '#FFFFFF', borderColor: '#D5DCE5', borderWidth: 1, borderStyle: 'solid', radius: 14, shadow: 'sm' } });
const widget = (type, x, y, w, h, props) => ({ id: id('e'), type, name: type, layout: { desktop: { x, y, w, h } }, props: props || {}, style: {} });

// Section from elements listed in reading order: desktop positions as
// given, mobile stacked one under another in that same order.
function section(name, els, bg, extra) {
  let my = 28;
  let prev = null;
  let card = null; // { el, top, left: n elements still inside }
  const closeCard = () => {
    if (!card) return;
    // my already includes the 16px gap after the card's last line.
    card.el.layout.mobile = { x: 8, y: card.top, w: MW - 16, h: my - card.top - 8 };
    my += 6;
    card = null;
  };
  const inset = () => (card ? 26 : 16);
  els.forEach((el, i) => {
    el.z = i + 1;
    const d = el.layout.desktop;
    if (el._card) {
      card = { el, top: my, left: el._card };
      delete el._card;
      my += 18;
      return;
    }
    // A title beside its icon (featureGrid): same row, to the right.
    if (el._beside && prev) {
      const pm = prev.layout.mobile;
      const x = pm.x + pm.w + ICON_GAP;
      const top = el._mobileTop || 0;
      el.layout.mobile = { x, y: pm.y + top, w: MW - inset() - x, h: (el._oneLine || pm.h) - top };
      my = Math.max(pm.y + pm.h, el.layout.mobile.y + el.layout.mobile.h) + 10;
      delete el._mobileTop;
      delete el._beside;
      delete el._oneLine;
      delete el._plain;
      delete el._size;
      prev = el;
      if (card && --card.left === 0) closeCard();
      return;
    }
    let w = MW - 2 * inset();
    let h = d.h;
    if (el.type === 'icon') w = d.w || 48;
    else if (el.type === 'button') w = el._fit ? Math.min(MW - 32, d.w) : Math.min(MW - 32, Math.max(200, d.w));
    if (el.type === 'text') {
      const [size, lh] = SIZES[el._size];
      const mobileSize = el._size === 'h1' ? 32 : el._size === 'h2' ? 26 : size;
      h = textH(el._plain, w, mobileSize, lh, true);
    }
    const centered = el.style && el.style.align === 'center';
    const nextIsBeside = els[i + 1] && els[i + 1]._beside;
    el.layout.mobile = { x: nextIsBeside ? inset() : centered || el.type === 'button' || el.type === 'icon' ? Math.round((MW - w) / 2) : inset(), y: my, w, h: el.type === 'icon' ? w : h };
    my += el.layout.mobile.h + (el.type === 'icon' ? 8 : 16);
    delete el._plain;
    delete el._size;
    delete el._fit;
    prev = el;
    if (card && --card.left === 0) closeCard();
  });
  const desktopH = Math.max(120, ...els.map((e) => e.layout.desktop.y + e.layout.desktop.h)) + 56;
  return { id: id('s'), name, height: { desktop: desktopH, mobile: my + 20 }, bg: bg || { type: 'color' }, elements: els, ...(extra || {}) };
}

const light = { type: 'color', color: 'theme:light' };
const BLUE_BG = { type: 'color', color: '#E3EEFB' };
const PURPLE_BG = { type: 'color', color: '#EFE6F8' };
const GREEN_BG = { type: 'color', color: '#E3F3E6' };
const hero = { type: 'gradient', gradient: { from: 'theme:primary', to: 'theme:accent', angle: 135 } };
const white = { color: '#FFFFFF', align: 'center' };
const center = { align: 'center' };

// A grid of icon + title + text items, 3 per row; reading order is item
// by item so a phone shows each one whole. A real request: "icons should
// be to the left of the title. Shrink to fit titles on one row" - each
// title sits beside its icon on one line, its font sized to its length.
const ICON = 34;
const ICON_GAP = 10;

// A real request: "Make sure all fonts on all the public pages are the
// same size. Titles should naturally be slightly larger then their
// descriptions." Every feature title (feature cards and homepage check
// lists) is one fixed size - no more shrinking long titles to fit one
// line - and wraps instead; every description is the normal paragraph
// size. Returns the title element; its desktop height is its real
// (possibly two-line) height, and its mobile height is set the same way.
const FEATURE_TITLE = 20;
const FEATURE_TITLE_MOBILE = 19;
function featureTitle(title, x, y, w, mobileW, markSize, em = 0.6, { size = FEATURE_TITLE, mobileSize = FEATURE_TITLE_MOBILE, weight } = {}) {
  const FEATURE_TITLE = size;
  const FEATURE_TITLE_MOBILE = mobileSize;
  const lh = SIZES.h3[1];
  const top = (fs) => Math.max(0, Math.round((markSize - fs * lh) / 2));
  // Bold Montserrat measures about 0.54em per character at these sizes.
  // On phones the whole layout is scaled to the screen, which measures
  // closer to 0.46em per character in layout units.
  const lines = (fs, width, e) => Math.max(1, Math.ceil(String(title).length / Math.max(8, Math.floor(width / (fs * e)))));
  const textH = (t, width, fs, e = em) => Math.ceil(lines(fs, width, e) * fs * lh) + 10;
  const t = text(esc(title), 'h3', 'h3', x, y + top(FEATURE_TITLE), w, { fontSize: FEATURE_TITLE, ...(weight ? { fontWeight: weight } : {}) });
  t.layout.desktop.h = Math.max(markSize - top(FEATURE_TITLE), textH(title, w, FEATURE_TITLE) - 10);
  t.styleBy = { mobile: { fontSize: FEATURE_TITLE_MOBILE } };
  t._mobileTop = top(FEATURE_TITLE_MOBILE);
  t._beside = true;
  t._oneLine = Math.max(markSize, top(FEATURE_TITLE_MOBILE) + textH(title, mobileW, FEATURE_TITLE_MOBILE, 0.54) - 10);
  return t;
}

// cards: true (a real request: "On the individual public pages. There
// should be border around the features cards") draws a bordered card
// behind each item.
function featureGrid(items, top, { cards = false } = {}) {
  const els = [];
  const colW = 280;
  const gap = 50;
  // Inside a card the text leaves a right margin on a computer, and on a
  // phone the card's own padding (26 each side, not 16) narrows it - the
  // old estimate used the full width, so titles that wrapped ran into the
  // description under them.
  const inCard = cards ? 12 : 0;
  const titleW = colW - ICON - ICON_GAP - inCard;
  const mobileTitleW = MW - (cards ? 52 : 32) - ICON - ICON_GAP;
  let rowY = top;
  for (let i = 0; i < items.length; i += 3) {
    const row = items.slice(i, i + 3);
    let rowH = 0;
    const built = row.map(([ic, title, body], j) => {
      const x = 40 + j * (colW + gap);
      const ico = icon(ic, x, rowY, null, ICON);
      const t = featureTitle(title, x + ICON + ICON_GAP, rowY, titleW, mobileTitleW, ICON);
      const headH = Math.max(ICON, t.layout.desktop.y - rowY + t.layout.desktop.h);
      const b = text(esc(body), 'p', 'p', x, rowY + headH + 10, colW - inCard);
      rowH = Math.max(rowH, headH + 10 + b.layout.desktop.h);
      return { x, parts: [ico, t, b] };
    });
    built.forEach(({ x, parts }) => {
      if (cards) {
        const card = box(x - 18, rowY - 18, colW + 36, rowH + 36);
        card._card = parts.length;
        els.push(card);
      }
      els.push(...parts);
    });
    rowY += rowH + (cards ? 56 : 36);
  }
  return els;
}

function pageHeader(title, intro) {
  const h = text(esc(title), 'h1', 'h1', 90, 70, 800, white);
  const p = text(esc(intro), 'p', 'p', 140, 70 + h.layout.desktop.h + 14, 700, white);
  return section('Page header', [h, p], hero);
}

// A real request: "The public homepage instead of the feature boxes let's
// do one box for each subject with check marks for each feature and a
// short description under each title like there currently is." One
// bordered box holding the subject's own heading lines (`head` - already-
// built text elements, desktop y relative to the box's top), then every
// feature as a check mark + title with its short description under it,
// two columns on a computer, then the subject's button. Returns the
// elements in reading order (box first) and the bottom of the box.
const CHECK = 24;
const COMPACT_CHECK = 20;
// compact (a real request: "On the main public homepage let's shrink each
// feature card by half. For easier scrolling"): feature names only, three
// columns on desktop - each card's button leads to the full descriptions.
function checklistBox(head, items, top, buttonSpec, { compact = false } = {}) {
  const boxX = 40;
  const boxW = 900;
  const inner = [];
  let y = top + 34;
  head.forEach((el) => {
    el.layout.desktop.y = y;
    y += el.layout.desktop.h + 10;
    inner.push(el);
  });
  y += 18;
  const perRow = compact ? 3 : 2;
  const colW = compact ? 280 : 360;
  const cols = compact ? [70, 360, 650] : [100, 540];
  const titleW = colW - CHECK - 10;
  const mobileTitleW = MW - 52 - CHECK - 10;
  for (let i = 0; i < items.length; i += perRow) {
    let rowH = 0;
    items.slice(i, i + perRow).forEach(([, title, body], j) => {
      const x = cols[j];
      const mark = compact ? COMPACT_CHECK : CHECK;
      const ck = icon('check', x, y, 'theme:primary', mark);
      // A real request: "The check mark features shouldn't be bold and such
      // large font, shrink it" - the compact home-page cards use regular
      // weight at a smaller size (and a slightly smaller check mark).
      const t = compact
        ? featureTitle(title, x + mark + 10, y, colW - mark - 10, MW - 52 - mark - 10, mark, 0.52, { size: 16, mobileSize: 15, weight: 400 })
        : featureTitle(title, x + CHECK + 10, y, titleW, mobileTitleW, CHECK, 0.6);
      const headH = Math.max(mark, t.layout.desktop.y - y + t.layout.desktop.h);
      if (compact) {
        rowH = Math.max(rowH, headH);
        inner.push(ck, t);
        return;
      }
      const d = text(esc(body), 'p', 'p', x + CHECK + 10, y + headH + 4, colW - CHECK - 10);
      rowH = Math.max(rowH, headH + 4 + d.layout.desktop.h);
      inner.push(ck, t, d);
    });
    y += rowH + (compact ? 10 : 18);
  }
  if (buttonSpec) {
    const [label, href, w] = buttonSpec;
    if (compact) {
      inner.push(smallButton(label, href, 490, y + 8));
      y += 8 + SMALL_BTN_H;
    } else {
      inner.push(button(label, href, Math.round((980 - w) / 2), y + 8, w));
      y += 8 + 52;
    }
  }
  const card = box(boxX, top, boxW, y + 30 - top);
  card._card = inner.length;
  return { els: [card, ...inner], bottom: y + 30 };
}

// "There should also be a clear division line between each section" - a
// full-width line along the top of a homepage section.
function withTopDivider(sec) {
  const line = { id: id('e'), type: 'line', name: 'Divider', layout: { desktop: { x: 0, y: 0, w: 980, h: 4 }, mobile: { x: 0, y: 0, w: MW, h: 4 } }, props: {}, style: { color: '#7D8CA3', thickness: 3 }, z: 0 };
  sec.elements.unshift(line);
  return sec;
}

const COOP_FEATURES = [
  ['clock', 'Hours', 'Wednesdays, 9:00 am - 2:00 pm.'],
  ['users', 'Parent-Led Volunteers', 'Classes are taught and run by member parents and volunteers.'],
  ['home', 'No Drop-Off', 'Parents stay on site during co-op - it\'s a family community, not a drop-off program.'],
  ['chat', 'Clubs for Moms', 'Moms can connect and join clubs of their own while kids are in class.'],
  ['heart', 'Neurodivergent Welcome', 'An inclusive space where every kind of learner belongs.'],
  ['check-circle', '2-4 Classes, Your Choice', 'Choose 2 to 4 classes for each student - whatever fits your family.'],
  ['leaf', 'Fall Semester', 'August - November.'],
  ['sun', 'Spring Semester', 'February - April.'],
  ['calendar', '10-12 Week Semesters', 'Each semester runs 10 to 12 weeks.'],
];

const GROUP_FEATURES = [
  ['calendar', 'Field Trips', 'Hands-on outings around North Carolina planned by and for our families.'],
  ['gift', 'Events & Holiday Parties', 'Seasonal celebrations, holiday parties and special events all year long.'],
  ['sun', 'Park Days', 'Relaxed meetups where kids play and parents connect.'],
  ['users', 'Teen Hangouts', 'Time for teens to build friendships with other homeschooled teens.'],
  ['heart', 'Community Service', 'Ways for families to give back to Sanford together.'],
  ['chat', 'Parent Support', 'Encouragement, advice and friendship from experienced homeschool parents.'],
  // A real request: "Business directory, resource list, buy/sell/trade
  // should be moved to community section."
  ['globe', 'Giant Resource List', 'A huge, curated list of homeschool resources and curriculum ideas.'],
  ['map-pin', 'Business Directory', 'Find and support member-owned and family-friendly local businesses.'],
  ['tag', 'Buy / Sell / Trade', 'Pass along curriculum, books and supplies to other families.'],
];

// A real request: "Family homeschool hub should say weekly planner,
// annual planner for curriculum, attendance tracking, kids portfolios"
// (the directory/resource/trade items moved to GROUP_FEATURES).
const MEMBER_FEATURES = [
  ['clock', 'Weekly Planner', 'Plan each week\'s lessons and activities so everyone knows what\'s next.'],
  ['calendar', 'Annual Planner for Curriculum', 'Map out your curriculum for the whole school year.'],
  ['check-circle', 'Attendance Tracking', 'Track school days and attendance for each child, ready when you need records.'],
  ['camera', 'Kids\' Portfolios', 'Keep samples of each child\'s best work together, year after year.'],
  ['pencil', 'Custom Transcripts', 'Build professional high school transcripts with grades, credits and GPA.'],
  ['award', 'High School Diplomas', 'Design and print your own personalized high school diplomas.'],
  ['star', 'Rewards', 'Badges and certificates that celebrate your students\' achievements.'],
  ['book', 'Reading Challenges', 'Fun reading challenges that keep kids turning pages.'],
  ['users', 'Student Portal', 'Students log in for their own classes, lessons and activities.'],
];

const MAIN_DESCRIPTION =
  'We are a 501(c)(3) nonprofit, secular and inclusive organization, established in 2019, and located in Sanford, North Carolina. Sanford Homeschooler\u2019s mission is to facilitate and maintain a self directed learning environment by allowing our children to deeply engage with the world through their passions and interests. We embrace choice and freedom along with collaboration between peers, parents, instructors, and the local community. We pride ourselves on being a diverse group that provides an affordable, accessible, and non-coercive space for learning experiences and building community.';

function homePage() {
  // A real request: "About should be under the welcome header on the main
  // public page" - the mission statement sits right under "Welcome to
  // Sanford Homeschoolers!" in the welcome banner, followed by the
  // participation note and the Join/Contact buttons.
  const h1 = text('Welcome to Sanford Homeschoolers!', 'h1', 'h1', 40, 72, 900, white);
  const about = text(esc(MAIN_DESCRIPTION), 'p', 'p', 110, 72 + h1.layout.desktop.h + 18, 760, white);
  const optional = text(
    esc('All group activities are optional, so your family can choose how much you would like to participate. You do NOT have to enroll in co-op classes to be a member of our group.'),
    'p', 'p', 140, about.layout.desktop.y + about.layout.desktop.h + 14, 700, { ...white, fontWeight: 700 }
  );
  const by = optional.layout.desktop.y + optional.layout.desktop.h + 26;
  const s1 = section('Welcome', [h1, about, optional, button('Join Us', '/register', 270, by, 200), button('Contact Us', '/contact', 510, by, 200)], hero);

  // Each subject is one box: heading, its short description, then a
  // check mark list of its features (a real request), on its own color
  // ("Blue for co-op classes, purple for community, green for family
  // hub").
  const t3 = text('Co-op Classes', 'h2', 'h2', 90, 0, 800, center);
  const when = text('<strong>Wednesdays &middot; 9:00 am &ndash; 2:00 pm</strong>', 'p', 'h3', 190, 0, 600, { ...center, color: 'theme:primary' }, 'Wednesdays · 9:00 am – 2:00 pm');
  const p3 = text(esc('Parent-led classes for every age, from science and art to writing and more. An optional add-on for group members, with its own semester fee plus each class fee. Members register online through the Parent Portal.'), 'p', 'p', 140, 0, 700, center);
  const box3 = checklistBox([t3, when, p3], COOP_FEATURES, 40, ['Class Information', '/classes', 220], { compact: true });
  const s3 = section('Co-op Classes', box3.els, BLUE_BG);

  const t4 = text('Our Community', 'h2', 'h2', 90, 0, 800, center);
  const p4 = text(esc('Something is happening every day of the week.'), 'p', 'p', 140, 0, 700, center);
  const box4 = checklistBox([t4, p4], GROUP_FEATURES, 40, ['Activities & Events', '/community', 220], { compact: true });
  const s4 = section('Group Activities', box4.els, PURPLE_BG);

  const t5 = text('Your Family\'s Homeschool Hub', 'h2', 'h2', 90, 0, 800, center);
  const p5 = text(esc('Membership includes online tools for parents and students.'), 'p', 'p', 140, 0, 700, center);
  const box5 = checklistBox([t5, p5], MEMBER_FEATURES, 40, ['Explore the Family Hub', '/family-hub', 240], { compact: true });
  const s5 = section('Member Features', box5.els, GREEN_BG);

  const t6 = text('Upcoming Events', 'h2', 'h2', 60, 48, 860);
  const s6 = section('Upcoming Events', [t6, widget('events', 60, 48 + t6.layout.desktop.h + 16, 860, 220, { limit: 4 })], null, { autoHide: true });

  const t7 = text('Ready to join Sanford Homeschoolers?', 'h2', 'h2', 90, 56, 800, white);
  const p7 = text(esc('Create your family\'s account, or send us a message - we\'d love to meet you.'), 'p', 'p', 140, 56 + t7.layout.desktop.h + 10, 700, white);
  const b7 = p7.layout.desktop.y + p7.layout.desktop.h + 24;
  // A real request: "Ready to join Sanford Homeschoolers at the bottom of
  // the public homepage. The buttons should all be the same size."
  const s7 = section('Join', [t7, p7, button('Member Registration', '/register', 125, b7, 230), button('See Pricing', '/pricing', 375, b7, 230), button('Contact Us', '/contact', 625, b7, 230)], hero);

  return { title: 'Home', slug: 'home', isHome: true, seo: { description: 'A 501(c)(3) nonprofit, secular and inclusive homeschool organization in Sanford, North Carolina, established in 2019 - co-op classes, field trips, park days and community.' }, sections: [s1, ...[s3, s4, s5, s6, s7].map(withTopDivider)] };
}

function classesPage() {
  const t = text('Co-op Classes on Wednesdays', 'h2', 'h2', 90, 56, 800, center);
  const when = text('<strong>Every Wednesday &middot; 9:00 am &ndash; 2:00 pm</strong>', 'p', 'h3', 190, 56 + t.layout.desktop.h + 8, 600, { ...center, color: 'theme:primary' }, 'Every Wednesday · 9:00 am – 2:00 pm');
  const body = text(
    esc('Our co-op classes are taught by member parents and volunteers. Classes are grouped by age and grade, and change each semester. Co-op is an optional add-on for group members: it has its own fee each semester on top of group membership, plus each class fee. Members browse the class schedule and register their students online through the Parent Portal, where fees and due dates are shown on their account.'),
    'p', 'p', 140, when.layout.desktop.y + when.layout.desktop.h + 14, 700, center
  );
  // A real request: "Co-op classes page should have all the feature boxes
  // like the other pages."
  const grid = featureGrid(COOP_FEATURES, body.layout.desktop.y + body.layout.desktop.h + 54, { cards: true });
  const s1 = section('Class details', [t, when, body, ...grid]);
  const t2 = text('Our Co-op Classes', 'h2', 'h2', 60, 48, 860);
  const s2 = section('Classes', [t2, widget('classes', 60, 48 + t2.layout.desktop.h + 16, 860, 240, { showButton: true })], light, { autoHide: true });
  const t3 = text('Questions about classes?', 'h2', 'h2', 90, 56, 800, center);
  const s3 = section('Questions', [t3, button('See Pricing', '/pricing', 270, 56 + t3.layout.desktop.h + 20, 200), button('Contact Us', '/contact', 510, 56 + t3.layout.desktop.h + 20, 200)]);
  // A real request: "Show the public view of the co-op classes on the
  // bottom of the public classes page." (Classes from schedule grids
  // marked Visible to public, day and time order.)
  return { title: 'Co-op Classes', slug: 'classes', sections: [pageHeader('Co-op Classes', 'Wednesdays, 9am - 2pm, for every age.'), s1, s3, s2] };
}

function communityPage() {
  const t = text('Something for every family', 'h2', 'h2', 90, 56, 800, center);
  const p = text(esc('All group activities are optional - join in as much or as little as you like. Members see the full calendar and sign up in the Parent Portal.'), 'p', 'p', 140, 56 + t.layout.desktop.h + 10, 700, center);
  const grid = featureGrid(GROUP_FEATURES, p.layout.desktop.y + p.layout.desktop.h + 54, { cards: true });
  const s1 = section('Activities', [t, p, ...grid]);
  const t2 = text('Upcoming Events', 'h2', 'h2', 60, 48, 860);
  const s2 = section('Upcoming Events', [t2, widget('events', 60, 48 + t2.layout.desktop.h + 16, 860, 260, { limit: 8 })], light, { autoHide: true });
  const t3 = text('Come join us!', 'h2', 'h2', 90, 56, 800, white);
  const b = 56 + t3.layout.desktop.h + 20;
  const s3 = section('Join', [t3, button('Member Registration', '/register', 250, b, 230), button('Contact Us', '/contact', 510, b, 220)], hero);
  return { title: 'Community', slug: 'community', sections: [pageHeader('Community, Activities & Events', 'Field trips, park days, holiday parties, teen hangouts, a resource list, business directory and more.'), s1, s2, s3] };
}

// A real request: "Pricing page. $20 annual group membership and
// features. Co-op $45/semester + additional class fees." The prices come
// live from Main Admin > Settings > Pricing.
function pricingPage() {
  const t = text('Start with group membership', 'h2', 'h2', 90, 56, 800, center);
  const p = text(esc('Group membership is the first step and the main membership for your whole family. Co-op classes are an optional add-on with their own semester fee, plus each class fee.'), 'p', 'p', 140, 56 + t.layout.desktop.h + 10, 700, center);
  const grid = widget('pricing', 60, p.layout.desktop.y + p.layout.desktop.h + 30, 860, 640);
  grid.layout.desktop.h = 640;
  const s1 = section('Pricing', [t, p, grid]);
  s1.height.mobile = Math.max(s1.height.mobile, 1500);
  const t2 = text('Questions about membership?', 'h2', 'h2', 90, 56, 800, center);
  const s2 = section('Questions', [t2, button('Contact Us', '/contact', 380, 56 + t2.layout.desktop.h + 20, 220)], light);
  return { title: 'Pricing', slug: 'pricing', sections: [pageHeader('Membership & Pricing', 'Group membership and co-op classes'), s1, s2] };
}

// A real request: "Add a public page called family hub. Create a longer
// description explains how each family can manage their homeschool needs,
// classes and assignments through the family school management portal."
const FAMILY_HUB_FEATURES = [
  ['home', 'Family Classes', 'Create your own classes for each child, add lessons and assignments - videos, readings, files, quizzes and work your students hand in - and set due dates.'],
  ['book', 'Ready-Made Lesson Plans', 'Start from lesson plans shared by the co-op and make them your own, or build your plans from scratch.'],
  ['check-circle', 'Grades & Gradebook', 'Grade assignments and quizzes, and see every student\'s progress and grades in one place.'],
  ['calendar', 'Attendance', 'Track your school days and attendance for each child - ready when you need records.'],
  ['pencil', 'Daily Learning Log', 'Jot down what each child learned today, including field trips, reading and hands-on projects.'],
  ['clock', 'Annual & Weekly Planners', 'Map out your school year, then plan each week so everyone knows what\'s next.'],
  ['award', 'Transcripts & Diplomas', 'Build a professional high school transcript with credits and GPA, and design your own diploma.'],
  ['star', 'Rewards Certificates', 'Celebrate milestones with printable certificates and rewards.'],
  ['camera', 'Portfolio', 'Keep samples of your students\' best work together, year after year.'],
  // Folded in from the Member Features list, which this page used to
  // repeat in a second section below Join (a real request: "On the family
  // hub page features are listed twice. The join section should be at the
  // bottom of the page").
  ['book', 'Reading Challenges', 'Fun reading challenges that keep kids turning pages.'],
  ['users', 'Student Portal', 'Students log in to see what is due, do their work and hand it in.'],
];

function familyHubPage() {
  const t1 = text('Your homeschool, organized in one place', 'h2', 'h2', 90, 56, 800, center);
  const intro = [
    'Every member family gets Family School Management - a private portal for running your own homeschool alongside everything the co-op offers. Plan your year, teach your own classes, give and grade assignments, and keep the records you need, all from your computer or phone.',
    'It works the way your family does. Set up a class for each subject and each child, add lessons with videos, readings, files and quizzes, and give assignments with due dates. Your students log in to the Student Portal to see what is due, complete their work and hand it in, and you grade it and see their progress at a glance.',
    'Your records build themselves as you go. Attendance, a daily learning log, grades and a portfolio of your students\' work are all saved in one place, and when the time comes you can print a professional high school transcript and design your own diploma - with your family school\'s own name, logo and colors.',
  ];
  let y = 56 + t1.layout.desktop.h + 14;
  const paras = intro.map((txt) => {
    const el = text(esc(txt), 'p', 'p', 110, y, 760, center);
    y += el.layout.desktop.h + 12;
    return el;
  });
  const s1 = section('About the Family Hub', [t1, ...paras]);

  const t2 = text('What your family can do', 'h2', 'h2', 90, 56, 800, center);
  const grid = featureGrid(FAMILY_HUB_FEATURES, 56 + t2.layout.desktop.h + 54, { cards: true });
  const s2 = section('Family Hub Features', [t2, ...grid], light);

  const t3 = text('How it works', 'h2', 'h2', 90, 56, 800, center);
  const steps = [
    '1. Join Sanford Homeschoolers - group membership includes the Family Hub.',
    '2. Sign in and open Family School Management from your portal.',
    '3. Add your students and set up your family school\'s name, logo and colors.',
    '4. Create classes, use a co-op lesson plan or write your own, and give assignments.',
    '5. Your students complete their work in the Student Portal - you grade it, track attendance and keep your records up to date.',
  ];
  let sy = 56 + t3.layout.desktop.h + 14;
  const stepEls = steps.map((txt) => {
    const el = text(esc(txt), 'p', 'p', 190, sy, 600);
    sy += el.layout.desktop.h + 6;
    return el;
  });
  const s3 = section('How It Works', [t3, ...stepEls]);

  const t4 = text('Ready to bring your homeschool together?', 'h2', 'h2', 90, 56, 800, white);
  const b = 56 + t4.layout.desktop.h + 24;
  const s4 = section('Join', [t4, button('Become a Member', '/register', 250, b, 230), button('See Pricing', '/pricing', 510, b, 220)], hero);
  return {
    title: 'Family Hub',
    slug: 'family-hub',
    seo: { description: 'Family School Management for Sanford Homeschoolers members: classes, assignments, grades, attendance, planners, transcripts and diplomas in one place.' },
    sections: [pageHeader('Family Hub', 'Manage your homeschool, classes and assignments in one place.'), s1, s2, s3, s4],
  };
}

function contactPage(site) {
  const lines = [];
  if (site && site.contactEmail) lines.push(`Email: <a href="mailto:${esc(site.contactEmail)}">${esc(site.contactEmail)}</a>`);
  if (site && site.contactPhone) lines.push(`Phone: <a href="tel:${esc(site.contactPhone)}">${esc(site.contactPhone)}</a>`);
  lines.push('Sanford, North Carolina');
  const t = text('We\'d love to hear from you', 'h2', 'h2', 60, 56, 360);
  const p = text(esc('Questions about membership, co-op classes or activities? Send us a message and a group leader will get back to you.'), 'p', 'p', 60, 56 + t.layout.desktop.h + 12, 360);
  const info = text(lines.join('<br>'), 'p', 'p', 60, p.layout.desktop.y + p.layout.desktop.h + 16, 360, {}, lines.join('\n').replace(/<[^>]+>/g, ''));
  const form = widget('contactform', 460, 56, 480, 600, { title: 'Send us a message', buttonLabel: 'Send Message' });
  return { title: 'Contact', slug: 'contact', sections: [pageHeader('Contact Us', 'Sanford Homeschoolers - Sanford, North Carolina'), section('Contact', [t, p, info, form])] };
}

// Puts the four pages into `doc` (a draft): the home page is replaced;
// a page already using one of the other slugs is replaced in place,
// otherwise added. The menu gets a link to each one it doesn't have yet.
function applyStarterPages(doc) {
  const pages = [homePage(), classesPage(), communityPage(), familyHubPage(), pricingPage(), contactPage(doc.site)];
  const out = { ...doc, pages: [...doc.pages] };
  for (const pg of pages) {
    const full = { id: id('p'), hidden: false, access: 'public', type: 'standard', seo: {}, isHome: false, ...pg };
    const idx = pg.isHome ? out.pages.findIndex((p) => p.isHome) : out.pages.findIndex((p) => p.slug === pg.slug);
    if (idx >= 0) out.pages[idx] = { ...full, id: out.pages[idx].id, slug: out.pages[idx].slug };
    else out.pages.push(full);
  }
  const menu = [...(doc.menu || [])];
  // Home isn't added - the logo already links there, and five links fit
  // the header menu on one line where six don't.
  for (const pg of ['classes', 'community', 'family-hub', 'pricing', 'contact'].map((slug) => out.pages.find((p) => p.slug === slug)).filter(Boolean)) {
    const already = menu.some((m) => (m.type === 'page' && m.pageId === pg.id) || (m.href && m.href === (pg.isHome ? '/' : `/${pg.slug}`)));
    if (!already) menu.push({ id: id('m'), type: 'page', pageId: pg.id, label: pg.isHome ? 'Home' : pg.slug === 'classes' ? 'Classes' : pg.title });
  }
  out.menu = menu;
  // Five menu links don't fit the standard header's menu area on one line,
  // so - only when the header still has the standard layout - give the
  // menu more room (taken from the site name's box, which has spare width).
  const strip = out.header && out.header.strip;
  if (strip && Array.isArray(strip.elements)) {
    const els = strip.elements.map((e) => ({ ...e, layout: { ...e.layout, desktop: { ...e.layout.desktop } } }));
    const name = els.find((e) => e.id === 'hdr-name');
    const menuEl = els.find((e) => e.id === 'hdr-menu');
    const login = els.find((e) => e.id === 'hdr-login');
    if (menuEl && menuEl.layout.desktop.x === 440 && (!name || name.layout.desktop.x + name.layout.desktop.w <= 440)) {
      const H = (strip.height && strip.height.desktop) || 84;
      if (login) {
        // Room for "Become a Member" with a small "Log in" link under it.
        login.layout = { ...login.layout, desktop: { x: 980 - 24 - 150, y: 8, w: 150, h: H - 16 } };
        if (login.layout.mobile) login.layout.mobile = { ...login.layout.mobile, y: 8, h: 48 };
      }
      const right = login ? login.layout.desktop.x - 8 : menuEl.layout.desktop.x + menuEl.layout.desktop.w;
      if (name) name.layout.desktop.w = Math.min(name.layout.desktop.w, 258);
      menuEl.layout.desktop.x = name ? name.layout.desktop.x + name.layout.desktop.w + 8 : 300;
      menuEl.layout.desktop.w = right - menuEl.layout.desktop.x;
      out.header = { ...out.header, strip: { ...strip, elements: els } };
      // Five links fit on one line with slightly tighter, smaller menu text.
      if (out.header.navSpacing == null || out.header.navSpacing === 24) out.header.navSpacing = 16;
      if (out.header.navSize == null || out.header.navSize === 16) out.header.navSize = 15;
    }
  }
  return out;
}

module.exports = { applyStarterPages };
