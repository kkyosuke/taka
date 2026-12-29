// Share the reviewed UI and artwork without committing generated copies.
import { createHash } from "node:crypto";
import { transformSync } from "esbuild";
import sharp from "sharp";
import { boardRelease } from "./board-version.mjs";
import { launchImages } from "./launch-images.mjs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { catalog, landscapes } from "../src/shared/companions.ts";
import { homeScreen } from "../src/shared/home-screen.ts";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
await mkdir("public/brand", { recursive: true });
await mkdir("public/demo", { recursive: true });
await rm("public/live/bundles", { recursive: true, force: true });
await mkdir("public/live/bundles", { recursive: true });

const compactSvg = (svg) =>
  svg
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/>\s+</g, "><")
    .replace(/\s{2,}/g, " ")
    .trim();

const minifyCss = (css) =>
  transformSync(css, { loader: "css", minify: true }).code.trim();

const minifyJs = (js) =>
  transformSync(js, { loader: "js", minify: true }).code.trim();

async function emitBundle(name, ext, content) {
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 10);
  const file = `${name}.${hash}.${ext}`;
  await writeFile(`public/live/bundles/${file}`, content);
  return `/live/bundles/${file}`;
}

// Only the instrumented Playwright server writes this manifest, outside public/.
const impact = process.env.TAKA_IMPACT_OUTPUT ? {} : undefined;

async function bundleFiles(name, ext, paths, transform) {
  const separator = ext.endsWith(".js") ? "\n;\n" : "\n";
  const parts = await Promise.all(paths.map((path) => readFile(path, "utf8")));
  const source = parts.join(separator);
  const url = await emitBundle(name, ext, transform(source));
  if (impact) {
    const files = paths.map(path => path === "public/live/board.bundle.js" ? "src/ui/board.ts" : path);
    impact[url] = { files };
    if (ext === "css") {
      // Resolve Chromium's used rule offsets back to the concatenated input lines.
      const { map } = transformSync(source, {
        loader: "css", minify: true, sourcemap: "external", sourcesContent: false,
      });
      impact[url].css = { map: JSON.parse(map), lines: parts.map(part => part.split("\n").length) };
    }
  }
  return url;
}

// Build TypeScript browser entrypoints before assembling the board bundles.
execFileSync("bun", [
  "build",
  "src/ui/task-message.ts",
  "--target=browser",
  "--format=esm",
  "--minify",
  "--outfile=public/live/task-message.bundle.js",
]);
await copyFile(
  fileURLToPath(import.meta.resolve("@jiku-lang/jiku/wasm/jiku_wasm.wasm")),
  "public/live/task-message.wasm",
);

execFileSync("bun", [
  "build", "src/ui/account.tsx", "--target=browser", "--format=esm",
  "--production", "--minify", "--outfile=public/live/account.bundle.js",
]);

// Synchronous initial selection before the board and its PWA splash appear.
execFileSync("bun", [
  "build", "src/ui/companion.ts", "--target=browser", "--format=iife",
  "--production", "--minify", "--outfile=public/live/companion.bundle.js",
]);

execFileSync("bun", [
  "build", "src/ui/board.ts", "--target=browser", "--format=iife",
  "--production", "--minify", "--outfile=public/live/board.bundle.js",
]);

const { options: companions, fallback: defaultCompanion } = catalog;
for (const asset of new Set([
  "/brand/icon.svg",
  "/brand/wordmark.svg",
  ...companions.flatMap(({ front, profile }) => [front, profile]),
  "/brand/icon-192.png",
  "/brand/icon-512.png",
])) {
  await copyFile("../assets" + asset, "public" + asset);
}
// Browsers and crawlers may request these files at the site root without reading a link tag.
const rootIcons = ["favicon.ico", "apple-touch-icon.png", "ogp.png"];
for (const file of rootIcons) {
  await copyFile("../assets/brand/" + file, "public/" + file);
}

