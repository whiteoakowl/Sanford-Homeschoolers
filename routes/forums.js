// Member-facing Forums (Community & Commerce track, item 6), mounted at
// /forums (server.js). Members-only for every route - no public option,
// same reasoning as Member Directory. A 'class' category is additionally
// restricted to that class's own teacher/assistants/enrolled students/
// their parents, and any category can ALSO be restricted to specific
// Sections (utils/forums.js's canAccessCategory) - checked on every route
// that touches a category or thread, not just the listing page, so a
// direct URL to a private class thread can't bypass it.
//
// Moderation (edit-any/remove/lock/pin/archive/move) lives in this same
// router rather than a separate admin-only one, gated per-action by
// EITHER req.portalPermissions.has('manage_forum') (can be granted to any
// role - a teacher moderating their own class forum, a coop_admin, not
// just Main Admin, matching how Main Admin's own Roles & Permissions
// screen already treats permissions as independent of portal) OR being
// the one member Main Admin Chat's own Moderate tab assigned to
// moderate THIS specific category (utils/forums.js's own
// isCategoryModerator) - e.g. a parent volunteer moderating a single
// interest-group chat without needing a sitewide permission grant.
// Category management (create/lock/delete/moderator assignment) is Main
// Admin-only structural setup and lives in routes/admin-forums.js
// instead.
const express = require('express');
const router = express.Router();
const { requirePortalAuth, requireAnyPortalPermission } = require('../middleware/portalAuth');
const { memberForAccount, familyForAccount } = require('../utils/portalAuth');
const forums = require('../utils/forums');
const chatModeration = require('../utils/chatModeration');
const notifications = require('../utils/notifications');
const { paginate, parsePage, parsePageSize, DEFAULT_PAGE_SIZE } = require('../utils/pagination');
const chatExtras = require('../utils/chatExtras');
const { avatarColorFor } = require('../utils/members');

router.use(requirePortalAuth);
// A real request: "permission to view each of these pages and
// subpages... unchecking removes the permission and the page
// disappears." Parent/Student/Co-op Teacher Portal each list Chat as
// their own nav entry under their own key (views/partials/portal-nav.ejs)
// - an account passes if it holds ANY one through any role it has, and
// an account holding none of those three roles (main_admin/coop_admin-
// only) is unaffected.
router.use(requireAnyPortalPermission([
  { role: 'parent', key: 'view_parent_chat' },
  { role: 'student', key: 'view_student_chat' },
  { role: 'teacher', key: 'view_teacher_chat' },
]));

// Same convention routes/events.js's own AJAX endpoints use - an
// Accept: application/json header, not a bespoke flag - so the chat room
// feed's fetch()-based post (public/js/chat-room-feed.js) can get JSON
// back instead of a redirect.
function wantsJson(req) {
  return !!(req.headers.accept && req.headers.accept.includes('application/json'));
}

// A real bug report: "Chat groups on teacher portal switch to parent
// portal." TEACHER_NAV_LINKS' own Chat link already tags itself
// ?portal=teacher (same fix as events.js's own portalParam) so
// sharedPortalTitle (middleware/portalAuth.js) resolves correctly for a
// dual-role (e.g. parent+teacher) account on the Chat list itself - but
// every link one click deeper (a category, a thread, New Thread, a
// moderation action) dropped that query param, so the SECOND page a
// dual-role account landed on fell back to sharedPortalTitle's own
// Parent > Student > Teacher priority order instead of staying tagged.
// portalParam(req) + withPortal(path, portalParam) thread it through
// every further link/redirect on every page in this router, the same
// way events.js's own portalParam already does for its own pages. A POST
// form's action carries the query string the same as any GET link, so
// req.query.portal still reads here even on a POST route.
function portalParam(req) {
  return req.query.portal === 'parent' || req.query.portal === 'student' || req.query.portal === 'teacher' ? req.query.portal : null;
}
function withPortal(path, portal) {
  return portal ? `${path}${path.includes('?') ? '&' : '?'}portal=${portal}` : path;
}

async function canModerate(req) {
  if (req.portalPermissions.has('manage_forum')) return true;
  if (!req.category) return false;
  const self = await memberForAccount(req.portalAccount.id);
  return forums.isCategoryModerator(req.category, self ? self.id : null);
}

// Parents can read a chat locked to grade/age levels (or a student chat)
// but can't post in it; moderators always can.
const READ_ONLY_MESSAGE = 'Only the students in this chat\'s grades can post here. Parents can read along.';
async function readOnly(req) {
  return !!req.viewOnly;
}

