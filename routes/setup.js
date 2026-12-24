const express = require('express');
const router = express.Router();
const { CLASS_DAY_LABELS_FULL: DAY_LABELS, isValidClassDay, listKioskClassDays } = require('../utils/classSchedule');
const { closestUpcomingDate, formatDateLabel } = require('../utils/dates');
const { teamsForDay, membersForTeam, datesForDay, assignmentCardsForDate } = require('../utils/setup');

// A real request: the kiosk homepage's Setup/Cleanup button used to jump
// straight to a single auto-picked day - now it shows a choice of every
// day activated on Settings > Day Settings (not just a hardcoded Monday/
// Wednesday pair - a real request: "Full 7 day expansion..."), same "pick
// a day" step Class Check-In's own kiosk flow already uses, and lands on
// that day's team list (below) after.
//
// A later real request: "Quicklinks have been created for member to
// quickly view setup/cleanup team ... When they go to these quick links
// they should be stand alone pages not connected to the kiosk. Member
// should not be able to access the kiosk by going to these pages." See
// routes/volunteers.js's own identical isFromKiosk comment - same bare
// URL serves both the Kiosk home screen's own link AND a direct Quick
// Link/QR code visit, with no way to tell them apart before this. A
// fromKiosk flag - true only when kiosk-home.ejs's own links tag the
// request with ?kiosk=1 - now gates every path back to /kiosk.
function isFromKiosk(req) {
  return req.query.kiosk === '1';
}

router.get('/setup', async (req, res) => {
  const days = (await listKioskClassDays()).map((d) => ({ value: d, label: DAY_LABELS[d] }));
  const fromKiosk = isFromKiosk(req);
  res.render('kiosk-day-picker', {
    title: 'Setup/Cleanup Teams',
    heading: 'Setup/Cleanup Teams',
    basePath: '/setup',
    icon: 'icon-broom',
    days,
    fromKiosk,
  });
});

// Public, no-login kiosk-style view: a real request - "setup/cleanup team
// kiosk view. change it to where members only see their team list, leave
// off the assignments" - back to the standing Teams roster (who's on
// which team) this route showed before it was changed to the per-team,
// per-member Task 1/Task 2 assignment pick cards (partials/setup-
// assignment-cards.ejs, still used by the admin Setup/Cleanup
// Assignments tab). A later request brought each member's own task(s)
// back as plain text under their name (see below) - still no admin
// controls here.
router.get('/setup/:day', async (req, res) => {
  const day = req.params.day;
  if (!isValidClassDay(day)) return res.status(404).render('404', { title: 'Not Found' });
  const fromKiosk = isFromKiosk(req);

  // A real request: "should show the next upcoming date like floater
  // assignments do" - same closestUpcomingDate/formatDateLabel pairing
  // routes/volunteers.js already uses for its own public kiosk view, just
  // shown as a subheading here since teams (unlike the floater chart)
  // aren't themselves date-scoped.
  const date = closestUpcomingDate(await datesForDay(day));
  // A later real request: "For the setup/cleanup assignments shown to the
  // members include the task they are assigned to. If they are not
  // assigned to a task it should say please see your team leader." Each
  // member's task(s) for that upcoming date, from the admin Setup/Cleanup
  // Assignments page (up to three per member).
  const tasksByTeamMember = new Map();
  for (const card of date ? await assignmentCardsForDate(day, date) : []) {
    for (const m of card.members) {
      const tasks = [
        [m.taskNumber, m.taskDescription],
        [m.taskNumber2, m.taskDescription2],
        [m.taskNumber3, m.taskDescription3],
      ]
        .filter(([number, description]) => number != null || description)
        .map(([number, description]) => ({ number, description: description || '' }));
      tasksByTeamMember.set(`${card.id}:${m.id}`, tasks);
    }
  }
  const teams = await Promise.all(
    (await teamsForDay(day)).map(async (t) => ({
      ...t,
      members: (await membersForTeam(t.id)).map((m) => ({ ...m, tasks: tasksByTeamMember.get(`${t.id}:${m.id}`) || [] })),
    }))
  );

  res.render('setup-public', {
    title: `${DAY_LABELS[day]} Setup/Cleanup Teams`,
    dayLabel: DAY_LABELS[day],
    dateLabel: date ? formatDateLabel(date) : null,
    teams,
    fromKiosk,
  });
});

module.exports = router;
