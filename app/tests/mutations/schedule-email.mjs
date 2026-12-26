export default {
  files: {
    "channelPreferences": "src/server/notifications/preferences.ts",
    "delivery": "src/server/notifications/delivery.ts",
  },
  cases: [
    ["channelPreferences", "and(enabled(\"all\"), enabled(topic))", "enabled(topic)"],
    ["delivery", "channelEnabled(db, userId, \"email\", \"schedule_overdue\", job.dueAt)", "undefined"],
    ["delivery", "channelEnabled(db, slot.userId, \"email\", \"schedule_overdue\", slot.dueAt)", "channelEnabled(db, slot.userId, \"email\", \"schedule_overdue\")"],
    ["delivery", "const headline = recipient.assignedToOwner", "const headline = false"],
  ],
};
