// Caching (Command Center ISS-0045): every page's links to the site's own
// CSS, scripts and pictures get a short fingerprint of the file's contents
// (/js/csrf.js?v=3f9a1c2b7d). When a file changes, its address changes, so
// browsers can keep files for a long time (netlify.toml's Cache-Control
// rule) without anyone ever getting old code after an update.
//
// On Netlify the fingerprints are worked out once at build time
// (scripts/build-asset-versions.js -> asset-versions.json); locally and in
// tests they're read straight from public/.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// On Netlify this file is bundled into netlify/functions/app.js, so
// __dirname isn't the project folder there; LAMBDA_TASK_ROOT is where
// netlify.toml's included_files are copied (same as server.js's views/).
const ROOT = process.env.LAMBDA_TASK_ROOT || path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MANIFEST = path.join(ROOT, 'asset-versions.json');
const ASSET_PATH = /^\/(js|css|img|images|vendor|fonts)\//;

let manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
} catch {
  manifest = null;
}
const cache = new Map();

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
}

function versionFor(urlPath) {
  if (!ASSET_PATH.test(urlPath)) return null;
  if (manifest) return manifest[urlPath] || null;
  if (cache.has(urlPath)) return cache.get(urlPath);
  const file = path.join(PUBLIC_DIR, decodeURIComponent(urlPath));
  let v = null;
  try {
    if (file.startsWith(PUBLIC_DIR + path.sep) && fs.statSync(file).isFile()) v = hashFile(file);
  } catch {
    v = null;
  }
  cache.set(urlPath, v);
  return v;
}

// Adds ?v=<fingerprint> to src="/js/..." and href="/css/..." style links
// that don't already carry a query string.
function versionAssetLinks(html) {
  return html.replace(/\b(src|href)=(["'])(\/(?:js|css|img|images|vendor|fonts)\/[^"'?#\s]+)\2/g, (all, attr, q, url) => {
    const v = versionFor(url);
    return v ? `${attr}=${q}${url}?v=${v}${q}` : all;
  });
}

function buildManifest() {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const url = '/' + path.relative(PUBLIC_DIR, full).split(path.sep).join('/');
        if (ASSET_PATH.test(url)) out[url] = hashFile(full);
      }
    }
  };
  walk(PUBLIC_DIR);
  return out;
}

module.exports = { versionFor, versionAssetLinks, buildManifest, MANIFEST };
