// Pick the tab before the board router starts. Consume the action once so a
// reload, Back, or a later data refresh cannot reopen the chat or timeline.
function applyHomeShortcut() {
  const url = new URL(location.href);
  const action = url.searchParams.get("launch");
  if (!action || action === "home") return;
  const linked = !!url.hash;
  if (!linked) url.hash = action === "today" ? "schedules" : action === "create" ? "create" : "todo";
  url.searchParams.delete("launch");
  history.replaceState(history.state, "", url);
  if (linked || (action !== "ask" && action !== "today")) return;

  // The chat script is deferred. The timeline exists even before its data arrives.
  document.addEventListener("DOMContentLoaded", () => {
    if (location.hash !== url.hash) return;
    if (action === "ask" && !document.querySelector("dialog[open]"))
      document.querySelector("#ask-hayate")?.click();
    if (action === "today") {
      const timeline = document.querySelector("#day-timeline");
      if (timeline) timeline.open = true;
    }
  }, { once: true });
}

// Startup is decorative: never delay hydration, touch, keyboard or auth.
function setupPwaStartup() {
  if (window.takaPwaStartup) return;
  const stage = document.querySelector(".pwa-startup");
  if (!stage) return;
  const board = stage.dataset.startup === "board";
  if (board) applyHomeShortcut();
  const startupTodo = board && (!location.hash || location.hash === "#todo");
  // Keep notification deep links and settings out of the launch sequence.
  if (board && !startupTodo && ![...document.querySelectorAll("nav a")].some(a => a.hash === location.hash)) {
    stage.hidden = true;
    return;
  }
  const wash = stage.querySelector(".pwa-startup-wash");
  const label = stage.querySelector(".pwa-startup-label");
  const bird = stage.querySelector("svg, img");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let started = false;
  let finished = false;
  let handedOff = false;
  let masked, animations = [];
  // The CSS failsafe can already be ticking when a slow script arrives.
  // Count from the same first paint so the wash cannot fade ahead of us.
  const fallback = stage.getAnimations?.().find(a => a.animationName === "startup-failsafe");
  const elapsed = Number(fallback?.currentTime) || 0;
  const deadline = setTimeout(ready, Math.max(0, 1450 - elapsed));
  const interaction = ["pointerdown", "keydown", "focusin", "hashchange", "pagehide"];
  for (const event of interaction) window.addEventListener(event, finish, true);
  still.addEventListener("change", finish);

  function resumeLoading() {
    if (!startupTodo || handedOff || !document.querySelector("#page-todo[data-todo-loading]:not([hidden])")) return false;
    handedOff = true;
    window.takaTodoFlight?.resumeLoading(bird?.getBoundingClientRect());
    return true;
  }
  function finish(event) {
    // The router focuses the heading on first paint of these two tabs.
    if (event?.type === "focusin" && !started && event.target.matches("#create-heading, #notice-heading")) return;
    if (finished) return;
    finished = true;
    started = true;
    clearTimeout(deadline);
    for (const event of interaction) window.removeEventListener(event, finish, true);
    still.removeEventListener("change", finish);
    for (const animation of animations) animation.cancel();
    masked?.classList.remove("pwa-startup-target");
    if (board) {
      resumeLoading();
      stage.remove();
      const url = new URL(location.href);
      url.searchParams.delete("launch");
      history.replaceState(history.state, "", url);
    } else stage.hidden = true;
  }
  function ready() {
    if (started) return;
    started = true;
    clearTimeout(deadline);
    // One paint of the launch surface when it was loaded from warm cache.
    requestAnimationFrame(() => requestAnimationFrame(land));
  }
  function visible(el) {
    const rect = el?.getBoundingClientRect();
    return rect?.width && rect.height && rect.bottom > 0 && rect.top < innerHeight &&
      rect.right > 0 && rect.left < innerWidth && getComputedStyle(el).visibility === "visible";
  }
  function destination() {
    if (!board) return document.querySelector("main .sky img");
    if (document.querySelector('#cards[data-todo-state="error"]')) return;
    // The orb shell is present even when its bird lives on Todo. Measure
    // the actual front artwork, including the paused and snoozed views.
    const hosts = document.querySelectorAll(
      '#page-todo :is([data-companion-image="front"], #todo-greeting-replay svg):not(.outgoing *), #overview > img',
    );
    return [...hosts].find(visible) ?? document.querySelector("nav .home-icon .bird");
  }
  function land() {
    if (finished || !stage.isConnected || document.hidden || getComputedStyle(stage).visibility === "hidden" ||
        !bird || (bird instanceof HTMLImageElement && !bird.naturalWidth) || typeof bird.animate !== "function")
      return finish();
    stage.dataset.startupRunning = "";
    stage.setAttribute("aria-hidden", "true");
    const fade = (element, duration) => element.animate([{opacity:1},{opacity:0}],
      {duration, easing:"ease-out", fill:"forwards"});
    animations = [fade(wash, still.matches ? 110 : 230), fade(label, still.matches ? 110 : 150)];
    const target = destination();
    const from = bird.getBoundingClientRect();
    // The desktop heading is already visible while Todo is loading.
    if (!still.matches && from.height && visible(target)) {
      masked = target;
      masked.classList.add("pwa-startup-target");
      stage.dataset.startupDestination = target.closest(".home-icon") ? "todo-orb" : board ? "todo" : "auth";
      const to = target.getBoundingClientRect();
      const x = to.x + to.width / 2 - from.x - from.width / 2;
      const y = to.y + to.height / 2 - from.y - from.height / 2;
      // Square perches and natural-aspect images both use a contained front pose.
      const art = bird.viewBox?.baseVal;
      const ratio = art ? art.width / art.height : bird.naturalWidth / bird.naturalHeight;
      const scale = Math.min(to.width / ratio, to.height) / from.height;
      const flight = bird.animate([
        { transform: "none" },
        { transform: `translate(${x}px,${y}px) scale(${scale})` },
      ], {duration: Math.min(440, 290 + Math.hypot(x, y) * .4), easing:"cubic-bezier(.35,0,.2,1)", fill:"forwards"});
      flight.id = "pwa-hayate-land";
      animations.push(flight);
    } else if (!still.matches && resumeLoading()) {
      // The phone's loading flight can retarget itself even if the
      // response arrives while the wash is fading.
      bird.style.visibility = "hidden";
    } else animations.push(fade(bird, still.matches ? 110 : 210));
    Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
  }
  if (!board) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready, {once:true});
    else ready();
  }
  window.takaPwaStartup = {
    ready,
    suppressTodoFlight() {
      return startupTodo && !finished && !handedOff && !document.querySelector("#page-todo")?.hidden;
    },
  };
}

setupPwaStartup();
if (!window.takaPwaStartup && document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", setupPwaStartup, {once:true});
