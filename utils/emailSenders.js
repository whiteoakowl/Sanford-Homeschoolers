// The From and Reply-To choices on every admin email screen (a real
// request: "every email has the choice to add the reply to email and sent
// from email"). From only lists addresses on the verified sending domain
// (Telnyx refuses anything else; emailProvider.senderAddress() enforces the
// same rule when the email goes out). Reply-To can be any address: the
// site's admin emails, each admin position's contact email, or the
// signed-in admin's own email, and the screen also lets you type one.
const db = require('../db');
const emailProvider = require('./emailProvider');

const KIND_LABELS = { contact: 'Contact', transactions: 'Transactions', account: 'Accounts' };

function clean(email) {
  const e = String(email || '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : '';
}

async function candidateAddresses({ ownEmail = null } = {}) {
  const out = [];
  const add = (email, label) => {
    const e = clean(email);
    if (e && !out.some((o) => o.email === e)) out.push({ email: e, label });
  };
  add(emailProvider.fromAddress(), 'Site email');
  add(process.env.EMAIL_REPLY_TO, 'Default reply-to');
  try {
    const websiteSettings = require('./websiteSettings');
    for (const kind of Object.keys(KIND_LABELS)) {
      for (const e of await websiteSettings.adminEmailsFor(kind)) add(e, KIND_LABELS[kind]);
    }
  } catch {
    /* settings not set up yet */
  }
  const positions = await db.prepare("SELECT title, contact_email FROM admin_positions WHERE contact_email IS NOT NULL AND contact_email <> '' ORDER BY position, LOWER(title)").all();
  for (const p of positions) add(p.contact_email, p.title);
  add(ownEmail, 'My email');
  return out;
}

async function senderChoices({ ownEmail = null } = {}) {
  const all = await candidateAddresses({ ownEmail });
  const domain = emailProvider.fromDomain();
  const defaultFrom = clean(emailProvider.fromAddress());
  const fromOptions = all.filter((o) => domain && o.email.endsWith('@' + domain));
  if (defaultFrom && !fromOptions.some((o) => o.email === defaultFrom)) fromOptions.unshift({ email: defaultFrom, label: 'Site email' });
  return {
    fromOptions,
    defaultFrom,
    replyToOptions: all,
    defaultReplyTo: clean(process.env.EMAIL_REPLY_TO),
  };
}

// The From an admin picked, or null when it isn't one of the choices
// (send() then uses EMAIL_FROM).
async function pickedFrom(value) {
  const e = clean(value);
  if (!e) return null;
  return emailProvider.senderAddress(e) === e ? e : null;
}

// The Reply-To select's value, or the typed one when "Type another
// email..." was picked.
function pickedReplyTo(body) {
  const b = body || {};
  const v = String(b.replyTo || '').trim();
  return clean(v === '__other' ? b.replyToOther : v) || null;
}

module.exports = { senderChoices, pickedFrom, pickedReplyTo };
