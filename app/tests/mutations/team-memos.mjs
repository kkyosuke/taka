export default {
  files: {
    "memos": "src/server/tasks/memos.ts",
    "preferences": "src/server/notifications/preferences.ts",
    "delivery": "src/server/notifications/delivery.ts",
    "mentionPush": "src/server/notifications/mention-push.ts",
  },
  cases: [
    ["memos", "if (!actor.userId) forbidden();", "if (!actor.userId && false) forbidden();"],
    ["memos", "if (memberIds.has(id) && id !== authorUserId) mentioned.add(id);", "if (memberIds.has(id)) mentioned.add(id);"],
    ["memos", "if (member.userId !== authorUserId) mentioned.add(member.userId);", "mentioned.add(member.userId);"],
    ["memos", "if (!ctx.isShared) {", "if (false && !ctx.isShared) {"],
    ["memos", "canPost: true,", "canPost: row.memberRole !== 'viewer',"],
    ["preferences", "setWhere: ne(mentionNotificationPreference.enabled, enabled),", "setWhere: undefined,"],
    ["delivery", "mentionChannelEnabled(db, userId, \"email\", job.dueAt),", "sql`1 = 1`,"],
    ["mentionPush", "mentionChannelEnabled(db, queue.userId, \"push\", queue.dueAt),", "sql`1 = 1`,"],
  ],
};
