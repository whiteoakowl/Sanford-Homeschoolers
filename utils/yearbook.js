// A real request: "Photos tab should be Photos/Yearbook. There should be a
// subpage for photos and subpage for yearbook. Yearbook has a description
// and link to order yearbook. Photo albums link for family photos for
// yearbook." Main Admin sets these under Photos > Yearbook; members see
// them on /photos/yearbook.
const { appSetting, setAppSetting } = require('./appSettings');

const KEYS = { description: 'yearbook_description', orderUrl: 'yearbook_order_url', albumId: 'yearbook_album_id' };

async function getYearbookSettings() {
  const albumId = parseInt(await appSetting(KEYS.albumId, ''), 10);
  return {
    description: (await appSetting(KEYS.description, '')) || '',
    orderUrl: (await appSetting(KEYS.orderUrl, '')) || '',
    albumId: Number.isNaN(albumId) ? null : albumId,
  };
}

// Only http(s) links are kept for the order button.
function cleanUrl(raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

async function saveYearbookSettings({ description, orderUrl, albumId }) {
  await setAppSetting(KEYS.description, String(description || '').trim());
  await setAppSetting(KEYS.orderUrl, cleanUrl(orderUrl));
  const id = parseInt(albumId, 10);
  await setAppSetting(KEYS.albumId, Number.isNaN(id) ? '' : String(id));
}

module.exports = { getYearbookSettings, saveYearbookSettings, cleanUrl };
