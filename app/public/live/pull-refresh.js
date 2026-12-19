// The viewport never bounces. Only a deliberate downward pull from the
// top of Todo or the task list can ask the board to fetch a fresh snapshot.
function installBoardPullRefresh(refreshBoard) {
  const main = document.querySelector("main");
  const header = document.querySelector("body > header");
  const notice = document.createElement("div");
  notice.id = "board-pull-refresh";
  notice.hidden = true;
  notice.innerHTML = '<i aria-hidden="true"></i><span aria-hidden="true"></span><button type="button" hidden>再試行</button>';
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
  // A touch beginning on controls (including buttons inside cards) remains
  // a native gesture. Never steal from a focused input or nested scroller.
  const controls = "a, button, input, textarea, select, label, summary, [contenteditable], [role=slider]";
  let gesture, inFlight = false, hideTimer, generation = 0;

  function surface() {
    if (!phone.matches || detailIsOpen() || document.hidden || (window.visualViewport?.scale ?? 1) > 1.02 ||
        document.body.classList.contains("todo-keyboard-open") ||
        document.querySelector("dialog[open]")) return null;
    if (currentPage !== "tasks" && currentPage !== "todo") return null;
    return document.getElementById("page-" + currentPage);
  }

  function show(state) {
    clearTimeout(hideTimer);
    if (!state) {
      notice.hidden = true;
      status.textContent = "";
      announcement.textContent = "";
      delete notice.dataset.state;
      retry.hidden = true;
      return;
    }
    notice.style.setProperty("--pull-header-bottom", header.getBoundingClientRect().bottom + "px");
    notice.dataset.surface = currentPage;
    notice.hidden = false;
    if (notice.dataset.state !== state) {
      notice.dataset.state = state;
      status.textContent = messages[state];
      announcement.textContent = ["loading", "success", "error"].includes(state) ? messages[state] : "";
    }
    retry.hidden = state !== "error";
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
    cancel();
    generation++;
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
    if (!board || inFlight || event.touches.length !== 1 || scrollY > 1 ||
        !(event.target instanceof Element) || !board.contains(event.target) || event.target.closest(controls) ||
        document.activeElement?.matches("input:not([type=checkbox]):not([type=radio]), textarea, [contenteditable]") ||
        insideScroller(event.target, board) || getSelection()?.isCollapsed === false) return;
    const { identifier, clientX, clientY } = event.touches[0];
    gesture = { board, identifier, clientX, clientY, state: "" };
    // A non-passive listener is present only while a top-of-page touch is
    // eligible; normal scrolling elsewhere never waits for it.
    document.addEventListener("touchmove", move, { capture: true, passive: false });
  }, { capture: true, passive: true });

  function move(event) {
    const touch = event.touches[0];
    if (!gesture || event.touches.length !== 1 || touch.identifier !== gesture.identifier ||
        surface() !== gesture.board || scrollY > 1 || !event.cancelable) return cancel();
    const dx = Math.abs(touch.clientX - gesture.clientX);
    const dy = touch.clientY - gesture.clientY;
    if (dy < -4 || (dx > 7 && dx > Math.abs(dy))) return cancel();
    if (dy >= 4 && dy > dx * 1.2) event.preventDefault();
    if (dy < 8 || dy <= dx * 1.2) {
      if (gesture.state) {
        gesture.state = "";
        show();
      }
      return;
    }
    const state = dy >= threshold ? "armed" : "pulling";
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
    const { board, state, identifier } = gesture;
    const release = [...event.changedTouches].find(touch => touch.identifier === identifier);
    if (!release) return;
    const dy = release.clientY - gesture.clientY;
    const dx = Math.abs(release.clientX - gesture.clientX);
    cancel();
    if (state === "armed" && dy >= threshold && dy > dx * 1.2 &&
        surface() === board && scrollY <= 1) void update(board);
  }, { capture: true, passive: true });
  document.addEventListener("touchcancel", cancel, { passive: true, capture: true });
  retry.addEventListener("click", () => void update(surface()));
  phone.addEventListener("change", reset);
  window.addEventListener("hashchange", reset);
  window.addEventListener("popstate", reset);
  document.addEventListener("visibilitychange", reset);
}
