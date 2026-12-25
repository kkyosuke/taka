export default {
  files: {
    "channelPreferences": "src/server/notifications/preferences.ts",
  },
  cases: [
    ["channelPreferences", "setWhere: ne(setting.enabled, enabled)", "setWhere: undefined"],
  ],
};
