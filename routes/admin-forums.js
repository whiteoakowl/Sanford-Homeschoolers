// Main Admin's Forum category management (Community & Commerce track,
// item 6) - mounted at /main-admin/forums (server.js). Structural setup
// (create/lock/archive/delete a category, including a private class
// forum, plus the Moderate/Archive review tabs) AND, as of a later
// request, the admin-side thread/post browser itself (see the "Admin
// thread/post browsing" section below) - day-to-day thread/post
// moderation for MEMBERS still happens in-context on routes/forums.js,
// gated the same manage_forum permission but not tied to the Main Admin
// portal, since a teacher moderating their own class forum shouldn't
// need Main Admin access to do it.
//
// A real request: "main admin portal chat should have the tabs new chat,
// moderate, archive. under new there should be an add category button,
// click and there will be a clean rounded, well balanced and centered
// popup that allows you to add or delete categories." This app already
// calls a category a "chat" everywhere else (the old +New Chat dialog,
// the nav label itself) - so "add category" and "new chat" are the same
// action, now moved into the Resource-Links-style add/delete popup
// instead of its own one-off dialog. "Archive" is covered by
// utils/forums.js's own archivedThreads() comment.
//
// A later request redefined "Moderate": "Moderate tab should have a list
// of the chat categories. when you click each category it show a pop up
// of the category's name, description, check box - allow comments,
// checkboxes - select which section can view or all, dropdown menu to
// select member to moderate." This replaced the tab's old raw
// forum_moderation_actions log table (utils/forums.js's own
// moderationLog() - left in place, just no longer rendered here) with
// the category-settings list+popup below.
//
// A further real request: "add category button should say add chat
// group. subcategory tab should say chat groups. edit button should be
// on chat group page. no moderation tab/subpage." Dropped the Moderate
// tab entirely - its per-category settings popup (name/description/
// allow comments/sections/moderator) now lives behind an Edit button on
// the chat group's own page (admin-forums-category.ejs) instead, so
// there's only ever one place to reach it.
const express = require('express');
const router = express.Router();
const db = require('../db');
const { requirePortalAuth, requirePortal, requirePortalPermission } = require('../middleware/portalAuth');
const forums = require('../utils/forums');
const chatModeration = require('../utils/chatModeration');
const { activeMemberOptions, membersWithDetails, avatarColorFor, allFamilies } = require('../utils/members');
const { forumCategorySectionIds } = require('../utils/sections');
const { paginate, parsePage, parsePageSize, DEFAULT_PAGE_SIZE } = require('../utils/pagination');

router.use(requirePortalAuth, requirePortal('main_admin'), requirePortalPermission('manage_forum'));

// A real request: "there should be another sub page that says chat
// rooms. With the same layout and settings as chat groups subpage."
// Chat Groups and Chat Rooms are now two separate listings of the same
// forum_categories table, split on is_chat_room - a plain chat group is
// never shown on the Rooms tab and vice versa. Creating either one goes
// through the same POST / below; which kind it becomes is decided by
// which dialog/page submitted it (isChatRoom is a hidden "1" on the Add
// Chat Room dialog, absent entirely on Add Chat Group's).
const FORUMS_TABS = ['new', 'rooms', 'archive'];

// A real request: "permission to view each of these pages and
// subpages... unchecking removes the permission and the page
// disappears." Chat Rooms/Archive share this one ?tab= handler
// (manage_forum already gates the whole router) rather than their own
// route, so each gets its own inline check.
const FORUMS_TAB_PERMISSION = {
  rooms: 'view_forums_rooms',
  archive: 'view_forums_archive',
};

