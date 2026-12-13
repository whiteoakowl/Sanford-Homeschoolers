// A real request: "On public homepages. Business directory, resource
// list, buy/sell/trade should be moved to community section. Family
// homeschool hub should say weekly planner, annual planner for
// curriculum, attendance tracking, kids portfolios. Make sure all fonts
// on all the public pages are the same size. Titles should naturally be
// slightly larger then their descriptions."
const test = require('node:test');
const assert = require('node:assert/strict');
const { applyStarterPages } = require('../utils/siteStarter');

const doc = applyStarterPages({ site: {}, pages: [], menu: [] });
const plain = (el) => String((el.props && el.props.html) || '').replace(/<[^>]+>/g, '');

function sectionText(page, name) {
  const sec = page.sections.find((s) => s.name === name);
  assert.ok(sec, `expected a "${name}" section on ${page.slug}`);
  return sec.elements.filter((e) => e.type === 'text').map(plain).join('\n');
}

test('Home: Business Directory, Resource List and Buy/Sell/Trade are in Our Community; the Family Hub lists the planners, attendance and portfolios', () => {
  const home = doc.pages.find((p) => p.isHome);
  const community = sectionText(home, 'Group Activities');
  const hub = sectionText(home, 'Member Features');
  for (const t of ['Giant Resource List', 'Business Directory', 'Buy / Sell / Trade']) {
    assert.match(community, new RegExp(t.replace(/[/]/g, '\\/')));
    assert.doesNotMatch(hub, new RegExp(t.replace(/[/]/g, '\\/')));
  }
  for (const t of ['Weekly Planner', 'Annual Planner for Curriculum', 'Attendance Tracking', 'Portfolios']) {
    assert.match(hub, new RegExp(t));
  }
});

test('every public starter page: one feature title size, one description size, titles slightly larger', () => {
  const titleSizes = new Set();
  const bodyStyles = new Set();
  for (const page of doc.pages) {
    for (const sec of page.sections) {
      for (const el of sec.elements) {
        if (el.type !== 'text') continue;
        // The home page's check-mark lists are their own smaller,
        // regular-weight style (see the test below).
        if (el.props.textStyle === 'h3' && el.style.fontSize && !el.style.fontWeight) titleSizes.add(el.style.fontSize);
        if (el.props.tag === 'p') bodyStyles.add(el.props.textStyle);
      }
    }
  }
  assert.deepEqual([...titleSizes], [20]);
  assert.ok(!bodyStyles.has('small'), 'no smaller description text anywhere');
});

// A real request: "On the main public homepage let's shrink each feature
// card by half. For easier scrolling" / "The main public homepage is also
// supposed to be check marks for each feature instead of icons".
test('Home: feature cards list check-marked names only, in three desktop columns', () => {
  const home = doc.pages.find((p) => p.isHome);
  for (const name of ['Co-op Classes', 'Group Activities', 'Member Features']) {
    const sec = home.sections.find((s) => s.name === name);
    const icons = sec.elements.filter((e) => e.type === 'icon');
    assert.equal(icons.length, 9);
    assert.ok(icons.every((e) => e.props.icon === 'check'), `${name}: only check marks`);
    const titles = sec.elements.filter((e) => e.type === 'text' && e.props.textStyle === 'h3' && e.style.fontSize);
    assert.equal(titles.length, 9);
    assert.equal(new Set(titles.map((t) => t.layout.desktop.x)).size, 3, `${name}: three columns`);
    // No description paragraph under any feature name.
    const lastTitleY = Math.min(...titles.map((t) => t.layout.desktop.y));
    const paras = sec.elements.filter((e) => e.type === 'text' && e.props.tag === 'p' && e.layout.desktop.y > lastTitleY);
    assert.equal(paras.length, 0, `${name}: no descriptions`);
  }
});

// A real request: "Icons should still be on the community page. Class
// page and family hub page" - only the home page uses check marks.
test('Classes, Community and Family Hub pages keep a picture icon on every feature', () => {
  for (const slug of ['classes', 'community', 'family-hub']) {
    const icons = doc.pages.find((p) => p.slug === slug).sections.flatMap((s) => s.elements).filter((e) => e.type === 'icon');
    assert.ok(icons.length >= 9, `${slug} has feature icons`);
    assert.ok(icons.every((e) => e.props.icon !== 'check'), `${slug}: icons, not check marks`);
  }
  const community = doc.pages.find((p) => p.slug === 'community').sections.flatMap((s) => s.elements);
  const i = community.findIndex((e) => e.type === 'text' && /Buy \/ Sell \/ Trade/.test(e.props.html));
  assert.equal(community[i - 1].props.icon, 'tag');
});

