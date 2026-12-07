// Family-per-row member import (Main Admin > Members > Import). A real
// request: "Import members on main admin portal. Import columns are as
// follows: Mom last name, Mom first name, Dad last name, Dad first name,
// Address, City, State, Zip, Mom phone, Mom email, Dad email, Child 1
// last name, Child 1 first name, Birthdate, Grade - continue through 6
// kids. Make sure families will import correctly. Listing Mom as the
// primary parent." And: "members that are uploaded that are already in
// the system will kick out any new duplicates" - re-uploading the same
// sheet (or a family already entered by hand) never creates a second copy
// of anyone; existing people are matched and skipped, with blank profile
// fields offered for filling in through the same confirm page the
// person-per-row import already uses.
//
// Nothing here enrolls anyone in a class, so imported families stay off
// the Co-op Admin member list until a child registers for a class (see
// routes/admin-members.js's own filteredMembersForPrint).
const db = require('../db');
const { generateMemberCode } = require('./members');
const { ensurePortalAccountForMember } = require('./portalAuth');
const { normalizeBirthdayToISO, mergeableFieldsFor } = require('./memberImport');
const { GRADE_OPTIONS } = require('./membership');

const MAX_CHILDREN = 6;

// "mom first name", "Mom First Name ", "Birthdate_2" (SheetJS renames a
// repeated header "Birthdate" to Birthdate_1, Birthdate_2...) -> a clean
// lowercase key with the repeat suffix removed.
function cleanHeader(key) {
  return String(key).trim().toLowerCase().replace(/_\d+$/, '').replace(/\s+/g, ' ');
}

const FAMILY_FIELDS = {
  'mom last name': 'momLast',
  'mom first name': 'momFirst',
  'dad last name': 'dadLast',
  'dad first name': 'dadFirst',
  address: 'address',
  city: 'city',
  state: 'state',
  zip: 'zip',
  'zip code': 'zip',
  'mom phone': 'momPhone',
  'dad phone': 'dadPhone',
  'mom email': 'momEmail',
  'dad email': 'dadEmail',
};
const CHILD_FIELD = {
  'first name': 'first',
  first: 'first',
  'last name': 'last',
  last: 'last',
  birthdate: 'birthday',
  'birth date': 'birthday',
  birthday: 'birthday',
  dob: 'birthday',
  grade: 'grade',
  'grade level': 'grade',
};

// True when the sheet is the family-per-row layout (any Mom/Dad/Child N
// column), so the importer knows which reader to use.
function isFamilySheet(rows) {
  const first = rows && rows[0];
  if (!first) return false;
  return Object.keys(first).some((k) => /^(mom|dad) (first|last) name$|^child \d+ (first|last) name$/.test(cleanHeader(k)));
}

// One spreadsheet row -> { family fields, children: [{ first, last,
// birthday, grade }] }. Columns are read in order: a bare "Birthdate" or
// "Grade" belongs to the child whose name columns came just before it;
// "Child 2 Birthdate"-style headers work too.
function parseFamilyRow(row) {
  const fam = { children: [] };
  let current = null;
  const child = (n) => {
    if (!fam.children[n - 1]) fam.children[n - 1] = {};
    return fam.children[n - 1];
  };
  for (const key of Object.keys(row)) {
    const header = cleanHeader(key);
    const value = String(row[key] == null ? '' : row[key]).trim();
    if (FAMILY_FIELDS[header]) {
      if (value) fam[FAMILY_FIELDS[header]] = value;
      continue;
    }
    const numbered = /^(?:child|kid|student) ?(\d+) (.+)$/.exec(header);
    if (numbered) {
      const n = Number(numbered[1]);
      const field = CHILD_FIELD[numbered[2]];
      if (n >= 1 && n <= MAX_CHILDREN && field) {
        current = n;
        if (value) child(n)[field] = value;
      }
      continue;
    }
    if (current && CHILD_FIELD[header] && (header.startsWith('birth') || header === 'dob' || header.startsWith('grade'))) {
      if (value) child(current)[CHILD_FIELD[header]] = value;
    }
  }
  fam.children = fam.children.filter((c) => c && (c.first || c.last));
  return fam;
}

