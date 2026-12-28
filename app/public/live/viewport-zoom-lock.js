// Disable browser-level pinch and double-tap zoom across the authenticated board
// (including iOS Safari / PWA where viewport user-scalable=no is ignored and WebKit
// double-tap zoom can bypass CSS touch-action), while preserving calendar
// Month<->Week<->Day pinch, image editor zoom, editable controls, and rapid taps.
(() => {
  const CALENDAR_PINCH_SELECTOR = "[data-calendar-stage]";
  const IMAGE_EDITOR_ZOOM_SELECTOR = ".image-editor .image-stage";
  const DOUBLE_TAP_WINDOW_MS = 350;
  const DOUBLE_TAP_MAX_DISTANCE_PX = 44;
  const TAP_MAX_MOVE_PX = 10;
  const TAP_MAX_DURATION_MS = 350;
  const EDITABLE_SELECTOR =
    'input:not([type="button"],[type="submit"],[type="reset"],[type="checkbox"],[type="radio"]),textarea,select,[contenteditable=""],[contenteditable="true"]';
  const INTERACTIVE_TAP_SELECTOR =
    'button,a[href],summary,[role="button"],[role="tab"],[role="option"],[role="menuitem"],[role="switch"],[role="checkbox"],[role="radio"],input[type="button"],input[type="submit"],input[type="reset"],input[type="checkbox"],input[type="radio"],label';

  function elementFromTarget(target) {
    if (!target || typeof target !== "object") return null;
    if (typeof target.closest === "function") return target;
    if (target.nodeType === 3 && target.parentElement && typeof target.parentElement.closest === "function") {
      return target.parentElement;
    }
    return null;
  }

  function classifyZoomTarget(target) {
    const el = elementFromTarget(target);
    if (!el) return { inCalendar: false, inImageEditor: false };
    return {
      inCalendar: Boolean(el.closest(CALENDAR_PINCH_SELECTOR)),
      inImageEditor: Boolean(el.closest(IMAGE_EDITOR_ZOOM_SELECTOR)),
    };
  }

  function matchesEditable(node) {
    if (!node || typeof node !== "object") return false;
    if (typeof node.matches === "function") return Boolean(node.matches(EDITABLE_SELECTOR));
    if (typeof node.closest === "function") return Boolean(node.closest(EDITABLE_SELECTOR));
    return false;
  }

  function isEditableControl(el) {
    if (el.closest(EDITABLE_SELECTOR)) return true;
    const label = el.closest("label");
    if (!label) return false;
    if (label.control && matchesEditable(label.control)) return true;
    if (typeof label.querySelector === "function" && label.querySelector(EDITABLE_SELECTOR)) return true;
    return false;
  }

  function classifyTapTarget(target) {
    const el = elementFromTarget(target);
    if (!el) return { inImageEditor: false, inEditable: false, interactive: null };
    const inImageEditor = Boolean(el.closest(IMAGE_EDITOR_ZOOM_SELECTOR));
    if (inImageEditor) return { inImageEditor: true, inEditable: false, interactive: null };
    const inEditable = isEditableControl(el);
    if (inEditable) return { inImageEditor: false, inEditable: true, interactive: null };
    return {
      inImageEditor: false,
      inEditable: false,
      interactive: el.closest(INTERACTIVE_TAP_SELECTOR),
    };
  }

  function isInteractiveEnabled(el) {
    if (!el || (typeof el.dispatchEvent !== "function" && typeof el.click !== "function")) return false;
    if (el.isConnected === false || el.disabled === true) return false;
    if (typeof el.matches === "function" && el.matches(":disabled")) return false;
    if (typeof el.getAttribute === "function" && el.getAttribute("aria-disabled") === "true") return false;
    return true;
  }

  function dispatchTapClick(el, x, y) {
    if (typeof el.dispatchEvent === "function" && typeof MouseEvent === "function") {
      el.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
          detail: 1,
          clientX: x,
          clientY: y,
        }),
      );
      return;
    }
    el.click();
  }

  function shouldPreventTouchZoom(opts) {
    if (!opts || !opts.cancelable) return false;
    if (opts.inCalendar || opts.inImageEditor) return false;
    if (typeof opts.touchesLength === "number" && opts.touchesLength > 1) return true;
    if (typeof opts.scale === "number" && Number.isFinite(opts.scale) && opts.scale !== 1) return true;
    return false;
  }

  function shouldPreventGestureZoom(opts) {
    if (!opts || !opts.cancelable) return false;
    if (opts.inImageEditor) return false;
    return true;
  }

  function shouldPreventDoubleTap(opts) {
    if (!opts || !opts.cancelable) return false;
    if (opts.inImageEditor || opts.inEditable) return false;
    const prev = opts.lastTap;
    if (!prev || typeof prev.time !== "number" || !Number.isFinite(prev.time)) return false;
    if (typeof opts.now !== "number" || !Number.isFinite(opts.now)) return false;
    const dt = opts.now - prev.time;
    if (dt < 0 || dt > DOUBLE_TAP_WINDOW_MS) return false;
    if (
      typeof opts.x !== "number" ||
      typeof opts.y !== "number" ||
      typeof prev.x !== "number" ||
      typeof prev.y !== "number" ||
      !Number.isFinite(opts.x) ||
      !Number.isFinite(opts.y) ||
      !Number.isFinite(prev.x) ||
      !Number.isFinite(prev.y)
    ) {
      return false;
    }
    if (Math.hypot(opts.x - prev.x, opts.y - prev.y) > DOUBLE_TAP_MAX_DISTANCE_PX) return false;
    return true;
  }

  let activeTap = null;
  let lastTap = null;

  function resetTapState() {
    activeTap = null;
    lastTap = null;
  }

  function handleTouchEvent(event) {
    if (!event.cancelable) return;
    const touchesLength = event.touches?.length ?? 0;
    const hasPinchScale =
      typeof event.scale === "number" && Number.isFinite(event.scale) && event.scale !== 1;
    if (touchesLength <= 1 && !hasPinchScale) return;
    activeTap = null;
    lastTap = null;
    const scope = classifyZoomTarget(event.target);
    if (
      shouldPreventTouchZoom({
        touchesLength,
        scale: event.scale,
        inCalendar: scope.inCalendar,
        inImageEditor: scope.inImageEditor,
        cancelable: Boolean(event.cancelable),
      })
    ) {
      event.preventDefault();
    }
  }

  function handleTouchStart(event) {
    const touchesLength = event.touches?.length ?? 0;
    const hasPinchScale =
      typeof event.scale === "number" && Number.isFinite(event.scale) && event.scale !== 1;
    if (touchesLength > 1 || hasPinchScale) {
      activeTap = null;
      lastTap = null;
      handleTouchEvent(event);
      return;
    }
    if (touchesLength === 1) {
      const touch = event.touches[0];
      if (touch && typeof touch.clientX === "number" && typeof touch.clientY === "number") {
        activeTap = {
          x: touch.clientX,
          y: touch.clientY,
          time: Date.now(),
          moved: false,
        };
      } else {
        activeTap = null;
      }
    }
  }

  function handleTouchMove(event) {
    if (activeTap && !activeTap.moved && (event.touches?.length ?? 0) === 1) {
      const touch = event.touches[0];
      if (
        touch &&
        (Math.abs(touch.clientX - activeTap.x) > TAP_MAX_MOVE_PX ||
          Math.abs(touch.clientY - activeTap.y) > TAP_MAX_MOVE_PX)
      ) {
        activeTap.moved = true;
      }
    }
    handleTouchEvent(event);
  }

  function handleTouchCancel() {
    activeTap = null;
  }

  function handleTouchEnd(event) {
    const tap = activeTap;
    activeTap = null;
    if ((event.touches?.length ?? 0) > 0) {
      lastTap = null;
      return;
    }
    if (event.defaultPrevented || !tap || tap.moved) {
      lastTap = null;
      return;
    }
    const now = Date.now();
    if (now - tap.time > TAP_MAX_DURATION_MS) {
      lastTap = null;
      return;
    }
    const touch = event.changedTouches?.[0];
    const x = typeof touch?.clientX === "number" ? touch.clientX : tap.x;
    const y = typeof touch?.clientY === "number" ? touch.clientY : tap.y;
    if (Math.abs(x - tap.x) > TAP_MAX_MOVE_PX || Math.abs(y - tap.y) > TAP_MAX_MOVE_PX) {
      lastTap = null;
      return;
    }
    const prev = lastTap;
    const isCloseTap =
      prev !== null &&
      now >= prev.time &&
      now - prev.time <= DOUBLE_TAP_WINDOW_MS &&
      Math.hypot(x - prev.x, y - prev.y) <= DOUBLE_TAP_MAX_DISTANCE_PX;
    lastTap = { x, y, time: now };
    if (!isCloseTap || !event.cancelable) return;
    const tapScope = classifyTapTarget(event.target);
    if (
      shouldPreventDoubleTap({
        cancelable: Boolean(event.cancelable),
        now,
        lastTap: prev,
        x,
        y,
        inEditable: tapScope.inEditable,
        inImageEditor: tapScope.inImageEditor,
      })
    ) {
      event.preventDefault();
      if (isInteractiveEnabled(tapScope.interactive)) {
        dispatchTapClick(tapScope.interactive, x, y);
      }
    }
  }

  function handleGestureEvent(event) {
    if (!event.cancelable) return;
    activeTap = null;
    lastTap = null;
    const scope = classifyZoomTarget(event.target);
    if (
      shouldPreventGestureZoom({
        inImageEditor: scope.inImageEditor,
        cancelable: Boolean(event.cancelable),
      })
    ) {
      event.preventDefault();
    }
  }

  let attached = false;
  function attach(doc) {
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    if (!targetDoc || attached) return false;
    if (!targetDoc.body?.hasAttribute?.("data-authenticated")) return false;
    targetDoc.addEventListener("touchstart", handleTouchStart, { passive: false, capture: true });
    targetDoc.addEventListener("touchmove", handleTouchMove, { passive: false, capture: true });
    targetDoc.addEventListener("touchend", handleTouchEnd, { passive: false });
    targetDoc.addEventListener("touchcancel", handleTouchCancel, { passive: true });
    targetDoc.addEventListener("gesturestart", handleGestureEvent, { passive: false, capture: true });
    targetDoc.addEventListener("gesturechange", handleGestureEvent, { passive: false, capture: true });
    targetDoc.addEventListener("gestureend", handleGestureEvent, { passive: false, capture: true });
    attached = true;
    return true;
  }

  const api = {
    CALENDAR_PINCH_SELECTOR,
    IMAGE_EDITOR_ZOOM_SELECTOR,
    DOUBLE_TAP_WINDOW_MS,
    DOUBLE_TAP_MAX_DISTANCE_PX,
    TAP_MAX_MOVE_PX,
    TAP_MAX_DURATION_MS,
    classifyZoomTarget,
    classifyTapTarget,
    shouldPreventTouchZoom,
    shouldPreventGestureZoom,
    shouldPreventDoubleTap,
    resetTapState,
    attach,
  };

  if (typeof window !== "undefined") {
    window.takaZoomLock = api;
    attach();
  }
})();
