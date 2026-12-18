// Decorative motion consumes the rendered Todo state, never gates hydration,
// focus or real card painting. Only transform and opacity animate on one bird.
window.takaTodoFlight = (() => {
  const todo = document.querySelector("#page-todo");
  const cards = document.querySelector("#cards");
  const orb = document.querySelector("nav .home-icon");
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
  function speedAt(path, ms, duration) {
    const a = Math.max(0, ms - .25), b = Math.min(duration, ms + .25);
    const before = path(a);
    return path(b).map((value, i) => (value - before[i]) / (b - a || 1));
  }

  let queued = false;
  let phase = "";
  let waitingFlight = false;
  let stage, bird, motion, heldPointer;
  function ensureBird() {
    if (stage) return;
    stage = document.createElement("div");
    stage.className = "todo-flight-stage";
    stage.setAttribute("aria-hidden", "true");
    bird = new Image(birdSize, birdSize);
    bird.className = "todo-flight-bird";
    bird.src = "/brand/mascot.svg";
    bird.alt = "";
    stage.append(bird);
    todo.append(stage);
  }
  function clearFlight() {
    const previous = motion;
    motion = undefined;
    heldPointer = undefined;
    previous?.animation.cancel();
    previous?.edgeMotion?.cancel();
    previous?.slide?.cancel();
    stage?.remove();
    stage = bird = undefined;
  }
  function animate(kind, path, duration, rim) {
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
    const animation = bird.animate(frames, { duration, fill: "both" });
    animation.id = `todo-flight-${kind}`;
    animation.currentTime = 0;
    let edgeMotion, slide;
    if (rim) {
      const edge = document.createElement("div");
      edge.className = "todo-flight-paper";
      const { card, rect, contactTime } = rim;
      const offsetX = (t) => {
        const u = clamp((t / contactTime - .38) / .62, 0, 1);
        return 16 * (1 - u * u * (3 - 2 * u));
      };
      slide = card.animate(times.map((t) => ({
        offset: t / duration,
        transform: `translate3d(${offsetX(t)}px,0,0)`,
      })), { duration, fill: "both" });
      slide.currentTime = 0;
      Object.assign(edge.style, {
        left: rect.left + "px", top: rect.top + "px",
        width: rect.width + "px", height: rect.height + "px",
      });
      stage.prepend(edge);
      edgeMotion = edge.animate(frames.map(({ offset }) => {
        const t = offset * duration;
        const progress = clamp((t / contactTime - .53) / .47, 0, 1);
        const release = clamp((t - contactTime) / (duration - contactTime), 0, 1);
        return {
          offset,
          opacity: .72 * Math.sin(progress * Math.PI / 2) * (1 - release) ** 2,
          transform: `translate3d(${offsetX(t) + 2 * (1 - release)}px,0,0)`,
        };
      }), { duration, fill: "both" });
      edgeMotion.currentTime = 0;
    }
    motion = { path, duration, animation, edgeMotion, slide };
    previous?.animation.cancel();
    stage.dataset.phase = kind;
    animation.finished.then(() => {
      if (motion?.animation !== animation) return;
      motion = undefined;
      animation.cancel();
      edgeMotion?.cancel();
      slide?.cancel();
      if (kind === "orbit" && phase === "loading") {
        // A slow request should not keep flapping. Park the same overlay
        // until an actual result arrives, with the ordinary orb visible.
        stage.dataset.phase = "parked";
      } else {
        clearFlight();
      }
    }, () => {});
  }

  const orbPose = () => pose(...center(orb.getBoundingClientRect()), 43 / birdSize);
  function startOrbit() {
    const start = orbPose();
    const sky = todo.querySelector(".todo-compact-banner").getBoundingClientRect();
    const cx = sky.x + sky.width / 2;
    const orbTop = orb.getBoundingClientRect().top;
    const standingRoom = Math.max(24, orbTop - sky.bottom - 16);
    const perspective = .84;
    const rx = Math.min(74, sky.width / 4, standingRoom / (2 * perspective));
    const ry = rx * perspective;
    const cy = Math.min(sky.bottom + ry + 8, Math.max(sky.top + ry + 4, orbTop - ry - 5));
    const rise = 440, loop = 660, back = 370;
    const arc = (t) => {
      const u = t / loop;
      const theta = Math.PI / 2 + 2 * Math.PI * u;
      const near = (Math.sin(theta) + 1) / 2;
      return pose(cx + rx * Math.cos(theta), cy + ry * Math.sin(theta),
        .49 + .42 * near, 15 * Math.cos(theta), .78 + .22 * near);
    };
    const lift = bridge(start, quiet, arc(0), speedAt(arc, 0, loop), rise);
    const returnToOrb = bridge(arc(loop), speedAt(arc, loop, loop), start, quiet, back);
    animate("orbit", (t) => t <= rise ? lift(t)
      : t <= rise + loop ? arc(t - rise)
      : returnToOrb(t - rise - loop), rise + loop + back);
  }

  function currentFlight() {
    if (!motion) return [orbPose(), quiet];
    const { animation, path, duration } = motion;
    const t = clamp(Number(animation.currentTime) || 0, 0, duration);
    // Read the browser's exact interpolated pose once at the splice, not the
    // nearby analytic sample. The new animation starts on the same sprite.
    const computed = getComputedStyle(bird);
    const matrix = new DOMMatrixReadOnly(computed.transform);
    return [
      pose(matrix.e, matrix.f, Math.hypot(matrix.a, matrix.b),
        Math.atan2(matrix.b, matrix.a) * 180 / Math.PI, Number(computed.opacity)),
      speedAt(path, t, duration),
    ];
  }

  function land(state) {
    const [start, velocity] = currentFlight();
    if (state === "zero") {
      const mark = todo.querySelector(".todo-compact-banner img").getBoundingClientRect();
      if (!mark.width) return clearFlight();
      const finish = pose(...center(mark), mark.width / birdSize);
      const duration = clamp(240 + Math.hypot(finish[0] - start[0], finish[1] - start[1]) * .34, 280, 470);
      animate("greet", bridge(start, velocity, finish, quiet, duration), duration);
      return;
    }
    const card = cards.querySelector(".deck:not(.outgoing) article.card");
    if (!card) return clearFlight();
    const rect = card.getBoundingClientRect();
    const perch = card.querySelector(".todo-perched-bird")?.getBoundingClientRect();
    if (!perch?.width || perch.bottom < 0 || perch.top > innerHeight) return clearFlight();
    const [x, y] = center(perch);
    const contact = pose(x, y, perch.width / birdSize);
    const approach = clamp(270 + Math.hypot(x - start[0], y - start[1]) * .36, 300, 500);
    const settle = 150;
    const toPerch = bridge(start, velocity, contact, quiet, approach);
    // End at the full-size, card-relative sprite's exact pose. It is
    // revealed as the fixed layer is removed, so one whole bird stays put.
    animate("land", (t) => t <= approach ? toPerch(t) : contact,
      approach + settle, { card, rect, contactTime: approach });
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
    if ((cards.contains(event.target) && heldPointer === undefined) ||
        event.target.closest("dialog")) stopForInput();
  });
  document.addEventListener("pointerdown", (event) => {
    if (cards.contains(event.target) && motion?.slide) {
      if (!event.isPrimary) return;
      heldPointer = event.pointerId;
      // Keep hit boxes under the finger until the native click and focus
      // run; keyboard focus can settle directly without this pointer hold.
      motion.slide.pause();
      motion.animation.pause();
      motion.edgeMotion?.pause();
    } else if (cards.contains(event.target) || !todo.contains(event.target)) {
      stopForInput();
    }
  }, { capture: true });
  document.addEventListener("pointerup", (event) => {
    if (event.pointerId !== heldPointer) return;
    const press = motion;
    requestAnimationFrame(() => {
      if (press === motion && event.pointerId === heldPointer) stopForInput();
    });
  }, { capture: true });
  document.addEventListener("pointercancel", (event) => {
    if (event.pointerId === heldPointer) stopForInput();
  }, { capture: true });
  // Android's toolbar changes the visual viewport mid-flight. The fixed
  // layer and all path coordinates are in the layout viewport; do not cancel
  // a flight on a toolbar resize. Actual focus/navigation gets priority.
  for (const event of [reducedMotion, phone]) event.addEventListener("change", update);
  document.addEventListener("visibilitychange", update);
  return { update };
})();
