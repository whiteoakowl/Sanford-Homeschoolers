// Forums (Community & Commerce track, item 6): categories -> threads ->
// posts, moderation, and optional private class forums. See
// supabase/migrations/20260825060000_forums.sql for the schema this
// implements.
const db = require('../db');
const { sanitizePostBody } = require('./sanitizeHtml');
const { forumCategorySectionIds, sectionIdsForMember, memberSatisfiesRestriction } = require('./sections');
const { formatChatTimestamp } = require('./dates');
const { GRADE_OPTIONS, AGE_OPTIONS, parseAgeGroupList } = require('./events');
const { ageFromBirthday } = require('./emailComposer');

// "classArchived": the chat's class belongs to an archived semester (Settings
// > Semesters) - hidden from every portal (canAccessCategory) and the
// admin Chat list; still opens from that semester's own View page.
const CATEGORY_SELECT = `SELECT c.*, cl.class_name AS "class_name", mo.name AS "moderatorName",
   (cl.archived_at IS NOT NULL OR EXISTS (SELECT 1 FROM semesters arch WHERE arch.id = cl.semester_id AND arch.archived_at IS NOT NULL)) AS "classArchived"
   FROM forum_categories c
   LEFT JOIN classes cl ON cl.id = c.class_id
   LEFT JOIN members mo ON mo.id = c.moderator_member_id`;

async function listCategories() {
  return db.prepare(`${CATEGORY_SELECT} ORDER BY c.position, c.id`).all();
}

async function getCategory(id) {
  return db.prepare(`${CATEGORY_SELECT} WHERE c.id = ?`).get(id);
}

// The one 'class' category for a given class, if a Main Admin has ever
// created one (see routes/admin-forums.js) - most classes have none.
// Used by the Student Portal's own class detail page (routes/student-
// portal.js) to link out to /forums/:id for its Class Forum tab instead
// of building a second, class-scoped forum viewer.
async function categoryForClass(classId) {
  return db.prepare("SELECT id, name FROM forum_categories WHERE scope = 'class' AND class_id = ?").get(classId);
}

// A real request: "add chat room where people can talk to each other in
// a live continuous feed" - a chat room category gets exactly one
// underlying thread (room_thread_id) up front, created with no author
// and no first post, so its own posts list starts out empty rather than
// needing a placeholder "Welcome" message. See this file's own header
// comment and the migration this column came from.
async function createCategory(data) {
  const info = await db
    .prepare('INSERT INTO forum_categories (name, description, scope, class_id, position, is_chat_room) VALUES (?, ?, ?, ?, ?, ?)')
    .run(data.name, data.description || null, data.scope, data.scope === 'class' ? data.classId : null, data.position || 0, data.isChatRoom ? 1 : 0);
  const categoryId = info.lastInsertRowid;
  if (data.isChatRoom) {
    const threadInfo = await db.prepare('INSERT INTO forum_threads (category_id, title, member_id, account_id) VALUES (?, ?, NULL, NULL)').run(categoryId, data.name);
    await db.prepare('UPDATE forum_categories SET room_thread_id = ? WHERE id = ?').run(threadInfo.lastInsertRowid, categoryId);
  }
  return categoryId;
}

async function setCategoryLocked(id, locked) {
  await db.prepare('UPDATE forum_categories SET is_locked = ? WHERE id = ?').run(locked ? 1 : 0, id);
}

async function deleteCategory(id) {
  await db.prepare('DELETE FROM forum_categories WHERE id = ?').run(id);
}

// A real request: "there should also be an archive button" (on the chat
// group's own edit page, alongside Lock) - a status flip, same
// 'active'/'archived' shape forum_threads already uses, not a delete.
async function setCategoryArchived(id, archived) {
  await db.prepare("UPDATE forum_categories SET status = ? WHERE id = ?").run(archived ? 'archived' : 'active', id);
}

// The chat group's own "Email Notifications" checkbox list (a real
// request: "a column next to each name with checkboxes that is called
// email notifications") - every member currently checked, for
// pre-checking the edit page's own list.
async function subscriberMemberIds(categoryId) {
  const rows = await db.prepare('SELECT member_id FROM forum_category_subscribers WHERE category_id = ?').all(categoryId);
  return new Set(rows.map((r) => r.member_id));
}

