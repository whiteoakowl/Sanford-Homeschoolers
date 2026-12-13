// Step one of a big upload (see utils/stagedMulter.js): a signed-in user
// asks for a one-time URL, and the browser uploads the file's bytes
// straight to Storage with it, skipping Netlify's ~6MB request limit.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { createStorageClient } = require('../utils/storage');
const stagedMulter = require('../utils/stagedMulter');

const router = express.Router();

router.post('/stage', async (req, res) => {
  if (!req.session || (!req.session.adminId && !req.session.portalAccountId)) {
    return res.status(401).json({ error: 'Please sign in again.' });
  }
  const size = Number(req.body && req.body.size) || 0;
  if (size > stagedMulter.MAX_STAGED_BYTES) {
    return res.status(413).json({ error: 'That file is too large (the limit is 50MB).' });
  }
  const client = createStorageClient();
  if (!client) return res.status(501).json({ error: 'Direct upload is not available on this install.' });
  const ext = path.extname(String((req.body && req.body.name) || '')).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
  const key = `${Date.now()}-${crypto.randomBytes(12).toString('hex')}${ext}`;
  try {
    const { data, error } = await client.storage.from(stagedMulter.STAGING_BUCKET).createSignedUploadUrl(key);
    if (error) throw new Error(error.message);
    stagedMulter.rememberStagedKey(req.session, key);
    res.json({ key, uploadUrl: data.signedUrl });
  } catch (err) {
    console.error('Upload staging URL failed:', err.message);
    res.status(500).json({ error: 'Could not start the upload.' });
  }
});

module.exports = router;
