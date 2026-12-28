import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { IOS_SAFARI_E2E_SPECS } from "../../playwright.ios-suite.ts";
import { installMode } from "../../public/live/install.js";

type FakeElement = {
  tagName: string;
  className: string;
  id: string;
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  value: string;
  textContent: string;
  innerHTML: string;
  src: string;
  dataset: Record<string, string>;
  isConnected: boolean;
  style: {
    props: Map<string, string>;
    setProperty: (name: string, val: string) => void;
    getPropertyValue: (name: string) => string;
  };
  children: FakeElement[];
  setAttribute: (name: string, val: string) => void;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  removeAttribute: (name: string) => void;
  toggleAttribute: (name: string, force?: boolean) => boolean;
  append: (...nodes: FakeElement[]) => void;
  before: (...nodes: FakeElement[]) => void;
  focus: () => void;
  scrollIntoView: () => void;
  addEventListener: (type: string, fn: (event: unknown) => void) => void;
  dispatchEvent: (event: { type: string }) => void;
  querySelectorAll: (selector: string) => FakeElement[];
  querySelector: (selector: string) => FakeElement | null;
};

function makeElement(tag = "div"): FakeElement {
  const attrs = new Map<string, string>();
  const children: FakeElement[] = [];
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    className: "",
    id: "",
    hidden: false,
    disabled: false,
    checked: false,
    value: "",
    textContent: "",
    innerHTML: "",
    src: "",
    dataset: {},
    isConnected: true,
    style: {
      props: new Map<string, string>(),
      setProperty(name: string, val: string) {
        this.props.set(name, val);
      },
      getPropertyValue(name: string) {
        return this.props.get(name) ?? "";
      },
    },
    children,
    setAttribute(name: string, val: string) {
      attrs.set(name, String(val));
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
    hasAttribute(name: string) {
      return attrs.has(name);
    },
    removeAttribute(name: string) {
      attrs.delete(name);
    },
    toggleAttribute(name: string, force?: boolean) {
      const next = force === undefined ? !attrs.has(name) : Boolean(force);
      if (next) attrs.set(name, "");
      else attrs.delete(name);
      return next;
    },
    append(...nodes: FakeElement[]) {
      children.push(...nodes);
    },
    before(...nodes: FakeElement[]) {
      children.unshift(...nodes);
    },
    focus() {},
    scrollIntoView() {},
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatchEvent(event: { type: string }) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
    },
    querySelectorAll(_selector: string) {
      return [];
    },
    querySelector(_selector: string) {
      return null;
    },
  };
  return el;
}

async function runPushSetup({
  userAgent,
  platform = "",
  maxTouchPoints = 0,
  standalone = false,
  displayModeStandalone = false,
  isSecureContext = true,
  hasPushApis = true,
}: {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  displayModeStandalone?: boolean;
  isSecureContext?: boolean;
  hasPushApis?: boolean;
}) {
  const master = makeElement("button");
  const toggle = makeElement("button");
  const testBtn = makeElement("button");
  const note = makeElement("p");
  const badge = makeElement("small");
  const heading = makeElement("h3");
  const section = makeElement("section");
  section.querySelectorAll = (selector: string) => (selector === "button" ? [master, toggle, testBtn] : []);
  section.querySelector = (selector: string) => {
    if (selector === "[role=status]") return note;
    if (selector === "h3 small") return badge;
    if (selector === "h3") return heading;
    return null;
  };
  const shortcut = makeElement("button");
  let createdCount = 0;
  let apiCalls = 0;

  const panel = makeElement("div");
  panel.querySelector = () => makeElement("div");

  const navigatorObj: Record<string, unknown> = {
    userAgent,
    platform,
    maxTouchPoints,
    standalone,
  };
  if (hasPushApis) {
    navigatorObj.serviceWorker = {
      getRegistration: async () => null,
    };
  }

  const sandbox: Record<string, unknown> = {
    navigator: navigatorObj,
    isSecureContext,
    matchMedia: (query: string) => ({
      matches: query.includes("standalone") ? displayModeStandalone : false,
    }),
    document: {
      createElement: (tag: string) => {
        createdCount++;
        return tag === "section" ? section : shortcut;
      },
      activeElement: null,
      body: makeElement("body"),
    },
    liveBoard: {
      api: async () => {
        apiCalls++;
        return { publicKey: "" };
      },
    },
    setTimeout,
    clearTimeout,
    Uint8Array,
    atob,
  };
  sandbox.window = sandbox;
  if (hasPushApis) {
    sandbox.PushManager = function PushManager() {};
    sandbox.Notification = { permission: "default" };
  }

  const source = readFileSync("public/live/push.js", "utf8");
  runInNewContext(`${source}\nthis.__setupPush = setupPush;`, sandbox);
  await (sandbox.__setupPush as (p: unknown, title: string) => Promise<void>)(panel, "<span>プッシュ通知</span>");
  assert.ok(createdCount >= 2);
  return {
    label: badge.textContent,
    note: note.textContent,
    toggleHidden: toggle.hidden,
    apiCalls,
  };
}

