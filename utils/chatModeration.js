// Chat moderation for chat groups and chat rooms (forum_categories). A
// real request: "Add moderation settings to chat room and chat groups. Be
// able to select words that trigger a notification to the moderator.
// Immediately lock the chat room or group if the trigger words is said.
// Lock it to where curse words can't be used."
//
// Per chat (set on its Edit page, routes/admin-forums.js):
//   - block_profanity: messages with a curse word aren't posted.
//   - blocked_words: extra words/phrases this chat refuses too.
//   - trigger_words: words/phrases that lock the chat at once (nobody but
//     a moderator can post) and alert the chat's moderators. The message
//     is kept, hidden, so a moderator can read it.
// routes/forums.js runs every new thread, reply and edit through check().
const db = require('../db');
const notifications = require('./notifications');

// Built-in curse words. Each one also matches stretched spellings
// ("fuuuck"), look-alike characters ("sh1t", "@ss"), spaced-out letters
// ("f u c k") and common endings (-s, -ed, -ing, -er).
const PROFANITY = [
  'fuck', 'motherfucker', 'shit', 'bullshit', 'bitch', 'bastard', 'ass', 'asshole', 'arse', 'dumbass', 'jackass', 'badass',
  'damn', 'goddamn', 'dammit', 'crap', 'crappy', 'piss', 'dick', 'dickhead', 'cock', 'cunt', 'pussy', 'slut', 'whore', 'douche',
  'douchebag', 'twat', 'wanker', 'bollocks', 'wtf', 'stfu', 'omfg', 'fml', 'nigger', 'nigga', 'faggot', 'fag',
  'retard', 'retarded', 'tranny', 'spic', 'kike',
];
// Inside another word these are still a curse word ("shithead",
// "fuckface"); every other word only counts on its own, so "class",
// "assignment", "cocktail" or "Dickens" are fine.
const ANYWHERE = ['fuck', 'shit', 'bitch', 'nigger', 'faggot'];
const ENDINGS = '(?:s|es|ed|er|ers|ing|in|head|face|hole)?';

// Words a Main Admin can tick on a chat's Edit page as trigger words.
const SUGGESTED_TRIGGERS = [
  'kill myself', 'suicide', 'hurt myself', 'self harm', 'cutting', 'kill you', 'gun', 'bomb', 'drugs', 'vape',
  'home address', 'phone number', 'meet up', 'send pics', 'nudes', 'bully',
];

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '|': 'l', '+': 't' };

// Plain lowercase words from a message (HTML tags and entities removed,
// look-alike characters swapped back). Runs of single letters ("f u c k",
// "f.u.c.k") are also joined into one extra word.
function words(text) {
  const plain = String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#?\w+;/g, ' ')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
  const tokens = plain
    .split(/\s+/)
    .map((t) => t.replace(/[0-9@$!|+]/g, (c) => LEET[c] || c).replace(/[^a-z']/g, '').replace(/'/g, ''))
    .filter(Boolean);
  const joined = [];
  const letters = plain.split(/[^a-z0-9@$]+/).filter(Boolean);
  let run = '';
  for (const piece of letters) {
    if (piece.length === 1) run += LEET[piece] || piece;
    else {
      if (run.length >= 3) joined.push(run);
      run = '';
    }
  }
  if (run.length >= 3) joined.push(run);
  return { tokens: tokens.concat(joined), phrase: ` ${tokens.join(' ')} ` };
}

function stretchy(word) {
  return word.split('').map((c) => `${c}+`).join('');
}

const PROFANITY_RES = PROFANITY.map((w) => ({ word: w, re: new RegExp(`^${stretchy(w)}${ENDINGS}$`) }));
const ANYWHERE_RES = ANYWHERE.map((w) => ({ word: w, re: new RegExp(stretchy(w)) }));

function findProfanity(text) {
  const { tokens } = words(text);
  for (const t of tokens) {
    const hit = PROFANITY_RES.find((p) => p.re.test(t)) || ANYWHERE_RES.find((p) => p.re.test(t));
    if (hit) return hit.word;
  }
  return null;
}

// "kill, Gun\nmeet up" -> ['kill', 'gun', 'meet up']
function parseWordList(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[\n,]+/);
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const clean = words(raw).phrase.trim();
    if (!clean || clean.length > 60) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(0, 200);
}

// First word/phrase from `list` used in the message. A single word also
// matches with a common ending ("bully" -> "bullying", "gun" -> "guns").
function findListed(text, list) {
  if (!list.length) return null;
  const { tokens, phrase } = words(text);
  for (const entry of list) {
    if (entry.includes(' ')) {
      if (phrase.includes(` ${entry} `)) return entry;
    } else {
      const re = new RegExp(`^${stretchy(entry)}(?:s|es|ed|ing|er|ers|y)?$`);
      if (tokens.some((t) => re.test(t))) return entry;
    }
  }
  return null;
}

