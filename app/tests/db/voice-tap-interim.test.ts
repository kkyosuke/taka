import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

type ResultItem = { 0: { transcript: string }; isFinal?: boolean };
type RecognitionEvent = { resultIndex?: number; results: ResultItem[] };

type FakeRecognitionInstance = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  startCalls: number;
  stopCalls: number;
  abortCalls: number;
  onresult?: ((event: RecognitionEvent) => void) | null;
  onerror?: ((event: { error: string }) => void) | null;
  onend?: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

type ScheduledTimer = {
  id: number;
  fn: () => void;
  delay: number;
  cleared: boolean;
};

type VoiceApi = {
  TAP_STOP_FALLBACK_MS: number;
  extractVoiceTranscript: (results: ResultItem[] | null | undefined) => string;
};

function createTapVoiceHarness(options: {
  initialValue?: string;
  maxLength?: number;
  inHayate?: boolean;
  initialDictated?: boolean;
  stopThrows?: boolean;
  startThrows?: boolean;
  syncEndOnStop?: boolean;
} = {}) {
  const recs: FakeRecognitionInstance[] = [];
  const alerts: string[] = [];
  const timers: ScheduledTimer[] = [];
  let nextTimerId = 1;

  class FakeRecognition implements FakeRecognitionInstance {
    lang = "";
    interimResults = false;
    continuous = false;
    startCalls = 0;
    stopCalls = 0;
    abortCalls = 0;
    onresult: ((event: RecognitionEvent) => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;

    constructor() {
      recs.push(this);
    }
    start() {
      this.startCalls++;
      if (options.startThrows) throw new Error("start failed");
    }
    stop() {
      this.stopCalls++;
      if (options.stopThrows) throw new Error("stop failed");
      if (options.syncEndOnStop) this.onend?.();
    }
    abort() {
      this.abortCalls++;
    }
  }

  class FakeEvent {
    type: string;
    bubbles: boolean;
    constructor(type: string, init?: { bubbles?: boolean }) {
      this.type = type;
      this.bubbles = Boolean(init?.bubbles);
    }
  }

  const buttonClasses = new Set<string>();
  const buttonAttrs = new Map<string, string>();
  const buttonListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const button: Record<string, unknown> = {
    type: "",
    className: "",
    innerHTML: "",
    title: "",
    classList: {
      add: (c: string) => buttonClasses.add(c),
      remove: (c: string) => buttonClasses.delete(c),
      toggle: (c: string, force?: boolean) => (force ? buttonClasses.add(c) : buttonClasses.delete(c)),
      contains: (c: string) => buttonClasses.has(c),
    },
    setAttribute: (k: string, v: string) => buttonAttrs.set(k, v),
    getAttribute: (k: string) => buttonAttrs.get(k) ?? null,
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      const list = buttonListeners.get(type) ?? [];
      list.push(fn);
      buttonListeners.set(type, list);
    },
    closest: () => null,
  };

  const makeAside = () => {
    const status = { textContent: "" };
    const preview = { textContent: "", classList: { toggle() {} } };
    const hint = { textContent: "" };
    return {
      className: "",
      dataset: {} as Record<string, string>,
      innerHTML: "",
      setAttribute() {},
      remove() {},
      querySelector: (sel: string) => {
        if (sel === ".voice-ptt-hud__status") return status;
        if (sel === ".voice-ptt-hud__preview") return preview;
        if (sel === ".voice-ptt-hud__hint") return hint;
        return null;
      },
    };
  };

  const fieldListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const formListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const documentListeners = new Map<string, Set<(...args: unknown[]) => void>>();

  let inputEvents = 0;
  const form = {
    addEventListener(type: string, fn: (...args: unknown[]) => void) {
      let set = formListeners.get(type);
      if (!set) {
        set = new Set();
        formListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      formListeners.get(type)?.delete(fn);
    },
    emit(type: string) {
      for (const fn of Array.from(formListeners.get(type) ?? [])) fn();
    },
  };

  const field = {
    isConnected: true,
    readOnly: false,
    disabled: false,
    value: options.initialValue ?? "",
    maxLength: options.maxLength ?? -1,
    dataset: (options.initialDictated ? { dictated: "true" } : {}) as Record<string, string>,
    form,
    closest: (sel: string) => (options.inHayate && sel === ".hayate-ask" ? {} : null),
    getClientRects: () => [{}],
    addEventListener(type: string, fn: (...args: unknown[]) => void) {
      let set = fieldListeners.get(type);
      if (!set) {
        set = new Set();
        fieldListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      fieldListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event: FakeEvent) {
      if (event.type === "input") inputEvents++;
      for (const fn of Array.from(fieldListeners.get(event.type) ?? [])) fn(event);
      return true;
    },
  };

  const host = {
    closest: (sel: string) => (options.inHayate && sel === ".hayate-ask" ? {} : null),
    querySelector: () => null,
    append() {},
  };

  const doc = {
    body: { append() {} },
    hidden: false,
    createElement: (tag: string) => (tag === "aside" ? makeAside() : button),
    addEventListener(type: string, fn: (...args: unknown[]) => void) {
      let set = documentListeners.get(type);
      if (!set) {
        set = new Set();
        documentListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      documentListeners.get(type)?.delete(fn);
    },
    emit(type: string) {
      for (const fn of Array.from(documentListeners.get(type) ?? [])) fn();
    },
  };

  const storageData = new Map<string, string>([["taka.voice-consent.v1", "1"]]);
  const storage = {
    getItem: (key: string) => storageData.get(key) ?? null,
    setItem: (key: string, value: string) => storageData.set(key, String(value)),
  };

  const windowObj: Record<string, unknown> = {
    SpeechRecognition: FakeRecognition,
    addEventListener(type: string, fn: (...args: unknown[]) => void) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      windowListeners.get(type)?.delete(fn);
    },
  };

  const fakeSetTimeout = (fn: () => void, delay = 0) => {
    const entry: ScheduledTimer = { id: nextTimerId++, fn, delay, cleared: false };
    timers.push(entry);
    return entry.id;
  };
  const fakeClearTimeout = (id: number | null | undefined) => {
    const entry = timers.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  };

  const ctx: Record<string, unknown> = {
    window: windowObj,
    document: doc,
    localStorage: storage,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    Event: FakeEvent,
    actionIcons: { mic: "<svg>mic</svg>", stop: "<svg>stop</svg>" },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    alert: (msg: string) => alerts.push(msg),
    confirm: () => true,
  };

  runInNewContext(readFileSync("public/live/voice.js", "utf8") + "\nthis.__enableVoice = enableVoice;", ctx);
  const enableVoice = ctx.__enableVoice as (
    f: typeof field,
    h: typeof host,
  ) => {
    button: typeof button;
    startPtt: (id: number, x: number, y: number) => boolean;
  };
  const controller = enableVoice(field, host);

  return {
    api: windowObj.takaVoicePtt as VoiceApi,
    controller,
    button,
    field,
    form,
    doc,
    recs,
    alerts,
    timers,
    get inputEvents() {
      return inputEvents;
    },
    click: () => (button.onclick as () => void)(),
    isRecording: () => buttonClasses.has("voice-active"),
    userType: (nextValue: string) => {
      field.value = nextValue;
      field.dispatchEvent(new FakeEvent("input", { bubbles: true }));
    },
    flushTimers: () => {
      for (const t of Array.from(timers)) {
        if (!t.cleared) {
          t.cleared = true;
          t.fn();
        }
      }
    },
  };
}

test("extractVoiceTranscript は通常の中間・確定連結と iOS Safari の累積重複配列を両方正しく処理する", () => {
  const { api } = createTapVoiceHarness();

  assert.equal(api.extractVoiceTranscript(null), "");
  assert.equal(api.extractVoiceTranscript([]), "");
  // Standard final + interim concatenation
  assert.equal(
    api.extractVoiceTranscript([
      { 0: { transcript: "明日" }, isFinal: true },
      { 0: { transcript: "確認し" }, isFinal: false },
    ]),
    "明日確認し",
  );
  // Intentional repeated spoken phrases (both final) must NOT be deduplicated
  assert.equal(
    api.extractVoiceTranscript([
      { 0: { transcript: "テスト" }, isFinal: true },
      { 0: { transcript: "テスト" }, isFinal: true },
    ]),
    "テストテスト",
  );
  // iOS Safari cumulative interim array quirk (each result contains full transcript so far)
  assert.equal(
    api.extractVoiceTranscript([
      { 0: { transcript: "あした" }, isFinal: false },
      { 0: { transcript: "あした確認" }, isFinal: false },
      { 0: { transcript: "あした確認します" }, isFinal: true },
    ]),
    "あした確認します",
  );
  // Legacy mock without isFinal
  assert.equal(api.extractVoiceTranscript([{ 0: { transcript: "公開します" } }]), "公開します");
  // Multi-chunk mock (like push-to-talk-voice.spec.ts)
  assert.equal(
    api.extractVoiceTranscript([
      { 0: { transcript: "トップページの余白を" }, isFinal: false },
      { 0: { transcript: "調整してください" }, isFinal: true },
    ]),
    "トップページの余白を調整してください",
  );
});

test("タップ音声入力は interimResults=true で中間結果をリアルタイム反映し、変換修正や確定でも重複しない", () => {
  const h = createTapVoiceHarness({ initialValue: "明日：", inHayate: true });

  h.click();
  assert.equal(h.isRecording(), true);
  assert.equal(h.recs.length, 1);
  assert.equal(h.recs[0].lang, "ja-JP");
  assert.equal(h.recs[0].interimResults, true);
  assert.equal(h.recs[0].continuous, false);

  // 1st interim chunk arrives immediately while user is speaking
  h.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "かいに" }, isFinal: false }],
  });
  assert.equal(h.field.value, "明日：かいに");
  assert.equal(h.field.dataset.dictated, "true");
  assert.equal(h.inputEvents, 1);

  // Revised interim chunk (kanji conversion) replaces interim text without duplicating
  h.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "会議の資料を確認" }, isFinal: false }],
  });
  assert.equal(h.field.value, "明日：会議の資料を確認");
  assert.equal(h.inputEvents, 2);

  // Duplicate identical text does not fire redundant input events
  h.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "会議の資料を確認" }, isFinal: true }],
  });
  assert.equal(h.field.value, "明日：会議の資料を確認");
  assert.equal(h.inputEvents, 2);

  // iOS Safari cumulative results array
  h.recs[0].onresult?.({
    resultIndex: 1,
    results: [
      { 0: { transcript: "会議の資料を確認" }, isFinal: false },
      { 0: { transcript: "会議の資料を確認します" }, isFinal: true },
    ],
  });
  assert.equal(h.field.value, "明日：会議の資料を確認します");
  assert.equal(h.inputEvents, 3);

  h.recs[0].onend?.();
  assert.equal(h.isRecording(), false);
  assert.equal(h.field.value, "明日：会議の資料を確認します");

  // Second tap appends cleanly after prior dictation
  h.click();
  assert.equal(h.recs.length, 2);
  h.recs[1].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "。" }, isFinal: true }],
  });
  h.recs[1].onend?.();
  assert.equal(h.field.value, "明日：会議の資料を確認します。");
});

