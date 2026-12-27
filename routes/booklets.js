// Flyers/Booklets (utils/booklets.js) - the same pages on Main Admin
// (/main-admin/booklets) and Co-op Admin (/admin/booklets). A real
// request: "This should be a flyer/booklet tab on main admin portal" and
// "This tab will be on co-op admin portal as well."
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('../utils/stagedMulter');
const booklets = require('../utils/booklets');
const { imageFileFilter } = require('../utils/uploads');
const { createStorageClient, publicUrl } = require('../utils/storage');
const { saveUpload } = require('../utils/uploadBackend');
const { renderViewToPdf } = require('../utils/pdfRender');
const { FONT_FAMILIES, SHAPE_TYPES } = require('../utils/nameTagBadge');
const Render = require('../public/js/name-tag-render-core');

const IMAGE_BUCKET = 'booklet-images';
const IMAGE_DIR = path.join(__dirname, '..', 'public', 'uploads', 'booklets');
const storageClient = createStorageClient();
if (!storageClient && !fs.existsSync(IMAGE_DIR)) {
  try { fs.mkdirSync(IMAGE_DIR, { recursive: true }); } catch (err) { console.error(`Could not create ${IMAGE_DIR}:`, err.message); }
}

const uploadImage = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 }, fileFilter: imageFileFilter });
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const uploadDoc = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /\.docx$/i.test(file.originalname || '') || file.mimetype === DOCX_MIME),
});

function pageHtml(layout, size) {
  return {
    html: Render.renderBadgeLayout(layout, {}, size),
    bgCss: Render.backgroundCss(layout.background, layout.backgroundOpacity, layout.backgroundGradient),
  };
}

function filenameFor(booklet, suffix) {
  const base = String(booklet.title || 'booklet').replace(/[^\w .()-]+/g, '').trim() || 'booklet';
  return `${base}${suffix}.pdf`;
}

