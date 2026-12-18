// SMS/text notification framework (Community & Commerce track, item 11).
// Shares one underlying "notification" concept with the in-app
// Notification Center, per the handoff's own suggestion, rather than
// being two unrelated systems: notify() is the single entry point every
// other feature calls (see routes/events.js's registration handler,
// routes/forums.js's reply handler, utils/newsletter.js's markSent()),
// and it always creates the in-app notification (the Notification
// Center's own data) plus attempts whatever other channels apply.
const db = require('../db');
const smsProvider = require('./smsProvider');
const emailProvider = require('./emailProvider');
const pushProvider = require('./pushProvider');

async function listTypes() {
  return db.prepare('SELECT * FROM notification_types ORDER BY label').all();
}

async function getType(key) {
  return db.prepare('SELECT * FROM notification_types WHERE key = ?').get(key);
}

// `push` left undefined keeps the type's current push setting (callers
// written before push existed only pass email/sms).
async function setAutoSend(key, { email, sms, push }) {
  await db.prepare('UPDATE notification_types SET auto_send_email_enabled = ?, auto_send_sms_enabled = ? WHERE key = ?').run(email ? 1 : 0, sms ? 1 : 0, key);
  if (push !== undefined) await db.prepare('UPDATE notification_types SET auto_send_push_enabled = ? WHERE key = ?').run(push ? 1 : 0, key);
}

// Merges an account's stored overrides onto the "enabled by default"
// baseline - see the migration's own comment on notification_preferences
// for why only overrides are stored.
async function preferencesForAccount(accountId) {
  const types = await listTypes();
  const overrides = await db.prepare('SELECT * FROM notification_preferences WHERE member_account_id = ?').all(accountId);
  return types.map((type) => ({
    type,
    email: overrides.find((o) => o.type_key === type.key && o.channel === 'email')?.enabled ?? 1,
    sms: overrides.find((o) => o.type_key === type.key && o.channel === 'sms')?.enabled ?? 1,
    // Push to the member's own devices (utils/pushProvider.js) - only
    // reaches devices where they've turned push on.
    push: overrides.find((o) => o.type_key === type.key && o.channel === 'push')?.enabled ?? 1,
  }));
}

async function setPreference(accountId, typeKey, channel, enabled) {
  await db
    .prepare(
      `INSERT INTO notification_preferences (member_account_id, type_key, channel, enabled) VALUES (?, ?, ?, ?)
       ON CONFLICT (member_account_id, type_key, channel) DO UPDATE SET enabled = excluded.enabled`
    )
    .run(accountId, typeKey, channel, enabled ? 1 : 0);
}

async function accountPrefersChannel(accountId, typeKey, channel) {
  const row = await db.prepare('SELECT enabled FROM notification_preferences WHERE member_account_id = ? AND type_key = ? AND channel = ?').get(accountId, typeKey, channel);
  return row ? row.enabled === 1 : true;
}

async function recordDelivery(notificationId, channel, result) {
  await db.prepare('INSERT INTO notification_deliveries (notification_id, channel, status, detail) VALUES (?, ?, ?, ?)').run(notificationId, channel, result.status, result.detail);
}

// The single entry point every feature calls to generate a
// notification. Always creates the in-app notification. Email and SMS
// are each attempted only when the type's own auto-send flag for that
// channel is on AND the recipient hasn't opted out of that channel for
// this type - a Main Admin can turn off just email (or just text) for a
// type without touching the other channel.
// Email campaigns only go out by email and text messages only by text -
// otherwise every "text" would also arrive as an email and every email's
// full HTML would be texted.
const CHANNELS_SKIPPED_FOR_TYPE = {
  email_campaign: { sms: 'Email campaigns are only sent by email.' },
  text_message: { email: 'Text messages are only sent by text.' },
};