test("停止タップ後に Safari が onend を返さない場合はフォールバックで確定解除し、2回目タップで即時終了する", () => {
  // Case 1: stop() does not fire onend -> fallback timer cleans up and preserves live transcript
  const h1 = createTapVoiceHarness({ initialValue: "メモ：" });
  h1.click();
  h1.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "夕方までに共有" }, isFinal: false }],
  });
  assert.equal(h1.field.value, "メモ：夕方までに共有");

  h1.click(); // First stop tap calls stop() and arms fallback timer
  assert.equal(h1.recs[0].stopCalls, 1);
  assert.equal(h1.isRecording(), true);
  assert.equal(h1.timers.length, 1);
  assert.equal(h1.timers[0].delay, h1.api.TAP_STOP_FALLBACK_MS);
  assert.equal(h1.timers[0].delay > 0, true);

  // Late final result arriving before fallback still updates cleanly
  h1.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "夕方までに共有します" }, isFinal: true }],
  });
  assert.equal(h1.field.value, "メモ：夕方までに共有します");

  // Safari hangs without firing onend -> fallback aborts and cleans up
  h1.flushTimers();
  assert.equal(h1.recs[0].abortCalls, 1);
  assert.equal(h1.isRecording(), false);
  assert.equal(h1.field.value, "メモ：夕方までに共有します");

  // Stale onresult after cleanup is ignored
  h1.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "遅延イベント" }, isFinal: true }],
  });
  assert.equal(h1.field.value, "メモ：夕方までに共有します");

  // Case 2: second stop tap while waiting immediately aborts and cleans up
  const h2 = createTapVoiceHarness();
  h2.click();
  h2.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "即時停止テスト" }, isFinal: false }],
  });
  h2.click(); // 1st stop tap -> stop()
  assert.equal(h2.recs[0].stopCalls, 1);
  assert.equal(h2.isRecording(), true);
  h2.click(); // 2nd stop tap -> immediate abort + finish
  assert.equal(h2.recs[0].abortCalls, 1);
  assert.equal(h2.isRecording(), false);
  assert.equal(h2.field.value, "即時停止テスト");

  // Case 3: stop() throws -> finishes cleanly without leaking active state
  const h3 = createTapVoiceHarness({ stopThrows: true });
  h3.click();
  h3.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "例外時保持" }, isFinal: false }],
  });
  h3.click();
  assert.equal(h3.isRecording(), false);
  assert.equal(h3.field.value, "例外時保持");

  // Case 4: normal sync onend on stop() does not schedule a dangling timer
  const h4 = createTapVoiceHarness({ syncEndOnStop: true });
  h4.click();
  h4.click();
  assert.equal(h4.isRecording(), false);
  assert.equal(h4.timers.length, 0);
});

