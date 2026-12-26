// Unified mobile bottom-sheet presentation + swipe-down dismiss and handedness helper.
(() => {
  const SHEET_DISMISS_DISTANCE = 84;
  const SHEET_FLING_DISTANCE = 36;
  const SHEET_FLING_VELOCITY = 0.45;
  const SHEET_SELECTOR =
    "dialog.work-dialog, dialog.share-target-sheet, dialog#task-filter-sheet, dialog#settings-menu, dialog#request-editor";

  function normalizeHandedness(value) {
    return value === "left" ? "left" : "right";
  }

  function shouldDismissSheet(dy, velocity = 0) {
    if (typeof dy !== "number" || !Number.isFinite(dy) || dy <= 0) return false;
    const v = typeof velocity === "number" && Number.isFinite(velocity) ? velocity : 0;
    return dy >= SHEET_DISMISS_DISTANCE || (dy >= SHEET_FLING_DISTANCE && v >= SHEET_FLING_VELOCITY);
  }

  function isEligibleSheet(el) {
    if (!el || typeof el.matches !== "function") return false;
    if (el.matches(".image-editor, .draft-discard, .hayate-ask, .later-popup")) return false;
    return el.matches(SHEET_SELECTOR);
  }

  function applyHandedness(value) {
    const normalized = normalizeHandedness(value);
    if (typeof document !== "undefined" && document.body) {
      document.body.dataset.handedness = normalized;
    }
    return normalized;
  }

  function closeSheetSafely(dialog) {
    const closeBtn = dialog.querySelector(
      'header button[aria-label="閉じる"], .share-target-close, .hayate-top button[aria-label="閉じる"]',
    );
    if (closeBtn instanceof HTMLElement && !closeBtn.disabled) {
      closeBtn.click();
      return;
    }
    if (dialog.open) dialog.close();
  }

  function hasScrolledAncestor(target, root) {
    for (let node = target; node && node !== root; node = node.parentElement) {
      if (node.scrollTop > 1) return true;
    }
    return false;
  }

  let sharedMobile = null;
  let sharedReduced = null;
  const activeSheets = new Set();

  function getMediaQueries() {
    if (!sharedMobile) {
      sharedMobile = matchMedia("(max-width: 800px)");
      sharedReduced = matchMedia("(prefers-reduced-motion: reduce)");
      sharedMobile.addEventListener("change", () => {
        for (const entry of Array.from(activeSheets)) {
          if (!entry.dialog.isConnected) {
            activeSheets.delete(entry);
            continue;
          }
          entry.syncHandle();
        }
      });
    }
    return { mobile: sharedMobile, reduced: sharedReduced };
  }

  function attachSheetBehavior(dialog) {
    if (!isEligibleSheet(dialog) || dialog.dataset.sheetBound) return;
    dialog.dataset.sheetBound = "true";
    const { mobile, reduced } = getMediaQueries();

    function syncHandle() {
      const active = mobile.matches && dialog.open;
      dialog.toggleAttribute("data-mobile-sheet", active);
      if (active) {
        // Clear desktop inline positioning (e.g. later-popup) so CSS anchors cleanly to bottom.
        dialog.style.removeProperty("left");
        dialog.style.removeProperty("top");
        if (!dialog.querySelector(".sheet-handle, .taka-sheet-handle, .artifact-sheet-handle")) {
          const handle = document.createElement("div");
          handle.className = "taka-sheet-handle";
          handle.setAttribute("aria-hidden", "true");
          handle.innerHTML = "<span></span>";
          dialog.prepend(handle);
        }
      } else {
        dialog.style.removeProperty("--sheet-drag-y");
        delete dialog.dataset.sheetDragging;
      }
    }

    let drag = null;
    function clearDrag() {
      if (!drag) return;
      dialog.style.removeProperty("--sheet-drag-y");
      delete dialog.dataset.sheetDragging;
      drag = null;
    }

    dialog.addEventListener("pointerdown", (event) => {
      clearDrag();
      if (!mobile.matches || !dialog.open) return;
      if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
      const target = event.target;
      if (!(target instanceof Element) || target === dialog) return;
      if (target.closest("input[type=range], textarea, canvas, [role=listbox]")) return;
      if (dialog.scrollTop > 1 || hasScrolledAncestor(target, dialog)) return;
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        lastY: event.clientY,
        lastTime: event.timeStamp || Date.now(),
        velocity: 0,
        active: false,
      };
    });

    dialog.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.id || !dialog.open) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.active) {
        if (Math.abs(dx) > 10 && Math.abs(dx) >= Math.abs(dy)) return clearDrag();
        if (dy < 10) return;
        if (dy <= Math.abs(dx) * 1.2) return clearDrag();
        drag.active = true;
        dialog.dataset.sheetDragging = "true";
      }
      const now = event.timeStamp || Date.now();
      const dt = Math.max(1, now - drag.lastTime);
      drag.velocity = (event.clientY - drag.lastY) / dt;
      drag.lastY = event.clientY;
      drag.lastTime = now;
      const offset = Math.max(0, dy);
      dialog.style.setProperty("--sheet-drag-y", (reduced.matches ? 0 : offset) + "px");
    });

    dialog.addEventListener("pointerup", (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dy = event.clientY - drag.y;
      const velocity = drag.velocity;
      const wasActive = drag.active;
      clearDrag();
      if (wasActive && shouldDismissSheet(dy, velocity)) {
        window.takaPulse?.("skip");
        closeSheetSafely(dialog);
      }
    });

    const entry = { dialog, syncHandle };
    activeSheets.add(entry);
    dialog.addEventListener("pointercancel", clearDrag);
    dialog.addEventListener("close", () => {
      syncHandle();
      queueMicrotask(() => {
        if (!dialog.isConnected) activeSheets.delete(entry);
      });
    });
    syncHandle();
  }

  function install() {
    if (typeof document === "undefined" || !document.body?.hasAttribute("data-authenticated")) return;
    try {
      const saved = JSON.parse(localStorage.getItem("taka.display.v1") || "{}");
      applyHandedness(saved?.handedness);
    } catch {
      applyHandedness("right");
    }

    const syncDialog = (dialog, mobile) => {
      if (!isEligibleSheet(dialog)) return;
      attachSheetBehavior(dialog);
      if (dialog.open && mobile.matches) {
        dialog.toggleAttribute("data-mobile-sheet", true);
        dialog.style.removeProperty("left");
        dialog.style.removeProperty("top");
        if (!dialog.querySelector(".sheet-handle, .taka-sheet-handle, .artifact-sheet-handle")) {
          const handle = document.createElement("div");
          handle.className = "taka-sheet-handle";
          handle.setAttribute("aria-hidden", "true");
          handle.innerHTML = "<span></span>";
          dialog.prepend(handle);
        }
      }
    };

    const scan = () => {
      const { mobile } = getMediaQueries();
      for (const dialog of document.querySelectorAll("dialog")) {
        syncDialog(dialog, mobile);
      }
    };

    const observer = new MutationObserver((records) => {
      let dialogs = null;
      for (const record of records) {
        if (record.type === "attributes") {
          if (record.target?.tagName === "DIALOG") {
            dialogs ??= new Set();
            dialogs.add(record.target);
          }
          continue;
        }
        if (record.type === "childList" && record.addedNodes?.length) {
          for (const node of record.addedNodes) {
            if (node?.nodeType !== 1) continue;
            if (node.tagName === "DIALOG") {
              dialogs ??= new Set();
              dialogs.add(node);
            }
            if (typeof node.querySelectorAll === "function") {
              for (const dialog of node.querySelectorAll("dialog")) {
                dialogs ??= new Set();
                dialogs.add(dialog);
              }
            }
          }
        }
      }
      if (!dialogs) return;
      const { mobile } = getMediaQueries();
      for (const dialog of dialogs) syncDialog(dialog, mobile);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    scan();
  }

  const api = {
    SHEET_DISMISS_DISTANCE,
    SHEET_FLING_DISTANCE,
    SHEET_FLING_VELOCITY,
    normalizeHandedness,
    shouldDismissSheet,
    isEligibleSheet,
    applyHandedness,
  };
  if (typeof window !== "undefined") {
    window.takaBottomSheet = api;
    install();
  }
})();
