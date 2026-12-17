// Main Admin's Photos/Albums management (Community & Commerce track,
// item 12) - mounted at /main-admin/photos, gated by manage_publications
// (already covers "photo albums" per its own seeded description in
// db/bootstrapPg.js). Photo files are stored in a PRIVATE bucket/local-
// disk-outside-public/, same pattern as routes/custom-forms.js's own
// file answers, and proxied exclusively through the authenticated
// /photos/:albumId/image/:photoId route in routes/photos.js - never a
// public bucket URL, even for a 'members' album's own thumbnails,
// because express.static would serve those unconditionally regardless
// of the album's visibility. See the migration's own header comment for
// why 'public' is a deliberate, separate choice, never the default.
const express = require('express');
const router = express.Router();
const multer = require('../utils/stagedMulter');
const path = require('path');
const fs = require('fs');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const { imageFileFilter } = require('../utils/uploads');
const { createStorageClient, uploadFile, deleteFile, generateKey } = require('../utils/storage');
const photos = require('../utils/photos');
const auditLog = require('../utils/auditLog');
const { paginate, parsePage, parsePageSize, DEFAULT_PAGE_SIZE } = require('../utils/pagination');

router.use(requirePortalAuth, requirePortal('main_admin'), requirePortalPermission('manage_publications'));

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

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES }, fileFilter: imageFileFilter });

// A real request: "Order of photo sub pages should be photos, Yearbook,
// photo submissions, archive." Photo Submissions is every member-uploaded
// photo waiting for approval, across all albums (it used to sit above
// the album list on Photos).
const PHOTOS_TABS = ['photos', 'yearbook', 'submissions', 'archive'];
const yearbook = require('../utils/yearbook');

router.get('/', async (req, res) => {
  const activeTab = PHOTOS_TABS.includes(req.query.tab) ? req.query.tab : 'photos';
  // A real request: "permission to view each of these pages and
  // subpages... unchecking removes the permission and the page
  // disappears." Archive shares this one ?tab= handler
  // (manage_publications already gates the whole router) rather than
  // its own route, so it gets its own inline check.
  if (activeTab === 'archive' && !req.portalPermissions.has('view_admin_photos_archive')) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have permission to do that.", backHref: '/main-admin', backLabel: 'Back to Main Admin' });
  }
  if (activeTab === 'submissions' && !req.portalPermissions.has('view_photos_submissions')) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have permission to do that.", backHref: '/main-admin', backLabel: 'Back to Main Admin' });
  }
  if (activeTab === 'yearbook' && !req.portalPermissions.has('view_admin_yearbook')) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have permission to do that.", backHref: '/main-admin', backLabel: 'Back to Main Admin' });
  }
  const albums = activeTab === 'submissions' ? [] : await photos.listAlbums({ status: activeTab === 'archive' ? 'archived' : 'active' });
  const pendingPhotos = activeTab === 'submissions' ? await photos.listPendingPhotos() : [];
  res.render('admin-photos-list', {
    title: activeTab === 'yearbook' ? 'Yearbook' : activeTab === 'submissions' ? 'Photo Submissions' : activeTab === 'archive' ? 'Archive' : 'Photos',
    activeTab,
    albums,
    pendingPhotos,
    yearbook: activeTab === 'yearbook' ? await yearbook.getYearbookSettings() : null,
    notice: req.query.notice || null,
  });
});

// Photos > Yearbook (a real request): the yearbook's description, the
// link to order it, and which album holds the families' yearbook photos.
router.post('/yearbook', requirePortalPermission('view_admin_yearbook'), async (req, res) => {
  await yearbook.saveYearbookSettings({ description: req.body.description, orderUrl: req.body.orderUrl, albumId: req.body.albumId });
  res.redirect('/main-admin/photos?tab=yearbook&notice=' + encodeURIComponent('Yearbook saved.'));
});