const areas = JSON.parse(await readFile("src/server/forecast-areas.json", "utf8"));
const companionArt = await Promise.all(companions.map(async companion => {
  const rawSvg = await readFile("../assets" + companion.front, "utf8");
  return { ...companion, svg: rawSvg, compactSvg: compactSvg(rawSvg) };
}));
const companionTemplates = `<div id="companion-artwork" hidden>${companionArt.map(({ id, compactSvg: svg }) => `<template data-companion-id="${id}">${svg}</template>`).join("")}</div>`;
const displaySettings = `<form id="display-settings" hidden>
    <input type="hidden" name="companion">
    <div class="s-line home-icon-setting">
      <label>
        <img data-home-preview width="50" height="50" alt="">
        <span>この相棒を<wbr>ホーム画面の<wbr>アイコンにも使う</span>
        <input type="checkbox" role="switch" name="homeIcon" aria-describedby="home-icon-help">
      </label>
      <small id="home-icon-help"></small>
    </div>
    <div class="s-line companion-voice-setting" data-companion-voice>
      <div class="companion-voice-head">
        <div class="companion-voice-meta">
          <strong data-voice-title>相棒の声</strong>
          <span class="companion-voice-badge" data-voice-preset></span>
        </div>
        <button type="button" class="companion-voice-preview-btn" data-voice-preview aria-pressed="false">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4V5zm4.5 3.5a5 5 0 0 1 0 7m2.8-9.8a9 9 0 0 1 0 12.6"/></svg>
          <span>声を試聴</span>
        </button>
      </div>
      <small data-voice-style></small>
      <small class="companion-voice-status" data-voice-status role="status" aria-live="polite"></small>
    </div>
    <label>設定画面の背景<select name="landscape">
      <option value="auto">自動（相棒に合わせる）</option>
      ${landscapes.map(({ id, name }) => `<option value="${id}">${name}</option>`).join("")}
    </select></label>
    <div class="text-size-control">
      <label for="text-size-slider">文字サイズ</label><span id="text-size-current" aria-hidden="true">標準</span>
      <input id="text-size-slider" name="textSize" type="range" min="0" max="5" step="1" value="2"
        list="text-size-stops" aria-valuetext="標準" aria-describedby="text-size-help">
      <datalist id="text-size-stops">
        <option value="0" data-size="tiny" data-scale=".88" label="極小"></option>
        <option value="1" data-size="small" data-scale=".94" label="小さめ"></option>
        <option value="2" data-size="standard" data-scale="1" label="標準"></option>
        <option value="3" data-size="medium" data-scale="1.08" label="やや大きめ"></option>
        <option value="4" data-size="large" data-scale="1.16" label="大きめ"></option>
        <option value="5" data-size="largest" data-scale="1.24" label="最大"></option>
      </datalist>
      <div class="text-size-endpoints" aria-hidden="true"><span>極小</span><span>最大</span></div>
    </div>
    <small id="text-size-help">保存すると、この端末の Todo やタスク一覧・詳細などの文字に反映します。</small>
    <div class="text-size-preview" aria-label="文字サイズのプレビュー">
      <strong>タスクの確認</strong>
      <p>確認した内容を担当 AI に返信します。</p>
    </div>
    <label>スマホの配色<select name="theme">
      <option value="auto">時刻に合わせる（19時〜翌5時は夜）</option>
      <option value="light">ライト</option><option value="dark">ダーク</option>
    </select></label>
    <label>空の天気<select name="sky">
      <option value="off">時刻のみ</option><option value="forecast">地域の予報に合わせる</option>
      <option value="clear">晴れ</option><option value="cloud">曇り</option>
      <option value="rain">雨</option><option value="snow">雪</option>
    </select></label>
    <div hidden data-district>
      <label>予報の地域<select name="region">
        ${areas.map(([code, name]) => `<option value="${code}">${name}</option>`).join("")}
      </select></label>
      <small>気象庁の代表地域の予報をもとに今日の空を表示します。位置情報は使用しません。</small>
      <output aria-live="polite"></output>
    </div>
    <label class="vibration"><input type="checkbox" name="haptics">操作時に振動する</label>
    <small data-vibration></small>
    <label>利き手モード（スマホ操作）<select name="handedness">
      <option value="right">右手（標準）</option>
      <option value="left">左手</option>
    </select></label>
    <small>左手モードでは送信・スキップの順序は保ちつつ、音声ボタン・Undo・シート操作を左親指側へ寄せます。</small>
    <label class="vibration"><input type="checkbox" name="deskMonitorAuto">横置きで卓上モニターを自動起動する</label>
    <small>スマホを横向きに置いたとき、大きな時計と AI の稼働状況を全画面表示します。</small>
    <label class="vibration"><input type="checkbox" name="gyroParallax">端末の傾きで空を奥行き表示する</label>
    <small>スマホを傾けると太陽・月・星・雲が奥行きをもって動きます。動きを減らす設定では停止します。</small>
    <label>端末を振ったときの動作（シェイク）<select name="shakeAction">
      <option value="off">オフ（標準）</option>
      <option value="undo">直前の操作を取り消す（Undo）</option>
      <option value="hayate">相棒を呼び出す</option>
    </select></label>
    <small>スマホを2回軽く振ると選んだ動作を実行します。入力中や画面非表示時は誤作動を防ぎます。</small>
    <button value="save" class="s-primary">この端末に保存</button>
</form>`;
const mobileSky = compactSvg(`<div id="mobile-sky" aria-hidden="true">
  <div class="mobile-sky__horizon"></div>
  <svg class="mobile-sky__aurora" viewBox="0 0 400 320" preserveAspectRatio="none" focusable="false">
    <defs>
      <linearGradient id="mobile-sky-aurora-a" x1="0" y1="1" x2="0" y2="0">
        <stop offset="0%" stop-color="#34d399" stop-opacity=".68"/>
        <stop offset="46%" stop-color="#22d3ee" stop-opacity=".46"/>
        <stop offset="82%" stop-color="#a78bfa" stop-opacity=".24"/>
        <stop offset="100%" stop-color="#a78bfa" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="mobile-sky-aurora-b" x1="0" y1="1" x2="0" y2="0">
        <stop offset="0%" stop-color="#6ee7b7" stop-opacity=".56"/>
        <stop offset="52%" stop-color="#818cf8" stop-opacity=".36"/>
        <stop offset="100%" stop-color="#f472b6" stop-opacity="0"/>
      </linearGradient>
      <filter id="mobile-sky-aurora-blur" x="-15%" y="-15%" width="130%" height="130%">
        <feGaussianBlur stdDeviation="8"/>
      </filter>
    </defs>
    <g class="mobile-sky__aurora-band-a" filter="url(#mobile-sky-aurora-blur)">
      <path d="M-24 228 Q72 150 168 198 T366 154 L426 128 V42 Q312 86 200 72 T-24 108 Z" fill="url(#mobile-sky-aurora-a)"/>
    </g>
    <g class="mobile-sky__aurora-band-b" filter="url(#mobile-sky-aurora-blur)">
      <path d="M-18 262 Q114 188 224 232 T422 190 V88 Q296 126 176 116 T-18 164 Z" fill="url(#mobile-sky-aurora-b)"/>
    </g>
    <path class="mobile-sky__aurora-band-a" d="M-14 224 Q88 168 186 206 T414 166" fill="none" stroke="#6ee7b7" stroke-width="2" opacity=".56"/>
    <path class="mobile-sky__aurora-band-b" d="M-14 250 Q114 198 220 236 T418 202" fill="none" stroke="#a5f3fc" stroke-width="1.5" opacity=".42"/>
  </svg>
  <svg class="mobile-sky__sea-of-clouds" viewBox="0 0 440 300" preserveAspectRatio="none" focusable="false">
    <defs>
      <radialGradient id="mobile-sky-sea-glow" cx="50%" cy="38%" r="54%">
        <stop offset="0%" stop-color="#fff8d6" stop-opacity=".86"/>
        <stop offset="42%" stop-color="#ffd59e" stop-opacity=".42"/>
        <stop offset="100%" stop-color="#ffd59e" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="mobile-sky-sea-far" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#fff8ec"/><stop offset="1" stop-color="#d7e6fa"/>
      </linearGradient>
      <linearGradient id="mobile-sky-sea-mid" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#ffffff"/><stop offset=".68" stop-color="#e5f0fd"/><stop offset="1" stop-color="#c6dcf8"/>
      </linearGradient>
      <linearGradient id="mobile-sky-sea-near" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#ffffff"/><stop offset=".65" stop-color="#f1f7ff"/><stop offset="1" stop-color="#d2e4fb"/>
      </linearGradient>
    </defs>
    <ellipse cx="220" cy="112" rx="190" ry="96" fill="url(#mobile-sky-sea-glow)"/>
    <path d="M-12 152 L72 72 L144 124 L224 84 L296 122 L374 62 L456 144 V220 H-12 Z" fill="#92aed9" opacity=".52"/>
    <path d="M72 72 L92 92 L78 96 L60 88 Z M374 62 L398 88 L376 86 L360 78 Z" fill="#fff4df" opacity=".62"/>
    <g class="mobile-sky__sea-layer-a" opacity=".88">
      <path d="M-44 156 Q4 118 58 136 Q108 102 168 130 Q228 96 290 128 Q352 100 408 130 Q456 116 486 152 V304 H-44 Z" fill="url(#mobile-sky-sea-far)"/>
    </g>
    <g class="mobile-sky__sea-layer-b">
      <path d="M-54 196 Q14 146 88 170 Q150 132 224 166 Q292 136 360 170 Q422 142 492 184 V304 H-54 Z" fill="#ffd9b8" opacity=".46"/>
      <path d="M-54 202 Q14 154 88 178 Q150 140 224 174 Q292 144 360 178 Q422 150 492 192 V304 H-54 Z" fill="url(#mobile-sky-sea-mid)"/>
    </g>
    <g class="mobile-sky__sea-layer-a">
      <path d="M-44 244 Q28 196 112 222 Q186 186 266 220 Q342 190 416 224 Q460 208 492 238 V306 H-44 Z" fill="url(#mobile-sky-sea-near)"/>
    </g>
  </svg>
  <div class="precipitation"></div>
  <svg class="mobile-sky__clouds" viewBox="0 0 1040 740" preserveAspectRatio="none" focusable="false">
    <defs>
      <path id="mobile-sky-cloud" d="M2 63Q2 49 27 46Q39 25 74 29Q93 4 123 4Q164 4 180 24Q207 24 225 43Q247 45 249 56Q257 70 230 73L34 73Q8 72 2 63Z"/>
      <path id="mobile-sky-wisp" d="M2 28Q2 18 32 17Q39 4 61 4Q95-1 114 14Q137 12 148 21Q166 25 158 36L27 36Q3 36 2 28Z"/>
    </defs>
    <use href="#mobile-sky-cloud" transform="translate(-48 97) scale(.84 .6)"/>
    <use href="#mobile-sky-wisp" transform="translate(225 74) scale(.85 .55)"/>
    <use href="#mobile-sky-cloud" transform="translate(473 113) scale(.67 .46)"/>
    <use href="#mobile-sky-wisp" transform="translate(696 81) scale(.91 .66)"/>
    <use href="#mobile-sky-wisp" transform="translate(34 235) scale(.98 .64)"/>
    <use href="#mobile-sky-cloud" transform="translate(235 321) scale(1.04 .72)"/>
    <use href="#mobile-sky-wisp" transform="translate(598 224) scale(1.18 .72)"/>
    <use href="#mobile-sky-cloud" transform="translate(806 368) scale(1.19 .79)"/>
    <use href="#mobile-sky-cloud" transform="translate(-108 520) scale(1.02 1)"/>
    <use href="#mobile-sky-cloud" transform="translate(169 574) scale(1.36 1.02)"/>
    <use href="#mobile-sky-cloud" transform="translate(589 532) scale(1.24 .97)"/>
    <use href="#mobile-sky-wisp" transform="translate(892 629) scale(1.2 1)"/>
  </svg>
  <div class="mobile-sky__visitors"></div>
</div>`);

