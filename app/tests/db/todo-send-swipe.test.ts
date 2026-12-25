import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync("public/live/todo-send-swipe.js", "utf8");
const api = runInNewContext(
  source +
    "\n({ todoSwipeState, todoSendLabel, resolveSwipeTarget, isScrolledToEnd, shouldPreventSendSwipeMove, canContinueSendSwipeMove })",
);

test("上に80px以上、横の1.5倍を超える移動だけが送信可能", () => {
  assert.equal(api.todoSwipeState(5, 6), "idle");
  assert.equal(api.todoSwipeState(0, -90), "cancel");
  assert.equal(api.todoSwipeState(100, 0), "cancel");
  assert.equal(api.todoSwipeState(0, 79), "lifting");
  assert.equal(api.todoSwipeState(0, 80), "armed");
  for (const x of [-60, 60]) {
    assert.equal(api.todoSwipeState(x, 90), "cancel");
    assert.equal(api.todoSwipeState(x, 91), "armed");
  }
});

test("通常返信と判断の送信表示は準備・確定・中断・送信中で切り替わる", () => {
  assert.equal(api.todoSendLabel(""), "送信");
  assert.equal(api.todoSendLabel("", "armed"), "↑ 離して送信");
  for (const action of ["承認", "修正依頼", "拒否", "許可"]) {
    assert.equal(api.todoSendLabel(action), action + "する");
    assert.equal(api.todoSendLabel(action, "lifting"), "↑ 上にスワイプ");
    assert.equal(api.todoSendLabel(action, "armed"), "↑ 離して" + action);
    assert.equal(api.todoSendLabel(action, "sending"), "送信中…");
  }
});

test("resolveSwipeTarget は Element と Text ノードの親要素を解決し無効対象を拒否する", () => {
  const el = { closest: () => null };
  assert.equal(api.resolveSwipeTarget(el), el);
  assert.equal(api.resolveSwipeTarget({ nodeType: 3, parentElement: el }), el);
  assert.equal(api.resolveSwipeTarget({ nodeType: 3, parentElement: null }), null);
  assert.equal(api.resolveSwipeTarget({ nodeType: 1 }), null);
  assert.equal(api.resolveSwipeTarget(null), null);
});

test("isScrolledToEnd は HiDPI の 2px サブピクセル差を許容しつつ実質スクロール余地を除外する", () => {
  assert.equal(api.isScrolledToEnd(0, 350, 350), true);
  assert.equal(api.isScrolledToEnd(0, 350, 352), true);
  assert.equal(api.isScrolledToEnd(48, 85, 135), true);
  assert.equal(api.isScrolledToEnd(0, 350, 353), false);
  assert.equal(api.isScrolledToEnd(0, 85, 140), false);
});

test("shouldPreventSendSwipeMove は微小上移動から先回り抑止し下・横移動は素通しする", () => {
  assert.equal(api.shouldPreventSendSwipeMove(0, 2, "idle"), true);
  assert.equal(api.shouldPreventSendSwipeMove(1, 3, "idle"), true);
  assert.equal(api.shouldPreventSendSwipeMove(3, 3, "idle"), false);
  assert.equal(api.shouldPreventSendSwipeMove(0, -2, "idle"), false);
  assert.equal(api.shouldPreventSendSwipeMove(0, 0, "idle"), false);
  assert.equal(api.shouldPreventSendSwipeMove(0, 20, "lifting"), true);
  assert.equal(api.shouldPreventSendSwipeMove(0, 90, "armed"), true);
  assert.equal(api.shouldPreventSendSwipeMove(20, 5, "cancel"), false);
});

test("canContinueSendSwipeMove は非キャンセル時でも底端固定かつ未スクロールなら継続し、実スクロール時は中断する", () => {
  assert.equal(api.canContinueSendSwipeMove(true, false, false), true);
  assert.equal(api.canContinueSendSwipeMove(false, true, true), true);
  assert.equal(api.canContinueSendSwipeMove(false, false, true), false);
  assert.equal(api.canContinueSendSwipeMove(false, true, false), false);
  assert.equal(api.canContinueSendSwipeMove(false, false, false), false);
});

test("installTodoSendSwipe はタスク作成モーダル判定で背景 Todo の composing 残留を切り離している", () => {
  const proposalIdx = source.indexOf("if (proposal) return card.open");
  const composingIdx = source.indexOf("if (composing?.isConnected) return false;");
  assert.ok(proposalIdx > 0 && composingIdx > proposalIdx, "composing guard must run only after proposal branch");
  assert.match(source, /cards\.addEventListener\("focusout"/);
});
