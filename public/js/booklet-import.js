// Booklet "Fill From a Word Document or PDF" (views/booklet-editor.ejs).
// A Word file posts straight to the server. A PDF is read here with
// pdf.js: either its text (sorted into headings, paragraphs and bullets
// by font size) or each page drawn as a picture, uploaded, and added as
// its own page.
(function () {
  const form = document.getElementById('booklet-import-form');
  if (!form) return;
  const fileInput = form.querySelector('input[type="file"]');
  const pdfOnly = form.querySelector('[data-pdf-only]');
  const status = form.querySelector('[data-import-status]');
  const submitBtn = form.querySelector('button[type="submit"]');
  const PDFJS = '/js/vendor/pdfjs/pdf.min.js';
  const WORKER = '/js/vendor/pdfjs/pdf.worker.min.js';

  const isPdf = (file) => !!file && (/\.pdf$/i.test(file.name) || file.type === 'application/pdf');
  const say = (msg) => { status.textContent = msg; };

  fileInput.addEventListener('change', () => { pdfOnly.hidden = !isPdf(fileInput.files[0]); });

  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = PDFJS;
      s.onload = () => {
        if (!window.pdfjsLib) return reject(new Error('pdf.js missing'));
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER;
        resolve(window.pdfjsLib);
      };
      s.onerror = () => reject(new Error('pdf.js failed to load'));
      document.head.appendChild(s);
    });
  }

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' },
      body: JSON.stringify(body),
    });
    return res.json();
  }

  // Lines of text -> blocks. The most common font size is body text;
  // clearly bigger lines are headings; lines starting with a bullet mark
  // are list items; a gap bigger than a line starts a new paragraph.
  function linesToBlocks(pages) {
    const sizes = {};
    pages.forEach((lines) => lines.forEach((l) => { const k = Math.round(l.size); sizes[k] = (sizes[k] || 0) + l.text.length; }));
    const body = Number(Object.keys(sizes).sort((a, b) => sizes[b] - sizes[a])[0] || 12);
    const blocks = [];
    pages.forEach((lines, pageIndex) => {
      let para = null;
      let lastY = null;
      const flush = () => { if (para) blocks.push({ type: 'para', text: para.join(' ').replace(/-\s+(?=[a-z])/g, '') }); para = null; };
      lines.forEach((l) => {
        const t = l.text.trim();
        if (!t) return;
        const bullet = /^([•●▪◦‣\-*–]|\d{1,2}[.)])\s+/.exec(t);
        const gap = lastY !== null ? l.y - lastY : 0;
        lastY = l.y;
        if (l.size >= body * 1.5 && t.length < 120) { flush(); blocks.push({ type: 'heading', text: t }); return; }
        if (l.size >= body * 1.15 && t.length < 120) { flush(); blocks.push({ type: 'subheading', text: t }); return; }
        if (bullet) { flush(); blocks.push({ type: 'bullet', text: t.slice(bullet[0].length) }); return; }
        if (para && gap > l.size * 1.8) flush();
        if (!para && blocks.length && blocks[blocks.length - 1].type === 'bullet' && gap <= l.size * 1.5 && !/^[A-Z]/.test(t)) {
          blocks[blocks.length - 1].text += ' ' + t;
          return;
        }
        (para = para || []).push(t);
      });
      flush();
      if (pageIndex < pages.length - 1) blocks.push({ type: 'pagebreak' });
    });
    // Page breaks from the PDF only matter before a heading.
    return blocks.filter((b, i) => b.type !== 'pagebreak' || (blocks[i + 1] && blocks[i + 1].type === 'heading'));
  }

  async function pdfLines(pdf) {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n += 1) {
      say('Reading page ' + n + ' of ' + pdf.numPages + '…');
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const rows = [];
      content.items.forEach((it) => {
        if (!it.str) return;
        const y = -it.transform[5];
        const size = Math.hypot(it.transform[2], it.transform[3]) || it.height || 12;
        let row = rows.find((r) => Math.abs(r.y - y) < size * 0.5);
        if (!row) { row = { y, size, parts: [] }; rows.push(row); }
        row.size = Math.max(row.size, size);
        row.parts.push({ x: it.transform[4], str: it.str });
      });
      rows.sort((a, b) => a.y - b.y);
      pages.push(rows.map((r) => ({ y: r.y, size: r.size, text: r.parts.sort((a, b) => a.x - b.x).map((p) => p.str).join('').replace(/\s+/g, ' ') })));
    }
    return pages;
  }

  async function pdfPictures(pdf) {
    const width = Number(form.dataset.width) || 528;
    const urls = [];
    for (let n = 1; n <= pdf.numPages; n += 1) {
      say('Uploading page ' + n + ' of ' + pdf.numPages + '…');
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      // About 200 dpi for the booklet's page width.
      const scale = Math.min(4, (width / 96) * 200 / base.width);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.88));
      const fd = new FormData();
      fd.append('image', blob, 'pdf-page-' + n + '.jpg');
      const res = await fetch(form.dataset.imageUrl, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-CSRF-Token': window.CSRF_TOKEN || '' }, body: fd });
      const data = await res.json();
      if (!data.ok) throw new Error(data.message || 'upload failed');
      urls.push(data.url);
    }
    return urls;
  }

  form.addEventListener('submit', async (e) => {
    const file = fileInput.files[0];
    if (!isPdf(file)) { say('Importing…'); return; }
    e.preventDefault();
    const mode = (form.querySelector('input[name="mode"]:checked') || {}).value || 'append';
    if (mode === 'replace' && !confirm('Replace all pages of this booklet with the PDF?')) return;
    const asPictures = ((form.querySelector('input[name="pdfAs"]:checked') || {}).value) === 'pictures';
    submitBtn.disabled = true;
    try {
      const pdfjs = await loadPdfJs();
      const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
      let body;
      if (asPictures) body = { mode, pictures: await pdfPictures(pdf) };
      else {
        const blocks = linesToBlocks(await pdfLines(pdf));
        if (!blocks.length) { say('No text was found in that PDF. Try "Exact page pictures" instead.'); submitBtn.disabled = false; return; }
        body = { mode, blocks };
      }
      say('Adding pages…');
      const data = await postJson(form.dataset.blocksUrl, body);
      if (!data.ok) { say(data.message || "Couldn't import that PDF."); submitBtn.disabled = false; return; }
      window.location.href = window.location.pathname + '?notice=' + encodeURIComponent(data.message);
    } catch (err) {
      say("That PDF couldn't be read. " + (err && err.message ? '(' + err.message + ')' : ''));
      submitBtn.disabled = false;
    }
  });
  form.addEventListener('submit', (e) => {
    if (e.defaultPrevented) return;
    const mode = (form.querySelector('input[name="mode"]:checked') || {}).value;
    if (mode === 'replace' && !confirm('Replace all pages of this booklet with the Word document?')) e.preventDefault();
  });
}());
