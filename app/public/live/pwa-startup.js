// Startup is decorative: never delay hydration, touch, keyboard or auth.
function setupPwaStartup() {
  if (window.takaPwaStartup) return;
  const stage = document.querySelector(".pwa-startup");
  if (!stage) return;
  const board = stage.dataset.startup === "board";
  const startupTodo = board && (!location.hash || location.hash === "#todo");
  if (board && !startupTodo) {
    stage.hidden = true;
    return;
  }
  const wash = stage.querySelector(".pwa-startup-wash");
  const label = stage.querySelector(".pwa-startup-label");
  const bird = stage.querySelector("img");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let started = false;
  let finished = false;
  let masked, animations = [];
  const deadline = setTimeout(ready, 1450);
  const interaction = ["pointerdown", "keydown", "focusin", "hashchange", "pagehide"];
  for (const event of interaction) window.addEventListener(event, finish, true);
  still.addEventListener("change", finish);

  function finish() {
    if (finished) return;
    finished = true;
    started = true;
    clearTimeout(deadline);
    for (const event of interaction) window.removeEventListener(event, finish, true);
    still.removeEventListener("change", finish);
    for (const animation of animations) animation.cancel();
    masked?.classList.remove("pwa-startup-target");
    if (board) stage.remove();
    else stage.hidden = true;
    if (board) {
      const url = new URL(location.href);
      url.searchParams.delete("launch");
      history.replaceState(history.state, "", url);
      // The board may still be loading when the splash expires or is dismissed.
      if (document.querySelector("#page-todo[data-todo-loading]:not([hidden])"))
        window.takaTodoFlight?.resumeLoading();
    }
  }
  function ready() {
    if (started) return;
    started = true;
    clearTimeout(deadline);
    // One paint of the launch surface when it was loaded from warm cache.
    requestAnimationFrame(() => requestAnimationFrame(land));
  }
  function land() {
    if (finished || !stage.isConnected || document.hidden || getComputedStyle(stage).visibility === "hidden" || !bird.complete || !bird.naturalWidth ||
        typeof bird.animate !== "function") return finish();
    stage.dataset.startupRunning = "";
    stage.setAttribute("aria-hidden", "true");
    const visible = (el) => {
      const rect = el?.getBoundingClientRect();
      return rect?.width && rect.height && rect.bottom > 0 && rect.top < innerHeight &&
        getComputedStyle(el).visibility === "visible";
    };
    const orb = board ? document.querySelector("nav .home-icon") : null;
    const host = (board
      ? ["#cards .deck:not(.outgoing) .todo-perched-bird", "#todo-greeting-replay svg", "#page-todo .hero img"]
      : ["main .sky img"]).map(selector => document.querySelector(selector)).find(visible);
    const intoOrb = visible(orb);
    const target = intoOrb ? orb : host;
    const to = target?.getBoundingClientRect();
    const from = bird.getBoundingClientRect();
    const moving = !still.matches && from.width && to?.width && to.height;
    const fade = (element, duration) => element.animate([{opacity:1},{opacity:0}],
      {duration, easing:"ease-out", fill:"forwards"});
    animations = [fade(wash, still.matches ? 110 : 230), fade(label, still.matches ? 110 : 150)];
    if (moving) {
      // The orb itself stays visible. Reveal the existing Todo pose only
      // once the startup bird has gone into the orb, not during the arc.
      masked = host;
      masked?.classList.add("pwa-startup-target");
      stage.dataset.startupDestination = intoOrb ? "todo-orb" : board ? "todo" : "auth";
      const x = to.x + to.width / 2 - from.x - from.width / 2;
      const y = to.y + to.height / 2 - from.y - from.height / 2;
      const scale = (intoOrb ? Math.min(to.width, to.height) * .38 : to.width) / from.width;
      const bend = Math.min(60, innerWidth * .15);
      const flight = bird.animate([
        { transform: "none" },
        { transform: `translate(${x * .6 - bend}px,${y * .55}px) scale(${(1 + scale) / 2}) rotate(-13deg)`, offset: .57 },
        { transform: `translate(${x * .94}px,${y * .94}px) scale(${scale + .12})`, opacity: 1, offset: .85 },
        { transform: `translate(${x}px,${y}px) scale(${scale})`, opacity: intoOrb ? 0 : 1 },
      ], {duration: 420, easing:"cubic-bezier(.33,0,.22,1)", fill:"forwards"});
      flight.id = "pwa-hayate-land";
      animations.push(flight);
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
      return startupTodo && !finished && !document.querySelector("#page-todo")?.hidden;
    },
  };
}

setupPwaStartup();
if (!window.takaPwaStartup && document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", setupPwaStartup, {once:true});
