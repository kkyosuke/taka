export default {
  files: {
    "forecast": "src/server/forecast.ts",
  },
  cases: [
    ["forecast", "if (cached && cached.expiresAt > now.getTime()) return cached.value;", "if (cached) return cached.value;"],
  ],
};