// "5", "5th", "grade 5", "5th grade", "K", "pre k" -> the site's own
// grade names ("5th Grade", "Kindergarten", "Pre-K"); anything else is
// kept as typed.
function normalizeGrade(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const exact = GRADE_OPTIONS.find((g) => g.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  const s = raw.toLowerCase().replace(/[.\s-]+/g, ' ').trim();
  if (/^(k|kg|kinder|kindergarten|kindergarden)$/.test(s)) return 'Kindergarten';
  if (/^(pre ?k|prek|pk|pre kindergarten)$/.test(s)) return 'Pre-K';
  if (/^(pre ?school|preschool|ps)$/.test(s)) return 'Preschool';
  const num = /^(?:grade )?(\d{1,2})(?:st|nd|rd|th)?(?: grade)?$/.exec(s);
  if (num) {
    const n = Number(num[1]);
    if (n >= 1 && n <= 12) return GRADE_OPTIONS.find((g) => g.startsWith(`${n}${['st', 'nd', 'rd'][n - 1] || 'th'} `)) || raw;
  }
  return raw;
}

const fullName = (first, last) => [first, last].filter(Boolean).join(' ').trim();

// An existing parent: same email (any member or login), else same name.
async function findExistingParent(name, email) {
  if (email) {
    const byEmail = await db
      .prepare(
        `SELECT m.* FROM members m WHERE m.active = 1 AND (LOWER(m.email) = LOWER(?)
           OR m.id IN (SELECT member_id FROM member_accounts WHERE LOWER(email) = LOWER(?)))
         ORDER BY m.id LIMIT 1`
      )
      .get(email, email);
    if (byEmail) return byEmail;
  }
  if (!name) return null;
  return db.prepare("SELECT * FROM members WHERE active = 1 AND member_type IN ('parent', 'admin') AND LOWER(name) = LOWER(?) ORDER BY id LIMIT 1").get(name);
}

// An existing child: same name in this family; with no family to go on,
// same name AND birthday (two different "Emma Smith"s are never merged
// on name alone).
async function findExistingChild(name, familyId, birthdayIso) {
  if (familyId != null) {
    const inFamily = await db.prepare('SELECT * FROM members WHERE active = 1 AND family_id = ? AND LOWER(name) = LOWER(?) ORDER BY id LIMIT 1').get(familyId, name);
    if (inFamily) return inFamily;
  }
  if (birthdayIso) {
    return db.prepare("SELECT * FROM members WHERE active = 1 AND member_type = 'student' AND LOWER(name) = LOWER(?) AND birthday = ? ORDER BY id LIMIT 1").get(name, birthdayIso);
  }
  return null;
}

async function newFamily(surname) {
  const base = surname || 'Family';
  let name = base;
  let suffix = 1;
  while (await db.prepare('SELECT id FROM families WHERE LOWER(name) = LOWER(?)').get(name)) {
    suffix += 1;
    name = `${base} ${suffix}`;
  }
  return (await db.prepare('INSERT INTO families (name) VALUES (?)').run(name)).lastInsertRowid;
}

async function insertMember(type, familyId, fields) {
  const code = await generateMemberCode();
  const info = await db
    .prepare(
      `INSERT INTO members (name, barcode, member_code, member_type, family_id, address, city, state, zip, phone, email, birthday, grade_level, is_primary_parent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      fields.name,
      code,
      code,
      type,
      familyId,
      fields.address || null,
      fields.city || null,
      fields.state || null,
      fields.zip || null,
      fields.phone || null,
      fields.email || null,
      fields.birthday || null,
      fields.gradeLevel || null,
      fields.isPrimaryParent ? 1 : 0
    );
  return info.lastInsertRowid;
}

// Imports every family row. Returns the same { mergeCandidates, summary }
// shape as memberImport.importMembersFromRows so the route and its
// confirm page work the same for both layouts.
async function importFamiliesFromRows(rows, createdByAccountId) {
  const stats = { families: 0, newFamilies: 0, created: 0, duplicates: 0, accounts: 0, skippedRows: 0 };
  const mergeCandidates = [];
  const mergeSeen = new Set();
  const offerMerge = (existing, row) => {
    const updates = mergeableFieldsFor(existing, row);
    if (Object.keys(updates).length && !mergeSeen.has(existing.id)) {
      mergeSeen.add(existing.id);
      mergeCandidates.push({ memberId: existing.id, memberName: existing.name, updates });
    }
  };

  for (const raw of rows) {
    const fam = parseFamilyRow(raw);
    const momName = fullName(fam.momFirst, fam.momLast);
    const dadName = fullName(fam.dadFirst, fam.dadLast);
    if (!momName && !dadName && !fam.children.length) continue; // blank row
    if (!momName && !dadName) {
      stats.skippedRows += 1; // children with no parent can't be placed in a family
      continue;
    }
    stats.families += 1;
    const address = { address: fam.address, city: fam.city, state: fam.state, zip: fam.zip };

    const parents = [
      momName && { name: momName, email: fam.momEmail, phone: fam.momPhone, primary: true },
      dadName && { name: dadName, email: fam.dadEmail, phone: fam.dadPhone, primary: !momName },
    ].filter(Boolean);

    // Match first, so the family comes from whoever is already on file.
    for (const p of parents) p.existing = await findExistingParent(p.name, p.email);
    let familyId = (parents.find((p) => p.existing && p.existing.family_id != null) || {}).existing?.family_id ?? null;
    if (familyId == null) {
      familyId = await newFamily(fam.momLast || fam.dadLast || (fam.children[0] && fam.children[0].last));
      stats.newFamilies += 1;
    }

    for (const p of parents) {
      if (p.existing) {
        stats.duplicates += 1;
        if (p.existing.family_id == null) await db.prepare('UPDATE members SET family_id = ? WHERE id = ?').run(familyId, p.existing.id);
        offerMerge(p.existing, { ...address, phone: p.phone, email: p.email });
        p.id = p.existing.id;
        continue;
      }
      p.id = await insertMember('parent', familyId, { name: p.name, ...address, phone: p.phone, email: p.email });
      stats.created += 1;
      const acct = await ensurePortalAccountForMember(p.id, p.email, createdByAccountId);
      if (acct.status === 'created') stats.accounts += 1;
    }

    // Mom is the primary parent (Dad when there's no Mom) - unless the
    // family already has a primary parent on file.
    const primary = parents.find((p) => p.primary);
    const hasPrimary = await db.prepare('SELECT 1 FROM members WHERE family_id = ? AND is_primary_parent = 1 AND active = 1').get(familyId);
    if (primary && !hasPrimary) await db.prepare('UPDATE members SET is_primary_parent = 1 WHERE id = ?').run(primary.id);

    const surname = fam.momLast || fam.dadLast;
    for (const c of fam.children) {
      const name = fullName(c.first, c.last || surname);
      const birthday = c.birthday ? normalizeBirthdayToISO(c.birthday) : null;
      const gradeLevel = normalizeGrade(c.grade);
      const existing = await findExistingChild(name, familyId, birthday);
      if (existing) {
        stats.duplicates += 1;
        if (existing.family_id == null) await db.prepare('UPDATE members SET family_id = ? WHERE id = ?').run(familyId, existing.id);
        offerMerge(existing, { ...address, birthday: c.birthday, gradeLevel });
        continue;
      }
      await insertMember('student', familyId, { name, ...address, birthday, gradeLevel });
      stats.created += 1;
    }
  }

  const parts = [`Imported ${stats.families} family row(s): ${stats.created} new member(s) created in ${stats.newFamilies} new family(ies)`];
  parts.push(`${stats.duplicates} already in the system (not added again)`);
  if (stats.accounts) parts.push(`${stats.accounts} parent login(s) created with the password "changeme123"`);
  if (stats.skippedRows) parts.push(`${stats.skippedRows} row(s) skipped - no Mom or Dad name`);
  return { ...stats, mergeCandidates, summary: parts.join(', ') + '.' };
}

module.exports = { isFamilySheet, parseFamilyRow, normalizeGrade, importFamiliesFromRows, MAX_CHILDREN };
