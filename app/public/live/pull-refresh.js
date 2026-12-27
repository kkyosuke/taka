function isPullRefreshPage(page) {
  return ["todo", "tasks", "schedules", "notices"].includes(page);
}

// Start close to the finger, then add resistance without a hard stop.
function pullDistance(dy, start = 0) {
  const limit = 120;
  return limit - (limit - start) * Math.exp(-Math.max(0, dy) / limit);
}

const pullThreshold = 64;

// Once the pull owns the gesture, sideways drift must not drop the content
// or start a different action. Moving back up still disarms the refresh.
function pullPhase(dx, dy, locked) {
  if (!locked) {
    const axis = boardSwipeAxis(dx, dy);
    if (!axis) return "";
    if (axis === "horizontal") return "cancel";
  }
  if (dy <= 0) return "cancel";
  return dy >= pullThreshold ? "armed" : "pulling";
}

function installBoardPullRefresh(refreshBoard) {
  const main = document.querySelector("main");
  const header = document.querySelector("body > header");
  const notice = document.createElement("div");
  notice.id = "board-pull-refresh";
  notice.hidden = true;
  notice.innerHTML = `<i aria-hidden="true"></i>${loadingFlight()}<span aria-hidden="true"></span><button type="button" hidden>再試行</button>`;
  const status = notice.querySelector("span");
  const announcement = document.createElement("span");
  announcement.id = "board-pull-announcement";
  announcement.setAttribute("role", "status");
  const retry = notice.querySelector("button");
  main.before(notice, announcement);
  const messages = {
    pulling: "下に引いて更新",
    armed: "離すと更新",
    loading: "更新中…",
    success: "更新しました",
    error: "更新できませんでした",
  };
  let gesture, inFlight, hideTimer, calendarFailed = false;

  // Only sample the rendered position when picking up an unfinished rebound.
  let layer, rebound, distance = 0;
  function offset() {
    if (rebound?.playState !== "running") return distance;
    const style = getComputedStyle(layer);
    return style.transform === "none" ? parseFloat(style.top) || 0 : new DOMMatrixReadOnly(style.transform).m42;
  }

  function shift(to, immediate = false) {
    if (!layer) return;
    if (reducedMotion.matches) {
      // Errors persist until retry. Reserve their space even with motion disabled.
      if (notice.dataset.state !== "error") to = 0;
      immediate = true;
    }
    if (distance === to && !immediate) return;
    const from = immediate ? to : offset();
    rebound?.cancel();
    rebound = undefined;
    distance = to;
    // Only the pulled page moves. Its vertical transform composes with the
    // tab's horizontal translate without moving the fixed neighboring page.
    // Todo's fixed flight stage needs to stay in viewport coordinates.
    const todo = layer.id === "page-todo";
    const property = todo ? "top" : "transform";
    const pose = y => todo ? y + "px" : `translate3d(0, ${y}px, 0)`;
    layer.style[property] = to ? pose(to) : "";
    if (from !== to) {
      rebound = layer.animate({ [property]: [pose(from), pose(to)] }, {
        duration: 350, easing: "cubic-bezier(.22, 1.38, .42, 1)",
      });
    }
  }

  function surface() {
    if (!phone.matches || detailIsOpen() || document.hidden || (window.visualViewport?.scale ?? 1) > 1.02 ||
        document.body.classList.contains("todo-keyboard-open") ||
        document.querySelector("dialog[open]")) return null;
    if (!isPullRefreshPage(currentPage)) return null;
    const board = document.getElementById("page-" + currentPage);
    return board.hasAttribute("data-plan-detail") ? null : board;
  }

  function show(state) {
    clearTimeout(hideTimer);
    if (!state) {
      shift(0);
      notice.hidden = true;
      status.textContent = "";
      announcement.textContent = "";
      delete notice.dataset.state;
      retry.hidden = true;
      return;
    }
    if (notice.hidden)
      notice.style.setProperty("--pull-header-bottom", header.getBoundingClientRect().bottom + "px");
    notice.hidden = false;
    if (notice.dataset.state !== state) {
      notice.dataset.state = state;
      status.textContent = messages[state];
      announcement.textContent = ["loading", "success", "error"].includes(state) ? messages[state] : "";
    }
    retry.hidden = state !== "error";
    if (state !== "pulling" && state !== "armed") shift(notice.offsetHeight + 10);
    if (state === "success") hideTimer = setTimeout(() => show(), 1200);
  }

  function stopTracking() {
    if (gesture?.frame) cancelAnimationFrame(gesture.frame);
    gesture = null;
    document.removeEventListener("touchmove", move, true);
  }
  function cancel() {
    stopTracking();
    if (notice.dataset.state === "pulling" || notice.dataset.state === "armed") show();
  }
  function reset({ animate = false } = {}) {
    stopTracking();
    // Detach this view's indicator. A new pull may join the same board read
    // without waiting for an unrelated month's request to finish.
    inFlight = null;
    if (!animate) {
      shift(0, true);
      layer = undefined;
    }
    show();
  }

  function ownsDrag(target, board) {
    if (!board.contains(target)) return false;
    if (target.closest("input, textarea, select, label, [contenteditable], [role=slider], [role=combobox], [role=listbox], [draggable=true], canvas")) return true;
    // Keep the reply controls (including skip's hold/flick) independent.
    if (currentPage === "todo" && target.closest("button, a, summary") &&
        !target.closest("#todo-later[data-featured] :is(.later-note-title, .later-note-return)")) return true;
    for (let node = target; node && node !== board; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight &&
          /^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) return true;
    }
    return false;
  }
  document.addEventListener("touchstart", event => {
    if (gesture) cancel();
    const board = surface();
    const target = resolveSwipeTarget(event.target);
    if (!board || inFlight || event.touches.length !== 1 ||
        !target || !onBoardSurface(target, board, event.touches[0].clientY, header) ||
        document.documentElement.hasAttribute("data-tab-swipe") ||
        main.querySelector(":is(select:open, [role=combobox][aria-expanded=true]), #cards .outgoing, #cards [data-send-swipe]") ||
        document.activeElement?.matches("input:not([type=checkbox]):not([type=radio]), textarea, [contenteditable]") ||
        ownsDrag(target, board) || getSelection()?.isCollapsed === false) return;
    const { identifier, clientX, clientY } = event.touches[0];
    const startsAtEdge = scrollY <= 1;
    gesture = { board, identifier, clientX, clientY, state: "", frame: 0,
      nativeScroll: !startsAtEdge,
      edge: startsAtEdge ? { clientX, clientY } : null,
    };
    // Keep compositor scrolling entirely native for a touch that starts below
    // the top. Once it reaches the edge, overscroll-behavior suppresses the
    // browser refresh; those same passive/non-cancelable moves drive ours.
    document.addEventListener("touchmove", move, { capture: true, passive: !startsAtEdge });
  }, { capture: true, passive: true });

  function paint() {
    const { state, dy, start } = gesture;
    gesture.frame = 0;
    if (notice.dataset.state !== state) show(state);
    if (reducedMotion.matches) return;
    shift(pullDistance(dy, start), true);
    if (state === "pulling") notice.style.setProperty("--pull-progress", dy / pullThreshold);
  }

  function move(event) {
    const touch = event.touches[0];
    if (!gesture || event.touches.length !== 1 || touch.identifier !== gesture.identifier ||
        surface() !== gesture.board) return cancel();
    if (scrollY > 1) {
      if (gesture.state || boardSwipeAxis(touch.clientX - gesture.clientX, touch.clientY - gesture.clientY) === "horizontal")
        return cancel();
      gesture.edge = null;
      return;
    }
    // Reset the origin on first contact with the top. The movement used to
    // scroll the page must never count toward the refresh threshold.
    gesture.edge ??= { clientX: touch.clientX, clientY: touch.clientY };
    const dx = touch.clientX - gesture.edge.clientX;
    const dy = touch.clientY - gesture.edge.clientY;
    const state = pullPhase(dx, dy, gesture.state);
    if (state === "cancel") return cancel();
    if (!state) return;
    if (!gesture.nativeScroll && event.cancelable) event.preventDefault();
    layer = gesture.board;
    gesture.start ??= Math.max(0, offset());
    gesture.state = state;
    gesture.dy = dy;
    if (!gesture.frame) gesture.frame = requestAnimationFrame(paint);
  }

  async function update(board) {
    if (!board || inFlight) return;
    const ticket = {};
    inFlight = ticket;
    show("loading");
    const calendar = board.dataset.scheduleView === "calendar";
    let result, month;
    try {
      [result, month] = await Promise.all([
        refreshBoard(),
        calendar ? window.takaScheduleCalendar.refresh({ manual: true }) : true,
      ]);
    } catch {
      result = false;
    }
    if (ticket !== inFlight) return;
    inFlight = null;
    calendarFailed = month === false;
    if (surface() !== board || calendar !== (board.dataset.scheduleView === "calendar")) return show();
    if (result === false || calendarFailed) show("error");
    else show(result && month ? "success" : undefined);
  }
  document.addEventListener("touchend", event => {
    if (!gesture) return;
    const { board, state, identifier, edge } = gesture;
    const release = [...event.changedTouches].find(touch => touch.identifier === identifier);
    if (!release) return;
    if (!edge || event.touches.length) return cancel();
    // A short drag on a link, date or filter must not turn into a tap.
    if (state && event.cancelable) event.preventDefault();
    const dy = release.clientY - edge.clientY;
    if (state === "armed" && dy >= pullThreshold &&
        surface() === board && scrollY <= 1) {
      stopTracking();
      void update(board);
    } else cancel();
  }, { capture: true, passive: false });
  document.addEventListener("touchcancel", cancel, { passive: true, capture: true });
  retry.addEventListener("click", () => void update(surface()));
  phone.addEventListener("change", reset);
  reducedMotion.addEventListener("change", reset);
  document.addEventListener("visibilitychange", reset);
  return {
    reset,
    recovered() {
      // A background board poll does not fetch the separate calendar data.
      if (notice.dataset.state === "error" && !calendarFailed) show();
    },
  };
}
