require('dotenv').config();
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const { logError } = require('./utils/logger');

// True only for a real `node server.js` run (the normal local/LAN install
// - see the require.main === module block near the bottom of this file);
// false when this module is `require()`d by something else instead -
// every test/routes-*.test.js file, and netlify/functions/app.js for the
// Netlify deployment. That distinction matters a lot for the two process
// event handlers and bootReady's own catch below: process.exit() is the
// right call for a real standalone server process (fail fast rather than
// limp along in an unknown state), but it's actively harmful inside a
// Netlify Function - Netlify reuses warm containers across requests, so
// exiting the process there kills the *whole container*, not just the
// one request that happened to trigger the error, showing up to a real
// user as an opaque "Runtime exited with error: exit status 1" with none
// of the actual error detail Netlify's own function logs would otherwise
// show. Confirmed against a real deploy: an error in one route (the
// public floater-assignment chart) took down the *next*, completely
// unrelated request (the admin login page) the same way.
const IS_MAIN_PROCESS = require.main === module;

// Belt-and-suspenders for anything that escapes Express's own error
// handling entirely - a throw or rejection outside a request (a timer
// callback, something at startup). Node already terminates the process
// for both of these by default (and has since Node 15 for unhandled
// rejections) - continuing to run after either is explicitly against
// Node's own guidance for a real long-running server, since the process
// may now be in an unknown state; that guidance doesn't apply the same
// way inside a Netlify Function (see IS_MAIN_PROCESS above), where each
// invocation is already a fresh, isolated call and forcibly exiting only
// makes the failure harder to diagnose. The logging (console.error +
// logError) always happens either way.
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  logError('uncaughtException', err);
  if (IS_MAIN_PROCESS) process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
  logError('unhandledRejection', reason instanceof Error ? reason : new Error(String(reason)));
  if (IS_MAIN_PROCESS) process.exit(1);
});

const db = require('./db'); // constructs the db handle; db.ready resolves once schema + first-boot seeding are done (see db/index.js)

// Each active day's Parent/Student rosters are normally created lazily
// the first time a class enrolls/staffs someone that day - ensure they
// all exist up front so they're visible on Attendance immediately, even
// before any classes are set up. syncDayMemberRosters then backfills
// every active day's roster membership AND member_schedules (the derived
// Schedule Card / profile Class Schedule data) from current enrollment/
// staffing, so existing classes are reflected everywhere on every boot,
// not just after their next edit. A real bug found auditing for leftover
// 2-day-only code: this used to hardcode ['monday', 'wednesday'], so a
// newly-activated 3rd+ day never got this boot-time backfill - only
// Monday/Wednesday's own roster membership/member_schedules stayed in
// sync across a restart without someone manually clicking Resync.
const { ensureDayRoster, syncDayMemberRosters, listActiveClassDays, loadHourColumnCount, cleanupClassesOfRemovedSemesterDays } = require('./utils/classSchedule');
async function bootRosters() {
  // One time only: classes left behind by a day removed from a semester
  // before removing a day removed its classes (e.g. Spring Monday).
  const removed = await cleanupClassesOfRemovedSemesterDays();
  if (removed) console.log(`Removed ${removed} class(es) left on days no longer in their semester.`);
  // One time only: the membership fee invoice for families approved in
  // the week before approving started billing it.
  const feeInvoices = await require('./utils/membershipApprovals').backfillRecentMembershipFeeInvoices();
  if (feeInvoices) console.log(`Added ${feeInvoices} membership fee invoice(s) for recently approved families.`);
  // One time only: "3 days free trial!" scrolling across the top of the
  // public website (Site Design > Header > Announcement bar).
  if (await require('./utils/membershipHandbook').applyPaymentDueWordingOnce()) console.log('Membership payment now due 3 days after approval.');
  { const n = await require('./utils/booklets').addStarterBookletsOnce(); if (n) console.log(`Added ${n} starter booklets to Flyers/Booklets.`); }
  if (await require('./utils/siteBuilder').addFreeTrialBannerOnce()) console.log('Added the "3 days free trial!" banner to the public website.');
  if (await require('./utils/siteBuilder').addJoinAnytimeBannerOnce()) console.log('Added "Families are welcome to join anytime of the year!" to the blue top banner.');
  for (const day of await listActiveClassDays()) {
    for (const role of ['parent', 'student']) await ensureDayRoster(day, role);
    await syncDayMemberRosters(day);
  }
  // Restores a previously-saved "+ Add Column" count (a real request) -
  // HOUR_POSITIONS is a plain shared array every other module destructures
  // at require time, so this has to grow it before any route below can
  // possibly run.
  await loadHourColumnCount();
}

// `require('./server')` can no longer hand back a fully-bootstrapped `app`
// synchronously the way it could when the db underneath was still
// synchronous SQLite - db.ready and the roster seeding above are both
// necessarily async now. app.ready (set near the bottom of this file,
// once every route/middleware below is registered) is that same
// guarantee, just explicit instead of implicit: every test/routes-*.test.js
// file now does `await app.ready` right after requiring this module and
// before its own setup queries or first request, instead of relying on
// require() itself having already blocked until boot finished. See
// MIGRATION.md for the full story on why this changed.
const bootReady = db.ready.then(() => bootRosters());
bootReady.catch((err) => {
  console.error('Server failed to boot:', err);
  if (IS_MAIN_PROCESS) process.exit(1);
});

