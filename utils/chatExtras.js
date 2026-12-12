// Emoji reactions and polls for chat messages - a real request: "The live
// chat groups should look like this and should have the options for polls
// and emoji. Chat groups should also have polls and emojis." Tables:
// supabase/migrations/20261231490000_chat_reactions_polls.sql. Routes:
// routes/forums.js (react, polls, vote). Views: partials/chat-reactions,
// partials/chat-poll, partials/chat-emoji-picker.
const db = require('../db');
const { sanitizePostBody } = require('./sanitizeHtml');
const { formatChatDayAndTime } = require('./dates');

// The picker's groups. Reactions are limited to these (so a reaction is
// always one real emoji, never typed text).
const EMOJI_GROUPS = [
  { label: 'Smileys', emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '😉', '😍', '🥰', '😘', '😋', '😛', '😜', '🤪', '🤗', '🤭', '🫢', '🤫', '🤔', '😐', '😶', '🙄', '😏', '😮', '😯', '😲', '🥱', '😴', '😌', '😎', '🤓', '🥳', '🤩', '🫠', '😕', '😟', '😢', '😭', '😤', '😡', '🤯', '😳', '🥺', '😱', '🫣', '🤠', '😇'] },
  { label: 'Gestures', emojis: ['👍', '👎', '👏', '🙌', '👋', '🤝', '🙏', '💪', '✌️', '🤞', '👌', '🤙', '👀', '🫶', '✋', '☝️', '👆', '👇', '👉', '👈'] },
  { label: 'Hearts & Symbols', emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🤍', '💖', '💯', '✨', '⭐', '🌟', '🔥', '🎉', '🎊', '✅', '❌', '❗', '❓', '💡', '🔔', '📌', '📣', '💬'] },
  { label: 'Nature & Animals', emojis: ['🌸', '🌻', '🌈', '☀️', '🌧️', '❄️', '🍂', '🌳', '🐶', '🐱', '🐰', '🦊', '🐻', '🐼', '🐸', '🦋', '🐝', '🐞', '🐢', '🦉'] },
  { label: 'Food', emojis: ['🍎', '🍓', '🍌', '🍉', '🍕', '🍔', '🌮', '🍪', '🍩', '🧁', '🎂', '🍦', '🍿', '☕', '🥤', '🍋'] },
  { label: 'Activities & Things', emojis: ['🧩', '🎨', '📚', '✏️', '📝', '🎵', '🎸', '⚽', '🏀', '⚾', '🎮', '🏆', '🎁', '📷', '🚗', '✈️', '🏠', '🏫', '📅', '⏰', '🧪', '🔬', '🌎', '🎈'] },
];
const QUICK_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🙏'];
const ALL_EMOJIS = new Set([...QUICK_REACTIONS, ...EMOJI_GROUPS.flatMap((g) => g.emojis)]);

const MAX_POLL_OPTIONS = 10;
const MAX_POLL_TEXT = 200;

function isAllowedEmoji(emoji) {
  return typeof emoji === 'string' && ALL_EMOJIS.has(emoji);
}

// Adds the reaction, or takes it back off when this member already has it.
async function toggleReaction(postId, memberId, emoji) {
  const existing = await db.prepare('SELECT id FROM forum_post_reactions WHERE post_id = ? AND member_id = ? AND emoji = ?').get(postId, memberId, emoji);
  if (existing) {
    await db.prepare('DELETE FROM forum_post_reactions WHERE id = ?').run(existing.id);
  } else {
    await db.prepare('INSERT INTO forum_post_reactions (post_id, member_id, emoji) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(postId, memberId, emoji);
  }
}

function placeholders(ids) {
  return ids.map(() => '?').join(',');
}

// { postId: [{ emoji, count, mine, names }] } - in the order each emoji
// was first used on that message.
async function reactionsForPosts(postIds, selfMemberId) {
  const result = {};
  if (!postIds.length) return result;
  const rows = await db
    .prepare(
      `SELECT r.post_id, r.emoji, r.member_id, r.id, m.name
       FROM forum_post_reactions r LEFT JOIN members m ON m.id = r.member_id
       WHERE r.post_id IN (${placeholders(postIds)}) ORDER BY r.id`
    )
    .all(...postIds);
  rows.forEach((r) => {
    const list = (result[r.post_id] = result[r.post_id] || []);
    let entry = list.find((e) => e.emoji === r.emoji);
    if (!entry) {
      entry = { emoji: r.emoji, count: 0, mine: false, names: [] };
      list.push(entry);
    }
    entry.count += 1;
    if (r.name) entry.names.push(r.name);
    if (selfMemberId && r.member_id === selfMemberId) entry.mine = true;
  });
  return result;
}

function cleanText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, MAX_POLL_TEXT);
}

