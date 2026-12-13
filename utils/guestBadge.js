// Guest name tags (Design > Print > Guest Name Tag). A real request: "add a
// guest name tag printing option. Choose family that guest is with from
// drop down menu then be able to type the persons name. Setup/cleanup
// assignment for family and parent schedule copies over to the guest name
// tag as well."
//
// A guest isn't a member, so no member record is made: the tag is built
// on the fly from the parent name tag design, with the family's setup/cleanup jobs
// (the same family-wide list every parent tag in that family shows) and a
// schedule card holding one of the family's parents' class schedule. Each
// printed tag gets its own one-time guest pass (utils/guestPasses.js): a
// 6-digit code shown as the tag's ID# and barcode, so the front looks
// exactly like a member's tag. The kiosk checks a pass in once and out
// once, and logs it on Attendance > Guest Check Log.
const db = require('../db');
const NameTagRenderCore = require('../public/js/name-tag-render-core');
const { getTemplate, badgeDataForMembers } = require('./nameTagData');
const { getScheduleCardTemplate, scheduleCardDataForMembers } = require('./scheduleCardData');
const { schedulesForMembers } = require('./schedule');
const { byLastName } = require('./members');
const { createGuestPass } = require('./guestPasses');

const MAX_GUEST_NAME = 80;

// Every family's active parents (admins count as parents, like everywhere
// else), primary parent first, for the "Copy schedule from" picker.
// Returns { [familyId]: [{ id, name, primary }] }.
async function guestFamilyParents() {
  const rows = (
    await db
      .prepare(`SELECT id, name, family_id, is_primary_parent FROM members WHERE family_id IS NOT NULL AND member_type IN ('parent', 'admin') AND active = 1`)
      .all()
  ).sort(byLastName);
  const byFamily = {};
  for (const r of rows) {
    if (!byFamily[r.family_id]) byFamily[r.family_id] = [];
    byFamily[r.family_id].push({ id: r.id, name: r.name, primary: !!r.is_primary_parent });
  }
  Object.values(byFamily).forEach((list) => list.sort((a, b) => Number(b.primary) - Number(a.primary)));
  return byFamily;
}

function cleanGuestNames(raw) {
  return String(raw || '')
    .split(/\r?\n/)
    .map((n) => n.replace(/\s+/g, ' ').trim().slice(0, MAX_GUEST_NAME))
    .filter(Boolean)
    .slice(0, 40);
}

// Builds the { name, nameTag, scheduleCard } pairs (the same shape
// utils/cardPairs.js hands the duplex/print views) for each guest name
// typed in, or { error } when the form is missing something.
async function buildGuestCardPairs(body) {
  const familyId = parseInt(body.familyId, 10);
  const names = cleanGuestNames(body.guestNames != null ? body.guestNames : body.guestName);
  if (!familyId) return { error: 'Choose the family the guest is with.' };
  if (names.length === 0) return { error: "Type the guest's name." };

  const family = await db.prepare('SELECT id, name FROM families WHERE id = ?').get(familyId);
  if (!family) return { error: 'That family could not be found.' };

  const parents = (
    await db.prepare(`SELECT * FROM members WHERE family_id = ? AND member_type IN ('parent', 'admin') AND active = 1`).all(familyId)
  ).sort(byLastName);
  const chosenId = parseInt(body.scheduleFromId, 10);
  const scheduleFrom = parents.find((p) => p.id === chosenId) || parents.find((p) => p.is_primary_parent) || parents[0] || null;

  // A stand-in parent record per guest: family_id gives the family-wide
  // setup/cleanup jobs (nameTagData.js), the schedule comes from
  // scheduleFrom. The negative ids never touch the database.
  const guests = names.map((name, i) => ({ id: -(i + 1), name, member_type: 'parent', family_id: familyId, barcode: '', member_code: null, medical_notes: '' }));
  const schedule = scheduleFrom ? (await schedulesForMembers([scheduleFrom.id]))[scheduleFrom.id] || {} : {};
  const scheduleByGuest = {};
  guests.forEach((g) => { scheduleByGuest[g.id] = schedule; });

  const [nameTagTemplate, cardTemplate, badgeData, cardData] = await Promise.all([
    getTemplate('parent'),
    getScheduleCardTemplate(),
    badgeDataForMembers(guests),
    scheduleCardDataForMembers(guests, scheduleByGuest),
  ]);
  const nameTagBg = NameTagRenderCore.backgroundCss(nameTagTemplate.background, nameTagTemplate.backgroundOpacity, nameTagTemplate.backgroundGradient);
  const cardBg = NameTagRenderCore.backgroundCss(cardTemplate.background, cardTemplate.backgroundOpacity, cardTemplate.backgroundGradient);

  const passes = [];
  for (const g of guests) passes.push(await createGuestPass({ guestName: g.name, familyId: family.id, familyName: family.name, scheduleFromId: scheduleFrom && scheduleFrom.id }));

  const pairs = guests.map((g, i) => {
    const data = { ...badgeData[g.id], memberCode: `ID#${passes[i].code}`, barcodeValue: passes[i].code };
    return {
      name: g.name,
      nameTag: { html: NameTagRenderCore.renderBadgeElements(nameTagTemplate.elements, data), bgCss: nameTagBg },
      scheduleCard: { html: NameTagRenderCore.renderBadgeElements(cardTemplate.elements, cardData[g.id]), bgCss: cardBg },
    };
  });
  return { family, scheduleFrom, pairs, passes };
}

module.exports = { buildGuestCardPairs, guestFamilyParents, cleanGuestNames };
