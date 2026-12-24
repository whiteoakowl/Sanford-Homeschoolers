// Shared class-registration logic (register/cancel a student into a
// class, with waitlist + capacity + section-restriction + pricing/charge
// + cancellation policy) - a real request extended this beyond Parent
// Portal (the only place a parent could register a child) to also let a
// student register themselves. Rather than duplicate this whole
// transaction in both routes/parent-portal.js and routes/student-
// portal.js, both call these functions - `registrantType` ('parent' or
// 'student') is who's registering.
//
// A real request rebuilt the old per-class Settings tab: "we can
// schedule members to register through the timed settings [Registration
// Schedule] now - delete [allow_parent_register/allow_teacher_register/
// allow_student_register/allow_cancel] completely." Registration
// eligibility is now just: the class's own registration_open (Class
// Details' own Close Registration checkbox), Registration Schedule's
// role-scoped windows (isRegistrationOpenForAccount), and the Co-op
// Class Settings' own global Cancellation Policy in place of the old
// per-class allow_cancel. A later request removed the global Enable
// Parent/Volunteer Registration switch too, for the same reason -
// Registration Schedule's own role-scoped windows already cover that.
const db = require('../db');
const { sectionIdsForMember, classSectionIds, memberSatisfiesRestriction } = require('./sections');
const { ageGroupList, classGlobalSettings, classScheduleIdsForClass, primaryClassScheduleForClass, CLASS_DAY_LABELS_FULL } = require('./classSchedule');
const { ageAsOfDate, todayISO, formatDateLabel } = require('./dates');
const { createCharge, amountPaidForCharge, cancelCharge } = require('./payments');
const { lastNameOf } = require('./members');
const { toCsvRow } = require('./spreadsheet');
const { primaryParentForBilling } = require('./members');
const { isRegistrationOpenForAccount } = require('./registrationWindows');
const notifications = require('./notifications');
const { renderTemplate } = require('./notificationTemplates');

