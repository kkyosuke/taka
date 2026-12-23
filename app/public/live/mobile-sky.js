(() => {
  const sky = document.querySelector("#mobile-sky");
  if (!sky) return;
  const chromeTheme = document.querySelector('meta[name="theme-color"]');
  const defaultChromeColor = chromeTheme?.content;
  const mobile = matchMedia("(max-width: 800px)");
  function updateChromeColor() {
    if (!chromeTheme) return;
    const color = mobile.matches && sky.dataset.light === "night"
      ? getComputedStyle(document.documentElement).getPropertyValue("--board-night-surface").trim()
      : defaultChromeColor;
    if (color && chromeTheme.content !== color) chromeTheme.content = color;
  }
  function updateLight() {
    const hour = new Date().getHours();
    const setting = sky.dataset.theme;
    sky.dataset.light = setting === "dark" ? "night" : setting === "light" ? "day"
      : hour < 5 || hour >= 19 ? "night"
      : hour < 9 ? "morning" : hour < 16 ? "day" : "evening";
    updateChromeColor();
  }
  mobile.addEventListener("change", updateChromeColor);
  updateLight();
  setInterval(() => { if (!document.hidden) updateLight(); }, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) updateLight(); });

  let slot;
  function paint() {
    sky.dataset.skySlot = slot || "todo";
  }

  window.takaMobileSky = {
    updateLight,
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
