import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

class FakeEvent {
  type: string;
  bubbles: boolean;
  detail: unknown;
  defaultPrevented = false;
  target: FakeElement | null = null;
  constructor(type: string, init: { bubbles?: boolean; detail?: unknown } = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.detail = init.detail;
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
  src = "";
  alt = "";
  title = "";
  placeholder = "";
  hidden = false;
  disabled = false;
  checked = false;
  readOnly = false;
  required = false;
  inert = false;
  open = false;
  scrollTop = 0;
  scrollHeight = 100;
  clientHeight = 100;
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  listeners = new Map<string, Array<(ev: FakeEvent) => void>>();
  onclick: ((ev?: unknown) => unknown) | null = null;
  onchange: ((ev?: unknown) => unknown) | null = null;
  oninput: ((ev?: unknown) => unknown) | null = null;
  onsubmit: ((ev?: unknown) => unknown) | null = null;
  onfocusout: ((ev?: unknown) => unknown) | null = null;
  onkeydown: ((ev?: unknown) => unknown) | null = null;
  onpointerdown: ((ev?: unknown) => unknown) | null = null;
  onload: (() => void) | null = null;
  onclose: (() => void) | null = null;
  style = {
    setProperty: () => {},
    removeProperty: () => {},
    width: "",
    height: "",
    minWidth: "",
    left: "",
    top: "",
    bottom: "",
    maxHeight: "",
  };
  private _innerHTML = "";
  private _doc: FakeDocument | null;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => boolean;
    contains: (cls: string) => boolean;
  };

  constructor(tagName = "div", doc: FakeDocument | null = null) {
    this.tagName = tagName.toUpperCase();
    this._doc = doc;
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
    if (this._doc && this === this._doc.body) return true;
    return this.parentElement ? this.parentElement.isConnected : false;
  }

  get childElementCount() {
    return this.children.length;
  }

  get childNodes() {
    return this.children;
  }

