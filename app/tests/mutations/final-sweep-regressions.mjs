export default {
  files: {
    planEditor: "public/live/plan-editor.js",
    detail: "public/live/detail.js",
    hayateLive: "public/live/hayate-live.js",
    shakeGesture: "public/live/shake-gesture.js",
    reasons: "public/live/reasons.js",
    oauthAuthorize: "src/app/oauth/authorize/page.tsx",
    admin: "public/live/admin.js",
    morning: "public/live/morning.js",
    chat: "public/live/hayate.js",
  },
  cases: [
    // 1. plan-editor.js: tag-less (null) schedule deleted-agent and unlisted-human preservation
    [
      "planEditor",
      "plan && plan.assignedToOwner && (proj?.id ?? null) === (plan.projectId ?? null) &&",
      "plan && plan.assignedToOwner && proj?.id === (plan.projectId ?? null) &&",
    ],
    [
      "planEditor",
      "      plan && !plan.assignedToOwner && currentAssignee &&\n      (proj?.id ?? null) === (plan.projectId ?? null) &&",
      "      plan && !plan.assignedToOwner && currentAssignee &&\n      proj?.id === plan.projectId &&",
    ],

    // 2. detail.js: preload structuredReport.details for task and events
    [
      "detail",
      "      task.message,\n      task.structuredReport?.details,",
      "      task.message,",
    ],
    [
      "detail",
      "      ...task.events.map((event) => event.body),\n      ...task.events.map((event) => event.structuredReport?.details),",
      "      ...task.events.map((event) => event.body),",
    ],

    // 3. hayate-live.js: avoid clobbering active stream on stale getUserMedia and release on AudioContext throw
    [
      "hayateLive",
      "    const captured = await navigator.mediaDevices.getUserMedia({\n      audio: {\n        echoCancellation: true,\n        noiseSuppression: true,\n        autoGainControl: true,\n        channelCount: 1,\n      },\n    });\n    if (myGen !== generation || !dialog.open || document.hidden) {\n      for (const track of captured.getTracks()) track.stop();\n      return;\n    }\n    stream = captured;",
      "    stream = await navigator.mediaDevices.getUserMedia({\n      audio: {\n        echoCancellation: true,\n        noiseSuppression: true,\n        autoGainControl: true,\n        channelCount: 1,\n      },\n    });\n    if (myGen !== generation || !dialog.open) {\n      for (const track of stream.getTracks()) track.stop();\n      stream = null;\n      return;\n    }",
    ],
    [
      "hayateLive",
      "    } catch (err) {\n      releaseMediaAndSocket(false);\n      throw err;\n    }",
      "    } catch (err) {\n      throw err;\n    }",
    ],

    // 4. shake-gesture.js: orientation-independent gravity compensation and all-null guard
    [
      "shakeGesture",
      "      : g && (g.x != null || g.y != null || g.z != null)\n        ? { x: Math.abs(accelMagnitude(g) - 9.81), y: 0, z: 0 }",
      "      : g\n        ? { x: g.x || 0, y: (g.y || 0) - 9.81, z: g.z || 0 }",
    ],
    [
      "shakeGesture",
      "      : g && (g.x != null || g.y != null || g.z != null)\n        ? { x: Math.abs(accelMagnitude(g) - 9.81), y: 0, z: 0 }",
      "      : g && (g.x != null || g.y != null || g.z != null)\n        ? { x: 0, y: 0, z: 0 }",
    ],

    // 5. reasons.js: private blocker badge
    [
      "reasons",
      '    if (t.hasPrivateBlocker) return ["先行タスク待ち", "先行タスクの完了が必要です"];',
      "",
    ],

    // 6. oauth/authorize/page.tsx: catch TaskError(403) around resolveActor
    [
      "oauthAuthorize",
      "  let owner;\n  try {\n    owner = await resolveActor(db, null, async () => session.user.id);\n  } catch (error) {\n    if (error instanceof TaskError && error.status === 403) {\n      return (\n        <p role=\"alert\">\n          このアカウントでは現在 MCP 接続を利用できません。\n        </p>\n      );\n    }\n    throw error;\n  }",
      "  const owner = await resolveActor(db, null, async () => session.user.id);",
    ],

    // 7. admin.js: 401/403 halt and non-JSON catch
    [
      "admin",
      '    if (response.status === 401) {\n      location.replace("/login");\n      return new Promise(() => {});\n    }',
      '    if (response.status === 401) location.replace("/login");',
    ],
    [
      "admin",
      "    if (response.status === 403) {\n      location.reload();\n      return new Promise(() => {});\n    }",
      "    if (response.status === 403) location.reload();",
    ],
    [
      "admin",
      "    const json = await response.json().catch(() => null);\n    if (!response.ok || !json || typeof json !== \"object\")\n      throw Error(json?.error || \"管理情報を取得できませんでした。\");",
      "    const json = await response.json();\n    if (!response.ok)\n      throw Error(json.error || \"管理情報を取得できませんでした。\");",
    ],

    ["chat", 'title="チャットに追加" aria-pressed="false">', 'title="チャットに追加" aria-pressed="false">選択'],
    ["chat", '    </a>\n    <button type="button" class="hayate-pick"', '    <span>›</span></a>\n    <button type="button" class="hayate-pick"'],
    ["chat", 'class="pick-check"', 'class="pick-add"'],
    ["chat", "(selected ? -dx : dx) >= 84", "dx >= 84"],
    ["chat", "(selected ? -dx : dx) >= 84", "(selected ? -dx : dx) > 84"],
    // 8. morning.js: render clean 3-column links instead of chat-only hayateLinks()
    [
      "morning",
      '  const morningLinks = (items) =>\n    items.map((t) => `<a href="#tasks/${encodeURIComponent(t.id)}"><span>#${Number(t.number) || ""}</span><strong>${esc(t.title)}</strong><span>›</span></a>`).join("");',
      "  const morningLinks = (items) => typeof hayateLinks === \"function\" ? hayateLinks(items) : \"\";",
    ],
  ],
};
