import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createTaskMessageRenderer } from "../../src/ui/task-message.ts";

const messageViewSource = readFileSync("public/live/message-view.js", "utf8");
const boardTabSwipeSource = readFileSync("public/live/board-tab-swipe.js", "utf8");
const modelSource = readFileSync("public/live/model.js", "utf8");
const laterSource = readFileSync("public/live/later.js", "utf8");
const ambienceCss = readFileSync("public/live/ambience.css", "utf8");
const hayateCss = readFileSync("public/live/hayate.css", "utf8");
const settingsLandingCss = readFileSync("public/live/settings-landing.css", "utf8");
const settingsLandingJs = readFileSync("public/live/settings-landing.js", "utf8");
const mobileSkyCss = readFileSync("public/live/mobile-sky.css", "utf8");

function loadMessageViewSandbox() {
  const ctx: Record<string, unknown> = {
    URL,
    Map,
    Set,
    Promise,
    escapeHtml: (value: unknown) =>
      String(value ?? "").replace(
        /[&<>"']/g,
        (c) =>
          ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
            c
          ] ?? c,
      ),
  };
  // Browser loads message-view.js before app.js defines icon(), so top-level evaluation must not call icon().
  const api = runInNewContext(
    `${messageViewSource}
({ richMessagePattern, jikuFencePattern, escapePlainHtml, needsRichMessage, loadTaskMessageRenderer, withMessageLinkIcons, hydrateBoardTaskMessages })`,
    ctx,
  );
  ctx.icon = (d: string) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${d}"/></svg>`;
  return api;
}

test("message-view のプレーンテキスト高速経路は markdown-it の出力と完全一致し、不要なバンドル読込を避ける", async () => {
  const mv = loadMessageViewSandbox();

  const plainSamples = [
    "",
    "作業を完了しました。",
    "1行目\n2行目\n\n3行目",
    "CRLF\r\nテスト\r単独CR",
    "<script>alert('xss')</script> & \"quote\" > <",
    "タスク #42 の確認をお願いします（優先度: 高）",
    "a + b = c / 100% *emphasis* `code` ~~strike~~",
    "path/to/file.ts:123 で修正済み",
  ];
  const realRenderer = await createTaskMessageRenderer(plainSamples);
  for (const sample of plainSamples) {
    assert.equal(
      mv.needsRichMessage(sample),
      false,
      `Plain text should bypass rich renderer: ${JSON.stringify(sample)}`,
    );
    assert.equal(
      mv.escapePlainHtml(sample),
      realRenderer(sample),
      `Plain fast-path must match createTaskMessageRenderer for: ${JSON.stringify(sample)}`,
    );
  }

  // Plain values resolve without attempting to import /live/task-message.bundle.js.
  const fastRenderer = await mv.loadTaskMessageRenderer(plainSamples);
  assert.equal(fastRenderer, mv.escapePlainHtml);

  const richSamples = [
    "詳細はこちら https://example.com/docs",
    "ローカル http://localhost:3000/test",
    "[設計書](https://example.com/spec)",
    "```jiku\nchart: bar\n```",
    "~~~jiku\nchart: line\n~~~",
    "エスケープ \\*テスト\\*",
    "角括弧 \\[リンク\\]",
  ];
  for (const sample of richSamples) {
    assert.equal(
      mv.needsRichMessage(sample),
      true,
      `Rich syntax must trigger full renderer: ${JSON.stringify(sample)}`,
    );
  }
});

