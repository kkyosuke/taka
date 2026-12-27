// Tab previews and pull-to-refresh share the same undecided diagonal region.
function boardSwipeAxis(dx, dy, resuming = false) {
  const x = Math.abs(dx), y = Math.abs(dy);
  if (y >= 6 && y >= x * 1.2) return "vertical";
  if (x >= (resuming ? 2 : 4) && x > y * 1.25) return "horizontal";
  return "";
}

// Under a short list the touch target can be the main gutter or the viewport.
function onBoardSurface(target, page, y, header) {
  if (page.contains(target)) return true;
  if (target !== page.parentElement && target !== document.body && target !== document.documentElement)
    return false;
  return y >= header.getBoundingClientRect().bottom && y < header.querySelector("nav").getBoundingClientRect().top;
}

function crossesBoardTab(dx, dy, width, direction) {
  return direction * dx >= Math.min(100, width * .25) && Math.abs(dx) > Math.abs(dy) * 1.25;
}

// Count consecutive strokes from the previous destination, not the last URL.
function boardTabTarget(target, dx, dy, width, count) {
  const dir = Math.sign(dx);
  if (!crossesBoardTab(dx, dy, width, dir)) return target;
  return Math.min(count - 1, Math.max(0, target - dir));
}

// Continue the drag velocity. Cap travel time even when several flicks overlap.
function settleTabProgress(start, end, elapsed, velocity) {
  if (elapsed <= 0) return start;
  const distance = end - start;
  const duration = 145 + 185 * Math.min(1.4, Math.abs(distance));
  const t = Math.min(1, elapsed / duration);
  if (t === 1 || !distance) return end;
  const slope = Math.max(0, Math.min(2.5, velocity * duration / distance));
  return start + distance * (t * t * (3 - 2 * t) + slope * t * (1 - t) ** 2);
}

