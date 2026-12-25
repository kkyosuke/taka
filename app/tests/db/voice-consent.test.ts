import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
};

type VoiceExports = {
  VOICE_CONSENT_STORAGE_SLOT: string;
  VOICE_CONSENT_MESSAGE: string;
  readVoiceConsent: (storage?: StorageLike | null) => boolean;
  saveVoiceConsent: (storage?: StorageLike | null) => void;
  ensureVoiceConsent: (confirmFn?: (msg: string) => boolean, storage?: StorageLike | null) => boolean;
};

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
    removeItem(key: string) {
      data.delete(key);
    },
  };
}

function loadVoiceModule(extra: Record<string, unknown> = {}) {
  const source = readFileSync("public/live/voice.js", "utf8");
  const windowObj: Record<string, unknown> = {};
  const ctx: Record<string, unknown> = {
    window: windowObj,
    ...extra,
  };
  runInNewContext(source + "\nthis.__enableVoice = enableVoice;", ctx);
  return {
    source,
    exports: windowObj.takaVoicePtt as VoiceExports,
    enableVoice: ctx.__enableVoice as (field: unknown, host: unknown, request?: boolean) => { button: Record<string, unknown> },
  };
}

test("音声入力の初回同意は localStorage に永続化され、2回目以降や再読み込み後は確認ダイアログを再表示しない", () => {
  const storage = makeMemoryStorage();
  const { exports } = loadVoiceModule({ localStorage: storage });

  assert.equal(exports.VOICE_CONSENT_STORAGE_SLOT, "taka.voice-consent.v1");
  assert.equal(
    exports.VOICE_CONSENT_MESSAGE,
    "音声はブラウザの音声認識サービスに送られる場合があります。日本語で入力しますか？",
  );
  assert.equal(exports.readVoiceConsent(storage), false);

  // Cancel: does not persist consent and asks again next time.
  const prompts: string[] = [];
  assert.equal(
    exports.ensureVoiceConsent((msg) => {
      prompts.push(msg);
      return false;
    }, storage),
    false,
  );
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0], exports.VOICE_CONSENT_MESSAGE);
  assert.equal(storage.getItem("taka.voice-consent.v1"), null);
  assert.equal(exports.readVoiceConsent(storage), false);

  // Accept: saves "1" and skips future confirms.
  assert.equal(
    exports.ensureVoiceConsent((msg) => {
      prompts.push(msg);
      return true;
    }, storage),
    true,
  );
  assert.equal(prompts.length, 2);
  assert.equal(storage.getItem("taka.voice-consent.v1"), "1");
  assert.equal(exports.readVoiceConsent(storage), true);

  assert.equal(
    exports.ensureVoiceConsent(() => {
      prompts.push("unexpected");
      return false;
    }, storage),
    true,
  );
  assert.equal(prompts.length, 2);

  // Fresh module context (simulates full reload): consent stays active without prompting.
  const reloaded = loadVoiceModule({ localStorage: storage }).exports;
  assert.equal(reloaded.readVoiceConsent(storage), true);
  let reloadedPrompts = 0;
  assert.equal(
    reloaded.ensureVoiceConsent(() => {
      reloadedPrompts++;
      return false;
    }, storage),
    true,
  );
  assert.equal(reloadedPrompts, 0);

  // Clearing storage re-enables confirmation cleanly.
  storage.removeItem("taka.voice-consent.v1");
  assert.equal(reloaded.readVoiceConsent(storage), false);
});

test("非正規の保存値は同意済み扱いせず、ストレージ障害時はセッション内メモリにフォールバックする", () => {
  for (const invalid of ["", "0", "false", "true", "yes"]) {
    const storage = makeMemoryStorage({ "taka.voice-consent.v1": invalid });
    const { exports } = loadVoiceModule({ localStorage: storage });
    assert.equal(exports.readVoiceConsent(storage), false, `value "${invalid}" must not count as consent`);
  }

  // Storage that throws on both getItem and setItem (private browsing / quota error).
  const throwingStorage: StorageLike = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  const { exports } = loadVoiceModule({ localStorage: throwingStorage });
  assert.equal(exports.readVoiceConsent(throwingStorage), false);
  let calls = 0;
  assert.equal(
    exports.ensureVoiceConsent(() => {
      calls++;
      return true;
    }, throwingStorage),
    true,
  );
  assert.equal(calls, 1);
  // Second call in the same session must not prompt again even though storage threw.
  assert.equal(exports.readVoiceConsent(throwingStorage), true);
  assert.equal(
    exports.ensureVoiceConsent(() => {
      calls++;
      return false;
    }, throwingStorage),
    true,
  );
  assert.equal(calls, 1);
});

test("enableVoice のクリック処理は初回のみ確認して SpeechRecognition を開始し、2回目以降は確認なしで開始する", () => {
  const storage = makeMemoryStorage();
  const confirms: string[] = [];
  let acceptConfirm = false;
  let startedCount = 0;

  class FakeRecognition {
    lang = "";
    onend?: () => void;
    onerror?: (e: { error: string }) => void;
    onresult?: (e: unknown) => void;
    start() {
      startedCount++;
      this.onend?.();
    }
    stop() {
      this.onend?.();
    }
    abort() {}
  }

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const makeButton = () => {
    const classes = new Set<string>();
    const el: Record<string, unknown> = {
      type: "",
      className: "",
      innerHTML: "",
      title: "",
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        toggle: (c: string, force?: boolean) => (force ? classes.add(c) : classes.delete(c)),
        contains: (c: string) => classes.has(c),
      },
      setAttribute() {},
      addEventListener() {},
      closest: () => null,
    };
    return el;
  };

  const button = makeButton();
  const host = {
    closest: () => null,
    querySelector: () => null,
    append() {},
  };
  const field = {
    isConnected: true,
    readOnly: false,
    disabled: false,
    value: "",
    maxLength: 500,
    form: { addEventListener() {}, removeEventListener() {} },
    closest: () => null,
    getClientRects: () => [{}],
    dispatchEvent() {},
  };

  const windowObj: Record<string, unknown> = {
    SpeechRecognition: FakeRecognition,
    addEventListener() {},
    removeEventListener() {},
  };
  const source = readFileSync("public/live/voice.js", "utf8");
  const ctx: Record<string, unknown> = {
    window: windowObj,
    localStorage: storage,
    MutationObserver: FakeMutationObserver,
    document: {
      body: {},
      createElement: () => button,
      addEventListener() {},
      removeEventListener() {},
    },
    actionIcons: { mic: "<svg/>", stop: "<svg/>" },
    confirm: (msg: string) => {
      confirms.push(msg);
      return acceptConfirm;
    },
    alert: () => {},
  };
  runInNewContext(source + "\nthis.__enableVoice = enableVoice;", ctx);
  const runEnable = ctx.__enableVoice as (field: unknown, host: unknown, request?: boolean) => void;
  runEnable(field, host);
  const onclick = button.onclick as () => void;

  // 1st click: user cancels -> confirm called once, recognition NOT started
  acceptConfirm = false;
  onclick();
  assert.equal(confirms.length, 1);
  assert.equal(startedCount, 0);

  // 2nd click: user accepts -> confirm called 2nd time, recognition starts, consent persisted
  acceptConfirm = true;
  onclick();
  assert.equal(confirms.length, 2);
  assert.equal(startedCount, 1);
  assert.equal(storage.getItem("taka.voice-consent.v1"), "1");

  // 3rd & 4th clicks: NO confirm dialog shown, recognition starts immediately
  onclick();
  onclick();
  assert.equal(confirms.length, 2);
  assert.equal(startedCount, 3);
});