// Links in emails and texts must be full URLs. Netlify sets URL to the
// site's address; SITE_URL can override it.
function absoluteUrl(linkUrl) {
  if (!linkUrl) return null;
  if (/^https?:\/\//i.test(linkUrl)) return linkUrl;
  const base = (process.env.SITE_URL || process.env.URL || '').replace(/\/+$/, '');
  return base && linkUrl.startsWith('/') ? base + linkUrl : null;
}

// A short plain-text version for a text message: no HTML, and long
// messages are cut down with a link to read the rest.
function smsText(typeKey, title, body, linkUrl) {
  const plain = emailProvider.htmlToText(body || '').replace(/\s+/g, ' ').trim();
  let text = typeKey === 'text_message' ? plain : (title ? `${title}: ${plain}` : plain);
  const link = absoluteUrl(linkUrl) || absoluteUrl('/notifications');
  const limit = typeKey === 'text_message' ? 1000 : 300;
  if (text.length > limit) text = text.slice(0, limit - 1).trimEnd() + '…' + (link ? ` Read more: ${link}` : '');
  else if (linkUrl && link) text += ` ${link}`;
  return text;
}

// forceEmail: an email an admin wrote and sent on purpose (Communication >
// Email, an "Email member a copy" box) - it goes by email even when the
// type's auto-send or the member's own preference for it is off.
async function notify(accountId, typeKey, { title, body, linkUrl = null, mediaUrl = null, replyTo = null, from = null, forceEmail = false } = {}) {
  const type = await getType(typeKey);
  if (!type) throw new Error(`Unknown notification type: ${typeKey}`);

  const info = await db.prepare('INSERT INTO notifications (member_account_id, type_key, title, body, link_url) VALUES (?, ?, ?, ?, ?)').run(accountId, typeKey, title, body, linkUrl);
  const notificationId = info.lastInsertRowid;
  await recordDelivery(notificationId, 'in_app', { status: 'sent', detail: null });

  const account = await db.prepare('SELECT ma.email, m.phone FROM member_accounts ma LEFT JOIN members m ON m.id = ma.member_id WHERE ma.id = ?').get(accountId);

  const skipped = CHANNELS_SKIPPED_FOR_TYPE[typeKey] || {};

  if (skipped.email) {
    await recordDelivery(notificationId, 'email', { status: 'skipped', detail: skipped.email });
  } else if (forceEmail || (type.auto_send_email_enabled && (await accountPrefersChannel(accountId, typeKey, 'email')))) {
    await recordDelivery(notificationId, 'email', await emailProvider.send(account?.email, title, body, { linkUrl: absoluteUrl(linkUrl), replyTo, from }));
  } else {
    await recordDelivery(notificationId, 'email', {
      status: 'skipped',
      detail: type.auto_send_email_enabled ? 'Recipient opted out of this notification type by email.' : 'Auto-send by email is turned off for this notification type.',
    });
  }
  if (skipped.sms) {
    await recordDelivery(notificationId, 'sms', { status: 'skipped', detail: skipped.sms });
  } else if (type.auto_send_sms_enabled && (await accountPrefersChannel(accountId, typeKey, 'sms'))) {
    await recordDelivery(notificationId, 'sms', await smsProvider.send(account?.phone, smsText(typeKey, title, body, linkUrl), mediaUrl));
  } else {
    await recordDelivery(notificationId, 'sms', {
      status: 'skipped',
      detail: type.auto_send_sms_enabled ? 'Recipient opted out of this notification type by SMS.' : 'Auto-send by SMS is turned off for this notification type.',
    });
  }

  if (type.auto_send_push_enabled !== 0 && (await accountPrefersChannel(accountId, typeKey, 'push'))) {
    let result;
    try {
      result = await pushProvider.sendToAccount(accountId, { title, body, linkUrl });
    } catch (err) {
      result = { status: 'failed', detail: `Push failed: ${err.message}`.slice(0, 500) };
    }
    await recordDelivery(notificationId, 'push', result);
  } else {
    await recordDelivery(notificationId, 'push', {
      status: 'skipped',
      detail: type.auto_send_push_enabled === 0 ? 'Auto-send by push is turned off for this notification type.' : 'Recipient opted out of this notification type by push.',
    });
  }

  return notificationId;
}

// typeKey filter added for the Parent home page's own Announcements
// section (routes/parent-portal.js) - every other existing caller
// (routes/notifications.js's own /notifications page) omits it and keeps
// seeing every type mixed together, unchanged.
async function listForAccount(accountId, { unreadOnly = false, typeKey = null } = {}) {
  if (typeKey) {
    return unreadOnly
      ? db.prepare('SELECT * FROM notifications WHERE member_account_id = ? AND type_key = ? AND read_at IS NULL ORDER BY created_at DESC').all(accountId, typeKey)
      : db.prepare('SELECT * FROM notifications WHERE member_account_id = ? AND type_key = ? ORDER BY created_at DESC').all(accountId, typeKey);
  }
  return unreadOnly
    ? db.prepare('SELECT * FROM notifications WHERE member_account_id = ? AND read_at IS NULL ORDER BY created_at DESC').all(accountId)
    : db.prepare('SELECT * FROM notifications WHERE member_account_id = ? ORDER BY created_at DESC').all(accountId);
}

async function unreadCount(accountId) {
  return Number((await db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE member_account_id = ? AND read_at IS NULL').get(accountId)).c);
}

async function markRead(accountId, notificationId) {
  await db.prepare('UPDATE notifications SET read_at = now_text() WHERE id = ? AND member_account_id = ? AND read_at IS NULL').run(notificationId, accountId);
}

async function markAllRead(accountId) {
  await db.prepare('UPDATE notifications SET read_at = now_text() WHERE member_account_id = ? AND read_at IS NULL').run(accountId);
}

module.exports = {
  listTypes,
  getType,
  setAutoSend,
  preferencesForAccount,
  setPreference,
  notify,
  listForAccount,
  unreadCount,
  markRead,
  markAllRead,
};