const kioskRouter = require('./routes/kiosk');
const checkoutRouter = require('./routes/checkout');
const kioskClassCheckinRouter = require('./routes/kiosk-class-checkin');
const absenceRouter = require('./routes/absence');
const nameTagRouter = require('./routes/name-tag');
const adminRouter = require('./routes/admin');
const adminRostersRouter = require('./routes/admin-rosters');
const adminLogsRouter = require('./routes/admin-logs');
const adminDocumentsRouter = require('./routes/admin-documents');
// Public, unauthenticated document pages (share link) - see that file's
// own header comment for why this is a separate router from admin-
// documents.js's requireFullAdmin-gated management routes.
const documentsRouter = require('./routes/documents');
const adminLibraryRouter = require('./routes/admin-library');
const adminDesignRouter = require('./routes/admin-design');
const adminMiscBadgesRouter = require('./routes/admin-misc-badges');
const adminMembersRouter = require('./routes/admin-members');
const adminAnnouncementsRouter = require('./routes/admin-announcements');
const adminSearchRouter = require('./routes/admin-search');
const adminVolunteersRouter = require('./routes/admin-volunteers');
const adminSubstitutesRouter = require('./routes/admin-substitutes');
const adminTeachersRouter = require('./routes/admin-teachers');
const volunteersRouter = require('./routes/volunteers');
const adminSetupRouter = require('./routes/admin-setup');
const setupRouter = require('./routes/setup');
const adminNameTagRouter = require('./routes/admin-name-tag');
const adminScheduleRouter = require('./routes/admin-schedule');
const adminClassScheduleRouter = require('./routes/admin-class-schedule');
const adminLessonPlansRouter = require('./routes/admin-lesson-plans');
const { pendingApprovalCount: pendingLessonApprovalCount } = require('./utils/academics');
const adminOrientationRouter = require('./routes/admin-orientation');
const contactAdminsRouter = require('./routes/contact-admins');
const membershipRouter = require('./routes/membership');
const trainingRouter = require('./routes/training');
const adminTrainingRouter = require('./routes/admin-training');
const publicSiteRouter = require('./routes/public-site');
const portalAuthRouter = require('./routes/portal-auth');
const parentPortalRouter = require('./routes/parent-portal');
const parentFamilySchoolRouter = require('./routes/parent-family-school');
const familySchoolFilesRouter = require('./routes/family-school-files');
const mainAdminRouter = require('./routes/main-admin');
const mainAdminFamilySchoolRouter = require('./routes/main-admin-family-school');
// Member/family roster management, natively inside Main Admin - a sibling
// router (not an edit to routes/main-admin.js itself) for the same reason
// as every Community & Commerce admin panel below: reuses the existing
// member data-layer (utils/members.js) rather than the legacy Co-op Admin
// Portal's own /admin/members, which stays untouched on its own session.
const mainAdminMembersRouter = require('./routes/main-admin-members');
// Compose/send an announcement, shown on the recipient's portal home page
// - same sibling-router shape as mainAdminMembersRouter above.
const mainAdminAnnouncementsRouter = require('./routes/main-admin-announcements');
// Curated resource links shown on member portals (currently just Student
// Portal) - same sibling-router shape as mainAdminAnnouncementsRouter.
const mainAdminResourceLinksRouter = require('./routes/main-admin-resource-links');
// Main Admin's own Documents upload/management page - same sibling-router
// shape, shares the `documents` table/bucket with Co-op Admin's own
// routes/admin-documents.js.
const mainAdminDocumentsRouter = require('./routes/main-admin-documents');
// Babysitter Directory approval queue - same sibling-router shape.
const mainAdminBabysittersRouter = require('./routes/main-admin-babysitters');
// Committees, Sign-Up Lists, and Volunteer Lists - same sibling-router shape.
const mainAdminVolunteersRouter = require('./routes/main-admin-volunteers');
// Member-facing Committees browsing/signup - same sibling-router shape as
// routes/events.js (mounted at /events).
const committeesRouter = require('./routes/committees');
// Standalone /signup-lists/:id and /volunteer-lists/:id pages - see that
// file's own header comment.
const signupVolunteerListsRouter = require('./routes/signup-volunteer-lists');
// Named groups of members (independent of Family) that Events/Classes can
// optionally restrict registration to - same sibling-router shape.
const mainAdminSectionsRouter = require('./routes/main-admin-sections');
// Same full Design/Print hub as Co-op Admin's own /admin/design (name
// tags, schedule cards, setup/cleanup + custom badges, combined/duplex
// printing, Avery labels, QR codes, library barcodes, the Requests
// queue) - see routes/main-admin-name-tags.js's own comment for the one
// deliberate scope cut (Print Schedules/Print Logs links, which point to
// pages that don't exist under Main Admin's own namespace at all).
const mainAdminNameTagsRouter = require('./routes/main-admin-name-tags');
// Same Training & Learning module as Co-op Admin's own /admin/training
// (utils/training.js, shared tables - see routes/main-admin-training.js's
// own comment), mirrored into Main Admin. Mounted at '/main-admin' (not
// '/main-admin/training') since its own routes are already prefixed with
// '/training/...', the exact same shape as adminTrainingRouter's mount
// below.
const mainAdminTrainingRouter = require('./routes/main-admin-training');
// Community & Commerce track (Track B, TEAM_B_HANDOFF.md) - member/
// public-facing Events at /events, admin Events management folded into
// the Main Admin Portal's own URL namespace at /main-admin/events (a
// sibling router, not an edit to routes/main-admin.js itself, which is
// on Track A's hard-boundary list).
const eventsRouter = require('./routes/events');
const adminEventsRouter = require('./routes/admin-events');
// Wix-style site editor (dashboard + full-screen editor + its JSON API)
// - sibling router at /main-admin/website, same shape as adminEventsRouter
// above. See utils/siteBuilder.js.
const adminWebsiteRouter = require('./routes/admin-website');
// Item 4: Business Directory at /directory, Classifieds at /classifieds,
// same sibling-router shape as Events above.
const directoryRouter = require('./routes/directory');
const adminDirectoryRouter = require('./routes/admin-directory');
const classifiedsRouter = require('./routes/classifieds');
const adminClassifiedsRouter = require('./routes/admin-classifieds');
// Item 5: Member Directory at /member-directory (members-only, no public
// browsing - real personal contact info), settings admin at
// /main-admin/member-directory.
const memberDirectoryRouter = require('./routes/member-directory');
const adminMemberDirectoryRouter = require('./routes/admin-member-directory');
// Item 6: Forums at /forums (members-only; category access additionally
// restricted for private class forums), category management admin at
// /main-admin/forums.
const forumsRouter = require('./routes/forums');
const adminForumsRouter = require('./routes/admin-forums');
// Item 7: Custom Forms at /forms (members-only; open unless targeted at
// specific people/roles), builder admin at /main-admin/forms.
const customFormsRouter = require('./routes/custom-forms');
const adminCustomFormsRouter = require('./routes/admin-custom-forms');
// Item 9 (built ahead of item 8 - Store depends on it): Accounting at
// /accounting (would live in the Parent Portal's own tab, but that
// router/views are off-limits - a sibling top-level page instead),
// admin at /main-admin/accounting.
const accountingRouter = require('./routes/accounting');
const adminAccountingRouter = require('./routes/admin-accounting');
const mainAdminAnnualCalendarRouter = require('./routes/main-admin-annual-calendar');
// Parent Portal's Website Feedback & Support contact form and Main
// Admin's Support tab that logs it (utils/supportRequests.js).
const parentSupportRouter = require('./routes/parent-support');
const mainAdminSupportRouter = require('./routes/main-admin-support');
// Item 8: Store at /store (members-only online checkout, wired through
// the payment abstraction above), admin at /main-admin/store (also
// records in-person sales, recorded distinctly from an online order).
const storeRouter = require('./routes/store');
const adminStoreRouter = require('./routes/admin-store');
// Item 10: Weekly Newsletter at /newsletter (members-only archive of
// status='sent' issues - there is no real outbound email, see
// utils/newsletter.js's own header comment), assembly/edit/send admin at
// /main-admin/newsletter (manage_communications).
const newsletterRouter = require('./routes/newsletter');
const adminNewsletterRouter = require('./routes/admin-newsletter');
// Item 11: SMS/notification framework at /notifications (Notification
// Center + a member's own email/sms opt-out preferences), admin control
// over which types auto-send at /main-admin/notifications
// (manage_communications). Shares one "notification" concept across
// in-app/email/sms rather than being built as separate systems - see
// utils/notifications.js's own header comment.
const notificationsRouter = require('./routes/notifications');
const adminNotificationsRouter = require('./routes/admin-notifications');
// Item 12: Photos/Albums at /photos and Publications/Articles at
// /publications - both default to visibility='members', 'public' is a
// deliberate, separate admin choice (never the default, given photo
// privacy) - see supabase/migrations/20260825120000_photos_publications.sql's
// own header comment. Admin at /main-admin/photos and
// /main-admin/publications (both manage_publications, already
// pre-seeded).
const photosRouter = require('./routes/photos');
const babysittersRouter = require('./routes/babysitters');
const natureNewsImageRouter = require('./routes/nature-news-image');
const adminPhotosRouter = require('./routes/admin-photos');
const adminNatureNewsRouter = require('./routes/admin-nature-news');
// The rest of the "Fun" nav group's admin-side subpages (Reading
// Challenge x2, Games, Vocabulary Game) - see routes/main-admin-fun.js's
// own header comment.
const mainAdminFunRouter = require('./routes/main-admin-fun');
const publicationsRouter = require('./routes/publications');
const adminPublicationsRouter = require('./routes/admin-publications');
// Item 13: Audit Log at /main-admin/audit-log (view_audit_log - a new,
// dedicated permission, separate from every action it records). No
// member-facing router - this is Main Admin-only.
const adminAuditLogRouter = require('./routes/admin-audit-log');
// Item 14: Global Search at /search - genuinely last, permission-aware
// by reusing each feature's own already-access-checked listing function
// rather than re-deriving access rules - see utils/globalSearch.js's
// own header comment.
const searchRouter = require('./routes/search');
const teacherPortalRouter = require('./routes/teacher-portal');
const teacherReimbursementsRouter = require('./routes/teacher-reimbursements');
const studentPortalRouter = require('./routes/student-portal');
const studentGamesOnlineRouter = require('./routes/student-games-online');
const studentFamilySchoolRouter = require('./routes/student-family-school');
const { loadPortalSession } = require('./middleware/portalAuth');
const { hasCoopAdminAccess } = require('./middleware/requireAdmin');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');
// Class times saved in 24-hour form print as "11:00 AM" - see utils/dates.js.
app.locals.BADGE_FONTS_URL = require('./utils/nameTagBadge').BADGE_FONTS_URL;
app.locals.formatClockTime = require('./utils/dates').formatClockTime;
app.locals.formatDateDashed = require('./utils/dates').formatDateDashed;
app.locals.formatDateMDY = require('./utils/dates').formatDateMDY;
app.locals.formatWallDateTime = require('./utils/dates').formatWallDateTime;
app.locals.familyClassImageUrl = (c) => (c && c.image_key ? `/family-school/files/${encodeURIComponent(c.image_key)}` : null);
app.locals.todayISO = require('./utils/dates').todayISO;
// Security audit: views embed JSON with <%- jsonScriptSafe(x) %>, never
// a bare JSON.stringify (see utils/json.js).
app.locals.jsonScriptSafe = require('./utils/json').jsonScriptSafe;
// Description boxes are document-style editors now (utils/richText.js):
// richText() shows the saved formatting, plainText() a one-line summary.
app.locals.richText = require('./utils/richText').richText;
app.locals.plainText = require('./utils/richText').plainText;
// A real request: "All dates and times for trainings should be August 1,
// 2025 and 4:45pm where applicable." A date alone reads "August 1, 2025";
// a saved date+time reads "August 1, 2025 4:45pm" (Eastern time).
// The diploma certificate partial's view-model (utils/diplomaDesign.js).
app.locals.diplomaView = require('./utils/diplomaDesign').diplomaView;
app.locals.diplomaOptions = require('./utils/diplomaDesign');
app.locals.gradeAwardOptions = require('./utils/gradeAwards');
app.locals.coopAdminKeysForUrl = require('./utils/portalPageCatalog').coopAdminKeysForUrl;
app.locals.trainingDate = (iso) => {
  if (!iso) return '';
  const day = String(iso).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? require('./utils/dates').formatDateLongNoWeekday(day) : String(iso);
};
app.locals.trainingDateTime = (ts) => {
  if (!ts) return '';
  const text = String(ts);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return app.locals.trainingDate(text);
  return require('./utils/dates').formatFriendlyTimestamp(text.replace('T', ' ').slice(0, 19)) || text;
};
// __dirname is correct for a normal `node server.js` run, but esbuild
// bundles this whole file (and everything it requires) into one file
// living at netlify/functions/app.js for the Netlify deployment - at
// runtime there, __dirname resolves to that bundle's own directory, not
// this file's original location, so a plain __dirname-relative path can't
// find the real views/ directory. LAMBDA_TASK_ROOT is set by the Lambda
// runtime Netlify Functions run on (never set for a normal local/LAN
// install) and points at /var/task, matching where netlify.toml's
// `included_files` actually copies views/ to - see that file's own
// comment on this same problem for ejs's require().
const viewsRoot = process.env.LAMBDA_TASK_ROOT || __dirname;
app.set('views', path.join(viewsRoot, 'views'));