router.post('/', async (req, res) => {
  const title = (req.body.title || '').trim();
  if (!title) return res.redirect('/main-admin/photos?notice=' + encodeURIComponent('A title is required.'));
  const id = await photos.createAlbum(
    { title, description: (req.body.description || '').trim(), visibility: req.body.visibility, allowMemberUploads: req.body.allowMemberUploads === '1' },
    req.portalAccount.id
  );
  res.redirect(`/main-admin/photos/${id}/edit`);
});

async function loadEditor(req, res) {
  const album = await photos.getAlbum(req.params.id);
  if (!album) return res.status(404).render('404', { title: 'Not Found' });
  // Can grow into the hundreds per album - paginated the same in-memory
  // way as every other ongoing list/log (utils/pagination.js), not a
  // second, LIMIT/OFFSET-shaped query.
  const albumPhotos = await photos.listPhotos(album.id);
  const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
  const pagination = paginate(albumPhotos, parsePage(req.query.page), pageSize);
  res.render('admin-photos-edit', {
    title: album.title,
    album,
    photos: pagination.items,
    pagination,
    viewingAll: pageSize === Infinity,
    baseHref: `/main-admin/photos/${album.id}/edit?`,
    error: req.query.error || null,
    notice: req.query.notice || null,
  });
}
router.get('/:id/edit', loadEditor);

router.post('/:id', async (req, res) => {
  const id = req.params.id;
  const title = (req.body.title || '').trim();
  if (!title) return res.redirect(`/main-admin/photos/${id}/edit?error=` + encodeURIComponent('A title is required.'));
  await photos.updateAlbum(id, {
    title,
    description: (req.body.description || '').trim(),
    visibility: req.body.visibility,
    allowMemberUploads: req.body.allowMemberUploads === '1',
  });
  res.redirect(`/main-admin/photos/${id}/edit?notice=` + encodeURIComponent('Saved.'));
});

// "Archive button added next to it in the same row. Add archive
// subpage under photos tab."
router.post('/:id/archive', async (req, res) => {
  await photos.archiveAlbum(req.params.id);
  res.redirect('/main-admin/photos?notice=' + encodeURIComponent('Album archived.'));
});

router.post('/:id/unarchive', async (req, res) => {
  await photos.unarchiveAlbum(req.params.id);
  res.redirect('/main-admin/photos?tab=archive&notice=' + encodeURIComponent('Album restored.'));
});