// 'full' (read and post), 'view' (a parent looking at their child's
// student chat - read only), or null (no access). A student chat is never
// 'full' for an account just because it's a Parent - only its Student
// role (or another role the chat is shown on, or moderating) counts.
async function chatAccess(req, category, family) {
  const roles = req.portalRoles.map((r) => r.key);
  const studentChat = await forums.isStudentChat(category);
  const self = await memberForAccount(req.portalAccount.id);
  const privileged = req.portalPermissions.has('manage_forum') || forums.isCategoryModerator(category, self ? self.id : null);
  const effectiveRoles = studentChat && !privileged ? roles.filter((k) => k !== 'parent') : roles;
  if (effectiveRoles.length && (await forums.canAccessCategory(category, family, effectiveRoles))) {
    // A later real request: a chat locked to grades/ages "only shows up
    // for the students of the grade levels marked... The parents of those
    // students can see it as well but not comment." Only a student in
    // those grades/ages posts (utils/forums.js isReadOnlyForMember).
    return !privileged && forums.isReadOnlyForMember(category, self) ? 'view' : 'full';
  }
  if (studentChat && roles.includes('parent') && (await forums.parentCanViewStudentChat(category, family))) return 'view';
  // A Parents Only chat stays open to the chat admins who run it.
  if (category.parents_only && privileged) return 'full';
  return null;
}

function viewOnlyRefusal(req, res, backHref) {
  const message = READ_ONLY_MESSAGE;
  if (wantsJson(req)) return res.status(403).json({ ok: false, error: message });
  return res.status(403).render('403', { title: 'View Only', message, backHref: withPortal(backHref, portalParam(req)), backLabel: 'Back' });
}

// Loads req.category (verifying it exists and the account's family can
// access it) and req.family for every route that needs either - the
// single place category-access denial happens, so no individual route
// can forget to re-check it.
async function loadCategory(req, res, next) {
  const category = await forums.getCategory(req.params.categoryId);
  if (!category) return res.status(404).render('404', { title: 'Not Found' });
  const family = await familyForAccount(req.portalAccount.id);
  const access = await chatAccess(req, category, family);
  if (!access) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have access to this chat.", backHref: withPortal('/forums', portalParam(req)), backLabel: 'Back to Chat' });
  }
  req.category = category;
  req.family = family;
  req.viewOnly = access === 'view';
  next();
}

// Same as loadCategory, but starting from a thread id - loads the
// thread's own category and re-runs the identical access check.
async function loadThread(req, res, next) {
  const thread = await forums.getThread(req.params.threadId);
  if (!thread) return res.status(404).render('404', { title: 'Not Found' });
  const category = await forums.getCategory(thread.category_id);
  const family = await familyForAccount(req.portalAccount.id);
  const access = await chatAccess(req, category, family);
  if (!access) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have access to this chat.", backHref: withPortal('/forums', portalParam(req)), backLabel: 'Back to Chat' });
  }
  req.thread = thread;
  req.category = category;
  req.viewOnly = access === 'view';
  next();
}

// Chat moderation (utils/chatModeration.js): a chat locked by a trigger
// word refuses everyone but moderators; a message with a trigger word
// locks the chat and alerts its moderators (a moderator's own message
// never does); a message with a blocked/curse word isn't posted.
// Returns null when the message can go ahead, else the error to show.
// `onTrigger` runs after the chat is locked (e.g. to keep the message,
// hidden, for the moderator to read).
async function moderateMessage(req, moderator, texts, { threadId = null, onTrigger = null, onBlocked = null } = {}) {
  if (req.category.moderation_locked && !moderator) return chatModeration.LOCKED_MESSAGE;
  const result = chatModeration.check(req.category, ...texts);
  if (result.trigger && !moderator) {
    const self = await memberForAccount(req.portalAccount.id);
    const keptThreadId = onTrigger ? await onTrigger(self) : null;
    await chatModeration.lockForTrigger(req.category, {
      word: result.trigger,
      authorName: self ? self.name : null,
      excerpt: texts.filter(Boolean).join(' - '),
      threadId: keptThreadId || threadId,
      actorAccountId: req.portalAccount.id,
    });
    return chatModeration.LOCKED_MESSAGE;
  }
  if (result.blocked) {
    if (onBlocked) await onBlocked(await memberForAccount(req.portalAccount.id));
    return chatModeration.BLOCKED_MESSAGE;
  }
  return null;
}

// Emoji reactions and polls (utils/chatExtras.js) - a real request: "The
// live chat groups should look like this and should have the options for
// polls and emoji. Chat groups should also have polls and emojis."
// Reacting and voting follow the same rules as posting a message, except
// that a chat with comments turned off still lets members react and vote.
function canInteract(req, moderator) {
  if (req.viewOnly) return false;
  if (req.thread.status !== 'active' && !moderator) return false;
  if (req.thread.is_locked && !moderator) return false;
  if (req.category.moderation_locked && !moderator) return false;
  return true;
}

