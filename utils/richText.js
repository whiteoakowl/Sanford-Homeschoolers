// A real request: "Description box should be like creating a real
// document. Formatting titles, paragraphs, sections, click expand to edit
// in more realistic document editing" - for every Description box. Those
// boxes now save the shared editor's HTML (public/js/rich-description.js),
// while older rows still hold plain text typed into a bare <textarea>.
// These two helpers let any page show either kind correctly:
//   richText(v)  - formatted HTML, always run through the editor's own
//                  sanitizer; plain text is escaped and keeps its line
//                  breaks as paragraphs.
//   plainText(v) - one line of text for table cells, cards, attributes,
//                  emails and exports (tags dropped only when the value
//                  is editor HTML, so a plain "a < b" survives).
const { sanitizePostBody } = require('./sanitizeHtml');

const EDITOR_HTML = /^\s*<(p|h[1-6]|ul|ol|div|blockquote|table|hr|pre|img|iframe)[\s>/]/i;

function looksLikeEditorHtml(value) {
  return EDITOR_HTML.test(String(value || ''));
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function plainToHtml(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!t) return '';
  return t
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br />')}</p>`)
    .join('');
}

function isEmptyHtml(html) {
  return !String(html || '')
    .replace(/<(img|iframe|hr|table)\b/gi, 'x')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|\s/g, '');
}

function richText(value) {
  if (value == null || value === '') return '';
  if (!looksLikeEditorHtml(value)) return plainToHtml(value);
  const clean = sanitizePostBody(String(value));
  return isEmptyHtml(clean) ? '' : clean;
}

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&');
}

function plainText(value) {
  if (value == null) return '';
  const s = String(value);
  if (!looksLikeEditorHtml(s)) return s;
  return decodeEntities(
    s
      .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/(p|h[1-6]|li|div|blockquote|tr)>|<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { richText, plainText, looksLikeEditorHtml, plainToHtml };
