import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadDeckSetupTodoHawk(options: { suppressClearTimeout?: boolean } = {}) {
  const deckSrc = readFileSync("../docs/mockups/deck.js", "utf8");
  const start = deckSrc.indexOf("function withinTodoHold(");
  const end = deckSrc.indexOf("setupTodoHawk(document.querySelector(\".home-icon\"));");
  assert.ok(start >= 0 && end > start, "setupTodoHawk definition must exist in deck.js");
  const slice = deckSrc.slice(start, end);

  type Listener = (event: Record<string, unknown>) => void;
  const makeTarget = () => {
    const map = new Map<string, Listener[]>();
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    const styleProps = new Map<string, string>();
    const captured = new Set<number>();
    const target: Record<string, unknown> = {
      dataset: {} as Record<string, string>,
      draggable: true,
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        contains: (c: string) => classes.has(c),
      },
      style: {
        setProperty: (k: string, v: string) => styleProps.set(k, v),
        removeProperty: (k: string) => styleProps.delete(k),
      },
      addEventListener: (type: string, fn: Listener) => {
        const list = map.get(type) ?? [];
        list.push(fn);
        map.set(type, list);
      },
      dispatch: (type: string, event: Record<string, unknown> = {}) => {
        const prop = target["on" + type];
        if (typeof prop === "function") prop(event);
        for (const fn of map.get(type) ?? []) fn(event);
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      setPointerCapture: (id: number) => captured.add(id),
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => captured.delete(id),
      getBoundingClientRect: () => ({ left: 163, top: 756, width: 64, height: 64 }),
      querySelector: () => ({
        querySelectorAll: () => [],
        cloneNode: () => ({ querySelectorAll: () => [] }),
        replaceWith: () => {},
      }),
      append: () => {},
      prepend: () => {},
      closest: () => link,
    };
    return target;
  };

  const link = makeTarget();
  const icon = makeTarget();
  const win = makeTarget();
  const doc = makeTarget();
  doc.hidden = false;
  doc.body = makeTarget();
  doc.activeElement = null;
  doc.querySelector = () => null;

  let nextTimerId = 1;
  const timers = new Map<number, { fn: () => void; ms: number; cleared: boolean }>();
  const hayateCalls: unknown[] = [];
  win.openHayate = (...args: unknown[]) => {
    hayateCalls.push(args);
  };
  win.takaPulse = () => {};

  const courier = {
    querySelector: () => ({
      cloneNode: () => ({ querySelectorAll: () => [] }),
      replaceWith: () => {},
    }),
  };

  const setupTodoHawk = runInNewContext(
    `${slice}\nsetupTodoHawk`,
    {
      window: win,
      document: doc,
      phone: { matches: true, addEventListener: () => {} },
      reducedMotion: { matches: true, addEventListener: () => {} },
      courier,
      MutationObserver: class {
        observe() {}
      },
      queueMicrotask,
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextTimerId++;
        timers.set(id, { fn, ms, cleared: false });
        return id;
      },
      clearTimeout: (id: number) => {
        const entry = timers.get(id);
        if (entry && !options.suppressClearTimeout) entry.cleared = true;
      },
      getComputedStyle: () => ({ visibility: "visible" }),
    },
  ) as (node: Record<string, unknown>) => void;

  setupTodoHawk(icon);

  return { icon, win, doc, timers, hayateCalls };
}