test("push.js は iPhone・iPadOS（MacIntel+タッチ）の通常Safariでホーム画面追加を案内し、standalone PWA と macOS Desktop は通過させる", async () => {
  const iphoneTab = await runPushSetup({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1",
    platform: "iPhone",
    maxTouchPoints: 5,
    standalone: false,
  });
  assert.equal(iphoneTab.label, "追加が必要");
  assert.match(iphoneTab.note, /ホーム画面に追加/);
  assert.equal(iphoneTab.toggleHidden, true);
  assert.equal(iphoneTab.apiCalls, 0);

  // iPadOS Safari identifies as MacIntel desktop UA with maxTouchPoints > 1.
  const ipadDesktopUa = await runPushSetup({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.5 Safari/605.1.15",
    platform: "MacIntel",
    maxTouchPoints: 5,
    standalone: false,
  });
  assert.equal(ipadDesktopUa.label, "追加が必要");
  assert.equal(ipadDesktopUa.apiCalls, 0);

  // Real macOS Desktop Safari (MacIntel with 0 touch points) must NOT be gated as iOS.
  const macosDesktop = await runPushSetup({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.5 Safari/605.1.15",
    platform: "MacIntel",
    maxTouchPoints: 0,
    standalone: false,
  });
  assert.notEqual(macosDesktop.label, "追加が必要");
  assert.equal(macosDesktop.apiCalls, 1);

  // iOS Home Screen PWA via navigator.standalone === true proceeds past the iOS gate.
  const iosPwaNavigator = await runPushSetup({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    platform: "iPhone",
    maxTouchPoints: 5,
    standalone: true,
  });
  assert.notEqual(iosPwaNavigator.label, "追加が必要");
  assert.equal(iosPwaNavigator.apiCalls, 1);

  // iOS Home Screen PWA via display-mode: standalone media query also proceeds.
  const iosPwaMedia = await runPushSetup({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    platform: "iPhone",
    maxTouchPoints: 5,
    standalone: false,
    displayModeStandalone: true,
  });
  assert.notEqual(iosPwaMedia.label, "追加が必要");
  assert.equal(iosPwaMedia.apiCalls, 1);

  // Insecure context or missing Push APIs report 非対応 cleanly.
  const unsupported = await runPushSetup({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    standalone: true,
    hasPushApis: false,
  });
  assert.equal(unsupported.label, "非対応");
  assert.equal(unsupported.apiCalls, 0);
});

test("install.js は iOS サードパーティブラウザ・アプリ内 WebView・standalone PWA を正しく除外し iPhone Safari のみ案内する", () => {
  assert.equal(
    installMode("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1", false),
    "safari",
  );
  for (const excluded of [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 CriOS/136.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 FxiOS/136.0 Mobile/15E148 Safari/605.1.15",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/15.0 EdgiOS/136.0 Mobile/15E148 Safari/605.1.15",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1 Line/15.0",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1 Instagram",
  ]) {
    assert.equal(installMode(excluded, false), null, excluded);
  }

  // Runtime setup() must immediately bail out when navigator.standalone is true (installed iOS PWA).
  const installSource = readFileSync("public/live/install.js", "utf8").replace(/^export\s+/gm, "");
  let definedCustomElement = false;
  const body = makeElement("body");
  const makeSandbox = (standalone: boolean) => {
    definedCustomElement = false;
    const sb: Record<string, unknown> = {
      navigator: {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1",
        standalone,
      },
      isSecureContext: true,
      matchMedia: (q: string) => ({
        matches: q.includes("max-width: 800px"),
        addEventListener() {},
      }),
      sessionStorage: { getItem: () => null, setItem() {} },
      document: {
        body,
        addEventListener() {},
        createElement: () => makeElement("dialog"),
        querySelector: () => null,
      },
      customElements: {
        define: () => {
          definedCustomElement = true;
        },
      },
      HTMLElement: class {},
      addEventListener() {},
    };
    sb.window = sb;
    return sb;
  };
  runInNewContext(installSource, makeSandbox(true));
  assert.equal(definedCustomElement, false);
  runInNewContext(installSource, makeSandbox(false));
  assert.equal(definedCustomElement, true);
});

test("release-notice.js は iOS の navigator.standalone === true を認識して更新ボタン文言をアプリ向けへ切り替える", () => {
  const source = readFileSync("public/live/release-notice.js", "utf8").replace(/^export\s+/gm, "");

  const runWithStandalone = (standalone: boolean) => {
    const reloadBtn = makeElement("button");
    const deferBtn = makeElement("button");
    const notice = makeElement("section");
    notice.querySelector = (sel: string) => {
      if (sel === "[data-release-reload]") return reloadBtn;
      if (sel === "[data-release-defer]") return deferBtn;
      return null;
    };
    const status = makeElement("p");
    const list = makeElement("div");
    const menu = makeElement("dialog");
    menu.querySelector = () => list;
    const profile = makeElement("button");
    const body = makeElement("body");
    body.setAttribute("data-authenticated", "");

    const sb: Record<string, unknown> = {
      navigator: { standalone, onLine: false },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      document: {
        hidden: true,
        body,
        addEventListener() {},
        createElement: (tag: string) => (tag === "section" ? notice : status),
        querySelector: (sel: string) => {
          if (sel === 'meta[name="taka-release"]') return { content: "10:0123456789abcdef" };
          if (sel === "#profile") return profile;
          if (sel === "#settings-menu") return menu;
          return null;
        },
      },
      location: { reload() {} },
      setTimeout,
      clearTimeout,
      addEventListener() {},
    };
    sb.window = sb;
    runInNewContext(source, sb);
    return reloadBtn.textContent;
  };

  assert.equal(runWithStandalone(false), "更新する");
  assert.equal(runWithStandalone(true), "アプリを更新");
});