test("文字数上限を超えた場合は既存入力と dictated 状態を復元して録音を止め、通知は1回だけ表示する", () => {
  const h = createTapVoiceHarness({ initialValue: "既存", maxLength: 5, inHayate: true, initialDictated: false });
  h.click();

  // Within limit: 2 + 2 = 4 <= 5
  h.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "あい" }, isFinal: false }],
  });
  assert.equal(h.field.value, "既存あい");
  assert.equal(h.field.dataset.dictated, "true");
  assert.equal(h.alerts.length, 0);

  // Exceeds limit: 2 + 4 = 6 > 5 -> rollback to baseValue, abort, alert once
  h.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "あいうえ" }, isFinal: false }],
  });
  assert.equal(h.field.value, "既存");
  assert.equal(h.field.dataset.dictated, undefined);
  assert.equal(h.isRecording(), false);
  assert.equal(h.recs[0].abortCalls, 1);
  assert.deepEqual(h.alerts, ["文字数の上限を超えるため追加できません。"]);

  // Further late result after overflow does not alert again or mutate value
  h.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "あいうえお" }, isFinal: true }],
  });
  assert.equal(h.field.value, "既存");
  assert.equal(h.alerts.length, 1);
});

test("録音中の手動編集・タブ非表示・フォーム送信・no-speech エラーを安全に処理する", () => {
  // 1. User manually edits field during live dictation -> stops dictation without overwriting user's edit
  const h1 = createTapVoiceHarness({ initialValue: "先頭：" });
  h1.click();
  h1.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "仮テキスト" }, isFinal: false }],
  });
  assert.equal(h1.field.value, "先頭：仮テキスト");

  h1.userType("先頭：手動修正済み");
  assert.equal(h1.isRecording(), false);
  assert.equal(h1.recs[0].abortCalls, 1);
  // Stale result must not overwrite user's manual edit
  h1.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "古い認識結果" }, isFinal: true }],
  });
  assert.equal(h1.field.value, "先頭：手動修正済み");

  // 2. Document becomes hidden -> aborts recording safely while keeping already-applied text
  const h2 = createTapVoiceHarness();
  h2.click();
  h2.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "画面切替前" }, isFinal: false }],
  });
  h2.doc.hidden = true;
  h2.doc.emit("visibilitychange");
  assert.equal(h2.isRecording(), false);
  assert.equal(h2.recs[0].abortCalls, 1);
  assert.equal(h2.field.value, "画面切替前");

  // 3. Form submit during dictation -> preserves text and stops recognition
  const h3 = createTapVoiceHarness();
  h3.click();
  h3.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "送信直前の発話" }, isFinal: false }],
  });
  h3.form.emit("submit");
  assert.equal(h3.isRecording(), false);
  assert.equal(h3.recs[0].abortCalls, 1);
  assert.equal(h3.field.value, "送信直前の発話");

  // 4. no-speech after text was already captured does NOT show error alert
  const h4 = createTapVoiceHarness();
  h4.click();
  h4.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "もう話した" }, isFinal: false }],
  });
  h4.recs[0].onerror?.({ error: "no-speech" });
  assert.equal(h4.isRecording(), false);
  assert.equal(h4.field.value, "もう話した");
  assert.deepEqual(h4.alerts, []);

  // 5. no-speech when nothing was captured DOES show error alert
  const h5 = createTapVoiceHarness();
  h5.click();
  h5.recs[0].onerror?.({ error: "no-speech" });
  assert.equal(h5.isRecording(), false);
  assert.deepEqual(h5.alerts, ["音声を認識できませんでした。マイクの権限を確認するか、文字で入力してください。"]);

  // 6. External value mutation without an input event also stops dictation without overwriting
  const h6 = createTapVoiceHarness({ initialValue: "開始：" });
  h6.click();
  h6.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "途中" }, isFinal: false }],
  });
  assert.equal(h6.field.value, "開始：途中");
  h6.field.value = "外部で変更済み";
  h6.recs[0].onresult?.({
    resultIndex: 0,
    results: [{ 0: { transcript: "上書き候補" }, isFinal: true }],
  });
  assert.equal(h6.field.value, "外部で変更済み");
  assert.equal(h6.isRecording(), false);
  assert.equal(h6.recs[0].abortCalls, 1);

  // 7. start() failure resets state and alerts user
  const h7 = createTapVoiceHarness({ startThrows: true });
  h7.click();
  assert.equal(h7.isRecording(), false);
  assert.deepEqual(h7.alerts, ["マイクを開始できません。文字で入力してください。"]);
});

test("Push-to-Talk 側も extractVoiceTranscript を共有し iOS Safari の累積配列で重複しない", () => {
  const h = createTapVoiceHarness({ initialValue: "メモ：" });
  assert.equal(h.controller.startPtt(1, 10, 10), true);
  assert.equal(h.recs.length, 1);
  h.recs[0].onresult?.({
    resultIndex: 1,
    results: [
      { 0: { transcript: "至急" }, isFinal: false },
      { 0: { transcript: "至急対応" }, isFinal: false },
      { 0: { transcript: "至急対応します" }, isFinal: true },
    ],
  });
  h.recs[0].onend?.();
  assert.equal(h.field.value, "メモ：至急対応します");
});

