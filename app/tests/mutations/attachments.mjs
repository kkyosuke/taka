export default {
  files: {
    "attachments": "src/server/attachments/service.ts",
  },
  cases: [
    ["attachments", "if (retryId === null && policyMismatch)", "if (false)"],
  ],
};