function installBoardTabSwipe({ activePage, resetPull, prepare, finish }) {
  const main = document.querySelector("main");
  const header = document.querySelector("body > header");
  const nav = header?.querySelector("nav");
  const sky = document.getElementById("mobile-sky");
  const phone = matchMedia("(max-width: 800px)");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const tabs = () => [...nav.querySelectorAll("a[href^='#']:not([hidden])")];
  let gesture;
  let suppressClick = false;
  // A short drag can still generate a compatibility click, especially
  // without the animated preview. Never swallow a new tap or keyboard click.
  main.addEventListener("click", event => {
    if (!event.detail || !suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  function endFlight(state, committed) {
    state.flight?.finish(committed);
    state.greeting?.style.removeProperty("--swipe-distance");
    state.greeting?.style.removeProperty("--tab-swipe-x");
    state.flight = state.greeting = undefined;
  }

  function hidePreview(state, index, committed = false) {
    const { element, destination, wasInert } = state.previews.get(index);
    state.previews.delete(index);
    element.style.removeProperty("translate");
    element.style.removeProperty("--tab-swipe-top");
    element.style.removeProperty("--tab-swipe-left");
    element.removeAttribute("data-tab-swipe-neighbor");
    element.inert = wasInert;
    // Keep a single form alive across reversals. Only the visible pair is laid out.
    if (!committed && destination !== "create") finish(destination);
  }

  function reset() {
    detachFlingGuard();
    const state = gesture;
    gesture = undefined;
    if (!state?.previews) return;
    cancelAnimationFrame(state.frame);
    const committed = state.committing && location.hash === state.links[state.target].hash;
    endFlight(state, committed);
    sky?.style.removeProperty("--sky-index");
    for (const key of ["marker-x", "shift", "bar-opacity", "arc-opacity"])
      nav.style.removeProperty("--mobile-nav-" + key);
    state.page.style.removeProperty("translate");
    for (const index of state.previews.keys()) hidePreview(state, index, committed && index === state.target);
    if (state.previewedCreate && (!committed || state.links[state.target].hash !== "#create"))
      finish("create");
    document.documentElement.removeAttribute("data-tab-swipe");
  }

  function available() {
    return phone.matches && !document.hidden && (visualViewport?.scale ?? 1) <= 1.02 &&
      !document.body.classList.contains("todo-keyboard-open") &&
      !document.querySelector("dialog[open], #w02:not([hidden]), #page-schedules[data-plan-detail]:not([hidden]), #cards .outgoing, #cards [data-send-swipe=sending]") &&
      !main.querySelector(':is(select:open, [role=combobox][aria-expanded=true])') &&
      !document.activeElement?.matches(":read-write, textarea") &&
      getSelection()?.isCollapsed !== false;
  }

  function ownsHorizontalDrag(target, page) {
    if (target.closest("input[type=range], [role=slider], [draggable=true], canvas, [role=listbox], [data-binary-swipe] .card, [data-calendar-stage]")) return true;
    for (let node = target; node && node !== page; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX))
        return true;
    }
    return false;
  }

  // Listen to the primary touch pointer. The browser dispatches pointer moves
  // before the legacy touch slop, and owns vertical panning and pinch zoom.
  document.addEventListener("pointerdown", event => {
    if (event.isPrimary) suppressClick = false;
    if (event.pointerType !== "touch") return;
    if (!event.isPrimary || !available()) return reset();
    const { pointerId, clientX: x, clientY: y } = event;
    const width = document.documentElement.clientWidth;
    // Reserve both sides for the system back gesture.
    if (x < 28 || x > width - 28) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    // A tap belongs to the control. Only a competing horizontal interaction
    // takes precedence over tab dragging, including during a second stroke.
    const page = main.querySelector(":scope > #page-" + activePage() + ":not([hidden])");
    if (!page || !onBoardSurface(target, page, y, header) ||
        (page.contains(target) && ownsHorizontalDrag(target, page))) return;
    if (gesture) {
      // Pick up the last painted frame. No navigation, remount or rounding here.
      if (gesture.frame == null || gesture.committing) return;
      cancelAnimationFrame(gesture.frame);
      gesture.frame = undefined;
    } else {
      const links = tabs();
      const index = links.findIndex(link => link.hash === "#" + activePage());
      if (index < 0) return;
      gesture = { width, page, links, index, origin: location.hash, position: index, target: index };
    }
    Object.assign(gesture, { pointerId, x, y, start: gesture.position, dragging: false,
      time: event.timeStamp, velocity: 0 });
  }, { passive: true });

  function begin(state) {
    const navLeft = nav.getBoundingClientRect().left;
    state.markers = state.links.map(link => {
      const box = link.getBoundingClientRect();
      return box.left - navLeft + box.width / 2;
    });
    state.left = main.getBoundingClientRect().left + "px";
    state.top = header.getBoundingClientRect().bottom + 10 + "px";
    state.todoIndex = state.links.findIndex(link => link.hash === "#todo");
    state.previews = new Map();
    if (state.index === state.todoIndex) startFlight(state, state.page);
    document.documentElement.setAttribute("data-tab-swipe", "");
  }

  function startFlight(state, todo) {
    if (todo.hasAttribute("data-todo-compact"))
      state.greeting = todo.querySelector("#todo-compact-status");
    state.flight = window.takaTodoFlight?.beginSwipe(state.width);
  }

  function preview(state, index) {
    if (index === state.index || state.previews.has(index)) return;
    const destination = state.links[index].hash.slice(1);
    const element = document.getElementById("page-" + destination);
    if (!element?.hidden) return;
    state.previews.set(index, { element, destination, wasInert: element.inert });
    element.inert = true;
    prepare(destination);
    if (destination === "create") state.previewedCreate = true;
    element.style.setProperty("--tab-swipe-left", state.left);
    element.style.setProperty("--tab-swipe-top", state.top);
    element.setAttribute("data-tab-swipe-neighbor", "");
    if (index === state.todoIndex) startFlight(state, element);
  }

  // One continuous coordinate drives the visible pair, sky, companion and marker.
  // Keep the real page mounted for scroll, selection, touch targeting and drafts.
  function paint(state, position) {
    const { page, width, index, markers, todoIndex } = state;
    const left = Math.floor(position), right = Math.ceil(position);
    if (left !== Math.floor(state.position) || right !== Math.ceil(state.position)) {
      for (const i of state.previews.keys()) {
        if (i === left || i === right) continue;
        if (i === todoIndex) endFlight(state, false);
        hidePreview(state, i);
      }
      preview(state, left);
      if (left !== right) preview(state, right);
    }
    state.position = position;
    const distance = Math.min(1, Math.abs(position - todoIndex));
    if (state.greeting) {
      state.greeting.style.setProperty("--swipe-distance", distance);
      state.greeting.style.setProperty("--tab-swipe-x", (todoIndex - position) * width + "px");
    }
    state.flight?.draw(position - todoIndex);
    // Avoid changing inherited custom properties down the entire task list on every frame.
    page.style.translate = (index - position) * width + "px";
    for (const [i, { element }] of state.previews)
      element.style.translate = (i - position) * width + "px";
    sky?.style.setProperty("--sky-index", position);
    const marker = markers[left] + (markers[right] - markers[left]) * (position - left);
    // Keep left fixed during the drag. Hand the marker back at the exact
    // destination so normal nav taps still get their existing CSS transition.
    if (state.markerBase !== state.target) {
      state.markerBase = state.target;
      nav.style.setProperty("--mobile-nav-marker-x", markers[state.target] + "px");
    }
    nav.style.setProperty("--mobile-nav-shift", marker - markers[state.target] + "px");
    nav.style.setProperty("--mobile-nav-bar-opacity", Math.max(0, 2 * distance - 1));
    nav.style.setProperty("--mobile-nav-arc-opacity", .88 * Math.max(0, 1 - 2 * distance));
  }

  function move(event) {
    const state = gesture;
    if (!state || state.frame != null || state.pointerId !== event.pointerId) return;
    if (state.origin !== location.hash) return reset();
    const dx = event.clientX - state.x;
    if (!state.dragging) {
      const axis = boardSwipeAxis(dx, event.clientY - state.y, !!state.previews);
      if (axis === "vertical") return release(state, 0);
      if (!axis) return;
      if (!available()) return reset();
      state.dragging = true;
      attachFlingGuard();
      suppressClick = true;
      resetPull();
      if (!motion.matches && !state.previews) begin(state);
    }
    const position = Math.min(state.links.length - 1, Math.max(0, state.start - dx / state.width));
    const dt = event.timeStamp - state.time;
    if (dt > 0) state.velocity = (position - state.position) / dt;
    state.time = event.timeStamp;
    if (state.previews && position !== state.position) paint(state, position);
  }

  function release(state, velocity) {
    detachFlingGuard();
    const start = state.position, end = state.target;
    function complete() {
      if (gesture !== state) return;
      if (end === state.index || !available() || state.origin !== location.hash) return reset();
      state.committing = true;
      state.links[end].click();
      if (gesture === state) reset();
    }
    if (!state.previews || start === end) return complete();
    const released = performance.now();
    function step(now) {
      const position = settleTabProgress(start, end, now - released, velocity);
      paint(state, position);
      // Let the endpoint paint before handing transitions back to CSS.
      state.frame = requestAnimationFrame(position === end ? complete : step);
    }
    state.frame = requestAnimationFrame(step);
  }

  function settle(event) {
    const state = gesture;
    if (!state || state.frame != null || state.pointerId !== event.pointerId) return;
    if (event.type === "pointerup" && state.dragging)
      state.target = boardTabTarget(state.target, event.clientX - state.x, event.clientY - state.y,
        state.width, state.links.length);
    release(state, event.timeStamp - state.time > 80 ? 0 : state.velocity);
  }

  // Avoid leaving a native fling that would swallow the next tap on return.
  // Attach only during an active horizontal drag so vertical scrolling stays passive.
  let flingGuarded = false;
  function cancelNativeFling(event) {
    if (gesture?.dragging && event.touches.length === 1 && event.cancelable) event.preventDefault();
  }
  function attachFlingGuard() {
    if (flingGuarded) return;
    flingGuarded = true;
    main.addEventListener("touchmove", cancelNativeFling, { passive:false });
  }
  function detachFlingGuard() {
    if (!flingGuarded) return;
    flingGuarded = false;
    main.removeEventListener("touchmove", cancelNativeFling);
  }
  document.addEventListener("pointermove", move, { passive: true, capture: true });
  document.addEventListener("pointerup", settle, { passive: true, capture: true });
  document.addEventListener("pointercancel", settle, { passive: true, capture: true });
  document.addEventListener("visibilitychange", reset);
  window.addEventListener("resize", reset);
  phone.addEventListener("change", reset);
  // Stop an animated preview, but keep tracking a pending touch. The change
  // notification can arrive after pointerdown and before the first move.
  motion.addEventListener("change", () => {
    if (gesture?.previews) reset();
  });
  return { reset, get committing() { return Boolean(gesture?.committing); } };
}
