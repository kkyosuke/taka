export default {
  files: { actions: "public/live/hayate-actions.js", contexts: "public/live/hayate-contexts.js" },
  cases: [
    ["actions", "task.canEdit === false", "false"],
    ["actions", "task.canReply !== false", "true"],
    ["actions", 'task.paused ? "restart" : "pause"', '"pause"'],
    ["contexts", "keep.length >= hayateContextMax", "keep.length > hayateContextMax"],
    ["contexts", "!item.pinned && hayateContextKey(item)", "hayateContextKey(item)"],
  ],
};
