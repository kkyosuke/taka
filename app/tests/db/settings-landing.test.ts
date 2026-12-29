import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const settingsLandingJs = readFileSync("public/live/settings-landing.js", "utf8");
const settingsLandingCss = readFileSync("public/live/settings-landing.css", "utf8");

type AnimationCall = {
  target: "content" | "page";
  keyframes: Array<Record<string, unknown>>;
  options: Record<string, unknown>;
  canceled: boolean;
  onfinish: (() => void) | null;
};

function createSettingsLandingHarness(options: { phone?: boolean; reducedMotion?: boolean } = {}) {
  const docListeners: Array<{ type: string; listener: (event?: unknown) => void }> = [];
  const animations: AnimationCall[] = [];
  const bodyProps = new Map<string, string>();
  const bodyDataset: Record<string, string> = {};
  const pageClasses = new Set<string>();
  const appendedNodes: Array<{ dataset: Record<string, string>; style: { transform: string; setProperty(): void }; removed: boolean }> = [];
  let releaseAccountCalls = 0;

  const makeAnimate = (target: "content" | "page") => (
    keyframes: Array<Record<string, unknown>>,
    animOptions: Record<string, unknown>,
  ) => {
    const record: AnimationCall = {
      target,
      keyframes,
      options: animOptions,
      canceled: false,
      onfinish: null,
    };
    animations.push(record);
    return {
      get onfinish() {
        return record.onfinish;
      },
      set onfinish(fn: (() => void) | null) {
        record.onfinish = fn;
      },
      cancel() {
        record.canceled = true;
      },
    };
  };

  const panelStyle = new Map<string, string>();
  const panelEl = {
    style: {
      setProperty(name: string, value: string) {
        panelStyle.set(name, value);
      },
    },
  };
  const upEl = { hash: "#create", focused: false, focus() { this.focused = true; } };
  const content = {
    querySelector(selector: string) {
      if (selector === ".settings-scene") return {};
      if (selector === ".settings-panel") return panelEl;
      if (selector === ".settings-up") return upEl;
      return null;
    },
    contains: () => false,
    animate: makeAnimate("content"),
  };
  const page = {
    hidden: false,
    inert: false,
    scrollTop: 0,
    classList: {
      add(name: string) { pageClasses.add(name); },
      remove(name: string) { pageClasses.delete(name); },
      contains(name: string) { return pageClasses.has(name); },
    },
    animate: makeAnimate("page"),
  };
  const orb = {
    getBoundingClientRect: () => ({ left: 168, top: 760, width: 54, height: 54, bottom: 814, right: 222 }),
  };

  let nextFrame = 1;
  const windowObj: Record<string, unknown> = {
    addEventListener() {},
    takaCompanion: {
      clone: () => ({ outerHTML: "<svg></svg>" }),
    },
    takaTodoFlight: {
      takeOver: () => null,
      prepareProfile: () => null,
      follow: () => () => [{ opacity: 0 }, { opacity: 0 }, { opacity: 1 }],
      bridge: () => () => [0, 0, 54, 0],
      resumeLoading() {},
    },
  };

  const sandbox: Record<string, unknown> = {
    window: windowObj,
    document: {
      hidden: false,
      activeElement: null,
      body: {
        dataset: bodyDataset,
        style: {
          setProperty(name: string, value: string) { bodyProps.set(name, value); },
          removeProperty(name: string) { bodyProps.delete(name); },
        },
        append(node: (typeof appendedNodes)[number]) { appendedNodes.push(node); },
      },
      createElement: () => ({
        className: "",
        dataset: {} as Record<string, string>,
        style: { transform: "", setProperty() {} },
        removed: false,
        showPopover() {},
        setAttribute() {},
        append() {},
        remove() { this.removed = true; },
      }),
      querySelector(selector: string) {
        if (selector === "#settings-content") return content;
        if (selector === "#profile") return { focus() {} };
        if (selector === "#page-settings") return page;
        if (selector === "nav .home-icon .bird") return orb;
        return null;
      },
      addEventListener(type: string, listener: (event?: unknown) => void) {
        docListeners.push({ type, listener });
      },
    },
    phone: { matches: options.phone ?? true, addEventListener() {} },
    reducedMotion: { matches: options.reducedMotion ?? false, addEventListener() {} },
    preferences: {
      releaseAccount() { releaseAccountCalls++; },
    },
    location: { hash: "#display", replace() {} },
    history: { state: null, pushState() {}, replaceState() {}, back() {} },
    scrollY: 0,
    scrollTo() {},
    innerWidth: 390,
    innerHeight: 844,
    performance: { now: () => 1000 },
    requestAnimationFrame: () => nextFrame++,
    cancelAnimationFrame() {},
    detailIsOpen: () => false,
    icon: () => "<svg></svg>",
    openBoardLink() {},
  };

  runInNewContext(settingsLandingJs, sandbox);
  const api = windowObj.takaSettings as {
    beforeMenu: () => ((menu: unknown) => void) | undefined;
    returnFromMenu: (start: { left: number; top: number; width: number; height: number }) => void;
    before: (target: string, previous: string) => (() => void) | undefined;
  };

  return {
    api,
    animations,
    bodyDataset,
    bodyProps,
    page,
    pageClasses,
    appendedNodes,
    getReleaseAccountCalls: () => releaseAccountCalls,
    dispatchDoc(type: string) {
      for (const entry of docListeners) {
        if (entry.type === type) entry.listener();
      }
    },
  };
}