test("Todo オーブのタッチ長押しは touchend/touchcancel で即解除され、指を離した後に誤発火しない", () => {
  // 1. 正常系: touchstart -> pointerdown 後、指を離さずに 460ms 経過すると openHayate が呼ばれる
  {
    const { icon, timers, hayateCalls } = loadDeckSetupTodoHawk();
    (icon.dispatch as (t: string, e: Record<string, unknown>) => void)("touchstart", {
      touches: [{ identifier: 7, clientX: 195, clientY: 788 }],
      changedTouches: [{ identifier: 7, clientX: 195, clientY: 788 }],
    });
    (icon.dispatch as (t: string, e: Record<string, unknown>) => void)("pointerdown", {
      isPrimary: true,
      button: 0,
      pointerId: 11,
      pointerType: "touch",
      clientX: 195,
      clientY: 788,
      timeStamp: 100,
      preventDefault: () => {},
    });
    const holdEntry = [...timers.values()].find((t) => t.ms === 460);
    assert.ok(holdEntry, "460ms hold timer should be scheduled");
    assert.equal(holdEntry.cleared, false);
    holdEntry.fn();
    assert.equal(hayateCalls.length, 1, "active long-press should open Hayate");
  }

  // 2. window の touchend (clearActiveTouch) 時点で長押しタイマーと asking 状態が即解除される
  {
    const { icon, win, timers } = loadDeckSetupTodoHawk();
    (icon.dispatch as (t: string, e: Record<string, unknown>) => void)("touchstart", {
      touches: [{ identifier: 9, clientX: 195, clientY: 788 }],
      changedTouches: [{ identifier: 9, clientX: 195, clientY: 788 }],
    });
    (icon.dispatch as (t: string, e: Record<string, unknown>) => void)("pointerdown", {
      isPrimary: true,
      button: 0,
      pointerId: 12,
      pointerType: "touch",
      clientX: 195,
      clientY: 788,
      timeStamp: 100,
      preventDefault: () => {},
    });
    const holdEntry = [...timers.values()].find((t) => t.ms === 460);
    assert.ok(holdEntry);
    assert.equal((icon.classList as { contains: (c: string) => boolean }).contains("asking"), true);

    (win.dispatch as (t: string, e: Record<string, unknown>) => void)("touchend", {
      changedTouches: [{ identifier: 9 }],
    });
    assert.equal(holdEntry.cleared, true, "window touchend must cancel the hold timer immediately");
    assert.equal((icon.classList as { contains: (c: string) => boolean }).contains("asking"), false);
  }

  // 3. icon 自身の touchend でも activeTouchId 非依存で長押しタイマーを解除する
  {
    const { icon, timers } = loadDeckSetupTodoHawk();
    (icon.dispatch as (t: string, e: Record<string, unknown>) => void)("pointerdown", {
      isPrimary: true,
      button: 0,
      pointerId: 13,
      pointerType: "touch",
      clientX: 195,
      clientY: 788,
      timeStamp: 100,
      preventDefault: () => {},
    });
    const holdEntry = [...timers.values()].find((t) => t.ms === 460);
    assert.ok(holdEntry);
    (icon.dispatch as (t: string, e: Record<string, unknown>) => void)("touchend", {
      cancelable: true,
      preventDefault: () => {},
    });
    assert.equal(holdEntry.cleared, true, "icon touchend must cancel the hold timer");
    assert.equal((icon.classList as { contains: (c: string) => boolean }).contains("asking"), false);
  }

  // 4. 万一タイマーコールバックが touchend 後に発火しても activeTouchId === null ガードで openHayate を抑止する
  {
    const { icon, win, timers, hayateCalls } = loadDeckSetupTodoHawk({
      suppressClearTimeout: true,
    });
    (icon.dispatch as (t: string, e: Record<string, unknown>) => void)("touchstart", {
      touches: [{ identifier: 15, clientX: 195, clientY: 788 }],
      changedTouches: [{ identifier: 15, clientX: 195, clientY: 788 }],
    });
    (icon.dispatch as (t: string, e: Record<string, unknown>) => void)("pointerdown", {
      isPrimary: true,
      button: 0,
      pointerId: 14,
      pointerType: "touch",
      clientX: 195,
      clientY: 788,
      timeStamp: 100,
      preventDefault: () => {},
    });
    const holdEntry = [...timers.values()].find((t) => t.ms === 460);
    assert.ok(holdEntry);
    (win.dispatch as (t: string, e: Record<string, unknown>) => void)("touchend", {
      changedTouches: [{ identifier: 15 }],
    });
    holdEntry.fn();
    assert.equal(hayateCalls.length, 0, "hold callback must not open Hayate after active touch ended");
  }
});

