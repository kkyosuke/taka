(() => {
  const sky = document.querySelector("#mobile-sky");
  if (!sky) return;
  let slot;
  let addEditor;
  const mobile = matchMedia("(max-width: 800px)");
  function paint() {
    sky.dataset.skySlot = addEditor?.open ? "add" : slot || "todo";
  }

  window.takaMobileSky = {
    route(page) {
      const mapped = page === "dependencies" ? "tasks" : page;
      if (["tasks", "todo", "schedules", "notices"].includes(mapped)) {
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

  document.addEventListener("click", (event) => {
    if (!mobile.matches || !event.target.closest("#mobile-new-request")) return;
    // The request button owns the action. Only follow once its native dialog
    // is actually open; don't move on disabled clicks or navigate on close.
    const editor = document.querySelector("#request-editor[open]");
    if (!editor || editor === addEditor) return;
    addEditor = editor;
    paint();
    editor.addEventListener("close", () => {
      if (addEditor !== editor) return;
      addEditor = undefined;
      paint();
    }, { once: true });
  });
})();
