// A real request: "Main admin members. There should be a sub page called
// membership form and you can edit all of the features with full custom
// form features. Button for view membership form."
//
// The public membership application (/register, views/portal-register.ejs)
// keeps its built-in parts - parent/guardian and login, additional
// adults, children, SMS, the Group Policy Handbook / Refund Policy /
// Privacy & Terms agreements and Payment - since those create the family,
// its members and logins. Everything else is one Custom Forms builder form
// (custom_forms.system_key = 'membership_application', same pattern as
// utils/supportRequests.js): its theme, title, subtitle and description
// head the application, and its pages and elements (every field type,
// conditional logic, required/optional, layout elements) are asked on it.
// Each application's answers are a submission of that form, filed under
// the registering parent, so the builder's Submissions tab lists them.
const db = require('../db');
const customForms = require('./customForms');

const SYSTEM_KEY = 'membership_application';
const DEFAULT_TITLE = 'Request Membership';
const ADMIN_HREF = '/main-admin/members/membership-form';

async function getForm() {
  return db.prepare('SELECT * FROM custom_forms WHERE system_key = ?').get(SYSTEM_KEY);
}

// Created on first use, published (it never has its own publish step).
async function ensureForm(accountId) {
  const existing = await getForm();
  if (existing) return existing.id;
  const formId = await customForms.createForm(DEFAULT_TITLE, accountId || null);
  await db.prepare("UPDATE custom_forms SET system_key = ?, status = 'published' WHERE id = ?").run(SYSTEM_KEY, formId);
  // Each page is its own section on the application, headed by its title.
  await db.prepare("UPDATE custom_form_pages SET title = 'Additional Questions' WHERE form_id = ?").run(formId);
  return formId;
}

// Pages with their fields, conditional logic pre-parsed the same way the
// custom form fill page does. Empty when the form hasn't been made yet.
async function pages() {
  const form = await getForm();
  if (!form) return [];
  const list = await customForms.pagesWithFields(form.id);
  for (const page of list) {
    page.conditionalLogicParsed = customForms.parseConditionalLogic(page.conditional_logic);
    for (const field of page.fields) {
      field.conditionalLogicParsed = customForms.parseConditionalLogic(field.conditional_logic);
      field.matrixColumnsParsed = customForms.parseMatrixColumns(field.matrix_columns);
    }
  }
  return list.filter((p) => p.fields.length);
}

// What views/portal-register.ejs needs: the form (or null) with its
// theme, and its pages.
async function forRegisterPage() {
  const form = await getForm();
  return {
    membershipForm: form || null,
    membershipFormTheme: form ? customForms.themeView(form) : null,
    membershipFormPages: form ? await pages() : [],
    ratingMax: customForms.RATING_MAX,
    spinnerRange: customForms.SPINNER_RANGE,
    customFormImageUrl: customForms.customFormImageUrl,
  };
}

async function saveAnswers(memberId, accountId, answers) {
  const form = await getForm();
  if (!form || !memberId || !answers || !answers.length) return null;
  const existing = await customForms.submissionFor(form.id, memberId);
  if (existing) return existing.id;
  return customForms.submitForm(form.id, memberId, accountId || null, answers);
}

// { memberId: submissionId } for the Membership Requests list's "Form
// answers" link.
async function submissionIdsByMember() {
  const form = await getForm();
  if (!form) return {};
  const rows = await db.prepare('SELECT id, member_id FROM custom_form_submissions WHERE form_id = ?').all(form.id);
  return Object.fromEntries(rows.map((r) => [r.member_id, r.id]));
}

module.exports = { SYSTEM_KEY, DEFAULT_TITLE, ADMIN_HREF, getForm, ensureForm, pages, forRegisterPage, saveAnswers, submissionIdsByMember };
