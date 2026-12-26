// Disable browser-level two-finger pinch zoom across the authenticated board
// (including iOS Safari / PWA where viewport user-scalable=no is ignored),
// while preserving calendar Month<->Week<->Day pinch and image editor zoom.
(() => {
  const CALENDAR_PINCH_SELECTOR = "[data-calendar-stage]";
  const IMAGE_EDITOR_ZOOM_SELECTOR = ".image-editor .image-stage";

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

  function handleTouchEvent(event) {
    if (!event.cancelable) return;
    const touchesLength = event.touches?.length ?? 0;
    const hasPinchScale =
      typeof event.scale === "number" && Number.isFinite(event.scale) && event.scale !== 1;
    if (touchesLength <= 1 && !hasPinchScale) return;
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

  function handleGestureEvent(event) {
    if (!event.cancelable) return;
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
    targetDoc.addEventListener("touchstart", handleTouchEvent, { passive: false });
    targetDoc.addEventListener("touchmove", handleTouchEvent, { passive: false });
    targetDoc.addEventListener("gesturestart", handleGestureEvent, { passive: false });
    targetDoc.addEventListener("gesturechange", handleGestureEvent, { passive: false });
    attached = true;
    return true;
  }

  const api = {
    CALENDAR_PINCH_SELECTOR,
    IMAGE_EDITOR_ZOOM_SELECTOR,
    classifyZoomTarget,
    shouldPreventTouchZoom,
    shouldPreventGestureZoom,
    attach,
  };

  if (typeof window !== "undefined") {
    window.takaZoomLock = api;
    attach();
  }
})();
