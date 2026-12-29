import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const toastCss = readFileSync("public/live/toast-ui.css", "utf8");
const toastJs = readFileSync("public/live/toast-ui.js", "utf8");
const toastTsx = readFileSync("src/ui/toast-ui.tsx", "utf8");
const assetsScript = readFileSync("scripts/assets.mjs", "utf8");
const appStyleCss = readFileSync("src/app/style.css", "utf8");
const adminHtml = readFileSync("../docs/admin/index.html", "utf8");
const adminJs = readFileSync("../docs/admin/admin.js", "utf8");
const mockupHtml = readFileSync("../docs/mockups/index.html", "utf8");
const settingsLandingCss = readFileSync("public/live/settings-landing.css", "utf8");
const workflowCss = readFileSync("public/live/workflow.css", "utf8");
const hayateCss = readFileSync("public/live/hayate.css", "utf8");
const loadingCss = readFileSync("public/live/loading-ui.css", "utf8");
const boardCss = readFileSync("public/live/board.css", "utf8");
const imageEditorCss = readFileSync("public/live/image-editor.css", "utf8");

interface FakeElement {
  tagName: string;
  className: string;
  dataset: Record<string, string>;
  style: {
    props: Map<string, string>;
    setProperty: (name: string, value: string) => void;
    removeProperty: (name: string) => void;
  };
  attributes: Map<string, string>;
  listeners: Map<string, Array<(e: unknown) => void>>;
  children: FakeElement[];
  parent: FakeElement | null;
  textContent: string;
  innerHTML: string;
  href: string;
  type: string;
  popoverOpen: boolean;
  showPopoverCalls: number;
  hidePopoverCalls: number;
  isConnected: boolean;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  append: (...nodes: FakeElement[]) => void;
  remove: () => void;
  addEventListener: (event: string, fn: (e: unknown) => void, opts?: { once?: boolean }) => void;
  dispatch: (event: string, payload?: unknown) => void;
  matches: (sel: string) => boolean;
  contains: (target: unknown) => boolean;
  closest: (sel: string) => FakeElement | null;
  showPopover: () => void;
  hidePopover: () => void;
}

function createFakeElement(tag: string, withPopover = true): FakeElement {
  const onceSet = new Set<(e: unknown) => void>();
  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    className: "",
    dataset: {},
    style: {
      props: new Map(),
      setProperty(name, value) {
        this.props.set(name, value);
      },
      removeProperty(name) {
        this.props.delete(name);
      },
    },
    attributes: new Map(),
    listeners: new Map(),
    children: [],
    parent: null,
    textContent: "",
    innerHTML: "",
    href: "",
    type: "",
    popoverOpen: false,
    showPopoverCalls: 0,
    hidePopoverCalls: 0,
    get isConnected() {
      return this.parent !== null;
    },
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    },
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n.parent) {
          n.parent.children = n.parent.children.filter((c) => c !== n);
        }
        n.parent = this;
        this.children.push(n);
      }
    },
    remove() {
      if (this.parent) {
        this.parent.children = this.parent.children.filter((c) => c !== this);
        this.parent = null;
      }
    },
    addEventListener(event, fn, opts) {
      const list = this.listeners.get(event) ?? [];
      list.push(fn);
      this.listeners.set(event, list);
      if (opts?.once) onceSet.add(fn);
    },
    dispatch(event, payload = {}) {
      const list = [...(this.listeners.get(event) ?? [])];
      for (const fn of list) {
        if (onceSet.has(fn)) {
          onceSet.delete(fn);
          this.listeners.set(
            event,
            (this.listeners.get(event) ?? []).filter((f) => f !== fn),
          );
        }
        fn(payload);
      }
    },
    matches(sel) {
      if (sel === ":popover-open") return this.popoverOpen;
      if (sel === "dialog[open]") return this.tagName === "DIALOG" && this.attributes.has("open");
      return false;
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains(target));
    },
    closest(sel) {
      let cur: FakeElement | null = el;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parent;
      }
      return null;
    },
    showPopover() {
      this.showPopoverCalls += 1;
      this.popoverOpen = true;
    },
    hidePopover() {
      this.hidePopoverCalls += 1;
      this.popoverOpen = false;
    },
  };
  if (!withPopover) {
    // @ts-expect-error simulating browsers without Popover API
    delete el.showPopover;
    // @ts-expect-error simulating browsers without Popover API
    delete el.hidePopover;
  }
  return el;
}

