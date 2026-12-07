// A real request: "Be able to upload a banner image for weekly newsletter
// and emails." One banner image, uploaded on Main Admin > Newsletter. It
// shows across the top of the newsletter and of the emails the app sends.
// Stored in the same public image bucket the website builder uses, so the
// link works inside an email.
const fs = require('fs');
const path = require('path');
const { createStorageClient, uploadFile, deleteFile, publicUrl, generateKey } = require('./storage');
const { appSetting, setAppSetting } = require('./appSettings');

const BUCKET = 'homepage-images';
const LOCAL_DIR = path.join(__dirname, '..', 'public', 'uploads', 'homepage');
const KEY = 'newsletter_banner_key';

function urlForKey(key) {
  if (!key) return null;
  return createStorageClient() ? publicUrl(BUCKET, key) : `/uploads/homepage/${key}`;
}

async function bannerUrl() {
  return urlForKey(await appSetting(KEY, ''));
}

async function removeStored(key) {
  if (!key) return;
  const client = createStorageClient();
  if (client) return deleteFile(client, BUCKET, key);
  const p = path.join(LOCAL_DIR, path.basename(key));
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

async function saveBanner(file) {
  const client = createStorageClient();
  let key;
  if (client) {
    key = await uploadFile(client, BUCKET, file.buffer, file.originalname, file.mimetype);
  } else {
    if (!fs.existsSync(LOCAL_DIR)) fs.mkdirSync(LOCAL_DIR, { recursive: true });
    key = generateKey(file.originalname);
    fs.writeFileSync(path.join(LOCAL_DIR, key), file.buffer);
  }
  const old = await appSetting(KEY, '');
  await setAppSetting(KEY, key);
  if (old && old !== key) await removeStored(old);
  return urlForKey(key);
}

async function removeBanner() {
  const old = await appSetting(KEY, '');
  await setAppSetting(KEY, '');
  await removeStored(old);
}

module.exports = { bannerUrl, saveBanner, removeBanner };
