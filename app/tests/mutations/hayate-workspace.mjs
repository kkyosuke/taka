export default {
  files: { views: "public/live/hayate-views.js", actions: "public/live/hayate-actions.js", contexts: "public/live/hayate-contexts.js" },
  cases: [
    ["actions", "Boolean(questionId) && questionId === task.latestEventId", "true"],
    ["actions", "Boolean(questionId) && questionId === task.latestEventId", "questionId === task.latestEventId"],
    ["views", "!projectId || schedules.get(item.scheduleId)?.projectId === projectId", "true"],
    ["actions", "task.canEdit === false", "false"],
    ["actions", "task.canReply !== false", "true"],
    ["actions", 'task.paused ? "restart" : "pause"', '"pause"'],
    ["contexts", "keep.length >= hayateContextMax", "keep.length > hayateContextMax"],
    ["contexts", "(toggle || !item.pinned)", "true"],
    ["actions", "tasks.every(t => hayateAvailableActions(t).includes(action))", "true"],
    ["actions", "lists.every(list => list.some", "lists.some(list => list.some"],
    ["actions", "if (view.more)", "if (true)"],
  ],
};
