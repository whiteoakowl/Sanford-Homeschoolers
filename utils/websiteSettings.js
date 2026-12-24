// Website Settings (Main Admin and Co-op Admin settings gear) - website
// name, city and state. This module also holds the admin notice email
// addresses (transactions, public contact form, website & account
// information), which are edited on Main Admin > Notifications.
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
  familyHelp: 'admin_email_family_help',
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
    familyHelpEmail: await appSetting(EMAIL_KEYS.familyHelp, ''),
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
  await setSiteNameEverywhere(siteName);
  await setAppSetting('site_city', city);
  await setAppSetting('site_state', state);
  try {
    require('./siteAppPages').clearPublicFooterCache();
  } catch {
    // cache module optional
  }
  return { ok: true };
}

// The three admin email boxes - set on Main Admin > Notifications under
// each category (real requests: "Email settings ... should also go on the
// notifications page under each category title" and "The admin email
// address settings shouldn't be under site settings at all").
const ADMIN_EMAIL_KINDS = {
  transactions: { label: 'Transaction notifications', covers: 'Online payments received and refund requests.', required: false },
  contact: { label: 'Public contact form', covers: "Messages sent from the website's Contact page.", required: true },
  account: { label: 'Website & account information', covers: 'New membership requests and deleted accounts.', required: false },
  // A real request: "Main admin email notifications add being able to add
  // an email where family help requests notifications are sent as well."
  familyHelp: { label: 'Family help requests', covers: 'A family sends a request from the Parent Portal Family Help form.', required: false },
};

async function saveAdminEmail(kind, value) {
  if (!ADMIN_EMAIL_KINDS[kind]) return { ok: false, error: 'Unknown email setting.' };
  const list = parseEmailList(value);
  if (!list) return { ok: false, error: `${ADMIN_EMAIL_KINDS[kind].label}: enter valid email addresses, separated by commas.` };
  if (ADMIN_EMAIL_KINDS[kind].required && !list.length) return { ok: false, error: `${ADMIN_EMAIL_KINDS[kind].label}: enter at least one email address.` };
  await setAppSetting(EMAIL_KEYS[kind], list.join(', '));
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

// The website name for the bottom of every email. City and state stay off
// emails (a real request: "City and state under site settings does not go
// on the email").
async function emailFooterLine() {
  const site = (await db.prepare('SELECT org_name FROM site_settings WHERE id = 1').get()) || {};
  return site.org_name || DEFAULT_SITE_NAME;
}

module.exports = {
  ADMIN_EMAIL_KINDS,
  saveAdminEmail,
  emailFooterLine, getWebsiteSettings, saveWebsiteSettings, adminEmailsFor, emailAdmins, parseEmailList, DEFAULT_CONTACT_EMAIL };
