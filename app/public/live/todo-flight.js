// Authenticated mobile Todo decoration. Board data, DOM and focus stay owned by
// renderTodo. A flight may run alongside real state, but never decides it.
window.takaTodoFlight = (() => {
  const todo = document.querySelector("#page-todo");
  const cards = document.querySelector("#cards");
  const orb = document.querySelector("nav .home-icon");
  let loadedFromWaiting = false;
  let phase = "";
  let queued = false;
  let cleanup = () => {};
  const stop = () => {
    const dispose = cleanup;
    cleanup = () => {};
    dispose();
  };
  const position = (x, y, scale, tilt = 0, opacity = 1) => ({
    transform: `translate(${x}px,${y}px) scale(${scale}) rotate(${tilt}deg)`,
    opacity,
  });
  const center = (rect) => [rect.x + rect.width / 2, rect.y + rect.height / 2];
  function play(kind, frames, duration, companion) {
    stop();
    const stage = document.createElement("div");
    stage.className = "todo-flight-stage";
    stage.setAttribute("aria-hidden", "true");
    stage.dataset.phase = kind;
    const bird = new Image(54, 54);
    bird.className = "todo-flight-bird";
    bird.src = "/brand/mascot.svg";
    bird.alt = "";
    stage.append(bird);
    todo.append(stage);
    const animation = bird.animate(frames, { duration, fill: "both" });
    cleanup = () => {
      animation.cancel();
      companion?.cancel();
      stage.remove();
    };
    animation.finished.then(() => {
      if (stage.isConnected) stop();
    }, () => {});
  }

  function orbit() {
    const [sx, sy] = center(orb.getBoundingClientRect());
    const sky = todo.querySelector(".todo-compact-banner").getBoundingClientRect();
    const cx = sky.x + sky.width / 2;
    const cy = sky.y + sky.height + 58;
    const radius = Math.min(77, sky.width / 4);
    play("orbit", [
      { ...position(sx, sy, .79), offset: 0, easing: "cubic-bezier(.24,.6,.39,1)" },
      { ...position(cx - radius, cy + 26, .76, -13), offset: .37 },
      { ...position(cx - 24, cy - 28, .47, -5, .80), offset: .50 },
      { ...position(cx + radius, cy - 12, .65, 17), offset: .62 },
      { ...position(cx + 51, cy + 38, 1.01, 12), offset: .75 },
      { ...position(cx - radius, cy + 26, .83, -15), offset: .87, easing: "ease-out" },
      { ...position(sx, sy, .79), offset: 1 },
    ], 1160);
  }

  function arrive(state, from) {
    if (state === "zero") {
      const mark = todo.querySelector(".todo-compact-banner img");
      if (!mark?.getBoundingClientRect().width) return;
      const [x, y] = center(mark.getBoundingClientRect());
      const [sx, sy] = from ?? [x + 36, y - 26];
      play("greet", [
        { ...position(sx, sy, .65, -8), easing: "cubic-bezier(.22,.75,.35,1)" },
        { ...position(x, y, .87, 2), offset: .73, easing: "ease-out" },
        position(x, y, mark.width / 54),
      ], 280);
      return;
    }
    const card = cards.querySelector(".deck:not(.outgoing) article.card");
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const y = rect.top - 19;
    if (y < 0 || y > innerHeight - 80) return;
    // The card is in the real deck as soon as data resolves. The same
    // short translation moves the visible card and the bird at its corner.
    const x = Math.min(rect.right - 48, rect.left + rect.width * .72);
    const distance = Math.min(72, rect.width * .22);
    const duration = 420;
    const eased = "cubic-bezier(.18,.74,.35,1)";
    const landing = card.animate([
      { transform: `translateX(${distance}px) rotate(.7deg)`, easing: eased },
      { transform: "none", offset: .78 },
      { transform: "none" },
    ], duration);
    play("land", [
      { ...position(x + distance, y - 5, .86, -11), easing: eased },
      { ...position(x, y, .93, -4), offset: .78, easing: "ease-in" },
      position(x + 14, y - 20, .57, 9, 0),
    ], duration, landing);
  }

  function render() {
    const active = document.activeElement;
    const allowed = phone.matches && !reducedMotion.matches && !todo.hidden &&
      !answered && !detailIsOpen() && !document.hidden &&
      !document.querySelector("dialog[open]") &&
      !cards.contains(active) && !document.body.classList.contains("todo-keyboard-open");
    const next = !allowed ? "" : cards.dataset.todoState === "loading" ? "loading"
      : cards.querySelector(".deck:not(.outgoing) article.card") ? "card"
      : todo.hasAttribute("data-todo-compact") ? "zero" : "";
    if (phase === next) return;
    phase = next;
    const departing = todo.querySelector(".todo-flight-stage[data-phase=orbit] img");
    const from = departing ? center(departing.getBoundingClientRect()) : null;
    stop();
    if (next === "loading") {
      loadedFromWaiting = true;
      orbit();
    } else {
      if (next && loadedFromWaiting) arrive(next, from);
      loadedFromWaiting = false;
    }
  }
  function update() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      render();
    });
  }
  // Let the user's first interaction, viewport change or navigation win.
  document.addEventListener("focusin", (event) => {
    if (cards.contains(event.target) || event.target.closest("dialog")) stop();
  });
  document.addEventListener("pointerdown", (event) => {
    if (cards.contains(event.target) || !todo.contains(event.target)) stop();
  }, { capture: true });
  for (const target of [window, window.visualViewport]) {
    target?.addEventListener("resize", stop);
  }
  document.addEventListener("visibilitychange", update);
  reducedMotion.addEventListener("change", update);
  return { update };
})();