// The cleaned question and options, or an error message.
function validatePoll({ question, options }) {
  const q = cleanText(question);
  const opts = (Array.isArray(options) ? options : [options]).map(cleanText).filter(Boolean);
  const unique = [...new Set(opts.map((o) => o.toLowerCase()))];
  if (!q) return { error: 'Type a question for your poll.' };
  if (opts.length < 2) return { error: 'A poll needs at least 2 choices.' };
  if (opts.length > MAX_POLL_OPTIONS) return { error: `A poll can have up to ${MAX_POLL_OPTIONS} choices.` };
  if (unique.length !== opts.length) return { error: 'Each poll choice must be different.' };
  return { question: q, options: opts };
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Posts the poll as its own message in the thread. Returns the post id.
async function createPoll(threadId, memberId, accountId, { question, options, allowMultiple }) {
  const bodyHtml = sanitizePostBody(`<p>📊 ${escapeHtml(question)}</p>`);
  const post = await db.prepare('INSERT INTO forum_posts (thread_id, member_id, account_id, body_html) VALUES (?, ?, ?, ?) RETURNING id').get(threadId, memberId, accountId, bodyHtml);
  await db.prepare('UPDATE forum_threads SET updated_at = now_text() WHERE id = ?').run(threadId);
  const poll = await db.prepare('INSERT INTO forum_polls (post_id, question, allow_multiple) VALUES (?, ?, ?) RETURNING id').get(post.id, question, allowMultiple ? 1 : 0);
  for (let i = 0; i < options.length; i += 1) {
    await db.prepare('INSERT INTO forum_poll_options (poll_id, label, position) VALUES (?, ?, ?)').run(poll.id, options[i], i);
  }
  return post.id;
}

async function getPoll(pollId) {
  return db.prepare('SELECT pl.*, p.thread_id, p.status AS "postStatus" FROM forum_polls pl JOIN forum_posts p ON p.id = pl.post_id WHERE pl.id = ?').get(pollId);
}

// Replaces this member's vote with `optionIds` (only the poll's own
// options; one at most unless the poll allows several). An empty list
// takes the vote back.
async function vote(poll, memberId, optionIds) {
  const valid = new Set((await db.prepare('SELECT id FROM forum_poll_options WHERE poll_id = ?').all(poll.id)).map((o) => o.id));
  let chosen = [...new Set(optionIds.map((id) => parseInt(id, 10)).filter((id) => valid.has(id)))];
  if (!poll.allow_multiple) chosen = chosen.slice(0, 1);
  await db.prepare('DELETE FROM forum_poll_votes WHERE poll_id = ? AND member_id = ?').run(poll.id, memberId);
  for (const optionId of chosen) {
    await db.prepare('INSERT INTO forum_poll_votes (poll_id, option_id, member_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(poll.id, optionId, memberId);
  }
}

// One poll's results for display (partials/chat-poll.ejs) - shared with
// announcement polls (utils/announcementPolls.js). `votes` are
// { option_id, voter } rows; `self` is the viewer's own voter id.
function summarizePoll(poll, options, votes, self) {
  const voterCount = new Set(votes.map((v) => v.voter)).size;
  return {
    id: poll.id,
    question: poll.question,
    allowMultiple: !!poll.allow_multiple,
    voterCount,
    options: options.map((o) => {
      const optionVotes = votes.filter((v) => v.option_id === o.id);
      return {
        id: o.id,
        label: o.label,
        count: optionVotes.length,
        percent: voterCount ? Math.round((optionVotes.length / voterCount) * 100) : 0,
        mine: !!self && optionVotes.some((v) => v.voter === self),
      };
    }),
  };
}

// { postId: { id, question, allowMultiple, voterCount, options: [{ id,
// label, count, percent, mine }] } } for the polls among these posts.
async function pollsForPosts(postIds, selfMemberId) {
  const result = {};
  if (!postIds.length) return result;
  const polls = await db.prepare(`SELECT * FROM forum_polls WHERE post_id IN (${placeholders(postIds)})`).all(...postIds);
  if (!polls.length) return result;
  const pollIds = polls.map((p) => p.id);
  const options = await db.prepare(`SELECT * FROM forum_poll_options WHERE poll_id IN (${placeholders(pollIds)}) ORDER BY position, id`).all(...pollIds);
  const votes = await db.prepare(`SELECT poll_id, option_id, member_id FROM forum_poll_votes WHERE poll_id IN (${placeholders(pollIds)})`).all(...pollIds);
  polls.forEach((poll) => {
    result[poll.post_id] = summarizePoll(
      poll,
      options.filter((o) => o.poll_id === poll.id),
      votes.filter((v) => v.poll_id === poll.id).map((v) => ({ option_id: v.option_id, voter: v.member_id })),
      selfMemberId
    );
  });
  return result;
}

// Day/time labels for the live chat's bubble layout ("Sunday, Nov 22" date
// dividers, "1:28 PM" beside each bubble), in the co-op's own time zone.
function withChatLabels(post) {
  return { ...post, ...formatChatDayAndTime(post.created_at) };
}

// A pastel bubble color per member, so each person's messages are easy to
// tell apart (like the screenshot the request came with).
const BUBBLE_TINTS = ['sage', 'rose', 'sky', 'sand', 'lilac', 'mint'];
function bubbleTintFor(memberId) {
  return BUBBLE_TINTS[(Number(memberId) || 0) % BUBBLE_TINTS.length];
}

module.exports = {
  EMOJI_GROUPS,
  QUICK_REACTIONS,
  MAX_POLL_OPTIONS,
  isAllowedEmoji,
  toggleReaction,
  reactionsForPosts,
  validatePoll,
  createPoll,
  getPoll,
  vote,
  pollsForPosts,
  summarizePoll,
  withChatLabels,
  bubbleTintFor,
};
