// Website Settings (Main Admin and Co-op Admin settings gear) - a real
// request: "add email address for where transaction email notifications
// are sent to admins, add email for where public contact form emails are
// sent, add email for where website and account information is sent to
// admins. Set website name, city and state location."
//
// The website name lives in site_settings.org_name (read app-wide), and
// is also written into the website editor's draft and published Site
// Info so a later Publish doesn't put the old name back. Everything else
// is in app_settings.
const db = require('../db');
const { appSetting, setAppSetting } = require('./appSettings');

const DEFAULT_CONTACT_EMAIL = 'info@sanfordhomeschoolers.com';
const DEFAULT_SITE_NAME = 'Sanford Homeschoolers';
const EMAIL_KEYS = {
  transactions: 'admin_email_transactions',
  contact: 'admin_email_contact',
  account: 'admin_email_account',
};
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

// "a@x.org, b@x.org" -> ['a@x.org', 'b@x.org']; null when any is invalid.
function parseEmailList(value) {
  const list = String(value || '')
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);
  if (list.some((e) => !EMAIL_RE.test(e) || e.length > 200)) return null;
  return [...new Set(list.map((e) => e.toLowerCase()))];
}

async function getWebsiteSettings() {
  const site = (await db.prepare('SELECT org_name FROM site_settings WHERE id = 1').get()) || {};
  return {
    siteName: site.org_name || DEFAULT_SITE_NAME,
    city: await appSetting('site_city', ''),
    state: await appSetting('site_state', ''),
    transactionsEmail: await appSetting(EMAIL_KEYS.transactions, ''),
    contactEmail: await appSetting(EMAIL_KEYS.contact, DEFAULT_CONTACT_EMAIL),
    accountEmail: await appSetting(EMAIL_KEYS.account, ''),
  };
}

async function setSiteNameEverywhere(name) {
  await db.prepare('UPDATE site_settings SET org_name = ?, updated_at = now_text() WHERE id = 1').run(name);
  const state = await db.prepare('SELECT draft_json, published_json FROM site_builder_state WHERE id = 1').get();
  if (!state) return;
  const patch = (json) => {
    if (!json) return json;
    try {
      const doc = JSON.parse(json);
      doc.site = { ...(doc.site || {}), orgName: name };
      return JSON.stringify(doc);
    } catch {
      return json;
    }
  };
  await db.prepare('UPDATE site_builder_state SET draft_json = ?, published_json = ? WHERE id = 1').run(patch(state.draft_json), patch(state.published_json));
}

// Validates and saves the form. Returns { ok } or { ok: false, error }.
async function saveWebsiteSettings(body) {
  const siteName = String(body.siteName || '').trim().slice(0, 120);
  const city = String(body.city || '').trim().slice(0, 80);
  const state = String(body.state || '').trim().slice(0, 40);
  if (!siteName) return { ok: false, error: 'Enter a website name.' };
  const emails = {};
  const labels = { transactions: 'Transaction notifications', contact: 'Public contact form', account: 'Website & account information' };
  for (const kind of Object.keys(EMAIL_KEYS)) {
    const list = parseEmailList(body[`${kind}Email`]);
    if (!list) return { ok: false, error: `${labels[kind]}: enter valid email addresses, separated by commas.` };
    emails[kind] = list.join(', ');
  }
  if (!emails.contact) return { ok: false, error: 'Public contact form: enter at least one email address.' };
  await setSiteNameEverywhere(siteName);
  await setAppSetting('site_city', city);
  await setAppSetting('site_state', state);
  for (const [kind, key] of Object.entries(EMAIL_KEYS)) await setAppSetting(key, emails[kind]);
  try {
    require('./siteAppPages').clearPublicFooterCache();
  } catch {
    // cache module optional
  }
  return { ok: true };
}

// The admin inbox(es) for one kind of notice: 'transactions', 'contact'
// or 'account'. Empty list when none is set.
async function adminEmailsFor(kind) {
  const fallback = kind === 'contact' ? DEFAULT_CONTACT_EMAIL : '';
  return parseEmailList(await appSetting(EMAIL_KEYS[kind], fallback)) || [];
}

// Emails every address set for `kind`. Never throws - a failed admin
// notice must not break the payment, registration or form that sent it.
async function emailAdmins(kind, subject, message, opts = {}) {
  const emailProvider = require('./emailProvider');
  const results = [];
  try {
    for (const to of await adminEmailsFor(kind)) {
      const out = await emailProvider.send(to, subject, message, { banner: false, ...opts });
      if (out && out.status === 'failed') console.error(`Admin ${kind} email to ${to} failed:`, out.detail);
      results.push({ to, ...out });
    }
  } catch (err) {
    console.error(`Admin ${kind} email failed:`, err.message);
  }
  return results;
}

// "Sanford Homeschoolers - Sanford, NC" for the bottom of every email.
async function emailFooterLine() {
  const site = (await db.prepare('SELECT org_name FROM site_settings WHERE id = 1').get()) || {};
  const place = [await appSetting('site_city', ''), await appSetting('site_state', '')].filter(Boolean).join(', ');
  return [site.org_name || DEFAULT_SITE_NAME, place].filter(Boolean).join(' - ');
}

module.exports = {
  emailFooterLine, getWebsiteSettings, saveWebsiteSettings, adminEmailsFor, emailAdmins, parseEmailList, DEFAULT_CONTACT_EMAIL };
