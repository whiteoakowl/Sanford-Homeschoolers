// A real request: "Customize the public homepage. Using the information
// in this photo... Link for more class information. Link for more group
// community information (activities and events). Contact button and
// page. Co-op classes are only on Wednesdays 9am-2pm."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDbPath = path.join(os.tmpdir(), `site-starter-test-db-${process.pid}.db`);
process.env.DB_PATH = testDbPath;
process.env.UPLOADS_DIR = path.join(os.tmpdir(), `site-starter-test-uploads-${process.pid}`);
process.env.SESSION_SECRET = 'test-secret-not-for-real-use';

const request = require('supertest');
const app = require('../server');
const db = require('../db');
const site = require('../utils/siteBuilder');
const emailProvider = require('../utils/emailProvider');
const smsProvider = require('../utils/smsProvider');

// Public contact messages email info@ (replying to the visitor) and never text anyone.
const sentEmails = [];
const sentTexts = [];
const realEmailSend = emailProvider.send;
const realSmsSend = smsProvider.send;
emailProvider.send = async (to, subject, body, opts = {}) => {
  sentEmails.push({ to, subject, body, replyTo: opts.replyTo });
  return { status: 'sent', detail: null };
};
smsProvider.send = async (to, body) => {
  sentTexts.push({ to, body });
  return { status: 'sent', detail: null };
};
test.after(() => {
  emailProvider.send = realEmailSend;
  smsProvider.send = realSmsSend;
});

test.before(() => app.ready);
test.after(() => fs.rmSync(testDbPath, { force: true }));
const csrfOf = (html) => /name="csrf-token" content="([^"]*)"/.exec(html)[1];

