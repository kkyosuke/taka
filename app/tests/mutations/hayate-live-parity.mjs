export default {
  files: {
    groups: "src/shared/hayate-groups.ts",
    tools: "src/server/tasks/hayate-tools.ts",
    contexts: "src/server/tasks/hayate-contexts.ts",
    ask: "src/server/tasks/ask.ts",
    session: "src/server/live/session.ts",
    relay: "src/server/live/relay.ts",
    liveClient: "public/live/hayate-live.js",
    contextsClient: "public/live/hayate-contexts.js",
    actionsClient: "public/live/hayate-actions.js",
    viewsClient: "public/live/hayate-views.js",
  },
  cases: [
    // hayate-groups.ts
    ["groups", "const at = time(t.scheduledAt ?? t.stepStartAt);", "const at = time(t.scheduledAt);"],
    ["groups", "t.status !== \"cancelled\" &&\n      t.canEdit !== false &&", "t.status !== \"cancelled\" &&\n      true &&"],
    ["groups", "!t.paused && t.canReply !== false", "true"],
    // hayate-tools.ts
    ["tools", "if (f.date === \"scheduled\" && t.status === \"cancelled\") return false;", "if (false) return false;"],
    ["tools", "const scheduledRef = t.scheduledAt ?? t.stepStartAt;", "const scheduledRef = t.scheduledAt;"],
    ["tools", "const futureStepStart = Boolean(task.stepStartAt && task.stepStartAt.getTime() > now.getTime());", "const futureStepStart = false;"],
    ["tools", "if (!allowed) return { data: { error: \"action_unavailable\" } };", "if (false) return { data: { error: \"action_unavailable\" } };"],
    ["tools", "if (!attachedTasks.every((item) => availableTaskActions(item, now).includes(proposal.action))) return;", "if (false) return;"],
    ["tools", "export function withLiveReadOnlyWorkspace(tools: ReturnType<typeof buildProfile>) {\n  return profile(\n    declarations.filter(\n      d => tools.allows(d.name) || workspaceView(d.name) || d.name === \"get_selected_tasks\",\n    ),\n  );\n}", "export function withLiveReadOnlyWorkspace(tools: ReturnType<typeof buildProfile>) {\n  return withLiveWorkspace(tools);\n}"],
    // hayate-contexts.ts & ask.ts
    ["contexts", "...(isWaitingForStartTime(match, now) ? { waitingForStartTime: true } : {}),", ""],
    ["ask", "attachedTasks.every((t) => t.canEdit !== false)", "true"],
    // live/session.ts & live/relay.ts
    ["session", "p.sbid === p.bid ||\n      !isProjectMemberRole(p.srole) ||\n      p.gh !== false", "false"],
    ["session", "const gh = sharedProject ? false : Boolean(await linkedChatTools(db, actor.userId, github));", "const gh = Boolean(await linkedChatTools(db, actor.userId, github));"],
    ["session", "ticket.sbid\n                ? projectAccessExistsSql(ticket.uid, ticket.sbid, ticket.pid, \"read\")", "ticket.sbid\n                ? sql`1 = 1`"],
    ["relay", "if (!freshAccess || freshAccess.boardId !== sharedProject.boardId) {\n          return { data: { error: \"project_unavailable\" } };\n        }", "if (false) {\n          return { data: { error: \"project_unavailable\" } };\n        }"],
    ["relay", "if (\n          !canEditProjectTasks(freshAccess.role) &&\n          (call.name === \"propose_task\" || call.name === \"propose_action\" || call.name === \"propose_bulk\")\n        ) {\n          return { data: { error: \"action_unavailable\" } };\n        }", "if (false) {\n          return { data: { error: \"action_unavailable\" } };\n        }"],
    // client helpers
    ["actionsClient", "matches.length === 1 ? matches[0] : null", "matches[0] ?? null"],
    ["actionsClient", "if (!Object.hasOwn(proposal, key)) continue;", "if (proposal[key] == null) continue;"],
    ["liveClient", "setState(\"ended\");\n        render();", "setState(\"idle\");"],
    ["liveClient", "if (myGen !== generation || state === \"idle\" || state === \"error\" || state === \"ended\") return;\n      if (!isReady) {", "if (myGen !== generation || state === \"idle\" || state === \"error\") return;\n      if (!isReady) {"],
    ["contextsClient", "if (task.status === \"in_progress\" && task.paused) return \"一時停止中\";", "if (false) return \"一時停止中\";"],
    ["contextsClient", "if (task.status === \"pending\" && task.hasPrivateBlocker) return \"先行タスク待ち\";", "if (false) return \"先行タスク待ち\";"],
    ["actionsClient", "const futureStepStart = Boolean(task.stepStartAt && Date.parse(task.stepStartAt) > now);", "const futureStepStart = false;"],
    ["viewsClient", "return rows.filter(row => !excludedTaskIds.has(row.task.id));", "return rows.slice();"],
    ["viewsClient", "if (projectId && t.projectId !== projectId) continue;", "if (false) continue;"],
  ],
};
