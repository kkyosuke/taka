export default {
  files: {
    "boardCss": "public/live/board.css",
    "scheduleCalendarJs": "public/live/schedule-calendar.js",
  },
  cases: [
    ["boardCss", ".sched-cal-tl-row {\n  flex: none;", ".sched-cal-tl-row {\n  flex: 0 1 auto;"],
    [
      "boardCss",
      "  --sched-cal-card-height: 404px;",
      "  --sched-cal-card-height: auto;",
    ],
    [
      "boardCss",
      "  height: var(--sched-cal-card-height);\n  min-height: var(--sched-cal-card-height);\n  max-height: var(--sched-cal-card-height);\n  overflow: hidden;",
      "  height: auto;\n  overflow: visible;",
    ],
    [
      "boardCss",
      ".sched-cal-week-overview {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow-y: auto;",
      ".sched-cal-week-overview {\n  overflow: visible;",
    ],
    [
      "boardCss",
      ".sched-cal-timeline {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow-y: auto;",
      ".sched-cal-timeline {\n  overflow: visible;",
    ],
    [
      "boardCss",
      "  .sched-calendar .sched-cal-layout {",
      '  .sched-calendar:not([data-zoom="day"]) .sched-cal-layout {',
    ],
    [
      "scheduleCalendarJs",
      "      renderWeekOverview(stage, daysMap, today);",
      "      // removed week overview",
    ],
    [
      "scheduleCalendarJs",
      "    stage.append(wrap, addBar);",
      "    wrap.append(addBar);\n    stage.append(wrap);",
    ],
    [
      "scheduleCalendarJs",
      "      renderDaySummary(daySummary, dayItems);",
      "      // removed day summary",
    ],
    [
      "boardCss",
      '    & .sched-cal-week-row[aria-current="date"] { background: rgba(59, 130, 246, 0.22); }',
      "    & .removed-week-row { background: transparent; }",
    ],
  ],
};
