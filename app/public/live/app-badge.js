// Sync the PWA home-screen icon badge with the owner's open Todo count.
(() => {
  let lastCount;
  function normalizeAppBadgeCount(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return 0;
    return Math.max(0, Math.floor(value));
  }
  async function syncAppBadge(
    count,
    nav = typeof navigator !== "undefined" ? navigator : null,
  ) {
    const normalized = normalizeAppBadgeCount(count);
    if (normalized === lastCount) return normalized;
    if (!nav) {
      lastCount = normalized;
      return normalized;
    }
    try {
      if (normalized > 0) {
        if (typeof nav.setAppBadge === "function") await nav.setAppBadge(normalized);
      } else if (typeof nav.clearAppBadge === "function") {
        await nav.clearAppBadge();
      } else if (typeof nav.setAppBadge === "function") {
        await nav.setAppBadge(0);
      }
      lastCount = normalized;
    } catch {
      /* Unsupported or denied Badging API calls must never block board rendering. */
    }
    return normalized;
  }
  async function clearAppBadge(
    nav = typeof navigator !== "undefined" ? navigator : null,
  ) {
    lastCount = undefined;
    if (!nav) return;
    try {
      if (typeof nav.clearAppBadge === "function") await nav.clearAppBadge();
      else if (typeof nav.setAppBadge === "function") await nav.setAppBadge(0);
    } catch {
      /* Best-effort badge cleanup on sign-out. */
    }
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") lastCount = null;
    });
  }
  const api = {
    normalize: normalizeAppBadgeCount,
    sync: syncAppBadge,
    clear: clearAppBadge,
  };
  if (typeof window !== "undefined") window.takaAppBadge = api;
})();