  get parentNode() {
    return this.parentElement;
  }

  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(v: string) {
    this._innerHTML = String(v);
    this.children = [];
    for (const m of this._innerHTML.matchAll(/<(span|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
      const child = new FakeElement(m[1], this._doc);
      for (const a of m[2].matchAll(/([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g)) {
        child.setAttribute(a[1], a[2] ?? "");
      }
      child.textContent = m[3].replace(/<[^>]*>/g, "");
      this.append(child);
    }
  }

  get outerHTML() {
    return this._innerHTML;
  }
  set outerHTML(_v: string) {
    this._innerHTML = _v;
  }

  get elements() {
    return {
      namedItem: (name: string) => {
        const found = this.querySelectorAll("input,select,textarea,button").filter((el) => el.name === name);
        if (!found.length) return null;
        if (found.length === 1) return found[0];
        const list = Object.assign([...found], {
          get value() {
            return found.find((r) => r.checked)?.value ?? "";
          },
        });
        return list;
      },
    };
  }

  focus() {
    if (this._doc) this._doc.activeElement = this;
  }
  blur() {
    if (this._doc && this._doc.activeElement === this) this._doc.activeElement = this._doc.body;
  }
  click() {
    this.onclick?.(new FakeEvent("click"));
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.onclose?.();
    this.dispatchEvent(new FakeEvent("close"));
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, right: 120, bottom: 32, width: 120, height: 32 };
  }
  scrollIntoView() {}
  getAnimations() {
    return [];
  }

  cloneNode(deep = false): FakeElement {
    const c = new FakeElement(this.tagName, this._doc);
    c.id = this.id;
    c.className = this.className;
    c.textContent = this.textContent;
    c.value = this.value;
    c.name = this.name;
    c.type = this.type;
    c.src = this.src;
    c.dataset = { ...this.dataset };
    for (const [k, v] of this.attrs) c.attrs.set(k, v);
    if (deep) {
      for (const child of this.children) c.append(child.cloneNode(true));
    }
    return c;
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(value);
    }
  }
  getAttribute(name: string) {
    if (name === "id") return this.id || null;
    if (name === "class") return this.className || null;
    if (name === "name") return this.name || null;
    if (name === "type") return this.type || null;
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
        if (node.parentElement) node.remove();
        node.parentElement = this;
        this.children.push(node);
      } else if (typeof node === "string") {
        this.textContent += node;
      }
    }
  }
  prepend(...nodes: Array<FakeElement | string>) {
    for (const node of [...nodes].reverse()) {
      if (node instanceof FakeElement) {
        if (node.parentElement) node.remove();
        node.parentElement = this;
        this.children.unshift(node);
      } else if (typeof node === "string") {
        this.textContent = node + this.textContent;
      }
    }
  }
  before(...nodes: Array<FakeElement | string>) {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    let offset = 0;
    for (const node of nodes) {
      if (node instanceof FakeElement) {
        if (node.parentElement) node.remove();
        node.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + offset, 0, node);
        offset += 1;
      }
    }
  }
  after(...nodes: Array<FakeElement | string>) {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    let offset = 1;
    for (const node of nodes) {
      if (node instanceof FakeElement) {
        if (node.parentElement) node.remove();
        node.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + offset, 0, node);
        offset += 1;
      }
    }
  }
  replaceChildren(...nodes: Array<FakeElement | string>) {
    for (const ch of this.children) ch.parentElement = null;
    this.children = [];
    this.textContent = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  insertAdjacentHTML(_pos: string, html: string) {
    this._innerHTML += html;
  }
  contains(target: FakeElement | null): boolean {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  addEventListener(type: string, fn: (ev: FakeEvent) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: FakeEvent) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: FakeEvent): boolean {
    if (!ev.target) ev.target = this;
    const list = this.listeners.get(ev.type);
    if (list) for (const fn of list.slice()) fn(ev);
    if (ev.bubbles && this.parentElement) this.parentElement.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }
  matches(selector: string): boolean {
    for (const part of selector.split(",").map((s) => s.trim()).filter(Boolean)) {
      if (matchesSimple(this, part)) return true;
    }
    return false;
  }
  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    return this.parentElement ? this.parentElement.closest(selector) : null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
    const results: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const ch of node.children) {
        if (parts.some((p) => matchesDescendant(ch, p, this))) results.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return results;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimple(el: FakeElement, sel: string): boolean {
  let rest = sel.trim();
  const tagMatch = /^[a-zA-Z0-9_-]+/.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length) {
    if (rest.startsWith("#")) {
      const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(".")) {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const m = /^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
      if (!m) return false;
      const attr = m[1];
      const expected = m[2] ?? m[3] ?? m[4];
      const actual =
        attr === "name"
          ? el.name || el.getAttribute("name")
          : attr === "type"
            ? el.type || el.getAttribute("type")
            : attr === "value"
              ? el.value
              : attr === "open"
                ? el.open
                  ? ""
                  : null
                : attr === "inert"
                  ? el.inert
                    ? ""
                    : null
                  : el.getAttribute(attr) ??
                    (attr.startsWith("data-")
                      ? el.dataset[attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())] ?? null
                      : null);
      if (actual === null || actual === undefined || (attr === "name" && !actual)) return false;
      if (expected !== undefined && actual !== expected) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesDescendant(el: FakeElement, selector: string, root: FakeElement): boolean {
  const tokens = selector.trim().split(/\s+/);
  if (!matchesSimple(el, tokens[tokens.length - 1])) return false;
  let ti = tokens.length - 2;
  let cur = el.parentElement;
  while (ti >= 0 && cur && cur !== root.parentElement) {
    if (matchesSimple(cur, tokens[ti])) ti -= 1;
    cur = cur.parentElement;
  }
  return ti < 0;
}

class FakeDocument {
  body: FakeElement;
  activeElement: FakeElement;
  hidden = false;
  title = "";
  listeners = new Map<string, Array<(ev: FakeEvent) => void>>();
  constructor() {
    this.body = new FakeElement("body", this);
    this.activeElement = this.body;
  }
  createElement(tag: string) {
    return new FakeElement(tag, this);
  }
  createElementNS(_ns: string, tag: string) {
    return new FakeElement(tag, this);
  }
  querySelector(sel: string) {
    return this.body.querySelector(sel);
  }
  querySelectorAll(sel: string) {
    return this.body.querySelectorAll(sel);
  }
  addEventListener(type: string, fn: (ev: FakeEvent) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener() {}
}

function bootModel(options: {
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  online?: boolean;
  outbox?: { enqueue: (entry: unknown) => { ok: boolean }; render?: () => void; flush?: () => void };
} = {}) {
  const doc = new FakeDocument();
  const makeById = (tag: string, id: string, parent = doc.body) => {
    const el = doc.createElement(tag);
    el.id = id;
    parent.append(el);
    return el;
  };
  const todoNotices = makeById("details", "todo-notices");
  const noticeSummary = doc.createElement("summary");
  noticeSummary.append(doc.createElement("b"));
  const noticeAlert = doc.createElement("p");
  noticeAlert.setAttribute("role", "alert");
  noticeAlert.hidden = true;
  const noticeList = doc.createElement("ul");
  noticeList.id = "todo-notice-list";
  const noticeCount = doc.createElement("span");
  noticeCount.id = "todo-notice-count";
  todoNotices.append(noticeSummary, noticeAlert, noticeCount, noticeList);
  makeById("div", "notice-page-list");
  const morning = makeById("div", "morning-report");
  morning.hidden = true;
  makeById("span", "mobile-notice-count");
  makeById("span", "notice-unread");
  makeById("div", "load-state").hidden = true;
  makeById("div", "sent").hidden = true;
  makeById("div", "badge");
  makeById("div", "date");
  makeById("div", "cards");
  makeById("select", "project-filter");
  makeById("select", "status-filter");
  makeById("select", "assignee-filter");
  makeById("select", "schedule-filter");
  makeById("div", "notice-summary");
  makeById("div", "notice-empty");
  makeById("div", "notice-filter-row");
  const searchWrap = doc.createElement("div");
  searchWrap.className = "search";
  searchWrap.append(doc.createElement("select"));
  const pageTasks = makeById("div", "page-tasks");
  pageTasks.append(doc.createElement("h1"));
  doc.body.append(searchWrap);

  const byId = new Map<string, FakeElement>();
  const register = (el: FakeElement) => {
    if (el.id) byId.set("#" + el.id, el);
    for (const c of el.children) register(c);
  };
  register(doc.body);

  const $ = (sel: string) => {
    if (byId.has(sel)) return byId.get(sel)!;
    const found = doc.querySelector(sel);
    if (found) return found;
    if (/^#[a-zA-Z0-9_-]+$/.test(sel)) {
      const stub = doc.createElement("div");
      stub.id = sel.slice(1);
      byId.set(sel, stub);
      return stub;
    }
    return null;
  };
  const $$ = (sel: string) => doc.querySelectorAll(sel);

  const win: Record<string, unknown> = {
    addEventListener: () => {},
    removeEventListener: () => {},
    updateAgentGuide: () => {},
    takaOutbox: options.outbox,
    takaLoading: { setButtonBusy: () => {} },
    takaCompanion: { current: { profile: "", front: "" } },
  };
  const nav = {
    get onLine() {
      return options.online ?? true;
    },
  };
  const loc = {
    hash: "#todo",
    pathname: "/app",
    search: "",
    replace: () => {},
  };
  const ctx: Record<string, unknown> = {
    window: win,
    document: doc,
    navigator: nav,
    location: loc,
    history: { replaceState: () => {}, pushState: () => {} },
    fetch: options.fetchImpl ?? (async () => new Response(JSON.stringify({}), { status: 200 })),
    AbortController,
    AbortSignal,
    Event: FakeEvent,
    CustomEvent: FakeEvent,
    URL,
    Option: class {
      text: string;
      value: string;
      constructor(t: string, v: string) {
        this.text = t;
        this.value = v;
      }
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    $,
    $$,
    taskStatuses: ["pending", "in_progress", "waiting_for_input", "completed", "cancelled"],
    escapeHtml: (s: string) => String(s ?? ""),
    waitingReason: () => null,
    progressChart: () => "",
    todoSendLabel: (action: string) => (action ? action + "して送信" : "送信"),
    phone: { matches: false, addEventListener: () => {} },
    reducedMotion: { matches: true, addEventListener: () => {} },
    rows: [],
    currentPage: "todo",
    detailIsOpen: () => false,
    findTask: () => null,
    showDetail: () => {},
    goBack: () => {},
    refresh: () => {},
    renderTodo: () => {},
    setDate: () => {},
    showMorning: () => {},
    attachRunSteps: () => {},
    clearSendSwipe: () => {},
    advanceCard: async () => {},
    mountBoardChoices: () => {},
    enableVoice: (_field: FakeElement, host: FakeElement) => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "voice-btn";
      btn.value = "";
      host.append(btn);
      return { button: btn };
    },
    revisionImages: { bind: () => {}, clear: () => {}, payload: () => ({}) },
    preferences: { update: () => {}, route: () => {}, boardSettingsState: () => {} },
    renderMessage: (s: string) => s,
    formatTime: (s: string) => s,
    icon: () => "",
    actionIcons: { edit: "", close: "", check: "" },
    link: (r: { id: string }) => "#tasks/" + r.id,
    taskCode: (r: { raw: { number: number } }) => "#" + r.raw.number,
    route: () => {},
    installBoardPullRefresh: () => null,
    installTodoSendSwipe: () => {},
    childProgress: () => new Map(),
    names: [""],
    colors: ["#205bda"],
    palette: ["#205bda"],
    plans: [],
    replies: [],
    questions: [],
    rowsById: new Map(),
    rankQuestions: (items: unknown[]) => items,
    confirm: () => true,
  };
  const res = runInNewContext(
    readFileSync("public/live/model.js", "utf8") + "\n({ liveBoard: window.takaBoard, planLabels })",
    ctx,
  ) as {
    liveBoard: {
      api: (path: string, method?: string, payload?: unknown) => Promise<unknown>;
      sync: (force?: boolean) => Promise<unknown>;
      syncAfterSave: () => Promise<unknown>;
      start: () => void;
      today?: () => string | undefined;
      bindReplyOptions: (form: FakeElement, row: unknown, field: FakeElement, opts?: unknown) => void;
      send: (form: FakeElement, row: unknown, message: string, deck: FakeElement | null) => Promise<void>;
      completeOwn: (form: FakeElement, row: unknown, message: string, deck: FakeElement | null) => Promise<void>;
    };
    planLabels: (t: Record<string, unknown>, full?: boolean, today?: string) => string;
  };
  ctx.liveBoard = res.liveBoard;
  return { doc, todoNotices, noticeList, ...res };
}

test("1. model.js bindReplyOptions は非ラジオ要素フォーカス中や choice/text 質問でも例外を投げず、ラジオは正しくフォーカス復元する", () => {
  const { doc, liveBoard } = bootModel();
  const form = doc.createElement("form");
  const field = doc.createElement("textarea");
  form.append(field);
  doc.body.append(form);

  // (a) デフォルト3択（value="" の通常返信ラジオあり）で音声ボタン(value="")にフォーカスしたまま再バインドしてもラジオへフォーカスを奪わない
  const defaultRow = {
    id: "t-default",
    raw: { latestKind: "question", latestEventId: "q-default", replyOptions: [] },
  };
  liveBoard.bindReplyOptions(form, defaultRow, field);
  const defaultVoiceBtn = form.querySelector(".review-decision .voice-btn")!;
  defaultVoiceBtn.focus();
  liveBoard.bindReplyOptions(form, defaultRow, field);
  const normalRadio = form.querySelector('input[name="reviewDecision"][value=""]')!;
  assert.notEqual(
    doc.activeElement,
    normalRadio,
    "focus on non-radio voice button inside .review-decision must not be hijacked to value='' radio",
  );

  // (b) review 質問のラジオにフォーカスがある状態で choice 質問（ラジオ 0 件）へ再バインドしても Array.from(null) で落ちない
  const reviewRow = {
    id: "t-review",
    raw: { latestKind: "question", latestEventId: "q-review", questionType: "review", replyOptions: [] },
  };
  const choiceRow = {
    id: "t-choice",
    raw: { latestKind: "question", latestEventId: "q-choice", questionType: "choice", replyOptions: ["案A", "案B"] },
  };
  liveBoard.bindReplyOptions(form, reviewRow, field);
  const approveForTransition = form.querySelector('input[name="reviewDecision"][value="approve"]')!;
  approveForTransition.focus();
  assert.doesNotThrow(
    () => liveBoard.bindReplyOptions(form, choiceRow, field),
    "rebinding from review radio focus to choice question (namedItem === null) must not crash",
  );

  // (c) review 質問で radio にフォーカスがある場合は再バインド後も同じ value の radio にフォーカス復元
  liveBoard.bindReplyOptions(form, reviewRow, field);
  const approveBefore = form.querySelector('input[name="reviewDecision"][value="approve"]')!;
  approveBefore.focus();
  liveBoard.bindReplyOptions(form, reviewRow, field);
  const approveAfter = form.querySelector('input[name="reviewDecision"][value="approve"]')!;
  assert.notEqual(approveAfter, approveBefore);
  assert.equal(doc.activeElement, approveAfter, "focused radio must be restored after rebind");
});

test("2. model.js お知らせ既読→元に戻す(Undo)で古い ETag の 304 に阻まれずお知らせが復活する", async () => {
  const notice = {
    kind: "stalled",
    taskId: "t1",
    eventId: "e1",
    taskNumber: 1,
    taskTitle: "停滞タスク",
    agentName: "AI-1",
    occurredAt: "2026-12-26T01:00:00.000Z",
  };
  let serverHasNotice = true;
  let boardGetCount = 0;
  let lastBoardInm: string | null = "unset";
  let undoPosted = false;

  const { doc, todoNotices, liveBoard } = bootModel({
    fetchImpl: async (url, init) => {
      if (url === "/api/tasks/board") {
        boardGetCount += 1;
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const inm = headers["If-None-Match"] ?? null;
        lastBoardInm = inm;
        const etag = serverHasNotice ? '"etag-with-notice"' : '"etag-empty"';
        if (inm && inm === etag) {
          return new Response(null, { status: 304, headers: { ETag: etag } });
        }
        return new Response(
          JSON.stringify({
            boardId: "b1",
            today: "2026-12-26",
            agents: [],
            sharedAgents: [],
            projects: [],
            tasks: [],
            reports: [],
            replies: [],
            schedules: [],
            todoNotices: serverHasNotice ? [notice] : [],
          }),
          { status: 200, headers: { ETag: etag, "Content-Type": "application/json" } },
        );
      }
      if (url === "/api/tasks/todo-notices" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        serverHasNotice = body.read === false;
        if (body.read === false) undoPosted = true;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    },
  });

  liveBoard.start();
  await liveBoard.sync(true);
  assert.equal(todoNotices.hidden, false);

  // 既読にする -> optimistically notices を外した直後の非強制 sync() でも旧 ETag を送らないこと
  const readBtn = doc.createElement("button");
  readBtn.dataset.todoRead = "0";
  todoNotices.append(readBtn);
  doc.hidden = true;
  await todoNotices.onclick!({ target: readBtn });
  assert.equal(todoNotices.hidden, true);
  doc.hidden = false;
  lastBoardInm = "unset";
  await liveBoard.sync(false);
  assert.equal(lastBoardInm, null, "sync after optimistic notice ack must not send stale ETag");

  // Undo ボタンをクリック（作成モーダル等が開いて editingBoard() が真でも sync(true) で強制再取得し通知を復活させる）
  const openEditor = doc.createElement("dialog");
  openEditor.id = "request-editor";
  openEditor.open = true;
  doc.body.append(openEditor);
  const undoBar = doc.body.querySelector(".notice-undo")!;
  assert.ok(undoBar, "undo bar must appear after marking notice read");
  const undoBtn = undoBar.querySelector("button")!;
  lastBoardInm = "unset";
  await undoBtn.onclick!();

  assert.equal(undoPosted, true);
  assert.equal(lastBoardInm, null, "undo sync must not send stale ETag that causes 304");
  assert.equal(todoNotices.hidden, false, "undone notice must reappear immediately");
  assert.ok(boardGetCount >= 3);
});

test("3. model.js api() と fetchBoardResponse() は非 JSON の 502/503 や null JSON で SyntaxError/TypeError を漏らさず構造化エラーにする", async () => {
  let mode: "html-502" | "null-200" | "html-503-board" | "valid-board" | "primitive-200-board" = "html-502";
  const seenBoardIfNoneMatch: Array<string | null> = [];
  const { liveBoard } = bootModel({
    fetchImpl: async (url, init) => {
      if (url === "/api/tasks/board") {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenBoardIfNoneMatch.push(headers["If-None-Match"] ?? null);
        if (mode === "html-503-board") {
          return new Response("<html>503 Service Unavailable</html>", {
            status: 503,
            headers: { "Content-Type": "text/html", "X-Taka-Trace": "trace-board-503" },
          });
        }
        if (mode === "primitive-200-board") {
          return new Response("42", {
            status: 200,
            headers: { "Content-Type": "application/json", ETag: '"corrupt-etag"' },
          });
        }
        return new Response(
          JSON.stringify({
            boardId: "b1",
            today: "2026-12-26",
            agents: [],
            sharedAgents: [],
            projects: [],
            tasks: [],
            reports: [],
            replies: [],
            schedules: [],
            todoNotices: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json", ETag: '"good-etag"' } },
        );
      }
      if (mode === "html-502") {
        return new Response("<html>502 Bad Gateway</html>", {
          status: 502,
          headers: { "Content-Type": "text/html", "X-Taka-Trace": "trace-502" },
        });
      }
      return new Response("null", {
        status: 200,
        headers: { "Content-Type": "application/json", "X-Taka-Trace": "trace-null" },
      });
    },
  });

  // 502 HTML -> SyntaxError ではなく status=502, receipt="trace-502" の構造化 Error
  await assert.rejects(
    liveBoard.api("t1/replies", "POST", { message: "hi" }),
    (err: Error & { status?: number; receipt?: string | null }) => {
      assert.equal(err instanceof SyntaxError, false, "must not leak raw SyntaxError on 502 HTML");
      assert.equal(err.status, 502);
      assert.equal(err.receipt, "trace-502");
      assert.equal(err.message, "操作に失敗しました。");
      return true;
    },
  );

  // 200 "null" -> TypeError（オフライン誤判定の原因）ではなく構造化 Error
  mode = "null-200";
  await assert.rejects(
    liveBoard.api("t1/replies", "POST", { message: "hi" }),
    (err: Error & { status?: number }) => {
      assert.equal(err instanceof TypeError, false, "must not leak TypeError on null JSON payload");
      assert.equal(err.status, 200);
      return true;
    },
  );

  // board 503 HTML -> fetchBoardResponse は非 JSON を安全に扱い sync(true) が false を返す
  mode = "html-503-board";
  assert.equal(await liveBoard.sync(true), false);

  // 正常読み込みで good-etag を保持した後に 200 primitive("42") + corrupt-etag が返っても lastBoardEtag を汚染しない
  mode = "valid-board";
  assert.equal(await liveBoard.sync(true), true);
  mode = "primitive-200-board";
  assert.equal(await liveBoard.sync(false), false);
  mode = "valid-board";
  seenBoardIfNoneMatch.length = 0;
  await liveBoard.sync(false);
  assert.equal(
    seenBoardIfNoneMatch[0],
    '"good-etag"',
    "non-object 200 board payload must fail before overwriting lastBoardEtag",
  );
});

test("4. model.js send() / completeOwn() のオフラインキュー保存時は reviewDecision ラジオ・クリアイベント・input イベントを正しく同期する", async () => {
  const { doc, liveBoard } = bootModel({
    online: false,
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
    outbox: { enqueue: () => ({ ok: true }) },
  });

  // (a) send() offline enqueue
  const form = doc.createElement("form");
  const field = doc.createElement("textarea");
  const submit = doc.createElement("button");
  submit.type = "submit";
  const sendLabel = doc.createElement("span");
  sendLabel.setAttribute("data-send-label", "");
  submit.append(sendLabel);
  form.append(field, submit);
  doc.body.append(form);

  const row = {
    id: "t-off",
    raw: {
      title: "オフライン返信",
      latestKind: "question",
      latestEventId: "q-off",
      version: 2,
      questionType: "review",
      replyOptions: [],
    },
  };
  liveBoard.bindReplyOptions(form, row, field);
  const approve = form.querySelector('input[name="reviewDecision"][value="approve"]')!;
  approve.checked = true;
  approve.onchange!();
  assert.equal(sendLabel.dataset.action, "承認");

  field.value = "オフライン承認メモ";
  let clearFired = false;
  let inputFired = false;
  form.querySelector(".review-decision")!.addEventListener("taka-clear-review-decision", () => {
    clearFired = true;
  });
  field.addEventListener("input", () => {
    inputFired = true;
  });

  await liveBoard.send(form, row, "オフライン承認メモ", null);
  assert.equal(field.value, "");
  assert.equal(approve.checked, false, "reviewDecision radio must be unchecked after offline enqueue");
  assert.equal(clearFired, true, "taka-clear-review-decision must be dispatched after offline enqueue");
  assert.equal(sendLabel.dataset.action, "", "sendLabel action must reset after offline enqueue");
  assert.equal(inputFired, true, "input event must be dispatched on textarea after offline enqueue");

  // (b) completeOwn() offline enqueue
  const ownForm = doc.createElement("form");
  const ownField = doc.createElement("textarea");
  const ownSubmit = doc.createElement("button");
  ownSubmit.type = "submit";
  ownForm.append(ownField, ownSubmit);
  doc.body.append(ownForm);

  let ownInputFired = false;
  ownField.addEventListener("input", () => {
    ownInputFired = true;
  });
  ownField.value = "完了メモ";
  await liveBoard.completeOwn(
    ownForm,
    { id: "t-own", raw: { title: "自分タスク", assignedToMe: true, status: "pending", assignmentVersion: 1 } },
    "完了メモ",
    null,
  );
  assert.equal(ownField.value, "");
  assert.equal(ownInputFired, true, "input event must be dispatched on textarea after offline completeOwn enqueue");
});

test("5. model.js の liveBoard.today() と detail.js の planLabels 呼び出しが当日期限タスクに「今日が期限」を表示する", async () => {
  const { liveBoard, planLabels } = bootModel({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          boardId: "b1",
          today: "2026-12-26",
          agents: [],
          sharedAgents: [],
          projects: [],
          tasks: [],
          reports: [],
          replies: [],
          schedules: [],
          todoNotices: [],
        }),
        { status: 200 },
      ),
  });
  await liveBoard.sync(true);
  assert.equal(typeof liveBoard.today, "function", "liveBoard must expose today()");
  assert.equal(liveBoard.today!(), "2026-12-26");

  const detailCtx = runInNewContext(
    readFileSync("public/live/detail.js", "utf8") + "\n({ openTask })",
    {
      document: {
        querySelector: () => new FakeElement("div"),
        createElement: (t: string) => new FakeElement(t),
      },
      $: () => new FakeElement("div"),
      liveBoard: {
        today: () => "2026-12-26",
        progress: () => null,
        api: async () => ({ events: [], followups: [] }),
        overview: () => ({ agents: [], projects: [] }),
        agentIndex: () => 0,
        agentName: () => "",
        avatar: () => "",
        assignmentButton: () => "",
      },
      planLabels,
      rows: [],
      currentPage: "tasks",
      states: [["未着手", "", ""]],
      statusLabels: { pending: "未着手" },
      priorityLabels: { normal: "通常" },
      escapeHtml: (s: string) => String(s ?? ""),
      renderMessage: (s: string) => s,
      structuredBriefHtml: (_b: unknown, d: string) => d,
      structuredReportHtml: (_r: unknown, m: string) => m,
      withMessageLinkIcons: (s: string) => s,
      formatTime: (s: string) => s,
      icon: () => "",
      actionIcons: { edit: "", close: "" },
      link: (r: { id: string }) => "#tasks/" + r.id,
      statusTag: () => "",
      taskCode: () => "#1",
      URL,
    },
  ) as { openTask: (row: unknown, origin: string) => Promise<void> };
  assert.equal(typeof detailCtx.openTask, "function");

  // detail.js 内の planLabels 呼び出しが liveBoard.today?.() を第3引数として渡すことを検証
  const detailSrc = readFileSync("public/live/detail.js", "utf8");
  const planLabelCalls = detailSrc.match(/planLabels\([^)]+\)/g) ?? [];
  assert.ok(planLabelCalls.length >= 1);
  assert.ok(
    planLabelCalls.every((call) => call.includes("liveBoard.today")),
    `detail.js planLabels call must pass liveBoard.today?.() (got: ${planLabelCalls.join(", ")})`,
  );
  // 実際に planLabels に liveBoard.today() を渡した出力が「今日が期限」になることも検証
  const html = planLabels(
    { status: "pending", priority: "normal", dueOn: liveBoard.today!(), overdue: false, id: "t-due" },
    true,
    liveBoard.today!(),
  );
  assert.match(html, /class="plan-label deadline today">今日が期限 2026\/12\/26</);
});

test("6. detail.js bindFollowups は提案承認後に liveBoard.sync() ではなく liveBoard.syncAfterSave() を呼ぶ", async () => {
  let syncCalls = 0;
  let syncAfterSaveCalls = 0;
  const doc = new FakeDocument();
  const w02 = doc.createElement("div");
  w02.id = "w02";
  doc.body.append(w02);
  const detailCtx = runInNewContext(
    readFileSync("public/live/collaboration.js", "utf8") + "\n" +
      readFileSync("public/live/detail.js", "utf8") + "\n({ bindFollowups })",
    {
      document: doc,
      liveBoard: {
        boardId: () => "b1",
        api: async () => ({ decision: "approved", createdTaskId: "child-1" }),
        sync: async () => {
          syncCalls += 1;
        },
        syncAfterSave: async () => {
          syncAfterSaveCalls += 1;
        },
      },
      escapeHtml: (s: string) => String(s ?? ""),
      renderMessage: (s: string) => s,
      formatTime: (s: string) => s,
      icon: () => "",
      rows: [],
      link: (r: { id: string }) => "#tasks/" + r.id,
      statusLabels: { pending: "未着手" },
      priorityLabels: { normal: "通常" },
      taskCode: () => "#1",
    },
  ) as {
    bindFollowups: (
      task: Record<string, unknown>,
      root: FakeElement,
      onVote?: (d: string) => void,
    ) => void;
  };

  const root = doc.createElement("div");
  const section = doc.createElement("section");
  section.className = "followup-section";
  const card = doc.createElement("article");
  card.dataset.followupId = "fp-1";
  const btn = doc.createElement("button");
  btn.dataset.followupDecision = "approve";
  const alertEl = doc.createElement("p");
  alertEl.setAttribute("role", "alert");
  alertEl.hidden = true;
  card.append(btn, alertEl);
  section.append(card);
  root.append(section);
  doc.body.append(root);

  const proposal = { id: "fp-1", title: "後続作業", decision: null };
  let voted: string | null = null;
  detailCtx.bindFollowups({ id: "t1", followupProposals: [proposal] }, root, (d) => {
    voted = d;
  });

  await section.onclick!({ target: btn });
  assert.equal(voted, "approved");
  assert.equal(syncAfterSaveCalls, 1, "bindFollowups must call liveBoard.syncAfterSave()");
  assert.equal(syncCalls, 0, "bindFollowups must not call plain liveBoard.sync()");
});

function attachHayateBootDom(doc: FakeDocument) {
  const nav = doc.createElement("nav");
  const orb = doc.createElement("a");
  orb.className = "home-icon";
  nav.append(orb);
  const actions = doc.createElement("div");
  actions.className = "header-actions";
  const profile = doc.createElement("button");
  profile.id = "profile";
  actions.append(profile);
  doc.body.append(nav, actions);
}

test("7. hayate.js hayateAttachmentDraft は prepareHayateImage 完了まで busy() === true を維持し undefined URL 送信を防ぐ", async () => {
  const doc = new FakeDocument();
  attachHayateBootDom(doc);
  const dialog = doc.createElement("dialog");
  const form = doc.createElement("form");
  const field = doc.createElement("textarea");
  const pick = doc.createElement("button");
  pick.className = "hayate-attach-button";
  const select = doc.createElement("input");
  select.type = "file";
  select.className = "hayate-attach-input";
  const list = doc.createElement("ul");
  list.className = "hayate-attach-list";
  const error = doc.createElement("p");
  error.className = "hayate-attach-error";
  form.append(pick, select, list, error, field);
  dialog.append(form);
  doc.body.append(dialog);

  let resolvePrepare!: (v: { name: string; media: string; file: Blob }) => void;
  let markPrepareStarted!: () => void;
  const prepareStarted = new Promise<void>((r) => {
    markPrepareStarted = r;
  });
  const preparePromise = new Promise<{ name: string; media: string; file: Blob }>((r) => {
    resolvePrepare = r;
  });
  let changedCalls = 0;
  let onAttachmentChange: (() => void) | null = null;
  form.addEventListener("hayate:attachments", () => {
    changedCalls += 1;
    onAttachmentChange?.();
  });

  class FakeFileReader {
    result = "";
    onload: (() => void) | null = null;
    onerror: ((err: unknown) => void) | null = null;
    readAsDataURL() {
      this.result = "data:image/png;base64,AAAA";
      queueMicrotask(() => this.onload?.());
    }
  }

  const hayateSrc =
    readFileSync("public/live/hayate.js", "utf8") +
    "\nprepareHayateImage = __mockPrepareHayateImage;\n({ hayateAttachmentDraft })";
  const ctx = runInNewContext(hayateSrc, {
    document: doc,
    window: { addEventListener: () => {}, takaCompanion: { current: { name: "ハヤテ" } } },
    crypto: globalThis.crypto,
    Event: FakeEvent,
    FileReader: FakeFileReader,
    Uint8Array,
    Promise,
    __mockPrepareHayateImage: () => {
      markPrepareStarted();
      return preparePromise;
    },
    imageEditor: { memoEntries: () => [], open: () => dialog },
    actionIcons: { close: "x", edit: "e", add: "+" },
  }) as {
    hayateAttachmentDraft: (form: FakeElement) => {
      add: (files: unknown[]) => void;
      busy: () => boolean;
      pending: () => Array<{ url?: string }>;
    };
  };

  const att = ctx.hayateAttachmentDraft(form);

  const fakeFile = {
    name: "screen.png",
    type: "image/png",
    size: 16,
    arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
  };
  (select as unknown as { files: unknown[] }).files = [fakeFile];
  select.onchange!();

  // prepareFiles のハッシュ計算が終わり prepareHayateImage が呼ばれた直後（未解決）まで決定論的に待機
  await prepareStarted;
  // add() の additions.finally() マイクロタスクを完全に排出させる
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.equal(att.pending().length, 1);
  assert.equal(att.pending()[0].url, undefined);
  assert.equal(
    att.busy(),
    true,
    "attachments.busy() must remain true while prepareHayateImage / hayatePreviewUrl is still in flight",
  );

  // prepareHayateImage が完了すれば busy() が false に戻り URL も揃う
  const beforeChanged = changedCalls;
  const settled = new Promise<void>((resolve) => {
    onAttachmentChange = () => {
      if (!att.busy()) {
        onAttachmentChange = null;
        resolve();
      }
    };
  });
  resolvePrepare({ name: "screen.png", media: "image/png", file: new Blob([new Uint8Array([1])]) });
  await settled;
  assert.equal(att.busy(), false);
  assert.equal(att.pending()[0].url, "data:image/png;base64,AAAA");
  assert.ok(changedCalls > beforeChanged, "hayate:attachments must fire once image preparation settles");
});

test("8. hayate.js discardPreview() はテキストのみの未送信ターンでも failedUpload=true を立てて履歴汚染を防ぐ", () => {
  const doc = new FakeDocument();
  attachHayateBootDom(doc);
  const dialog = doc.createElement("dialog");
  dialog.open = true;
  const sky = doc.createElement("div");
  sky.className = "ask-sky";
  const bird = doc.createElement("div");
  bird.className = "ask-bird";
  sky.append(bird);
  const section = doc.createElement("section");
  const past = doc.createElement("div");
  past.className = "hayate-chat-history";
  const current = doc.createElement("div");
  current.className = "hayate-current";
  const prompt = doc.createElement("p");
  prompt.className = "hayate-chat-prompt";
  const answer = doc.createElement("div");
  answer.className = "hayate-answer";
  current.append(prompt, answer);
  section.append(past, current);
  const form = doc.createElement("form");
  dialog.append(sky, section, form);
  doc.body.append(dialog);

  const ctx = runInNewContext(
    readFileSync("public/live/hayate.js", "utf8") + "\n({ hayateChat })",
    {
      document: doc,
      window: { addEventListener: () => {}, takaCompanion: { current: { name: "ハヤテ" } } },
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
      reducedMotion: { matches: true, addEventListener: () => {}, removeEventListener: () => {} },
      setChatText: (el: FakeElement, text: string) => {
        el.textContent = text;
      },
      hayateContextIcons: { chevron: "" },
    },
  ) as {
    hayateChat: (
      dialog: FakeElement,
      section: FakeElement,
      answer: FakeElement,
      companion: unknown,
    ) => {
      start: (text: string, retry: boolean, urls: string[], contexts?: unknown[]) => FakeElement;
      discardPreview: () => void;
    };
  };

  const chat = ctx.hayateChat(dialog, section, answer, { profile: "" });
  // テキストのみのターンを開始（画像なし・コンテキストチップなし）
  chat.start("未送信のまま失敗したテキスト質問", false, [], []);
  answer.textContent = "今は相棒 AI に接続できません。";
  // 失敗時にプレビュー破棄
  chat.discardPreview();
  // 別の文言で再送信開始 -> 先ほどの未送信ターンが .hayate-chat-history に退避されてはならない
  chat.start("新しく送信する質問", false, [], []);

  const historyTurns = section.querySelectorAll(".hayate-chat-history .hayate-chat-turn");
  assert.equal(
    historyTurns.length,
    0,
    "failed text-only unsent turn must not be archived into .hayate-chat-history",
  );
});

test("9. project-choice.js は遅延ロード前に setValue された projectId を保持し、hayate.js は接続不可時にプロジェクトを早期固定しない", () => {
  const doc = new FakeDocument();
  const pickerEl = doc.createElement("div");
  const trigger = doc.createElement("button");
  trigger.setAttribute("role", "combobox");
  const iconEl = doc.createElement("span");
  iconEl.className = "ask-project-icon";
  const nameEl = doc.createElement("span");
  nameEl.className = "ask-project-name";
  trigger.append(iconEl, nameEl);
  const listbox = doc.createElement("div");
  listbox.setAttribute("role", "listbox");
  listbox.hidden = true;
  const tpl = doc.createElement("template");
  const tplContent = doc.createElement("svg");
  tplContent.append(doc.createElement("path"));
  (tpl as unknown as { content: FakeElement }).content = tplContent;
  pickerEl.append(trigger, listbox, tpl);
  doc.body.append(pickerEl);

  const ctx = runInNewContext(
    readFileSync("public/live/project-choice.js", "utf8") + "\n({ mountProjectChoice })",
    {
      document: doc,
      window: {
        addEventListener: () => {},
        innerWidth: 1280,
        innerHeight: 800,
      },
      Event: FakeEvent,
      icon: () => "",
    },
  ) as {
    mountProjectChoice: (
      el: FakeElement,
      opts?: { unsetName?: string; value?: string },
    ) => {
      update: (options: Array<{ id: string; name: string; color?: string }>, preferred?: string) => void;
      setValue: (id: string) => void;
      value: () => { id: string; name: string };
    };
  };

  // (a) プロジェクト一覧ロード前に consultation.projectId を setValue -> 後から update() されても選択を復元
  const picker = ctx.mountProjectChoice(pickerEl, { unsetName: "指定なし" });
  picker.setValue("proj-important");
  assert.equal(picker.value().id, "");

  picker.update([
    { id: "proj-other", name: "別案件", color: "#228b22" },
    { id: "proj-important", name: "重要案件", color: "#205bda" },
  ]);
  assert.equal(
    picker.value().id,
    "proj-important",
    "setValue before options load must apply once projects arrive via update()",
  );
  assert.equal(picker.value().name, "重要案件");

  // 明示的に ""（指定なし）へ戻した後の再 update() では "proj-important" に戻らない
  picker.setValue("");
  picker.update([
    { id: "proj-other", name: "別案件", color: "#228b22" },
    { id: "proj-important", name: "重要案件", color: "#205bda" },
  ]);
  assert.equal(picker.value().id, "", "explicit reset to empty must clear pendingId");

  // (b) hayate.js: bindBoard が showProjects(data) を呼び、form.onsubmit は !data / !hayateUsesGemini 検証より後にプロジェクトを固定する
  const hayateSrc = readFileSync("public/live/hayate.js", "utf8");
  const bindBoardStart = hayateSrc.indexOf("function bindBoard(data)");
  const bindBoardEnd = hayateSrc.indexOf("function showResult(", bindBoardStart);
  const bindBoardBody = hayateSrc.slice(bindBoardStart, bindBoardEnd);
  assert.match(bindBoardBody, /showProjects\(data\);/, "bindBoard(data) must call showProjects(data)");

  const onsubmitStart = hayateSrc.indexOf("form.onsubmit = async event =>");
  const geminiCheckIdx = hayateSrc.indexOf("if (!data.hayateUsesGemini)", onsubmitStart);
  const sendingTrueIdx = hayateSrc.indexOf("sending = true;", onsubmitStart);
  const beforeGemini = hayateSrc.slice(onsubmitStart, geminiCheckIdx);
  const betweenGeminiAndSending = hayateSrc.slice(geminiCheckIdx, sendingTrueIdx);
  assert.doesNotMatch(
    beforeGemini,
    /selectedProject\s*=\s*projectPicker\.value\(\)|lockProjectForSession\(\)/,
    "form.onsubmit must not lock selectedProject before initialRead / !data / !data.hayateUsesGemini checks",
  );
  assert.match(
    betweenGeminiAndSending,
    /lockProjectForSession\(\)/,
    "form.onsubmit must lock project via lockProjectForSession() only after board and Gemini availability are confirmed",
  );
  assert.match(
    hayateSrc.slice(onsubmitStart, geminiCheckIdx),
    /waitingBoard\s*=\s*true/,
    "form.onsubmit must track waitingBoard while awaiting initialRead() so aborted waits discard preview cleanly",
  );
});
