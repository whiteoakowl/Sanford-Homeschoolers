// Lesson Plans - a real request: "Co-op admin portal add a tab called
// lesson plans. On this page there are the same class settings lesson
// plan settings and features. Admins can create lessons plans and assign
// them to a class to be used as an option. Teachers can also still
// create their own lesson plans like they do now. Once the admin created
// lesson plan is added to a class it can then be edited by the teacher
// without changing the main copy admins have on their end." A reusable
// template library, never tied to any one class - "Assign to Class"
// (POST .../assign below) deep-copies a template into a brand new,
// completely independent class Lesson (see utils/lessonPlans.js's own
// assignLessonPlanToClass). Co-op Teacher Portal's own "Add Assignments" flow
// (routes/teacher-portal.js) is entirely untouched by this file.
const express = require('express');
const router = express.Router();
const { substitutePlansSubmittedWith, reviewSubstitutePlansWith } = require('../utils/substitutePlans');
const suggestedFees = require('../utils/suggestedFees');
const payments = require('../utils/payments');
const db = require('../db');
const requireFullAdmin = require('../middleware/requireFullAdmin');
const {
  getAssignment,
  contentItemsForAssignment,
  lessonsForApprovalQueue,
  reviewAssignment,
  approvalEventsForAssignment,
  APPROVAL_QUEUE_FILTERS,
  lessonApprovalStatusByClass,
} = require('../utils/academics');
const { formatDateLabel, formatFriendlyTimestamp, formatClockTime } = require('../utils/dates');
const notifications = require('../utils/notifications');
const { logError } = require('../utils/logger');
const { allClassesList, listScheduleCombos, hoursForDay } = require('../utils/classSchedule');
const { getActiveKioskSemesterId } = require('../utils/kioskSettings');
const { mountLessonPlanContentRoutes } = require('./lessonPlanContentRoutes');
const {
  listLessonPlans,
  getLessonPlan,
  createLessonPlan,
  updateLessonPlan,
  deleteLessonPlan,
  lessonsForLessonPlan,
  assignLessonPlanToClass,
  toggleLessonPlanLocked,
} = require('../utils/lessonPlans');

router.use(requireFullAdmin);