// portal: 'main_admin' or 'coop_admin'; base: the URL it is mounted at.
function makeBookletRouter({ portal, base, guard }) {
  const router = express.Router();
  router.use(...[].concat(guard));
  const view = (res, name, locals) => res.render(name, { portalKind: portal, base, ...locals });
  const back = (res, path, msg, kind = 'notice') => res.redirect(`${base}${path}${path.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(msg)}`);

  async function loadBooklet(req, res) {
    const booklet = await booklets.getBooklet(parseInt(req.params.id, 10) || 0);
    if (!booklet) {
      if (req.accepts(['html', 'json']) === 'json') res.status(404).json({ ok: false, message: 'Booklet not found.' });
      else back(res, '', 'That booklet no longer exists.', 'error');
      return null;
    }
    return booklet;
  }

  router.get('/', async (req, res) => {
    const list = (await booklets.listBooklets()).map((b) => {
      const size = booklets.sizeOf(b.page_size);
      return { ...b, size, cover: pageHtml(booklets.parseLayout(b.coverJson), size) };
    });
    view(res, 'booklets', {
      title: 'Flyers/Booklets',
      booklets: list,
      sizes: Object.values(booklets.SIZES),
      starters: booklets.STARTERS.map((s) => ({ key: s.key, title: s.title })),
      coverDesigns: booklets.COVER_DESIGNS.map((d) => ({ key: d.key, name: d.name })),
      notice: req.query.notice || null,
      error: req.query.error || null,
    });
  });

  router.post('/new', async (req, res) => {
    const starter = booklets.STARTERS.find((s) => s.key === req.body.starter);
    const flyer = req.body.starter === 'flyer';
    // "cover:<design>:<tone>" - one of the cover designs.
    const coverPick = /^cover:([a-z]+):(cream|white)$/.exec(String(req.body.starter || ''));
    const coverDesign = coverPick && booklets.COVER_DESIGNS.find((d) => d.key === coverPick[1]);
    const id = await booklets.createBooklet({
      title: req.body.title || (starter ? starter.title : flyer ? 'New Flyer' : coverDesign ? coverDesign.name : 'New Booklet'),
      size: req.body.size,
      starterKey: starter ? starter.key : null,
      layouts: flyer ? [booklets.pageTemplates(req.body.size).find((t) => t.name === 'Flyer').layout]
        : coverDesign ? booklets.coverStartPages(req.body.size, coverDesign.key, coverPick[2], req.body.title) : null,
    });
    res.redirect(`${base}/${id}`);
  });

  router.get('/:id', async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    const size = booklets.sizeOf(booklet.page_size);
    const pages = await booklets.getPages(booklet.id);
    const requested = parseInt(req.query.page, 10);
    const current = pages.find((p) => p.id === requested) || pages[0];
    view(res, 'booklet-editor', {
      title: booklet.title,
      booklet,
      size,
      sizes: Object.values(booklets.SIZES),
      pages: pages.map((p) => ({ ...p, preview: pageHtml(p.layout, size) })),
      currentPageId: current ? current.id : null,
      openDesigner: req.query.open === '1',
      bookletDataJson: JSON.stringify({
        basePath: `${base}/${booklet.id}`,
        width: size.width,
        height: size.height,
        sizeLabel: `${size.widthIn} × ${size.heightIn} in`,
        pages: pages.map((p) => ({ id: p.id, number: p.number, layout: p.layout })),
        pageTemplates: booklets.pageTemplates(size.key),
        fontFamilies: FONT_FAMILIES,
        shapeTypes: SHAPE_TYPES,
      }).replace(/</g, '\\u003c'),
      notice: req.query.notice || null,
      error: req.query.error || null,
    });
  });

  router.post('/:id/settings', async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    await booklets.updateBooklet(booklet.id, { title: req.body.title, size: req.body.size });
    back(res, `/${booklet.id}`, 'Booklet saved.');
  });

  router.post('/:id/duplicate', async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    const id = await booklets.duplicateBooklet(booklet.id);
    back(res, `/${id}`, 'Copy made.');
  });

  router.post('/:id/delete', async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    await booklets.deleteBooklet(booklet.id);
    back(res, '', `"${booklet.title}" deleted.`);
  });

  // The designer saves one page at a time.
  router.post('/:id/pages/:pageId', async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    const layout = booklets.cleanLayout(req.body.layout);
    if (!layout) return res.status(400).json({ ok: false, message: 'Invalid page.' });
    const ok = await booklets.savePage(booklet.id, parseInt(req.params.pageId, 10) || 0, layout);
    res.status(ok ? 200 : 404).json({ ok });
  });

  // Add, duplicate, delete or move a page (designer menu and page strip).
  router.post('/:id/pages/:pageId/action', async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    const pageId = await booklets.pageAction(booklet.id, parseInt(req.params.pageId, 10) || 0, String(req.body.action || ''));
    if (req.accepts(['html', 'json']) === 'json') return res.json({ ok: !!pageId, pageId });
    res.redirect(`${base}/${booklet.id}?page=${pageId || ''}`);
  });

  router.post('/:id/image', uploadImage.single('image'), async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    if (!req.file) return res.status(400).json({ ok: false, message: 'Choose a picture to upload.' });
    const key = await saveUpload({ client: storageClient, bucket: IMAGE_BUCKET, localDir: IMAGE_DIR, buffer: req.file.buffer, originalName: req.file.originalname, contentType: req.file.mimetype });
    res.json({ ok: true, url: storageClient ? publicUrl(IMAGE_BUCKET, key) : `/uploads/booklets/${key}` });
  });

  // "Be able to upload pdf or word doc pages to fill in the information
  // for booklets." A Word file's headings, paragraphs and lists flow onto
  // new designed pages; a PDF is read in the browser (public/js/booklet-
  // import.js) and arrives at /import-blocks below.
  async function addImported(booklet, layouts, mode) {
    if (!layouts.length) return 0;
    if (mode === 'replace') {
      const old = await booklets.getPages(booklet.id);
      await booklets.insertPages(booklet.id, layouts);
      for (const p of old) await require('../db').prepare('DELETE FROM booklet_pages WHERE id = ?').run(p.id);
    } else {
      await booklets.insertPages(booklet.id, layouts);
    }
    return layouts.length;
  }

  router.post('/:id/import', uploadDoc.single('file'), async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    if (!req.file) return back(res, `/${booklet.id}`, 'Choose a Word (.docx) file to import. PDFs are read in your browser - try again with the page fully loaded.', 'error');
    let blocks;
    try {
      const mammoth = require('mammoth');
      const result = await mammoth.convertToHtml({ buffer: Buffer.from(req.file.buffer) });
      blocks = booklets.blocksFromHtml(result.value);
    } catch {
      return back(res, `/${booklet.id}`, "That Word file couldn't be read. Save it as .docx and try again.", 'error');
    }
    const size = booklets.sizeOf(booklet.page_size);
    const count = await addImported(booklet, blocks.length ? booklets.flowPages(size, blocks, { footer: booklet.title }) : [], req.body.mode);
    if (!count) return back(res, `/${booklet.id}`, 'No text was found in that file.', 'error');
    back(res, `/${booklet.id}`, `Imported ${count} page${count === 1 ? '' : 's'} from ${req.file.originalname}.`);
  });

  router.post('/:id/import-blocks', async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    const size = booklets.sizeOf(booklet.page_size);
    const layouts = Array.isArray(req.body.pictures) && req.body.pictures.length
      ? booklets.picturePages(size, req.body.pictures)
      : booklets.flowPages(size, booklets.cleanBlocks(req.body.blocks), { footer: booklet.title });
    const count = await addImported(booklet, layouts, req.body.mode);
    res.json({ ok: count > 0, count, message: count ? `Imported ${count} page${count === 1 ? '' : 's'}.` : 'Nothing could be read from that file.' });
  });

  // Print preview and PDF. layout=booklet puts a half page booklet two
  // pages per sheet in fold order (print both sides, flip on short edge).
  async function printLocals(booklet, layoutMode) {
    const size = booklets.sizeOf(booklet.page_size);
    const pages = (await booklets.getPages(booklet.id)).map((p) => pageHtml(p.layout, size));
    const imposed = layoutMode === 'booklet' && size.key === 'half';
    return {
      title: booklet.title,
      booklet,
      size,
      imposed,
      pages,
      spreads: imposed ? booklets.bookletSpreads(pages.length) : null,
      base,
    };
  }

  router.get('/:id/print', async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    res.render('booklet-print', { ...(await printLocals(booklet, req.query.layout)), pdfHref: `${base}/${booklet.id}/pdf${req.query.layout === 'booklet' ? '?layout=booklet' : ''}` });
  });

  router.get('/:id/pdf', async (req, res) => {
    const booklet = await loadBooklet(req, res);
    if (!booklet) return;
    try {
      const locals = await printLocals(booklet, req.query.layout);
      const pdf = await renderViewToPdf(req, 'booklet-print', { ...locals, forPdf: true });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameFor(booklet, locals.imposed ? ' (print booklet)' : '')}"`);
      res.send(Buffer.from(pdf));
    } catch (err) {
      console.error('Booklet PDF failed:', err.message);
      back(res, `/${booklet.id}`, "The PDF couldn't be made right now. Use Print and choose Save as PDF instead.", 'error');
    }
  });

  return router;
}

module.exports = { makeBookletRouter };
