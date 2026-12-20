function crossesBoardTab(dx, dy, width, direction) {
  return direction * dx >= Math.min(100, width * .25) && Math.abs(dx) > Math.abs(dy) * 1.25;
}

// Continue the last drag velocity and arrive at rest. Limit the initial
// tangent so even a flick cannot overshoot or reverse the return path.
function settleTabProgress(start, end, elapsed, velocity) {
  if (elapsed <= 0) return start;
  const distance = end - start;
  const duration = 180 + 240 * Math.abs(distance);
  const t = Math.min(1, elapsed / duration);
  if (t === 1 || !distance) return end;
  const slope = Math.max(0, Math.min(2, velocity * duration / distance));
  return start + distance * (t * t * (3 - 2 * t) + slope * t * (1 - t) ** 2);
}

// Animate adjacent main tabs without creating a second interactive board.
function installBoardTabSwipe({ activePage, resetPull, prepare, finish }) {
  const main = document.querySelector("main");
  const header = document.querySelector("body > header");
  const nav = header?.querySelector("nav");
  const sky = document.getElementById("mobile-sky");
  const phone = matchMedia("(max-width: 800px)");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const controls = "a, button, input, textarea, select, label, summary, [contenteditable], [role=slider], [draggable=true]";
  const tabs = () => [...nav.querySelectorAll("a[href^='#']:not([hidden])")];
  let gesture;

  function reset() {
    const state = gesture;
    gesture = undefined;
    document.removeEventListener("touchmove", move, true);
    if (!state?.neighbor) return;
    cancelAnimationFrame(state.frame);
    state.flight?.finish(state.committing && location.hash === state.link.hash);
    state.todo?.style.removeProperty("--swipe-distance");
    sky?.style.removeProperty("--sky-index");
    for (const key of ["marker-x", "bar-opacity", "arc-opacity"])
      nav.style.removeProperty("--mobile-nav-" + key);
    const { page, neighbor, destination, wasInert } = state;
    page.style.removeProperty("--tab-swipe-x");
    neighbor.style.removeProperty("--tab-swipe-x");
    neighbor.style.removeProperty("--tab-swipe-top");
    neighbor.style.removeProperty("--tab-swipe-left");
    neighbor.removeAttribute("data-tab-swipe-neighbor");
    neighbor.inert = wasInert;
    document.documentElement.removeAttribute("data-tab-swipe");
    finish(destination);
  }

  function available() {
    return phone.matches && !document.hidden && (visualViewport?.scale ?? 1) <= 1.02 &&
      !document.body.classList.contains("todo-keyboard-open") &&
      !document.querySelector("dialog[open], #w02:not([hidden]), #cards .outgoing") &&
      !document.activeElement?.matches("input, textarea, [contenteditable]") &&
      getSelection()?.isCollapsed !== false;
  }

  function nestedScroller(target, page) {
    for (let node = target; node && node !== page; node = node.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(node);
      if ((node.scrollWidth > node.clientWidth && /auto|scroll/.test(overflowX)) ||
          (node.scrollHeight > node.clientHeight && /auto|scroll/.test(overflowY))) return true;
    }
    return false;
  }

  document.addEventListener("touchstart", event => {
    // A new stroke may arrive during the last few frames of the previous one.
    const continuing = gesture?.complete && !gesture.committing;
    if (continuing) gesture.complete();
    if (gesture) return reset();
    if (!available() || event.touches.length !== 1) return;
    const { identifier, clientX: x, clientY: y } = event.touches[0];
    const target = continuing ? document.elementFromPoint(x, y) : event.target;
    if (!(target instanceof Element)) return;
    // Fields and their labels cover most of Create. While editing, available()
    // blocks navigation. Otherwise only a horizontal drag takes over from a tap.
    const control = target.closest(controls);
    const createField = control?.matches("#create-editor :is(label, input:not([type]), input[type=date], textarea, select)");
    if (control && !createField) return;
    const page = main.querySelector(":scope > #page-" + activePage() + ":not([hidden])");
    if (!page) return;
    if (target === main || target === document.body || target === document.documentElement) {
      // A short list or empty notices can leave most of the sky uncovered.
      if (y < header.getBoundingClientRect().bottom || y >= nav.getBoundingClientRect().top) return;
    } else if (!page.contains(target) || nestedScroller(target, page)) return;
    const links = tabs();
    const index = links.findIndex(link => link.hash === "#" + activePage());
    if (index < 0) return;
    const width = document.documentElement.clientWidth;
    // Reserve both sides for Android's system back gesture.
    if (x < 28 || x > width - 28) return;
    gesture = { identifier, x, y, width, page, links, index, origin: location.hash,
      progress: 0, time: event.timeStamp, velocity: 0 };
    document.addEventListener("touchmove", move, { capture: true, passive: false });
  }, { passive: true });

  function paint(state, progress) {
    const { page, neighbor, dir, width, index, startX, endX, todoIndex } = state;
    const slot = index - dir * progress;
    const distance = Math.min(1, Math.abs(slot - todoIndex));
    state.todo?.style.setProperty("--swipe-distance", distance);
    state.flight?.draw(progress);
    page.style.setProperty("--tab-swipe-x", dir * width * progress + "px");
    neighbor.style.setProperty("--tab-swipe-x", dir * width * (progress - 1) + "px");
    sky?.style.setProperty("--sky-index", slot);
    nav.style.setProperty("--mobile-nav-marker-x", startX + (endX - startX) * progress + "px");
    nav.style.setProperty("--mobile-nav-bar-opacity", Math.max(0, 2 * distance - 1));
    nav.style.setProperty("--mobile-nav-arc-opacity", .88 * Math.max(0, 1 - 2 * distance));
  }

  function move(event) {
    const state = gesture;
    const touch = event.touches[0];
    if (!state || state.complete) return;
    if (!available() || state.origin !== location.hash ||
        event.touches.length !== 1 || touch.identifier !== state.identifier) return reset();
    const dx = touch.clientX - state.x;
    const absX = Math.abs(dx);
    const absY = Math.abs(touch.clientY - state.y);
    if (!state.link) {
      if (absY >= 10 && absY >= absX * 1.2) return reset();
      if (absX < 12 || absX <= absY * 1.25) return;
      state.dir = dx < 0 ? -1 : 1;
      state.link = state.links[state.index - state.dir];
      if (!state.link) return reset();
      resetPull();
      if (!motion.matches) {
        const destination = state.link.hash.slice(1);
        const neighbor = document.getElementById("page-" + destination);
        if (!neighbor?.hidden) return reset();
        state.destination = destination;
        state.neighbor = neighbor;
        state.wasInert = neighbor.inert;
        neighbor.inert = true;
        prepare(destination);
        const { left } = main.getBoundingClientRect();
        const navLeft = nav.getBoundingClientRect().left;
        const marker = link => {
          const box = link.getBoundingClientRect();
          return box.left - navLeft + box.width / 2;
        };
        state.startX = marker(state.links[state.index]);
        state.endX = marker(state.link);
        state.todoIndex = state.links.findIndex(link => link.hash === "#todo");
        neighbor.style.setProperty("--tab-swipe-left", left + "px");
        neighbor.style.setProperty("--tab-swipe-top", header.getBoundingClientRect().bottom + 10 + "px");
        document.documentElement.setAttribute("data-tab-swipe", "");
        neighbor.setAttribute("data-tab-swipe-neighbor", "");
        if (destination === "todo" || state.index === state.todoIndex) {
          state.todo = destination === "todo" ? neighbor : state.page;
          state.flight = window.takaTodoFlight?.beginSwipe(destination === "todo", state.dir, state.width);
        }
      }
    }
    if (event.cancelable) event.preventDefault();
    const progress = Math.min(1, Math.max(0, state.dir * dx / state.width));
    const dt = event.timeStamp - state.time;
    if (dt > 0) state.velocity = (progress - state.progress) / dt;
    state.time = event.timeStamp;
    state.progress = progress;
    if (state.neighbor) paint(state, progress);
  }

  function settle(event) {
    const state = gesture;
    if (!state || state.complete) return;
    const release = [...event.changedTouches].find(touch => touch.identifier === state.identifier);
    if (!release) return;
    const dx = release.clientX - state.x;
    const advance = event.type === "touchend" && state.link && available() &&
      state.origin === location.hash && crossesBoardTab(dx, release.clientY - state.y, state.width, state.dir);
    state.complete = () => {
      if (gesture !== state) return;
      if (!advance || !available() || state.origin !== location.hash ||
          state.link.getAttribute("aria-current") === "page") return reset();
      // Keep the final pose until route() takes ownership of the same frame.
      state.committing = true;
      state.link.click();
      if (gesture === state) reset();
    };
    if (!state.neighbor || motion.matches) return state.complete();
    document.removeEventListener("touchmove", move, true);
    const start = state.progress, end = advance ? 1 : 0;
    const velocity = event.timeStamp - state.time > 80 ? 0 : state.velocity;
    const released = performance.now();
    function step(now) {
      const progress = settleTabProgress(start, end, now - released, velocity);
      paint(state, progress);
      // Paint the endpoint before re-enabling CSS transitions, or the
      // previous frame's residual distance would ease a second time.
      state.frame = requestAnimationFrame(progress === end ? state.complete : step);
    }
    state.frame = requestAnimationFrame(step);
  }

  document.addEventListener("touchend", settle, { passive: true, capture: true });
  document.addEventListener("touchcancel", settle, { passive: true, capture: true });
  document.addEventListener("visibilitychange", reset);
  window.addEventListener("resize", reset);
  phone.addEventListener("change", reset);
  motion.addEventListener("change", reset);
  return { reset, get committing() { return Boolean(gesture?.committing); } };
}