// Replaces the whole subscriber list in one go, same "clear and re-
// insert" shape updateCategorySettings above already uses for
// forum_category_sections - simpler than diffing against the previous
// list for what's realistically a short, admin-curated roster.
async function setSubscribers(categoryId, memberIds) {
  await db.withTransaction(async (tx) => {
    await tx.prepare('DELETE FROM forum_category_subscribers WHERE category_id = ?').run(categoryId);
    for (const memberId of memberIds) {
      await tx.prepare('INSERT INTO forum_category_subscribers (category_id, member_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(categoryId, memberId);
    }
  });
}

// Main Admin Chat's own Moderate tab - a real request: "Moderate tab
// should have a list of the chat categories[.] when you click each
// category it show a pop up of the category's name, description, check
// box - allow comments, checkboxes - select which section can view or
// all, dropdown menu to select member to moderate." Unlike createCategory
// above (name/description/scope/class, fixed at creation), every one of
// these is editable later, any time, from that popup - hence its own
// function rather than folding into createCategory.
async function updateCategorySettings(id, data) {
  await db.withTransaction(async (tx) => {
    await tx
      .prepare(
        `UPDATE forum_categories SET name = ?, description = ?, allow_comments = ?, moderator_member_id = ?, is_secure = ?,
         lock_by_grade = ?, grade_restriction = ?, lock_by_age = ?, age_restriction = ?, parents_only = ? WHERE id = ?`
      )
      .run(
        data.name,
        data.description || null,
        data.allowComments ? 1 : 0,
        data.moderatorMemberId || null,
        data.isSecure ? 1 : 0,
        data.lockByGrade ? 1 : 0,
        (data.gradeRestriction || []).join(','),
        data.lockByAge ? 1 : 0,
        (data.ageRestriction || []).join(','),
        !!data.parentsOnly,
        id
      );
    await tx.prepare('DELETE FROM forum_category_sections WHERE category_id = ?').run(id);
    for (const sectionId of data.sectionIds || []) {
      await tx.prepare('INSERT INTO forum_category_sections (category_id, section_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, sectionId);
    }
    // A real request: "secure - if you only want certain families to be
    // able to access this category, check this box AND select which
    // families can access it below."
    await tx.prepare('DELETE FROM forum_category_families WHERE category_id = ?').run(id);
    for (const familyId of data.familyIds || []) {
      await tx.prepare('INSERT INTO forum_category_families (category_id, family_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, familyId);
    }
    // A real request: "one for portal control on where these chat
    // rooms can show up."
    await tx.prepare('DELETE FROM forum_category_roles WHERE category_id = ?').run(id);
    for (const roleKey of data.roleKeys || []) {
      await tx.prepare('INSERT INTO forum_category_roles (category_id, role_key) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, roleKey);
    }
  });
}

async function allowedFamilyIds(categoryId) {
  const rows = await db.prepare('SELECT family_id FROM forum_category_families WHERE category_id = ?').all(categoryId);
  return new Set(rows.map((r) => r.family_id));
}

async function categoryRoleKeys(categoryId) {
  const rows = await db.prepare('SELECT role_key FROM forum_category_roles WHERE category_id = ?').all(categoryId);
  return rows.map((r) => r.role_key);
}

// A 'general' category is open to any signed-in account, any role
// (subject to the section restriction below); a 'class' category is only
// open to that class's own teacher/assistants (class_staff), enrolled
// students (class_enrollments), or those students' own parents - who
// already appear in `family` alongside their enrolled child, since
// familyForAccount returns the whole family, not just the account's own
// member row. Read-only reference to Track A's class tables, never
// altered here.
//
// forum_category_sections then layers an OPTIONAL further restriction on
// top of whichever of those a category already passed - "select which
// section can view or all" (Moderate tab's own popup) - checked against
// the whole family the same way class access is, so a parent whose own
// section membership differs from their enrolled child's still sees a
// section-restricted class chat their child belongs to.
async function canAccessCategory(category, family, accountRoleKeys) {
  if (category && category.classArchived) return false;
  const roleKeys = accountRoleKeys || [];
  // A real request: "Teacher portal chat will only have class chats." A
  // teacher-ONLY account (no other portal role - a teacher who's also a
  // Parent, the real "self-signed-up to also teach a class" case, keeps
  // full access as a parent, same reasoning middleware/portalAuth.js's
  // blockTeacherOnlyAccounts uses) can only ever reach a 'class' scope
  // category by default here - whether by the Chat list
  // (accessibleCategories, which calls this per category) or a direct
  // URL to a general category/thread (loadCategory/loadThread in
  // routes/forums.js both call this too). "By default" - an admin's own
  // explicit "Show on" portal-control list (categoryRoleKeys, checked
  // below) still wins when it deliberately includes 'teacher', the same
  // way it already overrides every other role's default visibility.
  if (category.scope === 'general' && roleKeys.length > 0 && roleKeys.every((k) => k === 'teacher')) {
    const explicitRoles = await categoryRoleKeys(category.id);
    if (!explicitRoles.includes('teacher')) return false;
  }
  if (category.scope === 'class') {
    const memberIds = family.map((m) => m.id);
    if (!memberIds.length) return false;
    const placeholders = memberIds.map(() => '?').join(',');
    const staffMatch = await db.prepare(`SELECT 1 FROM class_staff WHERE class_id = ? AND member_id IN (${placeholders})`).get(category.class_id, ...memberIds);
    const enrolledMatch =
      staffMatch || (await db.prepare(`SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_id IN (${placeholders})`).get(category.class_id, ...memberIds));
    if (!enrolledMatch) return false;
  }
  // A later real request: "should also be able to lock by family
  // section. Even if you click for it to show on parent portal only the
  // members in that section will see it." A group forum or live chat
  // locked to sections only opens for a signed-in member who is in one
  // of them themselves - not because someone else in their family is. A
  // class chat keeps the family-wide check, so a parent still sees their
  // enrolled child's section-restricted class chat.
  const restriction = await forumCategorySectionIds(category.id);
  if (restriction.length > 0) {
    const sectionIds = new Set();
    const whose = category.scope === 'class' ? family : family.slice(0, 1);
    for (const m of whose) {
      for (const sectionId of await sectionIdsForMember(m.id)) sectionIds.add(sectionId);
    }
    if (!memberSatisfiesRestriction(sectionIds, restriction)) return false;
  }

  // A real request: "secure - if you only want certain families to be
  // able to access this category, check this box AND select which
  // families can access it below." A secure category with no families
  // opted in yet lets no one in - same "nothing picked means nothing
  // allowed" shape the section restriction above already has once any
  // rows exist, just unconditional here since checking the box at all is
  // the admin's explicit "lock this down" signal.
  if (category.is_secure) {
    const allowed = await allowedFamilyIds(category.id);
    const inFamily = family.some((m) => m.family_id != null && allowed.has(m.family_id));
    if (!inFamily) return false;
  }

  // A real request: "add... one for portal control on where these chat
  // rooms can show up. If it is controlled by age or grade levels it
  // will only show up on the student and parent portals for those ages
  // or grades." A grade/age lock implicitly narrows visibility to
  // Parent/Student regardless of the portal-control list below, since
  // an age/grade restriction is only meaningful for an enrolled student
  // or their own parent.
  // A real request: "On live chat and chat group settings. Be able to
  // check box it for parents only. As always parents always includes
  // admin parents - admin title does not stop them anywhere from being a
  // parent or primary parent." Any account holding the Parent role
  // (whatever admin roles it also holds) - never a student-only or
  // teacher-only account. Its grade/age lock and Show On list don't apply.
  if (category.parents_only && category.scope !== 'class') return roleKeys.includes('parent');
  const gradeOrAgeLocked = !!(category.lock_by_grade || category.lock_by_age);
  if (gradeOrAgeLocked && !roleKeys.some((k) => k === 'parent' || k === 'student')) return false;
  // A real request: "Student portals. They should not see any of the
  // group forums/chat groups. They should not see live chats that are not
  // for their age group. They should only see the live chats and chat
  // groups assigned to their age/grade." A student-only account sees a
  // group forum or live chat only when it's locked to grades/ages (and,
  // below, only when they're in one of them) - never an open one. Their
  // own class chats are unaffected.
  if (category.scope !== 'class' && !gradeOrAgeLocked && roleKeys.length > 0 && roleKeys.every((k) => k === 'student')) return false;
  if (!gradeOrAgeLocked) {
    const allowedRoles = await categoryRoleKeys(category.id);
    if (allowedRoles.length > 0 && !roleKeys.some((k) => allowedRoles.includes(k))) return false;
  }

  // Same "any family member satisfies it unlocks access for the whole
  // family" shape the section restriction above already uses - a parent
  // whose own grade/age obviously doesn't apply still sees a chat their
  // enrolled child qualifies for.
  //
  // A later real request: "the live chat group or forum only shows up for
  // the students of the grade levels marked... The parents of those
  // students can see it as well but not comment. No other parents can see
  // it." A student only qualifies through their OWN grade/age (a brother
  // in another grade doesn't open it for them); a parent qualifies
  // through any of their own students.
  if (category.lock_by_grade || category.lock_by_age) {
    const self = family[0];
    const candidates = self && self.member_type === 'student' ? [self] : family.filter((m) => m.member_type === 'student');
    if (!candidates.some((m) => memberMeetsGradeOrAgeLock(category, m))) return false;
  }
  return true;
}

function memberMeetsGradeOrAgeLock(category, m) {
  if (!m) return false;
  if (category.lock_by_grade) {
    const allowed = parseAgeGroupList(category.grade_restriction);
    if (allowed.length > 0 && !allowed.includes(m.grade_level)) return false;
  }
  if (category.lock_by_age) {
    const allowed = parseAgeGroupList(category.age_restriction);
    const age = ageFromBirthday(m.birthday);
    if (allowed.length > 0 && !(age != null && allowed.includes(String(age)))) return false;
  }
  return true;
}

// A chat locked to grade or age levels is read-only for parents: only the
// students in those grades/ages can post (moderators always can - the
// caller checks that). `self` is the signed-in account's own member row.
function isReadOnlyForMember(category, self) {
  if (!category || category.parents_only || !(category.lock_by_grade || category.lock_by_age)) return false;
  return !(self && self.member_type === 'student' && memberMeetsGradeOrAgeLock(category, self));
}

// The member Chat page's three sections: group forums, live chat rooms,
// and co-op class chats.
function groupCategoriesForChatPage(categories) {
  const out = { forums: [], liveChats: [], classChats: [] };
  for (const c of categories) {
    if (c.scope === 'class') out.classChats.push(c);
    else if (c.is_chat_room) out.liveChats.push(c);
    else out.forums.push(c);
  }
  return out;
}

// A real request: "Parents should have a seperated section labeled student
// chat groups and rooms. Parents should have access to view, but not
// participate in the student chat rooms and groups that their student is
// allowed to be in. Parents should not see a student group/room if their
// child is not the right age or grade." A student chat is one shown on the
// Student portal but not the Parent portal (its "Show on" list), or one
// locked by age/grade that doesn't list Parent - never a class chat.
async function isStudentChat(category) {
  if (!category || category.scope === 'class' || category.parents_only) return false;
  const roles = await categoryRoleKeys(category.id);
  if (roles.includes('parent')) return false;
  if (roles.includes('student')) return true;
  return !!(category.lock_by_grade || category.lock_by_age);
}

// A parent can look at a student chat when one of their own children
// (a student in their family) is allowed in it.
async function parentCanViewStudentChat(category, family) {
  const children = (family || []).filter((m) => m.member_type === 'student');
  if (children.length === 0) return false;
  if (!(await isStudentChat(category))) return false;
  // Each child on their own: a chat locked to 5th grade opens for the
  // parent of a 5th grader, not because some other child is in it.
  for (const child of children) {
    if (await canAccessCategory(category, [child], ['student'])) return true;
  }
  return false;
}

// True if `memberId` is the one member specifically assigned to moderate
// THIS category (Moderate tab's own "dropdown menu to select member to
// moderate") - independent of whether they hold the sitewide manage_forum
// permission a Main Admin/coop_admin role already grants.
function isCategoryModerator(category, memberId) {
  return !!memberId && category.moderator_member_id === memberId;
}

async function accessibleCategories(family, accountRoleKeys) {
  const all = await listCategories();
  const out = [];
  for (const c of all) {
    if (await canAccessCategory(c, family, accountRoleKeys)) out.push(c);
  }
  return out;
}

// Threads sorted pinned-first, then by most recent activity (last post,
// or the thread's own creation if it somehow has none) - computed live
// from real post rows rather than a denormalized/cached "last activity"
// column that could drift.
// A real request: "this will then add their admin title label next to
// their name... when they post or comment in the chats." One admin can
// hold several positions (member_admin_positions, see utils/
// adminPositions.js) - string_agg'd into a single "President, Treasurer"
// label per author, same pattern as academics.js's own teacher_names.
// Null for a member who holds no admin position, same as authorName
// itself for a deleted member.
const ADMIN_TITLE_SUBQUERY = `(SELECT string_agg(ap.title, ', ' ORDER BY ap.position, LOWER(ap.title))
   FROM member_admin_positions map JOIN admin_positions ap ON ap.id = map.admin_position_id
   WHERE map.member_id = m.id) AS "authorAdminTitle"`;

async function listThreads(categoryId) {
  return db
    .prepare(
      `SELECT t.*, m.name AS "authorName", ${ADMIN_TITLE_SUBQUERY},
              COALESCE((SELECT MAX(p.created_at) FROM forum_posts p WHERE p.thread_id = t.id AND p.status = 'active'), t.created_at) AS "lastActivityAt",
              (SELECT COUNT(*) FROM forum_posts p WHERE p.thread_id = t.id AND p.status = 'active') AS "postCount"
       FROM forum_threads t
       LEFT JOIN members m ON m.id = t.member_id
       WHERE t.category_id = ?
       ORDER BY t.is_pinned DESC, "lastActivityAt" DESC`
    )
    .all(categoryId);
}

async function getThread(id) {
  return db
    .prepare(`SELECT t.*, m.name AS "authorName", ${ADMIN_TITLE_SUBQUERY} FROM forum_threads t LEFT JOIN members m ON m.id = t.member_id WHERE t.id = ?`)
    .get(id);
}

async function createThread(categoryId, title, bodyHtml, memberId, accountId) {
  const threadInfo = await db.prepare('INSERT INTO forum_threads (category_id, title, member_id, account_id) VALUES (?, ?, ?, ?)').run(categoryId, title, memberId, accountId);
  const threadId = threadInfo.lastInsertRowid;
  await db.prepare('INSERT INTO forum_posts (thread_id, member_id, account_id, body_html) VALUES (?, ?, ?, ?)').run(threadId, memberId, accountId, sanitizePostBody(bodyHtml));
  return threadId;
}

// createdAtLabel is a real request: "date and time on chat room posts
// should be August 3, 2026 at 6:09pm" - computed here (not at render
// time) so both the full-page thread view and the live chat room feed's
// own JSON (same rows, see feed.json's route) get it for free.
async function listPosts(threadId) {
  const rows = await db
    .prepare(
      `SELECT p.*, m.name AS "authorName", m.photo_path AS "authorPhotoPath", ${ADMIN_TITLE_SUBQUERY} FROM forum_posts p
       LEFT JOIN members m ON m.id = p.member_id
       WHERE p.thread_id = ? ORDER BY p.created_at`
    )
    .all(threadId);
  return rows.map((r) => ({ ...r, createdAtLabel: formatChatTimestamp(r.created_at) }));
}

async function addPost(threadId, bodyHtml, memberId, accountId) {
  const info = await db.prepare('INSERT INTO forum_posts (thread_id, member_id, account_id, body_html) VALUES (?, ?, ?, ?)').run(threadId, memberId, accountId, sanitizePostBody(bodyHtml));
  await db.prepare('UPDATE forum_threads SET updated_at = now_text() WHERE id = ?').run(threadId);
  return info.lastInsertRowid;
}

async function getPost(id) {
  return db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(id);
}

// Same shape as a row from listPosts() (author name/admin title joined
// in) for a single post - the live chat room feed's own AJAX post route
// uses this to hand back the just-created message without a second round
// trip through the full thread.
async function getPostWithAuthor(id) {
  const row = await db
    .prepare(`SELECT p.*, m.name AS "authorName", m.photo_path AS "authorPhotoPath", ${ADMIN_TITLE_SUBQUERY} FROM forum_posts p LEFT JOIN members m ON m.id = p.member_id WHERE p.id = ?`)
    .get(id);
  return row ? { ...row, createdAtLabel: formatChatTimestamp(row.created_at) } : row;
}

// Every edit keeps the earlier version (forum_post_revisions) so a
// moderator can still see what was there - a real request: "Moderator
// should be able to see the removed post and anything someone tries to
// delete." Editing a post down to nothing is the only way a member can
// "delete" their own words.
async function editPost(id, bodyHtml, actorAccountId = null) {
  const before = await db.prepare('SELECT body_html FROM forum_posts WHERE id = ?').get(id);
  const after = sanitizePostBody(bodyHtml);
  if (before && before.body_html !== after) {
    await db.prepare('INSERT INTO forum_post_revisions (post_id, body_html, edited_by_account_id) VALUES (?, ?, ?)').run(id, before.body_html, actorAccountId);
  }
  await db.prepare("UPDATE forum_posts SET body_html = ?, updated_at = now_text(), edited_at = now_text() WHERE id = ?").run(after, id);
}

// Earlier versions of every post in a thread, for moderators:
// { postId: [{ body_html, created_at, editorName }, ...oldest first] }.
async function revisionsForThread(threadId) {
  const rows = await db
    .prepare(
      `SELECT r.post_id, r.body_html, r.created_at, m.name AS "editorName"
       FROM forum_post_revisions r
       JOIN forum_posts p ON p.id = r.post_id
       LEFT JOIN member_accounts ma ON ma.id = r.edited_by_account_id
       LEFT JOIN members m ON m.id = ma.member_id
       WHERE p.thread_id = ? ORDER BY r.id`
    )
    .all(threadId);
  const byPost = {};
  for (const r of rows) {
    (byPost[r.post_id] = byPost[r.post_id] || []).push({ body_html: r.body_html, created_at: r.created_at, editedAtLabel: formatChatTimestamp(r.created_at), editorName: r.editorName });
  }
  return byPost;
}

// A message that never went out (curse/blocked word): kept hidden so
// moderators can see what someone tried to post.
async function addHiddenPost(threadId, bodyHtml, memberId, accountId, reason) {
  const info = await db
    .prepare("INSERT INTO forum_posts (thread_id, member_id, account_id, body_html, status, removed_reason) VALUES (?, ?, ?, ?, 'removed', ?)")
    .run(threadId, memberId, accountId, sanitizePostBody(bodyHtml), reason);
  return info.lastInsertRowid;
}

// --- Moderation (handoff's own "an audit trail for moderation actions"
// requirement - every one of these writes a forum_moderation_actions
// row, not just the state change itself). ---

async function logModeration(actorAccountId, action, targetType, targetId, detail) {
  await db.prepare('INSERT INTO forum_moderation_actions (actor_account_id, action, target_type, target_id, detail) VALUES (?, ?, ?, ?, ?)').run(actorAccountId, action, targetType, targetId, detail || null);
}

async function removePost(id, actorAccountId, reason = 'moderator') {
  await db.prepare("UPDATE forum_posts SET status = 'removed', removed_reason = ?, updated_at = now_text() WHERE id = ?").run(reason, id);
  await logModeration(actorAccountId, 'remove', 'post', id, reason === 'moderator' ? null : reason);
}

// A real request: "Admins should be able to delete any posts, comments
// or chat submissions without moderator approval." A real delete (gone
// for everyone, no "Removed" placeholder, no Restore) - the soft
// removePost above is still what a non-admin chat moderator gets.
async function deletePost(id, actorAccountId) {
  await db.prepare('DELETE FROM forum_posts WHERE id = ?').run(id);
  await logModeration(actorAccountId, 'delete', 'post', id, null);
}

// Deletes a whole thread (its opening post and every comment).
async function deleteThread(id, actorAccountId) {
  await db.prepare('DELETE FROM forum_threads WHERE id = ?').run(id);
  await logModeration(actorAccountId, 'delete', 'thread', id, null);
}

// Whether deleting this post means deleting its whole thread: a chat
// group's opening post IS the thread, but a chat room keeps every message
// in one long-lived thread, so a room message is only ever itself.
async function postDeletesThread(post, category) {
  if (!post || (category && category.is_chat_room)) return false;
  const first = await db.prepare('SELECT id FROM forum_posts WHERE thread_id = ? ORDER BY created_at, id LIMIT 1').get(post.thread_id);
  return !!first && Number(first.id) === Number(post.id);
}

async function restorePost(id, actorAccountId) {
  await db.prepare("UPDATE forum_posts SET status = 'active', removed_reason = NULL, updated_at = now_text() WHERE id = ?").run(id);
  await logModeration(actorAccountId, 'restore', 'post', id, null);
}

async function setThreadPinned(id, pinned, actorAccountId) {
  await db.prepare('UPDATE forum_threads SET is_pinned = ?, updated_at = now_text() WHERE id = ?').run(pinned ? 1 : 0, id);
  await logModeration(actorAccountId, pinned ? 'pin' : 'unpin', 'thread', id, null);
}

async function setThreadLocked(id, locked, actorAccountId) {
  await db.prepare('UPDATE forum_threads SET is_locked = ?, updated_at = now_text() WHERE id = ?').run(locked ? 1 : 0, id);
  await logModeration(actorAccountId, locked ? 'lock' : 'unlock', 'thread', id, null);
}

async function setThreadArchived(id, archived, actorAccountId) {
  await db.prepare("UPDATE forum_threads SET status = ?, updated_at = now_text() WHERE id = ?").run(archived ? 'archived' : 'active', id);
  await logModeration(actorAccountId, archived ? 'archive' : 'unarchive', 'thread', id, null);
}

async function moveThread(id, newCategoryId, actorAccountId) {
  await db.prepare('UPDATE forum_threads SET category_id = ?, updated_at = now_text() WHERE id = ?').run(newCategoryId, id);
  await logModeration(actorAccountId, 'move', 'thread', id, `to category ${newCategoryId}`);
}

async function logEdit(actorAccountId, postId) {
  await logModeration(actorAccountId, 'edit', 'post', postId, null);
}

// A real request (Main Admin Chat's own Archive tab): "main admin portal
// chat should have the tabs new chat, moderate, archive." Categories
// themselves have no archive concept - only a hard delete ("this removes
// every thread and post in it") - but individual THREADS already do
// (forum_threads.status, set by routes/forums.js's own member-facing
// archive/unarchive buttons via setThreadArchived above), so the Archive
// tab surfaces exactly that: every thread any member or moderator has
// archived, across every category, with a way to restore it.
async function archivedThreads() {
  return db
    .prepare(
      `SELECT t.*, m.name AS "authorName", c.name AS "categoryName", c.id AS "categoryId"
       FROM forum_threads t
       LEFT JOIN members m ON m.id = t.member_id
       LEFT JOIN forum_categories c ON c.id = t.category_id
       WHERE t.status = 'archived'
       ORDER BY t.updated_at DESC`
    )
    .all();
}

async function moderationLog(limit = 100) {
  return db
    .prepare(
      `SELECT a.*, ma.name AS "memberName" FROM forum_moderation_actions a
       LEFT JOIN member_accounts mac ON mac.id = a.actor_account_id
       LEFT JOIN members ma ON ma.id = mac.member_id
       ORDER BY a.created_at DESC LIMIT ?`
    )
    .all(limit);
}

module.exports = {
  isReadOnlyForMember,
  groupCategoriesForChatPage,
  deletePost,
  deleteThread,
  postDeletesThread,
  listCategories,
  getCategory,
  createCategory,
  categoryForClass,
  setCategoryLocked,
  setCategoryArchived,
  deleteCategory,
  updateCategorySettings,
  allowedFamilyIds,
  categoryRoleKeys,
  GRADE_OPTIONS,
  AGE_OPTIONS,
  parseAgeGroupList,
  subscriberMemberIds,
  setSubscribers,
  canAccessCategory,
  isStudentChat,
  parentCanViewStudentChat,
  isCategoryModerator,
  accessibleCategories,
  listThreads,
  getThread,
  createThread,
  listPosts,
  addPost,
  getPost,
  getPostWithAuthor,
  editPost,
  revisionsForThread,
  addHiddenPost,
  removePost,
  restorePost,
  setThreadPinned,
  setThreadLocked,
  setThreadArchived,
  moveThread,
  logEdit,
  archivedThreads,
  moderationLog,
};
