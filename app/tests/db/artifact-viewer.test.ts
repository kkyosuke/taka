import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

function loadArtifactButton(): (task?: { id?: string; artifactCount?: number } | null) => string {
  const source = readFileSync("public/live/collaboration.js", "utf8");
  const context = vm.createContext({
    document: { addEventListener() {} },
    escapeHtml: (value: unknown) =>
      String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;"),
  });
  vm.runInContext(source, context);
  return context.artifactButton as (task?: { id?: string; artifactCount?: number } | null) => string;
}

test("artifactButton は案 A のリスト行構造を描画し、件数ごとの補足文言と XSS エスケープを守る", () => {
  const artifactButton = loadArtifactButton();

  assert.equal(artifactButton(null), "");
  assert.equal(artifactButton({ id: "t-0", artifactCount: 0 }), "");

  const single = artifactButton({ id: "task-1", artifactCount: 1 });
  assert.match(single, /class="artifact-open"/);
  assert.match(single, /data-artifacts="task-1"/);
  assert.match(single, /class="artifact-open-icon"/);
  assert.match(single, /class="artifact-open-title">成果物を見る</);
  assert.match(single, /class="artifact-open-count">1件</);
  assert.match(single, /class="artifact-open-sub">プレビュー確認・赤入れ</);
  assert.match(single, /class="artifact-open-chevron"/);
  assert.ok(!single.includes("比較"), "1件のときは比較を含めないこと");

  const multi = artifactButton({ id: 'task-"2"<x>', artifactCount: 3 });
  assert.match(multi, /data-artifacts="task-&quot;2&quot;&lt;x&gt;"/);
  assert.match(multi, /class="artifact-open-count">3件</);
  assert.match(multi, /class="artifact-open-sub">プレビュー確認・比較・赤入れ</);

  // DOM 順で「成果物を見る」の直後に件数が続き、読み上げ・既存テストとも整合すること
  assert.ok(
    multi.indexOf("成果物を見る") < multi.indexOf("3件") &&
      multi.indexOf("3件") < multi.indexOf("プレビュー確認・比較・赤入れ"),
  );
});

test("成果物ビューアーはボトムシート・サムネ帯・コンボボックス同期・HTML安全サムネ・背景タップ閉じを備える", () => {
  const js = readFileSync("public/live/collaboration.js", "utf8");
  const boardCss = readFileSync("public/live/board.css", "utf8");
  const workflowCss = readFileSync("public/live/workflow.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");

  // JS 構成: ボトムシート用クラス・ヘッダー件数・サムネ帯・コンボボックス同期・背景タップ閉じ・HTML は SVG
  assert.match(js, /box\.classList\.add\("artifact-viewer"\)/);
  assert.match(js, /artifact-sheet-handle/);
  assert.match(js, /artifact-viewer-count/);
  assert.match(js, /artifact-viewer-meta/);
  assert.match(js, /artifact-filmstrip/);
  assert.match(js, /artifact-thumb-html/);
  assert.match(js, /thumb\.onclick\s*=\s*\(\)\s*=>\s*\{[^}]*?list\.syncChoice\?\.\(\);[^}]*?list\.onchange\(\);/);
  assert.match(js, /mountBoardChoices\(body\)/);
  assert.match(js, /aria-pressed/);
  assert.match(js, /box\.addEventListener\("pointerdown"/);

  // CSS: 案 A のリスト行グリッド（44px 以上のタップ領域・テーマ切替時に背景色トランジションでフラッシュしないこと）
  const artifactOpenBlock = boardCss.match(/^\.artifact-open\s*\{([^}]*)\}/ms);
  assert.ok(artifactOpenBlock, ".artifact-open の基本スタイルが定義されていること");
  assert.match(artifactOpenBlock[1], /display:\s*grid;/);
  assert.match(artifactOpenBlock[1], /min-height:\s*52px;/);
  assert.doesNotMatch(
    artifactOpenBlock[1],
    /transition:[^;]*background-color/,
    ".artifact-open は夜間テーマ適用時の白文字フラッシュを防ぐため background-color をトランジションしないこと",
  );
  assert.match(boardCss, /\.artifact-open-icon\s*\{/);
  assert.match(boardCss, /\.artifact-open-count\s*\{/);
  assert.match(boardCss, /\.artifact-open-chevron\s*\{/);

  // CSS: モバイルボトムシート・サムネ帯・下端固定操作バー
  assert.match(workflowCss, /@media\s*\(max-width:\s*800px\)\s*\{[\s\S]*\.work-dialog\.artifact-viewer\[open\]/);
  assert.match(workflowCss, /\.work-dialog\.artifact-viewer\s+\.artifact-sheet-handle/);
  assert.match(workflowCss, /\.artifact-filmstrip/);
  assert.match(workflowCss, /\.artifact-thumb\[aria-pressed="true"\]/);
  const thumbBlock = workflowCss.match(/\.work-dialog\.artifact-viewer\s+\.artifact-thumb\s*\{([^}]*)\}/s);
  assert.ok(thumbBlock, ".artifact-thumb のスタイルが定義されていること");
  assert.doesNotMatch(
    thumbBlock[1],
    /transition:[^;]*background-color/,
    ".artifact-thumb もテーマ切替時の過渡的フラッシュを防ぐため background-color をトランジションしないこと",
  );
  assert.match(workflowCss, /\.work-dialog\.artifact-viewer\s+\.artifact-actions:has\(button:not\(\[hidden\]\)\)/);

  // ダークテーマ（夜）でも Todo・詳細・ビューアーの配色が定義されていること
  assert.match(ambienceCss, /:is\(#cards,\s*#w02\)\s*\.artifact-open/);
  assert.match(ambienceCss, /\.artifact-viewer/);
});
