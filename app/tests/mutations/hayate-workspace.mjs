export default {
  files: { contexts: "public/live/hayate-contexts.js" },
  cases: [
    ["contexts", "keep.length >= hayateContextMax", "keep.length > hayateContextMax"],
    ["contexts", "!item.pinned && hayateContextKey(item)", "hayateContextKey(item)"],
  ],
};
