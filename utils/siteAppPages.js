// A real request: "In the public homepage editing. Should be able to edit
// all pages that have been created in the app, rearrange features, add
// text." Each app page (Events, Photos, Business Directory, Classifieds,
// Publications) is a page in the site editor whose live content sits in
// one locked section (public/js/site-render.js APP_PAGES). The sections
// the admin builds above and below it are rendered here, from the
// published site, for the app's own public page to show around its live
// content - members inside a portal see the app page without them.
const site = require('./siteBuilder');
const R = require('../public/js/site-render');

const APP_PATHS = Object.fromEntries(R.APP_PAGES.map((a) => [`/${a.slug}`, a.key]));

async function appPageEmbed(key) {
  const state = await site.getState();
  if (!state.published) return null;
  const doc = site.normalizeDoc(state.published).doc;
  const page = doc.pages.find((p) => p.app === key);
  if (!page) return null;
  const slot = page.sections.findIndex((s) => s.app === key);
  const before = slot === -1 ? page.sections : page.sections.slice(0, slot);
  const after = slot === -1 ? [] : page.sections.slice(slot + 1);
  if (!before.length && !after.length) return null;
  const media = await site.mediaMap();
  const data = await site.loadWidgetData();
  const hydrated = R.hydrate(JSON.parse(JSON.stringify(doc)), media);
  const hp = hydrated.pages.find((p) => p.app === key);
  const ctx = { media, data, portalAccount: false, editor: false, year: new Date().getFullYear(), pagePath: `/${page.slug}`, pages: hydrated.pages, menu: hydrated.menu, currentPageId: hp.id, site: hydrated.site };
  const render = (secs) => secs.map((s) => R.renderSection(hp.sections.find((x) => x.id === s.id) || s, ctx)).join('');
  return {
    fontsHref: R.googleFontsHref(hydrated),
    css: R.designCss(hydrated) + '\n' + R.pageCss({ ...hp, sections: hp.sections.filter((s) => !s.app) }, hydrated),
    beforeHtml: render(before),
    afterHtml: render(after),
  };
}

// Express middleware: on a GET of an app page's own path, attaches its
// embed (or null) as res.locals.appPageEmbed. Never blocks the page.
function appPageEmbedMiddleware(req, res, next) {
  const key = req.method === 'GET' ? APP_PATHS[req.path.replace(/\/+$/, '') || '/'] : null;
  if (!key) return next();
  appPageEmbed(key)
    .then((embed) => {
      res.locals.appPageEmbed = embed;
      next();
    })
    .catch((err) => {
      console.error('App page sections failed:', err.message);
      next();
    });
}

// The site footer (public/js/site-render.js renderFooter) for the app's
// other public pages - events, login, register, documents... - so every
// public page ends with the same footer the designer sets up. Uses the
// published site (or the draft before anything is published). Cached
// briefly since it's on every public page.
let footerCache = { at: 0, html: '' };
const FOOTER_TTL_MS = 30 * 1000;
async function publicFooterHtml() {
  if (Date.now() - footerCache.at < FOOTER_TTL_MS) return footerCache.html;
  const state = await site.getState();
  const doc = site.normalizeDoc(state.published || state.draft).doc;
  const hydrated = R.hydrate(JSON.parse(JSON.stringify(doc)), await site.mediaMap());
  // Social media links from Main Admin > Settings > Social Media.
  const social = await require('./socialLinks').getSocialLinks();
  for (const [k, v] of Object.entries(social)) if (v) hydrated.footer = { ...(hydrated.footer || {}), [k]: v };
  const html = R.renderFooter(hydrated, { year: new Date().getFullYear() });
  footerCache = { at: Date.now(), html };
  return html;
}
function clearPublicFooterCache() {
  footerCache = { at: 0, html: '' };
}

// Express middleware: res.locals.publicFooterHtml for page GETs (views/
// partials/public-footer.ejs prints it). Never blocks the page.
const NO_FOOTER_PREFIX = /^\/(admin|main-admin|parent|student|teacher|kiosk|api|css|js|img|uploads)(\/|$)/;
function publicFooterMiddleware(req, res, next) {
  if (req.method !== 'GET' || NO_FOOTER_PREFIX.test(req.path)) return next();
  publicFooterHtml()
    .then((html) => {
      res.locals.publicFooterHtml = html;
      next();
    })
    .catch((err) => {
      console.error('Public footer failed:', err.message);
      next();
    });
}

module.exports = { appPageEmbed, appPageEmbedMiddleware, APP_PATHS, publicFooterHtml, publicFooterMiddleware, clearPublicFooterCache };
