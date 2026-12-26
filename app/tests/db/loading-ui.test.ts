import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const loadingCss = readFileSync("public/live/loading-ui.css", "utf8");
const loadingJs = readFileSync("public/live/loading-ui.js", "utf8");
const boardLoadingCss = readFileSync("public/live/board-loading.css", "utf8");
const settingsLandingCss = readFileSync("public/live/settings-landing.css", "utf8");
const instructionsCss = readFileSync("public/live/instructions.css", "utf8");
const timelineJs = readFileSync("public/live/timeline.js", "utf8");
const modelJs = readFileSync("public/live/model.js", "utf8");
const detailJs = readFileSync("public/live/detail.js", "utf8");
const settingsJs = readFileSync("../docs/mockups/settings.js", "utf8");
const adminCss = readFileSync("../docs/admin/admin.css", "utf8");
const adminJs = readFileSync("../docs/admin/admin.js", "utf8");
const adminHtml = readFileSync("../docs/admin/index.html", "utf8");
const appStyleCss = readFileSync("src/app/style.css", "utf8");
const assetsScript = readFileSync("scripts/assets.mjs", "utf8");

function loadTakaLoading() {
  const win: Record<string, unknown> = {};
  runInNewContext(loadingJs, { window: win });
  return win.takaLoading as Record<string, (...args: unknown[]) => unknown>;
}

function extractCssBlock(source: string, header: string) {
  const start = source.indexOf(header);
  if (start < 0) return "";
  const open = source.indexOf("{", start);
  if (open < 0) return "";
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  return "";
}