// What to do with a message in this chat: { trigger } locks the chat,
// { blocked } refuses the message, {} lets it through.
function check(category, ...texts) {
  const text = texts.filter(Boolean).join(' \n ');
  const trigger = findListed(text, parseWordList(category.trigger_words));
  if (trigger) return { trigger };
  if (category.block_profanity) {
    const word = findProfanity(text);
    if (word) return { blocked: word };
  }
  const extra = findListed(text, parseWordList(category.blocked_words));
  if (extra) return { blocked: extra };
  return {};
}

const BLOCKED_MESSAGE = "Your message wasn't posted because it has a word that isn't allowed in this chat. Please reword it and try again.";
const LOCKED_MESSAGE = 'This chat is locked while a moderator takes a look. Please check back later.';

// Everyone who should hear about a trigger word: the chat's own assigned
// moderator, plus every account whose role can moderate all chats
// (manage_forum - Main Admin, and Co-op Admin if granted).
async function moderatorAccounts(category) {
  const rows = await db
    .prepare(
      `SELECT DISTINCT ma.id, (ma.member_id = ?) AS assigned FROM member_accounts ma
       WHERE ma.status = 'active' AND (
         ma.member_id = ?
         OR ma.id IN (
           SELECT mar.member_account_id FROM member_account_roles mar
           JOIN role_permissions rp ON rp.role_id = mar.role_id
           JOIN permissions p ON p.id = rp.permission_id AND p.key = 'manage_forum'
         )
       )`
    )
    .all(category.moderator_member_id || 0, category.moderator_member_id || 0);
  return rows.map((r) => ({ id: r.id, assigned: !!r.assigned && !!category.moderator_member_id }));
}

// Locks the chat for a trigger word and alerts its moderators.
async function lockForTrigger(category, { word, authorName, excerpt, threadId, actorAccountId }) {
  const reason = `"${word}" used by ${authorName || 'a member'}`;
  await db
    .prepare('UPDATE forum_categories SET moderation_locked = 1, moderation_locked_at = now_text(), moderation_lock_reason = ? WHERE id = ?')
    .run(reason, category.id);
  await db
    .prepare('INSERT INTO forum_moderation_actions (actor_account_id, action, target_type, target_id, detail) VALUES (?, ?, ?, ?, ?)')
    .run(actorAccountId || null, 'auto_lock', 'category', category.id, reason);
  const short = String(excerpt || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  for (const acct of await moderatorAccounts(category)) {
    if (acct.id === actorAccountId) continue;
    const link = acct.assigned
      ? threadId ? `/forums/threads/${threadId}` : `/forums/${category.id}`
      : threadId ? `/main-admin/forums/threads/${threadId}` : `/main-admin/forums/${category.id}/edit`;
    try {
      await notifications.notify(acct.id, 'chat_moderation_alert', {
        title: `Chat locked: ${category.name}`,
        body: `${authorName || 'A member'} used the trigger word "${word}", so "${category.name}" was locked. Message: "${short}". Open the chat to review it and unlock it.`,
        linkUrl: link,
      });
    } catch (err) {
      console.error('chat moderation alert failed', err);
    }
  }
}

async function unlock(categoryId, actorAccountId) {
  await db.prepare('UPDATE forum_categories SET moderation_locked = 0, moderation_locked_at = NULL, moderation_lock_reason = NULL WHERE id = ?').run(categoryId);
  await db
    .prepare('INSERT INTO forum_moderation_actions (actor_account_id, action, target_type, target_id, detail) VALUES (?, ?, ?, ?, ?)')
    .run(actorAccountId || null, 'moderation_unlock', 'category', categoryId, null);
}

async function saveSettings(categoryId, { blockProfanity, blockedWords, triggerWords }) {
  await db
    .prepare('UPDATE forum_categories SET block_profanity = ?, blocked_words = ?, trigger_words = ? WHERE id = ?')
    .run(blockProfanity ? 1 : 0, parseWordList(blockedWords).join('\n') || null, parseWordList(triggerWords).join('\n') || null, categoryId);
}

module.exports = {
  PROFANITY,
  SUGGESTED_TRIGGERS,
  BLOCKED_MESSAGE,
  LOCKED_MESSAGE,
  findProfanity,
  parseWordList,
  findListed,
  check,
  lockForTrigger,
  unlock,
  saveSettings,
  moderatorAccounts,
};
