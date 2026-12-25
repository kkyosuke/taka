import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadDeskMonitor() {
  const window: Record<string, unknown> = {
    addEventListener: () => {},
  };
  runInNewContext(readFileSync("public/live/desk-monitor.js", "utf8"), {
    window,
  });
  return window.takaDeskMonitor as {
    MAX_COMPACT_HEIGHT: number;
    MIN_LANDSCAPE_WIDTH: number;
    isDeskLandscapeViewport: (w: unknown, h: unknown) => boolean;
    shouldAutoOpenDeskMonitor: (opts: Record<string, unknown> | null) => boolean;
    formatDeskClock: (d: Date) => { time: string; date: string };
    summarizeDeskTasks: (
      overview: unknown,
      snoozedIds?: string[],
    ) => {
      activeAgents: number;
      totalAgents: number;
      inProgressCount: number;
      waitingCount: number;
      completedCount: number;
      highlights: Array<{ id: string; title: string; agentName: string }>;
    };
  };
}

test("卓上モニターの横置き判定・自動起動条件・時計整形・タスク集計が境界値を正しく扱う", () => {
  const {
    MAX_COMPACT_HEIGHT,
    MIN_LANDSCAPE_WIDTH,
    isDeskLandscapeViewport,
    shouldAutoOpenDeskMonitor,
    formatDeskClock,
    summarizeDeskTasks,
  } = loadDeskMonitor();

  assert.equal(MAX_COMPACT_HEIGHT, 540);
  assert.equal(MIN_LANDSCAPE_WIDTH, 560);

  // Viewport boundaries
  assert.equal(isDeskLandscapeViewport(844, 390), true);
  assert.equal(isDeskLandscapeViewport(560, 540), true);
  assert.equal(isDeskLandscapeViewport(559, 390), false);
  assert.equal(isDeskLandscapeViewport(844, 541), false);
  assert.equal(isDeskLandscapeViewport(390, 844), false);
  assert.equal(isDeskLandscapeViewport(NaN, 390), false);
  assert.equal(isDeskLandscapeViewport(844, Infinity), false);

  // Auto-open guards
  const base = {
    enabled: true,
    authenticated: true,
    hidden: false,
    hasOpenDialog: false,
    editing: false,
    dismissedInSession: false,
    width: 844,
    height: 390,
  };
  assert.equal(shouldAutoOpenDeskMonitor(base), true);
  assert.equal(shouldAutoOpenDeskMonitor({ ...base, enabled: false }), false);
  assert.equal(shouldAutoOpenDeskMonitor({ ...base, authenticated: false }), false);
  assert.equal(shouldAutoOpenDeskMonitor({ ...base, hidden: true }), false);
  assert.equal(shouldAutoOpenDeskMonitor({ ...base, hasOpenDialog: true }), false);
  assert.equal(shouldAutoOpenDeskMonitor({ ...base, editing: true }), false);
  assert.equal(shouldAutoOpenDeskMonitor({ ...base, dismissedInSession: true }), false);
  assert.equal(shouldAutoOpenDeskMonitor(null), false);

  // Clock formatting
  const clock = formatDeskClock(new Date(2026, 11, 25, 9, 5));
  assert.equal(clock.time, "09:05");
  assert.equal(clock.date, "12月25日（金）");

  // Task summary excludes shared projects & snoozed questions
  const summary = summarizeDeskTasks(
    {
      agents: [
        { id: "a1", name: "Codex", recentlyActive: true },
        { id: "a2", name: "Claude", connected: false },
      ],
      tasks: [
        { id: "t1", title: "ビルド確認", status: "in_progress", agentId: "a1" },
        { id: "t2", title: "共有進行中", status: "in_progress", sharedProject: true },
        { id: "t3", title: "質問1", status: "waiting_for_input", latestKind: "question", latestEventId: "e3" },
        { id: "t4", title: "スヌーズ質問", status: "waiting_for_input", latestKind: "question", latestEventId: "e4" },
        { id: "t5", title: "完了1", status: "completed" },
      ],
    },
    ["e4"],
  );
  assert.equal(summary.activeAgents, 1);
  assert.equal(summary.totalAgents, 2);
  assert.equal(summary.inProgressCount, 1);
  assert.equal(summary.waitingCount, 1);
  assert.equal(summary.completedCount, 1);
  assert.equal(summary.highlights.length, 1);
  assert.equal(summary.highlights[0].title, "ビルド確認");
  assert.equal(summary.highlights[0].agentName, "Codex");
});
