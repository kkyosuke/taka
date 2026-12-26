export default {
  files: {
    "githubConnection": "src/server/integrations/github.ts",
  },
  cases: [
    ["githubConnection", "if (!saved) return null;", "if (false) return null;"],
    ["githubConnection", "unlinkedOnly ? isNull(links.credential)", "false ? isNull(links.credential)"],
    ["githubConnection", "added: !!row", "added: true"],
    ["githubConnection", "redirect: \"manual\"", "redirect: \"follow\""],
    ["githubConnection", "gt(links.stateUntil, Date.now())", "gt(links.stateUntil, -1)"],
    ["githubConnection", "session.userId, session.sessionId, state", "session.userId, \"\", state"],
    ["githubConnection", "attempt.githubId !== user.id", "false"],
    ["githubConnection", "!suspended_at &&", "true &&"],
    ["githubConnection", ".from(links).where(eq(links.userId, userId))", ".from(links)"],
  ],
};
