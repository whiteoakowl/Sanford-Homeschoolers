// A real request: "Member schedules should look like the schedule card on
// the back of name tags. On parent portal, profile, schedule tab, co-op
// admin portal member schedules. Add filter by semester to the filter
// buttons." Renders each member's designed Schedule Card (the same
// template, data and renderer the name tag duplex print uses - see
// utils/cardPairs.js) for an on-screen list, optionally for a chosen
// semester instead of the kiosk's current default one.
const { getScheduleCardTemplate, scheduleCardDataForMembers } = require('./scheduleCardData');
const { schedulesForMembers } = require('./schedule');
const { listSemesters, listKioskClassDays } = require('./classSchedule');
const { getActiveKioskSemesterId } = require('./kioskSettings');
const { CARD_WIDTH, CARD_HEIGHT } = require('./scheduleCardBadge');
const NameTagRenderCore = require('../public/js/name-tag-render-core');

// The semester a page's ?semesterId= picks: a real, unarchived semester's
// id, else the current default semester, else the newest semester (so one
// card never mixes two semesters' classes). Returns { semesters, semesterId }.
async function resolveScheduleSemester(raw) {
  const semesters = await listSemesters();
  const wanted = parseInt(raw, 10);
  const picked = semesters.find((s) => s.id === wanted);
  if (picked) return { semesters, semesterId: picked.id };
  const current = await getActiveKioskSemesterId();
  if (current && semesters.some((s) => s.id === current)) return { semesters, semesterId: current };
  return { semesters, semesterId: semesters.length ? semesters[0].id : null };
}

// A later real request: "On mobile, Monday and Wednesday should be on
// separate rows to give more space." The same card with its side-by-side
// day panels stacked one above the other, each the full width the panels
// shared, and everything below them (allergy line, parent phone) moved
// down to match. Returns { layout, height }, or null when the design
// doesn't have two side-by-side day panels to stack.
const STACK_GAP = 6;
const STACK_GROW = 1.35;
function stackedLayout(template) {
  const elements = template.elements || [];
  const panels = elements
    .filter((el) => el && el.type === 'table' && el.tableStyle === 'cards' && !el.hidden)
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (panels.length < 2 || panels[1].x < panels[0].x + panels[0].width) return null;
  const left = Math.min(...panels.map((el) => el.x));
  const right = Math.max(...panels.map((el) => el.x + el.width));
  const top = Math.min(...panels.map((el) => el.y));
  const origH = Math.max(...panels.map((el) => el.height));
  const bottom = top + origH;
  // Twice the width each - so the panel's print grows too ("to give more
  // space"), taller to match.
  const panelH = Math.round(origH * STACK_GROW);
  const extra = panels.length * panelH + (panels.length - 1) * STACK_GAP - origH;
  const panelIds = new Set(panels.map((el) => el.id));
  const order = new Map(panels.map((el, i) => [el.id, i]));
  const stacked = elements.map((el) => {
    if (!el) return el;
    // Every panel shares the same x/width, so followScheduleDays still
    // reads them in order (x, then y): first day on top.
    if (panelIds.has(el.id)) return { ...el, x: left, width: right - left, y: top + order.get(el.id) * (panelH + STACK_GAP), height: panelH, fontSize: Math.round((Number(el.fontSize) || 7) * STACK_GROW * 10) / 10 };
    return el.y >= bottom - 1 ? { ...el, y: el.y + extra } : el;
  });
  return { layout: { ...template, elements: stacked }, height: CARD_HEIGHT + extra };
}

// [{ member, html, bgCss, stackedHtml, stackedHeight }] - one designed
// Schedule Card per member, in the order given. stackedHtml (the phone
// version, see stackedLayout) is only there when the member's card shows
// two or more days; a one-day card already fills the width on a phone.
//
// A real request: "Day schedule grids will only show up on member schedule
// pages if it exists in the semester settings." A semester with no day
// grids set up yet has no cards at all (the page shows its empty note).
async function memberScheduleCards(members, { semesterId } = {}) {
  if (!members.length) return [];
  if (!(await listKioskClassDays(semesterId || undefined)).length) return [];
  const template = await getScheduleCardTemplate();
  const bgCss = NameTagRenderCore.backgroundCss(template.background, template.backgroundOpacity, template.backgroundGradient);
  const opts = semesterId ? { semesterId } : {};
  const scheduleByMember = await schedulesForMembers(members.map((m) => m.id), opts);
  const dataByMember = await scheduleCardDataForMembers(members, scheduleByMember, { ...opts, showRoles: true });
  const stacked = stackedLayout(template);
  return members.map((m) => {
    const data = dataByMember[m.id];
    const card = { member: m, html: NameTagRenderCore.renderBadgeLayout(template, data), bgCss };
    if (stacked && (data.scheduleDays || []).length >= 2) {
      card.stackedHtml = NameTagRenderCore.renderBadgeLayout(stacked.layout, data);
      card.stackedHeight = stacked.height;
    }
    return card;
  });
}

module.exports = { memberScheduleCards, resolveScheduleSemester, stackedLayout, CARD_WIDTH, CARD_HEIGHT };
