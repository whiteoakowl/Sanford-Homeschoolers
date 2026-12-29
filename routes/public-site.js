// The public website - built in Main Admin > Settings > Public Homepage's
// Wix-style editor (routes/admin-website.js, utils/siteBuilder.js). Mounted
// at "/" and "/welcome" (home page, sitemap.xml, robots.txt); the per-page
// /<slug> routes are a separate `pageRouter` server.js mounts after every
// app route so a site page can never shadow one.
const express = require('express');
const router = express.Router();
const pageRouter = express.Router();
const R = require('../public/js/site-render');
const site = require('../utils/siteBuilder');

function absoluteBase(req) {
  return `${req.protocol}://${req.get('host')}`;
}

// Shared by the live routes below and the editor's Preview
// (routes/admin-website.js), so a preview is byte-for-byte what Publish
// will put live.
async function renderSitePage(req, res, { doc, page, preview }) {
  const media = await site.mediaMap();
  const data = await site.loadWidgetData();
  const hydrated = R.hydrate(JSON.parse(JSON.stringify(doc)), media);
  // Social media links from Main Admin > Settings > Social Media.
  hydrated.footer = { ...(hydrated.footer || {}), ...withoutBlanks(await require('../utils/socialLinks').getSocialLinks()) };
  const pagePathForCtx = page.isHome ? '/' : `/${page.slug}`;
  // contactSent: a contact form on this page was just sent (routes/contact.js).
  const ctx = { media, data, portalAccount: !!req.portalAccount, editor: false, year: new Date().getFullYear(), pagePath: pagePathForCtx, contactSent: req.query && req.query.sent === '1' };
  const s = hydrated.settings || {};
  const orgName = (hydrated.site && hydrated.site.orgName) || 'Sanford Homeschoolers';
  const seo = page.seo || {};
  const title = seo.title || (page.isHome ? s.seoTitle || orgName : `${page.title} | ${orgName}`);
  const ogId = seo.ogImageId || s.ogImageId;
  const og = ogId && media[ogId] ? media[ogId].url : null;
  const pagePath = page.isHome ? '/' : `/${page.slug}`;
  const bodyHtml = R.renderPageBody(hydrated, page, ctx);
  const base = absoluteBase(req);
  // Page description (ISS-0047): the one written in the editor's SEO
  // settings, else the site-wide one, else the opening words of the
  // page's own text - so no public page goes without one.
  const websiteSettings = await require('../utils/websiteSettings').getWebsiteSettings();
  const where = [websiteSettings.city, websiteSettings.state].filter(Boolean).join(', ');
  const fallback = `${orgName} is a homeschool community${where ? ` in ${where}` : ''}. Classes, field trips, events and support for homeschooling families.`;
  let description = seo.description || '';
  if (!description && page.isHome) description = s.seoDescription || fallback;
  if (!description) description = textSummary(bodyHtml) || s.seoDescription || fallback;
  // Sharing picture (ISS-0050): the one chosen in the editor, else the
  // group's logo, so shared links always show a picture.
  const ogImage = og ? (/^\//.test(og) ? base + og : og) : `${base}/img/icon-512.png`;
  res.render('public-home', {
    title,
    description,
    canonical: base + pagePath,
    ogImage,
    structuredData: page.isHome ? organizationJsonLd({ orgName, base, description, logo: `${base}/img/icon-512.png`, social: hydrated.footer, settings: websiteSettings }) : null,
    faviconUrl: s.faviconId && media[s.faviconId] ? media[s.faviconId].url : '/img/logo.webp',
    noindex: preview || seo.noindex || s.allowIndexing === false,
    fontsHref: R.googleFontsHref(hydrated),
    siteCss: R.designCss(hydrated) + '\n' + R.pageCss(page, hydrated),
    bodyHtml,
    headerSticky: !!(hydrated.header && hydrated.header.sticky),
    analyticsId: preview ? '' : s.analyticsId,
    cookieBanner: s.cookieBanner && s.cookieBanner.enabled && !preview ? s.cookieBanner : null,
    smoothScroll: s.smoothScroll !== false,
    isPreview: !!preview,
  });
}

router.get('/', async (req, res) => {
  const doc = await site.getPublishedDoc();
  await renderSitePage(req, res, { doc, page: site.findPage(doc, null) });
});

router.get('/sitemap.xml', async (req, res, next) => {
  const doc = await site.getPublishedDoc();
  if (doc.settings && doc.settings.sitemap === false) return next();
  const base = absoluteBase(req);
  const urls = doc.pages
    .filter((p) => p.access === 'public' && !(p.seo && p.seo.noindex))
    .map((p) => `  <url><loc>${R.esc(base + (p.isHome ? '/' : '/' + p.slug))}</loc></url>`);
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
});

router.get('/robots.txt', async (req, res) => {
  const doc = await site.getPublishedDoc();
  const s = doc.settings || {};
  const lines = ['User-agent: *'];
  if (s.allowIndexing === false) lines.push('Disallow: /');
  else {
    // The app behind the public site is all signed-in portals - only the
    // published site pages are meant to be crawled.
    // /login isn't listed: search engines must be able to read its
    // "noindex" rule to keep it out of results (ISS-0049).
    for (const p of ['/admin', '/main-admin', '/portal', '/parent', '/student', '/teacher', '/kiosk']) lines.push(`Disallow: ${p}`);
    for (const p of doc.pages.filter((x) => x.access === 'members')) lines.push(`Disallow: /${p.slug}`);
  }
  if (s.sitemap !== false && s.allowIndexing !== false) lines.push(`Sitemap: ${absoluteBase(req)}/sitemap.xml`);
  res.type('text/plain').send(lines.join('\n') + '\n');
});

pageRouter.get('/:slug', async (req, res, next) => {
  const slug = String(req.params.slug || '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug)) return next();
  const doc = await site.getPublishedDoc();
  const page = site.findPage(doc, slug);
  if (!page) return next();
  if (page.isHome) return res.redirect(301, '/');
  if (page.access === 'members' && !req.portalAccount) return res.redirect('/login?next=' + encodeURIComponent('/' + slug));
  await renderSitePage(req, res, { doc, page });
});

module.exports = router;
module.exports.pageRouter = pageRouter;
module.exports.renderSitePage = renderSitePage;

function withoutBlanks(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v));
}