// Why this account can't post a new message (or poll) here right now, or
// null when it can.
async function postingProblem(req, moderator) {
  if ((req.thread.status !== 'active' || req.thread.is_locked) && !moderator) return { status: 422, message: 'This thread is locked.' };
  // Moderate tab's own "allow comments" checkbox (utils/forums.js's
  // updateCategorySettings) - a category with it off is announcement-
  // only: moderators can still reply, everyone else can only read.
  if (!moderator && forums.isReadOnlyForMember(req.category, await memberForAccount(req.portalAccount.id))) return { status: 403, message: READ_ONLY_MESSAGE };
  if (!req.category.allow_comments && !moderator) return { status: 422, message: 'Comments are turned off for this chat.' };
  return null;
}

function portalQueryFor(req) {
  const portal = portalParam(req);
  return portal ? `?portal=${portal}` : '';
}

// Renders a view to a string with the request's own res.locals (photoUrl,
// csrfToken and the rest), for the HTML pieces the chat sends back as JSON.
function renderToString(res, view, locals) {
  return new Promise((resolve, reject) => {
    res.render(view, locals, (err, html) => (err ? reject(err) : resolve(html)));
  });
}

// Everything views/partials/chat-room-message.ejs needs for one message,
// apart from the message itself.
async function chatViewContext(req, posts) {
  const moderator = await canModerate(req);
  const self = await memberForAccount(req.portalAccount.id);
  const ids = posts.map((p) => p.id);
  return {
    moderator,
    selfMemberId: self ? self.id : null,
    canReact: canInteract(req, moderator),
    isChatAdmin: req.portalPermissions.has('manage_forum'),
    portalQuery: portalQueryFor(req),
    reactions: await chatExtras.reactionsForPosts(ids, self ? self.id : null),
    polls: await chatExtras.pollsForPosts(ids, self ? self.id : null),
  };
}

function chatMessageLocals(req, p, ctx, extra = {}) {
  return {
    p,
    threadId: req.thread.id,
    reactions: ctx.reactions[p.id],
    poll: ctx.polls[p.id],
    canReact: ctx.canReact,
    canEdit: false,
    canTrash: p.status === 'active' && (ctx.moderator || (!!ctx.selfMemberId && p.member_id === ctx.selfMemberId)),
    isChatAdmin: ctx.isChatAdmin,
    canModerate: ctx.moderator,
    postRevisions: undefined,
    portalQuery: ctx.portalQuery,
    selfMemberId: ctx.selfMemberId,
    avatarColor: avatarColorFor(Number(p.member_id) || 0),
    tint: chatExtras.bubbleTintFor(p.member_id),
    ...extra,
  };
}

// A live chat room message as HTML plus the day it belongs under (so the
// page can add a "Today" / "Sunday 11-22-2026" divider before it).
async function renderChatMessage(req, res, post, ctx) {
  const p = chatExtras.withChatLabels(post);
  const html = await renderToString(res, 'partials/chat-room-message', chatMessageLocals(req, p, ctx));
  return { html, chatDayKey: p.chatDayKey, chatDayLabel: p.chatDayLabel };
}

function renderReactions(res, postId, reactions, canReact) {
  return renderToString(res, 'partials/chat-reactions', { postId, reactions, canReact });
}

function renderPoll(req, res, poll, canVote) {
  return renderToString(res, 'partials/chat-poll', { poll, threadId: req.thread.id, canVote, portalQuery: portalQueryFor(req) });
}

router.get('/', async (req, res) => {
  const family = await familyForAccount(req.portalAccount.id);
  // Chats a parent can only read (their child's grade/age-locked or
  // student chats) are listed in the same three sections, marked View Only.
  const categories = [];
  for (const c of await forums.listCategories()) {
    const access = await chatAccess(req, c, family);
    if (access) categories.push(access === 'view' ? { ...c, _viewOnly: true } : c);
  }
  res.render('forums-list', { title: 'Chat', categories, sections: forums.groupCategoriesForChatPage(categories), portalParam: portalParam(req) });
});

router.get('/:categoryId', loadCategory, async (req, res) => {
  const portal = portalParam(req);
  // A chat room has exactly one underlying thread (its own live feed) -
  // land straight on it instead of a thread list with one row.
  if (req.category.is_chat_room) return res.redirect(withPortal(`/forums/threads/${req.category.room_thread_id}`, portal));
  const threads = await forums.listThreads(req.category.id);
  res.render('forums-category', { title: req.category.name, category: req.category, threads, canModerate: await canModerate(req), readOnly: await readOnly(req), viewOnly: req.viewOnly, portalParam: portal });
});

