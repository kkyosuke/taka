export default {
  files: {
    "delivery": "src/server/notifications/delivery.ts",
    "emailSwitch": "drizzle/0045_notification_channels.sql",
  },
  cases: [
    ["delivery", "options.origin + \"/app#notifications\"", "options.origin + \"/#notifications\""],
    ["delivery", "options.origin + \"/app#tasks/\"", "options.origin + \"/#tasks/\""],
    ["emailSwitch", "AND (enabled=0 OR updated_at>NEW.next_attempt_at)", "AND 0"],
    ["delivery", "channelEnabled(db, userId, \"email\", \"all\", taskEvent.occurredAt)", "undefined"],
    ["delivery", "channelEnabled(db, userId, \"email\", \"all\", announcement.publishedAt)", "undefined"],
    ["delivery", "CASE WHEN ${prepared.eligible}", "CASE WHEN 1"],
    ["delivery", "isNull(task.cancelledAt)", "undefined"],
  ],
};