// Real bug: body-parser's urlencoded parser defaults to parameterLimit:
// 1000 - a hard PayloadTooLargeError (500), not just slowness. Every bulk
// print form (Name Tags, Schedule Cards, "Name Tags + Schedule Cards") and
// the Members bulk archive/restore submit one memberIds= field per checked
// row plus _csrf, so a co-op with exactly ~1000 members hitting "Select
// All" already tips over that cap - confirmed live: 1000 memberIds fields
// (1001 params with _csrf) 500'd instead of rendering. Raised well past
// the requested 1000-card ceiling so a real co-op has headroom to grow.
// Stripe's payment webhook (utils/onlinePayments.js) - before the body
// parsers below, since its signature check needs the exact raw body, and
// outside CSRF protection (Stripe signs it instead). Records a paid
// Checkout once; anything else is acknowledged and ignored.
app.post('/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const stripeApi = require('./utils/stripe');
  let event;
  try {
    event = stripeApi.verifyWebhook(req.body, req.get('Stripe-Signature'));
  } catch (err) {
    console.error('Stripe webhook rejected:', err.message);
    return res.status(400).send('Invalid signature');
  }
  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      await require('./utils/onlinePayments').completeCheckoutSession(event.data.object);
    } else if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
      // A held ticket/store order that was never paid - free it up.
      await require('./utils/onlinePayments').releaseExpiredCheckoutSession(event.data.object);
    }
    res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook handling failed:', err.message);
    res.status(500).send('Webhook handling failed');
  }
});
app.use(express.urlencoded({ extended: true, parameterLimit: 20000 }));
// The site editor autosaves the whole site document as one JSON body -
// a multi-page site easily passes express.json()'s 100kb default. Scoped
// to just that API (Main Admin-gated inside the router) so every other
// route keeps the small default; the global parser below then skips an
// already-parsed body.
app.use('/main-admin/website/api', express.json({ limit: '4mb' }));
// Booklet pages and imported PDF text can pass 100kb too.
app.use(['/main-admin/booklets', '/admin/booklets'], express.json({ limit: '4mb' }));
app.use(express.json());
app.use(require('./utils/largeResponse').largeResponseRedirect());

