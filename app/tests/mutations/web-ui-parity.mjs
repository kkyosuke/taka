export default {
  files: {
    boardCss: "public/live/board.css",
    projectChoiceCss: "public/live/project-choice.css",
    dependencyGraph: "../docs/mockups/dependencygraph.js",
    dependencies: "../docs/mockups/dependencies.js",
    queue: "public/live/queue.js",
    appBadge: "public/live/app-badge.js",
    undoBar: "public/live/undo-bar.js",
    morning: "public/live/morning.js",
    deskMonitor: "public/live/desk-monitor.js",
    timeline: "public/live/timeline.js",
    scheduleCalendar: "public/live/schedule-calendar.js",
    binarySwipe: "public/live/todo-binary-swipe.js",
    sendSwipe: "public/live/todo-send-swipe.js",
    later: "public/live/later.js",
    detail: "public/live/detail.js",
    model: "public/live/model.js",
    planEditor: "public/live/plan-editor.js",
  },
  cases: [
    ["model", '$("#cards [data-skip-hold], .later-popup[open]")', '$(".later-popup[open]")'],
    // 1. Night-mode CSS desktop contrast isolation & mobile night today preservation
    [
      "projectChoiceCss",
      "@media (max-width: 800px) {\n  body:has(> #mobile-sky[data-light=night]) .ask-project {",
      "body:has(> #mobile-sky[data-light=night]) .ask-project {\n  /* unguarded */",
    ],
    [
      "boardCss",
      "  .sched-cal-nav button[data-cal-shift],\n  .sched-cal-zoom-pills button {\n    min-width: 44px;\n    min-height: 44px;\n  }",
      "  .sched-cal-nav button[data-cal-shift],\n  .sched-cal-zoom-pills button {\n    min-width: 32px;\n    min-height: 32px;\n  }",
    ],
    [
      "boardCss",
      '& .sched-cal-week-day:not([aria-pressed="true"]):not([data-today="true"]) { background: #1d3257; border-color: #2f4b78; }',
      '& .sched-cal-week-day:not([aria-pressed="true"]) { background: #1d3257; border-color: #2f4b78; }',
    ],
    // 2. Dependency graph, dependencies memoization, queue tie-break
    [
      "dependencyGraph",
      'case "owner": return [row.raw?.assignedToMe !== false ? "自分のタスク" : `${row.raw?.assignedUserName || "所有者"}のタスク`, "ready"];',
      'case "__never__": return ["", "ready"];',
    ],
    [
      "dependencies",
      "raw?.dueOn, raw?.scheduledAt, raw?.stepStartAt,",
      "raw?.dueOn, raw?.scheduledAt,",
    ],
    [
      "queue",
      "sortTime(a) - sortTime(b) ||",
      "Date.parse(a.updatedAt) - Date.parse(b.updatedAt) ||",
    ],
    // 3. App badge retry + visibilitychange, undo-bar onDismiss, morning fresh overview
    [
      "appBadge",
      "      lastCount = normalized;\n    } catch {",
      "    } catch {",
    ],
    [
      "appBadge",
      'if (document.visibilityState === "visible") lastCount = null;',
      'if (false && document.visibilityState === "visible") lastCount = null;',
    ],
    [
      "undoBar",
      "options.onDismiss?.(reason);",
      "/* dropped caller onDismiss */",
    ],
    [
      "morning",
      "const fresh = liveBoard.overview();",
      "const fresh = data;",
    ],
    ["morning", "playOnOpen: event.isTrusted", "playOnOpen: false"],
    // 4. Desk monitor paused, sleeping delayed-workflow parent, unreplyable question, agentName resolution
    [
      "deskMonitor",
      "(t) => !t.paused && !(delayedChildParents.has(t.id) && !activeChildParents.has(t.id)),",
      "(t) => !(delayedChildParents.has(t.id) && !activeChildParents.has(t.id)),",
    ],
    [
      "deskMonitor",
      "!(delayedChildParents.has(t.id) && !activeChildParents.has(t.id))",
      "true",
    ],
    [
      "deskMonitor",
      "!t.paused &&\n        t.canReply !== false &&",
      "true &&",
    ],
    [
      "deskMonitor",
      "agentsById.get(t.agentId || t.assignedAgentId) ||\n          t.agentName ||\n          t.assignedAgentName ||",
      "agentsById.get(t.agentId || t.assignedAgentId) ||\n          t.assignedAgentName ||",
    ],
    // 5. Timeline cancelled propagation, waiting badge, cross-day slot, scroll/focus restore
    [
      "timeline",
      'if (task && (task.k === 4 || task.raw?.status === "cancelled")) stageCancelled = true;',
      "if (false) stageCancelled = true;",
    ],
    [
      "timeline",
      'const waitingBadge = task?.raw && typeof waitingReason === "function"\n          ? (waitingReason(task.raw)?.[0] || "")\n          : "";',
      'const waitingBadge = "";',
    ],
    [
      "timeline",
      "const time = crossDay ? formatted : formatted.slice(-5);",
      "const time = formatted.slice(-5);",
    ],
    [
      "timeline",
      "if (nextList && prevScroll > 0) nextList.scrollTop = prevScroll;",
      "/* scroll reset */",
    ],
    // 6. Schedule calendar shared status + error UI
    [
      "scheduleCalendar",
      "return item.sharedProject ? `共有・${base}` : base;",
      'return item.sharedProject ? "共有" : base;',
    ],
    [
      "scheduleCalendar",
      "if (fetchError && !calendarData) {",
      "if (false && fetchError && !calendarData) {",
    ],
    // 7. Swipes and Later long-press guard
    [
      "binarySwipe",
      "|| deck.dataset.sendSwipe || deck.dataset.binaryPending) return;",
      "|| deck.dataset.sendSwipe) return;",
    ],
    [
      "sendSwipe",
      'card.closest("[inert], .outgoing") || button.closest("[inert]") ||\n        card.dataset.binaryPending || card.dataset.binarySwipeState ||',
      'card.closest("[inert], .outgoing") ||',
    ],
    [
      "later",
      "if (idx >= 0 && (flick.asFlick || flick.hotIndex >= 0)) {",
      "if (idx >= 0) {",
    ],
    // 8. Detail links/controls/warnings
    [
      "detail",
      'if (!links.length) return "";',
      'if (false && !links.length) return "";',
    ],
    [
      "detail",
      "const futureStepStart = Boolean(\n    task.status === \"pending\" && task.stepStartAt && Date.parse(task.stepStartAt) > Date.now(),\n  );",
      "const futureStepStart = false;",
    ],
    // 9. Model formatTime cross-year, owner notice copy, binary-swipe-state guard
    [
      "model",
      "return jstYearOf(date) === jstYearOf(new Date())\n    ? timeFormatter.format(date)\n    : yearTimeFormatter.format(date);",
      "return timeFormatter.format(date);",
    ],
    [
      "model",
      'const depLabel = item.eligibility === "owner" && item.assignee && item.assignee !== "自分"\n        ? `${escapeHtml(item.assignee)}が着手できます。`\n        : labels[item.eligibility];',
      "const depLabel = labels[item.eligibility];",
    ],
    // 10. Plan editor SSOT validation, duplicate guard, deleted stepAgent warning, variable-height DnD
    [
      "planEditor",
      'if (typeof document !== "undefined" && document.querySelector?.(".work-dialog[open] .plan-form")) return;',
      "if (false) return;",
    ],
    [
      "planEditor",
      "const ssotValidate = window.takaScheduleValidation?.validateStepStarts;",
      "const ssotValidate = null;",
    ],
    [
      "planEditor",
      'row.toggleAttribute("data-deleted-step-agent", isDeleted);',
      'row.toggleAttribute("data-deleted-step-agent", false);',
    ],
    [
      "planEditor",
      "const leadingEdge = clampedDy < 0 ? tops[from] + clampedDy : tops[from] + height + clampedDy;",
      "const leadingEdge = 0;",
    ],
  ],
};
