// The public website's contact form (a real request: "Contact button and
// page.") - the 'contactform' site element posts here. Open to anyone, so
// it goes through utils/spamGuard.js (hidden trap field, robot timer,
// content checks, a per-visitor hourly limit); flagged messages land in
// Contact Messages' Spam list and are not emailed. Each real message is
// logged in Main Admin > Support > Contact Messages and emailed to the
// co-op's inbox. A real request: "Public contact messages should not come
// through as text messages. They should all go to
// info@sanfordhomeschoolers.com" - no admin texts/notifications; the email
// replies straight to the visitor.
const express = require('express');
const router = express.Router();
const supportRequests = require('../utils/supportRequests');
const spamGuard = require('../utils/spamGuard');
const websiteSettings = require('../utils/websiteSettings');
const CONTACT_INBOX = websiteSettings.DEFAULT_CONTACT_EMAIL;
const TOPICS = ['Membership', 'Co-op Classes', 'Events & Activities', 'Volunteering', 'Something else'];

function safeBack(value) {
  const v = String(value || '');
  return /^\/[a-z0-9-]*$/i.test(v) ? v : '/contact';
}

router.post('/send', async (req, res) => {
  const back = safeBack(req.body.back);
  const sep = back.includes('?') ? '&' : '?';
  // A bot fills every field, including the hidden one people never see.
  if (spamGuard.isTrapped(req.body)) return res.redirect(303, back + sep + 'sent=1#contact-form');
  if (await spamGuard.tooManySubmissions('contact', req)) return res.status(429).send('Too many messages - please try again later.');
  const name = String(req.body.name || '').trim().slice(0, 120);
  const email = String(req.body.email || '').trim().slice(0, 200);
  const phone = String(req.body.phone || '').trim().slice(0, 40);
  const message = String(req.body.message || '').trim().slice(0, 4000);
  const topic = TOPICS.includes(req.body.topic) ? req.body.topic : 'Something else';
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !message) {
    return res.status(400).send('Please go back and fill in your name, a valid email and a message.');
  }
  await spamGuard.recordSubmission('contact', req);
  const reasons = spamGuard.spamReasons(req.body, { names: [name], text: message });
  if (await supportRequests.isRepeatContactMessage(message)) reasons.push('Same message sent before');
  if (reasons.length) {
    // Kept in Contact Messages > Spam (restorable), never emailed. The
    // sender sees the normal thank-you so a robot learns nothing.
    await supportRequests.createContactMessage({ name, email, phone, topic, message, spamReason: reasons.join('; ') });
    return res.redirect(303, back + sep + 'sent=1#contact-form');
  }
  await supportRequests.createContactMessage({ name, email, phone, topic, message });
  const lines = [`Name: ${name}`, `Email: ${email}`];
  if (phone) lines.push(`Phone: ${phone}`);
  lines.push(`Topic: ${topic}`, '', message);
  // Sent to the address(es) set under Settings > Website Settings
  // (info@ until someone changes it).
  await websiteSettings.emailAdmins('contact', `Website contact: ${topic} - ${name}`, lines.join('\n'), { replyTo: email });
  res.redirect(303, back + sep + 'sent=1#contact-form');
});

module.exports = router;
module.exports.CONTACT_INBOX = CONTACT_INBOX;