async function readTemplate(path) {
  let html = await readFile(path, "utf8");
  for (const file of rootIcons) {
    html = html.replaceAll("../../assets/brand/" + file, "/" + file);
  }
  return html.replaceAll("../../assets/brand/", "/brand/");
}

for (const file of await readdir("../docs/mockups")) {
  if (!/\.(css|js)$/.test(file)) continue;
  const source = (await readFile("../docs/mockups/" + file, "utf8"))
    .replaceAll("../../assets/brand/", "/brand/");
  await writeFile(
    "public/demo/" + file,
    file === "app.js" ? minifyJs(source) : source,
  );
}
// The public sample uses the local mock settings and never enters authenticated mode.
const template = await readTemplate("../docs/mockups/index.html");
const demo = template
  .replaceAll("../../app/public/live/", "/live/")
  .replace(/(src|href)="([a-z]+\.(?:css|js))"/g, '$1="/demo/$2"')
  .replace("</head>", '<meta name="robots" content="noindex, nofollow" /></head>');
await writeFile("public/demo/preview.html", demo);

// Bundle & minify authenticated /app stylesheets and scripts into content-hashed
// immutable assets while keeping original sources for unit/mutation tests & demo.
const preflightSource = minifyJs(`(() => {
  if (typeof fetch !== "function" || window.__takaBoardPreflight) return;
  const controller = new AbortController();
  const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function"
    ? AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
    : controller.signal;
  const promise = fetch("/api/tasks/board", {
    method: "GET",
    cache: "no-store",
    signal,
    headers: { "Content-Type": "application/json" },
  });
  promise.catch(() => {});
  window.__takaBoardPreflight = { controller, promise };
})();`);

