// A real request: "Co-op class schedule view on public homepage should be
// schedule grid not a list. Non-members can click on the classes and read
// the dates, time, price, supply list and description."
const test = require('node:test');
const assert = require('node:assert/strict');
const SiteRender = require('../public/js/site-render');

test('the public Classes widget draws a schedule grid per day with a details popover per class', () => {
  const classes = [
    { id: 1, className: 'Art Explorers', day: 'monday', dayLabel: 'Monday', hourPosition: 1, periodLabel: 'Hour 1', periodTime: '9:30am - 10:30am', timeText: '9:30am - 10:30am', startDateLabel: '1-11-2027', endDateLabel: '4-26-2027', priceLabel: '$25.00 per student', supplyList: 'Sketchbook', descriptionHtml: '<p>Hands-on art.</p>', color: '#e58a45', capacity: 10, spotsLeft: 3, waitlistCount: 0, spotsLabel: '3 of 10 open', waitlistLabel: 'None' },
    { id: 2, className: 'Choir', day: 'wednesday', dayLabel: 'Wednesday', hourPosition: 2, periodLabel: 'Hour 2', capacity: 8, spotsLeft: 0, waitlistCount: 2, spotsLabel: 'Full (8 spots)', waitlistLabel: '2 waiting' },
  ];
  const html = SiteRender.renderInner({ id: 'c1', type: 'classes', props: {} }, { data: { classes }, editor: false });
  assert.match(html, /<table class="wx-class-grid">/);
  assert.match(html, /wx-class-day-title">Monday</);
  assert.match(html, /wx-class-day-title">Wednesday</);
  assert.match(html, /<button type="button" class="wx-class-tile" popovertarget="wxc-c1-1"/);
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
  assert.match(pop, /Spots Available<\/dt><dd>3 of 10 open/);
  assert.match(html.slice(html.indexOf('id="wxc-c1-2" popover')), /Wait List<\/dt><dd>2 waiting/);
});