test("設定画面への入場アニメーションは先頭静止区間を持たず、スライド中は #settings-content の誤ヒットを抑止する", () => {
  const h = createSettingsLandingHarness({ phone: true, reducedMotion: false });
  const after = h.api.before("display", "create");
  assert.equal(typeof after, "function");
  after!();

  assert.equal(h.bodyDataset.settingsScene, "in");
  assert.equal(h.animations.length, 1);
  const [enterAnim] = h.animations;
  assert.equal(enterAnim.target, "content");
  assert.equal(enterAnim.options.direction, undefined, "entering must not reverse exit keyframes");
  assert.equal(enterAnim.keyframes[0]?.translate, "0 95dvh");
  assert.equal(enterAnim.keyframes.at(-1)?.translate, "0 0");
  assert.notEqual(
    enterAnim.keyframes[0]?.translate,
    enterAnim.keyframes[1]?.translate,
    "entering must not start with a stationary plateau at 95dvh",
  );

  // Mid-slide pointerdown still finishes the transition immediately and restores interactivity.
  h.dispatchDoc("pointerdown");
  assert.equal(enterAnim.canceled, true);
  assert.equal(h.bodyDataset.settingsScene, undefined);
  assert.equal(h.bodyDataset.settingsFlight, undefined);
  assert.equal(h.appendedNodes.every((n) => n.removed), true);

  // CSS suppresses hit-testing inside #settings-content while body[data-settings-scene=in] is set.
  assert.match(
    settingsLandingCss,
    /body\[data-settings-scene=in\]\s+#settings-content\s*\{\s*pointer-events:\s*none;\s*\}/,
  );
});

test("設定画面からの退出アニメーションは 0.9〜1.0 の画面外保持と inert 解除を維持する", () => {
  const h = createSettingsLandingHarness({ phone: true, reducedMotion: false });
  const after = h.api.before("create", "settings");
  assert.equal(typeof after, "function");
  after!();

  assert.equal(h.bodyDataset.settingsScene, "out");
  assert.equal(h.page.inert, true);
  assert.equal(h.pageClasses.has("settings-departure"), true);
  assert.equal(h.animations.length, 1);
  const [exitAnim] = h.animations;
  assert.equal(exitAnim.target, "page");
  assert.deepEqual(structuredClone(exitAnim.keyframes), [
    { translate: "0 0" },
    { translate: "0 95dvh", offset: 0.9 },
    { translate: "0 95dvh" },
  ]);

  exitAnim.onfinish?.();
  assert.equal(h.bodyDataset.settingsScene, undefined);
  assert.equal(h.page.inert, false);
  assert.equal(h.pageClasses.has("settings-departure"), false);
  assert.equal(h.getReleaseAccountCalls(), 1);
});

test("動きを減らす設定またはデスクトップ幅では入場スライドを起動せず即座に操作できる", () => {
  for (const opts of [{ phone: true, reducedMotion: true }, { phone: false, reducedMotion: false }]) {
    const h = createSettingsLandingHarness(opts);
    const after = h.api.before("display", "create");
    after?.();
    assert.equal(h.animations.length, 0);
    assert.equal(h.bodyDataset.settingsScene, undefined);
  }
});

test("メニューの相棒はスマホでのみ元の位置に戻り、入力時に飛行を片付ける", () => {
  for (const [phone, reducedMotion] of [[true, false], [false, false], [true, true]]) {
    const h = createSettingsLandingHarness({ phone, reducedMotion });
    h.api.returnFromMenu({ left: 300, top: 80, width: 44, height: 50 });
    assert.equal(h.animations.length, 0);
    if (!phone || reducedMotion) {
      assert.equal(h.appendedNodes.length, 0);
      assert.equal(h.bodyDataset.settingsFlight, undefined);
      continue;
    }
    assert.equal(h.bodyDataset.settingsFlight, "out");
    assert.equal(h.appendedNodes.length, 1);
    assert.match(h.appendedNodes[0].style.transform, /translate3d\(322px,105px,0\)/);
    h.dispatchDoc("pointerdown");
    assert.ok(h.appendedNodes[0].removed);
    assert.equal(h.bodyDataset.settingsFlight, undefined);
  }
});

test("メニューを開く時はオーブから出発し、キー操作で入場だけを終了する", () => {
  for (const [phone, reducedMotion] of [[true, false], [false, false], [true, true]]) {
    const h = createSettingsLandingHarness({ phone, reducedMotion });
    const arrive = h.api.beforeMenu();
    assert.equal(h.appendedNodes.length, 0);
    if (!phone || reducedMotion) {
      assert.equal(arrive, undefined);
      continue;
    }
    assert.ok(arrive);
    arrive({ open: true, querySelector: () => ({
      getBoundingClientRect: () => ({ left: 300, top: 80, width: 56, height: 50 }),
    }) });
    assert.equal(h.bodyDataset.settingsFlight, "menu");
    assert.equal(h.appendedNodes.length, 1);
    assert.match(h.appendedNodes[0].style.transform, /translate3d\(195px,787px,0\)/);
    h.dispatchDoc("keydown");
    assert.ok(h.appendedNodes[0].removed);
    assert.equal(h.bodyDataset.settingsFlight, undefined);
    assert.equal(h.animations.length, 0);
  }
});
