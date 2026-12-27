import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function makeMinimalDom() {
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();

  class FakeElement {
    tagName: string;
    className = "";
    id = "";
    hidden = false;
    disabled = false;
    value = "";
    textContent = "";
    private _innerHTML = "";
    get innerHTML() { return this._innerHTML; }
    set innerHTML(html: string) {
      this._innerHTML = String(html);
      this.children = [];
      const tagRe = /<([a-z][a-z0-9-]*)([^>]*)>/gi;
      let match: RegExpExecArray | null;
      while ((match = tagRe.exec(this._innerHTML))) {
        const child = new FakeElement(match[1]!);
        const attrs = match[2] ?? "";
        const classMatch = /\bclass="([^"]*)"/.exec(attrs);
        if (classMatch) child.className = classMatch[1]!;
        const attrRe = /\b(data-[a-z0-9-]+|id)(?:="([^"]*)")?/gi;
        let am: RegExpExecArray | null;
        while ((am = attrRe.exec(attrs))) {
          child.setAttribute(am[1]!, am[2] ?? "");
        }
        child.parentElement = this;
        this.children.push(child);
      }
    }
    open = false;
    isConnected = true;
    parentElement: FakeElement | null = null;
    children: FakeElement[] = [];
    dataset: Record<string, string> = {};
    attributes = new Map<string, string>();
    listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    style = {
      props: new Map<string, string>(),
      setProperty(k: string, v: string) { this.props.set(k, v); },
      removeProperty(k: string) { this.props.delete(k); },
    };
    popoverShown = false;
    popoverHidden = false;
    focused = false;
    onclick: ((e?: unknown) => unknown) | null = null;
    onclose: ((e?: unknown) => unknown) | null = null;
    oninput: ((e?: unknown) => unknown) | null = null;

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    setAttribute(k: string, v: string) { this.attributes.set(k, String(v)); }
    getAttribute(k: string) { return this.attributes.get(k) ?? null; }
    hasAttribute(k: string) { return this.attributes.has(k); }
    removeAttribute(k: string) { this.attributes.delete(k); }
    toggleAttribute(k: string, force?: boolean) {
      const next = force ?? !this.attributes.has(k);
      if (next) this.attributes.set(k, "");
      else this.attributes.delete(k);
      return next;
    }
    addEventListener(type: string, fn: (...args: unknown[]) => void, opts?: { signal?: AbortSignal }) {
      if (opts?.signal?.aborted) return;
      let set = this.listeners.get(type);
      if (!set) { set = new Set(); this.listeners.set(type, set); }
      set.add(fn);
      opts?.signal?.addEventListener("abort", () => set!.delete(fn), { once: true });
    }
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(ev: { type: string; preventDefault?: () => void; defaultPrevented?: boolean; [k: string]: unknown }) {
      const listeners = Array.from(this.listeners.get(ev.type) ?? []);
      for (const fn of listeners) fn(ev);
    }
    append(...nodes: (FakeElement | string)[]) {
      for (const n of nodes) {
        if (typeof n === "string") continue;
        n.parentElement = this;
        n.isConnected = true;
        this.children.push(n);
      }
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
      this.isConnected = false;
    }
    replaceChildren(...nodes: FakeElement[]) {
      for (const c of this.children) { c.parentElement = null; c.isConnected = false; }
      this.children = [];
      this.append(...nodes);
    }
    contains(el: FakeElement | null) {
      let cur = el;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    focus() {
      this.focused = true;
      document.activeElement = this;
    }
    showModal() { this.open = true; this.setAttribute("open", ""); }
    close() {
      this.open = false;
      this.removeAttribute("open");
      this.onclose?.();
      this.dispatchEvent({ type: "close" });
    }
    matches(sel: string) {
      if (sel === ":popover-open") return this.popoverShown && !this.popoverHidden;
      if (sel === "dialog[open]") return this.tagName === "DIALOG" && this.open;
      return false;
    }
    querySelector(sel: string): FakeElement | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    querySelectorAll(sel: string): FakeElement[] {
      const out: FakeElement[] = [];
      const walk = (el: FakeElement) => {
        for (const c of el.children) {
          if (sel === "dialog[open]" && c.tagName === "DIALOG" && c.open) out.push(c);
          else if (sel.startsWith(".") && c.className.split(/\s+/).includes(sel.slice(1))) out.push(c);
          else if (sel.startsWith("[") && sel.endsWith("]") && c.hasAttribute(sel.slice(1, -1))) out.push(c);
          else if (sel.toUpperCase() === c.tagName) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  const body = new FakeElement("body");
  body.setAttribute("data-authenticated", "");

  const document = {
    body,
    hidden: false,
    activeElement: null as FakeElement | null,
    createElement(tag: string) {
      return new FakeElement(tag);
    },
    querySelector(sel: string) { return body.querySelector(sel); },
    querySelectorAll(sel: string) { return body.querySelectorAll(sel); },
    addEventListener(type: string, fn: (...args: unknown[]) => void, opts?: { signal?: AbortSignal }) {
      if (opts?.signal?.aborted) return;
      let set = docListeners.get(type);
      if (!set) { set = new Set(); docListeners.set(type, set); }
      set.add(fn);
      opts?.signal?.addEventListener("abort", () => set!.delete(fn), { once: true });
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; [k: string]: unknown }) {
      const listeners = Array.from(docListeners.get(ev.type) ?? []);
      for (const fn of listeners) fn(ev);
    },
  };

  const window: Record<string, unknown> = {
    innerWidth: 720,
    innerHeight: 400,
    addEventListener(type: string, fn: (...args: unknown[]) => void, opts?: { signal?: AbortSignal }) {
      if (opts?.signal?.aborted) return;
      let set = winListeners.get(type);
      if (!set) { set = new Set(); winListeners.set(type, set); }
      set.add(fn);
      opts?.signal?.addEventListener("abort", () => set!.delete(fn), { once: true });
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; [k: string]: unknown }) {
      const listeners = Array.from(winListeners.get(ev.type) ?? []);
      for (const fn of listeners) fn(ev);
    },
  };

  return { FakeElement, body, document, window, winListeners, docListeners };
}

test("undo-bar.js は最前面の dialog[open] 配下に Popover top-layer で描画してモーダル inert を回避し、閉鎖時に再配置する", () => {
  // Case 1a: Nested modal dialogs where active modal (hayate-task-detail) precedes inert modal (hayate-ask)
  // in DOM order -> mounts inside the active modal (non-inert), sets popover="manual", calls showPopover(),
  // rehomes to the remaining modal when the topmost dialog closes, and hidePopover() on dismiss.
  const dom1 = makeMinimalDom();
  let showCalls = 0;
  let hideCalls = 0;
  const origCreate = dom1.document.createElement.bind(dom1.document);
  dom1.document.createElement = (tag: string) => {
    const el = origCreate(tag) as InstanceType<typeof dom1.FakeElement> & {
      showPopover?: () => void;
      hidePopover?: () => void;
      closest?: (sel: string) => InstanceType<typeof dom1.FakeElement> | null;
      getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
    };
    el.showPopover = () => { el.popoverShown = true; el.popoverHidden = false; showCalls++; };
    el.hidePopover = () => { el.popoverHidden = true; hideCalls++; };
    el.closest = (sel: string) => {
      let cur: InstanceType<typeof dom1.FakeElement> | null = el;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    };
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 844 });
    return el;
  };
  const modalTop = dom1.document.createElement("dialog");
  modalTop.className = "hayate-task-detail";
  modalTop.showModal();
  const modalUnder = dom1.document.createElement("dialog");
  modalUnder.className = "hayate-ask";
  modalUnder.showModal();
  // Mirror real DOM order: #w02's hayate-task-detail appears BEFORE body-appended hayate-ask.
  dom1.body.append(modalTop, modalUnder);
  (dom1.document as Record<string, unknown>).elementFromPoint = () => modalTop;

  runInNewContext(readFileSync("public/live/undo-bar.js", "utf8"), {
    window: dom1.window,
    document: dom1.document,
    setTimeout,
    clearTimeout,
  });
  const undoApi1 = dom1.window.takaUndo as { show: (o: Record<string, unknown>) => { commit: () => boolean } };
  const handle1 = undoApi1.show({ message: "中止を取り消せます", duration: 5000 });
  const bar1 = modalTop.children.find((c) => c.className === "undo-snackbar");
  assert.ok(bar1, "snackbar must mount inside hit-tested topmost modal, not inert trailing DOM dialog");
  assert.equal(bar1.getAttribute("popover"), "manual");
  assert.equal(showCalls, 1);

  // Closing modalTop while snackbar is active rehomes it to remaining open modalUnder and re-shows popover.
  modalTop.close();
  assert.equal(modalUnder.children.includes(bar1), true, "snackbar must rehome to remaining open dialog on close");
  assert.equal(showCalls, 2);
  handle1.commit();
  assert.equal(hideCalls, 1);

  // Case 1b: Focused button inside an earlier modal wins even without elementFromPoint.
  const domFocus = makeMinimalDom();
  const origCreateF = domFocus.document.createElement.bind(domFocus.document);
  domFocus.document.createElement = (tag: string) => {
    const el = origCreateF(tag) as InstanceType<typeof domFocus.FakeElement> & {
      closest?: (sel: string) => InstanceType<typeof domFocus.FakeElement> | null;
    };
    el.closest = (sel: string) => {
      let cur: InstanceType<typeof domFocus.FakeElement> | null = el;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    };
    return el;
  };
  const modalA = domFocus.document.createElement("dialog");
  modalA.showModal();
  const triggerBtn = domFocus.document.createElement("button");
  modalA.append(triggerBtn);
  const modalB = domFocus.document.createElement("dialog");
  modalB.showModal();
  domFocus.body.append(modalA, modalB);
  triggerBtn.focus();
  runInNewContext(readFileSync("public/live/undo-bar.js", "utf8"), {
    window: domFocus.window,
    document: domFocus.document,
    setTimeout,
    clearTimeout,
  });
  const undoApiF = domFocus.window.takaUndo as { show: (o: Record<string, unknown>) => { commit: () => boolean } };
  const handleF = undoApiF.show({ message: "フォーカス元モーダル", duration: 5000 });
  assert.equal(modalA.children.some((c) => c.className === "undo-snackbar"), true);
  handleF.commit();

  // Case 1c: board.css overrides UA :popover-open inset/margin so snackbar stays anchored at bottom center.
  const boardCss = readFileSync("public/live/board.css", "utf8");
  assert.match(boardCss, /\.undo-snackbar\[popover\]\s*\{[^}]*inset:\s*auto auto 24px 50%[^}]*margin:\s*0/);
});

