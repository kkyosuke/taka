export default {
  files: {
    "identity": "src/server/tasks/identity.ts",
    "grants": "src/server/oauth/grants.ts",
    "protocol": "src/server/oauth/protocol.ts",
    "authSettings": "src/lib/auth-settings.ts",
    "cron": "src/server/cron.ts",
  },
  cases: [
    ["identity", "eq(mcpGrant.agentId, id), canDelete", "eq(mcpGrant.agentId, ''), canDelete"],
    ["grants", "isNull(userRestriction.userId),", "undefined,"],
    ["protocol", "if (authHeader === null) return invalid(\"invalid_client\");", "if (true) return invalid(\"invalid_client\");"],
    ["authSettings", "if (ctx.body?.type !== \"sign-in\")\n          throw new APIError(\"BAD_REQUEST\", { message: \"Unsupported OTP purpose\" });", "if (false)\n          throw new APIError(\"BAD_REQUEST\", { message: \"Unsupported OTP purpose\" });"],
    ["cron", "!timingSafeEqual(", "false && !timingSafeEqual("],
  ],
};
