export default {
  files: {
    "pushWorker": "public/push-sw.js",
  },
  cases: [
    ["pushWorker", "if (typeof count !== \"number\" || !Number.isInteger(count) || count < 0) return;", "if (typeof count !== \"number\") return;"],
    ["pushWorker", "if (count > 0) await nav.setAppBadge?.(count);", "if (count >= 0) await nav.setAppBadge?.(count);"],
    ["pushWorker", "news ? \"/#news\" : \"/app?launch=home\" + hash", "news ? \"/app#news\" : \"/app?launch=home\" + hash"],
    ["pushWorker", "taskLink(event.notification.data?.taskId)", "null"],
    ["pushWorker", "body: assignedToOwner === true", "body: false"],
    ["pushWorker", "if (topic === \"mention\")", "if (false && topic === \"mention\")"],
  ],
};
