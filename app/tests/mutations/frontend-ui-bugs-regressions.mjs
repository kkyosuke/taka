export default {
  files: {
    undoBar: "public/live/undo-bar.js",
    boardCss: "public/live/board.css",
    radioMode: "public/live/radio-mode.js",
    hayate: "public/live/hayate.js",
    hayateLive: "public/live/hayate-live.js",
    model: "public/live/model.js",
    hayateContexts: "public/live/hayate-contexts.js",
    scheduleCalendar: "public/live/schedule-calendar.js",
    deskMonitor: "public/live/desk-monitor.js",
    outbox: "public/live/outbox.js",
    integrations: "public/live/integrations.js",
  },
  cases: [
    [
      "undoBar",
      '    if (typeof bar.showPopover === "function") {\n      bar.setAttribute("popover", "manual");\n    }',
      "",
    ],
    [
      "undoBar",
      '      const activeDialog = document.activeElement?.closest?.("dialog[open]");\n      if (activeDialog) return activeDialog;',
      "",
    ],
    [
      "undoBar",
      '          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);\n          if (hit && d.contains(hit)) return d;',
      "",
    ],
    [
      "undoBar",
      '          if (nextHost !== targetHost) mountIn(nextHost);',
      "",
    ],
    [
      "undoBar",
      '    if (activeBar?.matches?.(":popover-open")) {\n      try {\n        activeBar.hidePopover?.();',
      '    if (false && activeBar?.matches?.(":popover-open")) {\n      try {\n        activeBar.hidePopover?.();',
    ],
    [
      "boardCss",
      ".undo-snackbar[popover] {\n  inset: auto auto 24px 50%;\n  margin: 0;\n}",
      "",
    ],
    [
      "boardCss",
      ".radio-briefing__decision[hidden] {\n  display: none;\n}",
      "",
    ],
    [
      "radioMode",
      '        <div class="radio-briefing__decision" hidden role="group" aria-label="判断を選択"></div>\n        <div class="radio-briefing__draft" hidden>',
      '        <div class="radio-briefing__draft" hidden>\n          <div class="radio-briefing__decision" hidden role="group" aria-label="判断を選択"></div>',
    ],
    [
      "radioMode",
      "          selectedDecision = val;\n          draftBox.hidden = false;",
      "          selectedDecision = val;",
    ],
    [
      "radioMode",
      '          renderSegment("返信を送信しました。");',
      "          renderSegment();",
    ],
    [
      "radioMode",
      '    window.addEventListener?.("pagehide", onPageLeave);\n    window.addEventListener?.("hashchange", onPageLeave);',
      "",
    ],
    [
      "hayate",
      '      if (!fromPopstate && !nextPage && location.href !== home) {\n        window.history.replaceState(window.history.state, "", home);\n      }',
      "",
    ],
    [
      "hayate",
      "      if (fromPopstate && location.href === home && location.hash !== openedHash) {",
      "      if (true) {",
    ],
    [
      "hayate",
      '          link.onclick = event => {\n            event.preventDefault();\n            navigateFromContext("#plan");\n          };',
      "          link.onclick = () => dialog.close();",
    ],
    [
      "hayateLive",
      '        confirmPlanLink.onclick = event => {\n          if (!onNavigate) { dialog.close(); return; }\n          event.preventDefault();\n          onNavigate("#plan");\n        };',
      "        confirmPlanLink.onclick = () => dialog.close();",
    ],
    [
      "hayateLive",
      '        planLink.onclick = event => {\n          if (!onNavigate) { dialog.close(); return; }\n          event.preventDefault();\n          onNavigate("#plan");\n        };',
      "        planLink.onclick = () => dialog.close();",
    ],
    [
      "hayateLive",
      '      render();\n      stage.querySelector("[data-live-mute]")?.focus({ preventScroll: true });',
      "      render();",
    ],
    [
      "model",
      "    agentLabel: id => agentDisplayLabel(id),",
      "",
    ],
    [
      "hayateContexts",
      '              ? `${liveBoard.agentLabel?.(ev.fromId) || "旧担当"} → ${liveBoard.agentLabel?.(ev.agentId) || "新担当"} に引き継ぎ`',
      '              ? `${liveBoard.agentName?.(ev.fromId) || "旧担当"} → ${liveBoard.agentName?.(ev.agentId) || "新担当"} に引き継ぎ`',
    ],
    [
      "scheduleCalendar",
      "  let zoom = \"month\";\n  let lastWheelDir = 0;\n  let wheelLockUntil = 0;",
      "  let zoom = \"month\";",
    ],
    [
      "deskMonitor",
      '    dialog.addEventListener("cancel", () => {\n      dismissedInSession = true;\n    });',
      "",
    ],
    [
      "outbox",
      "      const remembered = storage?.getItem?.(LAST_BOARD_KEY);\n      if (remembered) return remembered;",
      '      return "default";',
    ],
    [
      "outbox",
      "      storage.removeItem(LAST_BOARD_KEY);",
      "",
    ],
    [
      "integrations",
      '  host._integrationsCleanup?.();\n  const onKeyDown = (event) => {',
      '  const onKeyDown = (event) => {',
    ],
    [
      "integrations",
      '  const cleanup = () => document.removeEventListener?.("keydown", onKeyDown);\n  host._integrationsCleanup = cleanup;',
      '  const cleanup = () => {};',
    ],
  ],
};
