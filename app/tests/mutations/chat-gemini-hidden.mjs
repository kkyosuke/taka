export default {
  files: {
    "hayateJs": "public/live/hayate.js",
    "hayateLive": "public/live/hayate-live.js",
  },
  cases: [
    [
      "hayateJs",
      "相棒 AI での回答生成のために送信します。",
      "Cloudflare AI Gateway 経由で Gemini（Google）に送ります。",
    ],
    [
      "hayateJs",
      'answer.textContent = "今は相棒 AI に接続できません。入力を残しています。しばらくしてからもう一度お試しください。";',
      'answer.textContent = "今はGeminiに接続できません。入力を残しています。しばらくしてからもう一度お試しください。";',
    ],
    [
      "hayateLive",
      "マイク音声と必要なタスク情報を相棒 AI とのリアルタイム音声会話のために送信します。",
      "マイク音声と必要なタスク情報を Cloudflare AI Gateway 経由で Gemini（Google）にリアルタイム送信します。",
    ],
    [
      "hayateLive",
      'function hasLiveVoiceConsent(storage = typeof localStorage !== "undefined" ? localStorage : null) {',
      'function hasLiveVoiceConsent(storage = typeof sessionStorage !== "undefined" ? sessionStorage : null) {',
    ],
    [
      "hayateLive",
      'return storage?.getItem?.(LIVE_CONSENT_STORAGE_SLOT) === "1";',
      "return Boolean(storage?.getItem?.(LIVE_CONSENT_STORAGE_SLOT));",
    ],
    [
      "hayateLive",
      "liveVoiceConsentFallback = true;",
      "liveVoiceConsentFallback = false;",
    ],
  ],
};
