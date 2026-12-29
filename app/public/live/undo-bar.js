// Unified bottom Undo snackbar for confirm-less reversible / delayed actions.
// Also exposes triggerLatest() for shake-to-undo integration.
(() => {
  const DEFAULT_DURATION = 5000;
  const MIN_DURATION = 1500;
  const MAX_DURATION = 15000;

  function clampDuration(raw) {
    if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_DURATION;
    return Math.min(MAX_DURATION, Math.max(MIN_DURATION, Math.round(raw)));
  }

  function createUndoController({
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

    function commit(targetId) {
      const entry = active;
      if (!entry || entry.settled) return false;
      if (targetId != null && entry.id !== targetId) return false;
      entry.settled = true;
      clearTimer(entry);
      active = null;
      entry.onDismiss?.("commit");
      try {
        entry.onCommit?.();
      } catch {
        /* Commit callback errors are surfaced by the caller. */
      }
      return true;
    }

    function undo(targetId) {
      const entry = active;
      if (!entry || entry.settled) return false;
      if (targetId != null && entry.id !== targetId) return false;
      entry.settled = true;
      clearTimer(entry);
      active = null;
      entry.onDismiss?.("undo");
      try {
        entry.onUndo?.();
      } catch {
        /* Undo callback errors are handled by caller. */
      }
      return true;
    }

    function pause(targetId) {
      const entry = active;
      if (!entry || entry.settled || entry.paused) return false;
      if (targetId != null && entry.id !== targetId) return false;
      const elapsed = Math.max(0, now() - entry.startedAt);
      entry.remaining = Math.max(250, entry.remaining - elapsed);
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
      entry.timer = schedule(() => commit(entry.id), entry.remaining);
      return true;
    }

    function show(options) {
      if (!options || typeof options.message !== "string" || !options.message.trim()) {
        return null;
      }
      if (active) commit(active.id);
      const id = ++seq;
      const duration = clampDuration(options.duration);
      const entry = {
        id,
        message: options.message.trim(),
        actionLabel: options.actionLabel || "元に戻す",
        duration,
        remaining: duration,
        startedAt: now(),
        paused: false,
        settled: false,
        timer: null,
        onUndo: options.onUndo,
        onCommit: options.onCommit,
        onDismiss: options.onDismiss,
      };
      active = entry;
      entry.timer = schedule(() => commit(id), duration);
      return {
        id,
        undo: () => undo(id),
        commit: () => commit(id),
        pause: () => pause(id),
        resume: () => resume(id),
      };
    }

    return {
      show,
      undo,
      commit,
      flush: () => commit(),
      pause,
      resume,
      hasActive: () => Boolean(active && !active.settled),
      current: () =>
        active && !active.settled
          ? { id: active.id, message: active.message, remaining: active.remaining, paused: active.paused }
          : null,
    };
  }

  let controller = null;
  let activeBar = null;

  function removeBar() {
    if (activeBar?.matches?.(":popover-open")) {
      try {
        activeBar.hidePopover?.();
      } catch {
        /* Ignore popover hide failures during teardown. */
      }
    }
    activeBar?.remove();
    activeBar = null;
    window.takaToast?.syncUndo?.();
  }

  function showSnackbar(options) {
    if (typeof document === "undefined") return null;
    if (!controller) controller = createUndoController();
    const message = typeof options?.message === "string" ? options.message.trim() : "";
    if (!message) return null;

    const actionLabel = options.actionLabel || "元に戻す";
    const duration = clampDuration(options.duration);

    let bar = null;
    const handle = controller.show({
      ...options,
      message,
      actionLabel,
      duration,
      onDismiss: (reason) => {
        if (bar && bar === activeBar) removeBar();
        else {
          if (bar?.matches?.(":popover-open")) {
            try { bar.hidePopover?.(); } catch { /* ignore */ }
          }
          bar?.remove();
        }
        try {
          options.onDismiss?.(reason);
        } catch {
          /* Dismiss callback errors are isolated from snackbar cleanup. */
        }
      },
    });
    if (!handle) return null;

    removeBar();
    bar = document.createElement("aside");
    bar.className = "undo-snackbar";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "操作の取り消し");
    bar.style.setProperty("--undo-duration", duration + "ms");

    const text = document.createElement("span");
    text.className = "undo-snackbar__text";
    text.setAttribute("role", "status");
    text.setAttribute("aria-live", "polite");
    text.textContent = message;

    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "undo-snackbar__action";
    undoBtn.textContent = actionLabel;
    undoBtn.onclick = () => {
      window.takaPulse?.("skip");
      handle.undo();
    };

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "undo-snackbar__close";
    closeBtn.setAttribute("aria-label", "閉じる");
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    closeBtn.onclick = () => handle.commit();

    const progress = document.createElement("span");
    progress.className = "undo-snackbar__progress";
    progress.setAttribute("aria-hidden", "true");

    bar.append(text, undoBtn, closeBtn, progress);

    if (options.approval) {
      bar.dataset.approval = "";
      const profile = window.takaCompanion?.current?.profile;
      if (profile) {
        const bird = document.createElement("img");
        bird.className = "undo-snackbar__flight";
        bird.alt = "";
        bird.setAttribute("aria-hidden", "true");
        bird.onerror = () => bird.remove();
        bird.src = profile;
        bar.append(bird);
      }
    }

    const setPaused = (paused) => {
      bar.toggleAttribute("data-paused", paused);
      if (paused) handle.pause();
      else handle.resume();
    };
    bar.addEventListener("focusin", () => setPaused(true));
    bar.addEventListener("focusout", () => {
      if (!bar.contains(document.activeElement)) setPaused(false);
    });
    bar.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "touch") setPaused(true);
    });
    bar.addEventListener("pointerleave", (e) => {
      if (e.pointerType !== "touch" && !bar.contains(document.activeElement)) setPaused(false);
    });

    const mountHost = () => {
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
    };
    if (typeof bar.showPopover === "function") {
      bar.setAttribute("popover", "manual");
    }
    const mountIn = (targetHost) => {
      targetHost.append(bar);
      if (typeof bar.showPopover === "function") {
        try {
          bar.showPopover();
        } catch {
          /* Fallback to fixed positioning if showPopover is blocked. */
        }
      }
      window.takaToast?.syncUndo?.();
      if (targetHost !== document.body && typeof targetHost.addEventListener === "function") {
        targetHost.addEventListener(
          "close",
          () => {
            if (activeBar !== bar) return;
            const nextHost = mountHost();
            if (nextHost !== targetHost) mountIn(nextHost);
          },
          { once: true },
        );
      }
    };
    activeBar = bar;
    mountIn(mountHost());
    return handle;
  }

  function triggerLatest() {
    if (!controller || !controller.hasActive()) return false;
    window.takaPulse?.("skip");
    return controller.undo();
  }

  function flush() {
    return controller ? controller.flush() : false;
  }

  const api = {
    clampDuration,
    createUndoController,
    show: showSnackbar,
    triggerLatest,
    flush,
    hasActive: () => Boolean(controller?.hasActive()),
  };

  if (typeof window !== "undefined") {
    window.takaUndo = api;
    window.addEventListener("pagehide", () => {
      flush();
    });
  }
})();