router.get('/', async (req, res) => {
  const activeTab = FORUMS_TABS.includes(req.query.tab) ? req.query.tab : 'new';
  const tabPermission = FORUMS_TAB_PERMISSION[activeTab];
  if (tabPermission && !req.portalPermissions.has(tabPermission)) {
    return res.status(403).render('403', { title: 'Not Authorized', message: "You don't have permission to do that.", backHref: '/main-admin', backLabel: 'Back to Main Admin' });
  }
  const notice = req.query.notice || null;
  const error = req.query.error || null;

  let categories = [];
  let classes = [];
  let archived = [];
  let pagination = null;
  let viewingAll = false;
  let baseHref = null;
  if (activeTab === 'new' || activeTab === 'rooms') {
    const allCategories = (await forums.listCategories()).filter((c) => !c.classArchived);
    categories = activeTab === 'rooms' ? allCategories.filter((c) => c.is_chat_room) : allCategories.filter((c) => !c.is_chat_room);
    classes = await db.prepare('SELECT id, class_name FROM classes c WHERE (c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM semesters arch WHERE arch.id = c.semester_id AND arch.archived_at IS NOT NULL)) ORDER BY LOWER(class_name)').all();
  } else {
    const allArchived = await forums.archivedThreads();
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
    pagination = paginate(allArchived, parsePage(req.query.page), pageSize);
    archived = pagination.items;
    viewingAll = pageSize === Infinity;
    baseHref = '/main-admin/forums?tab=archive&';
  }

  res.render('admin-forums-list', { title: 'Chat', activeTab, categories, classes, archived, pagination, viewingAll, baseHref, notice, error });
});

router.post('/', async (req, res) => {
  const isChatRoom = req.body.isChatRoom === 'on';
  const backTab = isChatRoom ? 'rooms' : 'new';
  const name = (req.body.name || '').trim();
  const scope = req.body.scope === 'class' ? 'class' : 'general';
  if (!name) return res.redirect(`/main-admin/forums?tab=${backTab}&error=` + encodeURIComponent('Name is required.'));
  if (scope === 'class' && !req.body.classId) return res.redirect(`/main-admin/forums?tab=${backTab}&error=` + encodeURIComponent('Choose a class for a private class chat.'));
  await forums.createCategory({
    name,
    description: (req.body.description || '').trim(),
    scope,
    classId: req.body.classId ? parseInt(req.body.classId, 10) : null,
    isChatRoom,
  });
  res.redirect(`/main-admin/forums?tab=${backTab}&notice=` + encodeURIComponent(isChatRoom ? 'Chat room added.' : 'Chat group added.'));
});

// A real request: "lock the chat group should be under edit, not on the
// front of the chat group card" - these two keep the same underlying
// setCategoryLocked() they always did, just redirect back to the group's
// own edit page (where the button now lives) instead of the list.
router.post('/:id/lock', async (req, res) => {
  await forums.setCategoryLocked(req.params.id, true);
  res.redirect(`/main-admin/forums/${req.params.id}/edit?notice=` + encodeURIComponent('Chat locked - only moderators can post new threads.'));
});

router.post('/:id/unlock', async (req, res) => {
  await forums.setCategoryLocked(req.params.id, false);
  res.redirect(`/main-admin/forums/${req.params.id}/edit?notice=` + encodeURIComponent('Chat unlocked.'));
});

// A real request: "there should also be an archive button" (on the same
// edit page as Lock) - a status flip, not a delete; archivedThreads()
// and the member-facing /forums list are unaffected (this is a group-
// level status, unrelated to individual archived threads).
router.post('/:id/archive', async (req, res) => {
  await forums.setCategoryArchived(req.params.id, true);
  res.redirect(`/main-admin/forums/${req.params.id}/edit?notice=` + encodeURIComponent('Chat group archived.'));
});

router.post('/:id/unarchive', async (req, res) => {
  await forums.setCategoryArchived(req.params.id, false);
  res.redirect(`/main-admin/forums/${req.params.id}/edit?notice=` + encodeURIComponent('Chat group restored from archive.'));
});

router.post('/:id/delete', async (req, res) => {
  const category = await forums.getCategory(req.params.id);
  await forums.deleteCategory(req.params.id);
  const backTab = category && category.is_chat_room ? 'rooms' : 'new';
  res.redirect(`/main-admin/forums?tab=${backTab}&notice=` + encodeURIComponent(category && category.is_chat_room ? 'Chat room deleted.' : 'Chat group deleted.'));
});

