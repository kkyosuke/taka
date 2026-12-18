(() => {
  const sky = document.querySelector("#mobile-sky");
  if (!sky) return;
  let slot;
  function paint() {
    sky.dataset.skySlot = slot || "todo";
  }

  window.takaMobileSky = {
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
