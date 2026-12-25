export default {
  files: {
    "voice": "public/live/voice.js",
  },
  cases: [
    ["voice", "const VOICE_CONSENT_STORAGE_SLOT = \"taka.voice-consent.v1\";", "const VOICE_CONSENT_STORAGE_SLOT = \"\";"],
    ["voice", "if (voiceConsentFallback) return true;", "if (false) return true;"],
    ["voice", "return storage?.getItem?.(VOICE_CONSENT_STORAGE_SLOT) === \"1\";", "return Boolean(storage?.getItem?.(VOICE_CONSENT_STORAGE_SLOT));"],
    ["voice", "if (readVoiceConsent(storage)) return true;", "if (false) return true;"],
    ["voice", "if (!confirmFn(VOICE_CONSENT_MESSAGE)) return false;", "if (false) return false;"],
    ["voice", "saveVoiceConsent(storage);", ""],
    ["voice", "if (!ensureVoiceConsent()) return;", "if (!confirm(VOICE_CONSENT_MESSAGE)) return;"],
  ],
};