test('Main Admin loads the Sanford Homeschoolers pages into the draft; once published the site shows them and the contact form works', async () => {
  const admin = request.agent(app);
  await admin.post('/login').type('form').send({ email: 'mainadmin@coop.local', password: 'changeme123' });
  const dash = await admin.get('/main-admin/website');
  assert.match(dash.text, /Load the Sanford Homeschoolers Pages/);
  await admin.post('/main-admin/website/load-starter').type('form').send({ _csrf: csrfOf(dash.text) });

  let live = await request(app).get('/');
  assert.doesNotMatch(live.text, /150 families strong/, 'nothing goes live before Publish');
  await site.publish(null, 'test');

  live = await request(app).get('/');
  for (const s of [/Welcome to Sanford Homeschoolers!/, /We are a 501\(c\)\(3\) nonprofit, secular and inclusive organization, established in 2019, and located in Sanford, North Carolina\. Sanford Homeschooler’s mission is to facilitate/, /Wednesdays (·|&middot;) 9:00 am (–|&ndash;) 2:00 pm/, /Field Trips/, /Park Days/, /Holiday Parties/, /High School Diplomas/, /Custom Transcripts/, /Reading Challenges/, /Rewards/, /Student Portal/, /Weekly Planner/, /Annual Planner for Curriculum/, /Attendance Tracking/, /Kids(’|&#39;|')? Portfolios/, /href="\/classes"/, /href="\/community"/, /href="\/contact"/]) {
    assert.match(live.text, s, String(s));
  }
  assert.doesNotMatch(live.text, /Monday/, 'co-op classes are only on Wednesdays');
  for (const f of [/No Drop-Off/, /Clubs for Moms/, /Neurodivergent Welcome/, /2-4 Classes, Your Choice/, /Fall Semester/, /Spring Semester/, /10-12 Week Semesters/, /Parent-Led Volunteers/]) {
    assert.match(live.text, f, String(f));
  }
  const classesPage = (await request(app).get('/classes')).text;
  assert.match(classesPage, /Every Wednesday/);
  // The home page cards list feature names only; the details are here.
  for (const f of [/August - November/, /February - April/]) assert.match(classesPage, f, String(f));
  assert.match((await request(app).get('/community')).text, /Teen Hangouts/);
  // A real request: "Pricing page. $20 annual group membership and
  // features. Co-op $45/semester + additional class fees. Settings on
  // main admin settings to change pricing information."
  let pricing = await request(app).get('/pricing');
  assert.match(pricing.text, /Group Membership/);
  assert.match(pricing.text, /\$20<\/span> <span class="wx-price-period">per year/);
  assert.match(pricing.text, /\$45<\/span> <span class="wx-price-period">per semester/);
  assert.match(pricing.text, /Step 1 · Main membership/);
  assert.match(pricing.text, /Step 2 · Optional add-on/);
  assert.match(pricing.text, /in addition to group membership, plus each class fee/);
  assert.match(pricing.text, /Custom transcripts &amp; high school diplomas/);
  assert.match(live.text, /href="\/pricing"/);
  const hub = await admin.get('/main-admin/settings');
  assert.match(hub.text, /href="\/main-admin\/settings\/pricing"/);
  const form = await admin.get('/main-admin/settings/pricing');
  assert.match(form.text, /name="membershipPrice" value="20"/);
  await admin.post('/main-admin/settings/pricing').type('form').send({
    _csrf: csrfOf(form.text), membershipTitle: 'Group Membership', membershipPrice: '25', membershipPeriod: 'per year', membershipNote: 'per family', membershipFeatures: 'Field trips\nPark days',
    coopTitle: 'Co-op Classes', coopPrice: '50', coopPeriod: 'per semester', coopNote: '+ additional class fees', coopFeatures: 'Wednesdays, 9am - 2pm', footnote: 'Optional!',
  });
  pricing = await request(app).get('/pricing');
  assert.match(pricing.text, /\$25<\/span>/, 'a pricing change is live right away');
  assert.match(pricing.text, /\$50<\/span>/);
  assert.match(pricing.text, /Park days/);
  assert.doesNotMatch(pricing.text, /Rewards &amp; reading challenges/);
  // Family Hub page - a later real request: "features are listed twice.
  // The join section should be at the bottom of the page."
  const hubPage = (await request(app).get("/family-hub")).text;
  assert.match(hubPage, /Family School Management/);
  assert.match(hubPage, /How it works/);
  assert.ok(hubPage.indexOf("Ready to bring your homeschool together?") > hubPage.indexOf("How it works"), "Join is after How it works");
  assert.doesNotMatch(hubPage, /Your Family(&#39;|')s Homeschool Hub/, "no second feature list");
  assert.match(live.text, /href="\/family-hub"/);
  // Signed out: Become a Member + a small Log in link; signed in: My Portals.
  assert.match(live.text, /<a class="wx-btn wx-join-btn" href="\/register"><span class="wx-join-long">Become a Member<\/span>/);
  assert.match(live.text, /<a class="wx-login-link" href="\/login">Log in<\/a>/);
  assert.match((await admin.get('/')).text, /href="\/portal">My Portals</);
  const contact = await request(app).get('/contact');
  assert.match(contact.text, /action="\/contact\/send"/);

  // A visitor sends a message; it lands in Main Admin and notifies admins.
  const sent = await request(app).post('/contact/send').type('form').send({ _fg: '5000' }).send({ back: '/contact', name: 'Casey Visitor', email: 'casey@example.com', phone: '555-0100', topic: 'Co-op Classes', message: 'Do you have room for a 7 year old?' });
  assert.equal(sent.status, 303);
  assert.equal(sent.headers.location, '/contact?sent=1#contact-form');
  assert.match((await request(app).get('/contact?sent=1')).text, /Your message was sent/);
  const bot = await request(app).post('/contact/send').type('form').send({ _fg: '5000' }).send({ back: '/contact', name: 'Bot', email: 'bot@example.com', message: 'spam', website: 'http://spam' });
  assert.equal(bot.status, 303);
  const rows = await db.prepare("SELECT * FROM support_requests WHERE request_type = 'contact'").all();
  assert.equal(rows.length, 1, 'the honeypot drops bot messages');
  assert.equal(rows[0].contact_email, 'casey@example.com');
  const log = await admin.get('/main-admin/support/contact');
  assert.match(log.text, /Casey Visitor/);
  assert.match(log.text, /Do you have room for a 7 year old\?/);
  assert.match(log.text, /Co-op Classes/);
  const contactEmails = sentEmails.filter((m) => m.to === 'info@sanfordhomeschoolers.com');
  assert.equal(contactEmails.length, 1, 'one email to info@ (none for the bot)');
  assert.match(contactEmails[0].subject, /Co-op Classes - Casey Visitor/);
  assert.match(contactEmails[0].body, /casey@example\.com/);
  assert.match(contactEmails[0].body, /555-0100/);
  assert.match(contactEmails[0].body, /Do you have room for a 7 year old\?/);
  assert.equal(contactEmails[0].replyTo, 'casey@example.com');
  assert.equal(sentTexts.length, 0, 'contact messages never send a text');
  const n = await db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE type_key = 'website_contact_message'").get();
  assert.equal(Number(n.c), 0, 'no admin notifications (and so no texts) for contact messages');
});