// The chat group's own Edit page - see this file's own header comment
// (used to be the removed Moderate tab's popup, then a per-page dialog,
// now its own page: "instead of a popup edit chat to be a page with save
// button"). Same name/description/allow comments/sections/moderator
// fields, plus the new Email Notifications checkbox list (a real
// request: "a column next to each name with checkboxes that is called
// email notifications").
router.post('/:id/settings', async (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return res.redirect(`/main-admin/forums/${req.params.id}/edit?error=` + encodeURIComponent('Name is required.'));
  const sectionIds = [].concat(req.body.sectionIds || []).map((v) => parseInt(v, 10)).filter(Boolean);
  const familyIds = [].concat(req.body.familyIds || []).map((v) => parseInt(v, 10)).filter(Boolean);
  const notifyMemberIds = [].concat(req.body.notifyMemberIds || []).map((v) => parseInt(v, 10)).filter(Boolean);
  const roleKeys = [].concat(req.body.roleKeys || []);
  const gradeRestriction = [].concat(req.body.gradeRestriction || []);
  const ageRestriction = [].concat(req.body.ageRestriction || []);
  await forums.updateCategorySettings(req.params.id, {
    name,
    description: (req.body.description || '').trim(),
    allowComments: req.body.allowComments === 'on',
    sectionIds,
    moderatorMemberId: req.body.moderatorMemberId ? parseInt(req.body.moderatorMemberId, 10) : null,
    isSecure: req.body.isSecure === 'on',
    familyIds,
    roleKeys,
    lockByGrade: req.body.lockByGrade === 'on' || req.body.lockByGrade === '1',
    gradeRestriction,
    lockByAge: req.body.lockByAge === 'on' || req.body.lockByAge === '1',
    ageRestriction,
    parentsOnly: req.body.parentsOnly === 'on' || req.body.parentsOnly === '1',
  });
  await forums.setSubscribers(req.params.id, notifyMemberIds);
  // Moderation (utils/chatModeration.js): curse-word block, extra blocked
  // words, and trigger words (ticked suggestions + the admin's own).
  await chatModeration.saveSettings(req.params.id, {
    blockProfanity: req.body.blockProfanity === 'on',
    blockedWords: req.body.blockedWords || '',
    triggerWords: [].concat(req.body.suggestedTriggers || []).concat(chatModeration.parseWordList(req.body.triggerWords || '')),
  });
  res.redirect(`/main-admin/forums/${req.params.id}/edit?notice=` + encodeURIComponent('Chat group settings updated.'));
});

// Unlock a chat a trigger word locked.
router.post('/:id/moderation-unlock', async (req, res) => {
  await chatModeration.unlock(req.params.id, req.portalAccount.id);
  const back = req.body.back === 'thread' && req.body.threadId ? `/main-admin/forums/threads/${parseInt(req.body.threadId, 10)}` : `/main-admin/forums/${req.params.id}/edit`;
  res.redirect(`${back}?notice=` + encodeURIComponent('Chat unlocked.'));
});

// A real request: "next to edit button should be add thread button. A
// thread or comment could be added by an admin." Attributed to the
// Main Admin account's own members row (every portal account - see
// db/bootstrapPg.js's own Main Admin seed - has one), same as any
// member starting a thread through routes/forums.js.
router.post('/:id/threads', async (req, res) => {
  const category = await forums.getCategory(req.params.id);
  if (!category) return res.status(404).render('404', { title: 'Not Found' });
  const title = (req.body.title || '').trim();
  const body = (req.body.body || '').trim();
  if (!title || !body) return res.redirect(`/main-admin/forums/${req.params.id}?error=` + encodeURIComponent('Title and message are both required.'));
  const threadId = await forums.createThread(category.id, title, body, req.portalAccount.member_id, req.portalAccount.id);
  res.redirect(`/main-admin/forums/threads/${threadId}`);
});

// Archive tab's own "restore" action - see archivedThreads()'s comment in
// utils/forums.js for why this is a thread-level, not category-level,
// operation. Namespaced under /threads/ so it can never collide with the
// category routes above, which all key off :id directly.
router.post('/threads/:threadId/unarchive', async (req, res) => {
  await forums.setThreadArchived(req.params.threadId, false, req.portalAccount.id);
  res.redirect('/main-admin/forums?tab=archive&notice=' + encodeURIComponent('Chat restored from archive.'));
});

