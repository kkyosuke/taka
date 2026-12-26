export default {
  files: {
    "undoBar": "public/live/undo-bar.js",
  },
  cases: [
    ["undoBar", "return Math.min(MAX_DURATION, Math.max(MIN_DURATION, Math.round(raw)));", "return Math.round(raw);"],
    ["undoBar", "if (active) commit(active.id);", "if (false) commit(active.id);"],
    ["undoBar", "if (!entry || entry.settled) return false;\n      if (targetId != null && entry.id !== targetId) return false;\n      entry.settled = true;\n      clearTimer(entry);\n      active = null;\n      entry.onDismiss?.(\"undo\");", "if (!entry) return false;\n      if (targetId != null && entry.id !== targetId) return false;\n      entry.settled = true;\n      clearTimer(entry);\n      entry.onDismiss?.(\"undo\");"],
    ["undoBar", "entry.remaining = Math.max(250, entry.remaining - elapsed);", "entry.remaining = entry.duration;"],
    ["undoBar", "if (!options || typeof options.message !== \"string\" || !options.message.trim()) {", "if (false) {"],
    ["undoBar", "entry.timer = schedule(() => commit(entry.id), entry.remaining);", "entry.timer = schedule(() => commit(entry.id), entry.duration);"],
  ],
};
