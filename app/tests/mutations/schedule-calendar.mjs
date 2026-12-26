export default {
  files: {
    "boardCss": "public/live/board.css",
    "scheduleCalendarJs": "public/live/schedule-calendar.js",
    "schedules": "src/server/schedules/service.ts",
  },
  cases: [
    ["schedules", "if (!actor.userId) forbidden();\n  const rawMonth", "const rawMonth"],
    ["schedules", "if (year < 2000 || year > 2100 || monthNum < 1 || monthNum > 12)", "if (monthNum < 1 || monthNum > 12)"],
    ["schedules", "if (isShared && (!row.projectId || !sharedProjectIds.has(row.projectId))) continue;", "if (false) continue;"],
    ["schedules", "if (seen.has(`${r.scheduleId}:${at}`)) continue;", "if (false) continue;"],
    ["scheduleCalendarJs", "if (scale >= PINCH_ZOOM_IN_SCALE && idx < ZOOM_LEVELS.length - 1) return ZOOM_LEVELS[idx + 1];", "if (false) return ZOOM_LEVELS[idx + 1];"],
    ["scheduleCalendarJs", "if (scale <= PINCH_ZOOM_OUT_SCALE && idx > 0) return ZOOM_LEVELS[idx - 1];", "if (false) return ZOOM_LEVELS[idx - 1];"],
    ["scheduleCalendarJs", "if (!collapseHourly) {", "if (true) {"],
    ["scheduleCalendarJs", "const clampedDay = Math.min(p.d, maxDay);", "const clampedDay = p.d;"],
    ["scheduleCalendarJs", "return Number((1 + Math.tanh((ratio - 1) * 1.45) * 0.22).toFixed(3));", "return 1;"],
    ["scheduleCalendarJs", 'const titleEl = page?.querySelector(":scope > .title");', "const titleEl = null;"],
    ["scheduleCalendarJs", 'dayStrip.className = "sched-cal-day-strip";', 'dayStrip.className = "removed";'],
    ["scheduleCalendarJs", 'btn.innerHTML = `<span class="sched-cal-event__dot" aria-hidden="true"></span>', 'btn.innerHTML = `<span class="removed" aria-hidden="true"></span>'],
    ["boardCss", "  height: 54px;\n  min-height: 54px;", "  height: auto;\n  min-height: 48px;"],
    ["boardCss", "  padding: 8px 4px;\n  border: 0;\n  border-bottom: 1px solid var(--edge, #e4ecf8);\n  border-radius: 0;\n  background: transparent;", "  padding: 11px 12px;\n  border: 1px solid var(--edge, #dce6f5);\n  border-left: 4px solid #3b82f6;\n  border-radius: 14px;\n  background: var(--surface, #ffffff);"],
  ],
};
