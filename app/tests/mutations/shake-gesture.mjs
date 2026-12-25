export default {
  files: {
    "shakeGesture": "public/live/shake-gesture.js",
  },
  cases: [
    ["shakeGesture", "return ACTIONS.includes(value) ? value : \"off\";", "return \"off\";"],
    ["shakeGesture", "if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return 0;", "if (false) return 0;"],
    ["shakeGesture", "if (now - lastTrigger < cooldownMs) return false;", "if (false) return false;"],
    ["shakeGesture", "if (mag < threshold) return false;", "if (false) return false;"],
    ["shakeGesture", "peaks = peaks.filter((t) => now - t <= windowMs);", "peaks = peaks.filter(() => true);"],
    ["shakeGesture", "if (peaks.length >= requiredPeaks) {", "if (peaks.length >= 1) {"],
  ],
};
