// Main Admin > Support - a real request: "Main admin portal add a
// support tab with Website feedback subpage and [Support] subpage. Both
// pages have a create form button, allows you to add different fields
// like jotform. Then a log of entries on each page... On those logs
// there should be a complete button to mark them done." Mounted at
// /main-admin/support (server.js). Entries come from Parent Portal's own
// contact form (routes/parent-support.js); "Create Form" opens the
// regular Custom Forms builder on that type's own hidden backing form
// (utils/supportRequests.js).
const express = require('express');
const router = express.Router();
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { formatFriendlyTimestamp } = require('../utils/dates');
const customForms = require('../utils/customForms');
const { sendFormFile } = require('../utils/customFormAnswers');
const supportRequests = require('../utils/supportRequests');

router.use(requirePortalAuth, requirePortal('main_admin'));

// Website Feedback is the tab's own first subpage, so it shares the
// tab's top-level key (same convention as Members/Accounting).
const PERMISSION_BY_TYPE = { feedback: 'manage_support', support: 'view_support_requests', contact: 'view_support_contact_messages', family_help: 'view_support_family_help' };
// 'spam' is Contact Messages' Spam list (utils/spamGuard.js).
const STATUS_FILTERS = ['all', 'open', 'completed', 'spam'];

function requireTypePermission(req, res, next) {
  const type = supportRequests.typeByKey(req.params.type);
  if (!type) return res.status(404).render('404', { title: 'Not Found' });
  req.supportType = type;
  return requirePortalPermission(PERMISSION_BY_TYPE[type.key])(req, res, next);
}

async function renderLog(req, res, typeKey) {
  const type = supportRequests.typeByKey(typeKey);
  let status = STATUS_FILTERS.includes(req.query.status) ? req.query.status : 'all';
  if (status === 'spam' && type.key !== 'contact') status = 'all';
  const entries = await supportRequests.listRequests(type.key, status);
  for (const e of entries) {
    e.submittedLabel = formatFriendlyTimestamp(e.submitted_at);
    e.completedLabel = e.completed_at ? formatFriendlyTimestamp(e.completed_at) : null;
  }
  const form = type.noForm ? null : await supportRequests.formForType(type.key);
  const extraFieldCount = form ? (await customForms.fieldsForForm(form.id)).filter((f) => !customForms.DISPLAY_ONLY_TYPES.has(f.field_type)).length : 0;
  res.render('main-admin-support', {
    title: type.label,
    type,
    entries,
    status,
    form,
    extraFieldCount,
    customForms,
    spamCount: type.key === 'contact' ? await supportRequests.spamCount('contact') : 0,
    notice: req.query.notice || null,
  });
}

router.get('/', requirePortalPermission('manage_support'), (req, res) => renderLog(req, res, 'feedback'));
router.get('/requests', requirePortalPermission('view_support_requests'), (req, res) => renderLog(req, res, 'support'));
router.get('/contact', requirePortalPermission('view_support_contact_messages'), (req, res) => renderLog(req, res, 'contact'));
router.get('/family-help', requirePortalPermission('view_support_family_help'), (req, res) => renderLog(req, res, 'family_help'));

// "Create Form" - makes the type's backing Custom Form on first use, then
// always lands in the existing builder (which links back here).
router.post('/:type/form', requireTypePermission, requirePortalPermission('manage_forms'), async (req, res) => {
  const formId = await supportRequests.ensureFormForType(req.supportType.key, req.portalAccount.id);
  res.redirect(`/main-admin/forms/${formId}/builder`);
});

function backHref(type, req) {
  const status = STATUS_FILTERS.includes(req.body.status) && req.body.status !== 'all' ? `status=${req.body.status}&` : '';
  return `${type.adminHref}?${status}`;
}

router.post('/:type/:id/complete', requireTypePermission, async (req, res) => {
  await supportRequests.setCompleted(req.params.id, req.supportType.key, req.portalAccount.id, true);
  res.redirect(backHref(req.supportType, req) + 'notice=' + encodeURIComponent('Marked complete.'));
});

router.post('/:type/:id/reopen', requireTypePermission, async (req, res) => {
  await supportRequests.setCompleted(req.params.id, req.supportType.key, req.portalAccount.id, false);
  res.redirect(backHref(req.supportType, req) + 'notice=' + encodeURIComponent('Reopened.'));
});

// A real request: "Under support contact messages. Add a check box
// column... Choose action buttons, pop up asks mark as read, delete."
router.post('/:type/bulk', requireTypePermission, async (req, res) => {
  const ids = [].concat(req.body.ids || []).map((v) => parseInt(v, 10)).filter(Boolean);
  const back = req.supportType.adminHref + '?' + (req.body.status === 'spam' ? 'status=spam&' : '');
  if (!ids.length) return res.redirect(back + 'notice=' + encodeURIComponent('Check at least one message first.'));
  if (req.body.bulkAction === 'delete') {
    const n = await supportRequests.deleteRequests(ids, req.supportType.key);
    return res.redirect(back + 'notice=' + encodeURIComponent(`Deleted ${n} message${n === 1 ? '' : 's'}.`));
  }
  if (req.body.bulkAction === 'notspam') {
    const n = await supportRequests.markNotSpam(ids, req.supportType.key);
    return res.redirect(back + 'notice=' + encodeURIComponent(`Moved ${n} message${n === 1 ? '' : 's'} back to the inbox.`));
  }
  if (req.body.bulkAction === 'spam') {
    const n = await supportRequests.markSpam(ids, req.supportType.key);
    return res.redirect(back + 'notice=' + encodeURIComponent(`Moved ${n} message${n === 1 ? '' : 's'} to Spam.`));
  }
  if (req.body.bulkAction === 'read') {
    await supportRequests.markRead(ids, req.supportType.key, req.portalAccount.id);
    return res.redirect(back + 'notice=' + encodeURIComponent(`Marked ${ids.length} as read.`));
  }
  res.redirect(back);
});

// "Delete All Spam" on Contact Messages' Spam list.
router.post('/:type/spam/delete-all', requireTypePermission, async (req, res) => {
  const n = await supportRequests.deleteAllSpam(req.supportType.key);
  res.redirect(req.supportType.adminHref + '?status=spam&notice=' + encodeURIComponent(`Deleted ${n} spam message${n === 1 ? '' : 's'}.`));
});

// An admin-added File Upload field's own attachment - same private
// custom-form-files storage routes/custom-forms.js serves from.
router.get('/:type/:id/files/:fieldId', requireTypePermission, async (req, res) => {
  const entry = await supportRequests.getRequest(req.params.id);
  const answer = entry && entry.request_type === req.supportType.key ? entry.extraAnswers.find((a) => String(a.fieldId) === req.params.fieldId && a.fieldType === 'file') : null;
  if (!answer || !answer.valueText) return res.status(404).render('404', { title: 'Not Found' });
  if (!(await sendFormFile(res, answer.valueText))) return res.status(404).render('404', { title: 'Not Found' });
});

module.exports = router;