// The opening words of a page's visible text, for its description.
function textSummary(html, max = 155) {
  const text = String(html || '')
    .replace(/<(script|style|nav|header|footer|form)[\s\S]*?<\/\1>/gi, ' ')
    // Announcement banners and hidden duplicates aren't the page's text.
    .replace(/<span[^>]*(aria-hidden="true"|wx-sr-only|wx-ann-)[^>]*>[^<]*<\/span>/gi, ' ')
    .replace(/<div class="wx-announcement"[^>]*>[^<]*<\/div>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length < 40) return '';
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:.!?-]+$/, '') + '…';
}

// Structured data (ISS-0051): describes the group to search engines with
// schema.org's EducationalOrganization. Only public facts: name, address
// city/state from Website Settings, logo, and social links.
function organizationJsonLd({ orgName, base, description, logo, social, settings }) {
  const sameAs = Object.values(social || {}).filter((v) => typeof v === 'string' && /^https?:\/\//.test(v));
  const data = { '@context': 'https://schema.org', '@type': 'EducationalOrganization', name: orgName, url: `${base}/`, logo, description };
  if (settings && (settings.city || settings.state)) {
    data.address = { '@type': 'PostalAddress', ...(settings.city ? { addressLocality: settings.city } : {}), ...(settings.state ? { addressRegion: settings.state } : {}), addressCountry: 'US' };
  }
  if (sameAs.length) data.sameAs = sameAs;
  // Safe inside <script>: no "</" can end the tag early.
  return JSON.stringify(data).replace(/</g, '\\u003c');
}
module.exports.textSummary = textSummary;
