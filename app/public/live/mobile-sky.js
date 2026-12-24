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

  function visitorMarkup(kind) {
    if (kind === "plane") {
      const gradId = `sky-contrail-${++visitorSeq}`;
      return `<svg viewBox="0 0 118 24" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="currentColor" stop-opacity="0"/>
            <stop offset="100%" stop-color="currentColor" stop-opacity=".58"/>
          </linearGradient>
        </defs>
        <path d="M2 12.5 H86" stroke="url(#${gradId})" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M26 15 H84" stroke="url(#${gradId})" stroke-width="1.2" stroke-linecap="round" opacity=".55"/>
        <path d="M86 12.5 L112 12.5 L106 10.6 L97 10.6 L91 4.5 L88.2 4.5 L92 10.8 L86 11 L82 8.2 L80.2 8.2 L82.6 12.5 L80.2 16.4 L82 16.4 L86 14 L92 14.2 L88.2 20 L91 20 L97 14.4 L106 14.4 Z" fill="currentColor"/>
        <circle class="sky-plane-beacon" cx="99" cy="12.5" r="1.8" fill="#fb7185"/>
      </svg>`;
    }
    return `<svg viewBox="0 0 72 36" aria-hidden="true" focusable="false">
      <g class="sky-bird-wings" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M40 12 Q45 6 50 11 Q55 6 60 12"/>
        <path d="M18 19 Q22.5 14 27 18.5 Q31.5 14 36 19"/>
      </g>
      <g class="sky-bird-wings sky-bird-wings--offset" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M28 28 Q32 23.5 36 27.5 Q40 23.5 44 28"/>
        <path d="M4 11 Q7.5 7 11 10.5 Q14.5 7 18 11" opacity=".82"/>
      </g>
    </svg>`;
  }

  function spawnVisitor(forcedKind, forcedDirection) {
    if (!visitorsLayer || !phenomena || !mobile.matches || reduced.matches || document.hidden) return null;
    if (document.querySelector("dialog[open]") && !forcedKind) return null;
    if (activeVisitors.size >= 2 && !forcedKind) return null;
    const light = sky.dataset.light;
    const weather = sky.dataset.weather || "off";
    const kind = forcedKind === "plane" || forcedKind === "birds"
      ? forcedKind
      : phenomena.selectSkyVisitor(light, weather, Math.random());
    if (!kind) return null;

    const direction = forcedDirection === -1 || forcedDirection === 1
      ? forcedDirection
      : (Math.random() < 0.5 ? 1 : -1);
    const width = Math.max(window.innerWidth || 390, 320);
    const height = Math.max(window.innerHeight || 740, 560);
    const isPlane = kind === "plane";
    const nodeWidth = isPlane ? 118 : 72;
    const startX = direction === 1 ? -nodeWidth - 16 : width + 16;
    const endX = direction === 1 ? width + 24 : -nodeWidth - 24;
    const startY = Math.round(height * (isPlane ? 0.09 + Math.random() * 0.07 : 0.11 + Math.random() * 0.08));
    const endY = startY + Math.round((isPlane ? -16 : -10) + Math.random() * 20);
    const duration = isPlane ? 16500 : 13500;

    const node = document.createElement("div");
    node.className = `sky-visitor sky-visitor--${kind}`;
    node.dataset.visitor = kind;
    node.dataset.direction = String(direction);
    node.setAttribute("aria-hidden", "true");
    node.innerHTML = visitorMarkup(kind);
    visitorsLayer.append(node);

    const animation = node.animate([
      { transform: `translate3d(${startX}px, ${startY}px, 0)`, opacity: 0 },
      { transform: `translate3d(${Math.round(startX + (endX - startX) * 0.1)}px, ${Math.round(startY + (endY - startY) * 0.1)}px, 0)`, opacity: isPlane ? 0.9 : 0.78, offset: 0.1 },
      { transform: `translate3d(${Math.round(startX + (endX - startX) * 0.9)}px, ${Math.round(startY + (endY - startY) * 0.9)}px, 0)`, opacity: isPlane ? 0.9 : 0.78, offset: 0.9 },
      { transform: `translate3d(${endX}px, ${endY}px, 0)`, opacity: 0 },
    ], { duration, easing: "linear", fill: "both" });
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
