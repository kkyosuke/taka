import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("AIへの指示の修正方針モーダルはタスク画面と統一された2ボタン（却下・承認）UIと .taka-busy-btn ローディングを備える", () => {
  const modelJs = readFileSync("public/live/model.js", "utf8");
  const loadingJs = readFileSync("public/live/loading-ui.js", "utf8");
  const loadingCss = readFileSync("public/live/loading-ui.css", "utf8");
  const boardCss = readFileSync("public/live/board.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");

  // 1) Learning dialog uses <form>, sr-only status (zero visual CLS), and Escape busy guard
  assert.match(modelJs, /<form class="learning-dialog-form" data-learning-form novalidate>/);
  assert.match(modelJs, /class="learning-dialog-progress sr-only taka-sr-only" role="status" data-learning-progress/);
  assert.match(modelJs, /learningDialog\.addEventListener\("cancel",[\s\S]*?learningDialog\.dataset\.busy === "true"[\s\S]*?event\.preventDefault\(\)/);

  // 2) Pending proposal renders ONLY direct Reject / Approve buttons inside shared .review-decision__choices--buttons
  assert.match(modelJs, /choices\.className = "review-decision__choices review-decision__choices--buttons";/);
  assert.match(modelJs, /rejectBtn\.className = "review-decision__btn taka-busy-btn";/);
  assert.match(modelJs, /rejectBtn\.dataset\.learningDecision = "reject";/);
  assert.match(modelJs, /approveBtn\.className = "review-decision__btn taka-busy-btn";/);
  assert.match(modelJs, /approveBtn\.dataset\.learningDecision = "approve";\s*approveBtn\.disabled = approveBlocked;/);
  assert.match(modelJs, /if \(!isBusy && activeBtn === approveBtn\) approveBtn\.disabled = approveBlocked;/);
  assert.match(modelJs, /choices\.append\(rejectBtn, approveBtn\);/);
  assert.match(modelJs, /actionsEl\.classList\.add\("learning-dialog-actions--decision"\);\s*actionsEl\.append\(choices\);/);
  assert.doesNotMatch(modelJs, /radio\.name = "learningDecision"/, "2段階のラジオ＋送信ボタンは廃止済み");

  // 3) Pending & auto_applied actions + task send()/completeOwn() all use window.takaLoading.setButtonBusy
  assert.match(modelJs, /window\.takaLoading\.setButtonBusy\(button, isBusy, busyLabel\);/);
  assert.match(modelJs, /setBusy\(true, approveBtn, busyLabel\);/);
  assert.match(modelJs, /setBusy\(true, rejectBtn, busyLabel\);/);
  assert.match(modelJs, /setButtonLoading\(activeBtn, isBusy, busyLabel\);/);
  assert.match(modelJs, /if \(submitBtn && !swipeSending\) window\.takaLoading\?\.setButtonBusy\(submitBtn, true, "送信しています…"\);/);
  assert.match(modelJs, /if \(submitBtn && !swipeSending\) window\.takaLoading\?\.setButtonBusy\(submitBtn, false, "送信しています…"\);/);
  assert.match(modelJs, /if \(submitBtn && !swipeSending\) window\.takaLoading\?\.setButtonBusy\(submitBtn, true, "完了を記録しています…"\);/);

  // 4) Learning skeleton & flex busy-label alignment + dark tokens
  assert.match(loadingJs, /else if \(variant === "learning"\)/);
  assert.match(loadingJs, /taka-sk-dialog--learning/);
  assert.match(loadingJs, /if \(button\.dataset\.busyPrevAriaLabel !== undefined\)/);
  assert.match(loadingCss, /\.taka-busy-btn > \.taka-busy-label\s*\{[^}]*?display:\s*inline-flex;[^}]*?align-items:\s*center;[^}]*?gap:\s*inherit;/);
  assert.match(loadingCss, /body:has\(> #mobile-sky\[data-light="night"\]\) dialog\.instruction-learning-dialog/);

  // 5) Shared CSS matches task review decision colors & busy button contrast in light & dark modes
  assert.match(boardCss, /\.instruction-learning-dialog \.review-decision__choices--buttons\s*\{[^}]*?grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(boardCss, /\.instruction-learning-dialog \.learning-dialog-actions button\.review-decision__btn\[data-learning-decision="reject"\]\s*\{[^}]*?--choice-ink:\s*#8a470c;/);
  assert.match(boardCss, /\.instruction-learning-dialog \.learning-dialog-actions button\.review-decision__btn\[data-learning-decision="approve"\]\s*\{[^}]*?--choice-ink:\s*#146342;/);
  assert.match(boardCss, /\.instruction-learning-dialog \.learning-dialog-actions button\.review-decision__btn\[data-busy="true"\]\s*\{[^}]*?cursor:\s*progress;/);
  assert.match(boardCss, /body:has\(#mobile-sky\[data-light=night\]\) dialog\.instruction-learning-dialog \.learning-dialog-actions button\.review-decision__btn\[data-learning-decision="reject"\]\s*\{[^}]*?--choice-ink:\s*#ffd494;/);
  assert.match(boardCss, /body:has\(#mobile-sky\[data-light=night\]\) dialog\.instruction-learning-dialog \.learning-dialog-actions button\.review-decision__btn\[data-learning-decision="approve"\]\s*\{[^}]*?--choice-ink:\s*#7ee8be;/);
  assert.match(boardCss, /#cards \.deck \.reply button\[type="submit"\]:disabled:not\(\[data-busy="true"\]\)/);
  assert.match(ambienceCss, /& \.reply button\[type=submit\]:disabled:not\(\[data-busy="true"\]\)/);
});
