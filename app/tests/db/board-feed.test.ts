import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const historyView = runInNewContext(
  readFileSync("../docs/mockups/boardfeed.js", "utf8") + "\nboardHistoryView",
);

test("履歴を開くと本日分より過去分が先に並び、中止と未完了は完了の件数に含めない", () => {
  const today = Array.from({ length: 12 }, (_, i) => ({ k: 3, number: 14 - i }));
  const older = [{ k: 3, number: 2 }, { k: 3, number: 1 }];
  const cancelled = { k: 4 };
  const current = [{ k: 1 }, ...today];
  const history = [older[0], cancelled, older[1]];
  const { visible, periods } = historyView(current, history, true);
  assert.deepEqual([...visible], [...history, ...current]);
  assert.equal(periods.size, 2);
  assert.equal(periods.get(older[0]), "過去分 2件");
  assert.equal(periods.get(today[0]), "本日分 12件");
  const closed = historyView(current, history, false);
  assert.deepEqual([...closed.visible], current);
  assert.equal(closed.periods.size, 0);
});

test("過去の完了がなければ区切りを作らず、本日分が0件なら過去分だけ表示する", () => {
  const done = { k: 3 };
  for (const history of [[], [{ k: 4 }]]) {
    const view = historyView([done], history, true);
    assert.equal(view.periods.size, 0);
    assert.equal(view.visible.length, 1 + history.length);
  }
  const { visible, periods } = historyView([], [done], true);
  assert.deepEqual([...visible], [done]);
  assert.equal(periods.size, 1);
  assert.equal(periods.get(done), "過去分 1件");
});
