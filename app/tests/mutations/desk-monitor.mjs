export default {
  files: {
    "deskMonitor": "public/live/desk-monitor.js",
  },
  cases: [
    ["deskMonitor", "const MAX_COMPACT_HEIGHT = 540;", "const MAX_COMPACT_HEIGHT = 900;"],
    ["deskMonitor", "const MIN_LANDSCAPE_WIDTH = 560;", "const MIN_LANDSCAPE_WIDTH = 200;"],
    ["deskMonitor", "return width >= MIN_LANDSCAPE_WIDTH && height <= MAX_COMPACT_HEIGHT && width > height;", "return width >= MIN_LANDSCAPE_WIDTH && height < MAX_COMPACT_HEIGHT && width > height;"],
    ["deskMonitor", "if (!opts || !opts.enabled) return false;", "if (!opts) return false;"],
    ["deskMonitor", "if (opts.dismissedInSession) return false;", "if (false) return false;"],
    ["deskMonitor", "const inProgress = tasks.filter((t) => t.status === \"in_progress\" && !t.sharedProject);", "const inProgress = tasks.filter((t) => t.status === \"in_progress\");"],
  ],
};
