// Sends real email through Resend (https://resend.com) when these are set
// in Netlify's environment variables:
//   RESEND_API_KEY  - the API key from Resend
//   EMAIL_FROM      - the sender, e.g. "Sanford Homeschoolers <hello@yourdomain.org>"
//                     (the domain must be verified in Resend)
//   EMAIL_REPLY_TO  - optional default reply-to address
// Without them, send() returns 'skipped' exactly as before, so nothing
// breaks on a site that hasn't set email up yet.
const { sanitizePostBody } = require('./sanitizeHtml');

const RESEND_API_URL = 'https://api.resend.com/emails';

function isConfigured() {
  return !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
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
function buildHtml(subject, message, { linkUrl = null } = {}) {
  // HTML is cleaned with the same allow-list the site uses for posts.
  const inner = looksLikeHtml(message) ? sanitizePostBody(String(message)) : escapeHtml(message || '').replace(/\n/g, '<br>');
  const button = linkUrl
    ? `<p style="margin:24px 0 0"><a href="${escapeHtml(linkUrl)}" style="background:#2f6f4f;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open in the portal</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f5f2;font-family:Arial,Helvetica,sans-serif;color:#222">
<div style="max-width:620px;margin:0 auto;background:#fff;border-radius:8px;padding:24px">
<h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(subject || '')}</h1>
<div style="font-size:15px;line-height:1.5">${inner}</div>${button}
</div></body></html>`;
}

async function send(emailAddress, subject, message, { linkUrl = null, replyTo = null, fetchImpl = fetch } = {}) {
  if (!emailAddress) return { status: 'skipped', detail: 'No email address on file.' };
  if (!isConfigured()) return { status: 'skipped', detail: 'No email provider configured.' };
  const text = htmlToText(looksLikeHtml(message) ? message : escapeHtml(message || '')) + (linkUrl ? `\n\nOpen in the portal: ${linkUrl}` : '');
  const reply = replyTo || process.env.EMAIL_REPLY_TO || null;
  try {
    const res = await fetchImpl(RESEND_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [emailAddress],
        subject: subject || '(no subject)',
        html: buildHtml(subject, message, { linkUrl }),
        text,
        ...(reply ? { reply_to: reply } : {}),
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) return { status: 'failed', detail: (data && (data.message || data.name)) || `Resend error (HTTP ${res.status})` };
    return { status: 'sent', detail: null, messageId: (data && data.id) || null };
  } catch (err) {
    return { status: 'failed', detail: err.message };
  }
}

module.exports = { isConfigured, send, htmlToText, buildHtml, looksLikeHtml };