test("/app 初期 HTML の CLS ゼロ不変条件: .hero img の比率予約と #ask-hayate の先行配置・再利用・事前クリック消化", () => {
  const appCss = readFileSync("../docs/mockups/app.css", "utf8");
  const assetsSrc = readFileSync("scripts/assets.mjs", "utf8");
  const hayateSrc = readFileSync("public/live/hayate.js", "utf8");
  const modelSrc = readFileSync("public/live/model.js", "utf8");

  assert.match(appCss, /\.hero img\s*\{[^}]*aspect-ratio:\s*728\s*\/\s*832;/);
  assert.match(appCss, /\.hero img\s*\{[^}]*object-fit:\s*contain;/);

  assert.match(assetsSrc, /<button id="ask-hayate"[^>]*class="header-shortcut"/);
  assert.match(assetsSrc, /if \(!board\.includes\('id="ask-hayate"'\)\) throw new Error/);
  assert.match(assetsSrc, /<img src="\/brand\/mascot\.svg" width="728" height="832" data-companion-image="front" alt="" \/>/);

  assert.match(modelSrc, /width="728" height="832" data-companion-image="front"/);
  assert.match(modelSrc, /event\.target\.closest\("#ask-hayate"\) && typeof openHayate !== "function"[\s\S]*window\.__takaPendingAskHayate = true;/);

  // Dynamically exercise hayate.js initialization block to confirm pre-rendered #ask-hayate reuse & pending click flush
  const initStart = hayateSrc.indexOf('if (typeof document !== "undefined") {\n  const existingAsk');
  const initEnd = hayateSrc.indexOf("\nfunction hayateReaction(");
  assert.ok(initStart >= 0 && initEnd > initStart, "hayate.js init block must exist");
  const initBlock = hayateSrc.slice(initStart, initEnd);

  let beforeCalls = 0;
  let createCalls = 0;
  let openCalls = 0;
  const attrs = new Map<string, string>();
  const existingAsk = {
    id: "ask-hayate",
    dataset: {} as Record<string, string>,
    title: "",
    onclick: null as null | (() => void),
    setAttribute: (k: string, v: string) => attrs.set(k, v),
  };
  const orb = {
    dataset: {} as Record<string, string>,
    title: "",
    insertAdjacentHTML: () => {},
  };
  const profile = {
    before: () => {
      beforeCalls++;
    },
  };
  const win: Record<string, unknown> = {
    takaCompanion: { current: { name: "ハヤテ" } },
    __takaPendingAskHayate: true,
  };
  runInNewContext(initBlock, {
    window: win,
    document: {
      createElement: () => {
        createCalls++;
        return {
          id: "",
          type: "",
          className: "",
          dataset: {},
          title: "",
          innerHTML: "",
          onclick: null,
          setAttribute: () => {},
        };
      },
      querySelector: (sel: string) =>
        sel === "#ask-hayate"
          ? existingAsk
          : sel === "nav .home-icon"
            ? orb
            : sel === ".header-actions #profile"
              ? profile
              : null,
    },
    openHayate: () => {
      openCalls++;
    },
  });
  assert.equal(createCalls, 0, "should reuse pre-rendered #ask-hayate without creating a duplicate button");
  assert.equal(beforeCalls, 0, "pre-rendered #ask-hayate must not be re-inserted before #profile");
  assert.equal(openCalls, 1, "early click queued before hayate.js loaded must open Hayate once");
  assert.equal(win.__takaPendingAskHayate, undefined);
  assert.equal(attrs.get("aria-label"), "ハヤテに聞く");
  assert.equal(typeof existingAsk.onclick, "function");
  existingAsk.onclick!();
  assert.equal(openCalls, 2);
});

test("plan-panel.tsx の期限超過自動同期は完了前の abort 時に autoSyncedKey をリセットし、完了後は保持する", () => {
  const planPanelSrc = readFileSync("src/app/account/plan-panel.tsx", "utf8");
  const effectStart = planPanelSrc.indexOf("// Auto-reconcile once if a managed subscription's currentPeriodEnd");
  assert.ok(effectStart >= 0, "auto-reconcile effect comment must exist");
  const effectSlice = planPanelSrc.slice(effectStart, effectStart + 1100);

  assert.match(effectSlice, /let settled = false;/);
  assert.match(effectSlice, /\.finally\(\s*\(\) => \{\s*settled = true;\s*\},?\s*\)/);
  assert.match(
    effectSlice,
    /controller\.abort\(\);\s*if \(!settled && autoSyncedKey\.current === key\) \{\s*autoSyncedKey\.current = null;\s*\}/,
  );
});
