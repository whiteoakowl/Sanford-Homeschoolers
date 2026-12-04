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
        if (el.props.textStyle === 'h3' && el.style.fontSize) titleSizes.add(el.style.fontSize);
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
