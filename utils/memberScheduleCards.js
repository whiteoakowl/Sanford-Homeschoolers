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
const db = require('../db');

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
const STACK_GROW = 1.6;
// A real request: "Member schedules. You can make the font size larger if
// there is space. It just needs to fit clean in the space." The on-screen
// cards start each day panel's print this much larger than the printed
// card; the panel renderer (name-tag-render-core.js's fitCellText) still
// shrinks any time, class or location that wouldn't fit its cell.
const SCREEN_FONT_GROW = 1.3;
const STACK_FONT_GROW = 1.75;
function isDayPanel(el) {
  return el && el.type === 'table' && el.tableStyle === 'cards' && !el.hidden;
}
function grownFont(el, grow) {
  return Math.round((Number(el.fontSize) || 7) * grow * 10) / 10;
}
function screenLayout(template) {
  return { ...template, elements: (template.elements || []).map((el) => (isDayPanel(el) ? { ...el, fontSize: grownFont(el, SCREEN_FONT_GROW) } : el)) };
}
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
    if (panelIds.has(el.id)) return { ...el, x: left, width: right - left, y: top + order.get(el.id) * (panelH + STACK_GAP), height: panelH, fontSize: grownFont(el, STACK_FONT_GROW) };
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
  const onScreen = screenLayout(template);
  return members.map((m) => {
    const data = dataByMember[m.id];
    const card = { member: m, html: NameTagRenderCore.renderBadgeLayout(onScreen, data), bgCss };
    if (stacked && (data.scheduleDays || []).length >= 2) {
      card.stackedHtml = NameTagRenderCore.renderBadgeLayout(stacked.layout, data);
      card.stackedHeight = stacked.height;
    }
    return card;
  });
}

// A real request: "The member registration list should only show members
// whose family is signed up to teach, assist or their student is signed
// up for a class." The members to list for a semester: everyone in a
// family where someone teaches, assists or is enrolled in one of its
// classes (or a class not tied to a semester), plus anyone with no family
// who does so themselves. Archived classes and semesters don't count.
async function participatingMembers(members, semesterId) {
  const classFilter = semesterId != null ? '(c.semester_id = ? OR c.semester_id IS NULL)' : 'TRUE';
  const args = semesterId != null ? [semesterId] : [];
  const rows = await db
    .prepare(
      `SELECT m.id, m.family_id FROM members m
       JOIN (
         SELECT ce.student_id AS member_id, ce.class_id FROM class_enrollments ce
         UNION SELECT cs.member_id, cs.class_id FROM class_staff cs
       ) x ON x.member_id = m.id
       JOIN classes c ON c.id = x.class_id
       LEFT JOIN semesters s ON s.id = c.semester_id
       WHERE c.archived_at IS NULL AND s.archived_at IS NULL AND ${classFilter}`
    )
    .all(...args);
  const familyIds = new Set(rows.map((r) => r.family_id).filter((id) => id != null));
  const memberIds = new Set(rows.map((r) => r.id));
  return members.filter((m) => memberIds.has(m.id) || (m.family_id != null && familyIds.has(m.family_id)));
}

module.exports = { memberScheduleCards, resolveScheduleSemester, participatingMembers, stackedLayout, CARD_WIDTH, CARD_HEIGHT };