router.get('/lesson-plans', async (req, res) => {
  res.render('admin-lesson-plans-list', {
    title: 'Lesson Plans',
    lessonPlans: await listLessonPlans(),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

router.post('/lesson-plans', async (req, res) => {
  const title = (req.body.title || '').trim();
  if (!title) return res.redirect('/admin/lesson-plans?error=' + encodeURIComponent('A title is required.'));
  const id = await createLessonPlan({ title, description: (req.body.description || '').trim(), createdByAccountId: null });
  res.redirect(`/admin/lesson-plans/${id}?notice=` + encodeURIComponent('Lesson plan created.'));
});

// --- Lesson Plan Approval - a real request: "Teachers can create lesson
// plans in their teacher portal for a class and click submit for
// approval button, and then it will send a request for approval to the
// co-op admin portal lesson plan approval subpage... Only when it has
// been approved by admins will it be visible to the students." Defined
// before /lesson-plans/:id so "approval" is never parsed as a template
// id. ---

// A real request: "Lesson plan approval page. Should list all of the
// classes by semester/day. Drop down menu to switch semester/day. Hour
// sections, class name, teacher name, lesson plan column, substitute plan
// column. Bubbles under each column and each row and it says approved,
// rejected, submitted or nothing. Button at the end of each row that says
// view submission if something has been submitted." That class grid is
// the page's default view (?combo= a semester/day from listScheduleCombos,
// else the Kiosk's active semester's first day); ?status= still opens the
// earlier Pending/Approved/Rejected/All submission lists.
router.get('/lesson-plans/approval', async (req, res) => {
  const notice = req.query.notice || null;
  const error = req.query.error || null;
  if (req.query.status) {
    // 'declined' is the old spelling of 'rejected' (bookmarked links).
    const requested = req.query.status === 'declined' ? 'rejected' : req.query.status;
    const status = APPROVAL_QUEUE_FILTERS.includes(requested) ? requested : 'pending';
    return res.render('admin-lesson-plan-approval', { title: 'Lesson Plan Approval', view: 'list', status, lessons: await lessonsForApprovalQueue(status), notice, error });
  }
  const combos = await listScheduleCombos();
  const activeSemesterId = await getActiveKioskSemesterId();
  let combo = combos.find((c) => String(c.id) === String(req.query.combo));
  if (!combo) combo = combos.find((c) => c.semesterId === (activeSemesterId ?? null)) || combos[0] || null;
  let hours = [];
  if (combo) {
    const classes = await allClassesList(combo.day, combo.semesterId);
    const statusByClass = await lessonApprovalStatusByClass(classes.map((c) => c.id));
    const hourRows = await hoursForDay(combo.day, combo.semesterId);
    const positions = [...new Set([...hourRows.map((h) => h.position), ...classes.map((c) => c.hour_position)])].sort((a, b) => a - b);
    hours = positions
      .map((pos) => {
        const h = hourRows.find((x) => x.position === pos);
        const time = h && h.start_time ? `${formatClockTime(h.start_time)}${h.end_time ? ' - ' + formatClockTime(h.end_time) : ''}` : '';
        return {
          position: pos,
          label: `Hour ${pos}${h && h.label && h.label !== `Hour ${pos}` ? ' · ' + h.label : ''}`,
          time,
          classes: classes
            .filter((c) => c.hour_position === pos)
            .sort((a, b) => a.class_name.localeCompare(b.class_name))
            .map((c) => ({ ...c, approval: statusByClass[c.id] })),
        };
      })
      .filter((h) => h.classes.length > 0);
  }
  res.render('admin-lesson-plan-approval', { title: 'Lesson Plan Approval', view: 'classes', combos, combo, hours, notice, error });
});

// Read-only preview of the full submitted lesson (details + every
// content item, quiz answer key included) so an admin can judge it
// before approving.
router.get('/lesson-plans/approval/:id', async (req, res) => {
  const assignment = await getAssignment(parseInt(req.params.id, 10));
  if (!assignment) return res.status(404).render('404', { title: 'Not Found' });
  const submitter = assignment.submitted_by_account_id
    ? await db.prepare('SELECT m.name FROM member_accounts ma LEFT JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(assignment.submitted_by_account_id)
    : null;
  const contentItems = (await contentItemsForAssignment(assignment.id, { includeAnswerKey: true })).map((item) => ({
    ...item,
    dueDateLabel: item.due_date ? formatDateLabel(item.due_date) : null,
  }));
  res.render('admin-lesson-plan-approval-review', {
    title: `Review: ${assignment.title}`,
    assignment,
    submitterName: submitter ? submitter.name : null,
    submittedAtLabel: assignment.submitted_at ? formatFriendlyTimestamp(assignment.submitted_at) : null,
    reviewedAtLabel: assignment.reviewed_at ? formatFriendlyTimestamp(assignment.reviewed_at) : null,
    contentItems,
    subPlans: await substitutePlansSubmittedWith(assignment.id),
    suggestedFee: await suggestedFees.suggestedFeeSubmittedWith(assignment.id),
    events: await approvalEventsForAssignment(assignment.id),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

// Best-effort heads-up to whoever submitted it - a notification failure
// must never undo or block the review itself.
async function notifySubmitter(assignment, approved, note) {
  if (!assignment.submitted_by_account_id) return;
  try {
    await notifications.notify(assignment.submitted_by_account_id, 'lesson_plan_review', {
      title: approved ? `Lesson approved: ${assignment.title}` : `Lesson rejected: ${assignment.title}`,
      body: approved
        ? `"${assignment.title}" (${assignment.class_name}) was approved and is now visible to enrolled students.`
        : `"${assignment.title}" (${assignment.class_name}) was rejected. Message: ${note} You can edit it and resubmit.`,
      linkUrl: `/teacher/assignments/${assignment.id}`,
    });
  } catch (err) {
    console.error('Lesson plan review notification failed:', err);
    logError('lesson plan review notification', err);
  }
}

// Substitute plans sent with a lesson that was already approved (added
// later) - their submitter hears about them on their own.
async function notifySubPlanSubmitters(assignment, plans, approved, note) {
  const accountIds = [...new Set(plans.map((p) => p.submitted_by_account_id).filter(Boolean))];
  for (const accountId of accountIds) {
    try {
      await notifications.notify(accountId, 'lesson_plan_review', {
        title: approved ? `Substitute plans approved: ${assignment.class_name}` : `Substitute plans rejected: ${assignment.class_name}`,
        body: approved
          ? `Your substitute plans for ${assignment.class_name} were approved and substitutes can see them now.`
          : `Your substitute plans for ${assignment.class_name} were rejected. Message: ${note} You can edit them and resubmit.`,
        linkUrl: `/teacher/classes/${assignment.class_id}/substitute-plan`,
      });
    } catch (err) {
      console.error('Substitute plan review notification failed:', err);
      logError('substitute plan review notification', err);
    }
  }
}

// The teacher who suggested a per-student fee hears the decision.
async function notifyFeeSubmitter(cls, approved, note) {
  if (!cls.suggested_fee_submitted_by_account_id) return;
  const amount = payments.formatCents(cls.suggested_fee_cents);
  try {
    await notifications.notify(cls.suggested_fee_submitted_by_account_id, 'lesson_plan_review', {
      title: approved ? `Class fee approved: ${cls.class_name}` : `Class fee rejected: ${cls.class_name}`,
      body: approved
        ? `Your suggested fee of ${amount} per student for ${cls.class_name} was approved and is now the class fee.`
        : `Your suggested fee of ${amount} per student for ${cls.class_name} was rejected. Message: ${note} You can change it and resubmit.`,
      linkUrl: `/teacher/classes/${cls.id}/lesson-plan`,
    });
  } catch (err) {
    console.error('Suggested fee review notification failed:', err);
    logError('suggested fee review notification', err);
  }
}

function reviewSummary(assignment, lessonChanged, subPlans, approved) {
  const parts = [];
  if (lessonChanged) parts.push(`"${assignment.title}"`);
  if (subPlans.length) parts.push(`${subPlans.length} substitute plan${subPlans.length === 1 ? '' : 's'}`);
  return `${approved ? 'Approved' : 'Rejected'} ${parts.join(' and ')}.`;
}

// A real request: a lesson and the substitute plans sent with it are
// approved/rejected together - one decision covers both.
router.post('/lesson-plans/approval/:id/approve', async (req, res) => {
  const assignment = await getAssignment(parseInt(req.params.id, 10));
  if (!assignment) return res.status(404).render('404', { title: 'Not Found' });
  const reviewerId = req.portalAccount ? req.portalAccount.id : null;
  const changed = await reviewAssignment(assignment.id, { approve: true, accountId: reviewerId });
  const subPlans = await reviewSubstitutePlansWith(assignment.id, { approve: true });
  const fee = await suggestedFees.reviewSuggestedFeeWith(assignment.id, { approve: true });
  if (!changed && !subPlans.length && !fee) return res.redirect('/admin/lesson-plans/approval?error=' + encodeURIComponent(`"${assignment.title}" isn't pending approval.`));
  if (changed) await notifySubmitter(assignment, true, null);
  else if (subPlans.length) await notifySubPlanSubmitters(assignment, subPlans, true, null);
  if (fee) await notifyFeeSubmitter(fee, true, null);
  const feeNote = fee ? ` The ${payments.formatCents(fee.suggested_fee_cents)} per-student fee is now the class fee.` : '';
  if (!changed && !subPlans.length) return res.redirect('/admin/lesson-plans/approval?notice=' + encodeURIComponent(`Approved the suggested fee for ${fee.class_name}.${feeNote}`));
  res.redirect('/admin/lesson-plans/approval?notice=' + encodeURIComponent(`${reviewSummary(assignment, changed, subPlans, true)} ${changed ? 'Enrolled students' : 'Substitutes'} can see ${changed ? 'it' : 'them'} now.${feeNote}`));
});

// A real request: rejection works "just like for teacher reimbursements"
// - a required message (the popup's textarea is `required` too, but an
// empty POST is refused here regardless), only while Pending.
router.post('/lesson-plans/approval/:id/reject', async (req, res) => {
  const assignment = await getAssignment(parseInt(req.params.id, 10));
  if (!assignment) return res.status(404).render('404', { title: 'Not Found' });
  const back = `/admin/lesson-plans/approval/${assignment.id}`;
  const message = (req.body.message || '').trim().slice(0, 4000);
  if (!message) return res.redirect(back + '?error=' + encodeURIComponent('A rejection message is required.'));
  const reviewerId = req.portalAccount ? req.portalAccount.id : null;
  const changed = await reviewAssignment(assignment.id, { approve: false, note: message, accountId: reviewerId });
  const subPlans = await reviewSubstitutePlansWith(assignment.id, { approve: false, note: message });
  const fee = await suggestedFees.reviewSuggestedFeeWith(assignment.id, { approve: false, note: message });
  if (!changed && !subPlans.length && !fee) return res.redirect(back + '?error=' + encodeURIComponent(`"${assignment.title}" isn't pending approval.`));
  if (changed) await notifySubmitter(assignment, false, message);
  else if (subPlans.length) await notifySubPlanSubmitters(assignment, subPlans, false, message);
  if (fee) await notifyFeeSubmitter(fee, false, message);
  if (!changed && !subPlans.length) return res.redirect('/admin/lesson-plans/approval?notice=' + encodeURIComponent(`Rejected the suggested fee for ${fee.class_name}. The teacher can change it and resubmit.`));
  res.redirect('/admin/lesson-plans/approval?notice=' + encodeURIComponent(`${reviewSummary(assignment, changed, subPlans, false)} The teacher can edit and resubmit.`));
});

router.post('/lesson-plans/:id/delete', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const plan = await getLessonPlan(id);
  if (!plan) return res.status(404).send('Not found');
  await deleteLessonPlan(id);
  res.redirect('/admin/lesson-plans?notice=' + encodeURIComponent(`Deleted "${plan.title}".`));
});

router.get('/lesson-plans/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const plan = await getLessonPlan(id);
  if (!plan) return res.status(404).send('Not found');
  res.render('admin-lesson-plan-manage', {
    title: plan.title,
    plan,
    lessons: await lessonsForLessonPlan(id, { includeAnswerKey: true }),
    openLessonId: req.query.open ? parseInt(req.query.open, 10) : null,
    classes: await allClassesList(null, (await getActiveKioskSemesterId()) || undefined),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

router.post('/lesson-plans/:id/edit', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const plan = await getLessonPlan(id);
  if (!plan) return res.status(404).send('Not found');
  const title = (req.body.title || '').trim();
  if (!title) return res.redirect(`/admin/lesson-plans/${id}?error=` + encodeURIComponent('A title is required.'));
  await updateLessonPlan(id, {
    title,
    description: (req.body.description || '').trim(),
    allowFamilySchoolUse: req.body.allowFamilySchoolUse === '1',
    allowTeacherEdit: req.body.allowTeacherEdit === '1',
    allowMemberEdit: req.body.allowMemberEdit === '1',
  });
  res.redirect(`/admin/lesson-plans/${id}?notice=` + encodeURIComponent('Lesson plan updated.'));
});

// A real request: "It can be locked or unlocked by admin." Plain toggle
// - see utils/lessonPlans.js's own isLessonPlanLocked for exactly where
// (and where not) the resulting flag is actually enforced.
router.post('/lesson-plans/:id/lock', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const plan = await getLessonPlan(id);
  if (!plan) return res.status(404).send('Not found');
  const locked = await toggleLessonPlanLocked(id);
  res.redirect(`/admin/lesson-plans/${id}?notice=` + encodeURIComponent(locked ? 'Lesson plan locked.' : 'Lesson plan unlocked.'));
});

// "Admins can create lessons plans and assign them to a class to be used
// as an option" - the one-time deep copy. Redirects straight to the new
// real Lesson on that class (the Co-op Admin side of it - a teacher on
// that class sees their own portal's identical copy, same as any other
// lesson), per "it can then be edited by the teacher without changing
// the main copy."
router.post('/lesson-plans/:id/assign', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const plan = await getLessonPlan(id);
  if (!plan) return res.status(404).send('Not found');
  const back = `/admin/lesson-plans/${id}`;
  const classId = parseInt(req.body.classId, 10);
  if (!classId) return res.redirect(back + '?error=' + encodeURIComponent('Choose a class to assign this lesson plan to.'));
  let assignmentId;
  try {
    assignmentId = await assignLessonPlanToClass(id, classId, null);
  } catch (err) {
    return res.redirect(back + '?error=' + encodeURIComponent(err.message));
  }
  res.redirect(`/admin/class-schedule/assignments/${assignmentId}?notice=` + encodeURIComponent(`Added "${plan.title}" as a new lesson.`));
});

// --- Content items and quiz questions - shared with the Co-op Teacher
// Portal and Family School Management (routes/lessonPlanContentRoutes.js),
// which only allow it when the plan's own checkbox is on and it isn't
// locked. Admins can always edit. ---
mountLessonPlanContentRoutes(router, {
  pathPrefix: '/lesson-plans',
  urlPrefix: '/admin/lesson-plans',
  managePath: (id) => `/admin/lesson-plans/${id}`,
  canEdit: async () => true,
  renderQuestions: (req, res, locals) => res.render('admin-lesson-plan-quiz-questions', locals),
  allowTeacherOnly: true,
});

module.exports = router;
