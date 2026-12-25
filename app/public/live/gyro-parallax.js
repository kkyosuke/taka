// Opt-in gyroscope-driven sky & landscape parallax on mobile viewports.
(() => {
  const MAX_TILT_DEG = 30;
  const DEADZONE_DEG = 1.5;

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function computeTiltParallax(beta, gamma, baseline = null) {
    if (
      typeof beta !== "number" ||
      typeof gamma !== "number" ||
      !Number.isFinite(beta) ||
      !Number.isFinite(gamma)
    ) {
      return { x: 0, y: 0 };
    }
    const baseBeta = baseline && Number.isFinite(baseline.beta) ? baseline.beta : 45;
    const baseGamma = baseline && Number.isFinite(baseline.gamma) ? baseline.gamma : 0;
    const dGamma = gamma - baseGamma;
    const dBeta = beta - baseBeta;
    const x = Math.abs(dGamma) <= DEADZONE_DEG ? 0 : clamp(dGamma / MAX_TILT_DEG, -1, 1);
    const y = Math.abs(dBeta) <= DEADZONE_DEG ? 0 : clamp(dBeta / MAX_TILT_DEG, -1, 1);
    return { x, y };
  }

  function smoothTilt(prev, target, alpha = 0.2) {
    const a = clamp(Number(alpha) || 0.2, 0.01, 1);
    return {
      x: prev.x + (target.x - prev.x) * a,
      y: prev.y + (target.y - prev.y) * a,
    };
  }

  function shouldEnableGyroParallax(opts) {
    if (!opts) return false;
    return Boolean(
      opts.enabled && opts.mobile && !opts.reducedMotion && !opts.hidden && !opts.hasOpenDialog,
    );
  }

  let enabled = false;
  let listening = false;
  let baseline = null;
  let current = { x: 0, y: 0 };

  function resetSky() {
    current = { x: 0, y: 0 };
    baseline = null;
    if (typeof document === "undefined") return;
    const sky = document.getElementById("mobile-sky");
    if (!sky) return;
    sky.style.removeProperty("--sky-tilt-x");
    sky.style.removeProperty("--sky-tilt-y");
    delete sky.dataset.gyroActive;
  }

  function canRunNow() {
    if (typeof window === "undefined" || typeof document === "undefined") return false;
    return shouldEnableGyroParallax({
      enabled,
      mobile: matchMedia("(max-width: 800px)").matches,
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      hidden: document.hidden,
      hasOpenDialog: Boolean(document.querySelector("dialog[open]")),
    });
  }

  function onOrientation(event) {
    if (!canRunNow()) {
      resetSky();
      return;
    }
    const beta = event.beta;
    const gamma = event.gamma;
    if (typeof beta !== "number" || typeof gamma !== "number") return;
    if (!baseline) baseline = { beta, gamma };
    const target = computeTiltParallax(beta, gamma, baseline);
    current = smoothTilt(current, target, 0.35);
    const sky = document.getElementById("mobile-sky");
    if (!sky) return;
    sky.style.setProperty("--sky-tilt-x", current.x.toFixed(3));
    sky.style.setProperty("--sky-tilt-y", current.y.toFixed(3));
    sky.dataset.gyroActive = "true";
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return enabled;
    if (enabled && !listening) {
      window.addEventListener("deviceorientation", onOrientation);
      listening = true;
    } else if (!enabled && listening) {
      window.removeEventListener("deviceorientation", onOrientation);
      listening = false;
      resetSky();
    }
    if (!canRunNow()) resetSky();
    return enabled;
  }

  async function requestPermission() {
    if (
      typeof DeviceOrientationEvent !== "undefined" &&
      typeof DeviceOrientationEvent.requestPermission === "function"
    ) {
      try {
        return (await DeviceOrientationEvent.requestPermission()) === "granted";
      } catch {
        return false;
      }
    }
    return true;
  }

  function readSaved() {
    try {
      const saved = JSON.parse(localStorage.getItem("taka.display.v1") || "{}");
      return Boolean(saved?.gyroParallax);
    } catch {
      return false;
    }
  }

  const api = {
    MAX_TILT_DEG,
    DEADZONE_DEG,
    computeTiltParallax,
    smoothTilt,
    shouldEnableGyroParallax,
    setEnabled,
    requestPermission,
    reset: resetSky,
  };

  if (typeof window !== "undefined") {
    window.takaGyroParallax = api;
    setEnabled(readSaved());
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) resetSky();
      });
    }
  }
})();
