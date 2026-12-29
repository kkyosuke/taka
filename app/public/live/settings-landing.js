// Loaded only on the authenticated board. Keep the menu origin separate from
// currentPage: a detail, a draft and a tab can all have different URLs.
window.takaSettings = (() => {
  const content = document.querySelector("#settings-content");
  const profile = document.querySelector("#profile");
  const flight = window.takaTodoFlight;
  const artwork = () => window.takaCompanion.clone().outerHTML;
  const sections = new Set(["projects", "agents", "notifications", "account", "usage", "plan", "display", "integrations", "instructions"]);
  const detailSections = new Set(["project", "mcp", "support"]);
  const isSettingsTarget = (target) => sections.has(target) || detailSections.has(target);
  const page = document.querySelector("#page-settings");
  const greetingVisible = () => document.querySelector("#page-todo[data-todo-compact]:not([hidden], [data-todo-loading])");
  const SLIDE_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
  const SLIDE_PUSH_MS = 260;
  const SLIDE_POP_MS = 240;
  const SLIDE_PARALLAX = 0.24;
  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
  const tagIcon = () => icon("M4 12V5a1 1 0 0 1 1-1h7l8 8-7 7-9-7Zm4-3h.01");

  let origin, motion, slide;
  let activeTarget = "";
  let underlayCache = null;
  let detailTransition = null;
  let subviewTransition = null;
  let pendingPopStartDx = 0;
  let pendingPopTimer = 0;
  let pendingSubviewPopStartDx = 0;
  let pendingSubviewPopTimer = 0;

  function setPendingPopStartDx(dx) {
    pendingPopStartDx = Math.max(0, Number(dx) || 0);
    if (pendingPopTimer) clearTimeout(pendingPopTimer);
    pendingPopTimer = setTimeout(() => {
      pendingPopStartDx = 0;
      pendingPopTimer = 0;
    }, 500);
  }
  function consumePendingPopStartDx() {
    const dx = pendingPopStartDx;
    pendingPopStartDx = 0;
    if (pendingPopTimer) {
      clearTimeout(pendingPopTimer);
      pendingPopTimer = 0;
    }
    return dx;
  }
  function setPendingSubviewPopStartDx(dx) {
    pendingSubviewPopStartDx = Math.max(0, Number(dx) || 0);
    if (pendingSubviewPopTimer) clearTimeout(pendingSubviewPopTimer);
    pendingSubviewPopTimer = setTimeout(() => {
      pendingSubviewPopStartDx = 0;
      pendingSubviewPopTimer = 0;
    }, 500);
  }
  function consumePendingSubviewPopStartDx() {
    const dx = pendingSubviewPopStartDx;
    pendingSubviewPopStartDx = 0;
    if (pendingSubviewPopTimer) {
      clearTimeout(pendingSubviewPopTimer);
      pendingSubviewPopTimer = 0;
    }
    return dx;
  }

  function heading(back, title, section, meta) {
    const backLabel =
      back === "projects"
        ? "プロジェクト管理に戻る"
        : back === "notifications"
          ? "通知設定に戻る"
          : back === "agents"
            ? "AIエージェント管理に戻る"
            : back === "account"
              ? "アカウント設定に戻る"
              : "元の画面に戻る";
    const backText =
      back === "projects"
        ? "プロジェクト管理"
        : back === "notifications"
          ? "通知設定"
          : back === "agents"
            ? "一覧に戻る"
            : back === "account"
              ? "アカウント設定"
              : "戻る";
    if (detailSections.has(section)) {
      const hasHero = section === "project" && Boolean(meta?.title);
      const safeColor = /^#[0-9a-f]{6}$/i.test(meta?.color || "") ? meta.color : "#2563eb";
      const safeIcon = meta?.icon ? `<img width="36" height="36" alt="" src="${esc(meta.icon)}">` : tagIcon();
      return `<div class="settings-detail-head${hasHero ? " has-project-hero" : ""}" data-detail-section="${esc(section)}">
        <div class="settings-detail-bar">
          <a class="settings-up" href="#${esc(back)}" aria-label="${backLabel}" title="${backLabel}">
            ${icon("M15 18l-6-6 6-6")}${backText}
          </a>
          ${meta?.countLabel ? `<span class="settings-detail-count">${esc(meta.countLabel)}</span>` : ""}
        </div>
        ${hasHero ? `<div class="settings-detail-hero">
          <span class="s-tile settings-detail-tile" style="--accent:${safeColor}">${safeIcon}</span>
          <div class="settings-detail-copy">
            <div class="s-page-heading"><h1>${esc(meta.title)}</h1></div>
            ${meta.subtitle ? `<p class="settings-detail-sub">${esc(meta.subtitle)}</p>` : ""}
          </div>
        </div>` : `<div class="s-page-heading">${title}</div>`}
      </div>`;
    }
    const display = section === "display";
    return `<div class="settings-scene${display ? " settings-display-scene" : ""}" data-landscape="${document.body.dataset.landscape}">
      <a class="settings-up" href="#${back}" aria-label="${backLabel}" title="${backLabel}">
        ${icon("M15 18l-6-6 6-6")}${backText}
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
    const up = content.querySelector(".settings-up");
    if (!up) return;
    const target = up.hash;
    const nestedTarget =
      target === "#projects" ||
      target === "#notifications" ||
      target === "#agents" ||
      target === "#account";
    const nested = nestedTarget && history.state?.from === "settings";
    if (history.state?.settingsEntry || nested) history.back();
    else if (nestedTarget) location.replace(target);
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
    if (link.matches(".project-global-notices-link")) {
      if (underlayCache?.parentKey === "notifications" && history.state?.from === "settings") {
        back();
        return true;
      }
      history.replaceState(history.state?.settingsEntry ? history.state : null, "", link.hash);
      route();
      return true;
    }
    if (!sections.has(link.hash.slice(1)) || !link.closest(".preferences-list, .account-plan-link, .plan-nav-link")) return false;
    const currentKey = (location.hash || "").slice(1).split("/")[0];
    if (!isSettingsTarget(currentKey)) {
      origin = { hash: location.hash, y: scrollY, opener: profile };
      history.pushState({ settingsEntry: true }, "", link.hash);
    } else if (detailSections.has(currentKey) && link.closest("#settings-menu")) {
      // Opening another setting from the profile menu must preserve the detail
      // and the original board entry. The sidebar still switches in place.
      history.pushState({ settingsEntry: true }, "", link.hash);
    } else if (detailSections.has(currentKey)) {
      history.replaceState(history.state?.settingsEntry ? history.state : null, "", link.hash);
    } else {
      history.replaceState(history.state, "", link.hash);
    }
    route();
    return true;
  }

  function cloneVisualSnapshot(sourceEl) {
    if (!sourceEl || typeof sourceEl.cloneNode !== "function" || typeof document.createElement !== "function") return null;
    const wrapper = document.createElement("div");
    wrapper.className = "settings-slide-snapshot";
    const children = sourceEl.children ? [...sourceEl.children] : [];
    let count = 0;
    for (const child of children) {
      if (child.classList?.contains?.("settings-slide-stage")) continue;
      const cloned = child.cloneNode(true);
      cloned.classList?.remove?.("settings-slide-foreground");
      cloned.style?.removeProperty?.("transform");
      stripSnapshotAttrs(cloned);
      wrapper.append(cloned);
      count++;
    }
    return count ? wrapper : null;
  }

  function stripSnapshotAttrs(root) {
    const attrs = [
      "id",
      "name",
      "role",
      "for",
      "href",
      "tabindex",
      "aria-labelledby",
      "aria-describedby",
      "aria-controls",
      "aria-selected",
      "aria-current",
      "aria-expanded",
      "data-action",
      "data-project-tab",
      "data-share-tab",
      "data-project-pref",
      "data-hook",
      "data-back",
      "data-settings-companion-anchor",
    ];
    const clean = (el) => {
      if (!el?.removeAttribute) return;
      for (const attr of attrs) el.removeAttribute(attr);
      if (el.classList?.contains?.("settings-up")) {
        el.classList.remove("settings-up");
        el.classList.add("settings-up-ghost");
      }
      if (el.classList?.contains?.("s-page-heading")) {
        el.classList.remove("s-page-heading");
        el.classList.add("s-page-heading-ghost");
      }
      if (el.classList?.contains?.("settings-panel")) {
        el.classList.remove("settings-panel");
        el.classList.add("settings-panel-ghost");
      }
    };
    clean(root);
    if (typeof root.querySelectorAll === "function") {
      for (const el of root.querySelectorAll("*")) clean(el);
    }
  }

  function liveContentChildren() {
    if (!content?.children) return [];
    return [...content.children].filter((el) => !el.classList?.contains?.("settings-slide-stage"));
  }

  function visibleStageTop() {
    if (typeof content?.getBoundingClientRect !== "function") return 0;
    const headerBottom = document.querySelector?.("body > header")?.getBoundingClientRect?.().bottom ?? 0;
    const contentTop = content.getBoundingClientRect().top;
    return Math.max(0, Math.round(headerBottom - contentTop));
  }

  function finishDetailSlide() {
    clearPendingCommitDrag();
    if (!detailTransition) return;
    const active = detailTransition;
    detailTransition = null;
    for (const anim of active.animations) {
      try {
        anim.onfinish = null;
        anim.cancel();
      } catch {}
    }
    for (const el of active.elevated) {
      el.classList?.remove?.("settings-slide-foreground");
      el.style?.removeProperty?.("transform");
    }
    active.stage?.remove?.();
    if (page?.dataset) delete page.dataset.settingsSlide;
    content?.style?.removeProperty?.("min-height");
  }

  function runDetailSlide(direction, { snapshot, parentScroll = 0, detailScroll = 0, startDx = 0 }) {
    finishDetailSlide();
    if (!snapshot || typeof content?.append !== "function" || typeof content?.getBoundingClientRect !== "function") return;
    const liveEls = liveContentChildren();
    if (!liveEls.length || typeof liveEls[0]?.animate !== "function") return;

    const width = Math.max(1, content.getBoundingClientRect().width || innerWidth || 390);
    const stageTop = visibleStageTop();
    const minStageHeight = Math.max(
      content.getBoundingClientRect().height || 0,
      (typeof innerHeight === "number" ? innerHeight : 844) - (document.querySelector?.("body > header")?.getBoundingClientRect?.().bottom ?? 0),
    );
    const stage = document.createElement("div");
    stage.className = "settings-slide-stage " + (direction === "push" ? "is-underlay" : "is-leaving");
    stage.setAttribute("aria-hidden", "true");
    stage.inert = true;
    stage.style.top = stageTop + "px";
    stage.style.minHeight = Math.max(0, Math.round(minStageHeight)) + "px";

    const scrim = document.createElement("div");
    scrim.className = "settings-slide-scrim";

    const layer = document.createElement("div");
    layer.className = direction === "push" ? "settings-slide-layer is-underlay" : "settings-slide-layer is-leaving";
    const clone = snapshot.cloneNode(true);
    const offsetScroll = direction === "push" ? parentScroll : detailScroll;
    if (offsetScroll > 0) clone.style.marginTop = -Math.round(offsetScroll) + "px";
    layer.append(clone);

    if (direction === "push") {
      stage.append(layer, scrim);
    } else {
      stage.append(scrim, layer);
    }
    content.append(stage);
    if (page?.dataset) page.dataset.settingsSlide = direction;

    const animations = [];
    const elevated = [];

    if (direction === "push") {
      for (const el of liveEls) {
        el.classList?.add?.("settings-slide-foreground");
        elevated.push(el);
        animations.push(
          el.animate(
            [{ transform: "translate3d(100%, 0, 0)" }, { transform: "translate3d(0, 0, 0)" }],
            { duration: SLIDE_PUSH_MS, easing: SLIDE_EASING, fill: "both" },
          ),
        );
      }
      animations.push(
        layer.animate(
          [{ transform: "translate3d(0, 0, 0)" }, { transform: `translate3d(${-Math.round(width * SLIDE_PARALLAX)}px, 0, 0)` }],
          { duration: SLIDE_PUSH_MS, easing: SLIDE_EASING, fill: "both" },
        ),
      );
      animations.push(
        scrim.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: SLIDE_PUSH_MS, easing: SLIDE_EASING, fill: "both" },
        ),
      );
    } else {
      const clampedStart = Math.max(0, Math.min(width, startDx));
      const progress = clampedStart / width;
      const duration = Math.max(120, Math.round(SLIDE_POP_MS * (1 - progress * 0.55)));
      const parentStartX = -Math.round(width * SLIDE_PARALLAX * (1 - progress));
      animations.push(
        layer.animate(
          [{ transform: `translate3d(${Math.round(clampedStart)}px, 0, 0)` }, { transform: "translate3d(100%, 0, 0)" }],
          { duration, easing: SLIDE_EASING, fill: "both" },
        ),
      );
      animations.push(
        scrim.animate(
          [{ opacity: 1 - progress }, { opacity: 0 }],
          { duration, easing: SLIDE_EASING, fill: "both" },
        ),
      );
      for (const el of liveEls) {
        animations.push(
          el.animate(
            [{ transform: `translate3d(${parentStartX}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }],
            { duration, easing: SLIDE_EASING, fill: "both" },
          ),
        );
      }
    }

    detailTransition = { stage, animations, elevated };
    if (animations[0]) {
      animations[0].onfinish = finishDetailSlide;
    } else {
      finishDetailSlide();
    }
  }

  function finishSubviewSlide() {
    if (!subviewTransition) return;
    const active = subviewTransition;
    subviewTransition = null;
    for (const anim of active.animations) {
      try {
        anim.onfinish = null;
        anim.cancel();
      } catch {}
    }
    active.scrim?.remove?.();
    active.stage?.classList?.remove?.("is-subview-sliding");
    active.listEl?.classList?.remove?.("settings-subview-underlay", "is-overlay-layer");
    active.detailEl?.classList?.remove?.("settings-subview-foreground", "is-overlay-layer");
    active.listEl?.style?.removeProperty?.("transform");
    active.detailEl?.style?.removeProperty?.("transform");
    if (active.listEl) {
      active.listEl.inert = false;
      active.listEl.removeAttribute?.("aria-hidden");
      active.listEl.hidden = active.direction === "push";
    }
    if (active.detailEl) {
      active.detailEl.hidden = active.direction === "pop";
    }
    active.onDone?.();
  }

  function slideSubview({ stage, listEl, detailEl, direction, startDx, onDone }) {
    finishSubviewSlide();
    const resolvedStartDx =
      direction === "pop"
        ? typeof startDx === "number"
          ? startDx
          : consumePendingSubviewPopStartDx()
        : 0;
    const canAnimate =
      !reducedMotion.matches &&
      !document.hidden &&
      stage &&
      listEl &&
      detailEl &&
      typeof detailEl.animate === "function" &&
      typeof listEl.animate === "function";

    if (!canAnimate) {
      if (listEl) listEl.hidden = direction === "push";
      if (detailEl) detailEl.hidden = direction === "pop";
      onDone?.();
      return;
    }

    const width = Math.max(1, stage.getBoundingClientRect().width || innerWidth || 390);
    listEl.hidden = false;
    detailEl.hidden = false;
    stage.classList.add("is-subview-sliding");
    listEl.classList.add("settings-subview-underlay");
    detailEl.classList.add("settings-subview-foreground");
    if (direction === "push") {
      listEl.classList.add("is-overlay-layer");
      listEl.inert = true;
      listEl.setAttribute("aria-hidden", "true");
    } else {
      detailEl.classList.add("is-overlay-layer");
    }

    const scrim = document.createElement("div");
    scrim.className = "settings-subview-scrim";
    scrim.setAttribute("aria-hidden", "true");
    stage.append(scrim);

    const animations = [];
    if (direction === "push") {
      animations.push(
        detailEl.animate(
          [{ transform: "translate3d(100%, 0, 0)" }, { transform: "translate3d(0, 0, 0)" }],
          { duration: SLIDE_PUSH_MS, easing: SLIDE_EASING, fill: "both" },
        ),
      );
      animations.push(
        listEl.animate(
          [{ transform: "translate3d(0, 0, 0)" }, { transform: `translate3d(${-Math.round(width * SLIDE_PARALLAX)}px, 0, 0)` }],
          { duration: SLIDE_PUSH_MS, easing: SLIDE_EASING, fill: "both" },
        ),
      );
      animations.push(
        scrim.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: SLIDE_PUSH_MS, easing: SLIDE_EASING, fill: "both" },
        ),
      );
    } else {
      const clampedStart = Math.max(0, Math.min(width, resolvedStartDx));
      const progress = clampedStart / width;
      const duration = Math.max(120, Math.round(SLIDE_POP_MS * (1 - progress * 0.55)));
      const listStartX = -Math.round(width * SLIDE_PARALLAX * (1 - progress));
      animations.push(
        detailEl.animate(
          [{ transform: `translate3d(${Math.round(clampedStart)}px, 0, 0)` }, { transform: "translate3d(100%, 0, 0)" }],
          { duration, easing: SLIDE_EASING, fill: "both" },
        ),
      );
      animations.push(
        listEl.animate(
          [{ transform: `translate3d(${listStartX}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }],
          { duration, easing: SLIDE_EASING, fill: "both" },
        ),
      );
      animations.push(
        scrim.animate(
          [{ opacity: 1 - progress }, { opacity: 0 }],
          { duration, easing: SLIDE_EASING, fill: "both" },
        ),
      );
    }

    subviewTransition = { stage, listEl, detailEl, scrim, animations, direction, onDone };
    animations[0].onfinish = finishSubviewSlide;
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
    finishDetailSlide();
    finishSubviewSlide();
  }
  function fly(start, entering, duration, menu) {
    const bird = document.createElement("div");
    bird.className = "settings-traveler";
    bird.setAttribute("aria-hidden", "true");
    // A body layer alone would pass behind the modal and its backdrop.
    if (menu) bird.setAttribute("popover", "manual");
    const side = flight.prepareProfile();
    bird.append(window.takaCompanion.clone());
    if (side) bird.append(side);
    document.body.append(bird);
    motion = { bird, side, menu };
    if (menu) {
      try { bird.showPopover(); }
      catch { return finishFlight(); }
    }
    const pose = rect => [rect.left + rect.width / 2, rect.top + rect.height / 2, rect.height, 0];
    const source = pose(start);
    const button = menu?.querySelector(".identity .dialog-dismiss");
    const target = pose(button ? button.getBoundingClientRect() : destination());
    // Choose the bend once. Clipping it against the moving position made the
    // beak reverse twice on a narrow phone. A centred trip still needs an arc.
    const span = Math.abs(target[0] - source[0]);
    const room = ([x, , size]) => (entering ? innerWidth - x : x) - size / 2 - 8;
    const bend = Math.max(0, Math.min(58, room(source), room(target), span > 60 ? span * .24 : 58));
    const sweep = entering ? bend : -bend;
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
      if (menu && !menu.open) return finishFlight();
      if (button) {
        const next = pose(button.getBoundingClientRect());
        for (let i = 0; i < next.length; i++) target[i] = next[i];
      } else if (!entering) {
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
  function beforeMenu() {
    if (!phone.matches || reducedMotion.matches || document.hidden) return;
    // showModal moves focus, which may clear the current Todo flight.
    const start = flight.takeOver() || destination();
    if (!start.height) return;
    finishFlight();
    return menu => {
      document.body.dataset.settingsFlight = "menu";
      fly(start, true, 650, menu);
    };
  }
  // Only the companion returns. The underlying page never left.
  function returnFromMenu(start) {
    if (!phone.matches || reducedMotion.matches || document.hidden || !destination().height) return;
    finishFlight();
    document.body.dataset.settingsFlight = "out";
    fly(start, false, greetingVisible() ? 1200 : 650);
  }
  function before(target, previous) {
    const entering = isSettingsTarget(target);
    const hasScene = !!content.querySelector(".settings-scene");
    const hasDetail = !!content.querySelector(".settings-detail-head");
    const leaving = previous === "settings" && (hasScene || hasDetail);
    const prevTarget = activeTarget;
    if (!entering && !leaving) {
      activeTarget = "";
      underlayCache = null;
      finish();
      return;
    }
    const scroll = scrollY;
    const isDetailParent = (detail, parent) =>
      (detail === "mcp" && parent === "agents") ||
      (detail === "support" && parent === "account") ||
      (detail === "project" && (parent === "projects" || parent === "notifications"));
    const isPush = Boolean(previous === "settings" && sections.has(prevTarget) && detailSections.has(target));
    const isPop = Boolean(previous === "settings" && detailSections.has(prevTarget) && sections.has(target));
    const canSlide = !reducedMotion.matches && !document.hidden;

    let slidePayload = null;
    if (isPush) {
      const parentSnapshot = cloneVisualSnapshot(content);
      underlayCache = parentSnapshot
        ? { parentKey: prevTarget, scrollY: scroll, snapshot: parentSnapshot }
        : null;
      if (canSlide && parentSnapshot) {
        slidePayload = { direction: "push", snapshot: parentSnapshot, parentScroll: scroll };
      }
    } else if (isPop && isDetailParent(prevTarget, target)) {
      const leavingSnapshot = canSlide ? cloneVisualSnapshot(content) : null;
      const restoredScroll = underlayCache?.parentKey === target ? underlayCache.scrollY : 0;
      const startDx = consumePendingPopStartDx();
      underlayCache = null;
      slidePayload = {
        direction: "pop",
        snapshot: leavingSnapshot,
        detailScroll: scroll,
        restoredScroll,
        startDx,
      };
    } else if (!entering || sections.has(target)) {
      underlayCache = null;
      consumePendingPopStartDx();
    }

    const fromGreeting = greetingVisible();
    const takeover = entering && !leaving && flight.takeOver();
    if (motion?.menu) finishFlight();
    const start = motion?.bird.getBoundingClientRect() || takeover || destination();
    finish();
    activeTarget = entering ? target : "";

    const animateFlight =
      previous &&
      entering !== leaving &&
      phone.matches &&
      !reducedMotion.matches &&
      !document.hidden &&
      start.height &&
      (entering ? !detailSections.has(target) : hasScene);
    if (animateFlight) document.body.dataset.settingsFlight = entering ? "in" : "out";

    return () => {
      if (leaving && origin?.hash === location.hash) {
        scrollTo(0, origin.y);
        if (!entering && (document.activeElement === document.body || content.contains(document.activeElement)))
          origin.opener.focus({ preventScroll: true });
      }
      if (slidePayload?.direction === "pop" && slidePayload.restoredScroll > 0) {
        scrollTo(0, slidePayload.restoredScroll);
      }
      if (entering && previous) content.querySelector(".settings-up")?.focus({ preventScroll: true });
      if (entering) clipPanel(scrollY);
      if (slidePayload?.snapshot && canSlide) {
        runDetailSlide(slidePayload.direction, slidePayload);
        return;
      }
      if (!animateFlight) return;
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
      if (btn) return { kind: "simple", surface: detail, trigger: () => btn.click() };
    }
    if (!page.hidden) {
      const rulesBack = content.querySelector?.("#board-instructions .rules-back");
      if (isVisibleControl(rulesBack)) {
        const stage = content.querySelector?.("#board-instructions [data-subview-stage]") || content.querySelector?.("#board-instructions");
        const listEl = stage?.querySelector?.('[data-view="list"]');
        const detailEl = stage?.querySelector?.('[data-view="detail"]');
        return {
          kind: stage && listEl && detailEl ? "subview" : "simple",
          surface: detailEl || content,
          subview: stage && listEl && detailEl ? { stage, listEl, detailEl } : null,
          trigger: (startDx) => {
            if (startDx > 0) setPendingSubviewPopStartDx(startDx);
            rulesBack.click();
          },
        };
      }
      const integrationBack = content.querySelector?.("#integrations .integration-back");
      if (isVisibleControl(integrationBack)) {
        const stage = content.querySelector?.("#integrations [data-subview-stage]") || content.querySelector?.("#integrations");
        const listEl = stage?.querySelector?.('[data-view="list"]');
        const detailEl = stage?.querySelector?.('[data-view="detail"]');
        return {
          kind: stage && listEl && detailEl ? "subview" : "simple",
          surface: detailEl || content,
          subview: stage && listEl && detailEl ? { stage, listEl, detailEl } : null,
          trigger: (startDx) => {
            if (startDx > 0) setPendingSubviewPopStartDx(startDx);
            integrationBack.click();
          },
        };
      }
      const subBack = content.querySelector?.(".s-back");
      if (isVisibleControl(subBack)) return { kind: "simple", surface: content, trigger: () => subBack.click() };
      const up = content.querySelector?.(".settings-up");
      if (up) {
        const isDetail = !!content.querySelector?.(".settings-detail-head");
        return {
          kind: isDetail ? "detail" : "simple",
          surface: content,
          trigger: (startDx) => {
            if (isDetail && startDx > 0) setPendingPopStartDx(startDx);
            back();
          },
        };
      }
    }
    const planDetail = document.querySelector?.("#page-schedules[data-plan-detail]:not([hidden])");
    if (planDetail) {
      const btn = planDetail.querySelector?.(".plan-back");
      if (btn) return { kind: "simple", surface: planDetail, trigger: () => btn.click() };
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
  let cancelSpring = null;
  let pendingCommitDrag = null;
  let pendingCommitDragTimer = 0;

  function clearPendingCommitDrag() {
    if (pendingCommitDragTimer) {
      clearTimeout(pendingCommitDragTimer);
      pendingCommitDragTimer = 0;
    }
    if (!pendingCommitDrag) return;
    const drag = pendingCommitDrag;
    pendingCommitDrag = null;
    cleanupInteractiveDrag(drag);
  }

  function finishCancelSpring() {
    if (!cancelSpring) return;
    const active = cancelSpring;
    cancelSpring = null;
    for (const anim of active.animations) {
      try {
        anim.onfinish = null;
        anim.cancel();
      } catch {}
    }
    active.cleanup?.();
  }

  function startInteractiveDrag(state) {
    if (reducedMotion.matches) return;
    const width = Math.max(1, content?.getBoundingClientRect?.().width || innerWidth || 390);
    if (state.target.kind === "detail") {
      const liveEls = liveContentChildren();
      const stageTop = visibleStageTop();
      const minStageHeight = Math.max(
        content.getBoundingClientRect().height || 0,
        (typeof innerHeight === "number" ? innerHeight : 844) - (document.querySelector?.("body > header")?.getBoundingClientRect?.().bottom ?? 0),
      );
      const stage = document.createElement("div");
      stage.className = "settings-slide-stage is-underlay";
      stage.setAttribute("aria-hidden", "true");
      stage.inert = true;
      stage.style.top = stageTop + "px";
      stage.style.minHeight = Math.max(0, Math.round(minStageHeight)) + "px";
      const scrim = document.createElement("div");
      scrim.className = "settings-slide-scrim";
      let layer = null;
      if (underlayCache?.snapshot) {
        layer = document.createElement("div");
        layer.className = "settings-slide-layer is-underlay";
        const clone = underlayCache.snapshot.cloneNode(true);
        if (underlayCache.scrollY > 0) clone.style.marginTop = -Math.round(underlayCache.scrollY) + "px";
        layer.append(clone);
        stage.append(layer, scrim);
      } else {
        stage.append(scrim);
      }
      content.append(stage);
      if (page?.dataset) page.dataset.settingsSlide = "drag";
      for (const el of liveEls) el.classList?.add?.("settings-slide-foreground");
      state.drag = { kind: "detail", width, liveEls, stage, layer, scrim, dx: 0 };
      return;
    }
    if (state.target.kind === "subview" && state.target.subview) {
      const { stage, listEl, detailEl } = state.target.subview;
      const stageWidth = Math.max(1, stage.getBoundingClientRect().width || width);
      listEl.hidden = false;
      stage.classList.add("is-subview-sliding");
      listEl.classList.add("settings-subview-underlay", "is-overlay-layer");
      listEl.inert = true;
      listEl.setAttribute("aria-hidden", "true");
      detailEl.classList.add("settings-subview-foreground");
      const scrim = document.createElement("div");
      scrim.className = "settings-subview-scrim";
      scrim.setAttribute("aria-hidden", "true");
      stage.append(scrim);
      state.drag = { kind: "subview", width: stageWidth, stage, listEl, detailEl, scrim, dx: 0 };
    }
  }

  function updateInteractiveDrag(state, dx) {
    const drag = state.drag;
    if (!drag) {
      if (!reducedMotion.matches && state.target.surface.style) {
        const offset = Math.max(0, Math.min(96, dx * 0.45));
        state.target.surface.style.translate = offset + "px 0";
      }
      return;
    }
    const clampedDx = Math.max(0, Math.min(drag.width, dx));
    drag.dx = clampedDx;
    const progress = clampedDx / drag.width;
    const underX = -Math.round(drag.width * SLIDE_PARALLAX * (1 - progress));
    if (drag.kind === "detail") {
      for (const el of drag.liveEls) {
        el.style.transform = `translate3d(${Math.round(clampedDx)}px, 0, 0)`;
      }
      if (drag.layer) drag.layer.style.transform = `translate3d(${underX}px, 0, 0)`;
      drag.scrim.style.opacity = String(1 - progress);
    } else if (drag.kind === "subview") {
      drag.detailEl.style.transform = `translate3d(${Math.round(clampedDx)}px, 0, 0)`;
      drag.listEl.style.transform = `translate3d(${underX}px, 0, 0)`;
      drag.scrim.style.opacity = String(1 - progress);
    }
  }

  function cleanupInteractiveDrag(drag, { keepListHidden = true } = {}) {
    if (!drag) return;
    if (drag.kind === "detail") {
      for (const el of drag.liveEls) {
        el.classList?.remove?.("settings-slide-foreground");
        el.style?.removeProperty?.("transform");
      }
      drag.stage?.remove?.();
      if (page?.dataset) delete page.dataset.settingsSlide;
    } else if (drag.kind === "subview") {
      drag.scrim?.remove?.();
      drag.stage?.classList?.remove?.("is-subview-sliding");
      drag.listEl?.classList?.remove?.("settings-subview-underlay", "is-overlay-layer");
      drag.detailEl?.classList?.remove?.("settings-subview-foreground", "is-overlay-layer");
      drag.listEl?.style?.removeProperty?.("transform");
      drag.detailEl?.style?.removeProperty?.("transform");
      drag.listEl.inert = false;
      drag.listEl.removeAttribute?.("aria-hidden");
      if (keepListHidden) drag.listEl.hidden = true;
    }
  }

  function springBackDrag(drag) {
    finishCancelSpring();
    if (!drag || drag.dx <= 1) {
      cleanupInteractiveDrag(drag);
      return;
    }
    const animations = [];
    const progress = drag.dx / drag.width;
    const underX = -Math.round(drag.width * SLIDE_PARALLAX * (1 - progress));
    const endUnderX = -Math.round(drag.width * SLIDE_PARALLAX);
    const timing = { duration: 200, easing: SLIDE_EASING, fill: "both" };
    if (drag.kind === "detail") {
      for (const el of drag.liveEls) {
        if (typeof el.animate === "function") {
          animations.push(el.animate([{ transform: `translate3d(${Math.round(drag.dx)}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }], timing));
        }
      }
      if (drag.layer && typeof drag.layer.animate === "function") {
        animations.push(drag.layer.animate([{ transform: `translate3d(${underX}px, 0, 0)` }, { transform: `translate3d(${endUnderX}px, 0, 0)` }], timing));
      }
      if (typeof drag.scrim.animate === "function") {
        animations.push(drag.scrim.animate([{ opacity: 1 - progress }, { opacity: 1 }], timing));
      }
    } else if (drag.kind === "subview") {
      if (typeof drag.detailEl.animate === "function") {
        animations.push(drag.detailEl.animate([{ transform: `translate3d(${Math.round(drag.dx)}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }], timing));
      }
      if (typeof drag.listEl.animate === "function") {
        animations.push(drag.listEl.animate([{ transform: `translate3d(${underX}px, 0, 0)` }, { transform: `translate3d(${endUnderX}px, 0, 0)` }], timing));
      }
      if (typeof drag.scrim.animate === "function") {
        animations.push(drag.scrim.animate([{ opacity: 1 - progress }, { opacity: 1 }], timing));
      }
    }
    if (!animations.length) {
      cleanupInteractiveDrag(drag);
      return;
    }
    cancelSpring = {
      animations,
      cleanup: () => cleanupInteractiveDrag(drag),
    };
    animations[0].onfinish = finishCancelSpring;
  }

  function resetBackSwipe({ preserveDrag = false } = {}) {
    if (!backSwipe) return;
    if (!preserveDrag && backSwipe.drag) cleanupInteractiveDrag(backSwipe.drag);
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
    finishCancelSpring();
    clearPendingCommitDrag();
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
      drag: null,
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
      startInteractiveDrag(backSwipe);
    }
    updateInteractiveDrag(backSwipe, dx);
  }, { passive: true });

  function finishBackSwipe(event, cancelled) {
    if (!backSwipe || !event || event.pointerId !== backSwipe.pointerId) return;
    const state = backSwipe;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    const elapsed = Math.max(1, (event.timeStamp || Date.now()) - state.startTime);
    const width = typeof innerWidth === "number" ? innerWidth : 390;
    const shouldCommit = !cancelled && state.dragging && shouldTriggerBackSwipe(dx, dy, width, elapsed);
    const drag = state.drag;
    const committedDx = drag?.dx ?? Math.max(0, dx);
    if (shouldCommit) {
      if (drag?.kind === "detail") {
        resetBackSwipe({ preserveDrag: true });
        pendingCommitDrag = drag;
        pendingCommitDragTimer = setTimeout(clearPendingCommitDrag, 500);
      } else {
        resetBackSwipe({ preserveDrag: false });
      }
      suppressBackClick = true;
      state.target.trigger(committedDx);
    } else if (drag && state.dragging) {
      resetBackSwipe({ preserveDrag: true });
      springBackDrag(drag);
    } else {
      resetBackSwipe();
    }
  }

  document.addEventListener("pointerup", (event) => finishBackSwipe(event, false), { passive: true });
  document.addEventListener("pointercancel", (event) => finishBackSwipe(event, true), { passive: true });

  for (const media of [phone, reducedMotion]) media.addEventListener("change", finish);
  document.addEventListener("visibilitychange", () => {
    finish();
    finishCancelSpring();
    clearPendingCommitDrag();
    resetBackSwipe();
  });
  document.addEventListener("pointerdown", finish, { capture: true });
  document.addEventListener("keydown", finish, { capture: true });
  return { before, navigate, heading, back, slideSubview, beforeMenu, returnFromMenu };
})();