// Co-op Class Settings' own "When a class is restricted by age(s)"
// setting: either the class's own start date, or a fixed Month/Day
// cutoff applied in the calendar year of the class's own start date (the
// "academic year to which the class is assigned") - falls back to today
// if the class has no start date at all, so age restriction still works
// for a class nobody's put dates on yet.
function ageReferenceDateForClass(cls, settings) {
  if (settings.ageRestrictionMode === 'fixed_date' && cls.start_date) {
    const year = cls.start_date.slice(0, 4);
    const month = String(settings.ageRestrictionMonth).padStart(2, '0');
    const day = String(settings.ageRestrictionDay).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return cls.start_date || todayISO();
}

// Creates the payment_charges row for a student who just became
// 'confirmed' in a priced class - shared by both the initial registration
// and waitlist promotion (a promoted registration owes money starting
// now, exactly the same as registering straight into an open seat would
// have), so neither path can silently skip billing. Returns null for an
// unpriced class. Must be called with the open transaction handle (`tx`)
// - see createCharge's own comment on why.
//
// price_per no longer has a 'family' option (siblings sharing one
// charge) - that behavior turned out to be an EVENTS-only concept that
// had leaked onto the class pricing form; classes always bill each
// enrolled student their own separate charge now. price_per instead
// controls whether a teacher/assistant who signs up ALSO gets charged
// (see routes/teacher-portal.js's own join route) - 'students' vs
// 'students_and_staff'.
// A real request: "only primary parent is billed for all event signups
// and class registrations for the entire family" - the charge still
// records which class/student it's for in its own description, but the
// payment_charges row itself (the thing an Accounts page balance and a
// Record Payment actually attach to) now always belongs to the family's
// own primaryParentForBilling, never the enrolled student directly.
async function chargeForConfirmedRegistration(tx, cls, student, accountId) {
  if (cls.price_cents == null) return null;
  const billedMemberId = await primaryParentForBilling(student.id, tx);
  // A real request: "the list of invoices or payments can just say the
  // event or classes or invoice title. It doesn't need to say event
  // registration" - the class's own name is enough; source_type already
  // records 'class_registration' for anything that still needs to tell
  // charge types apart.
  return createCharge(billedMemberId, accountId, 'class_registration', cls.id, cls.class_name, cls.price_cents, tx);
}

async function staffCountsForClass(classId) {
  const rows = await db.prepare('SELECT role, COUNT(*) AS c FROM class_staff WHERE class_id = ? GROUP BY role').all(classId);
  const counts = { teacher: 0, assistant: 0 };
  rows.forEach((r) => {
    counts[r.role] = Number(r.c);
  });
  return counts;
}

// Self-signup as a class's teacher/assistant - originally Teacher
// Portal's own "Sign Up to Teach" page only, called from Parent Portal's
// own class view too once a parent could register themselves right
// there without the separate 'teacher' portal role Co-op Teacher Portal
// required. A follow-up request ("Teacher portal should not have that
// feature at all") then removed Co-op Teacher Portal's own copy of the
// feature entirely, so Parent Portal's POST /classes/:id/join is now the
// only caller - this function stays its own module rather than folding
// back into routes/parent-portal.js, since nothing about it is Parent-
// Portal-specific. Writes directly
// to class_staff, the EXISTING teacher/assistant model admin-assigned
// staff already uses - self-signup and admin-assignment are the same
// table, just two different ways a row gets added. `member` is the
// CALLER's own member record (never a child) - registering a child as
// staff makes no sense, unlike registerForClass's studentId.
// { ok: false, error } or { ok: true, notice }
// A real request: "Members can only sign up for X amount of teaching
// positions, members can only signup for x amount of class assistant
// positions. Only admin can sign a member up for more... members can only
// signup for x amount of clubs." Counted within the class's own semester
// (archived classes left out); the Co-op Class Settings value blank =
// no limit. Only the self-signup paths below check these - admin
// assignment (addStaff, adminAddStudentToClass) never does.
function signupLimit(value) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// { limit, count, reached } for a member's teacher/assistant self-signups.
async function staffSignupLimit(memberId, role, cls, settings) {
  const limit = signupLimit((settings || (await classGlobalSettings()))[role === 'assistant' ? 'maxAssistantPositions' : 'maxTeachingPositions']);
  if (limit == null) return { limit: null, count: 0, reached: false };
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM class_staff s JOIN classes c ON c.id = s.class_id
       WHERE s.member_id = ? AND s.role = ? AND c.archived_at IS NULL AND c.semester_id IS NOT DISTINCT FROM ?`
    )
    .get(memberId, role, cls.semester_id == null ? null : cls.semester_id);
  const count = Number(row.n);
  return { limit, count, reached: count >= limit };
}

// { limit, count, reached } for a student's club registrations (enrolled
// or waitlisted). Always unreached for a regular class.
async function clubSignupLimit(studentId, cls, settings) {
  if (cls.class_kind !== 'club') return { limit: null, count: 0, reached: false };
  const limit = signupLimit((settings || (await classGlobalSettings())).maxClubs);
  if (limit == null) return { limit: null, count: 0, reached: false };
  const row = await db
    .prepare(
      `SELECT COUNT(DISTINCT c.id) AS n FROM classes c
       WHERE c.class_kind = 'club' AND c.archived_at IS NULL AND c.semester_id IS NOT DISTINCT FROM ?
         AND (EXISTS (SELECT 1 FROM class_enrollments e WHERE e.class_id = c.id AND e.student_id = ?)
           OR EXISTS (SELECT 1 FROM class_registrations r WHERE r.class_id = c.id AND r.student_id = ? AND r.status = 'waitlisted'))`
    )
    .get(cls.semester_id == null ? null : cls.semester_id, studentId, studentId);
  const count = Number(row.n);
  return { limit, count, reached: count >= limit };
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// A real request: "system should not allow each individual member to
// signup for more than one class in a time column." The class (if any)
// this member already has in the same hour column - same day, same
// semester (or a class not tied to one) - as a student (enrolled or on
// the wait list) or as a teacher/assistant. Admins adding someone by hand
// are not checked.
// A real request: "it will give them a pop up warning. You cannot
// register for this class because you are already signed up for a class
// this hour."
const TIME_CONFLICT_MESSAGE = 'You cannot register for this class because you are already signed up for a class this hour.';
async function classInSameTimeColumn(memberId, cls) {
  return db
    .prepare(
      `SELECT c.id, c.class_name FROM classes c
       WHERE c.id <> ? AND c.day = ? AND c.hour_position = ? AND c.archived_at IS NULL
         AND (c.semester_id IS NULL OR ?::integer IS NULL OR c.semester_id = ?)
         AND (
           EXISTS (SELECT 1 FROM class_enrollments ce WHERE ce.class_id = c.id AND ce.student_id = ?)
           OR EXISTS (SELECT 1 FROM class_registrations cr WHERE cr.class_id = c.id AND cr.student_id = ? AND cr.status = 'waitlisted')
           OR EXISTS (SELECT 1 FROM class_staff cs WHERE cs.class_id = c.id AND cs.member_id = ?)
         )
       LIMIT 1`
    )
    .get(cls.id, cls.day, cls.hour_position, cls.semester_id ?? null, cls.semester_id ?? null, memberId, memberId, memberId);
}

async function joinClassAsStaff({ classId, member, accountId, portalRoles, role }) {
  if (!member) return { ok: false, error: 'No profile found for your account.' };
  const cls = await db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  if (!cls || !cls.registration_open || cls.archived_at) return { ok: false, error: 'Self-signup is not open for that class.' };
  // A real request: "Check box to lock grid to be viewable to members...
  // if these boxes aren't checked then members... can't register."
  const staffGrid = await primaryClassScheduleForClass(cls);
  if (staffGrid && !staffGrid.visible_to_members) return { ok: false, error: 'Self-signup is not open for that class.' };

  // A real request: a window's own Section scoping should gate by which
  // Section(s) the person signing up themselves belongs to, not by
  // whether the class happens to be locked to that Section at all (that
  // separate class-level lock/eligibility check is registerForClass's
  // own restriction+memberSatisfiesRestriction, below - staff self-
  // signup has never gone through that check, so nothing changes there).
  const actionType = role === 'assistant' ? 'parent_assistant' : 'parent_teacher';
  const memberSectionIds = [...(await sectionIdsForMember(member.id))];
  if (!(await isRegistrationOpenForAccount(portalRoles, { classScheduleIds: await classScheduleIdsForClass(cls), sectionIds: memberSectionIds, actionType }))) {
    return { ok: false, error: 'Registration is not open for your account yet.' };
  }
  const already = await db.prepare('SELECT 1 FROM class_staff WHERE class_id = ? AND member_id = ?').get(classId, member.id);
  if (already) return { ok: false, error: 'You are already staffed on that class.' };
  const clash = await classInSameTimeColumn(member.id, cls);
  if (clash) return { ok: false, code: 'time_conflict', error: TIME_CONFLICT_MESSAGE };
  const staffLimit = await staffSignupLimit(member.id, role, cls);
  if (staffLimit.reached) {
    return { ok: false, error: `Members can sign up for ${plural(staffLimit.limit, role === 'assistant' ? 'class assistant position' : 'teaching position')} per semester. Ask an admin if you'd like to take on more.` };
  }

  const counts = await staffCountsForClass(classId);
  const slots = role === 'teacher' ? cls.teacher_slots : cls.assistant_slots;
  if (slots != null && counts[role] >= slots) {
    // A real request confirmed 0 is meant as a real cap (no assistants
    // wanted at all for that class), not "no limit" - leaving the field
    // blank is how an admin asks for no limit. But "already has its full
    // 0" reads like a glitch, so a 0-specific message spells out what
    // actually happened instead of implying slots filled up.
    const error = slots === 0 ? `That class isn't accepting any ${role}s.` : `That class already has its full ${slots} ${role}(s).`;
    return { ok: false, error };
  }

  await db.prepare('INSERT INTO class_staff (class_id, member_id, role) VALUES (?, ?, ?)').run(classId, member.id, role);
  await require('./classStaffLog').logStaffSignup(classId, member.id, role, 'signed_up', 'self');

  // A real request: a class priced 'students_and_staff' charges a
  // teacher/assistant who signs up the same class fee students pay (e.g.
  // to help cover the cost of supplies), not just the enrolled students -
  // see chargeForConfirmedRegistration above for the student-side
  // equivalent this mirrors. Unpriced classes (price_cents null) and
  // classes still priced 'students'-only never charge staff at all.
  let notice = `Signed up as ${role} for "${cls.class_name}".`;
  if (cls.price_per === 'students_and_staff' && cls.price_cents != null) {
    // Same primary-parent billing as chargeForConfirmedRegistration above -
    // a teacher/assistant's own self-signup charge is still family billing.
    const billedMemberId = await primaryParentForBilling(member.id);
    const chargeId = await createCharge(billedMemberId, accountId, 'class_registration', cls.id, cls.class_name, cls.price_cents);
    await db.prepare('UPDATE class_staff SET charge_id = ? WHERE class_id = ? AND member_id = ?').run(chargeId, classId, member.id);
    notice += ` A charge of $${(cls.price_cents / 100).toFixed(2)} has been added to ${billedMemberId === member.id ? 'your' : "your family's"} account.`;
  }
  return { ok: true, notice };
}