const accountBundle = await emitBundle(
  "account",
  "bundle.js",
  await readFile("public/live/account.bundle.js", "utf8"),
);

const [
  preflightBundle,
  boardBaseCss,
  boardUiCss,
  companionBundle,
  boardCoreJs,
  boardRuntimeJs,
  boardAppJs,
  hayateJs,
] = await Promise.all([
  emitBundle("preflight", "bundle.js", preflightSource),
  bundleFiles("board-base", "css", [
    "public/demo/headermetrics.css",
    "public/demo/app.css",
  ], minifyCss),
  bundleFiles("board-ui", "css", [
    "public/demo/dependencies.css",
    "public/demo/detail.css",
    "public/demo/deck.css",
    "public/demo/settings.css",
    "public/live/board.css",
    "public/live/agent-guide.css",
    "public/live/loading-ui.css",
    "public/live/toast-ui.css",
    "public/live/board-loading.css",
    "public/live/todo-flight.css",
    "public/live/workflow.css",
    "public/live/todo-greeting.css",
    "public/live/hayate.css",
    "public/live/project-choice.css",
    "public/live/settings-landing.css",
    "public/live/plan-dialog.css",
    "public/live/integrations.css",
    "public/live/instructions.css",
    "public/live/companion-picker.css",
    "public/live/mobile-sky.css",
    "public/live/ambience.css",
    "public/live/image-editor.css",
  ], minifyCss),
  emitBundle("companion", "bundle.js", await readFile("public/live/companion.bundle.js", "utf8")),
  bundleFiles("board-core", "bundle.js", [
    "public/live/board.bundle.js",
    "public/live/loading-ui.js",
    "public/live/toast-ui.js",
    "public/live/model.js",
    "public/live/collaboration.js",
    "public/live/revision-image.js",
    "public/live/project-choice.js",
    "public/live/requests.js",
    "public/live/message-view.js",
    "public/live/detail.js",
    "public/demo/deck.js",
    "public/demo/settings.js",
    "public/demo/filters.js",
    "public/demo/boardfeed.js",
    "public/demo/dependencygraph.js",
    "public/demo/dependencydiagram.js",
    "public/demo/dependencies.js",
    "public/live/push.js",
    "public/live/plan-editor.js",
    "public/live/timeline.js",
    "public/live/reasons.js",
    "public/live/morning.js",
    "public/live/image-editor.js",
    "public/live/annotate.js",
    "public/live/voice.js",
    "public/live/later.js",
    "public/live/queue.js",
    "public/live/app-badge.js",
    "public/live/undo-bar.js",
  ], (source) => {
    const rewritten = source.replaceAll(
      '"/live/account.bundle.js"',
      JSON.stringify(accountBundle),
    );
    if (rewritten === source) {
      throw new Error("Missing /live/account.bundle.js import in board-core bundle");
    }
    return minifyJs(rewritten);
  }),
  bundleFiles("board-runtime", "bundle.js", [
    "public/live/todo-flight.js",
    "public/live/pull-refresh.js",
    "public/live/todo-send-swipe.js",
    "public/live/todo-binary-swipe.js",
    "public/live/board-tab-swipe.js",
    "public/live/mobile-sky.js",
    "public/live/settings-landing.js",
    "public/live/integrations.js",
    "public/live/instructions.js",
    "public/live/share-target.js",
    "public/live/clipboard-chip.js",
    "public/live/bottom-sheet.js",
    "public/live/radio-mode.js",
    "public/live/desk-monitor.js",
    "public/live/outbox.js",
    "public/live/gyro-parallax.js",
    "public/live/shake-gesture.js",
    "public/live/schedule-calendar.js",
    "public/live/viewport-zoom-lock.js",
    "public/live/bulk-actions.js",
  ], minifyJs),
  // Keep the already-minified entry in its own script after the runtime.
  // Only the public demo can use the fixed URL across board releases.
  bundleFiles("board-app", "bundle.js", ["public/demo/app.js"], (source) => source),
  bundleFiles("hayate", "bundle.js", [
    "public/live/hayate-quick.js",
    "public/live/hayate-reviews.js",
    "public/live/hayate-contexts.js",
    "public/live/hayate-actions.js",
    "public/live/hayate-views.js",
    "public/live/hayate-live.js",
    "public/live/hayate.js",
    "public/live/ambience.js",
  ], minifyJs),
]);

