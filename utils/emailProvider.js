// Sends real email through Telnyx - the same company (and the same
// TELNYX_API_KEY) the site uses for text messages. A real request: "Keep
// all of telnyx email settings. Not the other program." Netlify settings:
//   TELNYX_API_KEY  - the Telnyx API key texting already uses
//   EMAIL_FROM      - the sender address, e.g. hello@sanfordhomeschoolers.org
//                     (its domain is added and verified on Main Admin >
//                     Settings > Email Setup)
//   EMAIL_FROM_NAME - optional name people see (default "Sanford Homeschoolers")
//   EMAIL_REPLY_TO  - optional default reply-to address
// Without the key and address, send() returns 'skipped' so nothing breaks
// on a site that hasn't set email up yet.
const { sanitizePostBody } = require('./sanitizeHtml');

const TELNYX_API = 'https://api.telnyx.com/v2';
const DEFAULT_FROM_NAME = 'Sanford Homeschoolers';

function isConfigured() {
  return !!(process.env.TELNYX_API_KEY && fromAddress());
}

// EMAIL_FROM is an address ("hello@site.org") or a name and address
// ("Sanford Co-op <hello@site.org>").
function parsedFrom() {
  const raw = String(process.env.EMAIL_FROM || '').trim();
  const m = /^(.*)<\s*([^<>\s]+@[^<>\s]+)\s*>$/.exec(raw);
  return m ? { email: m[2], name: m[1].trim().replace(/^"|"$/g, '') } : { email: raw, name: '' };
}

function fromAddress() {
  return parsedFrom().email;
}

function fromName() {
  return String(process.env.EMAIL_FROM_NAME || '').trim() || parsedFrom().name || DEFAULT_FROM_NAME;
}