test("ambience.js・hayate.js・hayate-live.js は iOS Safari 固有のPWA案内・仮想キーボードピンチ保護・webkitAudioContext復帰を保持する", () => {
  const ambience = readFileSync("public/live/ambience.js", "utf8");
  assert.match(ambience, /navigator\.platform === "MacIntel" && navigator\.maxTouchPoints > 1/);
  assert.match(ambience, /navigator\.standalone \|\| matchMedia\("\(display-mode: standalone\)"\)\.matches/);
  assert.match(ambience, /Safariでも同じ設定を保存し、共有メニューからホーム画面に追加し直してください。/);
  assert.match(ambience, /保存後、Safariの共有から「ホーム画面に追加」を選びます。追加済みなら再追加してください。/);
  assert.match(ambience, /haptics\.disabled = !navigator\.vibrate;/);

  const hayate = readFileSync("public/live/hayate.js", "utf8");
  assert.match(hayate, /if \(scale > 1\.02\) return;/);
  assert.match(hayate, /dialog\.style\.setProperty\("--ask-height", height\+"px"\)/);
  assert.match(hayate, /dialog\.style\.setProperty\("--ask-top", offsetTop\+"px"\)/);
  assert.match(hayate, /window\.visualViewport\.addEventListener\("resize", scheduleFitViewport\)/);
  assert.match(hayate, /window\.visualViewport\.addEventListener\("scroll", scheduleFitViewport\)/);

  const hayateLive = readFileSync("public/live/hayate-live.js", "utf8");
  assert.match(hayateLive, /window\.AudioContext \|\| window\.webkitAudioContext/);
  const outputResumeMatches = hayateLive.match(/if \(outputCtx\.state === "suspended"\) void outputCtx\.resume\?\.\(\);/g) ?? [];
  assert.ok(outputResumeMatches.length >= 2, "Both playAudioChunk and startMicCapture must resume suspended outputCtx");
  assert.match(hayateLive, /if \(inputCtx\.state === "suspended"\) void inputCtx\.resume\?\.\(\);/);
});

test("playwright.ios-suite.ts の SSOT 定義は重複・欠損・Chromium 専用 CDP 依存を含まず、PWA/Safe Area メタを維持する", () => {
  assert.ok(IOS_SAFARI_E2E_SPECS.length >= 10, "iOS WebKit suite should cover core mobile specs");
  const seen = new Set<string>();
  for (const spec of IOS_SAFARI_E2E_SPECS) {
    assert.match(spec, /^tests\/[a-z0-9-]+\.spec\.ts$/, spec);
    assert.equal(seen.has(spec), false, `duplicate spec ${spec}`);
    seen.add(spec);
    assert.equal(existsSync(spec), true, `missing spec ${spec}`);
    const content = readFileSync(spec, "utf8");
    assert.doesNotMatch(content, /\bnewCDPSession\b/, `Chromium-only CDP found in ${spec}`);
    assert.doesNotMatch(content, /\blaunchPersistentContext\b/, `Chromium-only persistent context in ${spec}`);
  }
  assert.equal(seen.has("tests/ios-safari.spec.ts"), true);
  assert.equal(seen.has("tests/viewport-zoom-lock.spec.ts"), true);
  assert.equal(seen.has("tests/install.spec.ts"), true);
  assert.equal(seen.has("tests/workflow-voice.spec.ts"), true);

  const manifest = JSON.parse(readFileSync("public/taka.webmanifest", "utf8")) as { display?: string };
  assert.equal(manifest.display, "standalone");
  const indexHtml = readFileSync("../docs/mockups/index.html", "utf8");
  assert.match(indexHtml, /viewport-fit=cover/);
  const assetsMjs = readFileSync("scripts/assets.mjs", "utf8");
  assert.match(assetsMjs, /apple-mobile-web-app-capable/);
  assert.match(assetsMjs, /apple-mobile-web-app-title/);
  const boardCss = readFileSync("public/live/board.css", "utf8");
  assert.match(boardCss, /\.attachment-choose\s*\{\s*position:\s*relative;\s*overflow:\s*hidden;\s*\}/);
  assert.match(boardCss, /\.agent-icon-choose\s*\{\s*position:\s*relative;\s*overflow:\s*hidden;/);
});
