// A real request: "All of the pdfs should be viewable on that page too...
// Currently you click on the document and it shows another button that
// says download pdf. The document should already be an image view." An
// <iframe> of a PDF only displays where the browser has its own PDF
// viewer - phones (Android Chrome, many in-app browsers) show a bare
// "Download PDF" button instead. This draws every page of the PDF as a
// plain image right on the page, with pdf.js (public/js/vendor/pdfjs, kept
// in the app rather than loaded from another site), so it looks the same
// on every device and prints as real pages.
//
// Markup (views/partials/pdf-pages.ejs): <div data-pdf-pages data-src=
// "<url>" data-title="<title>">. If anything fails (an old browser, a
// damaged file) it falls back to the old <iframe> plus an Open link.
// window.pdfPagesReady resolves once every viewer on the page has drawn,
// so a Print button can wait for the pages before printing.
(function () {
  var LIB = '/js/vendor/pdfjs/pdf.min.js';
  var WORKER = '/js/vendor/pdfjs/pdf.worker.min.js';
  var libPromise = null;

  function loadLib() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = LIB;
      s.onload = function () {
        if (!window.pdfjsLib) return reject(new Error('pdf.js missing'));
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER;
        resolve(window.pdfjsLib);
      };
      s.onerror = function () { reject(new Error('pdf.js failed to load')); };
      document.head.appendChild(s);
    });
    return libPromise;
  }

  function fallback(el, src, title) {
    el.innerHTML = '';
    var wrap = document.createElement('div');
    wrap.className = 'document-view-frame-wrap';
    var frame = document.createElement('iframe');
    frame.className = 'document-view-frame';
    frame.src = src;
    frame.title = title || 'Document';
    wrap.appendChild(frame);
    var p = document.createElement('p');
    p.className = 'hint';
    var a = document.createElement('a');
    a.href = src;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'Open the document';
    p.appendChild(document.createTextNode("Can't see it? "));
    p.appendChild(a);
    el.appendChild(wrap);
    el.appendChild(p);
  }

  function canvasToUrl(canvas) {
    return new Promise(function (resolve) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) { resolve(blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png')); }, 'image/png');
      } else {
        resolve(canvas.toDataURL('image/png'));
      }
    });
  }

  function render(el) {
    var src = el.getAttribute('data-src');
    var title = el.getAttribute('data-title') || 'Document';
    var status = el.querySelector('[data-pdf-status]');
    return loadLib()
      .then(function (lib) { return lib.getDocument({ url: src, disableRange: true, disableStream: true }).promise; })
      .then(function (pdf) {
        // Sharp on a phone or a retina screen without drawing a huge
        // bitmap: about 1600px across at most.
        var cssWidth = Math.max(320, Math.min(el.clientWidth || 800, 900));
        var targetWidth = Math.min(1600, Math.round(cssWidth * Math.max(1.5, window.devicePixelRatio || 1)));
        var chain = Promise.resolve();
        var pages = document.createElement('div');
        pages.className = 'pdf-pages-list';
        for (var n = 1; n <= pdf.numPages; n++) {
          (function (num) {
            chain = chain.then(function () {
              return pdf.getPage(num).then(function (page) {
                var base = page.getViewport({ scale: 1 });
                var viewport = page.getViewport({ scale: targetWidth / base.width });
                var canvas = document.createElement('canvas');
                canvas.width = Math.round(viewport.width);
                canvas.height = Math.round(viewport.height);
                var ctx = canvas.getContext('2d');
                ctx.fillStyle = '#fff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                return page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function () {
                  return canvasToUrl(canvas);
                }).then(function (url) {
                  var img = document.createElement('img');
                  img.className = 'pdf-page-image';
                  img.src = url;
                  img.alt = title + ' - page ' + num + ' of ' + pdf.numPages;
                  img.width = canvas.width;
                  img.height = canvas.height;
                  pages.appendChild(img);
                  if (num === 1) {
                    if (status) status.remove();
                    el.appendChild(pages);
                  }
                });
              });
            });
          })(n);
        }
        return chain;
      })
      .catch(function () {
        fallback(el, src, title);
      });
  }

  var viewers = Array.prototype.slice.call(document.querySelectorAll('[data-pdf-pages]'));
  window.pdfPagesReady = Promise.all(viewers.map(render));
})();
