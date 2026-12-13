// Netlify can't return a response over about 6MB (base64 makes a binary
// body a third bigger, so ~4.4MB of real bytes). Many routes download a
// file from Storage and res.send() it after their own permission check.
// This middleware catches the big ones: when the buffer came from
// Storage (utils/storage.js's downloadFile() marks it) and is over the
// limit, the browser is sent to a short-lived signed link instead, keeping
// the route's own filename and inline/attachment choice.
const { createStorageClient, redirectToSignedUrl } = require('./storage');

const LARGE_RESPONSE_BYTES = 4 * 1024 * 1024;

function largeResponseRedirect(deps = {}) {
  const getClient = deps.createStorageClient || createStorageClient;
  return (req, res, next) => {
    const originalSend = res.send.bind(res);
    res.send = function sendMaybeRedirect(body) {
      const source = Buffer.isBuffer(body) && body.storageSource;
      if (!source || body.length <= LARGE_RESPONSE_BYTES || res.headersSent) return originalSend(body);
      const client = getClient();
      if (!client) return originalSend(body);
      const disposition = String(res.get('Content-Disposition') || '');
      const match = /filename="([^"]+)"/i.exec(disposition);
      res.removeHeader('Content-Disposition');
      res.removeHeader('Content-Type');
      res.removeHeader('Content-Length');
      redirectToSignedUrl(res, client, source.bucket, source.key, {
        filename: match ? match[1] : undefined,
        download: /^\s*attachment/i.test(disposition),
      }).catch((err) => {
        console.error('Large file signed link failed:', err.message);
        if (!res.headersSent) res.status(500).end('This file is too large to open right now. Please try again.');
      });
      return res;
    };
    next();
  };
}

module.exports = { largeResponseRedirect, LARGE_RESPONSE_BYTES };
