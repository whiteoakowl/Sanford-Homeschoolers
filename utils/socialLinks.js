// Social media links (a real request: "Social media links are setup under
// main admin portal") - Main Admin > Settings > Social Media. Shown in
// every portal's top bar (views/partials/portal-top-header.ejs) and the
// public site footer (public/js/site-render.js renderFooter).
const { appSetting, setAppSetting } = require('./appSettings');

const KEY = 'social_links';
const NETWORKS = [
  { key: 'facebook', label: 'Facebook', placeholder: 'https://facebook.com/yourgroup' },
  { key: 'instagram', label: 'Instagram', placeholder: 'https://instagram.com/yourgroup' },
  { key: 'youtube', label: 'YouTube', placeholder: 'https://youtube.com/@yourgroup' },
];

function cleanUrl(v) {
  const u = typeof v === 'string' ? v.trim().slice(0, 300) : '';
  return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : '';
}

let cache = null;
let cacheAt = 0;
const TTL_MS = 30 * 1000;

async function getSocialLinks() {
  if (cache && Date.now() - cacheAt < TTL_MS) return cache;
  let saved;
  try {
    saved = JSON.parse((await appSetting(KEY, '')) || '{}') || {};
  } catch (err) {
    saved = {};
  }
  const links = {};
  for (const n of NETWORKS) links[n.key] = cleanUrl(saved[n.key]);
  cache = links;
  cacheAt = Date.now();
  return links;
}

// Returns the names of any links that weren't saved because they aren't
// web addresses.
async function saveSocialLinks(body) {
  const links = {};
  const rejected = [];
  for (const n of NETWORKS) {
    const raw = typeof body[n.key] === 'string' ? body[n.key].trim() : '';
    links[n.key] = cleanUrl(raw);
    if (raw && !links[n.key]) rejected.push(n.label);
  }
  await setAppSetting(KEY, JSON.stringify(links));
  cache = null;
  return rejected;
}

// Express middleware: res.locals.socialLinks on page GETs. Never blocks.
function socialLinksMiddleware(req, res, next) {
  if (req.method !== 'GET' || /^\/(css|js|img|uploads)\//.test(req.path)) return next();
  getSocialLinks()
    .then((links) => {
      res.locals.socialLinks = links;
      next();
    })
    .catch(() => next());
}

module.exports = { NETWORKS, getSocialLinks, saveSocialLinks, socialLinksMiddleware };