interface ToastApi {
  syncUndo: () => void;
  DEFAULT_DURATION: number;
  ERROR_DURATION: number;
  clampDuration: (raw: unknown, tone: string) => number;
  createToastController: (opts?: {
    schedule?: (fn: () => void, ms: number) => number;
    cancel?: (id: number) => void;
    now?: () => number;
  }) => {
    show: (
      msg: string,
      opts?: { tone?: string; duration?: number; source?: string; onDismiss?: (reason: string) => void },
    ) => {
      id: number;
      tone: string;
      message: string;
      hide: () => boolean;
      pause: () => boolean;
      resume: () => boolean;
    } | null;
    hide: () => boolean;
    current: () => { id: number; message: string; tone: string; source: string; remaining: number; paused: boolean } | null;
  };
  show: (msg: string, opts?: Record<string, unknown>) => { id: number; hide: () => boolean } | null;
  success: (msg: string, opts?: Record<string, unknown>) => { id: number; hide: () => boolean } | null;
  info: (msg: string, opts?: Record<string, unknown>) => { id: number; hide: () => boolean } | null;
  error: (msg: string, opts?: Record<string, unknown>) => { id: number; hide: () => boolean } | null;
  hide: (source?: string) => void;
  current: () => { id: number; message: string; tone: string; source: string } | null;
}

