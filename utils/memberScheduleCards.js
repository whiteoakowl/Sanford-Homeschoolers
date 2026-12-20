// A real request: "Member schedules should look like the schedule card on
// the back of name tags. On parent portal, profile, schedule tab, co-op
// admin portal member schedules. Add filter by semester to the filter
// buttons." Renders each member's designed Schedule Card (the same
// template, data and renderer the name tag duplex print uses - see
// utils/cardPairs.js) for an on-screen list, optionally for a chosen
// semester instead of the kiosk's current default one.
const { getScheduleCardTemplate, scheduleCardDataForMembers } = require('./scheduleCardData');
const { schedulesForMembers } = require('./schedule');
const { listSemesters } = require('./classSchedule');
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

// [{ member, html, bgCss }] - one designed Schedule Card per member, in
// the order given.
async function memberScheduleCards(members, { semesterId } = {}) {
  if (!members.length) return [];
  const template = await getScheduleCardTemplate();
  const bgCss = NameTagRenderCore.backgroundCss(template.background, template.backgroundOpacity, template.backgroundGradient);
  const opts = semesterId ? { semesterId } : {};
  const scheduleByMember = await schedulesForMembers(members.map((m) => m.id), opts);
  const dataByMember = await scheduleCardDataForMembers(members, scheduleByMember, opts);
  return members.map((m) => ({ member: m, html: NameTagRenderCore.renderBadgeLayout(template, dataByMember[m.id]), bgCss }));
}

module.exports = { memberScheduleCards, resolveScheduleSemester, CARD_WIDTH, CARD_HEIGHT };
