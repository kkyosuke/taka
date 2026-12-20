function crossesBoardTab(dx, dy, width, direction) {
  return direction * dx >= Math.min(100, width * .25) && Math.abs(dx) > Math.abs(dy) * 1.25;
}

// Animate adjacent main tabs without creating a second interactive board.
function installBoardTabSwipe({ activePage, resetPull, prepare, finish }) {
  const main = document.querySelector("main");
  const header = document.querySelector("body > header");
  const nav = header?.querySelector("nav");
  const phone = matchMedia("(max-width: 800px)");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const controls = "a, button, input, textarea, select, label, summary, [contenteditable], [role=slider], [draggable=true]";
  const tabs = () => [...nav.querySelectorAll("a[href^='#']:not([hidden])")];
  let gesture;

  function reset() {
    const state = gesture;
    gesture = undefined;
    document.removeEventListener("touchmove", move, true);
    state?.animations?.forEach(animation => animation.cancel());
    if (!state?.neighbor) return;
    const { page, neighbor, destination, wasInert } = state;
    page.style.removeProperty("--tab-swipe-x");
    neighbor.style.removeProperty("--tab-swipe-x");
    neighbor.style.removeProperty("--tab-swipe-top");
    neighbor.style.removeProperty("--tab-swipe-left");
    neighbor.style.removeProperty("--tab-swipe-width");
    neighbor.removeAttribute("data-tab-swipe-neighbor");
    neighbor.inert = wasInert;
    document.documentElement.removeAttribute("data-tab-swipe");
    finish(destination);
  }

  function available() {
    return phone.matches && !document.hidden && (visualViewport?.scale ?? 1) <= 1.02 &&
      !document.body.classList.contains("todo-keyboard-open") &&
      !document.querySelector("dialog[open], #w02:not([hidden])") &&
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

  main.addEventListener("touchstart", event => {
    if (gesture) return reset();
    if (!available() || event.touches.length !== 1 || !(event.target instanceof Element) ||
        event.target.closest(controls)) return;
    const page = main.querySelector(":scope > #page-" + activePage() + ":not([hidden])");
    if (!page?.contains(event.target) || nestedScroller(event.target, page)) return;
    const links = tabs();
    const index = links.findIndex(link => link.hash === "#" + activePage());
    if (index < 0) return;
    const { identifier, clientX: x, clientY: y } = event.touches[0];
    const width = document.documentElement.clientWidth;
    // Reserve both sides for Android's system back gesture.
    if (x < 28 || x > width - 28) return;
    gesture = { identifier, x, y, width, page, links, index, origin: location.hash, dx: 0 };
    document.addEventListener("touchmove", move, { capture: true, passive: false });
  }, { passive: true });

  function move(event) {
    const state = gesture;
    const touch = event.touches[0];
    if (!state || state.animations?.length) return;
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
        const { left, width } = state.page.getBoundingClientRect();
        neighbor.style.setProperty("--tab-swipe-left", left + "px");
        neighbor.style.setProperty("--tab-swipe-width", width + "px");
        neighbor.style.setProperty("--tab-swipe-top", header.getBoundingClientRect().bottom + 10 + "px");
        document.documentElement.setAttribute("data-tab-swipe", "");
        neighbor.setAttribute("data-tab-swipe-neighbor", "");
      }
    }
    if (event.cancelable) event.preventDefault();
    state.dx = state.dir * Math.min(state.width, Math.max(0, state.dir * dx));
    if (state.neighbor) {
      state.page.style.setProperty("--tab-swipe-x", state.dx + "px");
      state.neighbor.style.setProperty("--tab-swipe-x", state.dx - state.dir * state.width + "px");
    }
  }

  function settle(event) {
    const state = gesture;
    if (!state || state.animations?.length) return;
    const release = [...event.changedTouches].find(touch => touch.identifier === state.identifier);
    if (!release) return;
    const dx = release.clientX - state.x;
    const advance = event.type === "touchend" && state.link && available() &&
      state.origin === location.hash && crossesBoardTab(dx, release.clientY - state.y, state.width, state.dir);
    const complete = () => {
      if (gesture !== state) return;
      reset();
      if (advance && state.link.getAttribute("aria-current") !== "page") state.link.click();
    };
    if (!state.neighbor || motion.matches || !state.page.animate) return complete();
    document.removeEventListener("touchmove", move, true);
    const end = advance ? state.dir * state.width : 0;
    const timing = { duration: 180, easing: "cubic-bezier(.2,.72,.3,1)", fill: "forwards" };
    const animate = (el, from, to) => el.animate(
      [{ translate: from + "px 0" }, { translate: to + "px 0" }], timing);
    state.animations = [
      animate(state.page, state.dx, end),
      animate(state.neighbor, state.dx - state.dir * state.width, end - state.dir * state.width),
    ];
    Promise.all(state.animations.map(animation => animation.finished)).then(complete, () => {});
  }

  document.addEventListener("touchend", settle, { passive: true, capture: true });
  document.addEventListener("touchcancel", reset, { passive: true, capture: true });
  document.addEventListener("visibilitychange", reset);
  window.addEventListener("resize", reset);
  phone.addEventListener("change", reset);
  motion.addEventListener("change", reset);
  return { reset };
}