// Self-withdraw from a class's own Teacher/Assistant self-signup - the
// mirror of joinClassAsStaff above. A real request: "there needs to also
// be a withdraw button for the teacher assistant" - self-signup had no
// way back out short of a Main Admin manually removing the staff row.
// Settles any linked charge (a 'students_and_staff'-priced class) the
// same way a parent cancelling their own child's registration already
// does (settleChargeOnCancel + the same parent/system credit-adjustment
// policy, since this is just as much a self-service removal as that is).
// { ok: false, error } or { ok: true, notice }
async function leaveClassAsStaff({ classId, member, accountId }) {
  if (!member) return { ok: false, error: 'No profile found for your account.' };
  const staffRow = await db.prepare('SELECT * FROM class_staff WHERE class_id = ? AND member_id = ?').get(classId, member.id);
  if (!staffRow) return { ok: false, error: 'You are not signed up for that class.' };
  const cls = await db.prepare('SELECT class_name FROM classes WHERE id = ?').get(classId);

  await db.prepare('DELETE FROM class_staff WHERE class_id = ? AND member_id = ?').run(classId, member.id);
  await require('./classStaffLog').logStaffSignup(classId, member.id, staffRow.role, 'withdrew', 'self');

  if (staffRow.charge_id) {
    const settings = await classGlobalSettings();
    await settleChargeOnCancel(staffRow.charge_id, accountId, settings.autoCreditOnParentOrSystemRemoval);
  }
  return { ok: true, notice: `You're no longer signed up for "${cls ? cls.class_name : 'that class'}".` };
}

