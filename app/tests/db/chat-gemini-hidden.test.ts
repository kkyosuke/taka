import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

function loadLiveConsentModule(storage: unknown = null) {
  const source = readFileSync("public/live/hayate-live.js", "utf8");
  return runInNewContext(
    `${source}\n({ LIVE_CONSENT_STORAGE_SLOT, formatLiveConfirmDisclosure, hasLiveVoiceConsent, rememberLiveVoiceConsent })`,
    {
      Buffer,
      Float32Array,
      Uint8Array,
      DataView,
      localStorage: storage,
    },
  ) as {
    LIVE_CONSENT_STORAGE_SLOT: string;
    formatLiveConfirmDisclosure: (policy: { maxDurationSec?: number; aiCallCost?: number } | null) => string;
    hasLiveVoiceConsent: (storage?: unknown) => boolean;
    rememberLiveVoiceConsent: (storage?: unknown) => void;
  };
}

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test("チャット画面（hayate.js / hayate-live.js）の利用者向け文言から Gemini / Cloudflare AI Gateway 表記を除外し、送信データ案内アイコンは維持する", () => {
  const hayateJs = readFileSync("public/live/hayate.js", "utf8");
  const hayateLiveJs = readFileSync("public/live/hayate-live.js", "utf8");

  // Top-left data info button & panel remain present.
  assert.match(hayateJs, /<details class="ask-data-info">/);
  assert.match(hayateJs, /aria-label="送信データについて"/);
  assert.match(hayateJs, /相棒 AI での回答生成のために送信します/);
  assert.match(hayateJs, /今は相棒 AI に接続できません/);

  // No user-facing Gemini / Cloudflare AI Gateway wording in chat disclosure or offline errors.
  assert.doesNotMatch(hayateJs, /Gemini（Google）/);
  assert.doesNotMatch(hayateJs, /Cloudflare AI Gateway/);
  assert.doesNotMatch(hayateJs, /今はGeminiに接続できません/);
  assert.doesNotMatch(hayateLiveJs, /Gemini/i);
  assert.doesNotMatch(hayateLiveJs, /Cloudflare AI Gateway/);

  // Realtime voice consent uses localStorage instead of sessionStorage.
  assert.doesNotMatch(hayateLiveJs, /\bsessionStorage\b/);
  assert.match(hayateLiveJs, /\blocalStorage\b/);

  const mod = loadLiveConsentModule();
  for (const policy of [
    null,
    { maxDurationSec: 180, monthlyLimitSec: 180, remainingSec: 180 },
    { maxDurationSec: 180, monthlyLimitSec: 900, remainingSec: 720 },
    { maxDurationSec: 600, monthlyLimitSec: 7200, remainingSec: 7200 },
  ]) {
    const text = mod.formatLiveConfirmDisclosure(policy);
    assert.match(text, /相棒 AI とのリアルタイム音声会話のために送信します/);
    assert.match(text, /今月の残り/);
    assert.doesNotMatch(text, /Gemini|Google|Cloudflare/i);
  }
});

test("リアルタイム音声会話の初回同意は localStorage に永続化し、不正値を拒否・例外時はメモリへフォールバックする", () => {
  // 1) Fresh state -> false, non-"1" values rejected.
  const storage = makeMemoryStorage();
  const mod = loadLiveConsentModule(storage);
  assert.equal(mod.hasLiveVoiceConsent(), false);

  for (const bad of ["", "0", "true", "yes", "2"]) {
    storage.setItem(mod.LIVE_CONSENT_STORAGE_SLOT, bad);
    assert.equal(mod.hasLiveVoiceConsent(), false, `invalid consent value "${bad}" must be rejected`);
  }

  // 2) Remember persists "1" and survives a fresh module reload (simulating browser restart / reload).
  mod.rememberLiveVoiceConsent();
  assert.equal(storage.getItem(mod.LIVE_CONSENT_STORAGE_SLOT), "1");
  assert.equal(mod.hasLiveVoiceConsent(), true);

  const reloaded = loadLiveConsentModule(storage);
  assert.equal(reloaded.hasLiveVoiceConsent(), true);

  // 3) Removing stored key causes re-confirmation on a fresh instance.
  storage.removeItem(mod.LIVE_CONSENT_STORAGE_SLOT);
  const afterClear = loadLiveConsentModule(storage);
  assert.equal(afterClear.hasLiveVoiceConsent(), false);

  // 4) Throwing storage (private browsing / quota error) falls back safely to in-memory flag.
  const throwingStorage = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  const fallbackMod = loadLiveConsentModule(throwingStorage);
  assert.equal(fallbackMod.hasLiveVoiceConsent(), false);
  fallbackMod.rememberLiveVoiceConsent();
  assert.equal(fallbackMod.hasLiveVoiceConsent(), true);

  // 5) Storage that silently drops writes also activates in-memory fallback.
  const silentDropStorage = {
    getItem() {
      return null;
    },
    setItem() {
      /* no-op */
    },
  };
  const silentMod = loadLiveConsentModule(silentDropStorage);
  assert.equal(silentMod.hasLiveVoiceConsent(), false);
  silentMod.rememberLiveVoiceConsent();
  assert.equal(silentMod.hasLiveVoiceConsent(), true);
});
