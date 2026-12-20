// Loaded only on the authenticated board. Keep the menu origin separate from
// currentPage: a detail, a draft and a tab can all have different URLs.
window.takaSettings = (() => {
  const content = document.querySelector("#settings-content");
  const profile = document.querySelector("#profile");
  const flight = window.takaTodoFlight;
  const artwork = () => window.takaCompanion.clone().outerHTML;
  const sections = new Set(["projects", "agents", "notifications", "account", "display"]);
  let origin, motion;
  function heading(back, title, section) {
    const backLabel = back === "agents" ? "AIエージェント管理に戻る" :
      back === "account" ? "アカウント設定に戻る" : "元の画面に戻る";
    const display = section === "display";
    return `<div class="settings-scene${display ? " settings-display-scene" : ""}">
      <a class="settings-up" href="#${back}" aria-label="${backLabel}">
        ${icon("M5 15l7-7 7 7")}${back === "agents" ? "一覧に戻る" : "戻る"}
      </a>
      <div class="s-page-heading">${title}</div>
      <div class="settings-land" aria-hidden="true">
        <div class="settings-hills"></div>
        ${display ? "" : `<div class="settings-hayate" data-settings-companion-anchor><span data-companion-art="front">${artwork()}</span><i>✦</i><i>✦</i></div>`}
      </div>
      ${display ? `<div class="companion-picker" role="group" aria-label="相棒キャラクター">
        <div class="settings-hayate" data-settings-companion-anchor aria-hidden="true">${artwork()}<i>✦</i><i>✦</i></div>
      </div>` : ""}
    </div>`;
  }
  function back() {
    const target = content.querySelector(".settings-up").hash;
    const nested = (target === "#agents" || target === "#account") && history.state?.from === "settings";
    if (history.state?.settingsEntry || nested) history.back();
    else if (target === "#account") location.replace(target);
    else location.hash = target;
  }
  function navigate(link, route) {
    if (link.matches(".account-support")) {
      openBoardLink(link.hash);
      return true;
    }
    if (link.matches(".settings-up") || (location.hash === "#support" && link.hash === "#account")) {
      back();
      return true;
    }
    if (!sections.has(link.hash.slice(1)) || !link.closest(".preferences-list, .mcp-link")) return false;
    if (!sections.has(location.hash.slice(1))) {
      origin = { hash: location.hash, y: scrollY, opener: link.matches(".mcp-link") ? link : profile };
      history.pushState({ settingsEntry: true }, "", link.hash);
    } else {
      history.replaceState(history.state, "", link.hash);
    }
    route();
    return true;
  }
  // Keep the hero where it is while scrolling long forms. If Todo changed
  // while settings were open, always measure its new bird, not a saved point.
  function destination() {
    const todo = window.todoHayateOrigin?.();
    if (todo) return todo;
    // A long card can leave only part of the perched bird below the header.
    // Keep that contact point instead of flying from the empty orb.
    if (!detailIsOpen()) {
      const perch = document.querySelector("#page-todo:not([hidden]) .deck:not(.outgoing) .todo-perched-bird");
      const box = perch?.getBoundingClientRect();
      if (box?.width && box.bottom > document.querySelector("body > header").getBoundingClientRect().bottom &&
          box.top < innerHeight && getComputedStyle(perch).visibility === "visible") return box;
    }
    if (document.querySelector("#page-todo[data-todo-loading]:not([hidden])"))
      return new DOMRect(innerWidth / 2 - 27, innerHeight / 2 - 27, 54, 54);
    const orb = document.querySelector("nav .home-icon .bird");
    return orb.getBoundingClientRect();
  }
  function finish() {
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion.side?.remove();
    motion.bird.remove();
    for (const animation of motion.animations) animation.cancel();
    if (motion.departure) {
      motion.departure.classList.remove("settings-departure");
      motion.departure.inert = false;
      preferences.releaseAccount();
    }
    motion = null;
    delete document.body.dataset.settingsFlight;
    flight.resumeLoading();
  }
  function fly(start, entering, scroll) {
    const bird = document.createElement("div");
    bird.className = "settings-traveler";
    bird.setAttribute("aria-hidden", "true");
    const side = flight.prepareProfile();
    bird.append(window.takaCompanion.clone());
    if (side) bird.append(side);
    document.body.append(bird);
    let duration = entering ? 810 : 650;
    // The outgoing settings page is inert and remains painted until its slide
    // completes. Keep the real scroll position and never clone personal data.
    const pose = rect => [rect.left + rect.width / 2, rect.top + rect.height / 2, rect.height, 0];
    const source = pose(start);
    const target = pose(destination());
    // Choose the bend once. Clipping it against the moving position made the
    // beak reverse twice on a narrow phone. A centred trip still needs an arc.
    const span = Math.abs(target[0] - source[0]);
    const room = ([x, , size]) => (entering ? innerWidth - x : x) - size / 2 - 8;
    const bend = Math.max(0, Math.min(58, room(source), room(target), span > 60 ? span * .24 : 58));
    const sweep = entering ? bend : -bend;
    const departure = !entering && document.querySelector("#page-settings");
    if (departure) {
      departure.inert = true;
      departure.classList.add("settings-departure");
      departure.scrollTop = scroll;
    }
    const frames = [{ translate: "0 95dvh" }, { translate: "0 0" }];
    const direction = entering ? "normal" : "reverse";
    const animations = [
      (departure || content).animate(frames, {
        duration: duration * .91, direction, easing: "cubic-bezier(.45,0,.2,1)", fill: "both",
      }),
      document.querySelector("#mobile-sky .mobile-sky__clouds").animate(
        [{ translate:"0 0" }, { translate:"0 -35%" }], { duration, direction, easing:"ease-in-out" }),
    ];
    motion = { bird, side, animations, departure };
    let begin = performance.now();
    const elapsed = t => Math.min(1, Math.max(0, t / duration));
    const smooth = p => p * p * (3 - 2 * p);
    let path = t => {
      const p = elapsed(t), u = smooth(p), arc = Math.sin(Math.PI * u);
      const [x, y, height] = source.map((v, i) => v + (target[i] - v) * u);
      const size = height + 16 * arc;
      const rise = Math.min(82, Math.max(0, y - 115) * .63);
      return [x + sweep * arc, y - rise * arc, size, Math.sin(p * Math.PI * 2) * 10];
    };
    let facing = flight.follow(path, duration);
    let groundStart = entering ? 0 : 1;
    function draw(now) {
      let t = Math.max(0, Math.min(duration, now - begin));
      if (!entering) {
        const next = pose(destination());
        if (next.some((v, i) => Math.abs(v - target[i]) > 12)) {
          // A late response can replace the loading bird with a card or a
          // greeting. Continue from this frame with its current velocity.
          const initial = facing(t);
          const current = path(t), before = path(t - .5), after = path(t + .5);
          const velocity = after.map((value, i) => value - before[i]);
          groundStart *= 1 - smooth(elapsed(t));
          duration = Math.max(240, duration - t);
          begin = now;
          t = 0;
          path = flight.bridge(current, velocity, target, [0, 0, 0, 0], duration);
          facing = flight.follow(path, duration, { initial, airborne: !initial[2].opacity });
        }
        // Both paths read the same live endpoint as the card settles.
        for (let i = 0; i < next.length; i++) target[i] = next[i];
      }
      const [x, y, size, bank] = path(t);
      const u = smooth(elapsed(t)), arc = Math.sin(Math.PI * u);
      const ground = entering ? u : groundStart * (1 - u);
      bird.style.transform = `translate3d(${x}px,${y}px,0)
        translate(-50%,-50%) scale(${size / 100}) rotate(${bank}deg)`;
      const views = facing(t);
      const index = side?.naturalWidth ? views.findIndex(view => view.opacity) : 2;
      const direction = ["right", "left", "front"][index];
      if (bird.dataset.facing !== direction) bird.dataset.facing = direction;
      if (index < 2) side.style.transform = views[index].transform;
      bird.style.setProperty("--wing", (34 * ground + arc * (24 + Math.sin(elapsed(t) * 7 * Math.PI) * 20)) + "deg");
      bird.style.setProperty("--thrust", 1 - ground);
      if (t < duration) motion.frame = requestAnimationFrame(draw);
      else finish();
    }
    draw(begin);
  }
  function before(target, previous) {
    const entering = sections.has(target) || target === "mcp" || target === "support";
    const leaving = previous === "settings" && !!content.querySelector(".settings-scene");
    if (!entering && !leaving) {
      finish();
      return;
    }
    const scroll = scrollY;
    const takeover = entering && !leaving && flight.takeOver();
    const start = motion?.bird.getBoundingClientRect() || takeover || destination();
    finish();
    const animate = previous && entering !== leaving && phone.matches &&
      !reducedMotion.matches && !document.hidden && start.height;
    if (animate) document.body.dataset.settingsFlight = entering ? "in" : "out";
    return () => {
      if (leaving && origin?.hash === location.hash) {
        scrollTo(0, origin.y);
        if (!entering && (document.activeElement === document.body || content.contains(document.activeElement)))
          origin.opener.focus({ preventScroll: true });
      }
      if (entering && previous) content.querySelector(".settings-up")?.focus({preventScroll:true});
      if (animate) fly(start, entering, scroll);
    };
  }
  for (const media of [phone, reducedMotion]) media.addEventListener("change", finish);
  document.addEventListener("visibilitychange", finish);
  document.addEventListener("pointerdown", finish, {capture:true});
  document.addEventListener("keydown", finish, {capture:true});
  return { before, navigate, heading, back };
})();