if (impact) {
  impact[accountBundle] = { files: ["src/ui/account.tsx"] };
  impact[companionBundle] = { files: ["src/ui/companion.ts"] };
  impact[preflightBundle] = { files: ["scripts/assets.mjs"] };
}

// The first painted frame and a retry use the same noninteractive shapes.
function todoSkeletonCard(withStatus) {
  return `<div class="todo-skeleton"><div class="todo-skeleton-top"><span class="todo-skeleton-fill taka-sk todo-skeleton-ticket"></span>${withStatus ? '<span class="todo-skeleton-status"><i></i>タスクを読み込んでいます…</span>' : '<span class="todo-skeleton-fill taka-sk todo-skeleton-ticket"></span>'}</div><span class="todo-skeleton-fill taka-sk taka-sk--strong todo-skeleton-title"></span><div class="todo-skeleton-byline"><span class="todo-skeleton-fill taka-sk taka-sk--strong todo-skeleton-avatar"></span><span class="todo-skeleton-fill taka-sk todo-skeleton-name"></span></div><div class="todo-skeleton-message"><span class="todo-skeleton-fill taka-sk taka-sk--warm"></span><span class="todo-skeleton-fill taka-sk taka-sk--warm"></span></div><div class="todo-skeleton-reply"><span class="todo-skeleton-fill taka-sk"></span></div><div class="todo-skeleton-actions"><span class="todo-skeleton-fill taka-sk"></span><span class="todo-skeleton-fill taka-sk taka-sk--strong"></span></div></div>`;
}
const todoLoading = `<div class="todo-loading" aria-hidden="true">${todoSkeletonCard(true)}${todoSkeletonCard(false)}</div>`;
const todoLoadingAnnouncement = "返信待ちのタスクを読み込んでいます";
// The authenticated page is served no-store, but external stylesheets can be
// cached independently. Keep the responsive filter shell in the same response
// as its controls, preserving its exact cascade slot between base and UI bundles.
const baseCssBlock = `<link rel="stylesheet" href="/demo/headermetrics.css" />
    <link rel="stylesheet" href="/demo/app.css" />`;