// Stops a browser from ever re-guessing a served file's type from its
// content instead of the Content-Type header we/express.static actually
// sent - relevant because express.static derives that header from a
// file's extension, and every upload in this app (member photos, design
// images, documents) already gets its extension checked against its
// declared mimetype before being saved (see utils/uploads.js) specifically
// so nothing ever gets served as a type it wasn't validated as.
// Security audit: baseline browser protections on every response.
//   - X-Frame-Options / frame-ancestors: no other website can put this
//     app's pages in a frame (clickjacking); the app's own previews
//     (website builder, document viewer) still frame its own pages.
//   - Strict-Transport-Security: once a browser has visited over HTTPS
//     it never falls back to plain http:// for this site. Only sent on
//     HTTPS requests, so a plain-http LAN kiosk install is unaffected.
//   - Referrer-Policy: other sites never see full in-app URLs.
//   - Permissions-Policy: camera is allowed for this site only (kiosk
//     barcode scanning); microphone/location/payment APIs are off.
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// Preferred address (ISS-0046): every page's canonical link is its own
// address without any ?query, on the address the visitor used.
app.use((req, res, next) => {
  res.locals.canonicalUrl = `${req.protocol}://${req.get('host')}${req.path}`;
  next();
});
// Caching (ISS-0045): pages link to versioned file addresses
// (utils/assetVersion.js), so the files themselves can be kept a day.
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1d' }));
app.use((req, res, next) => {
  const send = res.send;
  res.send = function (body) {
    if (typeof body === 'string' && /^\s*(<!doctype|<html)/i.test(body) && !/json/.test(res.get('Content-Type') || '')) {
      body = require('./utils/assetVersion').versionAssetLinks(body);
    }
    return send.call(this, body);
  };
  next();
});
// Site Hits (Main Admin > Settings): people who opened the site, per day.
app.use(require('./utils/siteHits').siteHitsMiddleware);
// Toolbar markup for the document-style Description editor (public/js/
// rich-description.js fetches it only on pages that have such a box).
app.get('/editor/toolbar', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.render('partials/rich-doc-toolbar-fragment', { sprite: req.query.sprite === '1' });
});
// The site footer for every public page (views/partials/public-footer.ejs).
app.use(require('./utils/socialLinks').socialLinksMiddleware);
app.use(require('./utils/siteAppPages').publicFooterMiddleware);

// Falling back to a fixed, source-controlled secret would let anyone who's
// seen this repo forge a valid admin session cookie against any install
// that forgot to set SESSION_SECRET. A random secret is generated instead
// so a missed .env entry fails safe - admins just get logged out on
// restart rather than the app running with a publicly-known secret.
let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn('\nSESSION_SECRET is not set in .env - using a random secret for this run.');
  console.warn('Admins will be logged out every time the server restarts until you set SESSION_SECRET in .env.\n');
}

