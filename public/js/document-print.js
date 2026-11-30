// Print button on a document's print preview (views/document-print.ejs).
// A PDF is drawn on the page as page images (public/js/pdf-pages.js), so
// printing the page prints the real pages - it just waits until they've
// all been drawn first. A .docx sheet prints as a normal page.
(function () {
  function printDocument() {
    var ready = window.pdfPagesReady || Promise.resolve();
    ready.then(function () { window.print(); });
  }

  document.querySelectorAll('[data-document-print]').forEach(function (btn) {
    btn.addEventListener('click', printDocument);
  });
})();
