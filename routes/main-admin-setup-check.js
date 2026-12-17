// Main Admin > Settings > Setup Check: shows whether email, texting,
// online payments, push notifications, file storage and scheduled sending
// are set up on the live site, with buttons to send a real test.
const express = require('express');
const db = require('../db');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const emailProvider = require('../utils/emailProvider');
const smsProvider = require('../utils/smsProvider');
const pushProvider = require('../utils/pushProvider');
const stripeApi = require('../utils/stripe');
const onlinePayments = require('../utils/onlinePayments');
const { createStorageClient } = require('../utils/storage');
const { announcementDueText } = require('../utils/scheduledCampaigns');

const router = express.Router();
router.use(requirePortalAuth, requirePortal('main_admin'), requirePortalPermission('manage_notification_settings'), requirePortalPermission('view_setup_check'));

const LATE_MINUTES = 15;

async function myContact(req) {
  return db
    .prepare('SELECT ma.email, m.phone FROM member_accounts ma LEFT JOIN members m ON m.id = ma.member_id WHERE ma.id = ?')
    .get(req.portalAccount.id);
}

// Scheduled items more than 15 minutes overdue mean the automatic sender
// isn't running.
async function overdueScheduledCount() {
  const cutoff = (await db.prepare(`SELECT to_char((now() at time zone 'utc') - interval '${LATE_MINUTES} minutes', 'YYYY-MM-DD HH24:MI:SS') AS t`).get()).t;
  const texts = await db.prepare("SELECT COUNT(*) AS n FROM text_campaigns WHERE status = 'scheduled' AND scheduled_at <= ?").get(cutoff);
  const emails = await db.prepare("SELECT COUNT(*) AS n FROM email_campaigns WHERE status = 'scheduled' AND scheduled_at <= ?").get(cutoff);
  const anns = await db.prepare("SELECT scheduled_at FROM announcement_log WHERE status = 'scheduled'").all();
  const lateAnns = anns.filter((a) => {
    const due = announcementDueText(a.scheduled_at);
    return due && due <= cutoff;
  }).length;
  return Number(texts.n) + Number(emails.n) + lateAnns;
}

async function buildChecks(req) {
  const contact = (await myContact(req)) || {};
  const siteUrl = process.env.SITE_URL || process.env.URL || null;
  const overdue = await overdueScheduledCount().catch(() => 0);
  return [
    {
      key: 'email',
      name: 'Email',
      ok: emailProvider.isConfigured(),
      detail: emailProvider.isConfigured()
        ? `Sending through Telnyx from ${process.env.EMAIL_FROM}.`
        : 'Not set up. Emails are only shown in the portal. Email goes through Telnyx: add EMAIL_FROM (and TELNYX_API_KEY, the same key texting uses) in Netlify (Site configuration > Environment variables), redeploy, then finish on Settings > Email Setup.',
      test: emailProvider.isConfigured() ? { action: '/main-admin/setup-check/test-email', label: contact.email ? `Send a test email to ${contact.email}` : null } : null,
    },
    {
      key: 'sms',
      name: 'Text messages',
      ok: smsProvider.isConfigured(),
      detail: smsProvider.isConfigured()
        ? 'Telnyx is set up.'
        : 'Not set up. Texts are only shown in the portal. Add TELNYX_API_KEY and TELNYX_MESSAGING_PROFILE_ID (or TELNYX_FROM_NUMBER) in Netlify, then redeploy.',
      test: smsProvider.isConfigured() ? { action: '/main-admin/setup-check/test-text', label: contact.phone ? `Send a test text to ${contact.phone}` : null } : null,
    },
    {
      key: 'payments',
      name: 'Online payments',
      ok: stripeApi.isConfigured() && !!process.env.STRIPE_WEBHOOK_SECRET && (await onlinePayments.isEnabled()),
      detail: !stripeApi.isConfigured()
        ? 'Not set up. Add STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in Netlify, then turn on online payments in Accounting Settings.'
        : [
            stripeApi.mode() === 'live' ? 'Stripe is in LIVE mode (real charges).' : 'Stripe is in TEST mode (no real charges).',
            process.env.STRIPE_WEBHOOK_SECRET ? 'Webhook secret is set.' : 'STRIPE_WEBHOOK_SECRET is missing, so paid charges may not be marked paid.',
            (await onlinePayments.isEnabled()) ? 'Online payments are turned on.' : 'Online payments are turned off in Accounting Settings.',
          ].join(' '),
      test: stripeApi.isConfigured() ? { action: '/main-admin/setup-check/test-stripe', label: 'Check the Stripe connection' } : null,
    },
    {
      key: 'push',
      name: 'Phone push notifications',
      ok: pushProvider.isConfigured(),
      detail: pushProvider.isConfigured() ? 'Push keys are set.' : 'Not set up. Add VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT in Netlify.',
    },
    {
      key: 'storage',
      name: 'File storage',
      ok: !!createStorageClient(),
      detail: createStorageClient()
        ? 'Supabase Storage is set up. Big files upload straight to storage.'
        : 'Not set up. Uploaded files are saved on this server only. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.',
      test: createStorageClient() ? { action: '/main-admin/setup-check/test-storage', label: 'Check file storage' } : null,
    },
    {
      key: 'scheduled',
      name: 'Scheduled sending',
      ok: overdue === 0,
      detail: overdue === 0
        ? 'Scheduled announcements, emails and texts are going out on time (checked every 5 minutes).'
        : `${overdue} scheduled item(s) are more than ${LATE_MINUTES} minutes late. Check that the "scheduled-sends" function shows in Netlify > Functions.`,
    },
    {
      key: 'site_url',
      name: 'Site address for links',
      ok: !!siteUrl,
      detail: siteUrl ? `Links in emails and texts point to ${siteUrl}.` : 'Netlify normally sets this. Add SITE_URL (for example https://yoursite.org) if links in emails are missing.',
    },
  ];
}