test("loading-ui.css は GPU 合成シマー・動き軽減対応・夜間テーマ・幅固定ビジーボタン・スクロールバー余白を統一定義する", () => {
  const shimmerBlock = extractCssBlock(loadingCss, "@keyframes taka-skeleton-shimmer");
  assert.match(shimmerBlock, /translate3d\(-100%,\s*0,\s*0\)[\s\S]*translate3d\(100%,\s*0,\s*0\)/);
  assert.doesNotMatch(shimmerBlock, /(background-position|width|height|margin)/);
  assert.match(loadingCss, /@media \(prefers-reduced-motion:\s*no-preference\)\s*\{[\s\S]*animation:\s*taka-skeleton-shimmer/);
  assert.match(loadingCss, /@media \(prefers-reduced-motion:\s*no-preference\)\s*\{[\s\S]*animation:\s*taka-inline-spin/);
  assert.match(loadingCss, /#mobile-sky\[data-light="night"\]/);
  assert.match(loadingCss, /\.taka-busy-btn\[data-busy="true"\]\s*>\s*\.taka-busy-label\s*\{\s*visibility:\s*hidden;/);
  assert.match(loadingCss, /html:has\(body\[data-authenticated\]\)[\s\S]*html:has\(body\[data-hosted\]\)[\s\S]*html:has\(\.account-section\)[\s\S]*scrollbar-gutter:\s*stable;/);
});

test("旧来の重複アニメーション（todo-skeleton-breathe / rules-spin）が撤去され共通定義へ統合されている", () => {
  assert.doesNotMatch(boardLoadingCss, /todo-skeleton-breathe/);
  assert.doesNotMatch(instructionsCss, /@keyframes\s+rules-spin/);
  assert.match(instructionsCss, /animation:\s*taka-inline-spin/);
  assert.doesNotMatch(settingsLandingCss, /--placeholder-ink:/);
});

test("loading-ui.js の全スケルトンビルダーは非対話・XSS安全・支援技術対応で .taka-sk を生成する", () => {
  const api = loadTakaLoading();
  const builders: Array<[string, unknown[]]> = [
    ["taskBoard", ["タスクを読み込んでいます…"]],
    ["taskList", ["タスクを読み込んでいます…", 3]],
    ["scheduleList", ["タスクを読み込んでいます…", 3]],
    ["dependencyView", ["タスクを読み込んでいます…"]],
    ["createForm", ["タスクを読み込んでいます…"]],
    ["detail", ["履歴を読み込んでいます"]],
    ["instructionList", ["指示を読み込んでいます"]],
    ["dialogBody", ["読み込み中…", "artifacts"]],
    ["dialogBody", ["読み込み中…", "image"]],
    ["dialogBody", ["読み込み中…", "learning"]],
    ["pickerList", ["ボードを読み込んでいます…", 3]],
    ["adminChart", ["読み込んでいます…"]],
    ["adminMonitor", ["監視情報を読み込んでいます…"]],
  ];
  for (const [name, args] of builders) {
    const html = String(api[name](...args));
    assert.match(html, /class="[^"]*\btaka-sk\b/, `${name} must render .taka-sk shimmer elements`);
    assert.match(html, /role="status"/, `${name} must expose role="status"`);
    assert.match(html, /aria-hidden="true"/, `${name} must hide decorative shapes from assistive tech`);
    assert.doesNotMatch(
      html,
      /<(button|a|input|textarea|select)\b|tabindex=/i,
      `${name} skeleton must never contain interactive controls`,
    );
  }

  // XSS escaping on custom status announcements
  const escaped = String(api.taskList('<img src=x onerror="alert(1)">'));
  assert.doesNotMatch(escaped, /<img\b/);
  assert.match(escaped, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);

  // Admin table rows and stat helpers
  const tableRows = String(api.adminTableRows(5, 4));
  assert.equal((tableRows.match(/class="taka-sk-admin-row"/g) ?? []).length, 4);
  assert.equal((tableRows.match(/<td/g) ?? []).length, 20);
  assert.match(String(api.adminStat()), /taka-sk/);
});

test("loading-ui.js の setButtonBusy はラベルを保持したまま幅不変のビジー状態を切り替える", () => {
  const api = loadTakaLoading();
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const childNodes: unknown[] = [{ text: "保存" }];
  const appended: unknown[] = [];
  const spanHolder: { current: { className: string; children: unknown[] } | null } = { current: null };
  const fakeDoc = {
    createElement(tag: string) {
      assert.equal(tag, "span");
      const node = {
        className: "",
        children: [] as unknown[],
        append(...items: unknown[]) {
          this.children.push(...items);
        },
      };
      spanHolder.current = node;
      return node;
    },
  };
  const win: Record<string, unknown> = {};
  runInNewContext(loadingJs, { window: win, document: fakeDoc });
  const localApi = win.takaLoading as typeof api;

  const button = {
    classList: { add: (c: string) => classes.add(c) },
    dataset: {} as Record<string, string>,
    disabled: false,
    childNodes,
    querySelector: (sel: string) => (sel === ".taka-busy-label" ? spanHolder.current : null),
    append: (...items: unknown[]) => appended.push(...items),
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    removeAttribute: (k: string) => attrs.delete(k),
  };

  localApi.setButtonBusy(button, true, "保存しています…");
  assert.equal(classes.has("taka-busy-btn"), true);
  assert.equal(button.dataset.busy, "true");
  assert.equal(button.disabled, true);
  assert.equal(attrs.get("aria-busy"), "true");
  assert.equal(attrs.get("aria-label"), "保存しています…");
  assert.equal(spanHolder.current?.className, "taka-busy-label");
  assert.equal(spanHolder.current?.children.length, 1);

  localApi.setButtonBusy(button, false, "保存しています…");
  assert.equal(button.dataset.busy, "false");
  assert.equal(button.disabled, false);
  assert.equal(attrs.has("aria-busy"), false);
  assert.equal(attrs.has("aria-label"), false);

  // Pre-existing aria-label (e.g. icon-only reply button) must be restored after busy ends.
  attrs.set("aria-label", "返信");
  localApi.setButtonBusy(button, true, "送信しています…");
  assert.equal(attrs.get("aria-label"), "送信しています…");
  assert.equal(button.dataset.busyPrevAriaLabel, "返信");
  localApi.setButtonBusy(button, false, "送信しています…");
  assert.equal(attrs.get("aria-label"), "返信");
  assert.equal(button.dataset.busyPrevAriaLabel, undefined);
});

test("CLS ゼロの構造不変条件が全入口（ボード・詳細・設定・React・管理画面）で保たれている", () => {
  // Schedules: #day-timeline sits inside #plans (after #active tabs) so #plans never shifts.
  assert.match(timelineJs, /const host = \$\("#plans"\);[\s\S]*host\.prepend\(panel\)/);
  assert.doesNotMatch(timelineJs, /\$\("#overview"\)\.after\(panel\)/);

  // Todo: #work-inbox and #todo-notices stay below #cards (#deck-status anchor).
  assert.match(assetsScript, /<details id="work-inbox" hidden><\/details><details id="work-queue" hidden><\/details><div class="sr-only" role="status" id="deck-status">/);
  assert.match(modelJs, /function placeTodoNotices\(panel\)\s*\{\s*const anchor = \$\("#deck-status"\);/);

  // Mobile bottom nav: authenticated HTML paints all 5 tabs without hidden-to-visible JS shift.
  assert.match(assetsScript, /'id="mobile-new-request" aria-label="タスクを追加" hidden>'/);
  assert.match(assetsScript, /'id="mobile-notices-link" hidden>'/);

  // Settings: listHeading reserves .s-note-skeleton while !loaded so list never shifts down.
  assert.match(settingsJs, /s-note s-note-skeleton/);

  // Task detail: uses unified window.takaLoading.detail skeleton.
  assert.match(detailJs, /window\.takaLoading\.detail\(/);

  // Admin: reserves .service-alerts height, loads loading-ui assets, renders dashboard monitor skeleton.
  assert.match(adminCss, /body\[data-hosted\] \.service-alerts\s*\{\s*min-height:\s*31px;/);
  assert.match(adminHtml, /loading-ui\.css/);
  assert.match(adminHtml, /loading-ui\.js/);
  assert.match(adminJs, /window\.takaLoading\.adminMonitor\(/);
  assert.match(adminJs, /window\.takaLoading\.adminChart\(/);
  assert.match(adminJs, /window\.takaLoading\.adminTableRows\(/);

  // Bundles & React global CSS import SSOT.
  assert.match(assetsScript, /"public\/live\/loading-ui\.css"/);
  assert.match(assetsScript, /"public\/live\/loading-ui\.js"/);
  assert.match(appStyleCss, /@import "\.\.\/\.\.\/public\/live\/loading-ui\.css";/);

  // Newly merged mobile features: desk-monitor, offline outbox, live voice, companion voice preview.
  const deskMonitorJs = readFileSync("public/live/desk-monitor.js", "utf8");
  const outboxJs = readFileSync("public/live/outbox.js", "utf8");
  const hayateCss = readFileSync("public/live/hayate.css", "utf8");
  const companionPickerCss = readFileSync("public/live/companion-picker.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");

  assert.match(deskMonitorJs, /dialog\.dataset\.deskLoading = "true"/);
  assert.match(deskMonitorJs, /class="taka-sk/);
  assert.match(loadingCss, /body:has\(> #mobile-sky\[data-light="night"\]\) dialog\.desk-monitor-dialog/);
  assert.match(outboxJs, /window\.takaLoading\?\.setButtonBusy\(retryBtn,\s*true,/);
  assert.match(hayateCss, /\.hayate-live-stage\[data-live-state="connecting"\] \.hayate-live-meter::before[\s\S]*animation:\s*taka-inline-spin/);
  assert.match(hayateCss, /\.hayate-live-meter\s*\{[\s\S]*min-width:\s*56px;/);
  assert.match(companionPickerCss, /\.companion-voice-preview-btn\s*\{[\s\S]*min-width:\s*112px;/);
  assert.match(companionPickerCss, /\.companion-voice-status\s*\{[\s\S]*min-block-size:\s*1lh;/);
  assert.doesNotMatch(companionPickerCss, /\.companion-voice-status:empty\s*\{\s*display:\s*none;/);
  assert.match(ambienceCss, /#display-settings \[data-district\] output\s*\{[\s\S]*min-block-size:\s*1lh;/);

  // Schedule calendar UI (#399): unified month/week/day & agenda skeletons without plain-text jump,
  // and pinch/Ctrl+Wheel zoom listeners bound before the initial-loading early return.
  const scheduleCalendarJs = readFileSync("public/live/schedule-calendar.js", "utf8");
  assert.match(scheduleCalendarJs, /window\.takaLoading\.scheduleCalendarStage\(/);
  assert.match(scheduleCalendarJs, /window\.takaLoading\.scheduleCalendarAgenda\(/);
  const bindIdx = scheduleCalendarJs.indexOf("bindPinchZoom(stage);");
  const loadingReturnIdx = scheduleCalendarJs.indexOf("if (loading && !calendarData) {");
  assert.ok(
    bindIdx > 0 && loadingReturnIdx > bindIdx,
    "bindPinchZoom(stage) must run before the initial loading early return",
  );

  // Instructions stage height: 381px on desktop (keeps hook-to-consult gap <= 20px), 394px on mobile (zero CLS).
  assert.match(
    instructionsCss,
    /#board-instructions\s+\.rules-list-stage\s*\{[^}]*min-height:\s*381px;/,
  );
  assert.match(
    instructionsCss,
    /@media\s*\(max-width:\s*800px\)\s*\{\s*#board-instructions\s+\.rules-list-stage\s*\{\s*min-height:\s*394px;\s*\}\s*\}/,
  );

  // Short-screen mobile (#day-timeline inside #plans): cap .timeline-list height so last run stays in viewport.
  const workflowCss = readFileSync("public/live/workflow.css", "utf8");
  assert.match(
    workflowCss,
    /@media\s*\(max-width:\s*800px\)\s+and\s+\(max-height:\s*640px\)\s*\{\s*\.timeline-list\s*\{\s*max-height:\s*28dvh;\s*\}\s*\}/,
  );
  // Support form reserves feedback slot height so receipt/error never shifts the footer paragraph.
  assert.match(appStyleCss, /\.support-feedback\s*\{\s*min-block-size:\s*2lh;\s*\}/);
  const api = loadTakaLoading();
  for (const [name, args] of [
    ["scheduleCalendarStage", ["month", 35, "カレンダーを読み込んでいます…"]],
    ["scheduleCalendarStage", ["week", 35, "カレンダーを読み込んでいます…"]],
    ["scheduleCalendarStage", ["day", 35, "カレンダーを読み込んでいます…"]],
    ["scheduleCalendarAgenda", ["予定を読み込んでいます…"]],
  ] as Array<[string, unknown[]]>) {
    const html = String(api[name](...args));
    assert.match(html, /class="[^"]*\btaka-sk\b/);
    assert.match(html, /role="status"/);
    assert.doesNotMatch(html, /<(button|a|input|textarea|select)\b|tabindex=/i);
  }
});