router.get('/:categoryId/new', loadCategory, async (req, res) => {
  const portal = portalParam(req);
  if (req.viewOnly) return viewOnlyRefusal(req, res, `/forums/${req.category.id}`);
  if (req.category.is_chat_room) return res.redirect(withPortal(`/forums/threads/${req.category.room_thread_id}`, portal));
  if (await readOnly(req)) {
    return res.status(403).render('403', { title: 'Not Authorized', message: READ_ONLY_MESSAGE, backHref: withPortal(`/forums/${req.category.id}`, portal), backLabel: 'Back' });
  }
  if ((req.category.is_locked || req.category.moderation_locked) && !(await canModerate(req))) {
    return res.status(403).render('403', { title: 'Not Authorized', message: req.category.moderation_locked ? chatModeration.LOCKED_MESSAGE : 'This chat is locked - only moderators can start new threads.', backHref: withPortal(`/forums/${req.category.id}`, portal), backLabel: 'Back' });
  }
  res.render('forums-new-thread', { title: `New Thread - ${req.category.name}`, category: req.category, error: req.query.error || null, portalParam: portal });
});

router.post('/:categoryId/threads', loadCategory, async (req, res) => {
  const portal = portalParam(req);
  if (req.viewOnly) return viewOnlyRefusal(req, res, `/forums/${req.category.id}`);
  if (req.category.is_chat_room) return res.redirect(withPortal(`/forums/threads/${req.category.room_thread_id}`, portal));
  if (await readOnly(req)) {
    return res.status(403).render('403', { title: 'Not Authorized', message: READ_ONLY_MESSAGE, backHref: withPortal(`/forums/${req.category.id}`, portal), backLabel: 'Back' });
  }
  if (req.category.is_locked && !(await canModerate(req))) {
    return res.status(403).render('403', { title: 'Not Authorized', message: 'This chat is locked.', backHref: withPortal(`/forums/${req.category.id}`, portal), backLabel: 'Back' });
  }
  const title = (req.body.title || '').trim();
  const body = (req.body.body || '').trim();
  if (!title || !body) {
    return res.redirect(withPortal(`/forums/${req.category.id}/new?error=` + encodeURIComponent('Title and a message are both required.'), portal));
  }
  const problem = await moderateMessage(req, await canModerate(req), [title, body]);
  if (problem) return res.redirect(withPortal(`/forums/${req.category.id}/new?error=` + encodeURIComponent(problem), portal));
  const self = await memberForAccount(req.portalAccount.id);
  const threadId = await forums.createThread(req.category.id, title, body, self.id, req.portalAccount.id);
  res.redirect(withPortal(`/forums/threads/${threadId}`, portal));
});

// Hidden messages (deleted by their author or a moderator, blocked
// words, trigger words) are only ever shown to moderators and admins.
// A real request later made every deleted message disappear for members
// ("Trash icon deletes the comment"), so no hidden message of any kind
// shows - not even a "removed" placeholder.
function visiblePosts(posts, moderator) {
  return moderator ? posts : posts.filter((p) => p.status === 'active');
}

router.get('/threads/:threadId', loadThread, async (req, res) => {
  const allPosts = visiblePosts(await forums.listPosts(req.thread.id), await canModerate(req));
  const self = await memberForAccount(req.portalAccount.id);
  const portal = portalParam(req);
  // Same "default to the newest page, not page 1" behavior as the admin
  // thread view (routes/admin-forums.js) - a long-lived thread/chat room
  // feed should land on its newest messages by default. pageSize=Infinity
  // ('View All') has no "last page" to default to - paginate() itself
  // already collapses totalPages to 1 for it.
  const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
  const totalPages = pageSize === Infinity ? 1 : Math.max(1, Math.ceil(allPosts.length / pageSize));
  const requestedPage = req.query.page ? parsePage(req.query.page) : totalPages;
  const pagination = paginate(allPosts, requestedPage, pageSize);
  const chatCtx = await chatViewContext(req, pagination.items);
  res.render('forums-thread', {
    title: req.thread.title,
    category: req.category,
    thread: req.thread,
    posts: req.category.is_chat_room ? pagination.items.map(chatExtras.withChatLabels) : pagination.items,
    pagination,
    // Reactions and polls (utils/chatExtras.js).
    reactions: chatCtx.reactions,
    polls: chatCtx.polls,
    canReact: chatCtx.canReact,
    emojiGroups: chatExtras.EMOJI_GROUPS,
    quickReactions: chatExtras.QUICK_REACTIONS,
    maxPollOptions: chatExtras.MAX_POLL_OPTIONS,
    chatMessageLocals: (p) => chatMessageLocals(req, p, chatCtx),
    avatarColorFor,
    viewingAll: pageSize === Infinity,
    baseHref: `/forums/threads/${req.thread.id}?${portal ? `portal=${portal}&` : ''}`,
    canModerate: await canModerate(req),
    readOnly: await readOnly(req),
    // Admins can delete outright (see requireChatAdmin below).
    isChatAdmin: req.portalPermissions.has('manage_forum'),
    viewOnly: req.viewOnly,
    // Earlier versions of edited posts - moderators only.
    revisions: (await canModerate(req)) ? await forums.revisionsForThread(req.thread.id) : {},
    selfMemberId: self ? self.id : null,
    error: req.query.error || null,
    portalParam: portal,
  });
});