// A real request: "Ready to join Sanford Homeschoolers at the bottom of the
// public homepage. The buttons should all be the same size. Buttons for
// each category above that should be smaller, fit to text. The check mark
// features shouldn't be bold and such large font, shrink it."
test('Home: equal Join buttons, small fit-to-text category buttons, regular-weight smaller check-mark names', () => {
  const home = doc.pages.find((p) => p.isHome);
  const join = home.sections.find((s) => s.name === 'Join').elements.filter((e) => e.type === 'button');
  assert.equal(join.length, 3);
  assert.equal(new Set(join.map((b) => b.layout.desktop.w)).size, 1, 'Join buttons are all the same width');
  assert.equal(new Set(join.map((b) => b.layout.mobile.w)).size, 1, 'and the same width on phones');

  const widths = [];
  for (const name of ['Co-op Classes', 'Group Activities', 'Member Features']) {
    const sec = home.sections.find((s) => s.name === name);
    const [btn] = sec.elements.filter((e) => e.type === 'button');
    assert.ok(btn.layout.desktop.h < 52, `${name}: shorter than a normal button`);
    assert.equal(btn.style.fontSize, 15);
    assert.equal(btn.layout.desktop.w, Math.round(btn.props.label.length * 8.4 + 40), `${name}: sized to its label`);
    assert.equal(btn.layout.mobile.w, btn.layout.desktop.w, `${name}: same fitted width on phones`);
    assert.ok(Math.abs(btn.layout.desktop.x + btn.layout.desktop.w / 2 - 490) <= 1, `${name}: centered`);
    widths.push(btn.layout.desktop.w);
    assert.ok(!('_fit' in btn), 'no build-time markers left in the saved page');

    const titles = sec.elements.filter((e) => e.type === 'text' && e.props.textStyle === 'h3' && e.style.fontSize);
    assert.ok(titles.every((t) => t.style.fontWeight === 400 && t.style.fontSize === 16), `${name}: names are regular weight, 16px`);
  }
  assert.ok(new Set(widths).size > 1, 'each category button fits its own label');
});

// A real request: "On the family hub page features are listed twice. The
// join section should be at the bottom of the page."
test('Family Hub: one features section, and Join is the last section', () => {
  const hub = doc.pages.find((p) => p.slug === 'family-hub');
  assert.equal(hub.sections[hub.sections.length - 1].name, 'Join');
  const featureSections = hub.sections.filter((s) => s.elements.some((e) => e.type === 'icon'));
  assert.equal(featureSections.length, 1, 'features are listed once');
  const titles = featureSections[0].elements.filter((e) => e.type === 'text' && e.props.textStyle === 'h3').map((e) => e.props.html);
  assert.equal(new Set(titles).size, titles.length, 'no feature repeated');
  for (const name of ['Reading Challenges', 'Student Portal', 'Portfolio']) assert.ok(titles.includes(name), `${name} is still listed`);
});

// A real request: "On the public homepage community section should come
// first, then co-op classes, then family hub".
// And: the homepage "Shouldn't have upcoming events".
test('Home: Our Community comes first, then Co-op Classes, then the Family Hub; no Upcoming Events', () => {
  const home = doc.pages.find((p) => p.isHome);
  const names = home.sections.map((s) => s.name);
  assert.deepEqual(names, ['Welcome', 'Group Activities', 'Co-op Classes', 'Member Features', 'Join']);
  assert.ok(!home.sections.some((s) => s.elements.some((e) => e.type === 'events')), 'no events list on the homepage');
});

// A real request: "Upcoming events should not be on any public pages".
test('no starter page has an Upcoming Events section or events list', () => {
  for (const page of doc.pages) {
    assert.ok(!page.sections.some((s) => /upcoming events/i.test(s.name || '')), `${page.slug} has no Upcoming Events section`);
    assert.ok(!page.sections.some((s) => s.elements.some((e) => e.type === 'events')), `${page.slug} has no events list`);
  }
});
