// A real request: "Be able to add policies that are initiated to the
// membership form like the co-op enrollment fee form. Also add the
// signature features like co-op enrollment form." Same check-to-initial,
// sign-and-date flow as Co-op Enrollment Fee and Policies
// (utils/coopEnrollmentFees.js), on the membership application.
const db = require('../db');
const { signatureStyle, initialsFor, SIGNATURE_STYLES } = require('./coopEnrollmentFees');

function mdy(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return m ? `${m[2]}-${m[3]}-${m[1]}` : '';
}

async function listPolicies() {
  return db.prepare('SELECT * FROM membership_policies ORDER BY position, id').all();
}

async function addPolicy({ title, description }) {
  const t = String(title || '').trim().slice(0, 200);
  if (!t) return null;
  const max = await db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM membership_policies').get();
  const row = await db
    .prepare('INSERT INTO membership_policies (title, description, position) VALUES (?, ?, ?) RETURNING id')
    .get(t, String(description || '').trim().slice(0, 50000), Number(max.p) + 1);
  return row.id;
}

async function updatePolicy(id, { title, description }) {
  const t = String(title || '').trim().slice(0, 200);
  if (!t) return false;
  await db.prepare('UPDATE membership_policies SET title = ?, description = ? WHERE id = ?').run(t, String(description || '').trim().slice(0, 50000), id);
  return true;
}

async function reorderPolicies(ids) {
  const list = [...new Set([].concat(ids || []).map((v) => parseInt(v, 10)).filter((n) => n > 0))];
  await db.withTransaction(async (tx) => {
    for (let i = 0; i < list.length; i += 1) {
      await tx.prepare('UPDATE membership_policies SET position = ? WHERE id = ?').run(i + 1, list[i]);
    }
  });
}

async function deletePolicy(id) {
  await db.prepare('DELETE FROM membership_policies WHERE id = ?').run(id);
}

// Checks a /register submission: every policy checked, a typed name and
// a date. Returns { error } or { signature } to save once the account
// exists.
function checkSubmission(policies, body) {
  const checked = new Set([].concat(body.membershipPolicyIds || []).map((v) => parseInt(v, 10)));
  if (policies.some((p) => !checked.has(p.id))) {
    return { error: 'Please check every policy to add your initials before submitting.' };
  }
  const name = String(body.signatureName || '').trim().slice(0, 120);
  if (!name || !initialsFor(name)) return { error: 'Please type your full name to sign the membership form.' };
  const signedDate = String(body.signedDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(signedDate)) return { error: 'Please enter the date you signed the membership form.' };
  return { signature: { name, styleKey: signatureStyle(body.signatureStyle).key, signedDate } };
}

async function saveAgreement(memberId, accountId, policies, signature) {
  const initials = initialsFor(signature.name);
  const snapshot = policies.map((p) => ({ id: p.id, title: p.title, description: p.description, initials }));
  await db
    .prepare(
      `INSERT INTO membership_policy_agreements (member_id, account_id, policies_json, initials, signature_name, signature_style, signed_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (member_id) DO UPDATE SET account_id = excluded.account_id, policies_json = excluded.policies_json, initials = excluded.initials,
         signature_name = excluded.signature_name, signature_style = excluded.signature_style, signed_date = excluded.signed_date, signed_at = now_text()`
    )
    .run(memberId, accountId || null, JSON.stringify(snapshot), initials, signature.name, signature.styleKey, signature.signedDate);
}

async function getAgreement(memberId) {
  const row = await db.prepare('SELECT * FROM membership_policy_agreements WHERE member_id = ?').get(memberId);
  if (!row) return null;
  let policies;
  try {
    policies = JSON.parse(row.policies_json || '[]');
  } catch (_) {
    policies = [];
  }
  return { ...row, policies, signedLabel: mdy(row.signed_date), style: signatureStyle(row.signature_style) };
}

// member_id -> true for the Membership Requests list's "Signed" link.
async function signedMemberIds() {
  const rows = await db.prepare('SELECT member_id FROM membership_policy_agreements').all();
  return new Set(rows.map((r) => r.member_id));
}

module.exports = { SIGNATURE_STYLES, listPolicies, addPolicy, updatePolicy, reorderPolicies, deletePolicy, checkSubmission, saveAgreement, getAgreement, signedMemberIds };
