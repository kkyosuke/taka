export default {
  files: {
    "voice": "public/live/voice.js",
  },
  cases: [
    ["voice", "const TAP_STOP_FALLBACK_MS = 600;", "const TAP_STOP_FALLBACK_MS = 0;"],
    ["voice", "if ((isInterim || prevInterim) && text && chunk.startsWith(text)) {", "if (false) {"],
    ["voice", "if ((isInterim || prevInterim) && text && chunk.startsWith(text)) {", "if (text && chunk.startsWith(text)) {"],
    ["voice", "if ((isInterim || prevInterim) && text && chunk.startsWith(text)) {", "if (isInterim && text && chunk.startsWith(text)) {"],
    ["voice", "recognition.interimResults = true;\n    const baseValue = field.value;", "recognition.interimResults = false;\n    const baseValue = field.value;"],
    ["voice", "const merged = mergeVoiceTranscript(baseValue, text, field.maxLength);", "const merged = mergeVoiceTranscript(field.value, text, field.maxLength);"],
    ["voice", "if (activeDictationStop) activeDictationStop();", "if (false) activeDictationStop();"],
    ["voice", "if (stopping) {\n        abort();", "if (false) {\n        abort();"],
    ["voice", "applyFieldValue(baseValue, false);", "/* skip overflow rollback */"],
    ["voice", "if (applying || finished || activeDictation !== recognition) return;", "if (true) return;"],
    ["voice", "if (field.value !== lastAppliedValue) {", "if (false) {"],
    ["voice", "!(e.error === \"no-speech\" && lastTranscript) &&", "!(e.error === \"no-speech\") &&"],
    ["voice", "!(e.error === \"no-speech\" && lastTranscript) &&", "true &&"],
    ["voice", "const onVisibility = () => {\n      if (document.hidden) abort();\n    };", "const onVisibility = () => {\n      if (false) abort();\n    };"],
    ["voice", "state.transcript = extractVoiceTranscript(event.results);", "state.transcript = (event.results || []).map((r) => r?.[0]?.transcript || \"\").join(\"\");"],
  ],
};