// A real request: "add chat room where people can talk to each other in
// a live continuous feed" - public/js/chat-room-feed.js polls this to
// pick up messages posted by other people without a page reload. Same
// access check as the thread page itself (loadThread), just JSON instead
// of HTML.
//
// ?afterId=<postId> - the thread view above now paginates (defaulting to
// the newest page), so the page only ever renders one page's worth of
// posts, not the thread's full history. Without this filter, every post
// from an earlier page would look "unseen" to the client's own seenIds
// tracking on its very first poll and get appended right back onto the
// bottom of the feed a few seconds after load. The client sends the
// highest post id it already has on the page; only genuinely newer posts
// come back. Omitted (or unparseable), every post is returned, same as
// before pagination existed - the client's own initial-render seenIds
// seeding still protects against double-rendering those.
router.get('/threads/:threadId/feed.json', loadThread, async (req, res) => {
  const moderator = await canModerate(req);
  // A removed post's text only ever goes to moderators - everyone else
  // just gets "removed" (the page itself already worked this way).
  const self = await memberForAccount(req.portalAccount.id);
  const posts = visiblePosts(await forums.listPosts(req.thread.id), moderator).map((p) => ({
    ...p,
    canDelete: p.status === 'active' && (moderator || (!!self && p.member_id === self.id)),
  }));
  const afterId = parseInt(req.query.afterId, 10);
  const newPosts = Number.isInteger(afterId) ? posts.filter((p) => p.id > afterId) : posts;
  // Each new message comes ready to show (views/partials/chat-room-
  // message.ejs), and ?sinceId=<oldest message on the page> also sends
  // the current reactions and poll results for the messages already
  // showing, so other people's reactions and votes show up live too.
  // Messages with neither are left out of `updates` (the page clears
  // any reactions they had).
  const sinceId = parseInt(req.query.sinceId, 10);
  const shown = Number.isInteger(sinceId) ? posts.filter((p) => p.id >= sinceId) : [];
  const ctx = await chatViewContext(req, [...newPosts, ...shown]);
  const rendered = [];
  for (const p of newPosts) rendered.push({ ...p, ...(await renderChatMessage(req, res, p, ctx)) });
  const updates = {};
  for (const p of shown) {
    const reactions = ctx.reactions[p.id];
    const poll = ctx.polls[p.id];
    if (!reactions && !poll) continue;
    updates[p.id] = {
      reactionsHtml: await renderReactions(res, p.id, reactions, ctx.canReact && p.status === 'active'),
      pollHtml: poll && p.status === 'active' ? await renderPoll(req, res, poll, ctx.canReact) : null,
    };
  }
  res.json({ posts: rendered, updates });
});