function loadToastRuntime({
  mobile = false,
  undoSnackbar = false,
  openDialogs = [] as FakeElement[],
  vvHeight = 844,
  innerHeight = 844,
}: {
  mobile?: boolean;
  undoSnackbar?: boolean;
  openDialogs?: FakeElement[];
  vvHeight?: number;
  innerHeight?: number;
} = {}) {
  const body = createFakeElement("body");
  body.parent = body;
  const vvListeners = new Map<string, Array<() => void>>();
  const visualViewport = {
    height: vvHeight,
    offsetTop: 0,
    addEventListener(ev: string, fn: () => void) {
      const list = vvListeners.get(ev) ?? [];
      list.push(fn);
      vvListeners.set(ev, list);
    },
    removeEventListener(ev: string, fn: () => void) {
      vvListeners.set(
        ev,
        (vvListeners.get(ev) ?? []).filter((f) => f !== fn),
      );
    },
    fire(ev: string) {
      for (const fn of vvListeners.get(ev) ?? []) fn();
    },
  };
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const doc = {
    body,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => createFakeElement(tag),
    querySelector: (sel: string) => (sel === ".undo-snackbar" && undoSnackbar ? createFakeElement("div") : null),
    querySelectorAll: (sel: string) => (sel.includes("dialog") ? openDialogs.filter((d) => d.attributes.has("open")) : []),
  };
  const win: Record<string, unknown> = {
    innerHeight,
    visualViewport,
    matchMedia: (q: string) => ({ matches: mobile && q.includes("max-width: 800px") }),
  };
  runInNewContext(toastJs, {
    window: win,
    document: doc,
    setTimeout: (fn: () => void) => {
      const id = nextTimer++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
  });
  return {
    api: win.takaToast as ToastApi,
    body,
    doc,
    visualViewport,
    timers,
  };
}

function collectSourceFiles(dirs: string[], exts: Set<string>): string[] {
  const files: string[] = [];
  for (const dir of dirs) {
    const walk = (current: string) => {
      for (const name of readdirSync(current)) {
        const full = join(current, name);
        const st = statSync(full);
        if (st.isDirectory()) {
          if (name === "node_modules" || name === ".next" || name === "dist") continue;
          walk(full);
        } else {
          const ext = name.slice(name.lastIndexOf("."));
          if (exts.has(ext)) files.push(full);
        }
      }
    };
    walk(dir);
  }
  return files;
}

test("toast-ui.js の clampDuration と createToastController が寿命・置換・一時停止・再開・境界値を正しく制御する", () => {
  const { api } = loadToastRuntime();
  assert.equal(api.clampDuration(undefined, "success"), api.DEFAULT_DURATION);
  assert.equal(api.clampDuration(undefined, "error"), api.ERROR_DURATION);
  assert.equal(api.clampDuration(NaN, "info"), api.DEFAULT_DURATION);
  assert.equal(api.clampDuration(100, "success"), 1500);
  assert.equal(api.clampDuration(999999, "error"), 15000);
  assert.equal(api.clampDuration(4000, "info"), 4000);

  let clock = 1000;
  const scheduled: Array<{ id: number; fn: () => void; ms: number; cancelled: boolean }> = [];
  const ctrl = api.createToastController({
    now: () => clock,
    schedule: (fn, ms) => {
      const id = scheduled.length + 1;
      scheduled.push({ id, fn, ms, cancelled: false });
      return id;
    },
    cancel: (id) => {
      const item = scheduled.find((s) => s.id === id);
      if (item) item.cancelled = true;
    },
  });

  // Empty / whitespace messages are ignored.
  assert.equal(ctrl.show("   "), null);
  assert.equal(ctrl.current(), null);

  const reasons: string[] = [];
  const first = ctrl.show("設定を更新しました。", {
    tone: "success",
    source: "mcp",
    onDismiss: (r) => reasons.push("first:" + r),
  });
  assert.ok(first);
  assert.equal(ctrl.current()?.message, "設定を更新しました。");
  assert.equal(scheduled[0].ms, 3200);

  // Pause after 1000ms -> remaining 2200ms; resume reschedules with remaining duration.
  clock = 2000;
  assert.equal(first.pause(), true);
  assert.equal(scheduled[0].cancelled, true);
  assert.equal(ctrl.current()?.remaining, 2200);
  assert.equal(first.resume(), true);
  assert.equal(scheduled[1].ms, 2200);

  // Single-slot replacement dismisses previous toast with reason "replaced".
  const second = ctrl.show("保存に失敗しました。", {
    tone: "error",
    source: "mcp",
    onDismiss: (r) => reasons.push("second:" + r),
  });
  assert.ok(second);
  assert.deepEqual(reasons, ["first:replaced"]);
  assert.equal(scheduled[1].cancelled, true);
  assert.equal(ctrl.current()?.tone, "error");
  assert.equal(scheduled[2].ms, 5500);

  // Timeout fires dismiss callback and clears current.
  scheduled[2].fn();
  assert.deepEqual(reasons, ["first:replaced", "second:timeout"]);
  assert.equal(ctrl.current(), null);
});

test("通常通知の表示後に承認Undoが出入りしても同じ通知を保ち、折返しと相棒分を避ける", () => {
  const { api, body, doc } = loadToastRuntime();
  api.info("更新しました");
  const el = body.children[0];
  const bar = Object.assign(createFakeElement("aside"), {
    offsetHeight: 60,
    querySelector: (selector: string) => selector === ".undo-snackbar__flight" ? { offsetHeight: 64 } : null,
  });
  bar.dataset.approval = "";
  doc.querySelector = sel => sel === ".undo-snackbar" ? bar : null;
  api.syncUndo();
  assert.equal(el.dataset.aboveUndo, "true");
  assert.equal(el.style.props.get("--taka-undo-gap"), "156px");
  bar.offsetHeight = 80;
  api.syncUndo();
  assert.equal(el.style.props.get("--taka-undo-gap"), "176px");
  delete bar.dataset.approval;
  api.syncUndo();
  assert.equal(el.dataset.aboveUndo, "true");
  assert.equal(el.style.props.has("--taka-undo-gap"), false);
  doc.querySelector = () => null;
  api.syncUndo();
  assert.equal(el.dataset.aboveUndo, undefined);
  assert.equal(body.children[0], el);
  assert.equal(el.showPopoverCalls, 1);
});

test("window.takaToast の DOM 生成は XSS 安全・安全なリンク検証・role 切替・source 指定非表示・popover トップレイヤー対応を守る", () => {
  const dlg = createFakeElement("dialog");
  dlg.setAttribute("open", "");
  const { api, body, visualViewport } = loadToastRuntime({
    mobile: true,
    undoSnackbar: true,
    openDialogs: [dlg],
    vvHeight: 500,
    innerHeight: 844,
  });

  // Mounted inside open dialog via Popover API top-layer + keyboard offset + above-undo flag.
  api.error('<img src=x onerror="alert(1)">', {
    source: "plan-editor",
    action: { label: "危険リンク", href: "javascript:alert(1)" },
  });
  assert.equal(dlg.children.length, 1);
  const el = dlg.children[0];
  assert.equal(el.className, "taka-toast");
  assert.equal(el.dataset.tone, "error");
  assert.equal(el.dataset.aboveUndo, "true");
  assert.equal(el.getAttribute("role"), "alert");
  assert.equal(el.getAttribute("aria-live"), "assertive");
  assert.equal(el.getAttribute("popover"), "manual");
  assert.equal(el.showPopoverCalls, 1);
  // Keyboard offset = 844 - 500 = 344 > 80 -> 360px
  assert.equal(el.style.props.get("--taka-toast-bottom"), "360px");

  // Message rendered strictly via textContent, never innerHTML.
  const textNode = el.children.find((c) => c.className === "taka-toast__text");
  assert.equal(textNode?.textContent, '<img src=x onerror="alert(1)">');
  assert.equal(textNode?.innerHTML, "");

  // Unsafe javascript: href is rejected (no .taka-toast__action appended).
  assert.equal(el.children.some((c) => c.className === "taka-toast__action"), false);
  // Error tone is dismissible by default.
  assert.equal(el.children.some((c) => c.className === "taka-toast__close"), true);

  // Closing the dialog reparents the active toast to document.body and re-opens top-layer popover.
  dlg.attributes.delete("open");
  dlg.dispatch("close");
  assert.equal(dlg.children.length, 0);
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0], el);
  assert.equal(el.showPopoverCalls, 2);

  // Keyboard closes -> --taka-toast-bottom removed.
  visualViewport.height = 844;
  visualViewport.fire("resize");
  assert.equal(el.style.props.has("--taka-toast-bottom"), false);

  // Source-scoped hide does not dismiss unrelated toast; matching source dismisses it.
  api.hide("other-source");
  assert.equal(body.children.length, 1);
  api.hide("plan-editor");
  assert.equal(body.children.length, 0);

  // Safe action href renders link with status role for success tone.
  api.success("返信を送信しました。", {
    source: "demo",
    action: { label: "タスク一覧で確認", href: "#tasks" },
  });
  const okEl = body.children[0];
  assert.equal(okEl.getAttribute("role"), "status");
  assert.equal(okEl.getAttribute("aria-live"), "polite");
  const actionLink = okEl.children.find((c) => c.className === "taka-toast__action");
  assert.equal(actionLink?.tagName, "A");
  assert.equal(actionLink?.href, "#tasks");
});

