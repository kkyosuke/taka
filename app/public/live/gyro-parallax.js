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
  let mobileMql = null;
  let reducedMql = null;
  let skyEl = null;
  let skyActive = false;
  let rafId = 0;
  let lastTiltX = null;
  let lastTiltY = null;

  function getMediaQueries() {
    if (!mobileMql && typeof matchMedia === "function") {
      mobileMql = matchMedia("(max-width: 800px)");
      reducedMql = matchMedia("(prefers-reduced-motion: reduce)");
    }
    return { mobile: mobileMql, reduced: reducedMql };
  }

  function getSky() {
    if (typeof document === "undefined") return null;
    if (!skyEl || skyEl.isConnected === false) {
      skyEl = document.getElementById("mobile-sky");
    }
    return skyEl;
  }

  function cancelScheduledFrame() {
    if (!rafId) return;
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function flushSky() {
    rafId = 0;
    if (!canRunNow()) {
      resetSky();
      return;
    }
    const sky = getSky();
    if (!sky) return;
    const x = current.x.toFixed(3);
    const y = current.y.toFixed(3);
    if (x !== lastTiltX) {
      sky.style.setProperty("--sky-tilt-x", x);
      lastTiltX = x;
    }
    if (y !== lastTiltY) {
      sky.style.setProperty("--sky-tilt-y", y);
      lastTiltY = y;
    }
    if (!skyActive) {
      sky.dataset.gyroActive = "true";
      skyActive = true;
    }
  }

  function resetSky(force = false) {
    cancelScheduledFrame();
    current = { x: 0, y: 0 };
    baseline = null;
    lastTiltX = null;
    lastTiltY = null;
    const sky = getSky();
    if (!sky) {
      skyActive = false;
      return;
    }
    if (!force && !skyActive && !sky.dataset?.gyroActive) return;
    sky.style.removeProperty("--sky-tilt-x");
    sky.style.removeProperty("--sky-tilt-y");
    delete sky.dataset.gyroActive;
    skyActive = false;
  }

  function canRunNow() {
    if (typeof window === "undefined" || typeof document === "undefined") return false;
    const { mobile, reduced } = getMediaQueries();
    return shouldEnableGyroParallax({
      enabled,
      mobile: Boolean(mobile?.matches),
      reducedMotion: Boolean(reduced?.matches),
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
    if (typeof requestAnimationFrame === "function") {
      if (!rafId) rafId = requestAnimationFrame(flushSky);
    } else {
      flushSky();
    }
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
    reset: () => resetSky(true),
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
