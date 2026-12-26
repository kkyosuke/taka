export default {
  files: {
    "chat": "public/live/hayate.js",
    "groups": "src/shared/hayate-groups.ts",
  },
  cases: [
    ["chat", "Math.min(44, Math.max(0, space))", "44"],
    ["chat", "if (distance <= 0) return [];", "if (distance < 0) return [];"],
    ["groups", "start + 6 * hour", "start + 7 * hour"],
  ],
};
