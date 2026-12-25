// Opt-in shake gesture detector (DeviceMotionEvent) for quick Undo or Hayate invocation.
(() => {
  const ACTIONS = ["off", "undo", "hayate"];
  const DEFAULT_THRESHOLD = 17;
  const DEFAULT_PEAKS = 2;
  const DEFAULT_WINDOW_MS = 650;
  const DEFAULT_COOLDOWN_MS = 1800;

  function normalizeShakeAction(value) {
    return ACTIONS.includes(value) ? value : "off";
  }

  function accelMagnitude(accel) {
    if (!accel || typeof accel !== "object") return 0;
    const x = Number(accel.x) || 0;
    const y = Number(accel.y) || 0;
    const z = Number(accel.z) || 0;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return 0;
    return Math.hypot(x, y, z);
  }

  function createShakeDetector(options = {}) {
    const threshold = Number(options.threshold) > 0 ? Number(options.threshold) : DEFAULT_THRESHOLD;
    const requiredPeaks = Number(options.peaks) >= 1 ? Math.floor(Number(options.peaks)) : DEFAULT_PEAKS;
    const windowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : DEFAULT_WINDOW_MS;
    const cooldownMs = Number(options.cooldownMs) >= 0 ? Number(options.cooldownMs) : DEFAULT_COOLDOWN_MS;
    let peaks = [];
    let lastTrigger = -Infinity;

    return {
      feed(accel, now = Date.now()) {
        if (typeof now !== "number" || !Number.isFinite(now)) return false;
        if (now - lastTrigger < cooldownMs) return false;
        const mag = accelMagnitude(accel);
        if (mag < threshold) return false;
        peaks = peaks.filter((t) => now - t <= windowMs);
        peaks.push(now);
        if (peaks.length >= requiredPeaks) {
          peaks = [];
          lastTrigger = now;
          return true;
        }
        return false;
      },
      reset() {
        peaks = [];
        lastTrigger = -Infinity;
      },
    };
  }

  let currentAction = "off";
  let listening = false;
  const detector = createShakeDetector();

  function readAction() {
    try {
      const saved = JSON.parse(localStorage.getItem("taka.display.v1") || "{}");
      return normalizeShakeAction(saved?.shakeAction);
    } catch {
      return "off";
    }
  }

  function canTriggerNow() {
    if (typeof document === "undefined" || document.hidden) return false;
    if (!document.body?.hasAttribute("data-authenticated")) return false;
    const active = document.activeElement;
    if (active?.matches?.("input, textarea, select, [contenteditable]")) return false;
    return true;
  }

  let toastTimer = null;
  function showNotice(text) {
    if (typeof document === "undefined") return;
    let toast = document.querySelector(".shake-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "shake-toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.body.append(toast);
    }
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.remove();
    }, 2400);
  }

  function executeAction(action) {
    if (!canTriggerNow()) return false;
    if (action === "undo") {
      const undone = Boolean(window.takaUndo?.triggerLatest?.());
      window.takaPulse?.(undone ? "sent" : "skip");
      if (!undone) showNotice("取り消せる直前の操作はありません");
      return undone;
    }
    if (action === "hayate") {
      if (document.querySelector("dialog[open]")) return false;
      window.takaPulse?.("hold");
      window.openHayate?.();
      return true;
    }
    return false;
  }

  function onDeviceMotion(event) {
    if (currentAction === "off" || !canTriggerNow()) return;
    const accel = event.acceleration?.x != null
      ? event.acceleration
      : event.accelerationIncludingGravity
        ? {
            x: (event.accelerationIncludingGravity.x || 0),
            y: (event.accelerationIncludingGravity.y || 0) - 9.81,
            z: (event.accelerationIncludingGravity.z || 0),
          }
        : null;
    if (!accel) return;
    if (detector.feed(accel, Date.now())) {
      executeAction(currentAction);
    }
  }

  function setAction(nextAction) {
    currentAction = normalizeShakeAction(nextAction);
    detector.reset();
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return currentAction;
    if (currentAction !== "off" && !listening) {
      window.addEventListener("devicemotion", onDeviceMotion);
      listening = true;
    } else if (currentAction === "off" && listening) {
      window.removeEventListener("devicemotion", onDeviceMotion);
      listening = false;
    }
    return currentAction;
  }

  async function requestPermission() {
    if (
      typeof DeviceMotionEvent !== "undefined" &&
      typeof DeviceMotionEvent.requestPermission === "function"
    ) {
      try {
        return (await DeviceMotionEvent.requestPermission()) === "granted";
      } catch {
        return false;
      }
    }
    return true;
  }

  const api = {
    ACTIONS,
    DEFAULT_THRESHOLD,
    DEFAULT_PEAKS,
    DEFAULT_WINDOW_MS,
    DEFAULT_COOLDOWN_MS,
    normalizeShakeAction,
    accelMagnitude,
    createShakeDetector,
    setAction,
    requestPermission,
    executeAction,
  };

  if (typeof window !== "undefined") {
    window.takaShake = api;
    setAction(readAction());
  }
})();
