import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("AIへの指示の修正方針モーダルはタスク画面と同じ .review-decision 2択UIと .taka-busy-btn ローディングに統一されている", () => {
  const modelJs = readFileSync("public/live/model.js", "utf8");
  const loadingJs = readFileSync("public/live/loading-ui.js", "utf8");
  const loadingCss = readFileSync("public/live/loading-ui.css", "utf8");
  const boardCss = readFileSync("public/live/board.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");

  // 1) Learning dialog uses <form>, sr-only status (zero visual CLS), and Escape busy guard
  assert.match(modelJs, /<form class="learning-dialog-form" data-learning-form novalidate>/);
  assert.match(modelJs, /class="learning-dialog-progress sr-only taka-sr-only" role="status" data-learning-progress/);
  assert.match(modelJs, /learningDialog\.addEventListener\("cancel",[\s\S]*?learningDialog\.dataset\.busy === "true"[\s\S]*?event\.preventDefault\(\)/);

  // 2) Pending proposal renders shared .review-decision / .review-decision__choices radio toggle + task-unified submit button
  assert.match(modelJs, /const decisions = \{ reject: "却下", approve: "承認" \};/);
  assert.match(modelJs, /choices\.className = "review-decision";\s*choices\.dataset\.learningDecision = "";/);
  assert.match(modelJs, /buttons\.className = "review-decision__choices";/);
  assert.match(modelJs, /radio\.name = "learningDecision";/);
  assert.match(modelJs, /radio\.required = true;/);
  assert.match(modelJs, /if \(value === "approve"\) \{\s*approveRadio = radio;\s*radio\.disabled = approveBlocked;\s*\}/);
  assert.match(modelJs, /submitBtn\.className = "learning-btn-submit taka-busy-btn";/);
  assert.match(modelJs, /typeof todoSendLabel === "function"\s*\?\s*todoSendLabel\(action\)/);
  assert.match(modelJs, /actionsEl\.classList\.add\("learning-dialog-actions--decision"\);/);

  // 3) Pending & auto_applied actions + task send()/completeOwn() all use window.takaLoading.setButtonBusy
  assert.match(modelJs, /window\.takaLoading\.setButtonBusy\(button, isBusy, busyLabel\);/);
  assert.match(modelJs, /setButtonLoading\(submitBtn, isBusy, busyLabel\);/);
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
  assert.match(boardCss, /^\.review-decision__choices label:has\(input:is\(\[value="request_changes"\],\[value="deny"\],\[value="reject"\]\)\)/m);
  assert.match(boardCss, /\.review-decision__choices label:has\(input:disabled\)\s*\{[^}]*?opacity:\s*0\.55;/);
  assert.match(boardCss, /#cards \.deck \.reply button\[type="submit"\]:disabled:not\(\[data-busy="true"\]\)/);
  assert.match(boardCss, /\.instruction-learning-dialog \.learning-btn-submit\s*\{[^}]*?background-image:\s*linear-gradient\(135deg, #2b63dc, #1b4ec4\);/);
  assert.match(boardCss, /body:has\(#mobile-sky\[data-light=night\]\) dialog\.instruction-learning-dialog \.review-decision__choices label:has\(input:is\(\[value="request_changes"\],\[value="deny"\],\[value="reject"\]\)\)/);
  assert.match(boardCss, /body:has\(#mobile-sky\[data-light=night\]\) dialog\.instruction-learning-dialog \.learning-btn-submit\s*\{[^}]*?background-image:\s*linear-gradient\(135deg, #3570ec, #2056cf\);/);
  assert.match(ambienceCss, /& \.review-decision__choices label:has\(input:is\(\[value="request_changes"\],\[value="deny"\],\[value="reject"\]\)\)/);
  assert.match(ambienceCss, /& \.reply button\[type=submit\]:disabled:not\(\[data-busy="true"\]\)/);
});