test("board-tab-swipe は横ドラッグ中だけ非パッシブ touchmove を登録し、終了時に必ず解除する", () => {
  type ListenerRecord = { type: string; listener: (event: unknown) => void; options?: unknown };
  const mainListeners: ListenerRecord[] = [];
  const docListeners: ListenerRecord[] = [];

  const link0 = { hash: "#tasks", getBoundingClientRect: () => ({ left: 0, width: 60 }), click() {} };
  const link1 = { hash: "#todo", getBoundingClientRect: () => ({ left: 60, width: 60 }), click() {} };
  const pageTodo = {
    id: "page-todo",
    hidden: false,
    inert: false,
    style: { translate: "", setProperty() {}, removeProperty() {} },
    contains: () => true,
    hasAttribute: () => false,
    setAttribute() {},
    removeAttribute() {},
  };
  const pageTasks = {
    id: "page-tasks",
    hidden: true,
    inert: false,
    style: { translate: "", setProperty() {}, removeProperty() {} },
    contains: () => false,
    hasAttribute: () => false,
    setAttribute() {},
    removeAttribute() {},
  };
  class FakeElement {
    closest() { return null; }
    matches() { return false; }
    parentElement = null;
    scrollWidth = 390;
    clientWidth = 390;
  }
  const touchTarget = new FakeElement();

  const main = {
    contains: (t: unknown) => t === touchTarget || t === main,
    querySelector: (sel: string) => (sel.includes("#page-todo") ? pageTodo : null),
    getBoundingClientRect: () => ({ left: 0, top: 56, bottom: 760, width: 390 }),
    addEventListener(type: string, listener: (e: unknown) => void, options?: unknown) {
      mainListeners.push({ type, listener, options });
    },
    removeEventListener(type: string, listener: (e: unknown) => void) {
      const idx = mainListeners.findIndex((r) => r.type === type && r.listener === listener);
      if (idx >= 0) mainListeners.splice(idx, 1);
    },
  };
  const nav = {
    querySelectorAll: () => [link0, link1],
    getBoundingClientRect: () => ({ left: 0, top: 760, bottom: 844, width: 390 }),
    style: { setProperty() {}, removeProperty() {} },
  };
  const header = {
    querySelector: () => nav,
    getBoundingClientRect: () => ({ bottom: 56 }),
  };

  const sandbox: Record<string, unknown> = {
    Element: FakeElement,
    matchMedia: (q: string) => ({
      matches: q.includes("max-width"),
      addEventListener() {},
    }),
    visualViewport: { scale: 1 },
    location: { hash: "#todo" },
    performance: { now: () => 1000 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    getSelection: () => ({ isCollapsed: true }),
    getComputedStyle: () => ({ overflowX: "visible" }),
    window: { addEventListener() {} },
    document: {
      hidden: false,
      activeElement: null,
      body: { classList: { contains: () => false } },
      documentElement: {
        clientWidth: 390,
        setAttribute() {},
        removeAttribute() {},
      },
      querySelector: (sel: string) =>
        sel === "main" ? main : sel === "body > header" ? header : null,
      getElementById: (id: string) => (id === "page-tasks" ? pageTasks : null),
      addEventListener(type: string, listener: (e: unknown) => void, options?: unknown) {
        docListeners.push({ type, listener, options });
      },
    },
  };

  const swipe = runInNewContext(
    `${boardTabSwipeSource}
installBoardTabSwipe({ activePage: () => "todo", resetPull() {}, prepare() {}, finish() {} })`,
    sandbox,
  );

  const touchmoveCount = () => mainListeners.filter((r) => r.type === "touchmove").length;
  const dispatchDoc = (type: string, event: Record<string, unknown>) => {
    for (const r of docListeners) {
      if (r.type === type) r.listener(event);
    }
  };

  // No non-passive touchmove listener is registered while idle.
  assert.equal(touchmoveCount(), 0);

  // Vertical scroll never attaches touchmove.
  dispatchDoc("pointerdown", { isPrimary: true, pointerType: "touch", pointerId: 1, clientX: 200, clientY: 300, target: touchTarget, timeStamp: 10 });
  dispatchDoc("pointermove", { pointerId: 1, clientX: 201, clientY: 320, timeStamp: 20 });
  assert.equal(touchmoveCount(), 0);
  dispatchDoc("pointerup", { type: "pointerup", pointerId: 1, clientX: 201, clientY: 320, timeStamp: 30 });
  assert.equal(touchmoveCount(), 0);

  // Horizontal swipe attaches non-passive touchmove on drag start and detaches on release/reset.
  dispatchDoc("pointerdown", { isPrimary: true, pointerType: "touch", pointerId: 2, clientX: 200, clientY: 300, target: touchTarget, timeStamp: 100 });
  assert.equal(touchmoveCount(), 0);
  dispatchDoc("pointermove", { pointerId: 2, clientX: 220, clientY: 300, timeStamp: 110 });
  assert.equal(touchmoveCount(), 1);
  const attached = mainListeners.find((r) => r.type === "touchmove");
  assert.equal((attached?.options as { passive?: boolean } | undefined)?.passive, false);

  // Active touchmove cancels native fling for single-touch drag.
  let prevented = false;
  attached!.listener({ touches: [{}], cancelable: true, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);

  // Pointer release detaches touchmove immediately.
  dispatchDoc("pointerup", { type: "pointerup", pointerId: 2, clientX: 220, clientY: 300, timeStamp: 120 });
  assert.equal(touchmoveCount(), 0);

  // Reset also guarantees cleanup if a drag is interrupted externally.
  dispatchDoc("pointerdown", { isPrimary: true, pointerType: "touch", pointerId: 3, clientX: 200, clientY: 300, target: touchTarget, timeStamp: 200 });
  dispatchDoc("pointermove", { pointerId: 3, clientX: 230, clientY: 300, timeStamp: 210 });
  assert.equal(touchmoveCount(), 1);
  swipe.reset();
  assert.equal(touchmoveCount(), 0);
});

test("model.js の stripVolatileAgentMeta は巡回時刻だけを除き接続状態の変化を保持する", () => {
  const start = modelSource.indexOf("function stripVolatileAgentMeta(");
  const end = modelSource.indexOf("function detailSignature(", start);
  assert.ok(start > 0 && end > start);
  const strip = runInNewContext(`${modelSource.slice(start, end)}\nstripVolatileAgentMeta`);

  const before = [
    {
      id: "agent-1",
      name: "Codex",
      connected: true,
      recentlyActive: true,
      lastPatrolAt: "2026-01-01T00:00:00.000Z",
      lastUsedAt: "2026-01-01T00:00:00.000Z",
      oauthUsedAt: "2026-01-01T00:00:00.000Z",
      lastSeenAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  const patrolOnly = [
    {
      ...before[0],
      lastPatrolAt: "2026-01-01T00:05:00.000Z",
      lastUsedAt: "2026-01-01T00:05:00.000Z",
      oauthUsedAt: "2026-01-01T00:05:00.000Z",
      lastSeenAt: "2026-01-01T00:05:00.000Z",
    },
  ];
  const statusChanged = [
    {
      ...patrolOnly[0],
      recentlyActive: false,
    },
  ];

  assert.equal(JSON.stringify(strip(before)), JSON.stringify(strip(patrolOnly)));
  assert.notEqual(JSON.stringify(strip(before)), JSON.stringify(strip(statusChanged)));
});

test("model.js の fetchBoardResponse は If-None-Match と 304 Not Modified を正しく処理する", async () => {
  const start = modelSource.indexOf("async function fetchBoardResponse(");
  const end = modelSource.indexOf("function options(", start);
  assert.ok(start > 0 && end > start);
  const fnSource = modelSource.slice(start, end);

  const calls: Array<{ headers: Record<string, string> }> = [];
  let nextResponse: { status: number; ok: boolean; etag?: string; body?: unknown; jsonCalled?: boolean };

  const harness = runInNewContext(
    `let lastBoardEtag = "", data = null;
${fnSource}
({
  call: (useEtag) => fetchBoardResponse(new AbortController(), useEtag),
  setData: (d) => { data = d; },
  getEtag: () => lastBoardEtag,
})`,
    {
      AbortController,
      AbortSignal,
      Error,
      location: { replace() {} },
      fetch: async (_url: string, init: { headers: Record<string, string> }) => {
        calls.push({ headers: init.headers });
        const cur = nextResponse;
        return {
          status: cur.status,
          ok: cur.ok,
          headers: {
            get: (name: string) => (name.toLowerCase() === "etag" ? cur.etag ?? null : null),
          },
          json: async () => {
            cur.jsonCalled = true;
            return cur.body;
          },
        };
      },
    },
  );

  // 1. Initial load: no If-None-Match sent; stores ETag from 200 response.
  nextResponse = { status: 200, ok: true, etag: 'W/"abc"', body: { boardId: "b1", tasks: [] } };
  const first = await harness.call(true);
  assert.equal(first.notModified, false);
  assert.equal(calls[0].headers["If-None-Match"], undefined);
  assert.equal(harness.getEtag(), 'W/"abc"');
  harness.setData(first.snapshot);

  // 2. Subsequent poll: sends If-None-Match; 304 skips response.json().
  nextResponse = { status: 304, ok: false, etag: 'W/"abc"' };
  let second: { notModified: boolean };
  try {
    second = await harness.call(true);
  } catch (error) {
    assert.fail(`304 Not Modified must resolve without calling json(): ${String(error)}`);
  }
  assert.equal(second.notModified, true);
  assert.equal(calls[1].headers["If-None-Match"], 'W/"abc"');
  assert.equal(nextResponse.jsonCalled, undefined);

  // 3. Forced sync (useEtag = false): omits If-None-Match to force full snapshot.
  nextResponse = { status: 200, ok: true, etag: 'W/"def"', body: { boardId: "b1", tasks: [{ id: "t1" }] } };
  const third = await harness.call(false);
  assert.equal(third.notModified, false);
  assert.equal(calls[2].headers["If-None-Match"], undefined);
  assert.equal(harness.getEtag(), 'W/"def"');
});

test("later.js の laterReturnTime はモジュールスコープの Intl.DateTimeFormat で今日・明日・日付を整形する", () => {
  const start = laterSource.indexOf("const laterDateFmt");
  const end = laterSource.indexOf("function showLater(", start);
  assert.ok(start > 0 && end > start);
  const laterReturnTime = runInNewContext(
    `${laterSource.slice(start, end)}\nlaterReturnTime`,
    { Intl, Date },
  );
  const now = Date.now();
  const in30m = laterReturnTime(now + 30 * 60_000);
  assert.match(in30m.label, /^(今日|明日) \d{2}:\d{2}$/);
  const in5d = laterReturnTime(now + 5 * 86_400_000);
  assert.match(in5d.label, /^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/);
});

test("CSS の描画最適化（GPU translate3d・非継承 @property・非レイアウトキーフレーム）が維持されている", () => {
  assert.match(ambienceCss, /@keyframes snowfall \{ to \{ transform:translate3d\(0,132px,0\); \} \}/);
  assert.match(ambienceCss, /@keyframes rainfall \{ to \{ transform:translate3d\(0,270px,0\); \} \}/);
  assert.doesNotMatch(ambienceCss, /@keyframes (snowfall|rainfall)[^}]*(background-position|mask-position)/);
  assert.match(ambienceCss, /inset:-270px 0 0 0/);
  assert.match(ambienceCss, /inset:-132px 0 0 0/);
  assert.match(ambienceCss, /body:has\(dialog:is\(\.hayate-ask,\.image-editor\)\[open\]\) > #mobile-sky \.precipitation \{ animation-play-state:paused; \}/);
  assert.match(hayateCss, /\.ask-weather \{[^}]*overflow:hidden;/);
  assert.match(settingsLandingCss, /@property --settings-scroll \{ syntax: "<length>"; initial-value: 0px; inherits: false; \}/);
  assert.match(settingsLandingJs, /content\.querySelector\("\.settings-panel"\)/);
  assert.doesNotMatch(mobileSkyCss, /@keyframes sky-sunrise[^}]*margin-top/);
});

test("model.js の fetchBoardResponse は先行取得（preflight）の応答を再利用して二重 fetch を防ぐ", async () => {
  const start = modelSource.indexOf("async function fetchBoardResponse(");
  const end = modelSource.indexOf("function options(", start);
  assert.ok(start > 0 && end > start);
  const fnSource = modelSource.slice(start, end);

  const calls: Array<{ headers: Record<string, string> }> = [];
  const harness = runInNewContext(
    `let lastBoardEtag = "", data = null;
${fnSource}
({
  call: (useEtag, preflight) => fetchBoardResponse(new AbortController(), useEtag, preflight),
  setData: (d) => { data = d; },
  getEtag: () => lastBoardEtag,
})`,
    {
      AbortController,
      AbortSignal,
      Error,
      location: { replace() {} },
      fetch: async (_url: string, init: { headers: Record<string, string> }) => {
        calls.push({ headers: init.headers });
        return {
          status: 304,
          ok: false,
          headers: { get: (name: string) => (name.toLowerCase() === "etag" ? 'W/"pf-1"' : null) },
          json: async () => {
            throw Error("304 must not read json");
          },
        };
      },
    },
  );

  const controller = new AbortController();
  const preflight = {
    controller,
    promise: Promise.resolve({
      status: 200,
      ok: true,
      headers: { get: (name: string) => (name.toLowerCase() === "etag" ? 'W/"pf-1"' : null) },
      json: async () => ({ boardId: "b1", tasks: [{ id: "t1" }] }),
    }),
  };

  const first = await harness.call(false, preflight);
  assert.equal(calls.length, 0, "Preflight response must be reused without issuing a second fetch");
  assert.equal(first.notModified, false);
  assert.equal(first.snapshot.boardId, "b1");
  assert.equal(harness.getEtag(), 'W/"pf-1"');

  // Subsequent conditional poll uses the ETag stored from the preflight response.
  harness.setData(first.snapshot);
  const second = await harness.call(true, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["If-None-Match"], 'W/"pf-1"');
  assert.equal(second.notModified, true);

  // fetchSnapshot consumes window.__takaBoardPreflight once and clears it before retries.
  assert.match(modelSource, /if \(preflight\) delete window\.__takaBoardPreflight;/);
  assert.match(modelSource, /fetchBoardResponse\(controller,\s*!force,\s*preflight\)/);
});

test("assets.headers と next.config.ts の静的アセット Cache-Control ポリシーが整合し public/_headers を露出しない", () => {
  const headersSource = readFileSync("assets.headers", "utf8");
  const nextConfigSource = readFileSync("next.config.ts", "utf8");
  assert.throws(
    () => readFileSync("public/_headers", "utf8"),
    /ENOENT/,
    "assets.headers must stay outside public/ so Pulumi assets upload never serves /_headers",
  );

  // Immutable content-hashed bundles override /live/* cleanly with `! Cache-Control`.
  assert.match(
    headersSource,
    /\/live\/\*\n\s+Cache-Control: public, max-age=3600, stale-while-revalidate=86400/,
  );
  assert.match(
    headersSource,
    /\/live\/bundles\/\*\n\s+! Cache-Control\n\s+Cache-Control: public, max-age=31536000, immutable/,
  );
  assert.match(
    headersSource,
    /\/brand\/\*\n\s+Cache-Control: public, max-age=86400, stale-while-revalidate=604800/,
  );
  assert.match(
    headersSource,
    /\/brand\/\*\.webmanifest\n\s+! Cache-Control\n\s+Cache-Control: public, max-age=3600/,
  );
  assert.match(
    headersSource,
    /\/push-sw\.js\n\s+Cache-Control: no-cache, must-revalidate/,
  );

  // next.config.ts mirrors the immutable bundle and non-cached service worker rules for local/E2E parity.
  assert.match(
    nextConfigSource,
    /source:\s*"\/live\/bundles\/:path\*"[\s\S]*?value:\s*"public, max-age=31536000, immutable"/,
  );
  assert.match(
    nextConfigSource,
    /source:\s*"\/push-sw\.js"[\s\S]*?value:\s*"no-cache, must-revalidate"/,
  );
});

test("assets.mjs・app/route.ts・launch-images.mjs のバンドル構成と画像最適化が維持されている", () => {
  const assetsScript = readFileSync("scripts/assets.mjs", "utf8");
  const appRouteSource = readFileSync("src/app/app/route.ts", "utf8");
  const launchScript = readFileSync("scripts/launch-images.mjs", "utf8");

  // External CSP-compliant preflight script sits first in <head>.
  assert.match(assetsScript, /emitBundle\("preflight",\s*"bundle\.js",\s*preflightSource\)/);
  assert.match(assetsScript, /\.replace\("<head>",\s*`<head><script src="\$\{preflightBundle\}"><\/script>`\)/);
  // Lazy account/plan bundle is content-hashed and rewritten inside board-core so deploys bust /live/* cache.
  assert.match(assetsScript, /emitBundle\(\s*"account",\s*"bundle\.js"/);
  assert.match(assetsScript, /replaceAll\(\s*'"\/live\/account\.bundle\.js"',\s*JSON\.stringify\(accountBundle\)/);
  assert.match(assetsScript, /accountBundle,/);

  // Cascade order: board-base CSS -> inline filters.css -> board-ui CSS.
  assert.match(assetsScript, /\.replace\(baseCssBlock,\s*`<link rel="stylesheet" href="\$\{boardBaseCss\}">`\)/);
  assert.match(assetsScript, /\.replace\(filterSheet,\s*\(\)\s*=>\s*`<style data-task-filters>\$\{filterCss\}<\/style>`\)/);
  assert.match(assetsScript, /\.replace\(uiCssBlock,\s*`<link rel="stylesheet" href="\$\{boardUiCss\}">`\)/);

  // The entry point must track the code it calls, even with an older /demo/app.js in cache.
  assert.match(assetsScript, /bundleFiles\("board-app",\s*"bundle\.js",\s*\["public\/demo\/app\.js"\]/);
  // Deferred Hayate bundle and PWA startup injection slot between board-core and board-runtime.
  assert.match(assetsScript, /<script src="\$\{hayateJs\}" defer><\/script>/);
  assert.match(
    assetsScript,
    /<script src="\$\{boardCoreJs\}"><\/script><!-- pwa-startup-slot --><script src="\$\{boardRuntimeJs\}"><\/script><script src="\$\{boardAppJs\}"><\/script>/,
  );
  assert.match(appRouteSource, /"<!-- pwa-startup-slot -->",\s*'<script src="\/live\/pwa-startup\.js"><\/script>'/);
  assert.match(appRouteSource, /href="\$\{assets\.companionBundle\}" as="script"/);

  // Email images are resized to 2x display dimensions and palette-compressed; launch images stay lossless.
  assert.match(assetsScript, /resize\(\{\s*width:\s*196,\s*height:\s*224/);
  assert.match(assetsScript, /resize\(\{\s*width:\s*172,/);
  assert.match(launchScript, /compressionLevel:\s*9,\s*adaptiveFiltering:\s*true/);
  assert.doesNotMatch(launchScript, /palette:\s*true/);
  assert.match(launchScript, /saved === cacheKey && await allExist\(expectedOutputs\)/);

  // Preflight can resolve before deferred hayate.bundle.js runs; renderTodo must guard hayateReaction
  // and hayate.js re-runs renderTodo once loaded so compact Todo mood stays accurate.
  const demoAppSource = readFileSync("../docs/mockups/app.js", "utf8");
  const hayateSource = readFileSync("public/live/hayate.js", "utf8");
  assert.match(demoAppSource, /typeof hayateReaction === "function"/);
  assert.match(hayateSource, /liveBoard\?\.isReady\(\) && typeof renderTodo === "function"/);
});


test("遅延したチャット初期化は着地中のカードを置換せず、通常の再描画は維持する", () => {
  const source = readFileSync("public/live/hayate.js", "utf8");
  const init = source.slice(source.indexOf('if (typeof document !== "undefined") {\n  const existingAsk'),
    source.indexOf("\nfunction hayateReaction("));
  for (const masked of [true, false]) {
    let renders = 0;
    runInNewContext(init, {
      window: { takaCompanion: { current: { name: "アカネ" } } },
      liveBoard: { isReady: () => true },
      renderTodo: () => renders++,
      document: {
        querySelector(selector: string) {
          if (selector === "#ask-hayate") return { setAttribute() {} };
          if (selector === "nav .home-icon") return { dataset: {}, insertAdjacentHTML() {} };
          if (selector === ".todo-perched-bird.pwa-startup-target" && masked) return {};
          return null;
        },
      },
    });
    assert.equal(renders, masked ? 0 : 1);
  }
});