router.post('/threads/:threadId/posts', loadThread, async (req, res) => {
  const portal = portalParam(req);
  if (req.viewOnly) return viewOnlyRefusal(req, res, `/forums/threads/${req.thread.id}`);
  const moderator = await canModerate(req);
  const refusal = await postingProblem(req, moderator);
  if (refusal) {
    if (wantsJson(req)) return res.status(refusal.status).json({ ok: false, error: refusal.message });
    return res.redirect(withPortal(`/forums/threads/${req.thread.id}?error=` + encodeURIComponent(refusal.message), portal));
  }
  const body = (req.body.body || '').trim();
  if (!body) {
    const message = 'A message is required.';
    if (wantsJson(req)) return res.status(422).json({ ok: false, error: message });
    return res.redirect(withPortal(`/forums/threads/${req.thread.id}?error=` + encodeURIComponent(message), portal));
  }
  // The message with a trigger word is kept but hidden (Removed) so the
  // moderator can read it in place.
  const problem = await moderateMessage(req, moderator, [body], {
    threadId: req.thread.id,
    onTrigger: async (author) => {
      await forums.addHiddenPost(req.thread.id, body, author.id, req.portalAccount.id, 'trigger_word');
      return req.thread.id;
    },
    // A message refused for a curse/blocked word is kept hidden too, so
    // moderators can see what someone tried to post.
    onBlocked: async (author) => {
      await forums.addHiddenPost(req.thread.id, body, author.id, req.portalAccount.id, 'blocked_word');
    },
  });
  if (problem) {
    if (wantsJson(req)) return res.status(422).json({ ok: false, error: problem });
    return res.redirect(withPortal(`/forums/threads/${req.thread.id}?error=` + encodeURIComponent(problem), portal));
  }
  const self = await memberForAccount(req.portalAccount.id);
  const postId = await forums.addPost(req.thread.id, body, self.id, req.portalAccount.id);
  // Notify the thread's own starter, not the replier - and never notify
  // someone replying to their own thread.
  if (req.thread.account_id && req.thread.account_id !== req.portalAccount.id) {
    await notifications.notify(req.thread.account_id, 'forum_reply', { title: `New reply: ${req.thread.title}`, body: 'Someone replied to your thread.', linkUrl: `/forums/threads/${req.thread.id}` });
  }
  // The live chat room feed posts here via fetch() so it can append the
  // new message without a full page reload - everyone else (the normal
  // threaded-reply form) still gets the usual redirect.
  if (wantsJson(req)) {
    const post = await forums.getPostWithAuthor(postId);
    return res.json({ post: { ...post, canDelete: true, ...(await renderChatMessage(req, res, post, await chatViewContext(req, [post]))) } });
  }
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portal));
});

// React to a message with an emoji, or take the same reaction back off.
router.post('/threads/:threadId/posts/:postId/react', loadThread, async (req, res) => {
  const portal = portalParam(req);
  if (req.viewOnly) return viewOnlyRefusal(req, res, `/forums/threads/${req.thread.id}`);
  const moderator = await canModerate(req);
  const post = await forums.getPost(req.params.postId);
  const fail = (status, message) => {
    if (wantsJson(req)) return res.status(status).json({ ok: false, error: message });
    return res.redirect(withPortal(`/forums/threads/${req.thread.id}?error=` + encodeURIComponent(message), portal));
  };
  if (!post || Number(post.thread_id) !== Number(req.thread.id) || post.status !== 'active') return fail(404, 'That message is gone.');
  if (!canInteract(req, moderator)) return fail(403, 'This chat is locked.');
  const emoji = String(req.body.emoji || '');
  if (!chatExtras.isAllowedEmoji(emoji)) return fail(422, 'Pick an emoji from the list.');
  const self = await memberForAccount(req.portalAccount.id);
  if (!self) return fail(403, 'Only members can react.');
  await chatExtras.toggleReaction(post.id, self.id, emoji);
  if (wantsJson(req)) {
    const reactions = (await chatExtras.reactionsForPosts([post.id], self.id))[post.id];
    return res.json({ ok: true, reactionsHtml: await renderReactions(res, post.id, reactions, true) });
  }
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portal));
});

// Post a poll: a question with 2 to 10 choices, as its own message.
router.post('/threads/:threadId/polls', loadThread, async (req, res) => {
  const portal = portalParam(req);
  if (req.viewOnly) return viewOnlyRefusal(req, res, `/forums/threads/${req.thread.id}`);
  const moderator = await canModerate(req);
  const fail = (status, message) => {
    if (wantsJson(req)) return res.status(status).json({ ok: false, error: message });
    return res.redirect(withPortal(`/forums/threads/${req.thread.id}?error=` + encodeURIComponent(message), portal));
  };
  const refusal = await postingProblem(req, moderator);
  if (refusal) return fail(refusal.status, refusal.message);
  const poll = chatExtras.validatePoll({ question: req.body.question, options: req.body.options });
  if (poll.error) return fail(422, poll.error);
  const pollText = `${poll.question} - ${poll.options.join(', ')}`;
  const problem = await moderateMessage(req, moderator, [poll.question, ...poll.options], {
    threadId: req.thread.id,
    onTrigger: async (author) => {
      await forums.addHiddenPost(req.thread.id, pollText, author.id, req.portalAccount.id, 'trigger_word');
      return req.thread.id;
    },
    onBlocked: async (author) => {
      await forums.addHiddenPost(req.thread.id, pollText, author.id, req.portalAccount.id, 'blocked_word');
    },
  });
  if (problem) return fail(422, problem);
  const self = await memberForAccount(req.portalAccount.id);
  if (!self) return fail(403, 'Only members can post polls.');
  const postId = await chatExtras.createPoll(req.thread.id, self.id, req.portalAccount.id, { ...poll, allowMultiple: !!req.body.allowMultiple });
  if (req.thread.account_id && req.thread.account_id !== req.portalAccount.id) {
    await notifications.notify(req.thread.account_id, 'forum_reply', { title: `New poll: ${req.thread.title}`, body: 'Someone posted a poll in your thread.', linkUrl: `/forums/threads/${req.thread.id}` });
  }
  if (wantsJson(req)) {
    const post = await forums.getPostWithAuthor(postId);
    return res.json({ post: { ...post, canDelete: true, ...(await renderChatMessage(req, res, post, await chatViewContext(req, [post]))) } });
  }
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portal));
});