// Most real deployments of this app are a bare `node server.js` on a
// co-op's own LAN, reached over plain http:// by kiosk devices (see
// lanAddresses() below) - hardcoding `secure: true` would silently break
// every login on that setup (browsers refuse to send a Secure cookie
// back over http://). `secure: 'auto'` covers the case that matters
// without that risk: it marks the cookie Secure only when the request
// Express itself sees is actually HTTPS, and leaves plain HTTP alone.
//
// That still won't mark it Secure if you put a TLS-terminating reverse
// proxy (nginx, Caddy, a tunnel) in front - Express sees the proxy's
// plain-HTTP connection, not the client's real HTTPS one - unless the
// proxy's X-Forwarded-Proto header is trusted, which TRUST_PROXY opts
// into explicitly (never on by default: trusting that header from an
// app reachable directly, with no real proxy in front, lets anyone set
// it themselves and downgrade their own connection's cookie security).
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

// Without an explicit `store`, express-session falls back to its own
// MemoryStore - fine for local development, but wrong for anything this
// app actually deploys as: every admin gets logged out on every restart/
// deploy, and MemoryStore never evicts anything on its own, so its memory
// footprint only ever grows for the life of the process (this app's own
// earlier audit flagged both). PgSessionStore persists sessions in the
// same database everything else already lives in (real Postgres in
// production, PGlite locally - see db/index.js), same reasoning
// node:sqlite's own hand-written session store used to have.
const PgSessionStore = require('./utils/pgSessionStore');

app.use(
  session({
    store: new PgSessionStore(db),
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    // A real request: "remove time limit for being logged in. Should
    // stay logged in indefinitely unless the member logs out." Without
    // `rolling: true`, a session's expiry is fixed once at LOGIN time
    // (cookie.maxAge below only ever gets applied when the session cookie
    // is first created) and never extended by later activity - a 10-year
    // maxAge still makes that effectively unlimited, but any session
    // created before this maxAge was raised (or in a future deploy that
    // lowers it again) keeps its own older, shorter expiry baked in until
    // its owner logs in fresh. `rolling: true` resets the expiry - and
    // re-sends Set-Cookie with it - on every request, so "stay logged in
    // while active" is actually enforced server-side, not just a long
    // fixed window hoped to outlast real use.
    rolling: true,
    cookie: {
      maxAge: 1000 * 60 * 60 * 24 * 365 * 10,
      httpOnly: true,
      sameSite: 'lax',
      secure: 'auto',
    },
  })
);

// Member portal platform (Parent/Student/Teacher/Co-op Admin/Main Admin
// logins - see middleware/portalAuth.js) - loaded globally, ahead of
// every route, so res.locals.portalAccount/portalRoles are available to
// any view (the public homepage's header needs to know whether to show
// "Log In" or "My Portals") without every route computing it itself.
// Completely independent of the single shared Admin session below.
app.use(loadPortalSession);
// Security audit: someone who signed in with the shared default password
// (routes/portal-auth.js) must choose their own before anything else.
// Node's test runner (NODE_TEST_CONTEXT) skips it - hundreds of tests
// sign in as the seeded Main Admin - unless a test turns it back on.
const SKIP_PASSWORD_GATE = Boolean(process.env.NODE_TEST_CONTEXT) && process.env.ENFORCE_PASSWORD_CHANGE !== '1';
app.use((req, res, next) => {
  if (SKIP_PASSWORD_GATE) return next();
  if (!req.session || !req.session.mustChangePassword || !req.session.portalAccountId) return next();
  if (/^\/(change-password|logout|login)(\/|$)/.test(req.path)) return next();
  return res.redirect('/change-password');
});
// Unread Admin Inbox count for the Admin Inbox tab's badge
// (utils/adminInbox.js), on admin pages only.
app.use(['/main-admin', '/admin'], async (req, res, next) => {
  if (req.method !== 'GET' || !req.portalAccount) return next();
  const roles = (req.portalRoles || []).map((r) => r.key);
  if (!req.isMasterAccount && !roles.includes('main_admin') && !roles.includes('coop_admin')) return next();
  try {
    res.locals.adminInboxUnread = await require('./utils/adminInbox').unreadCountForAdmin(req);
  } catch (err) {
    console.error('Admin Inbox count failed:', err.message);
  }
  next();
});
// Family School Management usage analytics: counts page visits only.
app.use(['/parent', '/student'], require('./utils/featureUsage').trackUsage);
app.use(require('./middleware/archivedSemesterRedirect'));

// Opportunistic dispatch for "Schedule Later" texts, emails and
// announcements (see
// utils/scheduledCampaigns.js's own header comment for why this runs
// here, on every request, instead of a real cron job). Fire-and-forget -
// never delays or fails the actual request it rides along with.
app.use((req, res, next) => {
  require('./utils/scheduledCampaigns')
    .dispatchDueTextCampaigns()
    .catch((err) => console.error('dispatchDueTextCampaigns failed:', err.message));
  next();
});

// Member photos may live in Supabase Storage or on local disk (see
// utils/uploadBackend.js and MIGRATION.md) - computed once at boot, not
// per-request, since createStorageClient() just builds a lightweight
// client object from env vars with no network call of its own. Exposed
// to every EJS view below as photoUrl(key) so templates (member list/
// profile/edit forms, roster grid, print picker) can render a
// members.photo_path value without each route file having to resolve it
// first and thread the result through res.render()'s data separately.
const { createStorageClient } = require('./utils/storage');
const { urlForUpload } = require('./utils/uploadBackend');
const memberPhotosClient = createStorageClient();
function photoUrl(key) {
  return urlForUpload({ client: memberPhotosClient, bucket: 'member-photos', webDir: '/uploads/members', key });
}
// Training lesson resource images (routes/admin-training.js) - same
// client works for any bucket, so this reuses memberPhotosClient rather
// than standing up a second one.
function trainingResourceUrl(key) {
  return urlForUpload({ client: memberPhotosClient, bucket: 'training-resources', webDir: '/uploads/training', key });
}

