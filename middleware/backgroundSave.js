// A real request: "All features across the entire site. All portals,
// should save things in the background instead of refreshing the page."
// public/js/background-save.js sends every POST form with an
// X-Background-Save header. For those requests a redirect is sent back
// as JSON ({ backgroundRedirect: url }) instead of a 302, so the browser
// decides what to do: refresh the current page's content in place when
// the redirect points back at the same page, or go to the new page (a
// different page, a payment page) as before. Plain form posts (no
// header, JavaScript off) still get the normal redirect.
module.exports = function backgroundSave(req, res, next) {
  if (req.method !== 'POST' || req.get('X-Background-Save') !== '1') return next();
  res.redirect = function backgroundRedirect(statusOrUrl, maybeUrl) {
    let url = typeof statusOrUrl === 'number' ? maybeUrl : statusOrUrl;
    if (url === 'back') url = req.get('Referrer') || '/';
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ backgroundRedirect: String(url || '/') });
  };
  next();
};
