// Decorative motion consumes the rendered Todo state, never gates hydration,
// focus or real card painting. Only transform and opacity animate on one bird.
window.takaTodoFlight = (() => {
  const todo = document.querySelector("#page-todo");
  const cards = document.querySelector("#cards");
  const nav = document.querySelector("nav");
  const header = document.querySelector("body > header");
  const replay = todo.querySelector("#todo-greeting-replay");
  function syncReplay() {
    replay.disabled = reducedMotion.matches;
  }
  syncReplay();
  reducedMotion.addEventListener("change", syncReplay);
  replay.addEventListener("click", () => {
    for (const animation of replay.closest(".todo-compact-banner").getAnimations({ subtree: true })) {
      animation.currentTime = 0;
    }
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
  let waitingFlight = false;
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
      image.src = side === "front" ? "/brand/mascot.svg" : "/brand/hayate-profile.svg";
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
  function animate(kind, path, duration, facing) {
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
      if (motion?.animation === animation) clearFlight();
    }, () => {});
  }

  function startOrbit() {
    const top = header.getBoundingClientRect().bottom;
    const bottom = nav.getBoundingClientRect().top || innerHeight;
    const [x] = center(todo.getBoundingClientRect());
    const y = (top + bottom) / 2;
    const radius = clamp((bottom - top) * .14, 12, 36);
    const duration = 1120;
    // A true centered loop, with identical first/last poses and tangents.
    // There is no flight from or back to the navigation icon.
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
    animate("orbit", arc, duration, orientation);
  }

  function currentFlight() {
    const { animation, path, duration } = motion;
    const t = (Number(animation.currentTime) || 0) % duration;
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

  function land(state) {
    if (!motion) return clearFlight();
    const target = state === "card"
      ? cards.querySelector(".deck:not(.outgoing) .todo-perched-bird")
      : replay;
    const perch = target?.getBoundingClientRect();
    if (!perch?.width || perch.bottom < 0 || perch.top > innerHeight) return clearFlight();
    const [start, velocity] = currentFlight();
    const [x, y] = center(perch);
    const contact = pose(x, y, perch.width / birdSize);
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
    animate(state === "card" ? "land" : "greet",
      bridge(start, velocity, contact, quiet, duration), duration, orientation);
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
    if (next === "loading") {
      waitingFlight = true;
      startOrbit();
    } else {
      if ((next === "card" || next === "zero") && waitingFlight) land(next);
      else clearFlight();
      waitingFlight = false;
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
  function stopForInput() {
    clearFlight();
    waitingFlight = false;
  }
  document.addEventListener("focusin", (event) => {
    if (cards.contains(event.target) || event.target.closest("dialog")) stopForInput();
  });
  document.addEventListener("pointerdown", (event) => {
    if (cards.contains(event.target) || event.target.closest("dialog")) stopForInput();
  }, { capture: true });
  // Android's toolbar changes the visual viewport mid-flight. The fixed
  // layer and all path coordinates are in the layout viewport; do not cancel
  // a flight on a toolbar resize. Actual focus/navigation gets priority.
  for (const event of [reducedMotion, phone]) event.addEventListener("change", update);
  document.addEventListener("visibilitychange", update);
  return { update };
})();