// Available in every EJS view (including partials/admin-nav) without each
// route having to pass it explicitly. True for the single master Admin
// session OR a signed-in member portal account holding the coop_admin
// role - middleware/requireAdmin.js/requireFullAdmin.js's own route gates
// already let either one into /admin itself, so the nav needs to agree
// (otherwise a coop_admin-role member could reach Members/Design-Print/
// etc. by URL but never see them in their own nav). routes/admin.js's
// own Settings page uses a separate, strictly-master-admin-only
// isMasterAdmin for the 4 actions that really are exclusive to it
// (changing its own login credentials, the Kiosk semester, the Class
// Check-In PIN) - this flag is not that. Also generates (once per
// session) and exposes the CSRF synchronizer token every admin page
// needs to embed - see middleware/csrfProtection.js for how it's
// checked. Only ever generated for a session that already has adminId
// or portalAccountId set, so an anonymous visitor to a public page never
// gets a session created just to hold this.
app.use((req, res, next) => {
  const isPortalSession = !!(req.session && req.session.portalAccountId);
  res.locals.isFullAdmin = hasCoopAdminAccess(req);
  res.locals.photoUrl = photoUrl;
  res.locals.trainingResourceUrl = trainingResourceUrl;
  if (isPortalSession) {
    if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(24).toString('hex');
    res.locals.csrfToken = req.session.csrfToken;
    // First sign-in's "install the app" offer (public/js/pwa.js) - shown
    // once, on the first page actually rendered for a browser navigation
    // (which asks for text/html; a background fetch doesn't), then
    // cleared. A redirect along the way doesn't use it up.
    // public/js/background-save.js follows a form's redirect (e.g. the
    // sign-in form's) with a fetch first, so a fetch - marked by its own
    // X-Background-Save header or the browser's Sec-Fetch-Mode - is skipped.
    // It also waits until a forced password change is done.
    const fetchMode = req.get('Sec-Fetch-Mode');
    const isNavigation = !req.get('X-Background-Save') && (!fetchMode || fetchMode === 'navigate');
    if (req.session.offerAppInstall && !req.session.mustChangePassword && req.method === 'GET' && isNavigation && (req.get('Accept') || '').includes('text/html')) {
      res.locals.offerAppInstall = true;
      const render = res.render;
      res.render = function (...args) {
        delete req.session.offerAppInstall;
        return render.apply(this, args);
      };
    }
  } else {
    res.locals.csrfToken = null;
  }
  next();
});

// A real request: "Homepage should now link to homepage" - the site
// root moves back to the public marketing homepage (routes/public-
// site.js), reversing the earlier "homepage should still be kiosk
// screen for now" call (see this file's own prior comment, and git
// history). The kiosk screen is untouched, just no longer the root -
// every kiosk page's own "Home"/"Return to Home Screen" link already
// pointed at /kiosk specifically, not /, so nothing there breaks.
// /welcome keeps working too (plenty of existing public pages still
// link back to it by that name) - both URLs render the same page.
// Saves sent in the background get their redirect back as JSON - see
// middleware/backgroundSave.js and public/js/background-save.js.
app.use(require('./middleware/backgroundSave'));
app.use('/contact', require('./routes/contact'));
app.use('/', publicSiteRouter);
app.use('/welcome', publicSiteRouter);
// Security audit: kiosk screens open only on an unlocked kiosk device or
// for a signed-in member - see middleware/requireKioskDevice.js.
app.use(['/kiosk', '/absence', '/name-tag', '/volunteers', '/setup', '/training'], require('./middleware/requireKioskDevice').requireKioskDevice);
app.use('/kiosk', kioskRouter);
app.use('/kiosk', checkoutRouter);
app.use('/kiosk/class-checkin', kioskClassCheckinRouter);
// The new member portal platform - login/registration are public routes
// (no session yet), Parent/Main Admin are each gated by their own role
// (middleware/portalAuth.js's requirePortal), completely independent of
// both the kiosk's no-login model and the single shared Admin login.
app.use('/', require('./middleware/csrfProtection'));