// --- Admin thread/post browsing ---
// A real request: "when you click on the chat category it should open an
// admin view of the threads in that category. for some reason it goes to
// the student portal, it should stay in the main admin portal. admin
// chat category view shows a list of each thread to click on to read
// with an archive button at the end. admin can click on each thread to
// read the post and comments. trash and edit button next to each post
// and comment for admin to edit." The New tab's category cards used to
// link straight to /forums/:id - the member-facing router (routes/
// forums.js), which picks its own portal chrome off the account's own
// portalRoles and can land on Student Portal's nav for an account that
// also holds a student role, regardless of where the admin actually
// navigated from. These routes give Main Admin its own dedicated,
// always-Main-Admin-chrome thread browser instead, reusing utils/forums.js
// exactly like routes/forums.js does - manage_forum (required for this
// whole router, see router.use above) already covers every action here,
// there's no separate per-category moderator check the way routes/
// forums.js needs (a Main Admin came through the gate above already).
router.get('/:id', async (req, res) => {
  const category = await forums.getCategory(req.params.id);
  if (!category) return res.status(404).render('404', { title: 'Not Found' });
  // A chat room has exactly one underlying thread (its own live feed) -
  // skip straight to it instead of showing a thread list with one row.
  if (category.is_chat_room) return res.redirect(`/main-admin/forums/threads/${category.room_thread_id}`);
  const allThreads = await forums.listThreads(category.id);
  const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
  const pagination = paginate(allThreads, parsePage(req.query.page), pageSize);
  res.render('admin-forums-category', {
    title: category.name,
    category,
    threads: pagination.items,
    pagination,
    viewingAll: pageSize === Infinity,
    baseHref: `/main-admin/forums/${category.id}?`,
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

// The chat group's own settings page (this file's own header comment) -
// name/description/allow comments/sections/moderator, Lock/Archive, and
// the full member list with its own Email Notifications checkboxes.
router.get('/:id/edit', async (req, res) => {
  const category = await forums.getCategory(req.params.id);
  if (!category) return res.status(404).render('404', { title: 'Not Found' });
  const allSections = await db.prepare('SELECT * FROM sections ORDER BY LOWER(name)').all();
  const members = await activeMemberOptions();
  const sectionIds = await forumCategorySectionIds(category.id);
  // "a full list of all members listed just like other member lists with
  // primary parent first, drop down arrow that will then show other
  // members of that family" - membersWithDetails() already returns every
  // member (active and inactive) pre-sorted that exact way; only active
  // ones make sense to offer a notification checkbox for here.
  const allMembers = (await membersWithDetails()).filter((m) => m.active);
  const subscriberIds = await forums.subscriberMemberIds(category.id);
  const allFamiliesList = await allFamilies();
  const allowedFamilyIds = await forums.allowedFamilyIds(category.id);
  const roles = await db.prepare('SELECT key, label FROM roles ORDER BY label').all();
  const categoryRoleKeys = await forums.categoryRoleKeys(category.id);
  res.render('admin-forums-category-edit', {
    title: `Edit ${category.name}`,
    gradeOptions: forums.GRADE_OPTIONS,
    selectedGrades: forums.parseAgeGroupList(category.grade_restriction),
    ageOptions: forums.AGE_OPTIONS,
    selectedAges: forums.parseAgeGroupList(category.age_restriction),
    roles,
    categoryRoleKeys,
    category,
    allSections,
    members,
    sectionIds,
    allMembers,
    subscriberIds,
    avatarColorFor,
    allFamilies: allFamiliesList,
    allowedFamilyIds,
    suggestedTriggers: chatModeration.SUGGESTED_TRIGGERS,
    triggerWords: chatModeration.parseWordList(category.trigger_words),
    blockedWords: chatModeration.parseWordList(category.blocked_words),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

router.get('/threads/:threadId', async (req, res) => {
  const thread = await forums.getThread(req.params.threadId);
  if (!thread) return res.status(404).render('404', { title: 'Not Found' });
  const category = await forums.getCategory(thread.category_id);
  const allPosts = await forums.listPosts(thread.id);
  // A long-lived thread/chat room feed should land on its newest messages
  // by default, not page 1 of history - same paginate() + pagination-
  // controls pattern as every other paginated list, just defaulting the
  // requested page to the LAST one when ?page= isn't explicitly given.
  // pageSize=Infinity ('View All') has no "last page" to default to -
  // paginate() itself already collapses totalPages to 1 for it.
  const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE);
  const totalPages = pageSize === Infinity ? 1 : Math.max(1, Math.ceil(allPosts.length / pageSize));
  const requestedPage = req.query.page ? parsePage(req.query.page) : totalPages;
  const pagination = paginate(allPosts, requestedPage, pageSize);
  res.render('admin-forums-thread', {
    title: thread.title,
    category,
    thread,
    posts: pagination.items,
    pagination,
    viewingAll: pageSize === Infinity,
    baseHref: `/main-admin/forums/threads/${thread.id}?`,
    error: req.query.error || null,
    notice: req.query.notice || null,
    revisions: await forums.revisionsForThread(thread.id),
  });
});

router.post('/threads/:threadId/archive', async (req, res) => {
  const thread = await forums.getThread(req.params.threadId);
  await forums.setThreadArchived(req.params.threadId, true, req.portalAccount.id);
  res.redirect(thread ? `/main-admin/forums/${thread.category_id}` : '/main-admin/forums');
});

// A real request: "Trash icon deletes the comment if the admin clicks
// it... No ability to restore." From the Main Admin chat page, Trash
// deletes the message for good (its earlier versions go with it).
router.post('/threads/:threadId/posts/:postId/remove', async (req, res) => {
  const post = await forums.getPost(req.params.postId);
  if (post && Number(post.thread_id) === Number(req.params.threadId)) await forums.deletePost(post.id, req.portalAccount.id);
  res.redirect(`/main-admin/forums/threads/${req.params.threadId}?notice=` + encodeURIComponent('Message deleted.'));
});

// A real request: "Admins should be able to delete any posts, comments
// or chat submissions without moderator approval." A real delete, not
// the soft Remove/Restore above. A chat group's opening post is the
// thread itself, so deleting it deletes the whole thread.
router.post('/threads/:threadId/posts/:postId/delete', async (req, res) => {
  const thread = await forums.getThread(req.params.threadId);
  const post = await forums.getPost(req.params.postId);
  if (!thread || !post || Number(post.thread_id) !== Number(thread.id)) return res.status(404).render('404', { title: 'Not Found' });
  const category = await forums.getCategory(thread.category_id);
  if (await forums.postDeletesThread(post, category)) {
    await forums.deleteThread(thread.id, req.portalAccount.id);
    return res.redirect(`/main-admin/forums/${thread.category_id}?notice=` + encodeURIComponent('Post deleted.'));
  }
  await forums.deletePost(post.id, req.portalAccount.id);
  res.redirect(`/main-admin/forums/threads/${thread.id}?notice=` + encodeURIComponent(category && category.is_chat_room ? 'Message deleted.' : 'Comment deleted.'));
});

router.post('/threads/:threadId/delete', async (req, res) => {
  const thread = await forums.getThread(req.params.threadId);
  if (!thread) return res.status(404).render('404', { title: 'Not Found' });
  await forums.deleteThread(thread.id, req.portalAccount.id);
  res.redirect(`/main-admin/forums/${thread.category_id}?notice=` + encodeURIComponent('Post deleted.'));
});
// (No Restore: a real request said "No ability to restore".)

router.post('/threads/:threadId/posts/:postId/edit', async (req, res) => {
  const body = (req.body.body || '').trim();
  if (!body) return res.redirect(`/main-admin/forums/threads/${req.params.threadId}?error=` + encodeURIComponent('A message is required.'));
  await forums.editPost(req.params.postId, body, req.portalAccount.id);
  await forums.logEdit(req.portalAccount.id, req.params.postId);
  res.redirect(`/main-admin/forums/threads/${req.params.threadId}`);
});

// Same real request as POST /:id/threads above - an admin adding a
// comment/reply to an existing thread, not just moderating ones members
// already posted.
router.post('/threads/:threadId/posts', async (req, res) => {
  const body = (req.body.body || '').trim();
  if (!body) return res.redirect(`/main-admin/forums/threads/${req.params.threadId}?error=` + encodeURIComponent('A message is required.'));
  await forums.addPost(req.params.threadId, body, req.portalAccount.member_id, req.portalAccount.id);
  res.redirect(`/main-admin/forums/threads/${req.params.threadId}`);
});

module.exports = router;
