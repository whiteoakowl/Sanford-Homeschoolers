// Netlify build step (netlify.toml [build] command): fingerprints every
// CSS/JS/picture file in public/ into asset-versions.json, which the
// function reads to version page links (utils/assetVersion.js).
const fs = require('fs');
const { buildManifest, MANIFEST } = require('../utils/assetVersion');

const manifest = buildManifest();
fs.writeFileSync(MANIFEST, JSON.stringify(manifest));
console.log(`asset-versions.json: ${Object.keys(manifest).length} files fingerprinted`);
