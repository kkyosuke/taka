import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
    removeItem(k: string) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
    keys() {
      return Array.from(map.keys());
    },
  };
}

class FakeEvent {
  type: string;
  bubbles: boolean;
  defaultPrevented = false;
  constructor(type: string, init: { bubbles?: boolean } = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {}
  stopImmediatePropagation() {}
}

class FakeElement {
  tagName: string;
  id = "";
  className = "";
  textContent = "";
  value = "";
  name = "";
  type = "";
  href = "";
  title = "";
  hidden = false;
  disabled = false;
  checked = false;
  readOnly = false;
  inert = false;
  open = false;
  maxLength = -1;
  scrollTop = 0;
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  styleProps = new Map<string, string>();
  onclick: ((ev?: unknown) => unknown) | null = null;
  onchange: ((ev?: unknown) => unknown) | null = null;
  oninput: ((ev?: unknown) => unknown) | null = null;
  onclose: ((ev?: unknown) => unknown) | null = null;
  oncancel: ((ev?: unknown) => unknown) | null = null;
  _isConnected = true;
  _innerHTML = "";
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => boolean;
    contains: (cls: string) => boolean;
  };
  style: {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };

  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    this.style = {
      setProperty: (k, v) => this.styleProps.set(k, v),
      removeProperty: (k) => void this.styleProps.delete(k),
    };
    this.classList = {
      add: (...cls) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const c of cls) set.add(c);
        this.className = Array.from(set).join(" ");
      },
      remove: (...cls) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const c of cls) set.delete(c);
        this.className = Array.from(set).join(" ");
      },
      toggle: (cls, force) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        const next = force !== undefined ? force : !set.has(cls);
        if (next) set.add(cls);
        else set.delete(cls);
        this.className = Array.from(set).join(" ");
        return next;
      },
      contains: (cls) => this.className.split(/\s+/).includes(cls),
    };
  }

  get isConnected(): boolean {
    if (!this._isConnected) return false;
    return this.parentElement ? this.parentElement.isConnected : true;
  }

  set isConnected(v: boolean) {
    this._isConnected = v;
  }

  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(v: string) {
    this._innerHTML = v;
  }

  get childNodes() {
    return this.children;
  }

  get nodeType() {
    return 1;
  }

  get parentNode() {
    return this.parentElement;
  }

  cloneNode() {
    const clone = new FakeElement(this.tagName);
    clone.className = this.className;
    clone.textContent = this.textContent;
    return clone;
  }

  contains(node: FakeElement | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get form(): FakeElement | null {
    return this.closest("form");
  }

  getClientRects() {
    return [{ width: 100, height: 24 }];
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
  }
  getAttribute(name: string) {
    if (name === "id") return this.id || null;
    if (name === "class") return this.className || null;
    if (name === "href") return this.href || this.attrs.get("href") || null;
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
  hasAttribute(name: string) {
    return this.attrs.has(name);
  }
  toggleAttribute(name: string, force?: boolean) {
    const next = force !== undefined ? force : !this.attrs.has(name);
    if (next) this.attrs.set(name, "");
    else this.attrs.delete(name);
    return next;
  }

  append(...nodes: Array<FakeElement | string>) {
    for (const node of nodes) {
      if (node instanceof FakeElement) {
        node.parentElement = this;
        node._isConnected = true;
        this.children.push(node);
      }
    }
  }
  prepend(...nodes: Array<FakeElement | string>) {
    for (const node of nodes.reverse()) {
      if (node instanceof FakeElement) {
        node.parentElement = this;
        node._isConnected = true;
        this.children.unshift(node);
      }
    }
  }
  after(...nodes: Array<FakeElement | string>) {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    for (const node of nodes) {
      if (node instanceof FakeElement) {
        node.parentElement = this.parentElement;
        node._isConnected = true;
        this.parentElement.children.splice(idx + 1, 0, node);
      }
    }
  }
  before(...nodes: Array<FakeElement | string>) {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    for (const node of nodes) {
      if (node instanceof FakeElement) {
        node.parentElement = this.parentElement;
        node._isConnected = true;
        this.parentElement.children.splice(idx, 0, node);
      }
    }
  }
  replaceChildren(...nodes: Array<FakeElement | string>) {
    for (const child of this.children) {
      child.parentElement = null;
      child._isConnected = false;
    }
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    this._isConnected = false;
  }
  insertAdjacentHTML(_pos: string, html: string) {
    this._innerHTML += html;
  }
  focus() {}
  scrollIntoView() {}
  showModal() {
    this.open = true;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.onclose?.(new FakeEvent("close"));
    this.dispatchEvent(new FakeEvent("close"));
  }
  requestSubmit() {}

  addEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(ev: FakeEvent) {
    const arr = this.listeners.get(ev.type) ?? [];
    for (const fn of arr.slice()) fn(ev);
    if (ev.type === "change") this.onchange?.(ev);
    if (ev.type === "input") this.oninput?.(ev);
    if (ev.type === "click") this.onclick?.(ev);
    if (ev.bubbles && this.parentElement) this.parentElement.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }

  matches(selector: string): boolean {
    return selector
      .split(",")
      .map((s) => s.trim())
      .some((part) => {
        if (!part) return false;
        let rest = part;
        const tagMatch = /^[a-zA-Z0-9_-]+/.exec(rest);
        if (tagMatch) {
          if (this.tagName !== tagMatch[0].toUpperCase()) return false;
          rest = rest.slice(tagMatch[0].length);
        }
        const idMatches = rest.match(/#[a-zA-Z0-9_-]+/g) ?? [];
        for (const m of idMatches) {
          if (this.id !== m.slice(1)) return false;
          rest = rest.replace(m, "");
        }
        const clsMatches = rest.match(/\.[a-zA-Z0-9_-]+/g) ?? [];
        for (const m of clsMatches) {
          if (!this.classList.contains(m.slice(1))) return false;
          rest = rest.replace(m, "");
        }
        const attrMatches = rest.match(/\[[^\]]+\]/g) ?? [];
        for (const m of attrMatches) {
          const inner = m.slice(1, -1);
          const eqIdx = inner.indexOf("=");
          if (eqIdx >= 0) {
            const k = inner.slice(0, eqIdx).trim();
            const v = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
            const actual =
              k === "name"
                ? this.name
                : k === "value"
                  ? this.value
                  : k === "type"
                    ? this.type
                    : this.getAttribute(k);
            if (actual !== v) return false;
          } else {
            if (inner === "open") {
              if (!this.open) return false;
            } else if (inner === "inert") {
              if (!this.inert) return false;
            } else if (!this.hasAttribute(inner)) {
              return false;
            }
          }
          rest = rest.replace(m, "");
        }
        if (rest === ":checked") return this.checked;
        return rest === "";
      });
  }

  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    let cur = this.parentElement;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const groups = selector.split(",").map((g) => g.trim()).filter(Boolean);
    const matchChain = (node: FakeElement, parts: string[]): boolean => {
      if (!node.matches(parts[parts.length - 1])) return false;
      if (parts.length === 1) return true;
      let cur = node.parentElement;
      let idx = parts.length - 2;
      while (cur && idx >= 0) {
        if (cur.matches(parts[idx])) idx--;
        cur = cur.parentElement;
      }
      return idx < 0;
    };
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (groups.some((g) => matchChain(child, g.split(/\s+/)))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

test("Outbox flush は進行中の並行 enqueue を消失させず、clear/clearAll 後に復活させず、syncAfterSave 失敗時もバナーを再描画する", async () => {
  const storage = makeMemoryStorage();
  let bannerRenders = 0;
  const body = new FakeElement("body");
  body.setAttribute("data-authenticated", "true");
  const retryBtn = new FakeElement("button");
  retryBtn.setAttribute("data-outbox-retry", "");
  const clearBtn = new FakeElement("button");
  clearBtn.setAttribute("data-outbox-clear", "");
  const titleEl = new FakeElement("strong");
  titleEl.className = "outbox-banner__title";
  const subEl = new FakeElement("small");
  subEl.className = "outbox-banner__sub";

  const makeBanner = () => {
    const aside = new FakeElement("aside");
    aside.append(titleEl, subEl, retryBtn, clearBtn);
    const origSet = Object.getOwnPropertyDescriptor(FakeElement.prototype, "innerHTML")!.set!;
    Object.defineProperty(aside, "innerHTML", {
      set(v: string) {
        bannerRenders++;
        origSet.call(this, v);
      },
      get() {
        return this._innerHTML;
      },
    });
    return aside;
  };

  let syncThrows = false;
  const liveBoard = {
    boardId: () => "b1",
    api: async () => {},
    syncAfterSave: async () => {
      if (syncThrows) throw new Error("sync failed");
    },
  };

  const windowObj: Record<string, unknown> = {
    addEventListener: () => {},
    takaBoard: liveBoard,
  };
  const doc = {
    body,
    addEventListener: () => {},
    createElement: (tag: string) => (tag === "aside" ? makeBanner() : new FakeElement(tag)),
  };

  runInNewContext(readFileSync("public/live/outbox.js", "utf8"), {
    window: windowObj,
    document: doc,
    localStorage: storage,
    navigator: { onLine: true },
    liveBoard,
  });

  const outbox = windowObj.takaOutbox as {
    createOutboxStore: (
      s: typeof storage,
      b: string,
    ) => {
      read: () => Array<{ id: string; status: string }>;
      enqueue: (item: Record<string, unknown>) => { ok: boolean };
      clear: () => void;
      flush: (sender: (item: { id: string }) => Promise<void>) => Promise<{ sent: number; remaining: number; failed: number }>;
    };
    enqueue: (item: Record<string, unknown>) => { ok: boolean };
    flush: () => Promise<unknown>;
    clearAll: (s?: typeof storage) => void;
  };

  // 1. flush 中の並行 enqueue が消失しないこと
  const store = outbox.createOutboxStore(storage, "board-race");
  store.enqueue({ id: "i1", kind: "reply", path: "t1/replies", method: "POST", payload: { message: "1" } });
  await store.flush(async () => {
    store.enqueue({ id: "i2", kind: "reply", path: "t2/replies", method: "POST", payload: { message: "2" } });
  });
  assert.deepEqual(
    Array.from(store.read(), (it) => it.id),
    ["i2"],
    "concurrently enqueued item during flush must not be wiped out",
  );

  // 2. flush 中に別ストア経由で clear() / clearAll() された場合、後続アイテム送信を即中止し失敗残余も復活させないこと
  store.clear();
  const sentDuringClear: string[] = [];
  store.enqueue({ id: "i3a", kind: "reply", path: "t3a/replies", method: "POST", payload: { message: "3a" } });
  store.enqueue({ id: "i3b", kind: "reply", path: "t3b/replies", method: "POST", payload: { message: "3b" } });
  await store.flush(async (item) => {
    sentDuringClear.push(item.id);
    if (item.id === "i3a") {
      outbox.createOutboxStore(storage, "board-race").clear();
      throw Object.assign(new Error("conflict"), { status: 409 });
    }
  });
  assert.deepEqual(sentDuringClear, ["i3a"], "clear() during flush must stop sending remaining items");
  assert.equal(store.read().length, 0, "cleared store must not be resurrected by in-flight flush");

  const sentDuringClearAll: string[] = [];
  store.enqueue({ id: "i4a", kind: "reply", path: "t4a/replies", method: "POST", payload: { message: "4a" } });
  store.enqueue({ id: "i4b", kind: "reply", path: "t4b/replies", method: "POST", payload: { message: "4b" } });
  await store.flush(async (item) => {
    sentDuringClearAll.push(item.id);
    if (item.id === "i4a") {
      outbox.clearAll(storage);
      throw Object.assign(new Error("conflict"), { status: 409 });
    }
  });
  assert.deepEqual(sentDuringClearAll, ["i4a"], "clearAll() during flush must stop sending remaining items");
  assert.equal(store.read().length, 0, "clearAll during flush must not allow resurrected items");

  // 3. flushNow で syncAfterSave が失敗しても finally で renderBanner が実行され、空キューのバナーが残らないこと
  outbox.enqueue({ id: "i5", kind: "reply", path: "t5/replies", method: "POST", payload: { message: "5" } });
  assert.equal(body.children.length, 1);
  syncThrows = true;
  await assert.rejects(outbox.flush(), /sync failed/);
  assert.equal(body.children.length, 0, "banner must be removed in finally even when syncAfterSave throws");
  assert.ok(bannerRenders >= 1);
});

test("push-device clearDeviceOutboxes と client.ts signOut はログアウト時に taka.outbox.v1:* を消去する", async () => {
  const pushDevice = (await import("../../public/live/push-device.js")) as {
    clearDeviceOutboxes?: (storage: ReturnType<typeof makeMemoryStorage>) => void;
  };
  assert.equal(typeof pushDevice.clearDeviceOutboxes, "function", "clearDeviceOutboxes must be exported");
  const storage = makeMemoryStorage();
  storage.setItem("taka.outbox.v1:b1", "[]");
  storage.setItem("taka.outbox.v1:default", "[]");
  storage.setItem("taka.display.v1", '{"theme":"day"}');
  pushDevice.clearDeviceOutboxes!(storage);
  assert.deepEqual(storage.keys(), ["taka.display.v1"]);

  const clientSrc = readFileSync("src/lib/client.ts", "utf8");
  assert.match(clientSrc, /clearDeviceOutboxes\(\)/);
});

test("schedule-calendar は未編集予定で #schedules/plan/:id へ遷移し、取得失敗後に loadedMonth をクリアして再取得できる", async () => {
  const scheduleCalSrc = readFileSync("public/live/schedule-calendar.js", "utf8");
  const locationObj = { hash: "#schedules" };
  let failNext = false;
  let fetchCount = 0;
  const apiCalls: string[] = [];

  const page = new FakeElement("section");
  page.id = "page-schedules";
  const plans = new FakeElement("div");
  plans.id = "plans";
  page.append(plans);
  const body = new FakeElement("body");
  body.setAttribute("data-authenticated", "true");
  body.append(page);

  const doc = {
    body,
    getElementById: (id: string) => (id === "page-schedules" ? page : id === "plans" ? plans : null),
    createElement: (tag: string) => new FakeElement(tag),
  };
  const liveBoard = {
    overview: () => ({ schedules: [] }),
    api: async (path: string) => {
      fetchCount++;
      apiCalls.push(path);
      if (failNext) throw new Error("network");
      const m = new URLSearchParams(path.split("?")[1]).get("month")!;
      return {
        month: m,
        today: `${m}-10`,
        items: [
          {
            scheduleId: "sched/1",
            title: "定期点検",
            date: `${m}-10`,
            time: "09:00",
            kind: "planned",
            canEdit: false,
          },
        ],
      };
    },
  };
  const storage = makeMemoryStorage();
  storage.setItem("taka.schedule.view.v1", "calendar");

  const wrappedSrc = scheduleCalSrc.replace(
    "window.takaScheduleCalendar = api;",
    "window.takaScheduleCalendar = { ...api, _testOpen: openItemAction, _testSelect: selectDate, _testEnsure: ensureMonthLoaded };",
  );
  const windowObj: Record<string, unknown> = { addEventListener: () => {} };
  runInNewContext(wrappedSrc, {
    window: windowObj,
    document: doc,
    location: locationObj,
    localStorage: storage,
    liveBoard,
    setTimeout,
    clearTimeout,
  });
  const cal = windowObj.takaScheduleCalendar as {
    _testOpen: (item: Record<string, unknown>) => void;
    _testSelect: (date: string) => void;
    _testEnsure: (month: string, options?: { force?: boolean; manual?: boolean }) => Promise<boolean | undefined>;
  };

  // 1. fallback hash uses #schedules/plan/:encodedId
  cal._testOpen({ scheduleId: "sched/1", canEdit: false });
  assert.equal(locationObj.hash, "#schedules/plan/sched%2F1");

  // 2. Load 2026-08, then fail loading 2026-09, then select 2026-08 -> must re-fetch 2026-08 (not stay stuck on null!)
  await cal._testEnsure("2026-08", { force: true });
  failNext = true;
  await cal._testEnsure("2026-09", { force: true });
  failNext = false;
  const beforeReSelect = fetchCount;
  cal._testSelect("2026-08-15");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, beforeReSelect + 1, "returning to previous month after a fetch failure must re-fetch");
  assert.match(apiCalls.at(-1)!, /month=2026-08/);

  // A manual pull waits for the current month read. A later save supersedes it.
  const beforePull = fetchCount;
  const pending = cal._testEnsure("2026-08", { force: true });
  const joined = cal._testEnsure("2026-08", { manual: true });
  assert.equal(fetchCount, beforePull + 1);
  assert.equal(await pending, true);
  assert.equal(await joined, true);
  const stale = cal._testEnsure("2026-08", { manual: true });
  const afterSave = cal._testEnsure("2026-08", { force: true });
  assert.equal(await stale, undefined);
  assert.equal(await afterSave, true);

  // Retain the visible month on a failed pull, but allow an explicit retry.
  failNext = true;
  assert.equal(await cal._testEnsure("2026-08", { manual: true }), false);
  const beforeRetry = fetchCount;
  await cal._testEnsure("2026-08");
  assert.equal(fetchCount, beforeRetry);
  failNext = false;
  assert.equal(await cal._testEnsure("2026-08", { manual: true }), true);
  assert.equal(fetchCount, beforeRetry + 1);

  // Returning to the already visible month must invalidate the pending month.
  cal._testSelect("2026-09-01");
  const inSeptember = cal._testEnsure("2026-09", { manual: true });
  cal._testSelect("2026-08-15");
  assert.equal(await inSeptember, undefined);
  const afterReturn = fetchCount;
  await cal._testEnsure("2026-08");
  assert.equal(fetchCount, afterReturn);
});

test("hayate-views hayateCalendar は liveBoard.overview() が null でも例外を投げずに描画する", async () => {
  const host = new FakeElement("dialog");
  host.open = true;
  const answer = new FakeElement("div");
  host.append(answer);
  const liveBoard = {
    boardId: () => "b1",
    overview: () => null,
    api: async () => ({
      today: "2026-08-10",
      days: {
        "2026-08-10": [
          {
            scheduleId: "s1",
            taskId: "t1",
            date: "2026-08-10",
            time: "10:00",
            title: "日次確認",
            kind: "planned",
            canEdit: true,
          },
        ],
      },
    }),
  };
  const calendar = {
    shiftDateByZoom: (d: string) => d,
    buildWeekDays: (d: string) => [{ date: d, weekdayLabel: "月", day: 10 }],
    seedRuleForDate: () => ({}),
  };
  const ctx: Record<string, unknown> = {
    window: { takaScheduleCalendar: calendar, takaLoading: { dialogBody: () => "" } },
    document: { createElement: (tag: string) => new FakeElement(tag) },
    liveBoard,
    statusLabels: { pending: "未着手" },
    editPlan: () => {},
    hayateContextFromTask: (t: unknown) => t,
  };
  runInNewContext(readFileSync("public/live/hayate-views.js", "utf8"), ctx);
  const hayateCalendar = ctx.hayateCalendar as (
    h: FakeElement,
    a: FakeElement,
    date: string,
    projectId: string | null,
    openTask: () => void,
    onSelect: () => void,
  ) => void;

  hayateCalendar(host, answer, "2026-08-10", null, () => {}, () => {});
  await new Promise((r) => setTimeout(r, 20));
  const root = answer.querySelector(".hayate-calendar")!;
  assert.ok(root.children.length >= 3, "schedule view should render nav, days, title, and entries when overview is null");
});

test("radio-mode は古い読み上げ/音声認識コールバックを無視し、速度変更で判断選択を消さず、送信中は操作無効と閉鎖後ガードを行う", async () => {
  const utterances: Array<{ text: string; onend?: () => void; onerror?: () => void }> = [];
  const recognitions: Array<{
    start: () => void;
    abort: () => void;
    onresult?: (ev: unknown) => void;
    onerror?: () => void;
    onend?: () => void;
  }> = [];

  class FakeUtterance {
    text: string;
    lang = "";
    rate = 1;
    onend?: () => void;
    onerror?: () => void;
    constructor(text: string) {
      this.text = text;
      utterances.push(this);
    }
  }
  class FakeRecognition {
    lang = "";
    onresult?: (ev: unknown) => void;
    onerror?: () => void;
    onend?: () => void;
    start() {}
    abort() {}
    constructor() {
      recognitions.push(this);
    }
  }

  let resolveApi!: () => void;
  const apiPayloads: unknown[] = [];
  const liveBoard = {
    overview: () => ({
      agents: [{ id: "a1", name: "Codex" }],
      tasks: [
        {
          id: "t1",
          title: "PR確認1",
          status: "waiting_for_input",
          latestKind: "question",
          latestEventId: "ev1",
          latestMessage: "確認してください",
          questionType: "review",
          assignedAgentId: "a1",
          version: 1,
          paused: false,
        },
        {
          id: "t2",
          title: "PR確認2",
          status: "waiting_for_input",
          latestKind: "question",
          latestEventId: "ev2",
          latestMessage: "次の確認",
          questionType: "review",
          assignedAgentId: "a1",
          version: 1,
          paused: false,
        },
      ],
    }),
    snoozed: () => [],
    api: async (_path: string, _method: string, payload: unknown) => {
      apiPayloads.push(payload);
      await new Promise<void>((r) => {
        resolveApi = r;
      });
    },
    syncAfterSave: async () => {},
  };

  function makeRadioDialog() {
    const dialog = new FakeElement("dialog");
    const mk = (tag: string, cls = "", attr = "") => {
      const el = new FakeElement(tag);
      if (cls) el.className = cls;
      if (attr) el.setAttribute(attr, "");
      return el;
    };
    const title = mk("h2");
    title.id = "radio-briefing-title";
    const counter = mk("span", "radio-briefing__counter");
    const speaker = mk("span", "radio-briefing__speaker");
    const segTitle = mk("strong", "radio-briefing__seg-title");
    const caption = mk("p", "radio-briefing__caption");
    const status = mk("span", "radio-briefing__reply-status");
    const fallback = mk("p", "radio-briefing__fallback");
    const prevBtn = mk("button", "", "data-radio-prev");
    const playBtn = mk("button", "", "data-radio-play");
    const nextBtn = mk("button", "", "data-radio-next");
    const rateBtn = mk("button", "", "data-radio-rate");
    const replyBox = mk("div", "radio-briefing__reply");
    const dictateBtn = mk("button", "", "data-radio-dictate");
    const draftBox = mk("div", "radio-briefing__draft");
    const decisionBox = mk("div", "radio-briefing__decision");
    const draftInput = mk("textarea");
    const retryBtn = mk("button", "", "data-radio-retry");
    const sendBtn = mk("button", "", "data-radio-send");
    const closeBtn = mk("button", "radio-briefing__close");
    draftBox.append(decisionBox, draftInput, retryBtn, sendBtn);
    replyBox.append(dictateBtn, status, draftBox);
    dialog.append(
      title,
      closeBtn,
      counter,
      speaker,
      segTitle,
      caption,
      fallback,
      prevBtn,
      playBtn,
      nextBtn,
      rateBtn,
      replyBox,
    );
    return dialog;
  }

  const body = new FakeElement("body");
  body.setAttribute("data-authenticated", "true");
  const windowObj: Record<string, unknown> = {
    SpeechSynthesisUtterance: FakeUtterance,
    speechSynthesis: {
      speak: () => {},
      cancel: () => {},
    },
    SpeechRecognition: FakeRecognition,
    takaBoard: liveBoard,
  };
  const doc = {
    body,
    createElement: (tag: string) => (tag === "dialog" ? makeRadioDialog() : new FakeElement(tag)),
    querySelector: () => null,
  };

  runInNewContext(readFileSync("public/live/radio-mode.js", "utf8"), {
    setTimeout, clearTimeout,
    window: windowObj,
    document: doc,
    liveBoard,
  });
  const radio = windowObj.takaRadioMode as { open: () => FakeElement };
  const dialog = radio.open();
  const playBtn = dialog.querySelector("[data-radio-play]")!;
  const nextBtn = dialog.querySelector("[data-radio-next]")!;
  const prevBtn = dialog.querySelector("[data-radio-prev]")!;
  const rateBtn = dialog.querySelector("[data-radio-rate]")!;
  const dictateBtn = dialog.querySelector("[data-radio-dictate]")!;
  const retryBtn = dialog.querySelector("[data-radio-retry]")!;
  const sendBtn = dialog.querySelector("[data-radio-send]")!;
  const decisionBox = dialog.querySelector(".radio-briefing__decision")!;
  const draftInput = dialog.querySelector("textarea")!;

  // 1. 古い utterance の onerror が新しい読み上げを止めないこと
  playBtn.onclick!();
  assert.equal(utterances.length, 1);
  nextBtn.onclick!();
  assert.equal(utterances.length, 2);
  utterances[0].onerror?.();
  assert.equal(playBtn.getAttribute("aria-pressed"), "true", "stale utter.onerror must not stop active speech");
  utterances[0].onend?.();
  assert.equal(dialog.querySelector(".radio-briefing__counter")!.textContent, "2 / 3");

  // 2. 速度変更ボタンで選択済みの reviewDecision が消えないこと
  const approveBtn = decisionBox.children.find((b) => b.dataset.decisionValue === "approve")!;
  approveBtn.onclick!();
  assert.equal(approveBtn.getAttribute("aria-pressed"), "true");
  rateBtn.onclick!();
  const liveApproveBtn = decisionBox.children.find((b) => b.dataset.decisionValue === "approve")!;
  assert.equal(liveApproveBtn.getAttribute("aria-pressed"), "true", "rateBtn must preserve selectedDecision");

  // 3. 古い音声認識インスタンスの onresult が停止後に下書きへ混入しないこと
  dictateBtn.onclick!();
  const staleRec = recognitions[0];
  nextBtn.onclick!();
  prevBtn.onclick!();
  staleRec.onresult?.({ resultIndex: 0, results: [[{ transcript: "古い音声" }]] });
  assert.equal(draftInput.value, "", "stale recognition.onresult must be ignored");

  // 4. 送信中はナビ/音声/やり直し/判断ボタンを無効化し、送信中にダイアログを閉じたら後続 DOM 更新しない
  const approveBtn2 = decisionBox.children.find((b) => b.dataset.decisionValue === "approve")!;
  approveBtn2.onclick!();
  const submitPromise = sendBtn.onclick!() as Promise<void>;
  assert.equal(prevBtn.disabled, true, "prevBtn must be disabled while submitting");
  assert.equal(nextBtn.disabled, true, "nextBtn must be disabled while submitting");
  assert.equal(dictateBtn.disabled, true, "dictateBtn must be disabled while submitting");
  assert.equal(retryBtn.disabled, true, "retryBtn must be disabled while submitting");
  assert.equal(approveBtn2.disabled, true, "decision buttons must be disabled while submitting");
  dialog.close();
  resolveApi();
  await submitPromise;
  assert.equal(apiPayloads.length, 1);
  assert.equal((apiPayloads[0] as { reviewDecision?: string }).reviewDecision, "approve");
  assert.equal(dialog.querySelector(".radio-briefing__counter")!.textContent, "2 / 3");
});

test("bottom-sheet は複数ダイアログをバインドしても MediaQueryList リスナーを1件だけ共有しリークさせない", () => {
  let changeListeners = 0;
  const fakeMql = {
    matches: true,
    addEventListener: (type: string) => {
      if (type === "change") changeListeners++;
    },
    removeEventListener: () => {},
  };
  const body = new FakeElement("body");
  body.setAttribute("data-authenticated", "true");
  const dialogs: FakeElement[] = [];
  for (let i = 0; i < 5; i++) {
    const d = new FakeElement("dialog");
    d.className = "work-dialog";
    dialogs.push(d);
    body.append(d);
  }
  const windowObj: Record<string, unknown> = {};
  const doc = {
    body,
    querySelectorAll: (sel: string) => (sel === "dialog" ? dialogs : []),
    createElement: (tag: string) => new FakeElement(tag),
  };
  runInNewContext(readFileSync("public/live/bottom-sheet.js", "utf8"), {
    window: windowObj,
    document: doc,
    matchMedia: () => fakeMql,
    MutationObserver: class {
      observe() {}
    },
    Element: FakeElement,
    HTMLElement: FakeElement,
    localStorage: makeMemoryStorage(),
  });
  assert.equal(changeListeners, 1, `expected single shared MediaQueryList listener, got ${changeListeners}`);
});

test("push.js は push/test が enabled:false を返したとき端末の PushSubscription を unsubscribe して破棄する", async () => {
  let unsubscribed = 0;
  const subObj = {
    endpoint: "https://fcm.googleapis.com/fcm/send/stale-sub",
    unsubscribe: async () => {
      unsubscribed++;
      return true;
    },
  };
  const panel = new FakeElement("div");
  const buttons: FakeElement[] = [];
  const noteEl = new FakeElement("p");
  noteEl.setAttribute("role", "status");
  const badgeEl = new FakeElement("small");
  const h3 = new FakeElement("h3");
  h3.append(badgeEl);
  const topics = new FakeElement("div");
  topics.id = "push-topics";
  const makeSection = () => {
    const sec = new FakeElement("section");
    const master = new FakeElement("button");
    const toggle = new FakeElement("button");
    const testBtn = new FakeElement("button");
    buttons.push(master, toggle, testBtn);
    sec.append(master, h3, topics, toggle, testBtn, noteEl);
    return sec;
  };
  const ctx: Record<string, unknown> = {
    atob: (s: string) => Buffer.from(s, "base64").toString("binary"),
    document: {
      activeElement: null,
      body: new FakeElement("body"),
      createElement: (tag: string) => (tag === "section" ? makeSection() : new FakeElement(tag)),
    },
    window: { PushManager: {}, Notification: { permission: "granted" } },
    Notification: { permission: "granted" },
    isSecureContext: true,
    matchMedia: () => ({ matches: false }),
    navigator: {
      userAgent: "Linux",
      platform: "Linux",
      maxTouchPoints: 0,
      serviceWorker: {
        getRegistration: async () => ({
          pushManager: { getSubscription: async () => subObj },
        }),
        register: async () => ({}),
        ready: Promise.resolve({}),
      },
    },
    liveBoard: {
      api: async (path: string, _method?: string, body?: Record<string, unknown>) => {
        if (path === "push" && !body) return { publicKey: "AQAB" };
        if (path === "push" && body?.check) return { enabled: true };
        if (path === "push/test") return { enabled: false };
        return { enabled: true };
      },
    },
  };
  runInNewContext(readFileSync("public/live/push.js", "utf8"), ctx);
  const setupPush = ctx.setupPush as (p: FakeElement, title: string) => Promise<void>;
  await setupPush(panel, "Push");
  const testBtn = buttons[2];
  await testBtn.onclick!();
  assert.equal(unsubscribed, 1, "stale browser PushSubscription must be unsubscribed when push/test returns enabled:false");
});

test("todo-binary-swipe の undo で未選択状態へ戻すと taka-clear-review-decision を発火し、model.js が reviewDrafts と editingBoard を保護する", () => {
  const swipeSrc = readFileSync("public/live/todo-binary-swipe.js", "utf8");
  const modelSrc = readFileSync("public/live/model.js", "utf8");

  assert.match(modelSrc, /#cards \[data-binary-pending\]/);
  assert.match(modelSrc, /choices\.addEventListener\("taka-clear-review-decision"/);

  const undoCallbacks: Array<() => void> = [];
  let clearEventFired = 0;
  const deck = new FakeElement("div");
  const form = new FakeElement("form");
  form.className = "reply";
  const choices = new FakeElement("fieldset");
  choices.className = "review-decision";
  choices.addEventListener("taka-clear-review-decision", () => {
    clearEventFired++;
  });
  const radioApprove = new FakeElement("input");
  radioApprove.type = "radio";
  radioApprove.name = "reviewDecision";
  radioApprove.value = "approve";
  choices.append(radioApprove);
  const textarea = new FakeElement("textarea");
  const submitBtn = new FakeElement("button");
  submitBtn.type = "submit";
  form.append(choices, textarea, submitBtn);
  deck.append(form);

  const cards = new FakeElement("div");
  cards.id = "cards";
  cards.append(deck);
  const windowObj: Record<string, unknown> = {
    addEventListener: () => {},
    takaUndo: {
      show: (opts: { onUndo: () => void }) => {
        undoCallbacks.push(opts.onUndo);
      },
    },
  };
  const wrapped = swipeSrc.replace(
    'cards.addEventListener("pointerdown"',
    'window.__testApplyChoice = applyChoice; cards.addEventListener("pointerdown"',
  );
  runInNewContext(wrapped, {
    window: windowObj,
    document: {
      getElementById: () => cards,
      createElement: (t: string) => new FakeElement(t),
      addEventListener: () => {},
    },
    Event: FakeEvent,
    CustomEvent: FakeEvent,
    Element: FakeElement,
  });
  const applyChoiceFn = windowObj.__testApplyChoice as (d: FakeElement, s: Record<string, unknown>, side: string) => void;
  assert.equal(typeof applyChoiceFn, "function");
  applyChoiceFn(deck, { right: { kind: "decision", value: "approve", label: "承認" } }, "right");
  assert.equal(radioApprove.checked, true);
  assert.equal(undoCallbacks.length, 1);
  undoCallbacks[0]();
  assert.equal(radioApprove.checked, false);
  assert.equal(clearEventFired, 1, "undoing binary swipe back to empty radio must notify model.js to clear reviewDrafts");
});

test("desk-monitor は閉鎖やバックグラウンド化後に遅延解決した WakeLockSentinel を即座に release する", async () => {
  let resolveLock!: (sentinel: { release: () => Promise<void> }) => void;
  let releasedCount = 0;
  const body = new FakeElement("body");
  body.setAttribute("data-authenticated", "true");
  const makeDialog = () => {
    const d = new FakeElement("dialog");
    const mk = (tag: string, cls = "", attr = "") => {
      const el = new FakeElement(tag);
      if (cls) el.className = cls;
      if (attr) el.setAttribute(attr, "");
      return el;
    };
    d.append(
      mk("strong", "desk-monitor__time"),
      mk("span", "desk-monitor__date"),
      mk("strong", "", "data-desk-waiting"),
      mk("strong", "", "data-desk-running"),
      mk("strong", "", "data-desk-agents"),
      mk("p", "desk-monitor__status"),
      mk("ul", "desk-monitor__list"),
      mk("button", "desk-monitor__exit", "data-desk-exit"),
    );
    return d;
  };
  const doc = {
    body,
    hidden: false,
    activeElement: null,
    createElement: (tag: string) => (tag === "dialog" ? makeDialog() : new FakeElement(tag)),
    querySelector: () => null,
    addEventListener: () => {},
  };
  const windowObj: Record<string, unknown> = {
    innerWidth: 400,
    innerHeight: 800,
    addEventListener: () => {},
    takaBoard: { overview: () => ({ tasks: [], agents: [] }), snoozed: () => [] },
  };
  runInNewContext(readFileSync("public/live/desk-monitor.js", "utf8"), {
    window: windowObj,
    document: doc,
    navigator: {
      wakeLock: {
        request: () =>
          new Promise((resolve) => {
            resolveLock = resolve;
          }),
      },
    },
    localStorage: makeMemoryStorage(),
    setInterval: () => 1,
    clearInterval: () => {},
  });
  const dm = windowObj.takaDeskMonitor as { open: () => FakeElement; close: () => void };
  dm.open();
  dm.close();
  resolveLock({
    release: async () => {
      releasedCount++;
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(releasedCount, 1, "late-resolved WakeLockSentinel must be released immediately after close");
});

test("annotate.js はデコード中に切り離された ImageBitmap を即 close し、dispose で解放する", async () => {
  let resolveBitmap!: (bm: { width: number; height: number; close: () => void }) => void;
  let closed = 0;
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: () => {}, beginPath: () => {}, arc: () => {}, stroke: () => {} }),
  };
  const form = new FakeElement("form");
  const fieldsHost = new FakeElement("div");
  fieldsHost.setAttribute("data-detailed-fields", "");
  const description = new FakeElement("textarea");
  fieldsHost.append(description);
  form.append(fieldsHost);
  (form as unknown as { elements: Record<string, FakeElement> }).elements = { description };

  const panel = new FakeElement("section");
  const pickerInput = new FakeElement("input") as FakeElement & { files?: unknown[] };
  let createdDivs = 0;
  const makeEl = (tag: string) => {
    if (tag === "div" && createdDivs++ === 0) {
      const cameraBar = new FakeElement("div");
      const cameraBtn = new FakeElement("button");
      cameraBtn.className = "camera-annotate-trigger";
      const cameraInput = new FakeElement("input");
      cameraInput.setAttribute("data-camera-capture", "");
      cameraBar.append(cameraBtn, cameraInput);
      return cameraBar;
    }
    if (tag === "section") {
      const choose = new FakeElement("button");
      choose.setAttribute("data-choose", "");
      const preview = new FakeElement("div");
      preview.className = "drawing-preview";
      const edit = new FakeElement("button");
      edit.className = "drawing-edit";
      const b = new FakeElement("b");
      edit.append(b);
      const output = new FakeElement("output");
      const details = new FakeElement("details");
      details.className = "mark-details";
      details.append(new FakeElement("span"));
      const remove = new FakeElement("button");
      remove.setAttribute("data-clear", "");
      const status = new FakeElement("p");
      status.setAttribute("role", "status");
      const canvasEl = Object.assign(new FakeElement("canvas"), fakeCanvas);
      preview.append(canvasEl, edit, output, details, remove);
      panel.append(choose, pickerInput, preview, status);
      return panel;
    }
    return new FakeElement(tag);
  };
  const ctx: Record<string, unknown> = {
    window: {},
    document: { createElement: makeEl },
    icon: () => "",
    actionIcons: { add: "", edit: "", trash: "" },
    imageEditor: { notes: () => ({ update() {}, reset() {} }) },
    attachmentLimits: { bytes: 12_000_000 },
    attachmentSharing: { headers: {}, notice: "" },
    createImageBitmap: () =>
      new Promise((resolve) => {
        resolveBitmap = resolve;
      }),
  };
  runInNewContext(readFileSync("public/live/annotate.js", "utf8"), ctx);
  const attachDrawing = ctx.attachDrawing as (f: FakeElement) => {
    prepare: () => Promise<unknown>;
    dispose?: () => void;
  };
  const drawing = attachDrawing(form);
  assert.equal(typeof drawing.dispose, "function", "attachDrawing must expose dispose()");

  pickerInput.files = [{ type: "image/png", size: 1024, name: "a.png" }];
  pickerInput.onchange!();
  panel.isConnected = false;
  resolveBitmap({
    width: 100,
    height: 100,
    close: () => {
      closed++;
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(closed, 1, "detached panel must close decoded ImageBitmap immediately");

  panel.isConnected = true;
  pickerInput.files = [{ type: "image/png", size: 1024, name: "b.png" }];
  pickerInput.onchange!();
  resolveBitmap({
    width: 100,
    height: 100,
    close: () => {
      closed++;
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(closed, 1);
  drawing.dispose!();
  assert.equal(closed, 2, "dispose() must close active ImageBitmap");

  const reqSrc = readFileSync("public/live/requests.js", "utf8");
  assert.match(reqSrc, /drawing\?\.dispose\?\.\(\)/);
  assert.match(reqSrc, /else pendingIntakeDraft = null/);
});

test("ambience.js の声試聴は古い utterance の遅延 onerror/onend で新しい試聴を停止・上書きしない", () => {
  const utterances: Array<{ onend?: () => void; onerror?: () => void }> = [];
  class FakeUtterance {
    lang = "";
    pitch = 1;
    rate = 1;
    onend?: () => void;
    onerror?: () => void;
    constructor() {
      utterances.push(this);
    }
  }
  const form = new FakeElement("form");
  form.id = "display-settings";
  const mkSel = (name: string, val: string) => {
    const s = new FakeElement("select") as FakeElement & { options: Array<{ value: string }> };
    s.name = name;
    s.value = val;
    s.options = [{ value: val }];
    return s;
  };
  const mkChk = (name: string) => {
    const i = new FakeElement("input");
    i.name = name;
    i.type = "checkbox";
    return i;
  };
  const companion = mkSel("companion", "hayate");
  const textSize = Object.assign(new FakeElement("input"), { name: "textSize", value: "1", defaultValue: "1" });
  const datalist = new FakeElement("datalist");
  datalist.id = "text-size-stops";
  const opt = Object.assign(new FakeElement("option"), { value: "1", label: "標準" });
  opt.dataset.size = "md";
  opt.dataset.scale = "1";
  datalist.append(opt);
  const textSizeCurrent = new FakeElement("span");
  textSizeCurrent.id = "text-size-current";
  const typePreview = new FakeElement("div");
  typePreview.className = "text-size-preview";
  const output = new FakeElement("output");
  const homePreview = Object.assign(new FakeElement("img"), { src: "" });
  homePreview.setAttribute("data-home-preview", "");
  const homeHelp = new FakeElement("p");
  homeHelp.id = "home-icon-help";
  const previewBtn = new FakeElement("button");
  previewBtn.setAttribute("data-voice-preview", "");
  const btnSpan = new FakeElement("span");
  btnSpan.textContent = "声を試聴";
  previewBtn.append(btnSpan);
  const statusEl = new FakeElement("p");
  statusEl.setAttribute("data-voice-status", "");
  const picker = new FakeElement("div");
  picker.className = "companion-picker";
  const voiceTitle = new FakeElement("strong");
  voiceTitle.setAttribute("data-voice-title", "");
  form.append(
    companion,
    datalist,
    textSize,
    textSizeCurrent,
    typePreview,
    output,
    homePreview,
    homeHelp,
    previewBtn,
    statusEl,
    picker,
    voiceTitle,
  );
  (form as unknown as { elements: Record<string, FakeElement> }).elements = {
    companion,
    theme: mkSel("theme", "auto"),
    region: mkSel("region", "130000"),
    sky: mkSel("sky", "off"),
    landscape: mkSel("landscape", "auto"),
    handedness: mkSel("handedness", "right"),
    shakeAction: mkSel("shakeAction", "off"),
    haptics: mkChk("haptics"),
    homeIcon: mkChk("homeIcon"),
    deskMonitorAuto: mkChk("deskMonitorAuto"),
    gyroParallax: mkChk("gyroParallax"),
    textSize,
  };

  const skyEl = new FakeElement("div");
  const settingsEl = new FakeElement("div");
  settingsEl.id = "settings-content";
  const choice = {
    id: "hayate",
    name: "ハヤテ",
    greeting: "よろしく",
    voice: { label: "爽やか", preset: "zephyr", style: "明るい", previewPitch: 1, previewRate: 1 },
  };
  const ctx: Record<string, unknown> = {
    window: {
      SpeechSynthesisUtterance: FakeUtterance,
      speechSynthesis: { speak: () => {}, cancel: () => {} },
      addEventListener: () => {},
      takaMobileSky: { updateLight: () => {}, refreshPhenomena: () => {} },
      takaCompanion: {
        key: "taka.display.v1",
        homeIcon: false,
        current: choice,
        step: () => choice,
        options: [choice],
        homeScreen: () => ({ appleIcon: "" }),
        apply: () => {},
      },
    },
    document: {
      hidden: false,
      documentElement: new FakeElement("html"),
      body: new FakeElement("body"),
      querySelector: (sel: string) =>
        sel === "#display-settings"
          ? form
          : sel === "#mobile-sky"
            ? skyEl
            : sel === "#settings-content"
              ? settingsEl
              : null,
      createElement: (t: string) => new FakeElement(t),
      addEventListener: () => {},
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
    localStorage: makeMemoryStorage(),
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    liveBoard: { api: async () => ({}) },
    mountBoardChoices: () => {},
    icon: () => "",
    reducedMotion: { matches: false },
  };
  runInNewContext(readFileSync("public/live/ambience.js", "utf8"), ctx);

  previewBtn.dispatchEvent(new FakeEvent("click"));
  assert.equal(utterances.length, 1);
  previewBtn.dispatchEvent(new FakeEvent("click"));
  previewBtn.dispatchEvent(new FakeEvent("click"));
  assert.equal(utterances.length, 2);
  assert.equal(previewBtn.getAttribute("aria-pressed"), "true");

  utterances[0].onerror?.();
  assert.equal(previewBtn.getAttribute("aria-pressed"), "true", "stale preview onerror must not stop new preview");
  assert.match(statusEl.textContent, /試聴中/);
});

test("integrations.js は他モーダルが開いているときや defaultPrevented な Escape で詳細画面を閉じない", async () => {
  const keyListeners: Array<(ev: FakeEvent & { key: string }) => void> = [];
  let openOtherDialog = false;
  const host = new FakeElement("div");
  const heading = new FakeElement("h2");
  heading.append(new FakeElement("small"));
  const primary = new FakeElement("button");
  primary.className = "s-primary";
  const note = new FakeElement("p");
  note.className = "s-note";
  const pickerDialog = new FakeElement("dialog");
  const top = new FakeElement("div");
  top.className = "s-top";
  top.append(new FakeElement("button"));
  const empty = new FakeElement("p");
  empty.id = "integration-empty";
  pickerDialog.append(top, empty);
  host.append(heading, primary, note, pickerDialog);
  const doc = {
    body: new FakeElement("body"),
    createElement: (t: string) => new FakeElement(t),
    querySelector: (sel: string) => (sel === "dialog[open]" && openOtherDialog ? new FakeElement("dialog") : null),
    addEventListener: (type: string, fn: (ev: FakeEvent & { key: string }) => void) => {
      if (type === "keydown") keyListeners.push(fn);
    },
    removeEventListener: () => {},
  };
  const ctx: Record<string, unknown> = {
    window: { addEventListener: () => {} },
    document: doc,
    location: { hash: "#integrations", search: "", pathname: "/app" },
    history: { replaceState: () => {} },
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: "connected", added: true, login: "octo", accounts: [] }),
    }),
    icon: () => "",
    messageLinkIcon: () => new FakeElement("span"),
    arrow: "",
    URL,
  };
  runInNewContext(readFileSync("public/live/integrations.js", "utf8"), ctx);
  const mountIntegrations = ctx.mountIntegrations as (host: FakeElement, pending?: string) => void;
  mountIntegrations(host, "");
  await new Promise((r) => setTimeout(r, 15));

  const detailView = host.querySelector(".integration-detail-view")!;
  const rowBtn = host.querySelector("button.integration-row")!;
  rowBtn.onclick!();
  assert.equal(detailView.hidden, false);

  openOtherDialog = true;
  const ev1 = Object.assign(new FakeEvent("keydown"), { key: "Escape" });
  for (const fn of keyListeners) fn(ev1);
  assert.equal(detailView.hidden, false, "Escape with another open dialog must not close integration detail");

  openOtherDialog = false;
  const ev2 = Object.assign(new FakeEvent("keydown"), { key: "Escape" });
  ev2.preventDefault();
  for (const fn of keyListeners) fn(ev2);
  assert.equal(detailView.hidden, false, "defaultPrevented Escape must not close integration detail");

  const ev3 = Object.assign(new FakeEvent("keydown"), { key: "Escape" });
  for (const fn of keyListeners) fn(ev3);
  assert.equal(detailView.hidden, true);
});

test("voice.js は PTT 録音中に別フィールドの音声入力を開始した場合、旧 PTT の onend で確定入力されない", () => {
  const recs: Array<{
    start: () => void;
    stop: () => void;
    abort: () => void;
    onresult?: (ev: unknown) => void;
    onend?: () => void;
    onerror?: (ev: unknown) => void;
  }> = [];
  class FakeRecognition {
    lang = "";
    interimResults = false;
    continuous = false;
    onresult?: (ev: unknown) => void;
    onend?: () => void;
    onerror?: (ev: unknown) => void;
    start() {}
    stop() {}
    abort() {}
    constructor() {
      recs.push(this);
    }
  }
  const makeAside = () => {
    const aside = new FakeElement("aside");
    const st = new FakeElement("strong");
    st.className = "voice-ptt-hud__status";
    const pv = new FakeElement("p");
    pv.className = "voice-ptt-hud__preview";
    const ht = new FakeElement("small");
    ht.className = "voice-ptt-hud__hint";
    aside.append(st, pv, ht);
    return aside;
  };
  const body = new FakeElement("body");
  const doc = {
    body,
    hidden: false,
    createElement: (t: string) => (t === "aside" ? makeAside() : new FakeElement(t)),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const storage = makeMemoryStorage();
  storage.setItem("taka.voice-consent.v1", "1");
  const ctx: Record<string, unknown> = {
    window: { SpeechRecognition: FakeRecognition, addEventListener: () => {}, removeEventListener: () => {} },
    document: doc,
    localStorage: storage,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    Event: FakeEvent,
    actionIcons: { mic: "", stop: "" },
    setTimeout,
    clearTimeout,
    alert: () => {},
    confirm: () => true,
  };
  runInNewContext(readFileSync("public/live/voice.js", "utf8"), ctx);
  const enableVoice = ctx.enableVoice as (
    field: FakeElement,
    host: FakeElement,
  ) => {
    button: FakeElement;
    startPtt: (id: number, x: number, y: number) => boolean;
  };

  const host1 = new FakeElement("div");
  const field1 = new FakeElement("textarea");
  host1.append(field1);
  body.append(host1);
  const v1 = enableVoice(field1, host1);

  const host2 = new FakeElement("div");
  const field2 = new FakeElement("textarea");
  host2.append(field2);
  body.append(host2);
  const v2 = enableVoice(field2, host2);

  assert.equal(v1.startPtt(1, 0, 0), true);
  assert.equal(recs.length, 1);
  recs[0].onresult?.({ results: [[{ transcript: "途中で中断した文言" }]] });

  v2.button.onclick!();
  assert.equal(recs.length, 2);
  assert.equal(
    v1.button.classList.contains("voice-active"),
    false,
    "starting dictation on another field must immediately abort and clean up prior PTT button state",
  );

  recs[0].onend?.();
  assert.equal(field1.value, "", "superseded PTT session must not commit transcript into field1 on onend");
});

test("hayate.js・model.js・plan-panel.tsx の主要レース/遷移ガードが揃っている", () => {
  const hayateSrc = readFileSync("public/live/hayate.js", "utf8");
  assert.doesNotMatch(hayateSrc, /requestDismiss\(\(\) => \{\s*close\(\);\s*link\.click\(\);\s*\}\)/);
  assert.match(hayateSrc, /const href = link\.getAttribute\("href"\)/);

  const modelSrc = readFileSync("public/live/model.js", "utf8");
  assert.match(modelSrc, /window\.takaOutbox\?\.render\?\.\(\)/);
  assert.match(modelSrc, /dialog\.oncancel\s*=\s*\(?event\)?\s*=>/);
  assert.equal(
    (modelSrc.match(/if \(ticket === learningDialogSeq && dialog\.open\)/g) ?? []).length,
    8,
    "all 4 learning dialog action handlers must guard both success and catch branches with ticket === learningDialogSeq && dialog.open",
  );

  const planPanelSrc = readFileSync("src/app/account/plan-panel.tsx", "utf8");
  assert.match(planPanelSrc, /const invoicesAbortRef = useRef<AbortController \| null>\(null\)/);
  assert.match(planPanelSrc, /const invoicesSeqRef = useRef\(0\)/);
  assert.match(planPanelSrc, /if \(controller\.signal\.aborted \|\| seq !== invoicesSeqRef\.current\) return;/);
});