// Vote in a poll. Sending the choices again replaces your vote; sending
// none takes it back.
router.post('/threads/:threadId/polls/:pollId/vote', loadThread, async (req, res) => {
  const portal = portalParam(req);
  if (req.viewOnly) return viewOnlyRefusal(req, res, `/forums/threads/${req.thread.id}`);
  const moderator = await canModerate(req);
  const fail = (status, message) => {
    if (wantsJson(req)) return res.status(status).json({ ok: false, error: message });
    return res.redirect(withPortal(`/forums/threads/${req.thread.id}?error=` + encodeURIComponent(message), portal));
  };
  const poll = await chatExtras.getPoll(req.params.pollId);
  if (!poll || Number(poll.thread_id) !== Number(req.thread.id) || poll.postStatus !== 'active') return fail(404, 'That poll is gone.');
  if (!canInteract(req, moderator)) return fail(403, 'This chat is locked.');
  const self = await memberForAccount(req.portalAccount.id);
  if (!self) return fail(403, 'Only members can vote.');
  const raw = req.body.optionIds;
  await chatExtras.vote(poll, self.id, raw == null ? [] : Array.isArray(raw) ? raw : [raw]);
  if (wantsJson(req)) {
    const result = (await chatExtras.pollsForPosts([poll.post_id], self.id))[poll.post_id];
    return res.json({ ok: true, pollHtml: await renderPoll(req, res, result, true) });
  }
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portal));
});

router.post('/threads/:threadId/posts/:postId/edit', loadThread, async (req, res) => {
  const portal = portalParam(req);
  if (req.viewOnly) return viewOnlyRefusal(req, res, `/forums/threads/${req.thread.id}`);
  const post = await forums.getPost(req.params.postId);
  const self = await memberForAccount(req.portalAccount.id);
  const isAuthor = post && self && post.member_id === self.id;
  const moderator = await canModerate(req);
  // Chat rooms (the live continuous feed) are a real request: "only
  // admins can edit or delete posts" - unlike a normal threaded forum
  // reply, a chat room post's own author no longer gets an author bypass
  // here, matching views/forums-thread.ejs no longer showing them an Edit
  // button there either.
  const allowed = req.category.is_chat_room ? moderator : (isAuthor || moderator);
  if (!post || !allowed) {
    return res.status(403).render('403', { title: 'Not Authorized', message: 'You can only edit your own posts.', backHref: withPortal(`/forums/threads/${req.thread.id}`, portal), backLabel: 'Back' });
  }
  const body = (req.body.body || '').trim();
  if (!body) return res.redirect(withPortal(`/forums/threads/${req.thread.id}?error=` + encodeURIComponent('A message is required.'), portal));
  const problem = await moderateMessage(req, moderator, [body], {
    threadId: req.thread.id,
    onTrigger: async () => {
      await forums.editPost(post.id, body, req.portalAccount.id);
      await forums.removePost(post.id, req.portalAccount.id, 'trigger_word');
      return req.thread.id;
    },
  });
  if (problem) return res.redirect(withPortal(`/forums/threads/${req.thread.id}?error=` + encodeURIComponent(problem), portal));
  await forums.editPost(post.id, body, req.portalAccount.id);
  if (!isAuthor) await forums.logEdit(req.portalAccount.id, post.id);
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portal));
});

async function requireModerator(req, res, next) {
  if (!(await canModerate(req))) return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have permission to moderate chats.", backHref: withPortal('/forums', portalParam(req)), backLabel: 'Back to Chat' });
  next();
}