test("toast-ui.css / toast-ui.tsx / 全入口バンドルの SSOT と Option A 配置・左端色帯禁止を検証する", () => {
  // Option A mobile authenticated clearance above 5-tab nav + raised Todo orb.
  assert.match(
    toastCss,
    /body\[data-authenticated\]\s+\.taka-toast\s*\{[^}]*calc\(112px \+ var\(--mobile-nav-extra-gap, 0px\) \+ env\(safe-area-inset-bottom, 0px\)\)/,
  );
  // Popover UA inset & margin reset (full inline span prevents 50vw shrink-to-fit wrapping).
  assert.match(toastCss, /\.taka-toast\[popover\]\s*\{\s*inset:\s*auto 0 var\(--taka-toast-bottom, 24px\) 0;\s*margin:\s*0 auto;\s*\}/);
  assert.doesNotMatch(toastCss, /inset:[^;]*50%/);
  // Above-undo clearance.
  assert.match(toastCss, /\.taka-toast\[data-above-undo="true"\]/);
  // Reduced motion gate & night theme on both desktop and mobile.
  assert.match(toastCss, /@media \(prefers-reduced-motion:\s*no-preference\)\s*\{[\s\S]*animation:\s*taka-toast-enter/);
  assert.match(toastCss, /body:has\(#mobile-sky\[data-light="night"\]\)\s+\.taka-toast\s*\{/);
  // Click-through guarantee: toast container stays pointer-events: none; only action/close buttons accept clicks.
  assert.doesNotMatch(toastCss, /\.taka-toast\[data-interactive="true"\]\s*\{[^}]*pointer-events:\s*auto/);
  assert.match(toastCss, /\.taka-toast__action,\s*\.taka-toast__close\s*\{\s*pointer-events:\s*auto;\s*\}/);
  // Card-edge rule: never use left-edge color stripe on toasts.
  assert.doesNotMatch(toastCss, /border-left|border-inline-start/);

  // SSOT bundling across /app, React pages, /_admin, and /demo.
  assert.match(assetsScript, /"public\/live\/toast-ui\.css"/);
  assert.match(assetsScript, /"public\/live\/toast-ui\.js"/);
  assert.match(appStyleCss, /@import "\.\.\/\.\.\/public\/live\/toast-ui\.css";/);
  assert.match(adminHtml, /toast-ui\.css/);
  assert.match(adminHtml, /toast-ui\.js/);
  assert.match(mockupHtml, /toast-ui\.css/);
  assert.match(mockupHtml, /toast-ui\.js/);
  assert.match(toastTsx, /import "\.\.\/\.\.\/public\/live\/toast-ui\.js";/);
  assert.match(toastTsx, /export function showSuccessToast/);
  assert.match(toastTsx, /export function showErrorToast/);
  assert.match(toastTsx, /export function hideToast/);

  // Admin delegates showToast to window.takaToast.
  assert.match(adminJs, /function showToast\(message, options = \{\}\)\s*\{\s*window\.takaToast\?\.show\(/);
});

test("廃止した独自トースト実装と高さ未予約のインライン状態枠がコードベース全体へ再導入されていない", () => {
  const files = collectSourceFiles(
    ["src", "public/live", "../docs/mockups", "../docs/admin"],
    new Set([".ts", ".tsx", ".js", ".css", ".html"]),
  );

  const forbiddenLegacyToasts = [
    /\bbulk-success-toast\b/,
    /\bshake-toast\b/,
    /\bid=["']sent["']/,
    /\bid=["']toast["']/,
    /#toast\s*\{/,
    /#sent\s*\{/,
  ];

  const forbiddenInlineFeedback = [
    /\bproject-permission-status\b/,
    /\binstructions-permission-status\b/,
    /\bintake-permission-status\b/,
    /\bschedule-steps-permission-status\b/,
    /\bcopy-status\b/,
    /\boauth-status\b/,
    /\bkey-copy-status\b/,
    /\bmcp-cap-status\b/,
    /\bproject-edit-status\b/,
    /\bproject-edit-error\b/,
    /\bproject-pref-status\b/,
    /\bshare-status\b/,
    /\bshare-error\b/,
    /\bnotice-status\b/,
    /\btemplate-bar-status\b/,
    /\btemplate-picker-alert\b/,
    /\bintegration-feedback\b/,
    /\brules-learning-status\b/,
    /\bhayate-attach-error\b/,
    /\bmemo-error\b/,
    /\bmemo-quote-status\b/,
    /\breply-error\b/,
    /\bbulk-popover-alert\b/,
    /\bsupport-error\b/,
    /\bplan-feedback\b/,
  ];

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    for (const pattern of forbiddenLegacyToasts) {
      assert.doesNotMatch(
        content,
        pattern,
        `${file} must not reintroduce legacy/ad-hoc toast (${pattern}) — use window.takaToast / src/ui/toast-ui.tsx`,
      );
    }
    for (const pattern of forbiddenInlineFeedback) {
      assert.doesNotMatch(
        content,
        pattern,
        `${file} must not reintroduce expanding inline status/error element (${pattern}) — use unified toast`,
      );
    }
  }
});

test("操作時のゼロ CLS 構造不変条件（サポート枠・定期予定・ハヤテ字幕・管理監視・画像編集・幅固定ボタン）が保たれている", () => {
  // Support feedback height reserved inside authenticated /app#support too.
  assert.match(settingsLandingCss, /#account-controls \.support-feedback\s*\{[^}]*min-block-size:\s*2lh;/);
  // Schedule editor timing slot reserves height so .plan-next hide/show does not shift form fields.
  assert.match(workflowCss, /\.plan-timing\s*\{[^}]*min-block-size:\s*56px;/);
  // Hayate Live captions reserve scrollable container height without display:none collapse.
  assert.match(hayateCss, /\.hayate-live-captions\s*\{[^}]*min-height:\s*76px;/);
  assert.doesNotMatch(hayateCss, /\.hayate-live-captions:not\(:has\(p:not\(\[hidden\]\)\)\)\s*\{\s*display:\s*none;\s*\}/);
  // Admin monitor skeleton matches vertical stacked .monitor layout.
  assert.match(loadingCss, /\.taka-sk-admin-monitor\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  // Width-locked interactive buttons prevent horizontal jitter.
  assert.match(boardCss, /\.bulk-select-toggle\s*\{[^}]*min-width:\s*78px;/);
  assert.match(boardCss, /\.radio-briefing__controls\s+\[data-radio-rate\]\s*\{[^}]*min-width:\s*62px;/);
  assert.match(boardCss, /\.sched-cal-period\s*\{[^}]*min-width:\s*150px;/);
  assert.match(imageEditorCss, /\.image-info\s+\[data-zoom\]\s*\{[^}]*min-width:\s*64px;/);
  assert.doesNotMatch(imageEditorCss, /\.image-bar small\s*\{\s*white-space:\s*normal;/);
});
