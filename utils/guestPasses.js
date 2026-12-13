// One-time guest passes (supabase/migrations/20261231520000_guest_passes.sql).
// Every printed guest name tag gets its own 6-digit code, used as both its
// barcode and its "ID#", so the tag looks exactly like a member's. The
// kiosk lets each pass check in once and check out once
// (routes/kiosk.js's /checkin/scan, routes/checkout.js's /checkout/scan),
// and every pass shows on Attendance > Guest Check Log.
const db = require('../db');
const { easternISODateOf } = require('./dates');

// Unused by any member (barcode or member_code) and any other pass, so a
// scan can never be mistaken for someone else.
async function generateGuestCode() {
  for (;;) {
    const code = String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
    const taken =
      (await db.prepare('SELECT 1 FROM members WHERE member_code = ? OR barcode = ?').get(code, code)) ||
      (await db.prepare('SELECT 1 FROM guest_passes WHERE code = ?').get(code));
    if (!taken) return code;
  }
}

async function createGuestPass({ guestName, familyId, familyName, scheduleFromId }) {
  const code = await generateGuestCode();
  return db
    .prepare('INSERT INTO guest_passes (code, guest_name, family_id, family_name, schedule_from_id) VALUES (?, ?, ?, ?, ?) RETURNING *')
    .get(code, guestName, familyId || null, familyName || '', scheduleFromId || null);
}

async function findGuestPass(barcode) {
  if (!/^\d{6}$/.test(barcode || '')) return null;
  return db.prepare('SELECT * FROM guest_passes WHERE code = ?').get(barcode);
}

// The kiosk's answer to a guest pass scan, in the same { ok, name, message }
// shape the member scans return.
async function scanGuestPass(pass, action) {
  const name = pass.guest_name;
  if (action === 'in') {
    if (pass.checked_out_at) return { ok: false, message: `This guest pass for ${name} has already been used. Please see an attendant for a new one.` };
    if (pass.checked_in_at) return { ok: true, alreadyChecked: true, name, message: `${name}, you're already checked in.` };
    await db.prepare('UPDATE guest_passes SET checked_in_at = ? WHERE id = ? AND checked_in_at IS NULL').run(Date.now(), pass.id);
    return { ok: true, memberType: 'guest', name, message: `Welcome, ${name}! You're checked in as a guest.` };
  }
  if (pass.checked_out_at) return { ok: false, message: `This guest pass for ${name} has already been used. Please see an attendant for a new one.` };
  if (!pass.checked_in_at) return { ok: false, message: `${name} hasn't checked in yet. Please check in first.` };
  await db.prepare('UPDATE guest_passes SET checked_out_at = ? WHERE id = ? AND checked_out_at IS NULL').run(Date.now(), pass.id);
  return { ok: true, memberType: 'guest', name, message: `Thanks for visiting, ${name}! You're checked out.` };
}

// Attendance > Guest Check Log rows, newest first. date (YYYY-MM-DD)
// narrows to passes printed that day, by the co-op's own (Eastern)
// calendar. Also returns every date that has passes, for the picker.
async function guestCheckLog({ date } = {}) {
  const rows = await db
    .prepare(
      `SELECT gp.*, m.name AS "scheduleFromName" FROM guest_passes gp
       LEFT JOIN members m ON m.id = gp.schedule_from_id
       ORDER BY gp.created_at DESC, gp.id DESC`
    )
    .all();
  const withDates = rows.map((r) => ({ ...r, printedDate: easternISODateOf(sqlToDate(r.created_at)) }));
  const dates = [...new Set(withDates.map((r) => r.printedDate))];
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date || '');
  return { rows: valid ? withDates.filter((r) => r.printedDate === date) : withDates, dates };
}

function sqlToDate(sqlTimestamp) {
  const str = String(sqlTimestamp).trim().replace(' ', 'T');
  return new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(str) ? str : str + 'Z');
}

module.exports = { createGuestPass, findGuestPass, scanGuestPass, guestCheckLog, generateGuestCode };
