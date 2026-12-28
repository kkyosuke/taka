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
  assert.match(hayateLive, /if \(outputCtx && outputCtx\.state === "suspended"\) void outputCtx\.resume\?\.\(\);/);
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
  const settingsCss = readFileSync("../docs/mockups/settings.css", "utf8");
  assert.match(settingsCss, /\.project-picker,\s*\.project-upload-pick\s*\{\s*position:\s*relative;\s*overflow:\s*hidden;/);
  assert.match(settingsCss, /\.project-picker input,\s*\.project-upload-pick input\s*\{[^}]*max-width:\s*100%;\s*min-width:\s*0;/);
});

test("WebKit で破綻する @property inherits:false + inherit 継承と :has(body:not(...)) 無効化を排除し、revision-image のフォーカス奪取を防ぐ", () => {
  const mobileSkyCss = readFileSync("public/live/mobile-sky.css", "utf8");
  assert.match(mobileSkyCss, /@property --sky-index \{ syntax: "<number>"; initial-value: 2; inherits: true; \}/);
  assert.doesNotMatch(mobileSkyCss, /--sky-index:\s*inherit/);

  const boardCss = readFileSync("public/live/board.css", "utf8");
  assert.match(boardCss, /@property --mobile-nav-shift \{ syntax: "<length>"; initial-value: 0px; inherits: true; \}/);
  assert.match(boardCss, /@property --mobile-nav-bar-opacity \{ syntax: "<number>"; initial-value: 1; inherits: true; \}/);
  assert.match(boardCss, /@property --mobile-nav-arc-opacity \{ syntax: "<number>"; initial-value: 0; inherits: true; \}/);
  assert.doesNotMatch(boardCss, /--mobile-nav-(?:shift|bar-opacity|arc-opacity):\s*inherit/);

  const greetingCss = readFileSync("public/live/todo-greeting.css", "utf8");
  assert.match(greetingCss, /@property --swipe-distance \{ syntax: "<number>"; initial-value: 0; inherits: true; \}/);
  assert.match(greetingCss, /@property --tab-swipe-x \{ syntax: "<length>"; initial-value: 0px; inherits: true; \}/);
  assert.doesNotMatch(greetingCss, /--(?:swipe-distance|tab-swipe-x):\s*inherit/);

  const deckCss = readFileSync("../docs/mockups/deck.css", "utf8");
  assert.doesNotMatch(deckCss, /html:has\(body:not\(\.todo-keyboard-open\)/);
  assert.match(
    deckCss,
    /html:has\(> body\.todo-keyboard-open\):has\(#page-todo:not\(\[hidden\]\)\)\s*\{\s*scroll-padding-block-end:\s*auto;\s*\}/,
  );

  const revisionJs = readFileSync("public/live/revision-image.js", "utf8");
  assert.match(revisionJs, /if \(document\.activeElement === field\) return;/);
});

test("radio-mode.js は iOS Safari の累積 webkitSpeechRecognition 結果を重複・欠落させずに反映し2回目録音で追記する", () => {
  type RadioEl = {
    tagName: string;
    id: string;
    className: string;
    hidden: boolean;
    disabled: boolean;
    open: boolean;
    value: string;
    textContent: string;
    innerHTML: string;
    dataset: Record<string, string>;
    attrs: Map<string, string>;
    children: RadioEl[];
    onclick: (() => void) | null;
    oninput: (() => void) | null;
    onclose: (() => void) | null;
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | null;
    hasAttribute: (k: string) => boolean;
    removeAttribute: (k: string) => void;
    append: (...nodes: RadioEl[]) => void;
    replaceChildren: (...nodes: RadioEl[]) => void;
    remove: () => void;
    focus: () => void;
    showModal: () => void;
    close: () => void;
    addEventListener: () => void;
    querySelectorAll: (sel: string) => RadioEl[];
    querySelector: (sel: string) => RadioEl | null;
  };
  const mk = (tag = "div", cls = "", attr = ""): RadioEl => {
    const attrs = new Map<string, string>();
    if (attr) attrs.set(attr, "");
    const children: RadioEl[] = [];
    const matches = (el: RadioEl, sel: string): boolean => {
      if (sel.startsWith(".")) return el.className.split(/\s+/).includes(sel.slice(1));
      if (sel.startsWith("[") && sel.endsWith("]")) return el.attrs.has(sel.slice(1, -1));
      return el.tagName.toLowerCase() === sel.toLowerCase();
    };
    const walk = (root: RadioEl, sel: string, out: RadioEl[] = []): RadioEl[] => {
      for (const c of root.children) {
        if (matches(c, sel)) out.push(c);
        walk(c, sel, out);
      }
      return out;
    };
    const el: RadioEl = {
      tagName: tag.toUpperCase(),
      id: "",
      className: cls,
      hidden: false,
      disabled: false,
      open: false,
      value: "",
      textContent: "",
      innerHTML: "",
      dataset: {},
      attrs,
      children,
      onclick: null,
      oninput: null,
      onclose: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      append(...nodes) { children.push(...nodes); },
      replaceChildren(...nodes) { children.splice(0, children.length, ...nodes); },
      remove() {},
      focus() {},
      showModal() { el.open = true; },
      close() { el.open = false; el.onclose?.(); },
      addEventListener() {},
      querySelectorAll(sel) { return walk(el, sel); },
      querySelector(sel) { return walk(el, sel)[0] ?? null; },
    };
    return el;
  };

  const recs: Array<{
    lang: string;
    onresult: ((ev: unknown) => void) | null;
    onend: (() => void) | null;
    onerror: (() => void) | null;
    start: () => void;
    abort: () => void;
  }> = [];
  class FakeWebKitRecognition {
    lang = "";
    onresult: ((ev: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    start() {}
    abort() {}
    constructor() { recs.push(this); }
  }

  const makeRadioDialog = () => {
    const d = mk("dialog");
    const replyBox = mk("div", "radio-briefing__reply");
    const draftBox = mk("div", "radio-briefing__draft");
    draftBox.append(
      mk("div", "radio-briefing__decision"),
      mk("textarea"),
      mk("button", "", "data-radio-retry"),
      mk("button", "", "data-radio-send"),
    );
    replyBox.append(mk("button", "", "data-radio-dictate"), mk("span", "radio-briefing__reply-status"), draftBox);
    d.append(
      mk("h2"),
      mk("button", "radio-briefing__close"),
      mk("span", "radio-briefing__counter"),
      mk("span", "radio-briefing__speaker"),
      mk("strong", "radio-briefing__seg-title"),
      mk("p", "radio-briefing__caption"),
      mk("p", "radio-briefing__fallback"),
      mk("button", "", "data-radio-prev"),
      mk("button", "", "data-radio-play"),
      mk("button", "", "data-radio-next"),
      mk("button", "", "data-radio-rate"),
      replyBox,
    );
    return d;
  };

  const liveBoard = {
    overview: () => ({
      agents: [{ id: "a1", name: "Codex" }],
      tasks: [{
        id: "t1", title: "確認タスク", status: "waiting_for_input", latestKind: "question",
        latestEventId: "ev1", latestMessage: "公開してよいですか？", questionType: "text",
        assignedAgentId: "a1", version: 1, paused: false,
      }],
    }),
    snoozed: () => [],
    api: async () => ({}),
    syncAfterSave: async () => {},
  };

  const body = mk("body");
  body.setAttribute("data-authenticated", "true");
  const windowObj: Record<string, unknown> = {
    webkitSpeechRecognition: FakeWebKitRecognition,
    SpeechRecognition: undefined,
    speechSynthesis: { speak() {}, cancel() {} },
    takaBoard: liveBoard,
    addEventListener() {},
    removeEventListener() {},
  };
  const doc = {
    body,
    createElement: (tag: string) => (tag === "dialog" ? makeRadioDialog() : mk(tag)),
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  const sandbox = {
    window: windowObj,
    document: doc,
    liveBoard,
    setTimeout,
    clearTimeout,
    confirm: () => true,
  };
  runInNewContext(readFileSync("public/live/voice.js", "utf8"), sandbox);
  runInNewContext(readFileSync("public/live/radio-mode.js", "utf8"), sandbox);

  const radio = windowObj.takaRadioMode as { open: () => RadioEl };
  const dialog = radio.open();
  const dictateBtn = dialog.querySelector("[data-radio-dictate]")!;
  const draftInput = dialog.querySelector("textarea")!;

  const makeRes = (transcript: string, isFinal: boolean) => Object.assign([{ transcript }], { isFinal });

  // 1st dictation: iOS Safari fires multiple cumulative onresult events with overlapping prefixes.
  dictateBtn.onclick?.();
  assert.equal(recs.length, 1);
  recs[0].onresult?.({ resultIndex: 0, results: [makeRes("承認", false)] });
  assert.equal(draftInput.value, "承認");
  recs[0].onresult?.({ resultIndex: 0, results: [makeRes("承認", false), makeRes("承認します", true)] });
  assert.equal(draftInput.value, "承認します");
  recs[0].onend?.();

  // 2nd dictation: appends cleanly after the first dictated text without duplicating prefixes.
  dictateBtn.onclick?.();
  assert.equal(recs.length, 2);
  recs[1].onresult?.({ resultIndex: 0, results: [makeRes("公開", false), makeRes("公開お願いします", true)] });
  assert.equal(draftInput.value, "承認します 公開お願いします");
});

test("hayate-live.js は iOS Safari のユーザージェスチャ内に同期で webkitAudioContext を起動・resume し、24kHz 拒否時は既定レートへフォールバックして失敗時に解放する", async () => {
  const createdContexts: Array<{
    options: unknown;
    resumed: number;
    closed: number;
    startedSources: number;
    state: string;
  }> = [];
  const wsListeners = new Map<string, Array<(ev: unknown) => void>>();
  let resolveBoard!: (v: unknown) => void;
  let apiShouldFail = false;

  class FakeWebKitAudioContext {
    state = "suspended";
    currentTime = 0;
    destination = {};
    sampleRate = 48000;
    record: (typeof createdContexts)[number];
    constructor(options?: { sampleRate?: number }) {
      if (options?.sampleRate === 24000) {
        throw Object.assign(new Error("24kHz sampleRate unsupported on iOS route"), { name: "NotSupportedError" });
      }
      this.record = { options, resumed: 0, closed: 0, startedSources: 0, state: "suspended" };
      createdContexts.push(this.record);
    }
    resume() {
      this.record.resumed++;
      this.state = "running";
      this.record.state = "running";
      return Promise.resolve();
    }
    close() {
      this.record.closed++;
      return Promise.resolve();
    }
    createBuffer(_channels: number, length: number, sampleRate: number) {
      return {
        duration: length / sampleRate,
        copyToChannel() {},
      };
    }
    createBufferSource() {
      const rec = this.record;
      return {
        buffer: null,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() { rec.startedSources++; },
        stop() {},
      };
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
  }

  const dialog = {
    open: true,
    dataset: {} as Record<string, string>,
    classList: { toggle() {} },
    querySelector: (sel: string) => (sel === "form" ? { before() {}, hidden: false } : null),
    addEventListener() {},
    removeEventListener() {},
  };
  const leaf: Record<string, unknown> = {
    textContent: "",
    innerHTML: "",
    disabled: false,
    hidden: false,
    dataset: {} as Record<string, string>,
    onclick: null,
    setAttribute() {},
    addEventListener() {},
    focus() {},
    classList: { toggle() {} },
    replaceChildren() {},
    append() {},
    querySelectorAll: () => [],
  };
  leaf.querySelector = () => leaf;
  const makeNode = () => ({
    className: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    dataset: {} as Record<string, string>,
    setAttribute() {},
    append() {},
    replaceChildren() {},
    querySelector: () => leaf,
    querySelectorAll: () => [],
    addEventListener() {},
    classList: { toggle() {} },
  });

  const sandbox: Record<string, unknown> = {
    window: {
      AudioContext: undefined,
      webkitAudioContext: FakeWebKitAudioContext,
      addEventListener() {},
      removeEventListener() {},
      takaPulse() {},
    },
    document: {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
      createElement: () => makeNode(),
    },
    navigator: {
      mediaDevices: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
      },
    },
    location: { origin: "https://taka.example.test" },
    localStorage: { getItem: () => "1", setItem() {} },
    WebSocket: class {
      static OPEN = 1;
      readyState = 1;
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = wsListeners.get(type) ?? [];
        list.push(fn);
        wsListeners.set(type, list);
      }
      close() {}
      send() {}
    },
    liveBoard: {
      api: async () => {
        if (apiShouldFail) throw new Error("session denied");
        return { sessionId: "s1", maxDurationSec: 180, wsPath: "/live/ws", ticket: "tk-1" };
      },
    },
    atob: (b64: string) => Buffer.from(b64, "base64").toString("binary"),
    btoa: (bin: string) => Buffer.from(bin, "binary").toString("base64"),
    escapeHtml: (s: unknown) => String(s ?? ""),
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
  };

  runInNewContext(readFileSync("public/live/hayate-live.js", "utf8"), sandbox);
  const createController = sandbox.createHayateLiveController as (opts: Record<string, unknown>) => {
    open: (opts?: Record<string, unknown>) => void;
    stop: (opts?: Record<string, unknown>) => void;
  };
  const ctrl = createController({
    dialog,
    companion: { id: "hayate", name: "ハヤテ", voice: { label: "爽やか", preset: "zephyr" } },
    getBoard: () => new Promise((resolve) => { resolveBoard = resolve; }),
    onStateChange() {},
  });

  // 1. Must synchronously create fallback webkitAudioContext & resume BEFORE getBoard resolves!
  ctrl.open({ skipConfirm: true });
  assert.equal(createdContexts.length, 1, "outputCtx must be created synchronously in the tap handler before await");
  assert.equal(createdContexts[0].options, undefined, "must fall back to default sample rate when 24kHz is rejected");
  assert.equal(createdContexts[0].resumed, 1, "suspended outputCtx must be resumed synchronously inside user gesture");

  // 2. Complete session startup and deliver an audio chunk: playback must schedule on the unlocked context.
  resolveBoard({ boardId: "b1", hayateUsesLiveVoice: true });
  await new Promise((r) => setTimeout(r, 20));
  const pcmB64 = Buffer.from(new Int16Array([0, 1200, -1200, 0]).buffer).toString("base64");
  for (const fn of wsListeners.get("message") ?? []) {
    fn({ data: JSON.stringify({ type: "audio", data: pcmB64 }) });
  }
  assert.equal(createdContexts[0].startedSources, 1, "audio chunk must play through the fallback unlocked outputCtx");
  ctrl.stop({ silent: true });
  assert.equal(createdContexts[0].closed, 1, "stop must close unlocked outputCtx");

  // 3. When live/session fails after synchronous unlock, outputCtx must be closed cleanly (no leak).
  apiShouldFail = true;
  const ctrl2 = createController({
    dialog,
    companion: { id: "hayate", name: "ハヤテ", voice: { label: "爽やか", preset: "zephyr" } },
    getBoard: async () => ({ boardId: "b1", hayateUsesLiveVoice: true }),
    onStateChange() {},
  });
  const beforeFailCount = createdContexts.length;
  ctrl2.open({ skipConfirm: true });
  assert.equal(createdContexts.length, beforeFailCount + 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(createdContexts[beforeFailCount].closed, 1, "failed session must close pre-unlocked outputCtx");
});