router.get('/', async (req, res) => {
  res.render('main-admin-setup-check', {
    title: 'Setup Check',
    checks: await buildChecks(req),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

function back(res, result) {
  const key = result.ok ? 'notice' : 'error';
  res.redirect(`/main-admin/setup-check?${key}=${encodeURIComponent(result.message)}`);
}

router.post('/test-email', async (req, res) => {
  const contact = (await myContact(req)) || {};
  if (!contact.email) return back(res, { ok: false, message: 'Your account has no email address.' });
  const result = await emailProvider.send(contact.email, 'Test email from your co-op site', 'This is a test email from Main Admin > Settings > Setup Check. If you got it, email is working.');
  back(res, result.status === 'sent'
    ? { ok: true, message: `Test email sent to ${contact.email}. Check your inbox (and spam folder).` }
    : { ok: false, message: `The test email did not send: ${result.detail}` });
});

router.post('/test-text', async (req, res) => {
  const contact = (await myContact(req)) || {};
  if (!contact.phone) return back(res, { ok: false, message: 'Your member profile has no phone number.' });
  const result = await smsProvider.send(contact.phone, 'Test text from your co-op site. If you got this, texting is working.');
  back(res, result.status === 'sent'
    ? { ok: true, message: `Test text sent to ${contact.phone}.` }
    : { ok: false, message: `The test text did not send: ${result.detail}` });
});

router.post('/test-stripe', async (req, res) => {
  try {
    const account = await stripeApi.retrieveAccount();
    const name = (account && ((account.settings && account.settings.dashboard && account.settings.dashboard.display_name) || account.email)) || 'your Stripe account';
    back(res, { ok: true, message: `Connected to ${name} (${stripeApi.mode()} mode).` });
  } catch (err) {
    back(res, { ok: false, message: `Stripe connection failed: ${err.message}` });
  }
});

router.post('/test-storage', async (req, res) => {
  const client = createStorageClient();
  if (!client) return back(res, { ok: false, message: 'File storage is not set up.' });
  const key = `setup-check-${Date.now()}.txt`;
  try {
    const bucket = client.storage.from('upload-staging');
    const up = await bucket.upload(key, Buffer.from('setup check'), { contentType: 'text/plain' });
    if (up.error) throw new Error(up.error.message);
    await bucket.remove([key]);
    back(res, { ok: true, message: 'File storage is working (a test file was saved and removed).' });
  } catch (err) {
    back(res, { ok: false, message: `File storage check failed: ${err.message}` });
  }
});

module.exports = router;
