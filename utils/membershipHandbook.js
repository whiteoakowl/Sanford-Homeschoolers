// Settings behind the public membership application's (views/portal-
// register.ejs) Policy Handbook and Payment sections - a real request:
// "there should be a place at the bottom of the membership application
// to check a box after reading the policy handbook... place at the
// bottom of the application for payment." Both are admin-editable from
// Main Admin Portal > Members > Settings (routes/main-admin-members.js)
// and stored the same small generic key/value way utils/classCheckinPin.js
// already does (utils/classSchedule.js's appSetting/setAppSetting)
// rather than adding dedicated columns/tables for two free-text blobs.
//
// Per this app's existing payment convention (see supabase/migrations/
// 20260825080000_payments_foundation.sql's own header comment: "there is
// no online 'pay now' button anywhere in this app"), the payment section
// is informational only - a fee amount and instructions for how a family
// actually pays (cash, check, Venmo, whatever the co-op uses), not a
// real checkout.
const { appSetting, setAppSetting } = require('./classSchedule');

const HANDBOOK_HTML_KEY = 'membership_handbook_html';
const HANDBOOK_FILE_KEY = 'membership_handbook_file';
const PAYMENT_INSTRUCTIONS_KEY = 'membership_payment_instructions';
const FEE_CENTS_KEY = 'membership_fee_cents';
const CATEGORY_ID_KEY = 'membership_fee_category_id';
// A real request: "Membership fee and payment settings. Should have a
// selection for choosing how many days after membership approval the
// invoice will be due." 0 = due the day they're approved.
const DUE_DAYS_KEY = 'membership_fee_due_days';
const DUE_DAYS_DEFAULT = 30;
const DUE_DAYS_OPTIONS = [0, 1, 3, 5, 7, 10, 14, 21, 30, 45, 60, 90];

async function getHandbookHtml() {
  return (await appSetting(HANDBOOK_HTML_KEY, '')) || '';
}

async function setHandbookHtml(html) {
  await setAppSetting(HANDBOOK_HTML_KEY, html || '');
}

// A real request: "add an option to upload the policy handbook as a
// document, pdf, etc." - an optional uploaded file ALONGSIDE the rich-
// text handbook above, not a replacement for it: the existing "can't
// check the box until you've scrolled through the entire handbook"
// enforcement (views/portal-register.ejs's own #handbook-scroll-box,
// routes/portal-auth.js's own handbookRead check) is tied specifically
// to that HTML content, which this doesn't touch - the uploaded file is
// just a downloadable reference shown next to it. One file at a time
// (uploading a new one replaces whatever was there, same "singleton
// setting" shape as the HTML/payment fields above), so a small JSON blob
// under the same generic key/value table is enough - no dedicated table
// needed for exactly one row.
async function getHandbookFile() {
  const raw = await appSetting(HANDBOOK_FILE_KEY, null);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function setHandbookFile(file) {
  await setAppSetting(HANDBOOK_FILE_KEY, file ? JSON.stringify(file) : '');
}

async function getPaymentInfo() {
  const cents = parseInt((await appSetting(FEE_CENTS_KEY, '0')) || '0', 10);
  const instructions = (await appSetting(PAYMENT_INSTRUCTIONS_KEY, '')) || '';
  const rawCategoryId = await appSetting(CATEGORY_ID_KEY, '');
  const categoryId = rawCategoryId ? parseInt(rawCategoryId, 10) : null;
  const dueDays = parseInt((await appSetting(DUE_DAYS_KEY, String(DUE_DAYS_DEFAULT))) || String(DUE_DAYS_DEFAULT), 10);
  return {
    dueDays: Number.isFinite(dueDays) && dueDays >= 0 ? dueDays : DUE_DAYS_DEFAULT,
    feeCents: Number.isFinite(cents) && cents > 0 ? cents : 0,
    instructions,
    categoryId: Number.isFinite(categoryId) ? categoryId : null,
  };
}

// A real request: "add a drop down menu for selecting which payment
// category to use." Approving a membership request bills this fee as an
// invoice filed under this category (utils/membershipApprovals.js's
// createMembershipFeeInvoice), as do renewal invoices
// (utils/membershipRenewal.js).
async function setPaymentInfo(feeCents, instructions, categoryId, dueDays) {
  if (dueDays !== undefined) {
    const d = parseInt(dueDays, 10);
    await setAppSetting(DUE_DAYS_KEY, String(Number.isFinite(d) && d >= 0 && d <= 365 ? d : DUE_DAYS_DEFAULT));
  }
  await setAppSetting(FEE_CENTS_KEY, String(Math.max(0, Math.round(feeCents) || 0)));
  await setAppSetting(PAYMENT_INSTRUCTIONS_KEY, instructions || '');
  await setAppSetting(CATEGORY_ID_KEY, categoryId ? String(categoryId) : '');
}

// A real request: "Add one for refund policy with checkbox and link.
// Refund policy card under admin settings to upload a file or type one
// with full editing settings." Same shape as the handbook above: typed
// rich text, an optional uploaded file, or both.
const REFUND_HTML_KEY = 'membership_refund_policy_html';
const REFUND_FILE_KEY = 'membership_refund_policy_file';
async function getRefundPolicyHtml() {
  return (await appSetting(REFUND_HTML_KEY, '')) || '';
}
async function setRefundPolicyHtml(html) {
  await setAppSetting(REFUND_HTML_KEY, html || '');
}
async function getRefundPolicyFile() {
  const raw = await appSetting(REFUND_FILE_KEY, null);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
async function setRefundPolicyFile(file) {
  await setAppSetting(REFUND_FILE_KEY, file ? JSON.stringify(file) : '');
}
// Whether the application asks for the refund policy at all - only once
// there's something posted to read.
async function hasRefundPolicy() {
  return !!((await getRefundPolicyHtml()).replace(/<[^>]*>|&nbsp;/g, '').trim() || (await getRefundPolicyFile()));
}

// A real request: "Please make your payment should say. Your paying will
// be due 3 days after your membership is approved. Please visit your
// account page after approval to view your group membership fee
// invoice." Built from the Invoice Due setting so it always matches the
// invoice approval actually creates.
function paymentDueMessage(dueDays) {
  const d = Number(dueDays) || 0;
  const when = d === 0 ? 'Your payment will be due when your membership is approved.'
    : `Your payment will be due ${d} day${d === 1 ? '' : 's'} after your membership is approved.`;
  return `${when} Please visit your account page after approval to view your group membership fee invoice.`;
}

// One time: the request asked for 3 days, and the old typed "Please make
// your payment..." instructions are replaced by the message above.
async function applyPaymentDueWordingOnce() {
  const FLAG = 'membership_payment_due_wording_v1';
  if (await appSetting(FLAG, '')) return false;
  await setAppSetting(DUE_DAYS_KEY, '3');
  const instructions = (await appSetting(PAYMENT_INSTRUCTIONS_KEY, '')) || '';
  if (/^\s*please make (your )?payment/i.test(instructions)) await setAppSetting(PAYMENT_INSTRUCTIONS_KEY, '');
  await setAppSetting(FLAG, '1');
  return true;
}

module.exports = { paymentDueMessage, applyPaymentDueWordingOnce, DUE_DAYS_OPTIONS, getRefundPolicyHtml, setRefundPolicyHtml, getRefundPolicyFile, setRefundPolicyFile, hasRefundPolicy, getHandbookHtml, setHandbookHtml, getHandbookFile, setHandbookFile, getPaymentInfo, setPaymentInfo };
