// Loaded only on the authenticated board. Keep the menu origin separate from
// currentPage: a detail, a draft and a tab can all have different URLs.
window.takaSettings = (() => {
  const content = document.querySelector("#settings-content");
  const profile = document.querySelector("#profile");
  const artwork = () => window.takaCompanion.clone().outerHTML;
  const sections = new Set(["projects", "agents", "notifications", "account", "display"]);
  let origin, motion;
  function companionPicker() {
    const { options } = window.takaCompanion;
    return `<div class="companion-picker" role="group" aria-label="相棒キャラクター">
      <button type="button" data-companion-step="-1" aria-label="前のキャラクター">${icon("M15 6l-6 6 6 6")}</button>
      <div class="settings-hayate" data-settings-companion-anchor aria-hidden="true">${artwork()}<i>✦</i><i>✦</i></div>
      <div class="companion-preview">
        <span role="status"></span>
        <span class="companion-dots" role="img">${options.map(() => "<i></i>").join("")}</span>
      </div>
      <button type="button" data-companion-step="1" aria-label="次のキャラクター">${icon("M9 6l6 6-6 6")}</button>
    </div>`;
  }
  function heading(back, title, section) {
    const nested = back === "agents";
    const display = section === "display";
    return `<div class="settings-scene${display ? " settings-display-scene" : ""}">
      <a class="settings-up" href="#${back}" aria-label="${nested ? "AIエージェント管理に戻る" : "元の画面に戻る"}">
        ${icon("M5 15l7-7 7 7")}${nested ? "一覧に戻る" : "戻る"}
      </a>
      <div class="s-page-heading">${title}</div>
      <div class="settings-land" aria-hidden="true">
        <div class="settings-hills"></div>
        ${display ? "" : `<div class="settings-hayate" data-settings-companion-anchor><span data-companion-art="front">${artwork()}</span><i>✦</i><i>✦</i></div>`}
      </div>
      ${display ? companionPicker() : ""}
    </div>`;
  }
  function back() {
    const target = content.querySelector(".settings-up").hash;
    const fromAgents = target === "#agents" && history.state?.from === "settings";
    if (history.state?.settingsEntry || fromAgents) history.back();
    else location.hash = target;
  }
  function navigate(link, route) {
    if (link.matches(".settings-up")) {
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
    if (document.querySelector("#page-todo[data-todo-loading]:not([hidden])"))
      return new DOMRect(innerWidth / 2 - 27, innerHeight / 2 - 27, 54, 54);
    const orb = document.querySelector("nav .home-icon .bird");
    return orb.getBoundingClientRect();
  }
  function finish() {
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion.bird.remove();
    for (const animation of motion.animations) animation.cancel();
    if (motion.departure) {
      motion.departure.classList.remove("settings-departure");
      motion.departure.inert = false;
      preferences.releaseAccount();
    }
    motion = null;
    delete document.body.dataset.settingsFlight;
    window.takaTodoFlight.update();
  }
  function fly(start, entering, scroll) {
    const bird = document.createElement("div");
    bird.className = "settings-traveler";
    bird.setAttribute("aria-hidden", "true");
    bird.dataset.companionArt = "front";
    bird.append(window.takaCompanion.clone());
    document.body.append(bird);
    const duration = entering ? 810 : 650;
    // The outgoing settings page is inert and remains painted until its slide
    // completes. Keep the real scroll position and never clone personal data.
    const landing = entering && destination();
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
    motion = { bird, animations, departure };
    const begin = performance.now();
    function draw(now) {
      const p = Math.min(1, Math.max(0, (now - begin) / duration));
      const u = p * p * (3 - 2 * p);
      const end = landing || destination();
      const arc = Math.sin(Math.PI * u);
      const x = (start.left + start.width / 2) * (1 - u) + (end.left + end.width / 2) * u;
      const y = (start.top + start.height / 2) * (1 - u) + (end.top + end.height / 2) * u;
      const size = start.height * (1 - u) + end.height * u + 16 * arc;
      const rise = Math.min(82, Math.max(0, y - 115) * .63);
      const sweep = Math.min(58, innerWidth - x - size * .66);
      const ground = entering ? u : 1 - u;
      bird.style.transform = `translate3d(${x + sweep * arc}px,${y - rise * arc}px,0)
        translate(-50%,-50%) scale(${size / 100}) rotate(${Math.sin(p * Math.PI * 2) * 10}deg)`;
      bird.style.setProperty("--wing", (34 * ground + arc * (24 + Math.sin(p * 7 * Math.PI) * 20)) + "deg");
      bird.style.setProperty("--thrust", 1 - ground);
      if (p < 1) motion.frame = requestAnimationFrame(draw);
      else finish();
    }
    draw(begin);
  }
  function before(target, previous) {
    const entering = sections.has(target) || target === "mcp";
    const leaving = previous === "settings" && !!content.querySelector(".settings-scene");
    if (!entering && !leaving) {
      finish();
      return;
    }
    const scroll = scrollY;
    const start = motion?.bird.getBoundingClientRect() || destination();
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