// { ok: false, error } or { ok: true, notice, status, waitlistPosition }
async function registerForClass({ classId, studentId, accountId, portalRoles, registrantType }) {
  const cls = await db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  if (!cls || !cls.registration_open) return { ok: false, error: 'Registration is not open for that class.' };
  // An archived semester's classes take no new registrations.
  if (cls.archived_at || (cls.semester_id != null && (await db.prepare('SELECT 1 FROM semesters WHERE id = ? AND archived_at IS NOT NULL').get(cls.semester_id)))) {
    return { ok: false, error: 'Registration is not open for that class.' };
  }
  // A real request: "Check box to lock grid to be viewable to members...
  // if these boxes aren't checked then members... can't register."
  const grid = await primaryClassScheduleForClass(cls);
  if (grid && !grid.visible_to_members) return { ok: false, error: 'Registration is not open for that class.' };

  const settings = await classGlobalSettings();
  // restriction is the CLASS's own lock-by-section setting (unrelated to
  // and untouched by the window-scoping change below) - whether this
  // student is even eligible to register for this class at all.
  // memberSectionIds (the STUDENT's own sections, not the class's) is a
  // real request: "individual or multiple sections for members" - a
  // window's own Section scoping now asks whether the person actually
  // registering belongs to one of those Sections, the same question this
  // eligibility check already asks, so it's fetched once and reused for
  // both rather than two separate queries.
  const restriction = await classSectionIds(classId);
  const memberSectionIds = await sectionIdsForMember(studentId);
  const actionType = registrantType === 'student' ? 'student_register_self' : 'parent_register_student';
  if (!(await isRegistrationOpenForAccount(portalRoles, { classScheduleIds: await classScheduleIdsForClass(cls), sectionIds: [...memberSectionIds], actionType }))) {
    return { ok: false, error: 'Registration is not open for your account yet.' };
  }
  if (restriction.length && !memberSatisfiesRestriction(memberSectionIds, restriction)) {
    return { ok: false, error: 'This class is limited to specific sections you are not part of.' };
  }
  const alreadyEnrolled = await db.prepare('SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id = ?').get(classId, studentId);
  if (alreadyEnrolled) return { ok: false, error: 'Already registered for that class.' };
  const alreadyWaitlisted = await db
    .prepare("SELECT 1 FROM class_registrations WHERE class_id = ? AND student_id = ? AND status = 'waitlisted'")
    .get(classId, studentId);
  if (alreadyWaitlisted) return { ok: false, error: 'Already on the waitlist for that class.' };

  const student = await db.prepare('SELECT * FROM members WHERE id = ?').get(studentId);
  const clash = await classInSameTimeColumn(studentId, cls);
  if (clash) return { ok: false, code: 'time_conflict', error: student ? `${TIME_CONFLICT_MESSAGE.replace('you are', `${student.name} is`)}` : TIME_CONFLICT_MESSAGE };
  const clubLimit = await clubSignupLimit(studentId, cls, settings);
  if (clubLimit.reached) {
    return { ok: false, error: `${student.name} is already signed up for ${plural(clubLimit.limit, 'club')}, the most allowed per semester. Ask an admin if you'd like to add more.` };
  }
  // classes.age_group was previously display-only (the "Grade Kindergarten"/
  // "Grades 1-3" label shown everywhere a class is listed) - never actually
  // enforced here, so nothing stopped a wrong-grade student from being
  // registered straight through this route. A real request - "list the
  // appropriate age/grade students... that you can sign up" - only makes
  // sense if a mismatched one genuinely can't register, not just isn't
  // shown by whichever UI happens to filter for it, so this closes that gap
  // the same way section restriction just above already does.
  // A real request: "grade and age should have a checkbox that says lock
  // class by grade or lock class by age" - grade and age were previously
  // always BOTH enforced together whenever either was selected; these
  // two independent toggles (default on, preserving that old behavior)
  // let an admin choose which selection actually gates registration for
  // a given class, e.g. showing an age range for information only while
  // registration only checks grade.
  const allowedGrades = ageGroupList(cls.age_group);
  // "Lock all classes by grade/age" (Co-op Class Settings) overrides the
  // class's own Lock class by grade/age box.
  if ((cls.lock_by_grade || settings.defaultLockByGrade) && allowedGrades.length && !allowedGrades.includes(student.grade_level)) {
    return { ok: false, error: `${student.name} isn't in an eligible grade level for this class.` };
  }
  // A real request: "grade selection and age selection should be
  // separate menus of choices" - an independent numeric-age restriction
  // alongside the grade one above, same "only restricts if non-empty,
  // both gates must pass" shape utils/events.js's own ageGroupAllowsMember/
  // ageBucketAllowsMember pair already uses.
  const allowedAges = ageGroupList(cls.numeric_ages);
  if ((cls.lock_by_age || settings.defaultLockByAge) && allowedAges.length) {
    const age = ageAsOfDate(student.birthday, ageReferenceDateForClass(cls, settings));
    if (age == null || !allowedAges.includes(String(age))) {
      return { ok: false, error: `${student.name} isn't an eligible age for this class.` };
    }
  }
  const enrolledCount = Number((await db.prepare('SELECT COUNT(*) AS c FROM class_enrollments WHERE class_id = ?').get(classId)).c);
  const isFull = cls.capacity != null && enrolledCount >= cls.capacity;
  const status = isFull ? 'waitlisted' : 'confirmed';
  let waitlistPosition = null;

  await db.withTransaction(async (tx) => {
    let chargeId = null;
    if (status === 'confirmed') {
      chargeId = await chargeForConfirmedRegistration(tx, cls, student, accountId);
    }

    if (status === 'waitlisted') {
      const existingWaitlisted = Number((await tx.prepare("SELECT COUNT(*) AS c FROM class_registrations WHERE class_id = ? AND status = 'waitlisted'").get(classId)).c);
      waitlistPosition = existingWaitlisted + 1;
    }

    await tx
      .prepare('INSERT INTO class_registrations (class_id, student_id, registered_by_account_id, status, waitlist_position, charge_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(classId, studentId, accountId, status, waitlistPosition, chargeId);
    if (status === 'confirmed') {
      await tx.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(classId, studentId);
    }
  });

  const templateKey = status === 'confirmed' ? 'class_registration_confirmed' : 'class_registration_waitlisted';
  const rendered = await renderTemplate(templateKey, { className: cls.class_name, studentName: student.name, waitlistPosition });
  await notifications.notify(accountId, 'class_registration', { title: rendered.subject, body: rendered.body, linkUrl: '/parent/classes' });

  const notice = rendered.body;
  return { ok: true, notice, status, waitlistPosition };
}

// Settles a cancelled registration's own charge: nothing paid yet clears
// the charge outright; something already paid only gets refunded if the
// relevant Co-op Class Settings credit-adjustment switch is on (a real
// negative payment_payments row - utils/payments.js's own
// recordPayment); a paid-and-not-auto-refunded charge is left exactly
// as-is, for a Main Admin to handle by hand under a different policy.
// A real request folded the old per-class auto_refund_on_cancel into two
// GLOBAL settings instead, split by who removed the student - "When
// students are removed from a class by PARENT or when class is
// cancelled by SYSTEM..." vs "...for any reason by ADMIN" - see
// adminRemoveStudentFromClass below for the admin-initiated path.
async function settleChargeOnCancel(rootChargeId, accountId, autoCredit) {
  if (!rootChargeId) return;
  // Every part of a split invoice is settled the same way.
  for (const chargeId of await require('./payments').chargeParts(rootChargeId)) {
    const paid = await amountPaidForCharge(chargeId);
    if (paid <= 0) {
      await cancelCharge(chargeId);
    } else if (autoCredit) {
      // A real request: "Admin must approve all refunds, even if the system
      // automated a refund." Queued for approval (Main Admin > Accounting >
      // Pending Refunds) instead of recorded on the spot.
      await require('./refundRequests').requestRefund({ chargeId, amountCents: paid, reason: 'Automatic credit adjustment: class registration removed.', source: 'automatic', accountId });
    }
  }
}

// Promotes the earliest-waitlisted registration for a class to confirmed
// (a seat just opened up) and shifts every waitlisted registration behind
// it up by one position. No-ops (returns null) if nobody's waitlisted.
// Returns who to notify rather than notifying directly - notify() queries
// through the module-level db, which deadlocks the test suite's single
// PGlite connection if called from inside an open transaction (see
// utils/members.js's generateMemberCode for the same class of bug) - the
// caller notifies once the transaction has actually committed.
async function promoteNextWaitlisted(tx, classId) {
  const next = await tx
    .prepare("SELECT * FROM class_registrations WHERE class_id = ? AND status = 'waitlisted' ORDER BY waitlist_position ASC LIMIT 1")
    .get(classId);
  if (!next) return null;

  const cls = await tx.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  const student = await tx.prepare('SELECT * FROM members WHERE id = ?').get(next.student_id);
  // A promoted registration owes money starting now, same as registering
  // straight into an open seat would have - see chargeForConfirmedRegistration.
  const chargeId = await chargeForConfirmedRegistration(tx, cls, student, next.registered_by_account_id);

  await tx.prepare("UPDATE class_registrations SET status = 'confirmed', waitlist_position = NULL, charge_id = ? WHERE id = ?").run(chargeId, next.id);
  await tx.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(classId, next.student_id);
  await tx
    .prepare("UPDATE class_registrations SET waitlist_position = waitlist_position - 1 WHERE class_id = ? AND status = 'waitlisted' AND waitlist_position > ?")
    .run(classId, next.waitlist_position);

  return { accountId: next.registered_by_account_id, studentName: student.name };
}

// A real request replaced the old per-class allow_cancel checkbox with a
// global cancellation-window policy, matching a similar co-op class
// management product's own "Allow families to cancel class
// registrations" setting: Through the End of the Class (any time up to
// end_date, or always if the class has no end_date), Only Prior to the
// Class Start Date, or Never.
function cancellationAllowed(cls, policy) {
  if (policy === 'never') return false;
  const today = todayISO();
  if (policy === 'before_start') return !cls.start_date || today < cls.start_date;
  return !cls.end_date || today <= cls.end_date; // 'through_end' (default)
}

// { ok: false, error } or { ok: true }
async function unregisterFromClass({ classId, studentId, accountId }) {
  const cls = await db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  const settings = await classGlobalSettings();
  if (cls && !cancellationAllowed(cls, settings.cancellationPolicy)) {
    return { ok: false, error: 'Cancellation is not allowed for that class - contact an admin.' };
  }

  const registration = await db
    .prepare("SELECT * FROM class_registrations WHERE class_id = ? AND student_id = ? AND status IN ('confirmed', 'waitlisted') ORDER BY id DESC LIMIT 1")
    .get(classId, studentId);

  let promoted = null;
  await db.withTransaction(async (tx) => {
    await tx.prepare('DELETE FROM class_enrollments WHERE class_id = ? AND student_id = ?').run(classId, studentId);
    await tx
      .prepare("UPDATE class_registrations SET status = 'cancelled', cancelled_at = now_text() WHERE class_id = ? AND student_id = ? AND status IN ('confirmed', 'waitlisted')")
      .run(classId, studentId);

    if (registration && registration.status === 'waitlisted' && registration.waitlist_position != null) {
      await tx
        .prepare("UPDATE class_registrations SET waitlist_position = waitlist_position - 1 WHERE class_id = ? AND status = 'waitlisted' AND waitlist_position > ?")
        .run(classId, registration.waitlist_position);
    }
    if (registration && registration.status === 'confirmed') {
      promoted = await promoteNextWaitlisted(tx, classId);
    }
  });

  if (registration && registration.charge_id) {
    await settleChargeOnCancel(registration.charge_id, accountId, settings.autoCreditOnParentOrSystemRemoval);
  }
  // A real request: "If they confirm Cancel class, this will automatically
  // send a notification to request a name tag reprint" - dropping a class
  // changes what schedule prints on that student's name tag, so it goes
  // straight into the same name_tag_requests queue Main Admin already
  // works from (routes/name-tag.js), same 'schedule_change' request type a
  // member filing the Name Tag Form by hand for this exact reason would
  // pick themselves.
  if (registration && cls) {
    await db
      .prepare('INSERT INTO name_tag_requests (member_id, request_type, day, description) VALUES (?, ?, ?, ?)')
      .run(studentId, 'schedule_change', cls.day, `Cancelled registration for "${cls.class_name}" - schedule may need to be reprinted.`);
  }
  // The day's Parent/Student rosters (attendance, kiosk, counts) are
  // rebuilt from class signups - a member cancelling here used to leave
  // the student on them until something else changed that day.
  if (cls) await require('./classSchedule').syncDayMemberRosters(cls.day);
  if (promoted) {
    const rendered = await renderTemplate('class_waitlist_promoted', { className: cls.class_name, studentName: promoted.studentName });
    await notifications.notify(promoted.accountId, 'class_waitlist_promoted', {
      title: rendered.subject,
      body: rendered.body,
      linkUrl: '/parent/classes',
    });
  }

  return { ok: true };
}

// A real request: "when students are removed from a class... or a class
// is cancelled or deleted for any reason by ADMIN" gets its own, separate
// credit-adjustment setting from the parent/system path above. Co-op
// Admin's own roster-removal route (routes/admin-class-schedule.js) still
// does the actual enrollment removal itself (setEnrollment - it has its
// own roster/floater-sync side effects this doesn't need to duplicate);
// this only handles the class_registrations/billing side of it, the same
// bookkeeping unregisterFromClass already does for a parent's own
// cancellation, which setEnrollment alone never touched.
async function adminRemoveStudentFromClass(classId, studentId, adminAccountId) {
  const registration = await db
    .prepare("SELECT * FROM class_registrations WHERE class_id = ? AND student_id = ? AND status IN ('confirmed', 'waitlisted') ORDER BY id DESC LIMIT 1")
    .get(classId, studentId);
  if (!registration) return;

  let promoted = null;
  await db.withTransaction(async (tx) => {
    await tx.prepare("UPDATE class_registrations SET status = 'cancelled', cancelled_at = now_text() WHERE id = ?").run(registration.id);
    if (registration.status === 'waitlisted' && registration.waitlist_position != null) {
      await tx
        .prepare("UPDATE class_registrations SET waitlist_position = waitlist_position - 1 WHERE class_id = ? AND status = 'waitlisted' AND waitlist_position > ?")
        .run(classId, registration.waitlist_position);
    }
    if (registration.status === 'confirmed') {
      promoted = await promoteNextWaitlisted(tx, classId);
    }
  });

  if (registration.charge_id) {
    const settings = await classGlobalSettings();
    await settleChargeOnCancel(registration.charge_id, adminAccountId, settings.autoCreditOnAdminRemoval);
  }
  if (promoted) {
    const cls = await db.prepare('SELECT class_name FROM classes WHERE id = ?').get(classId);
    const rendered = await renderTemplate('class_waitlist_promoted', { className: cls.class_name, studentName: promoted.studentName });
    await notifications.notify(promoted.accountId, 'class_waitlist_promoted', {
      title: rendered.subject,
      body: rendered.body,
      linkUrl: '/parent/classes',
    });
  }
}

// Co-op Admin adding a student to a class (an approved Schedule Change
// Request - utils/scheduleChange.js). Same registration row, charge and
// waitlist rules as a parent's own registerForClass (the class's price/
// invoice settings, waitlisted when full), without the registration-
// window/eligibility gates - an admin approving it is the decision.
async function adminAddStudentToClass(classId, studentId, adminAccountId) {
  const cls = await db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  const student = await db.prepare('SELECT * FROM members WHERE id = ?').get(studentId);
  if (!cls || !student) return { ok: false, error: 'Class or student not found.' };
  if (await db.prepare('SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id = ?').get(classId, studentId)) {
    return { ok: true, status: 'confirmed', already: true };
  }
  const enrolledCount = Number((await db.prepare('SELECT COUNT(*) AS c FROM class_enrollments WHERE class_id = ?').get(classId)).c);
  const status = cls.capacity != null && enrolledCount >= cls.capacity ? 'waitlisted' : 'confirmed';
  await db.withTransaction(async (tx) => {
    const chargeId = status === 'confirmed' ? await chargeForConfirmedRegistration(tx, cls, student, adminAccountId) : null;
    const waitlistPosition =
      status === 'waitlisted' ? Number((await tx.prepare("SELECT COUNT(*) AS c FROM class_registrations WHERE class_id = ? AND status = 'waitlisted'").get(classId)).c) + 1 : null;
    await tx
      .prepare('INSERT INTO class_registrations (class_id, student_id, registered_by_account_id, status, waitlist_position, charge_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(classId, studentId, adminAccountId || null, status, waitlistPosition, chargeId);
    if (status === 'confirmed') await tx.prepare('INSERT INTO class_enrollments (class_id, student_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(classId, studentId);
  });
  return { ok: true, status };
}

// A real request: "[the class's own page] doesn't show who is on its wait
// list or in what order... Add a Wait List section to each class's Staff
// & Roster tab showing everyone in order, with buttons to move someone
// into the class or remove them." Waiting students, first in line first.
async function waitlistForClass(classId) {
  return db
    .prepare(
      `SELECT cr.id, cr.student_id AS "studentId", cr.waitlist_position AS "position", cr.created_at AS "createdAt",
              m.name AS "studentName", m.grade_level AS "gradeLevel", f.name AS "familyName"
       FROM class_registrations cr
       JOIN members m ON m.id = cr.student_id
       LEFT JOIN families f ON f.id = m.family_id
       WHERE cr.class_id = ? AND cr.status = 'waitlisted'
       ORDER BY cr.waitlist_position ASC, cr.id ASC`
    )
    .all(classId);
}

// An admin moving one wait-listed student into the class - whichever spot
// they're in, even when the class is full (an admin choosing to is the
// decision). Charged like any confirmed registration; everyone behind
// them moves up a spot; the family is told. The caller adds the class
// enrollment itself (setEnrollment, for its roster syncing).
// { ok: false, error } or { ok: true, studentId, studentName }
async function adminPromoteWaitlisted(registrationId, adminAccountId) {
  const reg = await db.prepare("SELECT * FROM class_registrations WHERE id = ? AND status = 'waitlisted'").get(registrationId);
  if (!reg) return { ok: false, error: 'That student is no longer on the wait list.' };
  const cls = await db.prepare('SELECT * FROM classes WHERE id = ?').get(reg.class_id);
  const student = await db.prepare('SELECT * FROM members WHERE id = ?').get(reg.student_id);
  if (!cls || !student) return { ok: false, error: 'Class or student not found.' };
  await db.withTransaction(async (tx) => {
    const chargeId = await chargeForConfirmedRegistration(tx, cls, student, reg.registered_by_account_id || adminAccountId);
    await tx.prepare("UPDATE class_registrations SET status = 'confirmed', waitlist_position = NULL, charge_id = ? WHERE id = ?").run(chargeId, reg.id);
    if (reg.waitlist_position != null) {
      await tx
        .prepare("UPDATE class_registrations SET waitlist_position = waitlist_position - 1 WHERE class_id = ? AND status = 'waitlisted' AND waitlist_position > ?")
        .run(reg.class_id, reg.waitlist_position);
    }
  });
  if (reg.registered_by_account_id) {
    const rendered = await renderTemplate('class_waitlist_promoted', { className: cls.class_name, studentName: student.name });
    await notifications.notify(reg.registered_by_account_id, 'class_waitlist_promoted', {
      title: rendered.subject,
      body: rendered.body,
      linkUrl: '/parent/classes',
    });
  }
  return { ok: true, studentId: student.id, studentName: student.name };
}

// A real request: "Registration log should show class time. All class
// registration logs." Adds classTimeLabel (e.g. "10:00 AM - 11:00 AM",
// the same time the Class Schedule shows) to each row with a classId -
// one lookup per class, not per row.
function compactTimeRange(label) {
  return String(label)
    .replace(/\s*([AaPp])\.?\s*[Mm]\.?/g, (m, ap) => ap.toLowerCase() + 'm')
    .replace(/\s*[-–]\s*/g, '-');
}

async function withClassTimes(rows) {
  const { timeRangeForClass } = require('./classSchedule');
  const labels = new Map();
  for (const r of rows) {
    if (r.classId == null || labels.has(r.classId)) continue;
    const cls = await db.prepare('SELECT * FROM classes WHERE id = ?').get(r.classId);
    labels.set(r.classId, cls ? await timeRangeForClass(cls) : '');
  }
  // The co-op's own time format, h:mmam/pm ("10:00am-11:00am").
  for (const r of rows) r.classTimeLabel = compactTimeRange(labels.get(r.classId) || '');
  return rows;
}

// A real request: "add a subapage called class registration log[,] setup
// the same way as I described the new event log[:] record every time a
// member registers for a class or cancels[,] organized by date and then
// by family." class_registrations is the same shape event_registrations
// turned out to be (see utils/events.js's own allEventRegistrationActions
// comment for the full story) - cancelRegistration/adminRemoveStudent
// FromClass above both UPDATE the SAME row's status/cancelled_at in
// place rather than inserting a new one, so a cancelled row's own
// created_at only ever reflects the ORIGINAL registration moment, never
// the later cancellation. Synthesized into up to two flat entries per
// row exactly like the event log does, for the same reason: a real
// register moment (created_at) and, only if it happened, a later cancel
// moment (cancelled_at) are two separate "a member did something"
// events this log needs to show on their own dates, not one row stuck
// at whichever timestamp happened to be written first. Co-op Admin's own
// pre-existing Logs page "Class Registration" tab (routes/admin-logs.js)
// has this exact same gap (reads a cancelled row's created_at as "the
// day the action happened," silently missing the cancel date itself) -
// left as-is rather than changed here, since nothing about it was asked
// for and it's a separate, already-shipped feature.
// semesterId (optional): only that semester's classes; with none, the
// current default semester (Semester Settings), else every unarchived one.
async function allClassRegistrationActions(semesterId) {
  const sem = semesterId || (await require('./kioskSettings').getActiveKioskSemesterId()) || null;
  const rows = await db
    .prepare(
      `SELECT c.id AS "classId", c.class_name AS "className", c.day AS "classDay",
              m.name AS "memberName", m.family_id AS "familyId", f.name AS "familyName",
              cr.status, cr.created_at AS "createdAt", cr.cancelled_at AS "cancelledAt",
              (SELECT MIN(substr(cr2.created_at, 1, 10)) FROM class_registrations cr2 WHERE cr2.student_id = cr.student_id) AS "firstDate"
       FROM class_registrations cr
       JOIN classes c ON c.id = cr.class_id
       JOIN members m ON m.id = cr.student_id
       LEFT JOIN families f ON f.id = m.family_id
       WHERE ${sem ? 'c.semester_id = ' + Number(sem) : '(c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM semesters arch WHERE arch.id = c.semester_id AND arch.archived_at IS NOT NULL))'}`
    )
    .all();

  const actions = [];
  for (const r of rows) {
    const date = r.createdAt.slice(0, 10);
    actions.push({
      classId: r.classId,
      memberName: r.memberName,
      familyId: r.familyId,
      familyName: r.familyName,
      className: r.className,
      classDayLabel: CLASS_DAY_LABELS_FULL[r.classDay] || r.classDay,
      actionLabel: r.status === 'waitlisted' ? 'Waitlisted' : 'Registered',
      date,
      dateLabel: formatDateLabel(date),
      timeLabel: easternStamp(r.createdAt).timeLabel,
      // A real request: "Show new next to members name if its the first
      // class they have signed up for so we know that its a new family."
      // Sign-ups from the day this member first signed up for any class
      // (several picked at once all count) - never on a Cancelled row.
      isNew: date === r.firstDate,
    });
    if (r.cancelledAt) {
      const cancelDate = r.cancelledAt.slice(0, 10);
      actions.push({
        classId: r.classId,
        memberName: r.memberName,
        familyId: r.familyId,
        familyName: r.familyName,
        className: r.className,
        classDayLabel: CLASS_DAY_LABELS_FULL[r.classDay] || r.classDay,
        actionLabel: 'Cancelled',
        date: cancelDate,
        dateLabel: formatDateLabel(cancelDate),
        timeLabel: easternStamp(r.cancelledAt).timeLabel,
      });
    }
  }

  await withClassTimes(actions);
  return actions.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      lastNameOf(a.memberName).localeCompare(lastNameOf(b.memberName), undefined, { sensitivity: 'base' }) ||
      a.memberName.localeCompare(b.memberName, undefined, { sensitivity: 'base' })
  );
}

// A real request: "Class Registration log should look like this" - a
// picture of one flat table (Student Name with a NEW pill, Class Name,
// Status, Registered On, a trash Action), a search box, and Total/
// Confirmed/Pending counts. One row per class_registrations entry (its
// current status - Cancelled rows stay listed), newest first, shared by
// Classes > Class Registration Log and Logs > Class Registration
// (views/partials/class-registration-log.ejs). search matches the
// student's or class's name; dateFilter is the day it was registered.
// Eastern (the co-op's own clock) date and time of a stored UTC
// 'YYYY-MM-DD HH:MM:SS' - e.g. { date: '2026-08-19', dateLabel: 'Aug 19,
// 2026', timeLabel: '9:47 PM' }.
const EASTERN_PARTS = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const EASTERN_ISO = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
function easternStamp(sqlTimestamp) {
  const d = new Date(String(sqlTimestamp).replace(' ', 'T') + 'Z');
  const parts = {};
  for (const p of EASTERN_PARTS.formatToParts(d)) parts[p.type] = p.value;
  const { dateLabel, timeLabel } = require('./dates').formatDateAndTime(sqlTimestamp);
  return { date: EASTERN_ISO.format(d), dateLabel, timeLabel };
}

// opts.semesterId: just that semester's registrations, archived or not
// (the archived semester's own View page); otherwise archived semesters'
// registrations are left out.
async function classRegistrationLogRows({ dateFilter = '', search = '' } = {}, opts = {}) {
  // A real request: "Make sure all features in co-op admin portal are
  // separated by semester and don't bleed through." With no class or
  // semester asked for, the log shows the current default semester.
  if (!opts.classId && opts.semesterId === undefined) {
    const current = await require('./kioskSettings').getActiveKioskSemesterId();
    if (current) opts = { ...opts, semesterId: current };
  }
  const rows = await db
    .prepare(
      `SELECT cr.id, cr.class_id AS "classId", cr.student_id AS "studentId", cr.status, cr.created_at AS "createdAt", cr.cancelled_at AS "cancelledAt",
              m.name AS "memberName", m.family_id AS "familyId", f.name AS "familyName", c.class_name AS "className", c.day AS "classDay",
              (SELECT MIN(cr2.created_at) FROM class_registrations cr2 WHERE cr2.student_id = cr.student_id) AS "firstAt"
       FROM class_registrations cr
       JOIN members m ON m.id = cr.student_id
       LEFT JOIN families f ON f.id = m.family_id
       JOIN classes c ON c.id = cr.class_id
       WHERE ${opts.classId ? 'c.id = ' + Number(opts.classId) : opts.semesterId ? 'c.semester_id = ' + Number(opts.semesterId) : `(c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM semesters arch WHERE arch.id = c.semester_id AND arch.archived_at IS NOT NULL))`}
       ORDER BY cr.created_at DESC, cr.id DESC`
    )
    .all();
  const needle = String(search || '').trim().toLowerCase();
  await withClassTimes(rows);
  return rows
    .map((r) => {
      const stamp = easternStamp(r.createdAt);
      return {
        id: r.id,
        classId: r.classId,
        studentId: r.studentId,
        memberName: r.memberName,
        familyId: r.familyId,
        familyName: r.familyName,
        className: r.className,
        classDayLabel: CLASS_DAY_LABELS_FULL[r.classDay] || r.classDay,
        classTimeLabel: r.classTimeLabel,
        status: r.status,
        statusLabel: r.status === 'waitlisted' ? 'Waitlisted' : r.status === 'cancelled' ? 'Cancelled' : 'Confirmed',
        createdAt: r.createdAt,
        date: stamp.date,
        registeredOnLabel: stamp.dateLabel,
        registeredAtLabel: stamp.timeLabel,
        cancelledAt: r.cancelledAt,
        cancelledOnLabel: r.cancelledAt ? easternStamp(r.cancelledAt).dateLabel : '',
        cancelledAtLabel: r.cancelledAt ? easternStamp(r.cancelledAt).timeLabel : '',
        // Every sign-up from the (Eastern) day this member first signed up.
        isNew: stamp.date === easternStamp(r.firstAt).date,
      };
    })
    .filter(
      (r) =>
        (!dateFilter || r.date === dateFilter) &&
        (!needle || r.memberName.toLowerCase().includes(needle) || r.className.toLowerCase().includes(needle) || (r.familyName || '').toLowerCase().includes(needle))
    );
}

// A real request: "Class registration log should also track teacher and
// assistant signups", then "Let's seperate the pages. One for student
// class registration log and a teacher/assistant registration log" -
// Classes > Teacher/Assistant Registration Log. utils/classStaffLog.js's
// rows (every signup and withdrawal, by the member or an admin), shaped
// like the student rows above so the same family grouping works. Same
// semester scoping as classRegistrationLogRows.
async function staffRegistrationLogRows({ dateFilter = '', search = '' } = {}, opts = {}) {
  if (!opts.classId && opts.semesterId === undefined) {
    const current = await require('./kioskSettings').getActiveKioskSemesterId();
    if (current) opts = { ...opts, semesterId: current };
  }
  const classWhere = opts.classId
    ? 'c.id = ' + Number(opts.classId)
    : opts.semesterId
      ? 'c.semester_id = ' + Number(opts.semesterId)
      : '(c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM semesters arch WHERE arch.id = c.semester_id AND arch.archived_at IS NOT NULL))';
  const needle = String(search || '').trim().toLowerCase();
  return (await staffSignupLogEntries(classWhere)).filter(
    (r) =>
      (!dateFilter || r.date === dateFilter) &&
      (!needle || r.memberName.toLowerCase().includes(needle) || r.className.toLowerCase().includes(needle) || (r.familyName || '').toLowerCase().includes(needle))
  );
}

function staffRegistrationLogCounts(rows) {
  return {
    total: rows.length,
    teachers: rows.filter((r) => r.role === 'teacher' && r.action === 'signed_up').length,
    assistants: rows.filter((r) => r.role === 'assistant' && r.action === 'signed_up').length,
    withdrew: rows.filter((r) => r.action === 'withdrew').length,
  };
}

async function staffSignupLogEntries(classWhere) {
  const rows = await db
    .prepare(
      `SELECT l.id, l.class_id AS "classId", l.member_id AS "memberId", l.role, l.action, l.source, l.created_at AS "createdAt",
              m.name AS "memberName", m.family_id AS "familyId", f.name AS "familyName", c.class_name AS "className", c.day AS "classDay"
       FROM class_staff_signup_log l
       JOIN members m ON m.id = l.member_id
       LEFT JOIN families f ON f.id = m.family_id
       JOIN classes c ON c.id = l.class_id
       WHERE ${classWhere}
       ORDER BY l.created_at DESC, l.id DESC`
    )
    .all();
  await withClassTimes(rows);
  return rows.map((r) => {
    const stamp = easternStamp(r.createdAt);
    const roleLabel = r.role === 'assistant' ? 'Assistant' : 'Teacher';
    const withdrew = r.action === 'withdrew';
    return {
      id: r.id,
      classId: r.classId,
      studentId: r.memberId,
      memberName: r.memberName,
      familyId: r.familyId,
      familyName: r.familyName,
      className: r.className,
      classDayLabel: CLASS_DAY_LABELS_FULL[r.classDay] || r.classDay,
      classTimeLabel: r.classTimeLabel,
      role: r.role,
      action: r.action,
      status: withdrew ? 'staff-withdrew' : `staff-${r.role}`,
      statusLabel: withdrew ? `${roleLabel} Withdrew` : roleLabel,
      // 'existing' rows (signed up before this log existed) carry no label -
      // "That marking doesn't need to be on the log chart".
      sourceLabel: r.source === 'admin' ? (withdrew ? 'Removed by admin' : 'Added by admin') : '',
      createdAt: r.createdAt,
      date: stamp.date,
      registeredOnLabel: stamp.dateLabel,
      registeredAtLabel: stamp.timeLabel,
    };
  });
}

// A real request: "It should still be organized by family, order is based
// on newest registration. Family dropdown shows their log based on date."
// rows arrive newest first, so each family's first row is its newest and
// families stay in newest-registration order; within a family, newest
// first. A member with no family is a family of one.
function groupClassRegistrationLogByFamily(rows) {
  const families = new Map();
  for (const r of rows) {
    const key = r.familyId != null ? `f${r.familyId}` : `m${r.studentId}`;
    if (!families.has(key)) {
      families.set(key, { key, familyName: r.familyName || r.memberName, latestOnLabel: r.registeredOnLabel, latestAtLabel: r.registeredAtLabel, rows: [] });
    }
    families.get(key).rows.push(r);
  }
  return Array.from(families.values()).map((f) => ({ ...f, hasNew: f.rows.some((r) => r.isNew), memberCount: new Set(f.rows.map((r) => r.studentId)).size }));
}

// A real request: "Class registration logs, for students and teachers.
// If there are two entries for a class, registered and withdraw they
// should be on the same row." One row per member per class (and role,
// for staff): the newest entry's status, with every registration and
// withdrawal listed oldest first in its date cell (row.events). rows
// arrive newest first and keep that order.
function combineClassLogRows(rows) {
  const byKey = new Map();
  const out = [];
  for (const r of rows) {
    const key = `${r.studentId}:${r.classId}:${r.role || ''}`;
    let combined = byKey.get(key);
    if (!combined) {
      combined = { ...r, events: [] };
      byKey.set(key, combined);
      out.push(combined);
    }
    if (r.action) {
      combined.events.push({ at: r.createdAt, label: r.action === 'withdrew' ? 'Withdrew' : 'Signed up', onLabel: r.registeredOnLabel, atLabel: r.registeredAtLabel, withdrew: r.action === 'withdrew' });
    } else {
      combined.events.push({ at: r.createdAt, label: 'Registered', onLabel: r.registeredOnLabel, atLabel: r.registeredAtLabel, withdrew: false });
      if (r.status === 'cancelled' && r.cancelledOnLabel) combined.events.push({ at: r.cancelledAt || r.createdAt, label: 'Withdrew', onLabel: r.cancelledOnLabel, atLabel: r.cancelledAtLabel, withdrew: true });
    }
  }
  // Same-second entries: a withdrawal always comes after the sign-up.
  for (const c of out) c.events.sort((a, b) => String(a.at).localeCompare(String(b.at)) || Number(a.withdrew) - Number(b.withdrew));
  return out;
}

function classRegistrationLogCounts(rows) {
  return {
    total: rows.length,
    confirmed: rows.filter((r) => r.status === 'confirmed').length,
    waitlisted: rows.filter((r) => r.status === 'waitlisted').length,
    cancelled: rows.filter((r) => r.status === 'cancelled').length,
  };
}

const CLASS_REGISTRATION_LOG_EXPORT_HEADER = ['Date', 'Time', 'Family', 'Name', 'New', 'Class', 'Day', 'Class Time', 'Action'];

function buildClassRegistrationLogExportCsvLines(actions) {
  return [
    toCsvRow(CLASS_REGISTRATION_LOG_EXPORT_HEADER),
    ...actions.map((a) => toCsvRow([a.dateLabel, a.timeLabel || '', a.familyName || '', a.memberName, a.isNew ? 'New' : '', a.className, a.classDayLabel, a.classTimeLabel || '', a.actionLabel])),
  ];
}

module.exports = {
  withClassTimes,
  staffSignupLimit,
  clubSignupLimit,
  easternStamp,
  classRegistrationLogRows,
  classRegistrationLogCounts,
  staffRegistrationLogRows,
  staffRegistrationLogCounts,
  groupClassRegistrationLogByFamily,
  combineClassLogRows,
  classInSameTimeColumn,
  registerForClass,
  unregisterFromClass,
  adminRemoveStudentFromClass,
  adminAddStudentToClass,
  waitlistForClass,
  adminPromoteWaitlisted,
  joinClassAsStaff,
  leaveClassAsStaff,
  staffCountsForClass,
  allClassRegistrationActions,
  buildClassRegistrationLogExportCsvLines,
};
