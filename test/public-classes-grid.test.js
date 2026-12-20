// A real request: "Co-op class schedule view on public homepage should be
// schedule grid not a list. Non-members can click on the classes and read
// the dates, time, price, supply list and description."
const test = require('node:test');
const assert = require('node:assert/strict');
const SiteRender = require('../public/js/site-render');

test('the public Classes widget draws the portal-style Room x Hour grid per day with a details popover per class', () => {
  const classes = [
    { id: 1, className: 'Art Explorers', day: 'monday', dayLabel: 'Monday', hourPosition: 1, periodLabel: 'Hour 1', periodTime: '9:30am - 10:30am', timeText: '9:30am - 10:30am', startDateLabel: '1-11-2027', endDateLabel: '4-26-2027', priceLabel: '$25.00 per student', supplyList: 'Sketchbook', descriptionHtml: '<p>Hands-on art.</p>', color: '#e58a45', capacity: 10, spotsLeft: 3, waitlistCount: 0, spotsLabel: '3 of 10 open', waitlistLabel: 'None' },
    { id: 2, className: 'Choir', day: 'wednesday', dayLabel: 'Wednesday', hourPosition: 2, periodLabel: 'Hour 2', capacity: 8, spotsLeft: 0, waitlistCount: 2, spotsLabel: 'Full (8 spots)', waitlistLabel: '2 waiting' },
  ];
  const classGrids = [
    { day: 'monday', title: 'Monday', hours: [{ position: 1, label: 'Hour 1' }, { position: 2, label: 'Hour 2' }], rows: [{ room: 'Room 5', cells: [{ span: 2, classIds: [1] }] }] },
    { day: 'wednesday', title: 'Wednesday', hours: [{ position: 1, label: 'Hour 1' }, { position: 2, label: 'Hour 2' }], rows: [{ room: 'Gym', cells: [{ span: 1, classIds: [] }, { span: 1, classIds: [2] }] }] },
  ];
  const html = SiteRender.renderInner({ id: 'c1', type: 'classes', props: {} }, { data: { classes, classGrids }, editor: false });
  assert.match(html, /<table class="wx-class-grid"><thead><tr><th class="wx-cg-room">Room<\/th><th>Hour 1<\/th><th>Hour 2<\/th><\/tr>/);
  assert.match(html, /<th scope="row" class="wx-cg-room">Room 5<\/th><td colspan="2" class="wx-cg-cell">/, 'a class spans the hours it runs, like the portal grid');
  assert.match(html, /wx-class-day-title">Monday</);
  assert.match(html, /wx-class-day-title">Wednesday</);
  assert.match(html, /<button type="button" class="wx-class-card" popovertarget="wxc-c1-1"/);
  // A later request: "At the bottom of each class on public view in red it
  // should say, to register for this class you must be signed in as a member".
  const card1 = html.slice(html.indexOf('popovertarget="wxc-c1-1"'), html.indexOf('</button>', html.indexOf('popovertarget="wxc-c1-1"')));
  assert.match(card1, /<p class="wx-cc-line wx-class-member-note">To register for this class you must be signed in as a member\.<\/p>$/);
  // "Class card on the schedule grid shouldn't show the class time" - only the popup does.
  assert.doesNotMatch(card1, /9:30am/);
  const pop = html.slice(html.indexOf('id="wxc-c1-1" popover'));
  assert.match(pop, /9:30am - 10:30am/);
  assert.match(pop, /1\u201111\u20112027 to 4\u201126\u20112027/);
  assert.match(pop, /\$25\.00 per student/);
  assert.match(pop, /Supply List<\/h4><p class="wx-class-supplies">Sketchbook/);
  assert.match(pop, /<p>Hands-on art\.<\/p>/);
  assert.doesNotMatch(html, /wx-card-list/, 'no longer a list');
  // A later request: "include how many spots are available and waitlist numbers".
  assert.match(html, /wx-class-seats is-open">3 spots left</);
  assert.match(html, /wx-class-seats is-full">Full - 2 on wait list</);
  assert.match(pop, /<p class="wx-class-member-note">To register for this class you must be signed in as a member\.<\/p>/);
  assert.match(pop, /Spots Available<\/dt><dd>3 of 10 open/);
  assert.match(html.slice(html.indexOf('id="wxc-c1-2" popover')), /Wait List<\/dt><dd>2 waiting/);
});