test("radio-mode.js は判断ボタンを下書き枠外に常時表示し、返信送信後の通知文言を保持し、pagehide/hashchange で読み上げ・認識を停止する", () => {
  const src = readFileSync("public/live/radio-mode.js", "utf8");
  // Decision buttons must NOT live inside .radio-briefing__draft (which starts hidden when !pendingReplyText).
  const replyMarkupIdx = src.indexOf('class="radio-briefing__reply"');
  const decisionIdx = src.indexOf('class="radio-briefing__decision"');
  const draftIdx = src.indexOf('class="radio-briefing__draft"');
  assert.ok(replyMarkupIdx >= 0 && decisionIdx > replyMarkupIdx && decisionIdx < draftIdx,
    "radio-briefing__decision must be rendered outside/before radio-briefing__draft");
  // Clicking a decision button should reveal draftBox so the user can submit directly.
  assert.match(src, /selectedDecision = val;\s*draftBox\.hidden = false;/);
  // Preserving status announcement after reply when advancing to next segment.
  assert.match(src, /function renderSegment\(statusMessage = ""\)/);
  assert.match(src, /statusEl\.textContent = statusMessage;/);
  assert.match(src, /renderSegment\("返信を送信しました。"\)/);
  // pagehide and hashchange listeners stop speech/dictation and are removed on dialog close.
  assert.match(src, /window\.addEventListener\?\.\("pagehide",\s*onPageLeave\)/);
  assert.match(src, /window\.addEventListener\?\.\("hashchange",\s*onPageLeave\)/);
  assert.match(src, /window\.removeEventListener\?\.\("pagehide",\s*onPageLeave\)/);
  assert.match(src, /window\.removeEventListener\?\.\("hashchange",\s*onPageLeave\)/);

  const boardCss = readFileSync("public/live/board.css", "utf8");
  assert.match(boardCss, /\.radio-briefing__decision\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
});

test("hayate.js と hayate-live.js は returningToChat リーク・外部閉じ履歴復元・#plan 下書き保護・ミュート時のフォーカス維持を守る", () => {
  const hayateSrc = readFileSync("public/live/hayate.js", "utf8");
  // returningToChat must only arm on popstate when hash changed, and clear via macrotask so it never leaks.
  assert.match(hayateSrc, /const fromPopstate = event\?\.type === "popstate";/);
  assert.match(hayateSrc, /if \(fromPopstate && location\.href === home && location\.hash !== openedHash\)/);
  assert.match(hayateSrc, /setTimeout\(\(\) => \{\s*if \(returningToChat === home\) returningToChat = undefined;\s*\},\s*0\)/);
  // External dialog close restores history URL back to home instead of leaving pushed task hash.
  assert.match(hayateSrc, /if \(!fromPopstate && !nextPage && location\.href !== home\)/);
  // 429 #plan link routes through navigateFromContext("#plan") instead of raw dialog.close().
  assert.doesNotMatch(hayateSrc, /link\.className = "hayate-plan-link";[\s\S]{0,120}link\.onclick = \(\) => dialog\.close\(\);/);
  assert.match(hayateSrc, /link\.className = "hayate-plan-link";[\s\S]{0,160}navigateFromContext\("#plan"\)/);
  // createHayateLive receives onNavigate: navigateFromContext.
  assert.match(hayateSrc, /onNavigate:\s*navigateFromContext,/);

  const liveSrc = readFileSync("public/live/hayate-live.js", "utf8");
  // Both confirm & error #plan links delegate to onNavigate when provided.
  assert.doesNotMatch(liveSrc, /confirmPlanLink\.onclick = \(\) => dialog\.close\(\);/);
  assert.doesNotMatch(liveSrc, /planLink\.onclick = \(\) => dialog\.close\(\);/);
  assert.match(liveSrc, /onNavigate\("#plan"\)/);
  // Mute button click restores focus to [data-live-mute] after render().
  assert.match(liveSrc, /stage\.querySelector\("\[data-live-mute\]"\)\.onclick[\s\S]{0,240}render\(\);\s*stage\.querySelector\("\[data-live-mute\]"\)\?\.focus\(\{\s*preventScroll:\s*true\s*\}\);/);
});

test("model.js と hayate-contexts.js は textContent 向けに生エージェント名を返し二重エスケープを防ぐ", () => {
  const modelSrc = readFileSync("public/live/model.js", "utf8");
  assert.match(modelSrc, /agentLabel:\s*id\s*=>\s*agentDisplayLabel\(id\),/);

  const ctxSrc = readFileSync("public/live/hayate-contexts.js", "utf8");
  assert.doesNotMatch(ctxSrc, /liveBoard\.agentName\?\.\(ev\.fromId\)/);
  assert.match(ctxSrc, /liveBoard\.agentLabel\?\.\(ev\.fromId\)/);
  assert.match(ctxSrc, /liveBoard\.agentLabel\?\.\(ev\.agentId\)/);
});

test("schedule-calendar.js は wheelLockUntil / lastWheelDir をモジュールスコープへ引き上げ renderCalendar 越しの連続ズームを防ぐ", () => {
  const src = readFileSync("public/live/schedule-calendar.js", "utf8");
  const bindIdx = src.indexOf("function bindPinchZoom(");
  assert.ok(bindIdx > 0);
  const beforeBind = src.slice(0, bindIdx);
  const insideBind = src.slice(bindIdx, src.indexOf("function mount(", bindIdx));
  assert.match(beforeBind, /let lastWheelDir = 0;/);
  assert.match(beforeBind, /let wheelLockUntil = 0;/);
  assert.doesNotMatch(insideBind, /let lastWheelDir = 0;/);
  assert.doesNotMatch(insideBind, /let wheelLockUntil = 0;/);
});

test("desk-monitor.js は Escape / Android Back（cancel イベント）で dismissedInSession を立て横向き再起動ループを防ぐ", () => {
  const dom = makeMinimalDom();
  const storageMap = new Map<string, string>([
    ["taka.display.v1", JSON.stringify({ deskMonitorAuto: true })],
  ]);
  const localStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => void storageMap.set(k, v),
  };
  runInNewContext(readFileSync("public/live/desk-monitor.js", "utf8"), {
    window: dom.window,
    document: dom.document,
    localStorage,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  const api = dom.window.takaDeskMonitor as {
    open: () => InstanceType<typeof dom.FakeElement> | null;
    evaluateOrientation: () => void;
  };
  const dlg = api.open();
  assert.ok(dlg);
  assert.equal(dlg.open, true);
  // Simulate native Escape / Android Back: fires "cancel" then closes dialog.
  dlg.dispatchEvent({ type: "cancel" });
  dlg.close();
  assert.equal(dom.body.querySelector("dialog[open]"), null);
  // Subsequent landscape orientation check MUST NOT reopen Desk Monitor in the same session.
  api.evaluateOrientation();
  assert.equal(dom.body.querySelector("dialog[open]"), null);
});

test("outbox.js は直近の boardId を永続化し、オフライン再読み込みで liveBoard.boardId() 未確定でもキューバナーを表示する", () => {
  const map = new Map<string, string>();
  const storage = {
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };

  // Phase 1: Online session with boardId = "board-42" enqueues an offline item.
  const dom1 = makeMinimalDom();
  runInNewContext(readFileSync("public/live/outbox.js", "utf8"), {
    window: dom1.window,
    document: dom1.document,
    localStorage: storage,
    navigator: { onLine: false },
    liveBoard: { boardId: () => "board-42" },
  });
  const outbox1 = dom1.window.takaOutbox as {
    enqueue: (item: Record<string, unknown>) => { ok: boolean };
    clearAll: (s?: typeof storage) => void;
  };
  const enq = outbox1.enqueue({
    kind: "reply",
    label: "オフライン返信テスト",
    path: "t1/replies",
    method: "POST",
    payload: { version: 1, questionId: "q1", message: "後送テスト" },
  });
  assert.equal(enq.ok, true);

  // Phase 2: Offline reload — liveBoard.boardId() is undefined before initialRead succeeds.
  const dom2 = makeMinimalDom();
  runInNewContext(readFileSync("public/live/outbox.js", "utf8"), {
    window: dom2.window,
    document: dom2.document,
    localStorage: storage,
    navigator: { onLine: false },
    liveBoard: { boardId: () => undefined },
  });
  const outbox2 = dom2.window.takaOutbox as {
    render: () => void;
    clearAll: (s?: typeof storage) => void;
  };
  outbox2.render();
  const banner = dom2.body.children.find((c) => c.className === "outbox-banner");
  assert.ok(banner, "offline reload must still display queued items banner when liveBoard.boardId() is undefined");

  // clearAll cleans both queue keys and lastBoardId marker.
  outbox2.clearAll(storage);
  assert.equal(map.size, 0);
});

test("integrations.js は同一ホストへの再マウント時に前回の document keydown リスナーを解放し重複発火を防ぐ", () => {
  const src = readFileSync("public/live/integrations.js", "utf8");
  assert.match(src, /host\._integrationsCleanup\?\.\(\);/);
  assert.match(src, /if \(host\.isConnected === false\)/);
  assert.match(src, /const cleanup = \(\) => document\.removeEventListener\?\.\("keydown", onKeyDown\);/);
  assert.match(src, /host\._integrationsCleanup = cleanup;/);
  assert.match(src, /document\.addEventListener\("keydown", onKeyDown\);/);
});