// A real request: "When a member has been assigned a training they should
// receive an email letting them know, a link, image." A training can be
// assigned by an admin or automatically by its rules (database triggers
// on any class/event sign-up, wherever it happens), so after every form
// submit - just before the response goes out, so a serverless function
// never stops halfway - any assignment not yet emailed is emailed once
// (utils/training.js sendPendingAssignmentEmails; one quick check when
// there's nothing to send).
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  let ran = false;
  const before = (fn) =>
    function (...args) {
      if (ran) return fn.apply(this, args);
      ran = true;
      require('./utils/training')
        .sendPendingAssignmentEmails()
        .catch(() => {})
        .finally(() => fn.apply(this, args));
      return this;
    };
  res.redirect = before(res.redirect);
  res.render = before(res.render);
  res.json = before(res.json);
  return next();
});
app.use('/uploads', require('./routes/upload-staging'));
app.use('/', portalAuthRouter);
app.use('/parent/support', parentSupportRouter);
app.use('/parent/teacher-interest', require('./routes/parent-teacher-interest'));
app.use('/parent', parentPortalRouter);
app.use('/parent', parentFamilySchoolRouter);
// Mounted at the bare root, not under /parent or /student - see
// routes/family-school-files.js's own header comment for why a parent
// and a student can both legitimately need the exact same URL.
app.use('/', familySchoolFilesRouter);
app.use('/', require('./routes/class-submission-files'));
// Private member photos and class files, behind server-signed links
// (utils/signedFileUrl.js).
app.use('/', require('./routes/signed-files'));
// Registered before the generic '/main-admin' mounts below (Express
// tries mounted routers in registration order for matching prefixes,
// and '/main-admin/events' is otherwise just a prefix match away from
// being swallowed by mainAdminRouter's/mainAdminTrainingRouter's own
// blanket requirePortal('main_admin') first) - a real request: "If a
// member is added as an organizer for an event, on parent portal when
// they click on the event it will show an edit event button." Those two
// routers' own blanket gate would otherwise 403 an organizer-parent
// before ever reaching adminEventsRouter's own requireMainAdminOrEvent
// Organizer, which needs the chance to allow them through for this one
// event. routes/main-admin.js/main-admin-training.js are both on Track
// A's hard-boundary "don't touch" list, so this reorders the mount
// instead of touching either of them - a real Main Admin's own access is
// completely unchanged either way, since adminEventsRouter's own gate
// re-checks main_admin+manage_events itself.
app.use('/main-admin/events', adminEventsRouter);
app.use('/main-admin/setup-check', require('./routes/main-admin-setup-check'));
app.use('/main-admin/settings/backups', require('./routes/main-admin-backups'));
app.use('/main-admin', mainAdminRouter);
app.use('/main-admin', mainAdminFamilySchoolRouter);
app.use('/main-admin/website', adminWebsiteRouter);
app.use('/main-admin/members', mainAdminMembersRouter);
app.use('/main-admin/announcements', mainAdminAnnouncementsRouter);
app.use('/main-admin/resource-links', mainAdminResourceLinksRouter);
app.use('/main-admin/documents', mainAdminDocumentsRouter);
app.use('/main-admin/babysitters', mainAdminBabysittersRouter);
app.use('/main-admin/volunteers', mainAdminVolunteersRouter);
app.use('/committees', committeesRouter);
app.use('/', signupVolunteerListsRouter);
app.use('/documents', documentsRouter);
app.use('/main-admin/sections', mainAdminSectionsRouter);
app.use('/main-admin/name-tags', mainAdminNameTagsRouter);
{
  // Flyers/Booklets (routes/booklets.js) - same pages on both admin portals.
  const { makeBookletRouter } = require('./routes/booklets');
  const { requirePortalAuth, requirePortal, requirePortalPermission } = require('./middleware/portalAuth');
  app.use('/main-admin/booklets', makeBookletRouter({ portal: 'main_admin', base: '/main-admin/booklets', guard: [requirePortalAuth, requirePortal('main_admin'), requirePortalPermission('manage_booklets')] }));
  // Admin Inbox (routes/admin-inbox.js) - same pages on both admin portals.
  // No page permission: every admin can open it, and it only ever shows
  // the messages for the departments (admin positions) they hold.
  app.use('/main-admin/inbox', require('./routes/admin-inbox').makeAdminInboxRouter({ portal: 'main_admin', base: '/main-admin/inbox', guard: [requirePortalAuth, requirePortal('main_admin')] }));
}
app.use('/main-admin', mainAdminTrainingRouter);
// Sections the admin added above/below an app page's live content in the
// site editor (a real request - utils/siteAppPages.js).
app.use(require('./utils/siteAppPages').appPageEmbedMiddleware);
app.use('/events', eventsRouter);
app.use('/directory', directoryRouter);
app.use('/main-admin/directory', adminDirectoryRouter);
app.use('/classifieds', classifiedsRouter);
app.use('/main-admin/classifieds', adminClassifiedsRouter);
app.use('/member-directory', memberDirectoryRouter);
app.use('/main-admin/member-directory', adminMemberDirectoryRouter);
app.use('/forums', forumsRouter);
app.use('/main-admin/forums', adminForumsRouter);
app.use('/forms', customFormsRouter);
app.use('/main-admin/forms', adminCustomFormsRouter);
app.use('/accounting', accountingRouter);
app.use('/pay', require('./routes/pay'));
app.use('/main-admin/accounting', adminAccountingRouter);
app.use('/main-admin/annual-calendar', mainAdminAnnualCalendarRouter);
app.use('/main-admin/support', mainAdminSupportRouter);
app.use('/store', storeRouter);
app.use('/main-admin/store', adminStoreRouter);
app.use('/newsletter', newsletterRouter);
app.use('/main-admin/newsletter', adminNewsletterRouter);
app.use('/notifications', notificationsRouter);
// Announcement polls, member side - routes/announcement-polls.js.
app.use('/announcements', require('./routes/announcement-polls'));
// Customer Help Center (signed-in members only) - see routes/help.js.
app.use('/help', require('./routes/help'));
// Admin Help Center (Co-op Admin and Main Admin only) - routes/admin-help.js.
app.use('/admin-help', require('./routes/admin-help'));
app.use('/main-admin/notifications', adminNotificationsRouter);
app.use('/photos', photosRouter);
app.use('/babysitters', babysittersRouter);
app.use('/nature-news', natureNewsImageRouter);
app.use('/main-admin/photos', adminPhotosRouter);
app.use('/main-admin/nature-news', adminNatureNewsRouter);
app.use('/main-admin/fun', mainAdminFunRouter);
app.use('/publications', publicationsRouter);
app.use('/main-admin/publications', adminPublicationsRouter);
app.use('/main-admin/audit-log', adminAuditLogRouter);
app.use('/search', searchRouter);
app.use('/teacher', teacherPortalRouter);
app.use('/', teacherReimbursementsRouter);
app.use('/student/games/online', studentGamesOnlineRouter);
app.use('/student', studentPortalRouter);
app.use('/student', studentFamilySchoolRouter);
// contact-admins.js and membership.js (both mounted below) gate every one
// of their own routes behind requireAdmin/requireFullAdmin despite living
// outside the '/admin' path prefix (their URLs read as top-level, not
// admin-namespaced) - a real gap this used to miss: middleware/
// csrfProtection.js was only ever mounted ahead of the '/admin' routers
// further down, so these two authenticated, state-changing routers had no
// CSRF check at all. csrfProtection itself is a no-op for any request
// without an admin session, so mounting it here ahead of this whole
// router group is safe for its public/kiosk routers too (absence,
// name-tag, volunteers, setup, training all have no admin session to
// forge a request against in the first place).
app.use('/', require('./middleware/csrfProtection'));
app.use('/', absenceRouter);
app.use('/', nameTagRouter);
app.use('/', volunteersRouter);
app.use('/', setupRouter);
app.use('/', contactAdminsRouter);
app.use('/', membershipRouter);
app.use('/', trainingRouter);
// Order matters here: several of these routers gate themselves with a
// blanket `router.use(requireFullAdmin)` (no path), which - because Express
// matches on the shared '/admin' mount prefix, not on that router's own
// route table - runs for ANY /admin/* request that reaches it, not just
// requests one of its own routes would've matched. Mounting those routers
// (Documents, Library, Design/Print, misc badges, Members, Name Tag) AFTER
// every other /admin router ensures the latter's own requireAdmin routes
// get first chance to handle the request, instead of being hijacked by an
// unrelated router's blanket gate before they're ever reached.
// Pending count for the Co-op Admin nav's own "Lesson Plan Approval"
// subpage badge (views/partials/admin-nav.ejs) - GET page renders only.
app.use('/admin', async (req, res, next) => {
  if (req.method === 'GET' && res.locals.isFullAdmin) {
    // A nav badge count must never take the whole page down with it.
    const safeCount = (fn) => fn().catch((err) => { console.error('Admin nav badge count failed:', err.message); return 0; });
    res.locals.pendingLessonApprovalCount = await safeCount(pendingLessonApprovalCount);
    res.locals.pendingCoopWithdrawCount = await safeCount(require('./utils/coopWithdrawal').pendingCount);
    res.locals.pendingScheduleChangeCount = await safeCount(require('./utils/scheduleChange').pendingCount);
  }
  next();
});
app.use('/admin', require('./middleware/csrfProtection'));
app.use('/admin', require('./middleware/coopAdminPermissions'));
app.use('/admin', adminRouter);
app.use('/admin', adminRostersRouter);
app.use('/admin', adminLogsRouter);
app.use('/admin', adminVolunteersRouter);
app.use('/admin', adminSubstitutesRouter);
app.use('/admin', require('./routes/admin-teacher-interest'));
app.use('/admin', require('./routes/admin-coop-withdraw'));
app.use('/admin', require('./routes/admin-schedule-change'));
app.use('/admin', adminTeachersRouter);
app.use('/admin', require('./routes/admin-coop-accounting'));
app.use('/admin', adminSetupRouter);
app.use('/admin', adminTrainingRouter);
app.use('/admin', adminScheduleRouter);
app.use('/admin', adminClassScheduleRouter);
app.use('/admin', adminLessonPlansRouter);
app.use('/admin', adminOrientationRouter);
app.use('/admin', adminDocumentsRouter);
app.use('/admin', adminLibraryRouter);
app.use('/admin', adminDesignRouter);
// Flyers/Booklets on Co-op Admin (after the Co-op Admin permission check).
app.use('/admin/booklets', require('./routes/booklets').makeBookletRouter({ portal: 'coop_admin', base: '/admin/booklets', guard: require('./middleware/requireFullAdmin') }));
app.use('/admin/inbox', require('./routes/admin-inbox').makeAdminInboxRouter({ portal: 'coop_admin', base: '/admin/inbox', guard: require('./middleware/requireFullAdmin') }));
app.use('/admin', adminMiscBadgesRouter);
app.use('/admin', adminMembersRouter);
app.use('/admin', adminSearchRouter);
app.use('/admin', adminNameTagRouter);
app.use('/admin', adminAnnouncementsRouter);

