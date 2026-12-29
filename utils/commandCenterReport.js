// Sends one signed result to the owner's Command Center after each daily
// backup and each practice restore (utils/siteBackup.js) - failures too.
// Server only: BCC_QUALITY_KEY_ID and BCC_QUALITY_SECRET are Netlify
// settings marked secret and are never sent to a browser.
//
// Signature: "v1=" + lowercase hex HMAC-SHA256, keyed with the secret
// exactly as written, of these six lines joined by "\n" (none at the end):
//   v1 / POST / the path / timestamp (ms, 13 digits) / nonce / sha256(body)
const crypto = require('crypto');

const REPORT_URL = 'https://business-dashboard-2.netlify.app/api/v1/quality/report';
const REPORT_PATH = '/api/v1/quality/report';
const ATTEMPTS = 3;

function isConfigured() {
  return Boolean(process.env.BCC_QUALITY_KEY_ID && process.env.BCC_QUALITY_SECRET);
}

function projectVersion() {
  try {
    const v = require('../package.json').version;
    return /^\d+\.\d+\.\d+/.test(String(v)) ? String(v) : '1.0.0';
  } catch {
    return '1.0.0';
  }
}

// Only the allowed fields. `failures` holds short reasons naming tables
// only - never rows, names, email addresses or keys.
function buildBody({ name, passed, failed, skipped = 0, failures = [] }) {
  const body = { version: projectVersion(), category: 'backup', name, passed: Math.max(0, passed | 0), failed: Math.max(0, failed | 0), skipped: Math.max(0, skipped | 0) };
  const reasons = failures.map((f) => String(f).slice(0, 200)).filter(Boolean).slice(0, 25);
  if (body.failed > 0 && reasons.length) body.failures = reasons;
  return JSON.stringify(body);
}

function signedHeaders(body, { keyId, secret, now = Date.now(), nonce = crypto.randomBytes(24).toString('base64url') } = {}) {
  const timestamp = String(now);
  const bodyHash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  const text = ['v1', 'POST', REPORT_PATH, timestamp, nonce, bodyHash].join('\n');
  const signature = crypto.createHmac('sha256', secret).update(text, 'utf8').digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-BCC-Key': keyId,
    'X-BCC-Timestamp': timestamp,
    'X-BCC-Nonce': nonce,
    'X-BCC-Signature': `v1=${signature}`,
  };
}

// Tries up to three times. Never throws: a report that can't be sent
// doesn't change whether the backup itself passed.
async function sendReport(result, { fetchImpl = globalThis.fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!isConfigured()) return { status: 'not_configured', attempts: 0 };
  const body = buildBody(result);
  let last = null;
  let attempt = 0;
  while (attempt < ATTEMPTS) {
    attempt += 1;
    try {
      const headers = signedHeaders(body, { keyId: process.env.BCC_QUALITY_KEY_ID, secret: process.env.BCC_QUALITY_SECRET });
      const res = await fetchImpl(REPORT_URL, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
      if (res.status === 202) return { status: 'accepted', attempts: attempt, httpStatus: 202 };
      last = `HTTP ${res.status}${res.status === 401 ? ' (key, signature or clock is wrong)' : ''}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break; // retrying won't help
    } catch (err) {
      last = err.message;
    }
    if (attempt < ATTEMPTS) await wait(1000 * attempt);
  }
  return { status: `failed: ${last}`, attempts: attempt };
}

module.exports = { REPORT_URL, REPORT_PATH, isConfigured, buildBody, signedHeaders, sendReport, projectVersion };
