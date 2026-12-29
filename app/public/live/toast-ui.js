/* Unified zero-CLS toast notification controller (SSOT).
   Option A: fixed above mobile bottom nav / Todo orb, Popover API top-layer over modals.
   See docs/loading-ui.md. */
(() => {
  if (typeof window === "undefined") return;
  if (window.takaToast) return;

  const DEFAULT_DURATION = 3200;
  const ERROR_DURATION = 5500;
  const MIN_DURATION = 1500;
  const MAX_DURATION = 15000;
  const VALID_TONES = new Set(["success", "info", "error"]);

  function normalizeTone(raw) {
    return typeof raw === "string" && VALID_TONES.has(raw) ? raw : "success";
  }

  function clampDuration(raw, tone) {
    const fallback = tone === "error" ? ERROR_DURATION : DEFAULT_DURATION;
    if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
    return Math.min(MAX_DURATION, Math.max(MIN_DURATION, Math.round(raw)));
  }

  function isSafeHref(href) {
    if (typeof href !== "string") return false;
    const trimmed = href.trim();
    return (
      trimmed.startsWith("#") ||
      trimmed.startsWith("/") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("http://")
    );
  }

  function createToastController({
    schedule = (fn, ms) => setTimeout(fn, ms),
    cancel = (timer) => clearTimeout(timer),
    now = () => Date.now(),
  } = {}) {
    let seq = 0;
    let active = null;

    function clearTimer(entry) {
      if (entry && entry.timer != null) {
        cancel(entry.timer);
        entry.timer = null;
      }
    }

    function dismiss(targetId, reason = "timeout") {
      const entry = active;
      if (!entry || entry.settled) return false;
      if (targetId != null && entry.id !== targetId) return false;
      entry.settled = true;
      clearTimer(entry);
      active = null;
      try {
        entry.onDismiss?.(reason);
      } catch {
        /* Isolate dismiss callback errors. */
      }
      return true;
    }

    function pause(targetId) {
      const entry = active;
      if (!entry || entry.settled || entry.paused) return false;
      if (targetId != null && entry.id !== targetId) return false;
      const elapsed = Math.max(0, now() - entry.startedAt);
      entry.remaining = Math.max(300, entry.remaining - elapsed);
      entry.paused = true;
      clearTimer(entry);
      return true;
    }

    function resume(targetId) {
      const entry = active;
      if (!entry || entry.settled || !entry.paused) return false;
      if (targetId != null && entry.id !== targetId) return false;
      entry.paused = false;
      entry.startedAt = now();
      entry.timer = schedule(() => dismiss(entry.id, "timeout"), entry.remaining);
      return true;
    }

    function show(message, options = {}) {
      const text = typeof message === "string" ? message.trim() : "";
      if (!text) return null;
      if (active) dismiss(active.id, "replaced");
      const id = ++seq;
      const tone = normalizeTone(options.tone);
      const duration = clampDuration(options.duration, tone);
      const entry = {
        id,
        message: text,
        tone,
        source: typeof options.source === "string" ? options.source : "",
        duration,
        remaining: duration,
        startedAt: now(),
        paused: false,
        settled: false,
        timer: null,
        onDismiss: options.onDismiss,
      };
      active = entry;
      entry.timer = schedule(() => dismiss(id, "timeout"), duration);
      return {
        id,
        tone,
        message: text,
        hide: () => dismiss(id, "manual"),
        pause: () => pause(id),
        resume: () => resume(id),
      };
    }

    return {
      show,
      hide: () => dismiss(null, "manual"),
      pause,
      resume,
      current: () =>
        active && !active.settled
          ? {
              id: active.id,
              message: active.message,
              tone: active.tone,
              source: active.source,
              remaining: active.remaining,
              paused: active.paused,
            }
          : null,
    };
  }

  let controller = null;
  let activeEl = null;
  let viewportCleanup = null;

  function iconMarkup(tone) {
    if (tone === "error") {
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16.5h.01"/></svg>';
    }
    if (tone === "info") {
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 11v6M12 7.5h.01"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';
  }

  let undoObserver = null;
  function syncUndo() {
    undoObserver?.disconnect();
    undoObserver = null;
    const el = activeEl;
    if (!el) return;
    const bar = document.querySelector?.(".undo-snackbar");
    el.style.removeProperty("--taka-undo-gap");
    if (!bar) {
      delete el.dataset.aboveUndo;
      return;
    }
    el.dataset.aboveUndo = "true";
    if (bar.dataset.approval === undefined) return;

    // Allow for the flight arc, toast entrance, base inset difference and a visible gap.
    const measure = () => {
      const bird = bar.querySelector(".undo-snackbar__flight");
      const gap = bar.offsetHeight + (bird?.offsetHeight ?? 0) + 32;
      el.style.setProperty("--taka-undo-gap", gap + "px");
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      undoObserver = new ResizeObserver(measure);
      undoObserver.observe(bar);
    }
  }

  function removeEl() {
    undoObserver?.disconnect();
    undoObserver = null;
    viewportCleanup?.();
    viewportCleanup = null;
    if (activeEl?.matches?.(":popover-open")) {
      try {
        activeEl.hidePopover?.();
      } catch {
        /* Ignore popover hide failures during teardown. */
      }
    }
    activeEl?.remove();
    activeEl = null;
  }

  function resolveMountHost() {
    const activeDialog = document.activeElement?.closest?.("dialog[open]");
    if (activeDialog) return activeDialog;
    let dialogs = [];
    try {
      dialogs = Array.from(document.querySelectorAll?.("dialog:modal") ?? []);
    } catch {
      /* Fallback when :modal selector is unsupported. */
    }
    if (!dialogs.length) {
      dialogs = Array.from(document.querySelectorAll?.("dialog[open]") ?? []);
    }
    if (dialogs.length > 1 && typeof document.elementFromPoint === "function") {
      for (let i = dialogs.length - 1; i >= 0; i--) {
        const d = dialogs[i];
        const rect = d.getBoundingClientRect?.();
        if (!rect || rect.width <= 0 || rect.height <= 0) continue;
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        if (hit && d.contains(hit)) return d;
      }
    }
    return dialogs.length ? dialogs[dialogs.length - 1] : document.body;
  }

  function bindViewportPosition(el) {
    const vv = window.visualViewport;
    if (!vv || typeof vv.addEventListener !== "function") return null;
    const update = () => {
      if (!el.isConnected) return;
      const mobile = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 800px)").matches;
      if (!mobile) {
        el.style.removeProperty("--taka-toast-bottom");
        return;
      }
      const kbdOffset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      if (kbdOffset > 80) {
        el.style.setProperty("--taka-toast-bottom", `${kbdOffset + 16}px`);
      } else {
        el.style.removeProperty("--taka-toast-bottom");
      }
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }

  function showToast(message, options = {}) {
    if (typeof document === "undefined" || !document.body) return null;
    if (!controller) controller = createToastController();
    const text = typeof message === "string" ? message.trim() : "";
    if (!text) return null;

    const tone = normalizeTone(options.tone);
    const dismissible = options.dismissible ?? tone === "error";
    const action =
      options.action && typeof options.action.label === "string" && options.action.label.trim()
        ? options.action
        : null;
    const interactive = Boolean(dismissible || action);

    let el = null;
    const handle = controller.show(text, {
      ...options,
      tone,
      onDismiss: (reason) => {
        if (el && el === activeEl) removeEl();
        else {
          if (el?.matches?.(":popover-open")) {
            try {
              el.hidePopover?.();
            } catch {
              /* ignore */
            }
          }
          el?.remove();
        }
        try {
          options.onDismiss?.(reason);
        } catch {
          /* Isolate caller callback errors. */
        }
      },
    });
    if (!handle) return null;

    removeEl();
    el = document.createElement("div");
    el.className = "taka-toast";
    el.dataset.tone = tone;
    el.dataset.takaToast = "true";
    if (typeof options.source === "string" && options.source) {
      el.dataset.toastSource = options.source;
    }
    if (interactive) {
      el.dataset.interactive = "true";
    }
    el.setAttribute("role", tone === "error" ? "alert" : "status");
    el.setAttribute("aria-live", tone === "error" ? "assertive" : "polite");
    el.setAttribute("aria-atomic", "true");

    const iconEl = document.createElement("span");
    iconEl.className = "taka-toast__icon";
    iconEl.setAttribute("aria-hidden", "true");
    iconEl.innerHTML = iconMarkup(tone);

    const textEl = document.createElement("span");
    textEl.className = "taka-toast__text";
    textEl.textContent = text;

    el.append(iconEl, textEl);

    if (action) {
      if (isSafeHref(action.href)) {
        const link = document.createElement("a");
        link.className = "taka-toast__action";
        link.href = action.href.trim();
        link.textContent = action.label.trim();
        link.addEventListener("click", () => {
          action.onClick?.();
          handle.hide();
        });
        el.append(link);
      } else if (typeof action.onClick === "function") {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "taka-toast__action";
        btn.textContent = action.label.trim();
        btn.addEventListener("click", () => {
          action.onClick();
          handle.hide();
        });
        el.append(btn);
      }
    }

    if (dismissible) {
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "taka-toast__close";
      closeBtn.setAttribute("aria-label", "通知を閉じる");
      closeBtn.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
      closeBtn.addEventListener("click", () => handle.hide());
      el.append(closeBtn);
    }

    if (interactive) {
      el.addEventListener("focusin", () => handle.pause());
      el.addEventListener("focusout", () => {
        if (!el.contains(document.activeElement)) handle.resume();
      });
      el.addEventListener("pointerenter", (e) => {
        if (e.pointerType !== "touch") handle.pause();
      });
      el.addEventListener("pointerleave", (e) => {
        if (e.pointerType !== "touch" && !el.contains(document.activeElement)) handle.resume();
      });
    }

    if (typeof el.showPopover === "function") {
      el.setAttribute("popover", "manual");
    }

    const mountIn = (targetHost) => {
      if (!targetHost) return;
      targetHost.append(el);
      if (typeof el.showPopover === "function") {
        try {
          el.showPopover();
        } catch {
          /* Fallback to fixed positioning if showPopover is blocked. */
        }
      }
      if (targetHost !== document.body && typeof targetHost.addEventListener === "function") {
        targetHost.addEventListener(
          "close",
          () => {
            if (activeEl !== el) return;
            const nextHost = resolveMountHost();
            if (nextHost && nextHost !== targetHost) mountIn(nextHost);
          },
          { once: true },
        );
      }
    };

    activeEl = el;
    syncUndo();
    mountIn(resolveMountHost());
    viewportCleanup = bindViewportPosition(el);
    return handle;
  }

  function hideToast(source) {
    if (typeof source === "string" && source) {
      const current = controller?.current?.();
      if (!current || current.source !== source) return;
    }
    if (controller) controller.hide();
    removeEl();
  }

  window.takaToast = Object.freeze({
    DEFAULT_DURATION,
    ERROR_DURATION,
    clampDuration,
    createToastController,
    syncUndo,
    show: showToast,
    success: (message, options = {}) => showToast(message, { ...options, tone: "success" }),
    info: (message, options = {}) => showToast(message, { ...options, tone: "info" }),
    error: (message, options = {}) => showToast(message, { ...options, tone: "error" }),
    hide: hideToast,
    current: () => controller?.current() ?? null,
  });
})();
