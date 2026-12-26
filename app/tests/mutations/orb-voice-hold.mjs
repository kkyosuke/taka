export default {
  files: {
    "chat": "public/live/hayate.js",
    "hayateCss": "public/live/hayate.css",
  },
  cases: [
    ["chat", "const ORB_VOICE_HOLD_MS = 420;", "const ORB_VOICE_HOLD_MS = 0;"],
    ["chat", "const ORB_VOICE_DRIFT_PX = 28;", "const ORB_VOICE_DRIFT_PX = 100;"],
    ["chat", "if (!holdPointer.isPrimary) return false;", "if (false) return false;"],
    ["chat", "if (holdPointer.pointerType === \"mouse\" && holdPointer.button !== 0) return false;", "if (false) return false;"],
    ["chat", "return Number.isFinite(holdPointer.x) && Number.isFinite(holdPointer.y);", "return true;"],
    ["chat", "return Math.hypot(dx, dy) > ORB_VOICE_DRIFT_PX ? \"cancel\" : \"charging\";", "return \"charging\";"],
    ["chat", "if (orbHoldAction === \"live\") return Boolean(hasLive);", "if (false) return Boolean(hasLive);"],
    ["chat", "return Boolean(hasSpeechRecognition);", "return true;"],
    ["chat", "if (wasInert && flight.length && !returning) form.inert = true;", "if (false) form.inert = true;"],
    ["chat", "if (holdPointer?.pointerType === \"touch\" && hasActiveTouch) return false;", "if (false) return false;"],
    ["chat", "if (!shouldCancelOrbVoiceHoldOnPointerCancel(hold, hasActiveTouch)) return;", "if (false) return;"],
    ["hayateCss", "nav .home .home-icon {\n  -webkit-touch-callout:none;\n  user-select:none;\n  -webkit-user-select:none;\n  touch-action:none;\n}", "nav .home .home-icon {\n  -webkit-touch-callout:none;\n  touch-action:pan-y;\n}"],
  ],
};
