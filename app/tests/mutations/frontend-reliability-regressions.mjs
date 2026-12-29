export default {
  files: {
    outbox: "public/live/outbox.js",
    pushDevice: "public/live/push-device.js",
    client: "src/lib/client.ts",
    scheduleCalendar: "public/live/schedule-calendar.js",
    hayate: "public/live/hayate.js",
    hayateViews: "public/live/hayate-views.js",
    radioMode: "public/live/radio-mode.js",
    bottomSheet: "public/live/bottom-sheet.js",
    push: "public/live/push.js",
    swipe: "public/live/todo-binary-swipe.js",
    deskMonitor: "public/live/desk-monitor.js",
    annotate: "public/live/annotate.js",
    requests: "public/live/requests.js",
    ambience: "public/live/ambience.js",
    integrations: "public/live/integrations.js",
    voice: "public/live/voice.js",
    model: "public/live/model.js",
    planPanel: "src/app/account/plan-panel.tsx",
  },
  cases: [
    // 1. outbox.js: concurrent enqueue merge, cross-instance clear/clearAll guard, finally renderBanner
    [
      "outbox",
      "const appended = latest.filter((entry) => !snapshotIds.has(entry.id));",
      "const appended = [];",
    ],
    [
      "outbox",
      "        if (clearGeneration !== startClearGen || (clearGenerationsByKey.get(key) || 0) !== startKeyGen) {\n          return { sent, remaining: read().length, failed };\n        }\n        const item = list[i];",
      "        if (clearGeneration !== startClearGen) {\n          return { sent, remaining: read().length, failed };\n        }\n        const item = list[i];",
    ],
    [
      "outbox",
      "clearGeneration++;",
      "/* clearGeneration skipped */",
    ],
    [
      "outbox",
      "      if (clearBtn) clearBtn.disabled = false;\n      renderBanner();",
      "      if (clearBtn) clearBtn.disabled = false;",
    ],

    // 2. push-device.js & client.ts: sign-out clears all outbox keys
    [
      "pushDevice",
      'if (key && key.startsWith("taka.outbox.v1:")) keys.push(key);',
      'if (false && key && key.startsWith("taka.outbox.v1:")) keys.push(key);',
    ],
    [
      "client",
      "  clearDeviceOutboxes();\n  await Promise.allSettled([disableDevicePush(), clearDeviceBadge()]);",
      "  await Promise.allSettled([disableDevicePush(), clearDeviceBadge()]);",
    ],

    // 3. schedule-calendar.js: reset loadedMonth on failure, fallback plan hash
    ["scheduleCalendar", "manual && monthRead?.month === monthStr", "false"],
    ["scheduleCalendar", "if (!previous || !read.manual)", "if (true)"],
    ["scheduleCalendar", "if (read !== monthRead) return;", "if (read !== monthRead) return true;"],
    ["scheduleCalendar", "monthRead = null;\n      loading = false;", "loading = false;"],
    [
      "scheduleCalendar",
      "loadedMonth = \"\";\n        calendarData = null;",
      "calendarData = null;",
    ],
    [
      "scheduleCalendar",
      'location.hash = "#schedules/plan/" + encodeURIComponent(item.scheduleId);',
      'location.hash = "#schedules/" + item.scheduleId;',
    ],

    // 4. hayate.js & hayate-views.js: detached link navigation & null overview safety
    [
      "hayate",
      '    const href = link.getAttribute("href");\n    requestDismiss(() => {\n      close();\n      if (!href) return;\n      if (href.startsWith("#")) location.hash = href;\n      else location.assign(href);\n    });',
      "    requestDismiss(() => { close(); link.click(); });",
    ],
    [
      "hayateViews",
      "const schedules = new Map((overview?.schedules ?? []).map(s => [s.id, s]));",
      "const schedules = new Map(overview.schedules.map(s => [s.id, s]));",
    ],
    [
      "hayateViews",
      "const allTasks = overview?.tasks ?? [];",
      "const allTasks = overview.tasks;",
    ],

    // 5. radio-mode.js: speechToken guards, rateBtn decision preservation, stale recognition guard, submit control lock & post-close guard
    [
      "radioMode",
      "if (token !== speechToken || !playing || !dialog.open) return;",
      "if (!playing || !dialog.open) return;",
    ],
    [
      "radioMode",
      "if (token !== speechToken) return;",
      "if (false) return;",
    ],
    [
      "radioMode",
      'rateBtn.textContent = rate.toFixed(rate % 1 === 0 ? 1 : 2) + "x";\n      if (playing) speakCurrent();',
      "renderSegment();\n      if (playing) speakCurrent();",
    ],
    [
      "radioMode",
      "      rec.onresult = (event) => {\n        if (recognition !== rec || !dialog.open) return;",
      "      rec.onresult = (event) => {",
    ],
    [
      "radioMode",
      "      prevBtn.disabled = true;\n      nextBtn.disabled = true;\n      dictateBtn.disabled = true;\n      retryBtn.disabled = true;",
      "      /* controls left enabled while submitting */",
    ],
    [
      "radioMode",
      "        seg.canReply = false;\n        pendingReplyText = \"\";\n        if (!dialog.open) return;",
      "        seg.canReply = false;\n        pendingReplyText = \"\";",
    ],

    // 6. bottom-sheet.js: shared MediaQueryList listener
    [
      "bottomSheet",
      "const { mobile, reduced } = getMediaQueries();",
      'const mobile = matchMedia("(max-width: 800px)"); const reduced = matchMedia("(prefers-reduced-motion: reduce)"); mobile.addEventListener("change", () => {});',
    ],

    // 7. push.js: unsubscribe stale push subscription when push/test reports enabled:false
    [
      "push",
      "          enabled = false;\n          await subscription?.unsubscribe?.().catch(() => {});\n          subscription = null;",
      "          enabled = false;",
    ],

    // 8. todo-binary-swipe.js & model.js: undo decision clear + binary-pending refresh guard
    [
      "swipe",
      '            (form.querySelector(".review-decision") || form).dispatchEvent(\n              new CustomEvent("taka-clear-review-decision", { bubbles: true }),\n            );',
      "            /* skipped taka-clear-review-decision */",
    ],
    [
      "model",
      '$("#cards .outgoing, #cards [data-send-swipe], #cards [data-binary-pending]");',
      '$("#cards .outgoing, #cards [data-send-swipe]");',
    ],
    [
      "model",
      '    choices.addEventListener("taka-clear-review-decision", () => {\n      if (!standalone) reviewDrafts.delete(row.raw.latestEventId);\n      updateField("");\n    });',
      "    /* no clear listener */",
    ],

    // 9. desk-monitor.js: wake lock sequencing and late-resolve release
    [
      "deskMonitor",
      "      if (seq !== wakeLockSeq || !activeDialog?.open || (typeof document !== \"undefined\" && document.hidden)) {\n        await sentinel.release?.().catch(() => {});\n        return;\n      }",
      "      if (false) return;",
    ],

    // 10. annotate.js & requests.js: detached ImageBitmap close, dispose export, editor close disposal, pendingIntakeDraft cleanup
    [
      "annotate",
      "if (ticket !== generation || !panel.isConnected) return image.close();",
      "if (ticket !== generation) return image.close();",
    ],
    [
      "annotate",
      "  return {\n    dispose: reset,\n    async prepare() {",
      "  return {\n    async prepare() {",
    ],
    [
      "requests",
      "      drawing?.dispose?.();\n      window.takaToast?.hide(\"request-start\");\n      window.takaToast?.hide(\"request-workflow\");\n      editor.remove();",
      "      editor.remove();",
    ],
    [
      "requests",
      "  if (liveBoard.overview()) liveBoard.edit();\n  else pendingIntakeDraft = null;",
      "  if (liveBoard.overview()) liveBoard.edit();",
    ],

    // 11. ambience.js: previewToken guard against stale utterance onerror/onend
    [
      "ambience",
      "if (!speakingPreview || token !== previewToken) return;",
      "if (!speakingPreview) return;",
    ],

    // 12. integrations.js: Escape guard against other open dialogs and defaultPrevented
    [
      "integrations",
      "      !event.defaultPrevented &&\n      active() &&\n      detailOpen &&\n      !dialog.open &&\n      !document.querySelector(\"dialog[open]\")",
      "      active() &&\n      detailOpen &&\n      !dialog.open",
    ],

    // 13. voice.js: supersede active PTT session cleanly without leaking active state or committing on stale onend
    [
      "voice",
      "    const stopPrev = activeDictationAbort;\n    activeDictationAbort = null;\n    if (stopPrev) stopPrev();\n    else activeDictation?.abort?.();\n    const recognition = new Recognition();\n    activeDictation = recognition;\n    recognition.lang = \"ja-JP\";\n    setRecording(true);",
      "    activeDictation?.abort?.();\n    const recognition = new Recognition();\n    activeDictation = recognition;\n    recognition.lang = \"ja-JP\";\n    setRecording(true);",
    ],

    // 14. model.js: first-load outbox render/flush + instruction learning dialog oncancel/ticket guard
    [
      "model",
      "        window.takaOutbox?.render?.();\n        if (typeof navigator === \"undefined\" || navigator.onLine !== false) {\n          void window.takaOutbox?.flush?.();\n        }",
      "        /* skipped initial outbox render/flush */",
    ],
    [
      "model",
      "    dialog.oncancel = (event) => {\n      if (submitting) event.preventDefault();\n    };",
      "    /* no oncancel guard */",
    ],
    [
      "model",
      "            if (ticket === learningDialogSeq && dialog.open) {\n              submitting = false;\n              delete dialog.dataset.busy;\n              progressEl.textContent = \"\";\n              dialog.close();\n            }\n            window.takaToast?.success(\"AIへの指示を更新しました。\", { source: \"learning-dialog\" });\n            void syncAfterSave();\n          } catch (error) {\n            // Keep the edited policy draft intact so the user can adjust or retry directly.\n            if (ticket === learningDialogSeq && dialog.open) {",
      "            dialog.close();\n            window.takaToast?.success(\"AIへの指示を更新しました。\", { source: \"learning-dialog\" });\n            void syncAfterSave();\n          } catch (error) {\n            if (true) {",
    ],

    // 15. plan-panel.tsx: invoicesAbortRef & invoicesSeqRef
    [
      "planPanel",
      "  const invoicesAbortRef = useRef<AbortController | null>(null);\n  const invoicesSeqRef = useRef(0);",
      "  const ignoredAbortRef = useRef<AbortController | null>(null);\n  const ignoredSeqRef = useRef(0);",
    ],
  ],
};
