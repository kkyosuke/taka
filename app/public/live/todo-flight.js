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
    reaction.animations.forEach((anim) => anim.cancel());
    reaction.burst?.remove();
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
    prepareProfile();
    stopReaction();
    if (button === replay && !reducedMotion.matches) {
      // Replay the wave without resetting the idle lift or drift under the hop.
      for (const animation of replay.querySelector(".hayate-wave")?.getAnimations() ?? [])
        animation.currentTime = 0;
    }
    const plan = companion.plan();
    button.dataset.todoReacting = "";
    let burst = null;
    let result = { animations: [], duration: 620 };
    if (!reducedMotion.matches) {
      if (plan !== "free") {
        burst = document.createElement("div");
        burst.className = "todo-react-burst";
        burst.dataset.plan = plan;
        burst.setAttribute("aria-hidden", "true");
        button.append(burst);
      }
      result = companion.reactTap(image, burst, companion.current.idle, plan);
    }
    reaction = {
      button,
      burst,
      animations: result.animations,
      timeout: setTimeout(stopReaction, result.duration),
    };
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
  // A PWA launch can skip the first flight. Fetch the profile before a tap
  // or pickup and keep the front visible if the image is slow or unavailable.
  let profileImage;
  function prepareProfile() {
    const { profile } = companion.current;
    if (!phone.matches || reducedMotion.matches) return;
    if (profileImage?.getAttribute("src") === profile) return profileImage;
    const image = new Image();
    profileImage = image;
    todo.style.removeProperty("--profile-grip");
    image.onerror = () => {
      if (image === profileImage) profileImage = undefined;
    };
    todo.style.setProperty("--companion-profile", "var(--companion-front)");
    image.onload = () => {
      if (image !== profileImage) return;
      todo.style.setProperty("--companion-profile", `url("${profile}")`);
      todo.style.setProperty("--profile-grip", (companion.current.profileGrip ?? 0) + "px");
      for (const face of faces ?? []) {
        if (face.dataset.facing !== "front") face.src = profile;
      }
    };
    image.src = profile;
    return image;
  }
  prepareProfile();
  window.addEventListener("online", prepareProfile);
  cards.addEventListener("submit", prepareProfile, true);

  function ensureBird() {
    if (stage) return;
    prepareProfile();
    stage = document.createElement("div");
    stage.className = "todo-flight-stage";
    stage.setAttribute("aria-hidden", "true");
    bird = document.createElement("div");
    bird.className = "todo-flight-bird";
    faces = ["right", "left", "front"].map((side) => {
      const image = new Image(birdSize, birdSize);
      image.className = "todo-flight-face";
      image.dataset.facing = side;
      // These transient layers own their fallback. A later DOMContentLoaded
      // repaint of the persistent artwork must not assign an unready URL.
      image.src = side !== "front" && profileImage?.naturalWidth
        ? companion.current.profile : companion.current.front;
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
    const views = times.map(facing);
    const faceAnimations = faces.map((image, index) => {
      const flight = image.animate(times.map((time, i) => ({
        ...views[i][index], offset: time / duration,
        // Swap silhouettes at the turn without two translucent sets of eyes.
        easing: views[i + 1] && views[i][index].opacity !== views[i + 1][index].opacity
          ? "step-end" : "linear",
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
      point[3] += 6 * Math.sin(2 * Math.PI * u) ** 3;
      return point;
    };
  }
  const homePose = () => pose(...center(orb.getBoundingClientRect()), orb.querySelector(".bird").clientHeight / birdSize);
  // Images are ordered right, left, front. Keep the head upright on steep
  // climbs and foreshorten each profile as it turns through the vertical.
  function viewsFor(direction, pitch = 0, width = 1, front = "none") {
    return [
      { opacity: Number(direction === 1), transform: `rotate(${pitch}deg) scaleX(${width})` },
      { opacity: Number(direction === -1), transform: `rotate(${-pitch}deg) scaleX(${-width})` },
      { opacity: Number(direction === 0), transform: front },
    ];
  }

  function follow(path, duration, { initial, airborne = false, toOrbit = false } = {}) {
    // Horizontal drift under a quarter pixel per sample is too small to
    // justify flipping the entire silhouette during a nearly vertical landing.
    let direction = initial?.[0].opacity ? 1 : initial?.[1].opacity ? -1 : 0;
    return t => {
      const u = t / duration;
      if (initial && t <= 2) return initial;
      if (toOrbit && t === duration) return viewsFor(1);
      if (!airborne && u < .09) return viewsFor(0, 0, 1, `scaleX(${1 - u * 1.6})`);
      if (!toOrbit && u >= .84) {
        // Open out to brake, compress briefly on contact and recover.
        const settle = (u - .84) / .16;
        const squash = .07 * Math.sin(Math.PI * settle) ** 2;
        return viewsFor(0, 0, 1, `scale(${.88 + .12 * settle + squash},${1 - squash})`);
      }
      const [x0, y0] = path(Math.max(0, t - 8));
      const [x1, y1] = path(Math.min(duration, t + 8));
      const dx = x1 - x0, dy = y1 - y0;
      // Level the beak before changing sides so a steep climb cannot
      // reverse its tilt by 60 degrees in a single frame.
      const pitch = Math.atan2(dy, Math.abs(dx)) * 20 * Math.min(1, Math.abs(dx) / 1.4);
      const width = .8 + .2 * Math.min(1, Math.abs(dx) / 3);
      if (!direction || Math.abs(dx) >= .25) direction = dx < 0 ? -1 : 1;
      return viewsFor(direction, pitch, width);
    };
  }

  // Sample the same takeoff path for the trail. It shares the flight stage,
  // so interrupted flights cannot leave particles behind on another screen.
  function flyFromOrb(kind, target, velocity, onArrival) {
    const takeoff = companion.current.takeoff;
    const { duration } = takeoff;
    const path = swoop(homePose(), target, duration, takeoff.bend(innerWidth), velocity);
    animate(kind, path, duration, follow(path, duration, { toOrbit: !!onArrival }), onArrival);
    const trail = document.createElement("div");
    trail.className = "todo-trail";
    bird.before(trail);
    takeoff.trail(trail, path);
    Promise.allSettled(trail.getAnimations({subtree:true}).map(a => a.finished)).then(() => trail.remove());
  }

  function launch(start) {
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
      const pitch = 22 * vertical * Math.min(1, Math.abs(horizontal) / .22);
      return viewsFor(horizontal < 0 ? -1 : 1, pitch, .78 + .22 * Math.abs(horizontal));
    };
    const velocity = [radius * 2 * Math.PI / duration, 0, 0, 16 * Math.PI / duration, 0];
    const orbit = () => animate("orbit", arc, duration, orientation);
    if (motion) return redirect("resume", arc(0), velocity, orbit);
    if (start) {
      const path = bridge(start, quiet, arc(0), velocity, 240);
      return animate("resume", path, 240, follow(path, 240, { toOrbit: true }), orbit);
    }
    flyFromOrb("launch", arc(0), velocity, orbit);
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
    if (state === "later") return todo.querySelector(".later-note-companion img");
    return state === "card"
      ? cards.querySelector(".deck:not(.outgoing) .todo-perched-bird")
      : replay;
  }

  // The preview and the real route share one sprite. Read both resting
  // positions before the pages start moving, then only write transforms.
  function beginSwipe(width) {
    const entering = todo.hidden;
    const compact = todo.hasAttribute("data-todo-compact");
    const layers = compact ? todo.querySelectorAll(".todo-compact-banner, #todo-compact-actions") : [];
    const target = destination(compact ? "zero" : "card");
    const rest = compact && !entering ? target.querySelector(".hayate-lift") : target;
    const rect = rest?.getBoundingClientRect();
    if (!rect?.width || rect.bottom < header.getBoundingClientRect().bottom || rect.top > innerHeight) return;
    const home = homePose();
    const [restX, top] = center(rect);
    const smooth = (a, b, p) => {
      const t = clamp((p - a) / (b - a), 0, 1);
      return t * t * (3 - 2 * t);
    };
    takeOver();
    ensureBird();
    const preview = stage;
    preview.dataset.phase = "swipe";
    document.body.append(preview);
    return {
      draw(offset) {
        if (stage !== preview) return;
        const side = Math.sign(offset);
        const p = 1 - Math.min(1, Math.abs(offset));
        // Interpolate both axes between the resting centers for a direct
        // card flight. Only the empty greeting sweeps out in an arc.
        const rise = compact ? smooth(.015, .96, p) : smooth(.02, .98, p);
        const arc = Math.sin(Math.PI * p);
        const x = compact ? home[0] - side * width * .18 * arc : home[0] + (restX - home[0]) * rise;
        const y = home[1] + (top - home[1]) * rise - (compact ? 15 * arc : 0);
        const scale = home[2] + (rect.width / birdSize - home[2]) * rise;
        bird.style.transform = frame(pose(x, y, scale), 0).transform;
        const heading = p < .18 || p > .82 ? 0 : compact || !entering ? -side : side;
        const views = viewsFor(heading, (entering ? -34 : 29) * arc);
        faces.forEach((image, i) => {
          image.style.opacity = views[i].opacity;
          if (views[i].opacity) image.style.transform = views[i].transform;
        });
        if (compact) {
          const opacity = smooth(.65, .94, p);
          for (const layer of layers) layer.style.opacity = opacity;
        }
      },
      finish(committed) {
        for (const layer of layers) layer.style.removeProperty("opacity");
        if (stage !== preview) return;
        clearFlight();
        // route() can now bind drafts and refresh the deck without launching
        // another flight from the orb or returning twice.
        if (committed) inTodo = entering;
      },
    };
  }

  function landingScale(target, rect, later) {
    const size = later && target.naturalWidth
      ? Math.min(rect.width * target.naturalHeight / target.naturalWidth, rect.height) : rect.width;
    return size / birdSize;
  }

  function land(state, onArrival) {
    const target = destination(state);
    const perch = target?.getBoundingClientRect();
    if (!perch?.width || perch.bottom < 0 || perch.top > innerHeight) return clearFlight();
    const [x, y] = center(perch);
    const contact = pose(x, y, landingScale(target, perch, state === "later"));
    const kind = state === "card" ? "land" : state === "later" ? "later" : "greet";
    if (!motion) {
      // A tab switch can already have data. Skip the loading loop.
      return flyFromOrb(kind, contact);
    }
    redirect(kind, contact, quiet, onArrival);
  }

  // Reuse the same stage on a direction change. Read the exact rendered pose
  // before moving the layer between Todo and the viewport.
  function redirect(kind, contact, endSpeed = quiet, onArrival) {
    stage.querySelector(".todo-trail")?.remove();
    const [start, velocity] = currentFlight();
    const distance = Math.hypot(contact[0] - start[0], contact[1] - start[1]);
    const duration = clamp(180 + distance * .36, 240, 400);
    const views = faces.map((image) => {
      const style = getComputedStyle(image);
      return { opacity: Number(style.opacity), transform: style.transform };
    });
    // Keep all three starting opacities, even when a fast result interrupts
    // takeoff before the first profile is visible.
    const path = bridge(start, velocity, contact, endSpeed, duration);
    const parent = kind === "return" ? document.body : todo;
    if (stage.parentNode !== parent) parent.append(stage);
    animate(kind, path, duration, follow(path, duration, {
      initial: views, airborne: true, toOrbit: kind === "resume",
    }), onArrival);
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
    const plan = companion.plan();
    greeting.textContent = companion.current.cheer;
    const burst = document.createElement("div");
    burst.className = "todo-confetti";
    burst.dataset.plan = plan;
    burst.setAttribute("aria-hidden", "true");
    replay.parentElement.append(burst);
    const animations = companion.current.celebrate(replay.querySelector("svg"), burst, plan);
    celebration = { burst, animations };
    Promise.allSettled(animations.map(a => a.finished)).then(() => {
      if (celebration?.burst === burst) stopCelebrating();
    });
  }

  // The courier has left the viewport with the reply. Sweep back from the
  // same edge, bank past the perch and settle at the real target position.
  function afterCard(sending, direction) {
    stopReaction();
    if (!phone.matches || reducedMotion.matches || document.hidden || todo.hidden ||
        detailIsOpen() || motion || document.querySelector("dialog[open]")) return;
    const perch = destination("card");
    const paused = cards.querySelector(".paused img");
    if (!sending && !paused) return; // The kick lands on the new card itself.
    const later = todo.hasAttribute("data-todo-later-featured") && destination("later");
    const target = perch || paused || later || replay;
    const rect = target.getBoundingClientRect();
    if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) return;
    const [x, y] = center(rect);
    const contact = pose(x, y, landingScale(target, rect, later));
    const top = header.getBoundingClientRect().bottom + 37;
    if (paused) {
      const path = swoop(pose(x, top), contact, 340, 38);
      animate("paused", path, 340, follow(path, 340));
      return;
    }

    // Return below the greeting so the message stays readable.
    const side = direction === "left" ? -1 : 1;
    const start = pose(side < 0 ? -42 : innerWidth + 42, y + 58, 1.18, 10 * side);
    const turn = pose(x - side * Math.min(48, innerWidth * .12), Math.max(top, y - 18), 1.24, -12 * side);
    const speed = [0, .16, 0, .08 * side, 0];
    const inbound = bridge(start, [-.64 * side, -.36, 0, 0, 0], turn, speed, 380);
    const settle = bridge(turn, speed, contact, quiet, 310);
    const path = t => t < 380 ? inbound(t) : settle(t - 380);
    animate(perch ? "land" : later ? "later" : "greet", path, 690, follow(path, 690, { airborne: true }), () => {
      clearFlight();
      if (sending && target === replay) celebrate();
    });
  }

  // Called before routing hides Todo, while the current bird can still be measured.
  function leave() {
    stopReaction();
    stopCelebrating();
    if (!inTodo || !phone.matches || reducedMotion.matches || document.hidden || detailIsOpen()) return;
    phase = "";
    if (motion) return redirect("return", homePose());
    // Editing a reply stops the flight, but the perched bird is still there.
    const resting = todo.hasAttribute("data-todo-compact")
      ? replay.querySelector(".hayate-lift") : destination("card") || cards.querySelector(".paused img");
    const rect = resting?.getBoundingClientRect();
    const from = rect?.width && pose(...center(rect), rect.width / birdSize);
    if (!from || from[1] < 0 || from[1] > innerHeight) return;
    const path = swoop(from, homePose(), 480, Math.min(90, innerWidth * .23));
    animate("return", path, 480, follow(path, 480));
    document.body.append(stage);
  }

  function takeOver() {
    const bounds = bird?.getBoundingClientRect();
    stopReaction();
    stopCelebrating();
    clearFlight();
    phase = "";
    return bounds;
  }

  let resumePose;
  function resumeLoading(bounds) {
    if (!todo.hidden && !motion && cards.dataset.todoState === "loading") {
      phase = "";
      // The splash is larger than the static loading bird used by dialogs.
      resumePose = bounds?.width ? pose(...center(bounds), bounds.width / birdSize)
        : pose(innerWidth / 2, innerHeight / 2, 1);
    }
    update();
  }

  function render() {
    if (stage?.dataset.phase === "swipe") return;
    const start = resumePose;
    resumePose = undefined;
    const entering = !inTodo && !todo.hidden;
    inTodo = !todo.hidden;
    const suppress = window.takaPwaStartup?.suppressTodoFlight?.();
    if (!phone.matches || reducedMotion.matches || document.hidden ||
        document.body.hasAttribute("data-settings-flight")) {
      takeOver();
      return;
    }
    if (suppress || (!inTodo && stage?.dataset.phase === "return")) return;
    const allowed = inTodo && !answered && !detailIsOpen() &&
      !document.querySelector("dialog[open]") &&
      !cards.contains(document.activeElement) && !document.body.classList.contains("todo-keyboard-open");
    const waiting = cards.querySelector(".todo-swipe-wait");
    const next = !allowed ? "" : cards.dataset.todoState === "loading" ? "loading"
      : waiting ? "sending"
      : cards.querySelector(".deck:not(.outgoing) article.card") ? "card"
      : todo.hasAttribute("data-todo-later-featured") ? "later"
      : todo.hasAttribute("data-todo-compact") ? "zero" : "";
    if (next !== "zero") stopCelebrating();
    if (phase === next) {
      if (stage?.dataset.phase === "return") clearFlight();
      return;
    }
    const sentLast = phase === "sending" && next === "zero";
    const arriving = entering || (["loading", "sending"].includes(phase) && motion);
    phase = next;
    if (next === "loading") launch(start);
    else if (next === "sending") {
      const x = waiting.dataset.side === "left" ? -40 : innerWidth + 40;
      launch(pose(x, innerHeight * .36, 1));
    }
    else if (next && arriving) land(next, sentLast ? () => { clearFlight(); celebrate(); } : undefined);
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
    prepareProfile();
    update();
  });
  document.addEventListener("visibilitychange", update);
  document.addEventListener("taka-companion-change", () => {
    stopReaction();
    stopCelebrating();
    clearFlight();
    prepareProfile();
  });
  return { update, leave, afterCard, resumeLoading, takeOver, prepareProfile, follow, bridge, beginSwipe };
})();