router.post('/:id/delete', async (req, res) => {
  const album = await photos.getAlbum(req.params.id);
  if (album) {
    const albumPhotos = await photos.listPhotos(album.id);
    for (const photo of albumPhotos) {
      if (storageClient) await deleteFile(storageClient, PHOTOS_BUCKET, photo.image_key);
      else {
        const p = path.join(PHOTOS_DIR, photo.image_key);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  }
  await photos.deleteAlbum(req.params.id);
  await auditLog.record(req.portalAccount.id, 'photo_album_deleted', 'photo_album', req.params.id, album?.title);
  res.redirect('/main-admin/photos?notice=' + encodeURIComponent('Album deleted.'));
});

router.post('/:id/photos', upload.array('images', 20), async (req, res) => {
  const albumId = req.params.id;
  if (!req.files || !req.files.length) return res.redirect(`/main-admin/photos/${albumId}/edit?error=` + encodeURIComponent('Please choose at least one image.'));
  let firstKey = null;
  for (const file of req.files) {
    let key;
    if (storageClient) {
      key = await uploadFile(storageClient, PHOTOS_BUCKET, file.buffer, file.originalname, file.mimetype);
    } else {
      key = generateKey(file.originalname);
      fs.writeFileSync(path.join(PHOTOS_DIR, key), file.buffer);
    }
    await photos.addPhoto(albumId, key, (req.body.caption || '').trim(), req.portalAccount.id);
    if (!firstKey) firstKey = key;
  }
  const album = await photos.getAlbum(albumId);
  if (!album.cover_image_key && firstKey) await photos.setCoverImage(albumId, firstKey);
  res.redirect(`/main-admin/photos/${albumId}/edit?notice=` + encodeURIComponent('Photo(s) added.'));
});

router.post('/:id/photos/:photoId/cover', async (req, res) => {
  const photo = await photos.getPhoto(req.params.photoId);
  if (photo) await photos.setCoverImage(req.params.id, photo.image_key);
  res.redirect(`/main-admin/photos/${req.params.id}/edit?notice=` + encodeURIComponent('Cover photo set.'));
});

// A cover file no gallery photo or album uses any more is deleted (a
// cover set with "Set as Cover" shares its file with that gallery photo,
// which must stay).
async function deleteFileIfUnused(imageKey) {
  if (await photos.imageKeyInUse(imageKey)) return;
  try {
    if (storageClient) await deleteFile(storageClient, PHOTOS_BUCKET, imageKey);
    else {
      const p = path.join(PHOTOS_DIR, path.basename(imageKey));
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  } catch (err) {
    console.error('Could not delete old cover photo file:', err.message);
  }
}

// A real request: "allow to upload a cover photo when editing" - a
// direct upload instead of the roundabout "add it to the gallery, then
// Set as Cover" flow above. The old cover's file is deleted only when no
// gallery photo still uses it (deleteFileIfUnused).
router.post('/:id/cover', upload.single('coverImage'), async (req, res) => {
  const albumId = req.params.id;
  if (!req.file) return res.redirect(`/main-admin/photos/${albumId}/edit?error=` + encodeURIComponent('Please choose an image file.'));
  let key;
  if (storageClient) {
    key = await uploadFile(storageClient, PHOTOS_BUCKET, req.file.buffer, req.file.originalname, req.file.mimetype);
  } else {
    key = generateKey(req.file.originalname);
    fs.writeFileSync(path.join(PHOTOS_DIR, key), req.file.buffer);
  }
  const before = await photos.getAlbum(albumId);
  await photos.setCoverImage(albumId, key);
  if (before && before.cover_image_key) await deleteFileIfUnused(before.cover_image_key);
  res.redirect(`/main-admin/photos/${albumId}/edit?notice=` + encodeURIComponent('Cover photo updated.'));
});

// A real bug report: "For photo albums cover photo, should be able to
// delete the photo and upload a new one." Takes the cover off the album;
// the file itself is only deleted when no gallery photo still uses it.
router.post('/:id/cover/delete', async (req, res) => {
  const album = await photos.getAlbum(req.params.id);
  if (!album) return res.status(404).render('404', { title: 'Not Found' });
  const oldKey = album.cover_image_key;
  await photos.clearCoverImage(album.id);
  if (oldKey) await deleteFileIfUnused(oldKey);
  res.redirect(`/main-admin/photos/${album.id}/edit?notice=` + encodeURIComponent('Cover photo deleted.'));
});

router.post('/:id/photos/:photoId/decide', async (req, res) => {
  await photos.decidePhotoSubmission(req.params.photoId, req.body.decision === 'approve');
  const notice = encodeURIComponent(req.body.decision === 'approve' ? 'Photo approved.' : 'Photo rejected.');
  // Decided from Photos/Yearbook > Photo Submissions: back to that list.
  if (req.body.back === 'submissions') return res.redirect('/main-admin/photos?tab=submissions&notice=' + notice);
  res.redirect(`/main-admin/photos/${req.params.id}/edit?notice=` + notice);
});

router.post('/:id/photos/:photoId/delete', async (req, res) => {
  const photo = await photos.getPhoto(req.params.photoId);
  if (photo) {
    if (storageClient) await deleteFile(storageClient, PHOTOS_BUCKET, photo.image_key);
    else {
      const p = path.join(PHOTOS_DIR, photo.image_key);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    await photos.removePhoto(photo.id);
  }
  res.redirect(`/main-admin/photos/${req.params.id}/edit?notice=` + encodeURIComponent('Photo removed.'));
});

module.exports = router;
