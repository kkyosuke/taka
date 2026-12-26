export default {
  files: {
    "diagnostic": "src/server/tasks/ask.ts",
    "githubConnection": "src/server/integrations/github.ts",
    "githubReviews": "src/server/tasks/github-reviews.ts",
    "tools": "src/server/tasks/hayate-tools.ts",
  },
  cases: [
    ["githubReviews", "pr.state !== \"OPEN\"", "false"],
    ["githubReviews", "r.requestedReviewer?.databaseId === account", "true"],
    ["githubReviews", "title !== item.title", "false"],
    ["githubReviews", "url !== item.url", "false"],
    ["githubReviews", "!actor.userId || input.boardId !== actor.boardId", "!actor.userId"],
    ["githubReviews", "projectId ? inArray(board.id,", "false ? inArray(board.id,"],
    ["diagnostic", "tools === chatTools || tools.allows(\"list_github_reviews\")", "tools === chatTools"],
    ["tools", "if (await githubLinked(db, userId, github.config))", "if (true)"],
    ["tools", "d.name !== \"list_github_reviews\" &&", ""],
    ["githubConnection", "if (!stillLinked) throw new Reconnect();", ""],
    ["githubConnection", "set({ credential: \"\" })", "set({ credential: row.credential })"],
  ],
};
