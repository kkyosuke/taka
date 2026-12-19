// Decorative motion consumes the rendered Todo state, never gates hydration,
// focus or real card painting. Only transform and opacity animate on one bird.
window.takaTodoFlight = (() => {
  const todo = document.querySelector("#page-todo");
  const cards = document.querySelector("#cards");
  const nav = document.querySelector("nav");
  const orb = nav.querySelector(".home-icon");
  const header = document.querySelector("body > header");
  const replay = todo.querySelector("#todo-greeting-replay");
  const greeting = todo.querySelector("#todo-greeting-text");
  const companion = window.takaCompanion;
  let reaction;
  function stopReaction() {
    if (!reaction) return;
    reaction.motion?.cancel();
    clearTimeout(reaction.timeout);
    reaction.button.removeAttribute("data-todo-reacting");
    reaction = undefined;
  }
  todo.addEventListener("click", (event) => {
    const button = event.target.closest("#todo-greeting-replay, .todo-perched-react");
    if (!button?.getClientRects().length || !phone.matches || todo.hidden ||
        motion || celebration || cards.querySelector(".outgoing") ||
        document.body.hasAttribute("data-settings-flight") ||
        document.querySelector("dialog[open]")) return;
    const image = button === replay
      ? replay.querySelector(".hayate-lift") : button.previousElementSibling;
    if (!image) return;
    stopReaction();
    if (button === replay && !reducedMotion.matches) {
      // Keep the greeting’s existing wave while adding the same hop as the perch.
      for (const animation of replay.closest(".todo-compact-banner").getAnimations({ subtree: true }))
        animation.currentTime = 0;
    }
    button.dataset.todoReacting = "";
    const move = reducedMotion.matches ? undefined : image.animate([
      { translate: "0", scale: "1", easing: "ease-in" },
      { translate: "0 2px", scale: "1.04 .94", offset: .17, easing: "cubic-bezier(.2,.6,.45,1)" },
      { translate: "0 -15px", scale: "1", offset: .45, easing: "ease-in" },
      { translate: "0", scale: "1.04 .95", offset: .83, easing: "ease-out" },
      { translate: "0", scale: "1" },
    ], 420);
    if (move) move.id = "todo-companion-hop";
    reaction = { button, motion: move, timeout: setTimeout(stopReaction, 620) };
  });
  const birdSize = 54;
  const quiet = [0, 0, 0, 0, 0];
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const center = ({ x, y, width, height }) => [x + width / 2, y + height / 2];
  // Poses contain x/y, scale, bank and opacity. Speeds are per millisecond.
  const pose = (x, y, scale, bank = 0, opacity = 1) => [x, y, scale, bank, opacity];
  const frame = ([x, y, scale, bank, opacity], offset) => ({
    transform: `translate3d(${x}px,${y}px,0) scale(${scale}) rotate(${bank}deg)`,
    opacity: clamp(opacity, 0, 1),
    offset,
  });
  function bridge(a, da, b, db, ms) {
    return (t) => {
      const u = clamp(t / ms, 0, 1), u2 = u * u, u3 = u2 * u;
      return a.map((x, i) => (2 * u3 - 3 * u2 + 1) * x +
        (u3 - 2 * u2 + u) * ms * da[i] +
        (-2 * u3 + 3 * u2) * b[i] + (u3 - u2) * ms * db[i]);
    };
  }

  let queued = false;
  let phase = "";
  let inTodo = false;
  let stage, bird, faces, motion;
  function ensureBird() {
    if (stage) return;
    stage = document.createElement("div");
    stage.className = "todo-flight-stage";
    stage.setAttribute("aria-hidden", "true");
    bird = document.createElement("div");
    bird.className = "todo-flight-bird";
    faces = ["right", "left", "front"].map((side) => {
      const image = new Image(birdSize, birdSize);
      image.className = "todo-flight-face";
      image.dataset.facing = side;
      const companion = window.takaCompanion.current;
      const view = side === "front" ? "front" : "profile";
      image.dataset.companionImage = view;
      image.src = companion[view];
      image.alt = "";
      image.draggable = false;
      bird.append(image);
      return image;
    });
    stage.append(bird);
    todo.append(stage);
  }
  function clearFlight() {
    const previous = motion;
    motion = undefined;
    previous?.animation.cancel();
    previous?.faces.forEach((animation) => animation.cancel());
    stage?.remove();
    stage = bird = faces = undefined;
  }
  function animate(kind, path, duration, facing, finished = clearFlight) {
    ensureBird();
    const previous = motion;
    // Approximate the analytic curve at 120 Hz. WAAPI interpolates poses
    // between dense samples on the compositor; no per-frame DOM reads/writes.
    const count = Math.ceil(duration / (1000 / 120));
    // The last timestamp must be exactly duration. Multiply/divide rounding
    // can otherwise give WAAPI an invalid offset greater than 1.
    const times = Array.from({ length: count + 1 }, (_, i) => i === count ? duration : duration * (i / count));
    // A short first sample also preserves the outgoing tangent closely at
    // refresh rates between compositor samples.
    if (kind !== "orbit") times.splice(1, 0, 2);
    const frames = times.map((time) => frame(path(time), time / duration));
    const animation = bird.animate(frames, {
      duration,
      fill: "both",
      iterations: kind === "orbit" ? Infinity : 1,
    });
    animation.id = `todo-flight-${kind}`;
    animation.currentTime = 0;
    const faceAnimations = faces.map((image, index) => {
      const flight = image.animate(times.map((time) => ({
        ...facing(time)[index], offset: time / duration,
      })), { duration, fill: "both", iterations: kind === "orbit" ? Infinity : 1 });
      flight.currentTime = 0;
      return flight;
    });
    motion = { path, duration, animation, faces: faceAnimations };
    previous?.animation.cancel();
    previous?.faces.forEach((flight) => flight.cancel());
    stage.dataset.phase = kind;
    animation.finished.then(() => {
      if (motion?.animation === animation) finished();
    }, () => {});
  }

  // The orb stays fixed. Bend the flight to one side with zero extra
  // velocity at both ends so the next animation can pick up the tangent.
  function swoop(from, to, duration, bend, endSpeed = quiet) {
    const travel = bridge(from, quiet, to, endSpeed, duration);
    return (t) => {
      const point = travel(t);
      const u = clamp(t / duration, 0, 1);
      point[0] += bend * Math.sin(Math.PI * u) ** 2;
      point[3] += 16 * Math.sin(2 * Math.PI * u) ** 3;
      return point;
    };
  }
  const homePose = () => pose(...center(orb.getBoundingClientRect()), orb.querySelector(".bird").clientHeight / birdSize);
  const forward = (weight = 1) => [1 - weight, 0, weight].map((opacity) => ({
    opacity, transform: "none",
  }));

  // Sample the same takeoff path for the trail. It shares the flight stage,
  // so interrupted flights cannot leave particles behind on another screen.
  function flyFromOrb(kind, target, velocity, onArrival) {
    const takeoff = companion.current.takeoff;
    const { duration } = takeoff;
    const path = swoop(homePose(), target, duration, takeoff.bend(innerWidth), velocity);
    animate(kind, path, duration, t => forward(onArrival ? clamp(3 - 4 * t / duration, 0, 1) : 1), onArrival);
    const trail = document.createElement("div");
    trail.className = "todo-trail";
    bird.before(trail);
    takeoff.trail(trail, path);
    Promise.allSettled(trail.getAnimations({subtree:true}).map(a => a.finished)).then(() => trail.remove());
  }

  function launch() {
    const top = header.getBoundingClientRect().bottom;
    const bottom = nav.getBoundingClientRect().top || innerHeight;
    const [x] = center(todo.getBoundingClientRect());
    const y = (top + bottom) / 2;
    const radius = clamp((bottom - top) * .14, 12, 36);
    const duration = 1120;
    // A true centered loop, with identical first/last poses and tangents.
    const arc = (t) => {
      const u = 2 * Math.PI * (t % duration) / duration - Math.PI / 2;
      const depth = Math.sin(u);
      return pose(x + radius * Math.cos(u), y + radius * Math.sin(u),
        .84 + .07 * depth, 8 * Math.cos(u), .92 + .08 * depth);
    };
    const orientation = (t) => {
      const u = 2 * Math.PI * (t % duration) / duration - Math.PI / 2;
      const horizontal = -Math.sin(u), vertical = Math.cos(u);
      // Near a vertical tangent, swap between two shallow three-quarter
      // profiles rather than snapping or rotating the mascot upside down.
      const handing = clamp((horizontal + .36) / .72, 0, 1);
      const weight = handing * handing * (3 - 2 * handing);
      const width = .80 + .20 * Math.abs(horizontal);
      const bank = 22 * vertical;
      return [
        { opacity: weight, transform: `rotate(${bank}deg) scaleX(${width})` },
        { opacity: 1 - weight, transform: `rotate(${-bank}deg) scaleX(${-width})` },
        { opacity: 0, transform: "none" },
      ];
    };
    const velocity = [radius * 2 * Math.PI / duration, 0, 0, 16 * Math.PI / duration, 0];
    flyFromOrb("launch", arc(0), velocity, () => animate("orbit", arc, duration, orientation));
  }

  function currentFlight() {
    const { animation, path, duration } = motion;
    const elapsed = Number(animation.currentTime) || 0;
    const t = stage.dataset.phase === "orbit" ? elapsed % duration : Math.min(elapsed, duration);
    // Read the browser's exact interpolated pose once at the splice, not the
    // nearby analytic sample. The new animation starts on the same sprite.
    const computed = getComputedStyle(bird);
    const matrix = new DOMMatrixReadOnly(computed.transform);
    return [
      pose(matrix.e, matrix.f, Math.hypot(matrix.a, matrix.b),
        Math.atan2(matrix.b, matrix.a) * 180 / Math.PI, Number(computed.opacity)),
      path(t + .25).map((value, i) => (value - path(t - .25)[i]) / .5),
    ];
  }

  function destination(state) {
    return state === "card"
      ? cards.querySelector(".deck:not(.outgoing) .todo-perched-bird")
      : replay;
  }

  function land(state) {
    const perch = destination(state)?.getBoundingClientRect();
    if (!perch?.width || perch.bottom < 0 || perch.top > innerHeight) return clearFlight();
    const [x, y] = center(perch);
    const contact = pose(x, y, perch.width / birdSize);
    const kind = state === "card" ? "land" : "greet";
    if (!motion) {
      // A tab switch can already have data. Skip the loading loop.
      return flyFromOrb(kind, contact);
    }
    // The result may arrive before takeoff finishes. Do not paint the
    // yet-to-be-flown part of the loading path after changing destination.
    stage.querySelector(".todo-trail")?.remove();
    const [start, velocity] = currentFlight();
    const duration = clamp(180 + Math.hypot(x - start[0], y - start[1]) * .36, 240, 400);
    const views = faces.map((image) => {
      const style = getComputedStyle(image);
      return { opacity: Number(style.opacity), transform: style.transform };
    });
    const orientation = (time) => {
      const u = clamp((time / duration - .35) / .53, 0, 1);
      const turn = u * u * (3 - 2 * u);
      return views.map(({ opacity, transform }, i) => ({
        opacity: i === 2 ? turn : opacity * (1 - turn), transform,
      }));
    };
    // Neither result is delayed or moved. The front-facing image on the
    // real card / greeting replaces the flight at the exact final pose.
    animate(kind,
      bridge(start, velocity, contact, quiet, duration), duration, orientation);
  }

  let celebration;
  function stopCelebrating() {
    if (!celebration) return;
    celebration.animations.forEach(animation => animation.cancel());
    celebration.burst.remove();
    celebration = undefined;
    greeting.textContent = companion.current.greeting;
  }
  function celebrate() {
    if (reducedMotion.matches || document.hidden || !todo.hasAttribute("data-todo-compact") ||
        !$("#badge").hidden || !replay.getClientRects().length) return;
    // Animate the landed bird itself, never a second copy.
    greeting.textContent = companion.current.cheer;
    const burst = document.createElement("div");
    burst.className = "todo-confetti";
    burst.setAttribute("aria-hidden", "true");
    replay.parentElement.append(burst);
    const animations = companion.current.celebrate(replay.querySelector("svg"), burst);
    celebration = { burst, animations };
    Promise.allSettled(animations.map(a => a.finished)).then(() => {
      if (celebration?.burst === burst) stopCelebrating();
    });
  }

  // The courier has left the viewport with the reply. Sweep back from the
  // same edge, bank past the perch and settle at the real target position.
  function afterCard(sending) {
    stopReaction();
    if (!phone.matches || reducedMotion.matches || document.hidden || todo.hidden ||
        detailIsOpen() || motion || document.querySelector("dialog[open]")) return;
    const perch = destination("card");
    const paused = cards.querySelector(".paused img");
    if (!sending && !paused) return; // The kick lands on the new card itself.
    const rect = (perch || paused || replay).getBoundingClientRect();
    if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) return;
    const [x, y] = center(rect);
    const contact = pose(x, y, rect.width / birdSize);
    const top = header.getBoundingClientRect().bottom + 37;
    if (paused) {
      animate("paused", swoop(pose(x, top), contact, 340, 38), 340, () => forward());
      return;
    }

    // Return below the greeting so the message stays readable.
    const start = pose(innerWidth + 42, y + 58, 1.18, 10);
    const turn = pose(x - Math.min(48, innerWidth * .12), Math.max(top, y - 18), 1.24, -12);
    const speed = [0, .23, 0, .08, 0];
    const inbound = bridge(start, [-.64, -.36, 0, 0, 0], turn, speed, 380);
    const settle = bridge(turn, speed, contact, quiet, 310);
    function facing(t) {
      const front = clamp((t - 230) / 50, 0, 1);
      return [
        { opacity: 0, transform: "none" },
        { opacity: 1 - front, transform: "scaleX(-1)" },
        { opacity: front, transform: "none" },
      ];
    }
    animate(perch ? "land" : "greet", t => t < 380 ? inbound(t) : settle(t - 380), 690, facing, () => {
      clearFlight();
      if (sending && !perch) celebrate();
    });
  }

  // Called before routing hides Todo, while the current bird can still be measured.
  function leave() {
    stopReaction();
    stopCelebrating();
    if (!inTodo || !phone.matches || reducedMotion.matches || document.hidden || detailIsOpen()) return;
    // Editing a reply stops the flight, but the perched bird is still there.
    const resting = todo.hasAttribute("data-todo-compact")
      ? replay.querySelector(".hayate-lift") : destination("card");
    const rect = resting?.getBoundingClientRect();
    const from = motion ? currentFlight()[0] : rect?.width && pose(...center(rect), rect.width / birdSize);
    clearFlight();
    phase = "";
    if (!from || from[1] < 0 || from[1] > innerHeight) return;
    const path = swoop(from, homePose(), 480, Math.min(90, innerWidth * .23));
    animate("return", path, 480, () => forward());
    document.body.append(stage);
  }

  function render() {
    const entering = !inTodo && !todo.hidden;
    inTodo = !todo.hidden;
    if (window.takaPwaStartup?.suppressTodoFlight?.()) return;
    const enabled = phone.matches && !reducedMotion.matches && !document.hidden;
    if (!inTodo && enabled && stage?.dataset.phase === "return") return;
    if (stage?.dataset.phase === "return") clearFlight();
    const allowed = enabled && inTodo && !answered && !detailIsOpen() &&
      !document.body.hasAttribute("data-settings-flight") &&
      !document.querySelector("dialog[open]") &&
      !cards.contains(document.activeElement) && !document.body.classList.contains("todo-keyboard-open");
    const next = !allowed ? "" : cards.dataset.todoState === "loading" ? "loading"
      : cards.querySelector(".deck:not(.outgoing) article.card") ? "card"
      : todo.hasAttribute("data-todo-compact") ? "zero" : "";
    if (next !== "zero") stopCelebrating();
    if (phase === next) return;
    const arriving = entering || (phase === "loading" && motion);
    phase = next;
    if (next === "loading") launch();
    else if (next && arriving) land(next);
    else clearFlight();
  }
  function update() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      render();
    });
  }
  document.addEventListener("focusin", (event) => {
    if (cards.contains(event.target) || event.target.closest("dialog")) clearFlight();
  });
  document.addEventListener("pointerdown", (event) => {
    if (cards.contains(event.target) || event.target.closest("dialog")) clearFlight();
  }, { capture: true });
  // Android's toolbar changes the visual viewport mid-flight. The fixed
  // layer and all path coordinates are in the layout viewport; do not cancel
  // a flight on a toolbar resize. Actual focus/navigation gets priority.
  for (const event of [reducedMotion, phone]) event.addEventListener("change", () => {
    stopReaction();
    update();
  });
  document.addEventListener("visibilitychange", update);
  document.addEventListener("taka-companion-change", () => {
    stopReaction();
    stopCelebrating();
    clearFlight();
  });
  return { update, leave, afterCard };
})();
