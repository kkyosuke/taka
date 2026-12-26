export default {
  files: {
    "eventPush": "src/server/notifications/event-push.ts",
    "health": "src/server/health.ts",
  },
  cases: [
    ["eventPush", "gt(queue.dueAt, now - DAY)", "gte(queue.dueAt, now - DAY)"],
    ["eventPush", "eq(board.id, actor.boardId)", "undefined"],
    ["eventPush", "asc(queue.signalAt), asc(queue.dueAt), asc(taskEvent.sequence)", "asc(queue.signalAt)"],
    ["health", "web.n+reminders.n+events.n", "web.n+reminders.n"],
  ],
};
