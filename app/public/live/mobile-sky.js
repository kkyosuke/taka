(() => {
  const sky = document.querySelector("#mobile-sky");
  if (!sky) return;
  const chromeTheme = document.querySelector('meta[name="theme-color"]');
  const defaultChromeColor = chromeTheme?.content;
  const mobile = matchMedia("(max-width: 800px)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const visitorsLayer = sky.querySelector(".mobile-sky__visitors");
  const phenomena = window.skyPhenomena;
  let lastRareBucket = "";
  let visitorSeq = 0;
  const activeVisitors = new Set();

  function updateChromeColor() {
    if (!chromeTheme) return;
    const color = mobile.matches && sky.dataset.light === "night"
      ? getComputedStyle(document.documentElement).getPropertyValue("--board-night-surface").trim()
      : defaultChromeColor;
    if (color && chromeTheme.content !== color) chromeTheme.content = color;
  }

  function clearVisitors() {
    for (const item of activeVisitors) {
      item.animation.cancel();
      item.node.remove();
    }
    activeVisitors.clear();
  }

  function refreshPhenomena(overrideRoll) {
    if (!phenomena) return null;
    const light = sky.dataset.light;
    const weather = sky.dataset.weather || "off";
    const bucket = phenomena.rareSkyBucket(light, weather);
    if (overrideRoll === undefined && bucket === lastRareBucket) {
      return sky.dataset.rareSky || null;
    }
    lastRareBucket = bucket;
    const roll = overrideRoll === undefined ? Math.random() : overrideRoll;
    const rare = phenomena.selectRareSky(light, weather, roll);
    if (rare) sky.dataset.rareSky = rare;
    else delete sky.dataset.rareSky;
    if (weather === "rain" || weather === "snow") clearVisitors();
    return rare;
  }

  const visitorConfigs = {
    plane: { width: 118, yBase: 0.08, ySpan: 0.055, driftMin: -12, driftSpan: 16, duration: 15500, opacity: 0.92 },
    birds: { width: 96, yBase: 0.09, ySpan: 0.06, driftMin: -10, driftSpan: 16, duration: 13500, opacity: 0.88 },
    balloon: { width: 48, yBase: 0.085, ySpan: 0.05, driftMin: -10, driftSpan: 14, duration: 22500, opacity: 0.92 },
  };

  function visitorMarkup(kind) {
    if (kind === "plane") {
      return `<svg viewBox="0 0 132 44" aria-hidden="true" focusable="false">
        <g fill="none" stroke="var(--sky-plane-trail)" stroke-linecap="round">
          <circle class="sky-plane-ring sky-plane-ring--far" cx="14" cy="23" r="3" stroke-width="1.5" opacity=".4"/>
          <circle class="sky-plane-ring" cx="29" cy="22" r="4" stroke-width="1.7" opacity=".58"/>
          <path d="M40 19 H54 M44 25 H58" stroke-width="1.8" opacity=".65"/>
        </g>
        <g class="sky-plane-bob">
          <path d="M72 20 L65 8 Q74 8 81 15 L84 19 Z" fill="#ffca07" stroke="var(--sky-plane-line)" stroke-width="2.2" stroke-linejoin="round"/>
          <path d="M70 22 C74 14 96 12 112 16 C119 18 121 24 116 28 C108 32 82 31 70 26 Z" fill="var(--sky-plane-body)" stroke="var(--sky-plane-line)" stroke-width="2.2" stroke-linejoin="round"/>
          <path d="M96 15.8 C103 15.5 110 17.5 112.5 20.8 C108 22 100 22 94.5 20.5 C93.5 18.5 94 16.2 96 15.8 Z" fill="var(--sky-plane-visor)"/>
          <path d="M99 18.2 Q103 16.5 106 18.5" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round"/>
          <path d="M88 22 C83 28 79 34 83 35 C90 34 98 29 101 23 Z" fill="#ffca07" stroke="var(--sky-plane-line)" stroke-width="2" stroke-linejoin="round"/>
          <path d="M89 21.5 L103 22 L96 29 L86 27 Z" fill="var(--sky-plane-body)" stroke="var(--sky-plane-line)" stroke-width="1.8" stroke-linejoin="round"/>
          <circle cx="118.5" cy="22.5" r="3" fill="#ffca07" stroke="var(--sky-plane-line)" stroke-width="1.8"/>
          <ellipse class="sky-plane-prop" cx="122.8" cy="22.5" rx="1.4" ry="7.2" fill="#ffffff" stroke="var(--sky-plane-line)" stroke-width="1"/>
          <circle class="sky-plane-beacon" cx="105" cy="18.2" r="2.2" fill="#fde047"/>
        </g>
      </svg>`;
    }
    if (kind === "balloon") {
      const glowId = `sky-balloon-glow-${++visitorSeq}`;
      return `<svg viewBox="0 0 58 66" aria-hidden="true" focusable="false">
        <defs>
          <radialGradient id="${glowId}" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#fde047" stop-opacity=".8"/>
            <stop offset="100%" stop-color="#fde047" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <g class="sky-balloon-sway">
          <circle class="sky-balloon-glow" cx="29" cy="27" r="24" fill="url(#${glowId})"/>
          <path d="M12 24 L4 20 L10 30 Z M46 24 L54 20 L48 30 Z" fill="#ffca07" stroke="var(--sky-balloon-line)" stroke-width="1.8" stroke-linejoin="round"/>
          <path d="M29 7 C16 7 10 16 11.5 26 C13 35 20 41 24 44 H34 C38 41 45 35 46.5 26 C48 16 42 7 29 7 Z" fill="var(--sky-balloon-body)" stroke="var(--sky-balloon-line)" stroke-width="2.2" stroke-linejoin="round"/>
          <path d="M18 22 L29 29 L40 22 L38 27 L29 33 L20 27 Z" fill="#ffca07"/>
          <path d="M29 12 Q30.5 16 34.5 17.5 Q30.5 19 29 23 Q27.5 19 23.5 17.5 Q27.5 16 29 12 Z" fill="var(--sky-balloon-star)"/>
          <path d="M25 44 L25.5 51 M33 44 L32.5 51" stroke="var(--sky-balloon-line)" stroke-width="1.6"/>
          <rect x="23" y="51" width="12" height="8" rx="3" fill="#ffca07" stroke="var(--sky-balloon-line)" stroke-width="2"/>
          <circle class="sky-balloon-beacon" cx="29" cy="55" r="2" fill="#ffffff"/>
        </g>
      </svg>`;
    }
    const miniHawk = (x, y, scale, wingMod, opacity) => `<g transform="translate(${x} ${y}) scale(${scale})" opacity="${opacity}">
      <g class="sky-bird-bob">
        <path class="sky-bird-wings${wingMod}" d="M12 14 C8 6 2 3 -4 6 C1 9 4 12 7 15 Z" fill="var(--sky-bird-fill)" stroke="var(--sky-bird-line)" stroke-width="1.6" stroke-linejoin="round"/>
        <path d="M0 15.5 L-7 14 L-4.5 16.8 L-7 19 L1 17.5 C6 19.2 14 18.5 19 15.8 C20.5 15 20.5 13.4 18.5 12.8 C14.5 11.8 6 12.6 0 15.5 Z" fill="var(--sky-bird-fill)" stroke="var(--sky-bird-line)" stroke-width="1.7" stroke-linejoin="round"/>
        <path d="M15 12.4 L10.5 9.5 L16.8 11.4 Z" fill="#ffca07"/>
        <path class="sky-bird-wings${wingMod}" d="M12.5 15.2 C8 8.5 1.5 6.5 -5 10 C0 12 4.5 15 8.5 17.2 Z" fill="var(--sky-bird-fill)" stroke="var(--sky-bird-line)" stroke-width="1.7" stroke-linejoin="round"/>
      </g>
    </g>`;
    return `<svg viewBox="0 0 108 50" aria-hidden="true" focusable="false">
      ${miniHawk(66, 9, 1.08, "", 0.92)}
      ${miniHawk(34, 23, 0.88, " sky-bird-wings--offset", 0.84)}
      ${miniHawk(12, 13, 0.7, " sky-bird-wings--far", 0.7)}
    </svg>`;
  }

  function spawnVisitor(forcedKind, forcedDirection) {
    if (!visitorsLayer || !phenomena || !mobile.matches || reduced.matches || document.hidden) return null;
    if (document.querySelector("dialog[open]") && !forcedKind) return null;
    if (activeVisitors.size >= 2 && !forcedKind) return null;
    const light = sky.dataset.light;
    const weather = sky.dataset.weather || "off";
    const isKnown = (value) =>
      typeof phenomena.isSkyVisitor === "function"
        ? phenomena.isSkyVisitor(value)
        : value === "plane" || value === "birds" || value === "balloon";
    const kind = forcedKind == null
      ? phenomena.selectSkyVisitor(light, weather, Math.random())
      : isKnown(forcedKind) ? forcedKind : null;
    if (!kind) return null;

    const config = visitorConfigs[kind];
    if (!config) return null;

    const direction = forcedDirection === -1 || forcedDirection === 1
      ? forcedDirection
      : (Math.random() < 0.5 ? 1 : -1);
    const width = Math.max(window.innerWidth || 390, 320);
    const height = Math.max(window.innerHeight || 740, 560);
    const startX = direction === 1 ? -config.width - 16 : width + 16;
    const endX = direction === 1 ? width + 24 : -config.width - 24;
    const startY = Math.round(height * (config.yBase + Math.random() * config.ySpan));
    const endY = startY + Math.round(config.driftMin + Math.random() * config.driftSpan);

    const node = document.createElement("div");
    node.className = `sky-visitor sky-visitor--${kind}`;
    node.dataset.visitor = kind;
    node.dataset.direction = String(direction);
    node.setAttribute("aria-hidden", "true");
    node.innerHTML = visitorMarkup(kind);
    visitorsLayer.append(node);

    const animation = node.animate([
      { transform: `translate3d(${startX}px, ${startY}px, 0)`, opacity: 0 },
      { transform: `translate3d(${Math.round(startX + (endX - startX) * 0.1)}px, ${Math.round(startY + (endY - startY) * 0.1)}px, 0)`, opacity: config.opacity, offset: 0.1 },
      { transform: `translate3d(${Math.round(startX + (endX - startX) * 0.9)}px, ${Math.round(startY + (endY - startY) * 0.9)}px, 0)`, opacity: config.opacity, offset: 0.9 },
      { transform: `translate3d(${endX}px, ${endY}px, 0)`, opacity: 0 },
    ], { duration: config.duration, easing: "linear", fill: "both" });
    animation.id = `sky-visitor-${kind}`;

    const entry = { node, animation };
    activeVisitors.add(entry);
    const cleanup = () => {
      activeVisitors.delete(entry);
      node.remove();
    };
    animation.finished.then(cleanup, cleanup);
    return node;
  }

  function updateLight() {
    const hour = new Date().getHours();
    const setting = sky.dataset.theme;
    sky.dataset.light = setting === "dark" ? "night" : setting === "light" ? "day"
      : hour < 5 || hour >= 19 ? "night"
      : hour < 9 ? "morning" : hour < 16 ? "day" : "evening";
    updateChromeColor();
    refreshPhenomena();
  }

  mobile.addEventListener("change", () => {
    updateChromeColor();
    if (!mobile.matches) clearVisitors();
  });
  reduced.addEventListener("change", () => {
    if (reduced.matches) clearVisitors();
  });
  updateLight();
  setInterval(() => { if (!document.hidden) updateLight(); }, 60000);
  setTimeout(() => { if (!document.hidden) spawnVisitor(); }, 8000);
  setInterval(() => { if (!document.hidden) spawnVisitor(); }, 18000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearVisitors();
    else updateLight();
  });

  let slot;
  function paint() {
    sky.dataset.skySlot = slot || "todo";
  }

  window.takaMobileSky = {
    updateLight,
    refreshPhenomena,
    spawnVisitor,
    clearVisitors,
    route(page) {
      const mapped = page === "dependencies" ? "tasks" : page === "create" ? "add" : page;
      if (["tasks", "add", "todo", "schedules", "notices"].includes(mapped)) {
        slot = mapped;
      } else if (!slot) {
        // Settings has no slot. Keep the prior sky instead of inventing a route.
        slot = "todo";
      }
      paint();
      if (!sky.hasAttribute("data-sky-ready")) {
        // Initial direct URLs and restored sessions must paint the final slot
        // rather than animate in from the default Todo position.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          sky.setAttribute("data-sky-ready", "");
        }));
      }
    },
  };
})();
