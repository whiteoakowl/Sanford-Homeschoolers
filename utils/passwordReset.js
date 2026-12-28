// Password reset by email - a real request: "Add the password reset."
// "Forgot password?" on /login emails a one-time link; the link opens a
// form to choose a new password. Only a SHA-256 hash of the token is
// stored, a link works once and for RESET_TOKEN_MINUTES, and asking for a
// new link cancels any older unused ones.
const crypto = require('crypto');
const db = require('../db');
const emailProvider = require('./emailProvider');
const { findAccountByEmail, hashPassword } = require('./portalAuth');

const RESET_TOKEN_MINUTES = 60;
// Accounts that can actually log in (a Locked/suspended family still
// needs to reach its balance page). Pending/denied requests get no email.
const RESETTABLE_STATUSES = ['active', 'suspended'];

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function siteOrigin(req) {
  const base = (process.env.SITE_URL || process.env.URL || '').replace(/\/+$/, '');
  return base || `${req.protocol}://${req.get('host')}`;
}

// Always resolves the same way whether or not the email matches an
// account, so the form never reveals who has one.
async function requestReset(email, req) {
  const account = await findAccountByEmail(email);
  if (!account || !RESETTABLE_STATUSES.includes(account.status)) return { sent: false };
  await db.prepare('UPDATE password_reset_tokens SET used_at = now_text() WHERE member_account_id = ? AND used_at IS NULL').run(account.id);
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + RESET_TOKEN_MINUTES * 60 * 1000).toISOString();
  await db.prepare('INSERT INTO password_reset_tokens (member_account_id, token_hash, expires_at) VALUES (?, ?, ?)').run(account.id, hashToken(token), expiresAt);
  const link = `${siteOrigin(req)}/reset-password?token=${encodeURIComponent(token)}`;
  const body = [
    'We received a request to reset the password for your Sanford Homeschoolers account.',
    '',
    `Reset your password: ${link}`,
    '',
    `This link works once and expires in ${RESET_TOKEN_MINUTES} minutes. If you didn't ask for this, you can ignore this email - your password won't change.`,
  ].join('\n');
  const out = await emailProvider.send(account.email, 'Reset your password', body, { banner: false });
  if (out && out.status === 'failed') console.error('Password reset email failed:', out.detail);
  return { sent: out && out.status === 'sent', token };
}

// The account a still-valid, unused token belongs to, or null.
async function accountForToken(token) {
  if (!token) return null;
  const row = await db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ? AND used_at IS NULL').get(hashToken(token));
  if (!row || Date.parse(row.expires_at) < Date.now()) return null;
  const account = await db.prepare('SELECT * FROM member_accounts WHERE id = ?').get(row.member_account_id);
  return account && RESETTABLE_STATUSES.includes(account.status) ? account : null;
}

// Sets the new password and uses up every outstanding link for the account.
async function resetPassword(token, newPassword) {
  const account = await accountForToken(token);
  if (!account) return { ok: false, error: 'This reset link is invalid or has expired. Please request a new one.' };
  if (String(newPassword || '').length < 8) return { ok: false, error: 'Password must be at least 8 characters.' };
  await db.prepare('UPDATE member_accounts SET password_hash = ?, session_version = session_version + 1 WHERE id = ?').run(hashPassword(newPassword), account.id);
  await db.prepare('UPDATE password_reset_tokens SET used_at = now_text() WHERE member_account_id = ? AND used_at IS NULL').run(account.id);
  return { ok: true, account };
}

module.exports = { requestReset, accountForToken, resetPassword, hashToken, RESET_TOKEN_MINUTES };
