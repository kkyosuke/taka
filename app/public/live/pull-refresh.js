function isPullRefreshPage(page) {
  return ["todo", "tasks", "schedules", "notices"].includes(page);
}

// Start close to the finger, then add resistance without a hard stop.
function pullDistance(dy, start = 0) {
  const limit = 120;
  return limit - (limit - start) * Math.exp(-Math.max(0, dy) / limit);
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
  const threshold = 64;
  // Schedule summaries are full-card links. Allow a pull from the card,
  // while preserving taps, nested scrolling and other interactive controls.
  const controls = "a, button, input, textarea, select, label, summary, [contenteditable], [role=slider]";
  let gesture, inFlight = false, hideTimer, generation = 0, rebound;

  // An interrupted rebound can be picked up at its current position.
  const offset = () => parseFloat(getComputedStyle(main).top) || 0;

  // Relative positioning leaves the fixed Todo flight layer in viewport coordinates.
  function shift(distance, immediate = false) {
    if (reducedMotion.matches) {
      // Errors persist until retry. Reserve their space even with motion disabled.
      distance = notice.dataset.state === "error" && distance ? distance : 0;
    }
    const top = distance ? distance + "px" : "";
    if (main.style.top === top) return;
    const from = immediate || reducedMotion.matches ? distance : offset();
    rebound?.cancel();
    main.style.position = distance ? "relative" : "";
    main.style.top = top;
    if (from !== distance) {
      rebound = main.animate([
        { position: "relative", top: from + "px" },
        { position: "relative", top: distance + "px" },
      ], { duration: 420, easing: "cubic-bezier(.22, 1.6, .42, 1)" });
    }
  }

  function surface() {
    if (!phone.matches || detailIsOpen() || document.hidden || (window.visualViewport?.scale ?? 1) > 1.02 ||
        document.body.classList.contains("todo-keyboard-open") ||
        document.querySelector("dialog[open]")) return null;
    if (!isPullRefreshPage(currentPage)) return null;
    return document.getElementById("page-" + currentPage);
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
    gesture = null;
    document.removeEventListener("touchmove", move, true);
  }
  function cancel() {
    stopTracking();
    if (notice.dataset.state === "pulling" || notice.dataset.state === "armed") show();
  }
  function reset() {
    stopTracking();
    generation++;
    shift(0, true);
    rebound?.cancel();
    show();
  }

  function insideScroller(target, board) {
    for (let node = target; node && node !== board; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight &&
          /^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) return true;
    }
    return false;
  }
  document.addEventListener("touchstart", event => {
    if (gesture) cancel();
    const board = surface();
    if (!board || inFlight || event.touches.length !== 1 ||
        !(event.target instanceof Element) || !board.contains(event.target) ||
        document.activeElement?.matches("input:not([type=checkbox]):not([type=radio]), textarea, [contenteditable]") ||
        insideScroller(event.target, board) || getSelection()?.isCollapsed === false) return;
    const control = event.target.closest(controls);
    if (control && !control.matches(
      "#page-schedules:not([data-plan-detail]) a.plan-summary, #todo-later[data-featured] :is(.later-note-title, .later-note-return)"
    )) return;
    const { identifier, clientX, clientY } = event.touches[0];
    const startsAtEdge = scrollY <= 1;
    gesture = { board, identifier, clientX, clientY, state: "",
      nativeScroll: !startsAtEdge,
      edge: startsAtEdge ? { clientX, clientY } : null,
    };
    // Keep compositor scrolling entirely native for a touch that starts below
    // the top. Once it reaches the edge, overscroll-behavior suppresses the
    // browser refresh; those same passive/non-cancelable moves drive ours.
    document.addEventListener("touchmove", move, { capture: true, passive: !startsAtEdge });
  }, { capture: true, passive: true });

  function move(event) {
    const touch = event.touches[0];
    if (!gesture || event.touches.length !== 1 || touch.identifier !== gesture.identifier ||
        surface() !== gesture.board) return cancel();
    if (scrollY > 1) {
      const dx = Math.abs(touch.clientX - gesture.clientX);
      if (dx > 7 && dx > Math.abs(touch.clientY - gesture.clientY)) return cancel();
      if (gesture.state) show();
      gesture.state = "";
      gesture.start = undefined;
      gesture.edge = null;
      return;
    }
    // Reset the origin on first contact with the top. The movement used to
    // scroll the page must never count toward the refresh threshold.
    gesture.edge ??= { clientX: touch.clientX, clientY: touch.clientY };
    const dx = Math.abs(touch.clientX - gesture.edge.clientX);
    const dy = touch.clientY - gesture.edge.clientY;
    if (dy < -4 || (dx > 7 && dx > Math.abs(dy))) return cancel();
    if (!gesture.nativeScroll && event.cancelable && dy >= 4 && dy > dx * 1.2)
      event.preventDefault();
    if (dy < 8 || dy <= dx * 1.2) {
      if (gesture.state) {
        gesture.state = "";
        gesture.start = undefined;
        show();
      }
      return;
    }
    const state = dy >= threshold ? "armed" : "pulling";
    if (!reducedMotion.matches) {
      gesture.start ??= Math.max(0, offset());
      shift(pullDistance(dy, gesture.start), true);
      if (state === "pulling") notice.style.setProperty("--pull-progress", dy / threshold);
    }
    if (gesture.state !== state) {
      gesture.state = state;
      show(state);
    }
  }

  async function update(board) {
    if (!board || inFlight) return;
    inFlight = true;
    const ticket = ++generation;
    show("loading");
    let result;
    try {
      result = await refreshBoard();
    } catch {
      result = false;
    } finally {
      inFlight = false;
    }
    if (ticket !== generation) return;
    if (surface() === board) show(result === true ? "success" : result === false ? "error" : undefined);
    else show();
  }
  document.addEventListener("touchend", event => {
    if (!gesture) return;
    const { board, state, identifier, edge } = gesture;
    const release = [...event.changedTouches].find(touch => touch.identifier === identifier);
    if (!release) return;
    if (!edge) return cancel();
    const dy = release.clientY - edge.clientY;
    const dx = Math.abs(release.clientX - edge.clientX);
    if (state === "armed" && dy >= threshold && dy > dx * 1.2 &&
        surface() === board && scrollY <= 1) {
      stopTracking();
      void update(board);
    } else cancel();
  }, { capture: true, passive: true });
  document.addEventListener("touchcancel", cancel, { passive: true, capture: true });
  retry.addEventListener("click", () => void update(surface()));
  phone.addEventListener("change", reset);
  reducedMotion.addEventListener("change", reset);
  document.addEventListener("visibilitychange", reset);
  return {
    reset,
    recovered() {
      if (notice.dataset.state === "error") show();
    },
  };
}
