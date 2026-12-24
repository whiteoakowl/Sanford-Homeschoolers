// Parent Portal's Website Feedback & Support contact form - a real
// request: "The button on the parent portal website is a contact form.
// Dropdown menu to choose feedback or support. Subject, message. Submit,
// cancel. Those entries go onto the different logs." Mounted at
// /parent/support (server.js); logged on Main Admin > Support (routes/
// main-admin-support.js). A full page rather than a dialog - this co-op
// has asked for real pages over popups.
const express = require('express');
const router = express.Router();
const multer = require('../utils/stagedMulter');
const { requirePortalAuth, requirePortal } = require('../middleware/portalAuth');
const { memberForAccount } = require('../utils/portalAuth');
const { lessonAttachmentFileFilter } = require('../utils/uploads');
const customForms = require('../utils/customForms');
const { collectAnswers } = require('../utils/customFormAnswers');
const supportRequests = require('../utils/supportRequests');

router.use(requirePortalAuth, requirePortal('parent'));

// Same limits as routes/custom-forms.js - an admin-added File Upload
// field on this form behaves exactly like one on any Custom Form.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 }, fileFilter: lessonAttachmentFileFilter });

// Rendered directly (not a redirect) on a validation error too, so a
// parent's typed message is never lost to a round trip.
function memberTypes() {
  return supportRequests.REQUEST_TYPES.filter((t) => !t.noForm && !t.ownPage);
}

async function renderForm(res, { typeKey, subject, message, error }) {
  const types = [];
  // A real bug report: "Website feedback and support form. The drop down
  // says support twice." Only Feedback and Support belong here - the
  // public website's Contact Messages type (noForm) isn't something a
  // member sends from this form.
  for (const type of memberTypes()) {
    types.push({ ...type, pages: await supportRequests.extraPagesForType(type.key) });
  }
  res.status(error ? 400 : 200).render('parent-support', {
    title: 'Website Feedback and Support',
    types,
    selectedType: memberTypes().some((t) => t.key === typeKey) ? typeKey : 'feedback',
    subject: subject || '',
    message: message || '',
    ratingMax: customForms.RATING_MAX,
    spinnerRange: customForms.SPINNER_RANGE,
    customFormImageUrl: customForms.customFormImageUrl,
    error: error || null,
  });
}

router.get('/', async (req, res) => {
  await renderForm(res, { typeKey: req.query.type });
});

router.post('/', upload.any(), async (req, res) => {
  const type = memberTypes().find((t) => t.key === req.body.requestType) || null;
  const subject = (req.body.subject || '').trim();
  const message = (req.body.message || '').trim();
  const back = (error) => renderForm(res, { typeKey: req.body.requestType, subject, message, error });
  if (!type) return back('Choose Feedback or Support.');
  if (!subject) return back('Subject is required.');
  if (!message) return back('Message is required.');

  // Only the selected type's own extra fields are read - the other
  // type's sit in a disabled <fieldset> on the page and never post.
  const pages = await supportRequests.extraPagesForType(type.key);
  const result = await collectAnswers(pages, req.body, req.files);
  if (result.error) return back(result.error);

  const member = await memberForAccount(req.portalAccount.id);
  await supportRequests.createRequest({
    typeKey: type.key,
    subject,
    message,
    memberId: member ? member.id : null,
    accountId: req.portalAccount.id,
    extraAnswers: supportRequests.snapshotAnswers(pages, result.answers),
  });
  res.redirect('/parent?notice=' + encodeURIComponent(`Thanks! Your ${type.key === 'feedback' ? 'feedback' : 'support request'} was sent.`));
});

// A real request: "Add a family help request form... Link is on parent
// portal dashboard on the forms card... Should include all custom form
// features on the site." Subject + Message always, plus every field the
// admins add in the Custom Forms builder (Main Admin > Support > Family
// Help Requests > Edit Form).
const FAMILY_HELP = 'family_help';

async function renderFamilyHelp(res, { subject, message, error }) {
  const pages = await supportRequests.extraPagesForType(FAMILY_HELP);
  const form = await supportRequests.formForType(FAMILY_HELP);
  res.status(error ? 400 : 200).render('parent-family-help', {
    title: 'Family Help Request',
    fields: pages.flatMap((p) => p.fields),
    formDescription: form && form.description ? form.description : null,
    subject: subject || '',
    message: message || '',
    ratingMax: customForms.RATING_MAX,
    spinnerRange: customForms.SPINNER_RANGE,
    customFormImageUrl: customForms.customFormImageUrl,
    error: error || null,
  });
}

router.get('/family-help', async (req, res) => {
  await renderFamilyHelp(res, {});
});

router.post('/family-help', upload.any(), async (req, res) => {
  const subject = (req.body.subject || '').trim();
  const message = (req.body.message || '').trim();
  const back = (error) => renderFamilyHelp(res, { subject, message, error });
  if (!subject) return back('Subject is required.');
  if (!message) return back('Please tell us how we can help.');
  const pages = await supportRequests.extraPagesForType(FAMILY_HELP);
  const result = await collectAnswers(pages, req.body, req.files);
  if (result.error) return back(result.error);
  const member = await memberForAccount(req.portalAccount.id);
  await supportRequests.createRequest({
    typeKey: FAMILY_HELP,
    subject,
    message,
    memberId: member ? member.id : null,
    accountId: req.portalAccount.id,
    extraAnswers: supportRequests.snapshotAnswers(pages, result.answers),
  });
  // Emails the Family help requests address(es) set under Main Admin >
  // Settings > Text/Email Notifications (nothing is sent when none is set).
  const from = member ? member.name : 'A family';
  await require('../utils/websiteSettings').emailAdmins(
    'familyHelp',
    `Family help request: ${subject}`,
    `${from} sent a family help request.\n\nSubject: ${subject}\n\n${message}\n\nSee it in the Main Admin portal under Support > Family Help Requests.`
  );
  res.redirect('/parent?notice=' + encodeURIComponent('Thanks! Your family help request was sent.'));
});

module.exports = router;