// Trash a message. A real request: "If the student or member clicks
// delete admin can still see the deleted comment. No ability to restore."
// A member can trash their own message; a moderator any message in this
// chat. Either way it's hidden from everyone but moderators and admins
// (removed_reason 'author' or 'moderator'); there's no restore. Only the
// Main Admin chat page deletes a message for good (routes/admin-forums.js).
router.post('/threads/:threadId/posts/:postId/remove', loadThread, async (req, res) => {
  const post = await forums.getPost(req.params.postId);
  const self = await memberForAccount(req.portalAccount.id);
  const moderator = await canModerate(req);
  const isAuthor = !!(post && self && post.member_id === self.id);
  if (!post || post.thread_id !== req.thread.id || !(moderator || isAuthor)) {
    if (wantsJson(req)) return res.status(403).json({ ok: false, error: "You can't delete that message." });
    return res.status(403).render('403', { title: 'Not Authorized', message: "You can't delete that message.", backHref: withPortal(`/forums/threads/${req.thread.id}`, portalParam(req)), backLabel: 'Back' });
  }
  if (post.status === 'active') await forums.removePost(post.id, req.portalAccount.id, isAuthor && !moderator ? 'author' : 'moderator');
  if (wantsJson(req)) return res.json({ ok: true });
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portalParam(req)));
});

// A real request: "Admins should be able to delete any posts, comments
// or chat submissions without moderator approval." Admins (manage_forum)
// get a real delete right in the chat; a chat's own moderator still only
// gets Remove/Restore above.
function requireChatAdmin(req, res, next) {
  if (!req.portalPermissions.has('manage_forum')) return res.status(403).render('403', { title: 'Not Authorized', message: 'Only admins can delete chat posts.', backHref: withPortal('/forums', portalParam(req)), backLabel: 'Back to Chat' });
  next();
}

router.post('/threads/:threadId/posts/:postId/delete', loadThread, requireChatAdmin, async (req, res) => {
  const post = await forums.getPost(req.params.postId);
  if (!post || Number(post.thread_id) !== Number(req.thread.id)) return res.status(404).render('404', { title: 'Not Found' });
  if (await forums.postDeletesThread(post, req.category)) {
    await forums.deleteThread(req.thread.id, req.portalAccount.id);
    return res.redirect(withPortal(`/forums/${req.thread.category_id}`, portalParam(req)));
  }
  await forums.deletePost(post.id, req.portalAccount.id);
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portalParam(req)));
});

router.post('/threads/:threadId/delete', loadThread, requireChatAdmin, async (req, res) => {
  await forums.deleteThread(req.thread.id, req.portalAccount.id);
  res.redirect(withPortal(`/forums/${req.thread.category_id}`, portalParam(req)));
});
// (No Restore: a real request said "No ability to restore".)

router.post('/threads/:threadId/pin', loadThread, requireModerator, async (req, res) => {
  await forums.setThreadPinned(req.thread.id, true, req.portalAccount.id);
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portalParam(req)));
});
router.post('/threads/:threadId/unpin', loadThread, requireModerator, async (req, res) => {
  await forums.setThreadPinned(req.thread.id, false, req.portalAccount.id);
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portalParam(req)));
});
router.post('/threads/:threadId/lock', loadThread, requireModerator, async (req, res) => {
  await forums.setThreadLocked(req.thread.id, true, req.portalAccount.id);
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portalParam(req)));
});
router.post('/threads/:threadId/unlock', loadThread, requireModerator, async (req, res) => {
  await forums.setThreadLocked(req.thread.id, false, req.portalAccount.id);
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portalParam(req)));
});
router.post('/threads/:threadId/archive', loadThread, requireModerator, async (req, res) => {
  await forums.setThreadArchived(req.thread.id, true, req.portalAccount.id);
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portalParam(req)));
});
router.post('/threads/:threadId/unarchive', loadThread, requireModerator, async (req, res) => {
  await forums.setThreadArchived(req.thread.id, false, req.portalAccount.id);
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portalParam(req)));
});

// Unlock a chat a trigger word locked (chat's moderator or manage_forum).
router.post('/:categoryId/moderation-unlock', loadCategory, requireModerator, async (req, res) => {
  await chatModeration.unlock(req.category.id, req.portalAccount.id);
  const portal = portalParam(req);
  const back = req.category.is_chat_room ? `/forums/threads/${req.category.room_thread_id}` : `/forums/${req.category.id}`;
  res.redirect(withPortal(back, portal));
});

router.post('/threads/:threadId/move', loadThread, requireModerator, async (req, res) => {
  const portal = portalParam(req);
  const newCategoryId = parseInt(req.body.categoryId, 10);
  const target = await forums.getCategory(newCategoryId);
  if (!target) return res.redirect(withPortal(`/forums/threads/${req.thread.id}?error=` + encodeURIComponent('That chat does not exist.'), portal));
  await forums.moveThread(req.thread.id, newCategoryId, req.portalAccount.id);
  res.redirect(withPortal(`/forums/threads/${req.thread.id}`, portal));
});

module.exports = router;
