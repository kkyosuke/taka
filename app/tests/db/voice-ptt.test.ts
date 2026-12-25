import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadVoicePtt() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/voice.js", "utf8"), {
    window,
  });
  return window.takaVoicePtt as {
    PTT_HOLD_MS: number;
    PTT_CANCEL_UP_PX: number;
    classifyPttMove: (dx: number, dy: number) => "recording" | "warning" | "cancel";
    shouldStartPtt: (pointerType: string, button: number, isPrimary: boolean) => boolean;
    mergeVoiceTranscript: (
      existing: string,
      chunk: string,
      maxLength: number,
    ) => { ok: boolean; value: string };
  };
}

test("Push-to-Talk 判定は長押し開始条件・上方向スライドキャンセル・文字数上限を正しく処理する", () => {
  const { PTT_HOLD_MS, PTT_CANCEL_UP_PX, classifyPttMove, shouldStartPtt, mergeVoiceTranscript } =
    loadVoicePtt();

  assert.equal(PTT_HOLD_MS, 260);
  assert.equal(PTT_CANCEL_UP_PX, 64);

  // Pointer start guard: only primary touch/pen or primary left mouse button.
  assert.equal(shouldStartPtt("touch", 0, true), true);
  assert.equal(shouldStartPtt("mouse", 0, true), true);
  assert.equal(shouldStartPtt("mouse", 2, true), false);
  assert.equal(shouldStartPtt("touch", 0, false), false);

  // Slide-up cancel thresholds (negative dy = upward movement).
  assert.equal(classifyPttMove(0, 0), "recording");
  assert.equal(classifyPttMove(10, -27), "recording");
  assert.equal(classifyPttMove(0, -28), "warning");
  assert.equal(classifyPttMove(0, -63), "warning");
  assert.equal(classifyPttMove(0, -64), "cancel");
  assert.equal(classifyPttMove(0, -120), "cancel");
  assert.equal(classifyPttMove(0, 80), "recording");

  // Transcript merge respects maxLength and preserves existing text on overflow.
  assert.deepEqual(
    { ...mergeVoiceTranscript("メモ：", "至急確認して", 20) },
    { ok: true, value: "メモ：至急確認して" },
  );
  assert.deepEqual(
    { ...mergeVoiceTranscript("12345", "678901", 10) },
    { ok: false, value: "12345" },
  );
  assert.deepEqual(
    { ...mergeVoiceTranscript("既存", "追加", -1) },
    { ok: true, value: "既存追加" },
  );
});
