// Loaded only on the authenticated board. Keep the menu origin separate from
// currentPage: a detail, a draft and a tab can all have different URLs.
window.takaSettings = (() => {
  const content = document.querySelector("#settings-content");
  const profile = document.querySelector("#profile");
  const flight = window.takaTodoFlight;
  const artwork = () => window.takaCompanion.clone().outerHTML;
  const sections = new Set(["projects", "agents", "notifications", "account", "usage", "plan", "display", "integrations", "instructions"]);
  const page = document.querySelector("#page-settings");
  const greetingVisible = () => document.querySelector("#page-todo[data-todo-compact]:not([hidden], [data-todo-loading])");
  let origin, motion, slide;
  function heading(back, title, section) {
    const backLabel = back === "agents" ? "AIエージェント管理に戻る" :
      back === "account" ? "アカウント設定に戻る" : "元の画面に戻る";
    const display = section === "display";
    return `<div class="settings-scene${display ? " settings-display-scene" : ""}" data-landscape="${document.body.dataset.landscape}">
      <a class="settings-up" href="#${back}" aria-label="${backLabel}" title="${backLabel}">
        ${icon("M15 18l-6-6 6-6")}${back === "agents" ? "一覧に戻る" : "戻る"}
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
    if (link.matches(".account-support:not(.account-plan-link)")) {
      openBoardLink(link.hash);
      return true;
    }
    if (link.matches(".settings-up") || (location.hash === "#support" && link.hash === "#account")) {
      back();
      return true;
    }
    if (!sections.has(link.hash.slice(1)) || !link.closest(".preferences-list, .mcp-link, .account-plan-link, .plan-nav-link")) return false;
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
  // The scrolling panel stops at the sticky landscape, leaving the sky transparent.
  let scrollFrame = 0;
  function clipPanel(offset) {
    const panel = content.querySelector(".settings-panel");
    if (panel) panel.style.setProperty("--settings-scroll", Math.max(0, offset) + "px");
  }
  window.addEventListener("scroll", () => {
    if (!phone.matches || page.hidden || scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (phone.matches && !page.hidden) clipPanel(scrollY);
    });
  }, { passive: true });

  function finishScene() {
    if (!slide) return;
    slide.onfinish = null;
    slide.cancel();
    slide = null;
    delete document.body.dataset.settingsScene;
    document.body.style.removeProperty("--settings-duration");
    if (page.classList.contains("settings-departure")) {
      page.classList.remove("settings-departure");
      page.inert = false;
      preferences.releaseAccount();
    }
  }
  // The sky and the sheet have their own timeline. Retargeting a bird when a
  // response arrives must never rewind the landscape or move the horizon.
  function moveScene(entering, scroll, duration) {
    if (!entering) {
      page.inert = true;
      page.classList.add("settings-departure");
      page.scrollTop = scroll;
      clipPanel(page.scrollTop);
    }
    document.body.style.setProperty("--settings-duration", duration + "ms");
    document.body.dataset.settingsScene = entering ? "in" : "out";
    // Entering starts moving immediately from 95dvh so a tall settings form
    // does not sit stationary at a displaced offset where taps get yanked away.
    slide = (entering ? content : page).animate(
      entering
        ? [{ translate: "0 95dvh" }, { translate: "0 0" }]
        : [{ translate: "0 0" }, { translate: "0 95dvh", offset: .9 }, { translate: "0 95dvh" }],
      { duration, easing: "ease-in-out", fill: "both" },
    );
    slide.onfinish = finishScene;
  }
  function finishFlight() {
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion.side?.remove();
    motion.bird.remove();
    motion = null;
    delete document.body.dataset.settingsFlight;
    flight.resumeLoading();
  }
  function finish() {
    finishScene();
    finishFlight();
  }
  function fly(start, entering, duration) {
    const bird = document.createElement("div");
    bird.className = "settings-traveler";
    bird.setAttribute("aria-hidden", "true");
    const side = flight.prepareProfile();
    bird.append(window.takaCompanion.clone());
    if (side) bird.append(side);
    document.body.append(bird);
    const pose = rect => [rect.left + rect.width / 2, rect.top + rect.height / 2, rect.height, 0];
    const source = pose(start);
    const target = pose(destination());
    // Choose the bend once. Clipping it against the moving position made the
    // beak reverse twice on a narrow phone. A centred trip still needs an arc.
    const span = Math.abs(target[0] - source[0]);
    const room = ([x, , size]) => (entering ? innerWidth - x : x) - size / 2 - 8;
    const bend = Math.max(0, Math.min(58, room(source), room(target), span > 60 ? span * .24 : 58));
    const sweep = entering ? bend : -bend;
    motion = { bird, side };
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
      else finishFlight();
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
    const fromGreeting = greetingVisible();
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
      if (entering) clipPanel(scrollY);
      if (!animate) return;
      const greeting = fromGreeting || greetingVisible();
      // Measure the destination before the panel moves.
      fly(start, entering, greeting ? 1200 : entering ? 810 : 650);
      moveScene(entering, scroll, greeting ? 1120 : entering ? 750 : 600);
    };
  }
  const BACK_SWIPE_DISTANCE = 76;
  const BACK_SWIPE_FLING_DISTANCE = 44;
  const BACK_SWIPE_FLING_VELOCITY = 0.35;
  const BACK_SWIPE_RATIO = 1.4;

  function shouldTriggerBackSwipe(dx, dy, width, elapsedMs = 200) {
    if (typeof dx !== "number" || typeof dy !== "number" || !Number.isFinite(dx) || !Number.isFinite(dy)) return false;
    if (dx <= 0 || dx <= Math.abs(dy) * BACK_SWIPE_RATIO) return false;
    const threshold = Math.min(BACK_SWIPE_DISTANCE, Math.max(48, (Number(width) || 390) * 0.22));
    if (dx >= threshold) return true;
    const velocity = elapsedMs > 0 ? dx / elapsedMs : 0;
    return dx >= BACK_SWIPE_FLING_DISTANCE && velocity >= BACK_SWIPE_FLING_VELOCITY;
  }

  window.takaBackSwipe = {
    BACK_SWIPE_DISTANCE,
    BACK_SWIPE_FLING_DISTANCE,
    BACK_SWIPE_FLING_VELOCITY,
    BACK_SWIPE_RATIO,
    shouldTriggerBackSwipe,
  };

  function isVisibleControl(el) {
    return Boolean(el && !el.hidden && el.offsetParent !== null && !el.closest?.("[hidden], [inert]"));
  }

  function resolveSwipeBackTarget() {
    if (!phone.matches || document.hidden || (window.visualViewport?.scale ?? 1) > 1.02) return null;
    if (document.querySelector?.("dialog[open], [role=combobox][aria-expanded=true]")) return null;
    if (document.activeElement?.matches?.(":read-write, textarea")) return null;
    if (window.getSelection?.()?.isCollapsed === false) return null;

    const detail = document.querySelector?.("#w02:not([hidden])");
    if (detail) {
      const btn = detail.querySelector?.(".w-return");
      if (btn) return { surface: detail, trigger: () => btn.click() };
    }
    if (!page.hidden) {
      const rulesBack = content.querySelector?.("#board-instructions .rules-back");
      if (isVisibleControl(rulesBack)) return { surface: content, trigger: () => rulesBack.click() };
      const subBack = content.querySelector?.(".s-back");
      if (isVisibleControl(subBack)) return { surface: content, trigger: () => subBack.click() };
      const up = content.querySelector?.(".settings-up");
      if (up) return { surface: content, trigger: () => back() };
    }
    const planDetail = document.querySelector?.("#page-schedules[data-plan-detail]:not([hidden])");
    if (planDetail) {
      const btn = planDetail.querySelector?.(".plan-back");
      if (btn) return { surface: planDetail, trigger: () => btn.click() };
    }
    return null;
  }

  function blocksBackSwipe(target, surface) {
    if (typeof Element !== "undefined" && !(target instanceof Element)) return true;
    if (target?.closest?.("input, textarea, select, [contenteditable], [role=slider], [draggable=true], canvas, [data-calendar-stage]"))
      return true;
    if (typeof getComputedStyle === "function") {
      for (let node = target; node && node !== surface; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX))
          return true;
      }
    }
    return false;
  }

  let backSwipe = null;
  let suppressBackClick = false;

  function resetBackSwipe() {
    if (!backSwipe) return;
    backSwipe.target.surface.style?.removeProperty?.("translate");
    delete document.documentElement?.dataset?.backSwipe;
    backSwipe = null;
  }

  document.addEventListener("click", (event) => {
    if (!suppressBackClick || !event?.detail) return;
    suppressBackClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  document.addEventListener("pointerdown", (event) => {
    if (event?.isPrimary) suppressBackClick = false;
    if (!event || event.pointerType !== "touch" || !event.isPrimary) return resetBackSwipe();
    const resolved = resolveSwipeBackTarget();
    if (!resolved || blocksBackSwipe(event.target, resolved.surface)) return resetBackSwipe();
    backSwipe = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: event.timeStamp || Date.now(),
      dragging: false,
      target: resolved,
    };
  }, { passive: true });

  document.addEventListener("pointermove", (event) => {
    if (!backSwipe || !event || event.pointerId !== backSwipe.pointerId) return;
    const dx = event.clientX - backSwipe.startX;
    const dy = event.clientY - backSwipe.startY;
    if (!backSwipe.dragging) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) return resetBackSwipe();
      if (dx < -10) return resetBackSwipe();
      if (dx <= 12 || dx <= Math.abs(dy) * BACK_SWIPE_RATIO) return;
      backSwipe.dragging = true;
      if (document.documentElement?.dataset) document.documentElement.dataset.backSwipe = "";
    }
    if (!reducedMotion.matches && backSwipe.target.surface.style) {
      const offset = Math.max(0, Math.min(96, dx * 0.45));
      backSwipe.target.surface.style.translate = offset + "px 0";
    }
  }, { passive: true });

  function finishBackSwipe(event, cancelled) {
    if (!backSwipe || !event || event.pointerId !== backSwipe.pointerId) return;
    const state = backSwipe;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    const elapsed = Math.max(1, (event.timeStamp || Date.now()) - state.startTime);
    resetBackSwipe();
    if (cancelled || !state.dragging) return;
    const width = typeof innerWidth === "number" ? innerWidth : 390;
    if (shouldTriggerBackSwipe(dx, dy, width, elapsed)) {
      suppressBackClick = true;
      state.target.trigger();
    }
  }

  document.addEventListener("pointerup", (event) => finishBackSwipe(event, false), { passive: true });
  document.addEventListener("pointercancel", (event) => finishBackSwipe(event, true), { passive: true });

  for (const media of [phone, reducedMotion]) media.addEventListener("change", finish);
  document.addEventListener("visibilitychange", () => {
    finish();
    resetBackSwipe();
  });
  document.addEventListener("pointerdown", finish, {capture:true});
  document.addEventListener("keydown", finish, {capture:true});
  return { before, navigate, heading, back };
})();