// Site editor pages (/<slug>) - mounted LAST, after every app route, so a
// page can never shadow one; utils/siteBuilder.js's RESERVED_SLUGS also
// refuses those names up front so the editor never offers a dead URL.
app.use('/', publicSiteRouter.pageRouter);

app.use((req, res) => {
  res.status(404).render('404', { title: 'Not Found' });
});

// Catches anything an individual route didn't handle itself (a thrown
// error, a rejected promise passed to next()) so a bug never surfaces a
// raw stack trace to someone using the kiosk - it's logged here instead.
// req/next are unused in the body but required in the signature - Express
// identifies an error handler by checking fn.length === 4.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  logError(`${req.method} ${req.originalUrl}`, err);
  res.status(500).render('500', { title: 'Error' });
});

function lanAddresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const iface of Object.values(nets)) {
    for (const net of iface || []) {
      if (net.family === 'IPv4' && !net.internal) addresses.push(net.address);
    }
  }
  return addresses;
}

// Resolves once the database is ready (schema + first-boot seeding) and
// the 4 always-exist rosters are seeded - see bootReady's own definition
// above for why require('./server') can't give these guarantees
// synchronously anymore. `test/routes-*.test.js` files must `await
// app.ready` right after requiring this module, before their own setup
// queries or first supertest request - the same guarantee node:sqlite's
// synchronous boot used to give implicitly.
app.ready = bootReady;

// Only binds a port when this file is run directly (`node server.js` /
// `npm start`) - not when something else requires() it. That's what lets
// the route-level tests (test/routes-*.test.js) `require('../server')`
// and get the fully-wired `app` (every router, session/CSRF middleware,
// db init) to drive with supertest, without a real port ever being
// opened or two test files racing over the same one. Waits for app.ready
// first so the server never accepts a real request before boot (schema/
// seeding/roster setup) has actually finished.
if (require.main === module) {
  app.ready
    .then(() => {
      const server = app.listen(PORT, () => {
        console.log(`Sanford Homeschoolers Check-In/Out running at http://localhost:${PORT}`);
        const addresses = lanAddresses();
        if (addresses.length > 0) {
          console.log('On this same wifi network, other devices (like a second kiosk) can reach it at:');
          for (const addr of addresses) console.log(`  http://${addr}:${PORT}`);
        }
      });

      server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
          console.error(`\nSomething else on this computer is already using port ${PORT}, so the server can't start.`);
          console.error(`Close that other program, or open the .env file and change PORT to a different number (e.g. 3001), then try again.\n`);
        } else {
          console.error('\nThe server failed to start:', err.message, '\n');
        }
        process.exitCode = 1;
      });
    })
    // Already logged + process.exit(1) by bootReady's own .catch() above -
    // this second catch only exists so a boot failure doesn't also print
    // Node's default "unhandled promise rejection" noise on top of that.
    .catch(() => {});
}

module.exports = app;
