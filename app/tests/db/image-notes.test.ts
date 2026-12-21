import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const { notes } = runInNewContext(
  readFileSync("public/live/image-editor.js", "utf8") + "\nimageEditor",
  { Event },
);

function composer(value = "", maxLength = 10000) {
  return {
    value, maxLength, inputs: 0,
    dispatchEvent(event: Event) {
      assert.equal(event.type, "input");
      assert.ok(event.bubbles);
      this.inputs++;
    },
  };
}

test("空の丸印も数え、ペンを飛ばして番号順に入力済みのメモだけ反映する", () => {
  const field = composer("① 既存の指示\n本文");
  const draft = notes();
  const steps = Array.from({length:20}, () => ({memo:" "}));
  steps[1].memo = " 文字色 ";
  steps[19].memo = "日付を変更";
  const history = { steps:[{points:[[1,1]]}, ...steps] };
  draft.update(field, [history]);
  assert.equal(field.value, "① 既存の指示\n本文\n② 文字色\n⑳ 日付を変更");
  draft.update(field, [history]);
  assert.equal(field.inputs, 1);
  draft.update(field, []);
  assert.equal(field.value, "① 既存の指示\n本文");
});

test("本文での修正や削除を再編集に引き継ぎ、前後の文章は保持する", () => {
  const field = composer("依頼");
  const history = { steps:[{memo:"見出し"}, {memo:"本文"}] };
  const draft = notes();
  draft.update(field, [history]);
  field.value = "追記\n依頼\n① 見出しを右へ\nよろしく";
  draft.read(field);
  assert.equal(history.steps[0].memo, "見出しを右へ");
  assert.equal(history.steps[1].memo, "");
  history.steps[0].memo = "見出しを左へ";
  draft.update(field, [history]);
  assert.equal(field.value, "追記\n依頼\n① 見出しを左へ\nよろしく");
  draft.update(field, []);
  assert.equal(field.value, "追記\n依頼\nよろしく");
  draft.update(field, [history]);
  assert.equal(field.value, "追記\n依頼\nよろしく\n① 見出しを左へ");
});

test("添付の順番を明示し、外した画像や送信した発言のメモを混ぜない", () => {
  const field = composer();
  const one = { steps:[{memo:"赤"}] };
  const two = { steps:[{memo:"青"}] };
  const draft = notes();
  draft.update(field, [one, undefined, two]);
  assert.equal(field.value, "画像1 ① 赤\n画像3 ① 青");
  draft.update(field, [two]);
  assert.equal(field.value, "① 青");
  draft.forget();
  field.value = "① 別件";
  draft.update(field, [one]);
  assert.equal(field.value, "① 別件\n① 赤");
  draft.update(field, []);
  assert.equal(field.value, "① 別件");
});

test("上限の超過時は本文を変更せず、メモを短くして再試行できる", () => {
  const field = composer("本文", 6);
  const draft = notes();
  draft.update(field, [{steps:[{memo:"赤"}]}]);
  assert.equal(field.value, "本文\n① 赤");
  assert.throws(() => draft.update(field, [{steps:[{memo:"赤色"}]}]), /1文字/);
  assert.equal(field.value, "本文\n① 赤");
  draft.update(field, [{steps:[{memo:"青"}]}]);
  assert.equal(field.value, "本文\n① 青");
  assert.equal(field.inputs, 2);
});

test("元の本文とまったく同じメモを削除したときは元の行を巻き込まない", () => {
  const field = composer("① 見出しを太字に");
  const draft = notes();
  draft.update(field, [{ steps:[{memo:"見出しを太字に"}] }]);
  assert.equal(field.value, "① 見出しを太字に\n① 見出しを太字に");
  field.value = "① 見出しを太字に";
  draft.update(field, []);
  assert.equal(field.value, "① 見出しを太字に");
});