// The domain part of EMAIL_FROM - the domain set up in Telnyx.
function fromDomain() {
  const at = fromAddress().lastIndexOf('@');
  return at > 0 ? fromAddress().slice(at + 1).toLowerCase() : '';
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function looksLikeHtml(text) {
  return /<\/?[a-z][\s\S]*>/i.test(String(text || ''));
}

// Wraps the message in a simple, readable email layout. Plain-text
// messages are escaped and keep their line breaks.
function buildHtml(subject, message, { linkUrl = null, bannerUrl = null, footer = '' } = {}) {
  // HTML is cleaned with the same allow-list the site uses for posts.
  const inner = looksLikeHtml(message) ? sanitizePostBody(String(message)) : escapeHtml(message || '').replace(/\n/g, '<br>');
  const button = linkUrl
    ? `<p style="margin:24px 0 0"><a href="${escapeHtml(linkUrl)}" style="background:#2f6f4f;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open in the portal</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f5f2;font-family:Arial,Helvetica,sans-serif;color:#222">
<div style="max-width:620px;margin:0 auto;background:#fff;border-radius:8px;padding:24px">
${bannerUrl ? `<p style="margin:0 0 16px"><img src="${escapeHtml(bannerUrl)}" alt="" style="display:block;width:100%;height:auto;border-radius:6px"></p>` : ''}<h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(subject || '')}</h1>
<div style="font-size:15px;line-height:1.5">${inner}</div>${button}
</div>${footer ? `<p style="max-width:620px;margin:12px auto 0;text-align:center;font-size:12px;color:#777">${escapeHtml(footer)}</p>` : ''}</body></html>`;
}

// Telnyx's error reply: { errors: [{ code, title, detail }] }.
function telnyxError(data, status) {
  const e = data && Array.isArray(data.errors) && data.errors[0];
  return (e && (e.detail || e.title)) || `Telnyx error (HTTP ${status})`;
}

async function telnyx(pathname, { method = 'GET', body = null, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(TELNYX_API + pathname, {
    method,
    headers: { Authorization: `Bearer ${process.env.TELNYX_API_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  return res.ok ? { data: data && data.data } : { error: telnyxError(data, res.status) };
}

// The newsletter banner image leads every email when one is uploaded
// (Main Admin > Newsletter); { banner: false } leaves it off.
async function currentBanner() {
  try {
    return await require('./newsletterBanner').bannerUrl();
  } catch {
    return null;
  }
}

// The website name (Settings > Website Settings) under every email.
async function currentFooter() {
  try {
    return await require('./websiteSettings').emailFooterLine();
  } catch {
    return '';
  }
}

// A chosen From address (the From picker on email screens) is only used
// when it's on the verified sending domain - Telnyx refuses anything else -
// so an off-domain choice quietly falls back to EMAIL_FROM.
function senderAddress(from) {
  const wanted = String(from || '').trim().toLowerCase();
  const domain = fromDomain();
  if (wanted && domain && /^[^@\s]+@[^@\s]+$/.test(wanted) && wanted.slice(wanted.lastIndexOf('@') + 1) === domain) return wanted;
  return fromAddress();
}

async function send(emailAddress, subject, message, { linkUrl = null, replyTo = null, from = null, banner = true, fetchImpl = fetch } = {}) {
  if (!emailAddress) return { status: 'skipped', detail: 'No email address on file.' };
  if (!isConfigured()) return { status: 'skipped', detail: 'No email provider configured.' };
  const text = htmlToText(looksLikeHtml(message) ? message : escapeHtml(message || '')) + (linkUrl ? `\n\nOpen in the portal: ${linkUrl}` : '');
  const reply = replyTo || String(process.env.EMAIL_REPLY_TO || '').trim() || null;
  const bannerUrl = banner ? await currentBanner() : null;
  const footer = await currentFooter();
  try {
    const out = await telnyx('/email_messages', {
      method: 'POST',
      fetchImpl,
      body: {
        from: { email: senderAddress(from), name: fromName() },
        to: [emailAddress],
        subject: subject || '(no subject)',
        html_body: buildHtml(subject, message, { linkUrl, bannerUrl, footer }),
        text_body: text,
        ...(reply ? { reply_to: reply } : {}),
      },
    });
    if (out.error) return { status: 'failed', detail: out.error };
    return { status: 'sent', detail: null, messageId: (out.data && out.data.id) || null };
  } catch (err) {
    return { status: 'failed', detail: err.message };
  }
}

// Sending domain setup (Main Admin > Settings > Email Setup): find the
// EMAIL_FROM domain in Telnyx, add it, list the DNS records to copy, and
// ask Telnyx to check them.
async function findDomain({ fetchImpl = fetch } = {}) {
  const name = fromDomain();
  if (!name) return { error: 'EMAIL_FROM is not set.' };
  const out = await telnyx('/email_domains?page[size]=250', { fetchImpl });
  if (out.error) return { error: out.error };
  return { domain: (out.data || []).find((d) => String(d.domain || '').toLowerCase() === name && d.type !== 'shared') || null };
}

async function addDomain({ fetchImpl = fetch } = {}) {
  const name = fromDomain();
  if (!name) return { error: 'EMAIL_FROM is not set.' };
  const out = await telnyx('/email_domains', { method: 'POST', body: { domain: name }, fetchImpl });
  return out.error ? { error: out.error } : { domain: out.data };
}

async function dnsRecords(domainId, { fetchImpl = fetch } = {}) {
  const out = await telnyx(`/email_domains/${encodeURIComponent(domainId)}/dns_records`, { fetchImpl });
  if (out.error) return { error: out.error, records: [] };
  return {
    records: (out.data || []).map((r) => ({ type: r.record_type || r.type, host: r.host || r.name, value: r.value, priority: r.priority, required: r.required, status: r.status })),
  };
}

async function verifyDomain(domainId, { fetchImpl = fetch } = {}) {
  const out = await telnyx(`/email_domains/${encodeURIComponent(domainId)}/verify`, { method: 'POST', fetchImpl });
  return out.error ? { error: out.error } : { domain: out.data };
}

module.exports = { isConfigured, fromAddress, fromName, fromDomain, senderAddress, send, htmlToText, buildHtml, looksLikeHtml, findDomain, addDomain, dnsRecords, verifyDomain };
