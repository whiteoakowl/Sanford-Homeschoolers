// Spam and robot protection for the public forms anyone can send - the
// website contact form (routes/contact.js) and Request Membership
// (routes/portal-auth.js's POST /register). A real request: "I'm getting a
// lot of spam membership requests and spam messages through the contact
// form. How can we cut down on spam and robots".
//
// Nothing here changes the form for a real person:
//   - trap field: a hidden box people never see; robots fill in every
//     box. Caught = quietly dropped (it is never a person).
//   - timer: public/js/form-guard.js adds how long the page was open when
//     it was sent. Under MIN_FILL_MS, or no timer at all (the page's
//     script never ran), is flagged.
//   - content: links in the name, several links, mostly another alphabet.
//   - limit: SUBMISSION_LIMITS per visitor per hour, counted in the
//     database (utils/persistentRateLimit.js) so it holds on Netlify,
//     where every request can land on a different short-lived server and
//     an in-memory count starts over each time.
// Anything flagged (not trapped) is kept in a Spam list the admins can
// restore from - a real person is never silently lost.
const crypto = require('crypto');
const { createPersistentLimiter } = require('./persistentRateLimit');

const MIN_FILL_MS = 3000;
const TRAP_FIELD = 'website';
const TIMER_FIELD = '_fg';
const SUBMISSION_LIMITS = { contact: 6, membership: 4 };
const WINDOW_MINUTES = 60;

// Netlify puts the visitor's real address in this header; behind it,
// req.ip can be the same proxy address for everyone.
function clientIp(req) {
  return String(req.get('x-nf-client-connection-ip') || req.ip || (req.socket && req.socket.remoteAddress) || '');
}

function ipHash(req) {
  return crypto.createHash('sha256').update('form-guard:' + clientIp(req)).digest('hex');
}

function isTrapped(body) {
  return Boolean(String((body && body[TRAP_FIELD]) || '').trim());
}

const LINK_RE = /https?:\/\/|www\.|\[url|<a\s/gi;
// Letters from alphabets the co-op's English forms never get real
// messages in: Cyrillic, Greek, Arabic, Hebrew, Thai, CJK, Korean.
const OTHER_ALPHABET_RE = /[\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/g;

function countLinks(text) {
  return (String(text || '').match(LINK_RE) || []).length;
}

function otherAlphabetShare(text) {
  const letters = String(text || '').match(/\p{L}/gu) || [];
  if (letters.length < 6) return 0;
  return (String(text || '').match(OTHER_ALPHABET_RE) || []).length / letters.length;
}

// Plain-language reasons this submission looks like spam (empty = fine).
// names: the person's name field(s); text: everything else they typed.
function spamReasons(body, { names = [], text = '' } = {}) {
  const reasons = [];
  const elapsed = Number.parseInt(body && body[TIMER_FIELD], 10);
  if (!Number.isFinite(elapsed)) reasons.push("Sent without the page's normal robot check");
  else if (elapsed < MIN_FILL_MS) reasons.push(`Filled in too fast (${(Math.max(0, elapsed) / 1000).toFixed(1)} seconds)`);
  const nameText = names.join(' ');
  if (countLinks(nameText)) reasons.push('Web link in the name');
  const links = countLinks(text);
  if (links >= 2) reasons.push(`${links} web links in the message`);
  if (otherAlphabetShare(`${nameText} ${text}`) > 0.3) reasons.push('Mostly written in another alphabet');
  return reasons;
}

const limiters = {};
function limiterFor(form) {
  if (!limiters[form]) limiters[form] = createPersistentLimiter({ name: `form-${form}`, windowMs: WINDOW_MINUTES * 60 * 1000, maxAttempts: SUBMISSION_LIMITS[form] || 5 });
  return limiters[form];
}

// This computer itself (local testing). On Netlify the visitor's real
// address always comes from the header above, so this never skips a
// real visitor - and if that header were ever missing, skipping the
// limit is safer than every visitor sharing one count.
function isLocal(req) {
  return /^(::1|127\.\d+\.\d+\.\d+|::ffff:127\.\d+\.\d+\.\d+)$/.test(clientIp(req));
}

async function tooManySubmissions(form, req) {
  if (isLocal(req)) return false;
  return limiterFor(form).isRateLimited(ipHash(req));
}

async function recordSubmission(form, req) {
  if (isLocal(req)) return;
  await limiterFor(form).recordFailure(ipHash(req));
}

module.exports = {
  MIN_FILL_MS,
  TRAP_FIELD,
  TIMER_FIELD,
  SUBMISSION_LIMITS,
  isTrapped,
  spamReasons,
  countLinks,
  otherAlphabetShare,
  tooManySubmissions,
  recordSubmission,
};