const filterSheet = '<link rel="stylesheet" href="/demo/filters.css" />';
const uiCssBlock = `<link rel="stylesheet" href="/demo/dependencies.css" />
    <link rel="stylesheet" href="/demo/detail.css" />
    <link rel="stylesheet" href="/demo/deck.css" />
    <link rel="stylesheet" href="/demo/settings.css" />`;
const earlyDemoScripts = `<script src="/demo/data.js"></script>
    <script src="/demo/detail.js"></script>`;
const lateDemoScripts = `<script src="/demo/deck.js"></script>
    <script src="/demo/settings.js"></script>
    <script src="/demo/filters.js"></script>
    <script src="/demo/boardfeed.js"></script>
    <script src="/demo/dependencygraph.js"></script>
    <script src="/demo/dependencydiagram.js"></script>
    <script src="/demo/dependencies.js"></script>
    <script src="/demo/app.js"></script>`;
for (const marker of [baseCssBlock, filterSheet, uiCssBlock, earlyDemoScripts, lateDemoScripts]) {
  if (!demo.includes(marker)) throw new Error("Missing expected template marker: " + marker.slice(0, 60));
}
const filterCss = minifyCss(await readFile("../docs/mockups/filters.css", "utf8"));
// Inline the same mascot used in flight so its wings and head can move independently.
const defaultArtwork = companionArt.find(({ id }) => id === defaultCompanion.id);
const startupLinks = await launchImages(defaultArtwork);
await Promise.all(companionArt.filter(entry => entry !== defaultArtwork).map(entry => launchImages(entry)));
const todoCompact = `<div id="todo-compact-status">
  <div class="todo-compact-banner">
    <div class="hayate-bubble">
      <h2 id="todo-greeting-text" aria-labelledby="todo-greeting-text todo-greeting-count">${defaultArtwork.greeting}</h2>
      <svg class="hayate-rays" aria-hidden="true" viewBox="0 0 44 40"><path d="M8 18L11 5M17 23L31 10M22 32L38 29"/></svg>
    </div>
    <div class="hayate-scene">
      <div class="hayate-sparks" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <button type="button" id="todo-greeting-replay" data-companion-label="{name}に声をかける" aria-label="${defaultArtwork.name}に声をかける">
        <span class="hayate-drift" aria-hidden="true"><span class="hayate-lift" data-companion-art="front">${defaultArtwork.compactSvg}</span></span>
      </button>
    </div>
    <div id="todo-greeting-count">
      <svg aria-hidden="true" viewBox="0 0 24 24"><circle fill="#1952c6" cx="12" cy="12" r="11"/><path stroke="white" stroke-width="2.4" d="m7 12 3.5 3.5 6.5-7"/></svg>
      <span>返信待ち <strong>0</strong>件</span>
    </div>
    <p id="todo-compact-help">新しい質問がここに届きます。</p>
  </div>
  <div id="todo-compact-actions">
    <a href="#tasks">タスク一覧へ<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 12H20M13 5l7 7-7 7"/></svg></a>
    <a id="todo-compact-setup" href="#agents" hidden>AI エージェントを登録する →</a>
  </div>
</div>`;
const { release, version } = boardRelease(process.env);
const board = demo
  .replace(
    /<a class="mcp-link header-shortcut"[^>]*>([\s\S]*?)<\/a>/,
    '<button id="connect-agent" class="header-shortcut" aria-label="エージェントを連携" title="エージェントを連携" aria-haspopup="dialog" hidden>$1</button>',
  )
  .replace("<head>", `<head><script src="${preflightBundle}"></script>`)
  .replaceAll("<!-- board-version -->",
    `<small class="board-version">バージョン ${version}</small>`)
  .replace(
    'id="mobile-new-request" aria-label="タスクを追加" hidden>',
    'id="mobile-new-request" aria-label="タスクを追加">',
  )
  .replace(
    'id="mobile-notices-link" hidden>',
    'id="mobile-notices-link">',
  )
  .replace(
    '<span class="initials">KK</span>\n          </button>',
    '<span class="initials"></span><span class="profile-plan-badge" aria-hidden="true"></span>\n          </button>',
  )
  .replace(
    '<div class="identity">\n        <span class="initials">KK</span>',
    '<div class="identity">\n        <span class="profile-avatar-frame"><span class="initials"></span><span class="profile-plan-badge" aria-hidden="true"></span></span>',
  )
  .replaceAll('<span class="initials">KK</span>', '<span class="initials"></span>')
  .replace('id="profile-name">Kyosuke', 'id="profile-name">')
  .replace('id="profile-email">kyosuke@example.com', 'id="profile-email">')
  .replace(baseCssBlock, `<link rel="stylesheet" href="${boardBaseCss}">`)
  .replace(filterSheet, () => `<style data-task-filters>${filterCss}</style>`)
  .replace(uiCssBlock, `<link rel="stylesheet" href="${boardUiCss}">`)
  .replace('    <link rel="stylesheet" href="/live/toast-ui.css" />\n', "")
  .replace("<body>", "<body data-authenticated>")
  .replace(
    "</head>",
    `<script src="${hayateJs}" defer></script>
      <link rel="manifest" href="${homeScreen().manifest}">
      <meta name="theme-color" content="#ffffff">
      <meta name="apple-mobile-web-app-title" content="TAKA">
      <meta name="mobile-web-app-capable" content="yes">
      <meta name="apple-mobile-web-app-capable" content="yes">
      ${startupLinks}
      ${release ? `<meta name="taka-release" content="${release.sequence}:${release.revision}">
      <link rel="stylesheet" href="/live/release-notice.css">
      <script type="module" src="/live/release-notice.js"></script>` : ""}
      <script type="module" src="/live/install.js"></script></head>`,
  )
  .replace('    <script src="/live/toast-ui.js"></script>\n', "")
  .replace(earlyDemoScripts, "")
  .replace(/<template id="courier">[\s\S]*?<\/template>/, (match) => compactSvg(match))
  .replace(
    lateDemoScripts,
    `<script src="${boardCoreJs}"></script><!-- pwa-startup-slot --><script src="${boardRuntimeJs}"></script><script src="${boardAppJs}"></script>`,
  )
  .replace(
    '<!-- live-request-action -->',
    '<button id="new-request" type="button" class="icon-button" aria-label="依頼する" title="依頼する" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>',
  )
  .replace(
    '<dialog id="task-filter-sheet"',
    '<button id="bulk-select-toggle" type="button" class="bulk-select-toggle" aria-pressed="false" aria-label="タスクを複数選択"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><path d="M14 17l2 2 4-4"/></svg><span class="bulk-toggle-label">選択</span></button>\n            <dialog id="task-filter-sheet"',
  )
  .replace(
    /<small class="demo">デモ<\/small\s*>/,
    "<taka-install></taka-install>",
  )
  .replace(/<time>6月16日（月）<\/time>/g, "<time></time>")
  .replace(
    /<select aria-label="担当">[\s\S]*?<\/select>/,
    '<select aria-label="担当" disabled><option value="">すべての担当</option></select><select id="project-filter" aria-label="プロジェクト" disabled><option value="">全プロジェクト</option></select>',
  )
  .replace('<section id="page-todo">', '<section id="page-todo" data-todo-loading>')
  .replace(
    '<div class="sr-only" role="status" id="deck-status">',
    '<details id="work-inbox" hidden></details><details id="work-queue" hidden></details><div class="sr-only" role="status" id="deck-status">',
  )
  .replace('<div class="tabs" id="inbox"', todoCompact + '<div class="tabs" id="inbox"')
  .replace(
    '<div id="cards"></div>',
    `<div id="cards" data-todo-state="loading" aria-busy="true">${todoLoading}</div><div id="todo-load-status" class="sr-only" role="status" aria-atomic="true" data-message="${todoLoadingAnnouncement}">${todoLoadingAnnouncement}</div><template id="todo-loading-template">${todoLoading}</template>`,
  )
  .replace(
    "</main>",
    '<section id="page-create" aria-labelledby="create-heading" hidden><h1 id="create-heading" tabindex="-1">作成</h1><div id="create-editor" class="request-composer"></div></section></main>',
  )
  .replace(
    "</main>",
    '<div id="w02" role="region" aria-labelledby="w-title" hidden></div></main><div id="load-state" role="alert" hidden></div>',
  )
  .replace('<dialog id="w02"></dialog>', "")
  .replace("<body data-authenticated>", () => `<body data-authenticated>
${mobileSky}${displaySettings}${companionTemplates}<script src="${companionBundle}"></script>`)
  .replace(
    '<button\n            id="profile"',
    `<button id="ask-hayate" type="button" class="header-shortcut" aria-haspopup="dialog" data-companion-label="{name}に聞く" data-companion-title="{name}に聞く" aria-label="${defaultCompanion.name}に聞く" title="${defaultCompanion.name}に聞く"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.4 9a2.6 2.6 0 1 1 4.35 1.92c-1.03.9-1.75 1.1-1.75 2.58M12 16.75h.01"/></svg></button>
          <button
            id="profile"`,
  )
  .replace(
    '<img src="/brand/mascot.svg" alt="" />',
    '<img src="/brand/mascot.svg" width="728" height="832" data-companion-image="front" alt="" />',
  );

