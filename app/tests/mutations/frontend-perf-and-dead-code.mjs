export default {
  files: {
    bottomSheet: "public/live/bottom-sheet.js",
    scheduleCalendar: "public/live/schedule-calendar.js",
    gyroParallax: "public/live/gyro-parallax.js",
    viewportZoomLock: "public/live/viewport-zoom-lock.js",
    todoSendSwipe: "public/live/todo-send-swipe.js",
    hayateViews: "public/live/hayate-views.js",
  },
  cases: [
    // 1. bottom-sheet.js: MutationObserver targeted dialog sync & cached MediaQueryList
    [
      "bottomSheet",
      "const observer = new MutationObserver((records) => {",
      "const observer = new MutationObserver((records) => {\n      scan();\n      return;",
    ],
    [
      "bottomSheet",
      "if (dialog.open && mobile.matches) {",
      'if (dialog.open && matchMedia("(max-width: 800px)").matches) {',
    ],
    [
      "bottomSheet",
      'if (record.target?.tagName === "DIALOG") {',
      'if (record.target?.tagName === "NEVER_DIALOG") {',
    ],
    [
      "bottomSheet",
      'for (const dialog of node.querySelectorAll("dialog")) {',
      "for (const dialog of []) {",
    ],
    // 2. schedule-calendar.js: lazy #schedules startup load & single hashchange fetch
    [
      "scheduleCalendar",
      "if (viewMode === \"calendar\" && shouldLoad) void ensureMonthLoaded(selectedDate.slice(0, 7));",
      "if (viewMode === \"calendar\") void ensureMonthLoaded(selectedDate.slice(0, 7));",
    ],
    [
      "scheduleCalendar",
      "mount({ load: false });",
      "mount();",
    ],
    // 3. gyro-parallax.js: cached MediaQueryLists, rAF coalescing, unchanged tilt skip
    [
      "gyroParallax",
      "if (!mobileMql && typeof matchMedia === \"function\") {",
      "if (typeof matchMedia === \"function\") {",
    ],
    [
      "gyroParallax",
      "if (typeof requestAnimationFrame === \"function\") {\n      if (!rafId) rafId = requestAnimationFrame(flushSky);\n    } else {\n      flushSky();\n    }",
      "flushSky();",
    ],
    [
      "gyroParallax",
      "if (!rafId) rafId = requestAnimationFrame(flushSky);",
      "rafId = requestAnimationFrame(flushSky);",
    ],
    [
      "gyroParallax",
      "if (x !== lastTiltX) {",
      "if (true) {",
    ],
    // 4. viewport-zoom-lock.js: short-circuit single-finger and non-cancelable touch/gesture events
    [
      "viewportZoomLock",
      "if (touchesLength <= 1 && !hasPinchScale) return;",
      "if (false) return;",
    ],
    [
      "viewportZoomLock",
      "function handleGestureEvent(event) {\n    if (!event.cancelable) return;",
      "function handleGestureEvent(event) {\n    if (false) return;",
    ],
    // 5. todo-send-swipe.js: skip layout reads on cancelable touchmove while keeping non-cancelable checks
    [
      "todoSendSwipe",
      "if (!event.cancelable) {",
      "if (true) {",
    ],
    [
      "todoSendSwipe",
      "if (!canContinueSendSwipeMove(false, stillAtEnd, scrollUnchanged)) return reset();",
      "if (!canContinueSendSwipeMove(true, stillAtEnd, scrollUnchanged)) return reset();",
    ],
    // 6. hayate-views.js: single-pass delayed grouping & O(1) tasksById lookup
    [
      "hayateViews",
      "const task = item.taskId && tasksById.get(item.taskId);",
      "const task = item.taskId && (overview?.tasks ?? []).find(t => t.id === item.taskId);",
    ],
    [
      "hayateViews",
      "if (!t || t.status !== \"pending\" || !t.stepStartAt) continue;",
      "if (!t || !t.stepStartAt) continue;",
    ],
    [
      "hayateViews",
      "rows.sort((a, b) => a.time.localeCompare(b.time) || (a.task.number ?? 0) - (b.task.number ?? 0));",
      "rows.sort((a, b) => a.time.localeCompare(b.time));",
    ],
  ],
  tests: ["tests/db/frontend-perf-and-dead-code.test.ts"],
};
