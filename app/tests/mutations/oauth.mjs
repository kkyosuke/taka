export default {
  files: {
    "identity": "src/server/tasks/identity.ts",
  },
  cases: [
    ["identity", "eq(mcpGrant.agentId, id), canDelete", "eq(mcpGrant.agentId, ''), canDelete"],
  ],
};
