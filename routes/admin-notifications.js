// Main Admin's Notification Type controls (Community & Commerce track,
// item 11) - mounted at /main-admin/notifications, gated the same as
// Newsletter (manage_communications). The only thing an admin controls
// here is each type's auto_send_email_enabled/auto_send_sms_enabled -
// "admin control over which message types actually send automatically,"
// per the handoff, independently per channel. The catalog of types
// itself is seeded from real callers (see supabase/migrations/
// 20260825110000_notifications.sql), not editable here - a new type
// means a new real feature calling notify(), not a freeform admin-
// created row.
const express = require('express');
const router = express.Router();
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const notifications = require('../utils/notifications');
const notificationTemplates = require('../utils/notificationTemplates');
const auditLog = require('../utils/auditLog');
const emailProvider = require('../utils/emailProvider');

router.use(requirePortalAuth, requirePortal('main_admin'), requirePortalPermission('manage_notification_settings'));

router.get('/', async (req, res) => {
  const types = await notifications.listTypes();
  // A real request: "Add a text/email notification settings card. There
  // you can change the default message for different things like
  // floater assignments, class wait list, event waitlist, event
  // registration, class registration, etc." - same page as the existing
  // per-type auto-send on/off table above (this page had no link into
  // it from anywhere before this - the Settings hub card added for this
  // feature is its first real entry point).
  const templates = await notificationTemplates.allTemplates();
  const websiteSettings = require('../utils/websiteSettings');
  const site = await websiteSettings.getWebsiteSettings();
  const adminEmails = { transactions: site.transactionsEmail, contact: site.contactEmail, account: site.accountEmail, familyHelp: site.familyHelpEmail };
  res.render('admin-notifications', {
    title: 'Notifications',
    types,
    templates,
    adminEmailKinds: websiteSettings.ADMIN_EMAIL_KINDS,
    adminEmails,
    notice: req.query.notice || null,
    error: req.query.error || null,
    openKey: String(req.query.open || ''),
  });
});

router.post('/:key/auto-send', async (req, res) => {
  const email = req.body.email === '1';
  const sms = req.body.sms === '1';
  const push = req.body.push === '1';
  await notifications.setAutoSend(req.params.key, { email, sms, push });
  await auditLog.record(req.portalAccount.id, 'notification_auto_send_toggled', 'notification_type', null, `${req.params.key}: email ${email ? 'on' : 'off'}, text ${sms ? 'on' : 'off'}, push ${push ? 'on' : 'off'}`);
  res.redirect(`/main-admin/notifications?open=${encodeURIComponent(req.params.key)}&notice=${encodeURIComponent('Saved.')}#notify-${encodeURIComponent(req.params.key)}`);
});

// Same admin email boxes as Settings > Website Settings.
router.post('/admin-email/:kind', async (req, res) => {
  const result = await require('../utils/websiteSettings').saveAdminEmail(req.params.kind, req.body.emails || '');
  const open = encodeURIComponent(String(req.body.open || `admin-${req.params.kind}`));
  const msg = result.ok ? `notice=${encodeURIComponent('Email saved.')}` : `error=${encodeURIComponent(result.error)}`;
  res.redirect(`/main-admin/notifications?open=${open}&${msg}#notify-${open}`);
});

router.post('/templates/:templateKey', async (req, res) => {
  if (!notificationTemplates.TEMPLATE_DEFINITIONS[req.params.templateKey]) return res.status(404).send('Not found');
  await notificationTemplates.updateTemplate(req.params.templateKey, req.body.subject || '', req.body.body || '');
  await auditLog.record(req.portalAccount.id, 'notification_message_template_updated', 'notification_message_template', null, req.params.templateKey);
  const typeKey = notificationTemplates.TEMPLATE_DEFINITIONS[req.params.templateKey].typeKey || '';
  res.redirect(`/main-admin/notifications?open=${encodeURIComponent(typeKey)}&notice=${encodeURIComponent('Message saved.')}#notify-${encodeURIComponent(typeKey)}`);
});

// A real request: "I need the instructions for setting up email" / "I
// want to use the same company as I do for text" - email goes through
// Telnyx, whose sending domains are set up through its API, so this page
// does those steps with buttons: add the domain, show the DNS records to
// copy, check verification, and send a test email.
const setupUrl = (notice, error) => '/main-admin/notifications/email-setup' + (notice ? '?notice=' + encodeURIComponent(notice) : error ? '?error=' + encodeURIComponent(error) : '');

router.get('/email-setup', requirePortalPermission('view_email_setup'), async (req, res) => {
  const hasKey = !!process.env.TELNYX_API_KEY;
  const from = emailProvider.fromAddress();
  const domainName = emailProvider.fromDomain();
  let domain = null;
  let records = [];
  let error = req.query.error || null;
  if (hasKey && domainName) {
    try {
      const found = await emailProvider.findDomain();
      if (found.error) error = error || found.error;
      domain = found.domain || null;
      if (domain && domain.id) {
        const r = await emailProvider.dnsRecords(domain.id);
        if (r.error) error = error || r.error;
        records = r.records || [];
      }
    } catch (err) {
      error = error || err.message;
    }
  }
  res.render('admin-email-setup', {
    title: 'Email Setup',
    hasKey,
    from,
    domainName,
    fromName: emailProvider.fromName(),
    replyTo: String(process.env.EMAIL_REPLY_TO || '').trim(),
    domain,
    records,
    testTo: req.portalAccount.email || '',
    notice: req.query.notice || null,
    error,
  });
});

router.post('/email-setup/add-domain', requirePortalPermission('view_email_setup'), async (req, res) => {
  const out = await emailProvider.addDomain().catch((err) => ({ error: err.message }));
  if (out.error) return res.redirect(setupUrl(null, out.error));
  await auditLog.record(req.portalAccount.id, 'email_domain_added', 'email_domain', null, emailProvider.fromDomain());
  res.redirect(setupUrl('Domain added. Copy the DNS records below to where your domain is managed, then click Check Verification.'));
});

router.post('/email-setup/verify', requirePortalPermission('view_email_setup'), async (req, res) => {
  const found = await emailProvider.findDomain().catch((err) => ({ error: err.message }));
  if (found.error || !found.domain) return res.redirect(setupUrl(null, found.error || 'Add the domain first.'));
  const out = await emailProvider.verifyDomain(found.domain.id).catch((err) => ({ error: err.message }));
  if (out.error) return res.redirect(setupUrl(null, out.error));
  const status = out.domain && out.domain.status;
  if (status === 'verified') return res.redirect(setupUrl('Verified! Your site can now send email.'));
  res.redirect(setupUrl(null, 'Not verified yet (' + (status || 'pending') + '). DNS changes can take up to a few hours to show up - try again later, and double-check each record.'));
});

router.post('/email-setup/test', requirePortalPermission('view_email_setup'), async (req, res) => {
  const to = String(req.body.to || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.redirect(setupUrl(null, 'Enter a valid email address for the test.'));
  const out = await emailProvider.send(to, 'Test email from Sanford Homeschoolers', 'This is a test email from your website. If you are reading this, email is set up and working.');
  if (out.status !== 'sent') return res.redirect(setupUrl(null, 'Test email not sent: ' + (out.detail || out.status)));
  await auditLog.record(req.portalAccount.id, 'email_test_sent', 'email_domain', null, to);
  res.redirect(setupUrl('Test email sent to ' + to + '. Check that inbox (and its spam folder).'));
});


module.exports = router;
