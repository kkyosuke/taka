export default {
  files: {
    liveProtocol: "src/server/live/protocol.ts",
    liveRelay: "src/server/live/relay.ts",
    liveGateway: "src/server/live/gateway.ts",
    attachments: "src/server/attachments/service.ts",
    githubReviews: "src/server/tasks/github-reviews.ts",
    github: "src/server/integrations/github.ts",
    hayateTools: "src/server/tasks/hayate-tools.ts",
    hayateContexts: "src/server/tasks/hayate-contexts.ts",
    geminiGateway: "src/server/intake-runner/gemini-gateway.ts",
    runner: "src/server/intake-runner/runner.ts",
  },
  cases: [
    // live/protocol.ts & live/relay.ts: combined usageMetadata & totalTokenCount
    ["liveProtocol", "      ...(usage ? { usage } : {}),\n    };\n  }\n\n  if (usage) {", "    };\n  }\n\n  if (usage) {"],
    ["liveProtocol", "  const output = hasOutput ? rawOutput : 0;", "  if (!hasOutput) return undefined;\n  const output = rawOutput;"],
    ["liveRelay", "const totalTokens = Math.max(attachedUsage.input + attachedUsage.output, attachedUsage.total ?? 0);", "const totalTokens = attachedUsage.input + attachedUsage.output;"],
    // live/gateway.ts & live/relay.ts: connect timeout signal, timer cleanup after 101, timeout error mapping, raced socket close, late probe socket cleanup, remaining lease duration & upstream cleanup
    ["liveGateway", "      signal: controller.signal,", ""],
    ["liveGateway", "    clearTimeout(timer);", ""],
    ["liveGateway", "    if (controller.signal.aborted) {\n      throw new LiveConnectTimeoutError();\n    }", "    if (false) {\n      throw new LiveConnectTimeoutError();\n    }"],
    ["liveGateway", "  if (controller.signal.aborted) {\n    if (response.webSocket) {", "  if (false) {\n    if (response.webSocket) {"],
    ["liveGateway", "        if (connectTimedOut) {\n          try {\n            lateSocket.close(1000, \"probe_connect_timeout\");\n          } catch {\n            /* ignore */\n          }\n        }", ""],
    ["liveRelay", "    const remainingMs = Math.min(maxDurationMs, leaseUntil - now());\n    if (remainingMs <= 0) {\n      return jsonError(502, \"LIVE_UPSTREAM_UNAVAILABLE\");\n    }", "    const remainingMs = maxDurationMs;"],
    ["liveRelay", "      if (upstream) {\n        try {\n          upstream.close(1011, \"handoff_aborted\");\n        } catch {\n          /* ignore */\n        }\n      }", ""],
    // attachments/service.ts: global retryId collision before staging
    ["attachments", "if (retired || takenLegacy || takenDoc) throw new TaskError(409, \"この添付IDは再送できません。画像を選び直してください。\");", "if (retired) throw new TaskError(409, \"この添付IDは再送できません。画像を選び直してください。\");"],
    // tasks/github-reviews.ts: NOT NULL race -> 403
    ["githubReviews", '    if (cause.includes("NOT NULL constraint failed")) forbidden();', ""],
    // integrations/github.ts: concurrent refresh recovery & linked check
    ["github", "        if (error instanceof Reconnect && (await reloadRefreshed())) {\n          refreshed = undefined;\n        } else {\n          throw error;\n        }", "        throw error;"],
    ["github", "const [stillLinked] = await db.select({ id: links.githubId }).from(links).where(linked());", "const [stillLinked] = await db.select({ id: links.githubId }).from(links).where(current());"],
    // hayate-tools.ts & hayate-contexts.ts: NFKC keyword bound & waiting_for_input/canReply guards
    ["hayateTools", "      const n = v.normalize(\"NFKC\").trim();\n      return n.length >= 1 && n.length <= 500;", "      return true;"],
    ["hayateTools", '        (task.status !== "waiting_for_input" ||', "        (false ||"],
    ["hayateContexts", '      single.status === "waiting_for_input" &&', "      true &&"],
    ["hayateContexts", "      single.canReply !== false", "      true"],
    // gemini-gateway.ts & intake-runner/runner.ts: thought-part filter & post-reserve refund
    ["geminiGateway", "  const visible = parts.filter((part: { thought?: unknown } | null | undefined) => !part?.thought);", "  const visible = parts;"],
    ["runner", "      let active: { id: string } | undefined;\n      try {\n        [active] = await db.update(task).set({ hayateDecision: { gemini: \"checking\", reason: \"\" } })\n          .where(pending()).returning({ id: task.id });\n      } catch (error) {\n        await releaseAiCall(db, actor.boardId, quota.month, new Date()).catch(() => {});\n        throw error;\n      }", "      const [active] = await db.update(task).set({ hayateDecision: { gemini: \"checking\", reason: \"\" } })\n        .where(pending()).returning({ id: task.id });"],
  ],
};
