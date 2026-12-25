import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadUndoBar() {
  const window: Record<string, unknown> = {
    addEventListener: () => {},
  };
  runInNewContext(readFileSync("public/live/undo-bar.js", "utf8"), {
    window,
  });
  return window.takaUndo as {
    clampDuration: (raw: unknown) => number;
    createUndoController: (opts?: {
      schedule?: (fn: () => void, ms: number) => number;
      cancel?: (id: number) => void;
      now?: () => number;
    }) => {
      show: (opts: {
        message: string;
        duration?: number;
        onUndo?: () => void;
        onCommit?: () => void;
        onDismiss?: (reason: string) => void;
      }) => {
        id: number;
        undo: () => boolean;
        commit: () => boolean;
        pause: () => boolean;
        resume: () => boolean;
      } | null;
      undo: (id?: number) => boolean;
      commit: (id?: number) => boolean;
      flush: () => boolean;
      pause: (id?: number) => boolean;
      resume: (id?: number) => boolean;
      hasActive: () => boolean;
      current: () => { id: number; message: string; remaining: number; paused: boolean } | null;
    };
  };
}

function fakeClock() {
  let time = 1000;
  let nextTimerId = 1;
  const timers = new Map<number, { fn: () => void; at: number }>();
  return {
    now: () => time,
    schedule: (fn: () => void, ms: number) => {
      const id = nextTimerId++;
      timers.set(id, { fn, at: time + ms });
      return id;
    },
    cancel: (id: number) => {
      timers.delete(id);
    },
    advance(ms: number) {
      time += ms;
      for (const [id, entry] of Array.from(timers.entries())) {
        if (entry.at <= time) {
          timers.delete(id);
          entry.fn();
        }
      }
    },
  };
}

test("Undo コントローラは期限内の取り消し・期限切れ確定・冪等性・連続操作時の即時確定・一時停止を正しく扱う", () => {
  const { clampDuration, createUndoController } = loadUndoBar();
  assert.equal(clampDuration(undefined), 5000);
  assert.equal(clampDuration(500), 1500);
  assert.equal(clampDuration(99999), 15000);

  const clock = fakeClock();
  const ctrl = createUndoController(clock);

  assert.equal(ctrl.show({ message: "   " }), null);
  assert.equal(ctrl.hasActive(), false);

  // Undo before timeout prevents commit and is idempotent.
  const log: string[] = [];
  const first = ctrl.show({
    message: "スキップしました",
    duration: 4000,
    onUndo: () => log.push("undo-1"),
    onCommit: () => log.push("commit-1"),
  });
  assert.ok(first);
  assert.equal(ctrl.hasActive(), true);
  clock.advance(2000);
  assert.equal(ctrl.undo(), true);
  assert.equal(ctrl.undo(), false);
  assert.equal(first.commit(), false);
  assert.equal(ctrl.hasActive(), false);
  clock.advance(5000);
  assert.deepEqual(log, ["undo-1"]);

  // Second action automatically flushes (commits) previous pending action.
  ctrl.show({
    message: "1件目",
    duration: 5000,
    onUndo: () => log.push("undo-2"),
    onCommit: () => log.push("commit-2"),
  });
  ctrl.show({
    message: "2件目",
    duration: 3000,
    onUndo: () => log.push("undo-3"),
    onCommit: () => log.push("commit-3"),
  });
  assert.deepEqual(log, ["undo-1", "commit-2"]);

  // Pause freezes remaining time; resume completes remaining duration.
  clock.advance(1000);
  assert.equal(ctrl.pause(), true);
  assert.equal(ctrl.current()?.paused, true);
  assert.equal(ctrl.current()?.remaining, 2000);
  clock.advance(10000);
  assert.deepEqual(log, ["undo-1", "commit-2"]);
  assert.equal(ctrl.resume(), true);
  clock.advance(1999);
  assert.deepEqual(log, ["undo-1", "commit-2"]);
  clock.advance(1);
  assert.deepEqual(log, ["undo-1", "commit-2", "commit-3"]);
  assert.equal(ctrl.hasActive(), false);
});
