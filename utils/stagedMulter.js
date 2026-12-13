// Drop-in replacement for require('multer') in routes. It behaves exactly
// like multer, plus one thing: Netlify rejects any request over about 6MB,
// so for big files the browser (public/js/image-upload-downscale.js) first
// uploads the real file straight to Storage (routes/upload-staging.js) and
// sends a tiny placeholder in the form instead. After multer runs, this
// swaps each placeholder for the real file, so routes see a normal
// req.file / req.files with the full buffer and need no changes.
const multer = require('multer');
const { createStorageClient, downloadFile, deleteFile } = require('./storage');

const STAGING_BUCKET = 'upload-staging';
const MARKER = 'SHSTAGED1\n';
const MAX_STAGED_BYTES = 50 * 1024 * 1024;
const MAX_REMEMBERED_KEYS = 20;

// Called by routes/upload-staging.js: only keys handed to this session can
// be claimed by it later.
function rememberStagedKey(session, key) {
  const keys = Array.isArray(session.stagedUploadKeys) ? session.stagedUploadKeys : [];
  keys.push(key);
  session.stagedUploadKeys = keys.slice(-MAX_REMEMBERED_KEYS);
}

function placeholderKey(file) {
  if (!file || !file.buffer || file.buffer.length > 512) return null;
  const text = file.buffer.toString('utf8');
  if (!text.startsWith(MARKER)) return null;
  return text.slice(MARKER.length).trim();
}

function allFiles(req) {
  const out = [];
  if (req.file) out.push(req.file);
  if (Array.isArray(req.files)) out.push(...req.files);
  else if (req.files && typeof req.files === 'object') Object.values(req.files).forEach((list) => out.push(...list));
  return out;
}

async function resolveStagedFiles(req, limits, deps = {}) {
  const files = allFiles(req).filter((f) => placeholderKey(f));
  if (!files.length) return;
  const client = deps.client !== undefined ? deps.client : createStorageClient();
  const download = deps.downloadFile || downloadFile;
  const remove = deps.deleteFile || deleteFile;
  const maxBytes = Math.min((limits && limits.fileSize) || MAX_STAGED_BYTES, MAX_STAGED_BYTES);
  const session = req.session || {};
  const allowed = Array.isArray(session.stagedUploadKeys) ? session.stagedUploadKeys : [];
  for (const file of files) {
    const key = placeholderKey(file);
    if (!client || !allowed.includes(key)) {
      const err = new Error('That upload has expired. Please choose the file again.');
      err.status = 400;
      throw err;
    }
    const buffer = await download(client, STAGING_BUCKET, key);
    session.stagedUploadKeys = (session.stagedUploadKeys || []).filter((k) => k !== key);
    Promise.resolve(remove(client, STAGING_BUCKET, key)).catch(() => {});
    if (buffer.length > maxBytes) throw new multer.MulterError('LIMIT_FILE_SIZE', file.fieldname);
    file.buffer = buffer;
    file.size = buffer.length;
  }
}

function wrap(middleware, limits) {
  return (req, res, next) => {
    middleware(req, res, (err) => {
      if (err) return next(err);
      resolveStagedFiles(req, limits).then(() => next(), next);
    });
  };
}

function stagedMulter(options = {}) {
  const real = multer(options);
  const limits = options.limits;
  return {
    single: (name) => wrap(real.single(name), limits),
    array: (name, max) => wrap(real.array(name, max), limits),
    fields: (fields) => wrap(real.fields(fields), limits),
    any: () => wrap(real.any(), limits),
    none: () => real.none(),
  };
}

stagedMulter.memoryStorage = multer.memoryStorage;
stagedMulter.diskStorage = multer.diskStorage;
stagedMulter.MulterError = multer.MulterError;
stagedMulter.STAGING_BUCKET = STAGING_BUCKET;
stagedMulter.MARKER = MARKER;
stagedMulter.MAX_STAGED_BYTES = MAX_STAGED_BYTES;
stagedMulter.rememberStagedKey = rememberStagedKey;
stagedMulter.resolveStagedFiles = resolveStagedFiles;

module.exports = stagedMulter;