if (!board.includes('id="connect-agent"')) throw new Error("Missing agent guide button in board header");
if (!board.includes('id="ask-hayate"')) throw new Error("Missing ask-hayate button in board header");
await mkdir(".generated", { recursive: true });
if (impact) await writeFile(".generated/impact-bundles.json", JSON.stringify(impact));
await writeFile(".generated/board.html", board);
await writeFile(".generated/release.json", JSON.stringify(release));
await writeFile(
  ".generated/assets.json",
  JSON.stringify({
    accountBundle,
    preflightBundle,
    boardBaseCss,
    boardUiCss,
    companionBundle,
    boardCoreJs,
    boardRuntimeJs,
    boardAppJs,
    hayateJs,
  }),
);

// Keep the standalone landing page usable from docs/ without an app server.
await mkdir("public/site", { recursive: true });
for (const file of ["site.css", "site.js", "courier.svg"]) {
  await copyFile("../docs/site/" + file, "public/site/" + file);
}
const site = (await readTemplate("../docs/site/index.html"))
  .replace(/(<a\b[^>]*\bhref=")https:\/\/taka\.kyosuke\.dev\//g, "$1/")
  .replaceAll('"../../app/public/recordings/', '"/')
  .replaceAll('"../../app/public/', '"/')
  .replace('"site.css"', '"/site/site.css"')
  .replace('"site.js"', '"/site/site.js"')
  .replace('"./courier.svg"', '"/site/courier.svg"')
  .replace('"../mockups/index.html"', '"/demo/preview.html"')
  .replace(
    /<div class="news-list">[\s\S]*?<\/div>/,
    '<div class="news-list"><!-- public-news --></div>',
  );
await writeFile(".generated/site.html", site);

// The hosted console fetches authenticated pages. Keep the fixture in docs only.
const adminDir = "../docs/admin";
await mkdir("public/demo/admin", { recursive: true });
for (const file of ["admin.css", "admin.js"]) {
  await copyFile(adminDir + "/" + file, "public/demo/admin/" + file);
}
const admin = (await readTemplate(adminDir + "/index.html"))
  .replace(/(src|href)="([a-z]+\.(?:css|js))"/g, '$1="/demo/admin/$2"')
  .replaceAll("../../app/public/live/", "/live/")
  .replace("/demo/admin/data.js", "/live/admin.js")
  .replace(
    /<strong>デモモード[\s\S]*?<\/button>/,
    '<strong>運営管理</strong><p>管理操作は監査ログに記録されます。</p><a href="/app">ボードへ戻る</a>',
  )
  .replace(
    /<span class="avatar">KK[\s\S]*?<\/div>/,
    '<span class="avatar"></span><div></div>',
  )
  .replace("<body>", "<body data-hosted>");
await writeFile(".generated/admin.html", admin);

// Static imports let workerd serve the protected HTML without a writable filesystem.
await writeFile(
  ".generated/pages.json",
  JSON.stringify({ site, board, admin }),
);

// Bundle 2x retina email images (displayed at 98x112 and 86px width in verification-email.ts)
// to keep both Worker bundle size and inline email payloads compact.
const brand = "../assets/brand/";
const [mascotEmail, wordmarkEmail] = await Promise.all([
  sharp(brand + "mascot.png")
    .resize({ width: 196, height: 224, fit: "inside", withoutEnlargement: true })
    .png({ palette: true, quality: 100, compressionLevel: 9 })
    .toBuffer(),
  sharp(brand + "wordmark.png")
    .resize({ width: 172, fit: "inside", withoutEnlargement: true })
    .png({ palette: true, quality: 100, compressionLevel: 9 })
    .toBuffer(),
]);
await writeFile(
  ".generated/email-images.json",
  JSON.stringify({
    mascot: mascotEmail.toString("base64"),
    wordmark: wordmarkEmail.toString("base64"),
  }),
);
