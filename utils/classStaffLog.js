// A real request: "Class registration log should also track teacher and
// assistant signups" - one row per teacher/assistant signup or withdrawal
// (supabase/migrations/20261231790000_class_staff_signup_log.sql). A
// logging failure never blocks the signup itself.
const db = require('../db');

async function logStaffSignup(classId, memberId, role, action, source = 'self') {
  try {
    await db
      .prepare('INSERT INTO class_staff_signup_log (class_id, member_id, role, action, source) VALUES (?, ?, ?, ?, ?)')
      .run(classId, memberId, role === 'assistant' ? 'assistant' : 'teacher', action === 'withdrew' ? 'withdrew' : 'signed_up', source === 'admin' ? 'admin' : 'self');
  } catch (err) {
    console.error('Staff signup log failed:', err.message);
  }
}

module.exports = { logStaffSignup };
