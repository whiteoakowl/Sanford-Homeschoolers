// Runs once a day (netlify.toml [functions."coop-enrollment-fees"]):
// invoices every family with a student newly signed up for a class in a
// semester whose Co-op Enrollment Fee is turned on, and re-checks
// whether unpaid past-due fees should park their family - see
// utils/coopEnrollmentFees.js. Boots the app the same way app.js does
// so the database is connected and migrated first.
const app = require('../../server');
const fees = require('../../utils/coopEnrollmentFees');
const { familyNotifier } = require('../../routes/admin-coop-accounting');

module.exports.handler = async () => {
  try {
    await app.ready;
    const result = await fees.runAll({ notify: familyNotifier(null) });
    // Also daily: section grade/age rules (ages change on birthdays) and
    // section Co-op Teacher Portal access - see utils/sections.js.
    const sections = require('../../utils/sections');
    await sections.applySectionGradeAgeRules();
    await sections.syncSectionTeacherAccess();
    console.log('coop-enrollment-fees run:', JSON.stringify(result));
    return { statusCode: 200, body: JSON.stringify(result) };
  } catch (err) {
    console.error('coop-enrollment-fees run failed:', err.message);
    return { statusCode: 500, body: err.message };
  }
};
