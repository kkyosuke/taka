export default {
  files: {
    "voice": "public/live/voice.js",
  },
  cases: [
    ["voice", "return Boolean(isPrimary && (pointerType !== \"mouse\" || button === 0));", "return Boolean(isPrimary);"],
    ["voice", "if (-dy >= PTT_CANCEL_UP_PX) return \"cancel\";", "if (false) return \"cancel\";"],
    ["voice", "if (-dy >= 28) return \"warning\";", "if (false) return \"warning\";"],
    ["voice", "if (maxLength >= 0 && appended.length > maxLength) {", "if (false) {"],
    ["voice", "const PTT_HOLD_MS = 260;", "const PTT_HOLD_MS = 0;"],
    ["voice", "const PTT_CANCEL_UP_PX = 64;", "const PTT_CANCEL_UP_PX = 160;"],
  ],
};
