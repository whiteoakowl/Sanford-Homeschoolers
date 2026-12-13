// Member/public-facing Photos/Albums (Community & Commerce track, item
// 12), mounted at /photos (server.js). A 'public' album is browsable
// signed-out, same public/member split Events already established; a
// 'members' album (the default - see the migration's own header
// comment) requires sign-in, checked on every route that touches an
// album, not just the listing page. Every photo file is proxied through
// this router's own /photos/:albumId/image/:photoId route rather than a
// public bucket URL - see routes/admin-photos.js's own comment on why.
const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('../utils/stagedMulter');
const archiver = require('archiver');
const db = require('../db');
const { requirePortalAuth, requireAnyPortalPermission } = require('../middleware/portalAuth');
const { createStorageClient, downloadFile, uploadFile, generateKey } = require('../utils/storage');
const { imageFileFilter } = require('../utils/uploads');
const photos = require('../utils/photos');

const PHOTOS_BUCKET = 'private-photos';
const PHOTOS_DIR = path.join(__dirname, '..', 'private-uploads', 'photos');
const storageClient = createStorageClient();
if (!storageClient && !fs.existsSync(PHOTOS_DIR)) {
  try {
    fs.mkdirSync(PHOTOS_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${PHOTOS_DIR}:`, err.message);
  }
}

// Members upload to an existing album - a real request: "admins can
// create albums that members can upload to. members can't upload
// albums." There's no member-facing create-album route in this file at
// all (only routes/admin-photos.js has one), so that half is already
// true by construction; this is the other half.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES }, fileFilter: imageFileFilter });

// A real request: "permission to view each of these pages and
// subpages... unchecking removes the permission and the page
// disappears." Parent/Student/Co-op Teacher Portal each list Photos as
// their own nav entry under their own key (views/partials/portal-nav.ejs)
// - an account passes if it holds ANY one through any role it has;
// signed out or holding none of those three roles is unaffected (a
// public album stays browsable signed-out either way - see canView
// below, a separate, per-album concern from this page-level gate).
router.use(requireAnyPortalPermission([
  { role: 'parent', key: 'view_parent_photos' },
  { role: 'student', key: 'view_student_photos' },
  { role: 'teacher', key: 'view_teacher_photos' },
]));

async function canView(req, album) {
  if (!album) return false;
  if (album.visibility === 'public') return true;
  return !!req.portalAccount;
}

async function sendImage(res, imageKey) {
  if (!imageKey) return res.status(404).render('404', { title: 'Not Found' });
  if (storageClient) {
    const buffer = await downloadFile(storageClient, PHOTOS_BUCKET, imageKey);
    if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'image/*');
    return res.send(buffer);
  }
  const filePath = path.join(PHOTOS_DIR, path.basename(imageKey));
  if (!fs.existsSync(filePath)) return res.status(404).render('404', { title: 'Not Found' });
  res.sendFile(filePath, res.getHeader('Content-Disposition') ? { headers: { 'Content-Disposition': res.getHeader('Content-Disposition') } } : undefined);
}

router.get('/', async (req, res) => {
  const albums = await photos.listAlbums(req.portalAccount ? {} : { visibility: 'public' });
  const settings = await db.prepare('SELECT * FROM site_settings WHERE id = 1').get();
  res.render('photos-list', { title: 'Photos', settings, albums });
});

// A real request: "Add photo button should also allow you to upload
// multiple photos at once. This should not be a pop up. It should be an
// page with a back button." Multi-photo upload already worked (see
// upload.array below); this route just gives the picker its own page
// instead of the <dialog> that used to live on photos-list.ejs. Must be
// registered before GET /:id or "add" would be swallowed as an album id.
// Photos/Yearbook > Yearbook - a real request: "Yearbook has a
// description and link to order yearbook. Photo albums link for family
// photos for yearbook." Set by Main Admin under Photos > Yearbook. Must
// be registered before GET /:id.
router.get('/yearbook', requirePortalAuth, requireAnyPortalPermission([
  { role: 'parent', key: 'view_parent_yearbook' },
  { role: 'student', key: 'view_student_yearbook' },
  { role: 'teacher', key: 'view_teacher_yearbook' },
]), async (req, res) => {
  const settings = await db.prepare('SELECT * FROM site_settings WHERE id = 1').get();
  const yb = await require('../utils/yearbook').getYearbookSettings();
  const album = yb.albumId ? await photos.getAlbum(yb.albumId) : null;
  res.render('photos-list', { title: 'Yearbook', settings, albums: [], yearbook: { ...yb, album: album && (await canView(req, album)) ? album : null } });
});

router.get('/add', requirePortalAuth, async (req, res) => {
  const albums = await photos.listAlbums(req.portalAccount ? {} : { visibility: 'public' });
  const settings = await db.prepare('SELECT * FROM site_settings WHERE id = 1').get();
  res.render('photos-add', { title: 'Add Photo', settings, albums });
});

router.get('/:id', async (req, res) => {
  const album = await photos.getAlbum(req.params.id);
  if (!(await canView(req, album))) {
    if (!req.portalAccount) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    return res.status(404).render('404', { title: 'Not Found' });
  }
  const albumPhotos = await photos.listPhotos(album.id, { status: 'approved' });
  const settings = await db.prepare('SELECT * FROM site_settings WHERE id = 1').get();
  res.render('photos-detail', { title: album.title, settings, album, photos: albumPhotos, error: req.query.error || null, notice: req.query.notice || null });
});

// A dedicated cover-photo route (rather than making the caller know a
// specific photo id) - the listing page renders one thumbnail per album
// without first fetching its photos.
router.get('/:id/cover', async (req, res) => {
  const album = await photos.getAlbum(req.params.id);
  if (!(await canView(req, album))) return res.status(404).render('404', { title: 'Not Found' });
  // Always check with the server - the cover can be replaced or deleted
  // at this same address.
  res.setHeader('Cache-Control', 'private, no-cache');
  await sendImage(res, album.cover_image_key);
});

router.get('/:albumId/image/:photoId', async (req, res) => {
  const album = await photos.getAlbum(req.params.albumId);
  if (!(await canView(req, album))) {
    if (!req.portalAccount) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    return res.status(404).render('404', { title: 'Not Found' });
  }
  const photo = await photos.getPhoto(req.params.photoId);
  if (!photo || photo.album_id !== album.id) return res.status(404).render('404', { title: 'Not Found' });
  // A real request: "Be able to download the entire album or individual
  // photos." ?download=1 saves the photo instead of showing it.
  if (req.query.download === '1') {
    const base = (photo.caption || `${album.title || 'photo'}-${photo.id}`).replace(/[^a-z0-9-_ ]+/gi, '').trim() || `photo-${photo.id}`;
    res.attachment(`${base}${path.extname(photo.image_key) || '.jpg'}`);
  }
  await sendImage(res, photo.image_key);
});

// A real request: "admins can create albums that members can upload to.
// members can't upload albums." canView's own visibility check (public
// or signed-in) still applies - a member has to be able to SEE an album
// before they can add to it, same rule the album's own detail page
// already enforces.
// A real request: "add a check box permission for members can add
// photos. If that box is not checked than the album will be view only
// on parent and student portals." allow_member_uploads is off by
// default - canView passing just means the member can see the album,
// not that they can add to it.
// More than 20 photos in one upload gets a clear message instead of an
// error page (a real request: "it should say that you can only upload 20
// at a time").
const MAX_PHOTOS_PER_UPLOAD = 20;
function uploadPhotos(req, res, next) {
  upload.array('images', MAX_PHOTOS_PER_UPLOAD)(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT'
      ? `You can upload up to ${MAX_PHOTOS_PER_UPLOAD} photos at a time. Please choose fewer and try again.`
      : err.code === 'LIMIT_FILE_SIZE'
        ? 'One of those photos is too large. Please choose a smaller photo.'
        : 'Those photos could not be uploaded. Please try again.';
    res.redirect(`/photos/${encodeURIComponent(req.params.id)}?error=` + encodeURIComponent(message));
  });
}

router.post('/:id/upload', requirePortalAuth, uploadPhotos, async (req, res) => {
  const album = await photos.getAlbum(req.params.id);
  if (!(await canView(req, album))) return res.status(404).render('404', { title: 'Not Found' });
  if (!album.allow_member_uploads) return res.status(404).render('404', { title: 'Not Found' });
  if (!req.files || !req.files.length) return res.redirect(`/photos/${album.id}?error=` + encodeURIComponent('Please choose at least one image.'));

  let firstKey = null;
  for (const file of req.files) {
    let key;
    if (storageClient) {
      key = await uploadFile(storageClient, PHOTOS_BUCKET, file.buffer, file.originalname, file.mimetype);
    } else {
      key = generateKey(file.originalname);
      fs.writeFileSync(path.join(PHOTOS_DIR, key), file.buffer);
    }
    await photos.addPhoto(album.id, key, (req.body.caption || '').trim(), req.portalAccount.id, 'pending');
    if (!firstKey) firstKey = key;
  }
  // Deliberately not set as cover here (unlike admin-photos.js's own
  // upload route) - a pending, not-yet-reviewed submission shouldn't
  // become the album's public-facing cover photo before a Main Admin
  // has approved it.
  res.redirect(`/photos/${album.id}?notice=` + encodeURIComponent('Thanks - your photo(s) were submitted for approval.'));
});

// A real request: "Export buttons on photo albums got to 404 error they
// should open a page that allows you to download the entire album or
// check mark individual photos to download." Every Export/Download
// button opens this page; its two buttons submit to /:id/download below
// (no photo ids = the whole album).
router.get('/:id/export', async (req, res) => {
  const album = await photos.getAlbum(req.params.id);
  if (!(await canView(req, album))) {
    if (!req.portalAccount) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    return res.status(404).render('404', { title: 'Not Found' });
  }
  const albumPhotos = await photos.listPhotos(album.id, { status: 'approved' });
  const settings = await db.prepare('SELECT * FROM site_settings WHERE id = 1').get();
  const fromAdmin = req.query.from === 'admin' && (req.portalRoles || []).some((r) => r.key === 'main_admin');
  res.render('photos-export', { title: `Export ${album.title}`, settings, album, photos: albumPhotos, fromAdmin, error: req.query.error || null });
});

// A real request: "there should be a download button for each album so
// admins and members can download an entire album." Streams a zip
// straight to the response rather than building one on disk first - an
// album's photos can add up, and this never has to hold more than one
// photo's bytes in memory at a time.
router.get('/:id/download', async (req, res) => {
  const album = await photos.getAlbum(req.params.id);
  if (!(await canView(req, album))) {
    if (!req.portalAccount) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    return res.status(404).render('404', { title: 'Not Found' });
  }
  let albumPhotos = await photos.listPhotos(album.id, { status: 'approved' });
  // Download Selected (the Export page's checkboxes): only those photos.
  const wanted = new Set([].concat(req.query.photo || []).map((v) => parseInt(v, 10)).filter(Number.isInteger));
  if (wanted.size) albumPhotos = albumPhotos.filter((p) => wanted.has(Number(p.id)));
  const back = `/photos/${album.id}/export${req.query.from === 'admin' ? '?from=admin&' : '?'}error=`;
  if (albumPhotos.length === 0) return res.redirect(back + encodeURIComponent(wanted.size ? 'Choose at least one photo.' : 'This album has no photos to download yet.'));

  const safeTitle = (album.title || 'album').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  res.attachment(wanted.size ? `${safeTitle}-selected.zip` : `${safeTitle}.zip`);
  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', (err) => res.status(500).end(String(err)));
  archive.pipe(res);

  let index = 0;
  for (const photo of albumPhotos) {
    index += 1;
    const ext = path.extname(photo.image_key) || '.jpg';
    const base = (photo.caption || `photo-${index}`).replace(/[^a-z0-9-_ ]+/gi, '').trim() || `photo-${index}`;
    const entryName = `${String(index).padStart(3, '0')}-${base}${ext}`;
    if (storageClient) {
      const buffer = await downloadFile(storageClient, PHOTOS_BUCKET, photo.image_key);
      archive.append(buffer, { name: entryName });
    } else {
      const filePath = path.join(PHOTOS_DIR, path.basename(photo.image_key));
      if (fs.existsSync(filePath)) archive.append(fs.createReadStream(filePath), { name: entryName });
    }
  }
  await archive.finalize();
});

module.exports = router;
