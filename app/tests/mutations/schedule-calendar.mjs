export default {
  files: {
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
  ],
};
