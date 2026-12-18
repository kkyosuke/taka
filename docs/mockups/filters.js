// Keep the native controls mounted so filtering never resets focus or selection.
function createTaskFilterBar(root, onChange) {
  const search = root.querySelector("input[type=search]");
  const selects = [...root.querySelectorAll("select")];
  const [assignee] = selects;
  const toggle = root.querySelector(".task-filter-bar__toggle");
  const countBadge = toggle.querySelector(".task-filter-bar__count");
  const setExpanded = (open) => toggle.setAttribute("aria-expanded", String(open));
  toggle.addEventListener("click", () => setExpanded(toggle.getAttribute("aria-expanded") !== "true"));
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !toggle.getClientRects().length ||
        toggle.getAttribute("aria-expanded") !== "true" ||
        !(event.target === toggle || selects.includes(event.target))) return;
    event.preventDefault();
    setExpanded(false);
    toggle.focus();
  });
  search.addEventListener("input", onChange);
  root.addEventListener("change", (event) => {
    if (event.target instanceof HTMLSelectElement) onChange();
  });
  return {
    read() {
      const count = selects.filter((select) => select.value).length;
      countBadge.textContent = String(count);
      countBadge.hidden = count === 0;
      return { query: search.value.trim().toLowerCase(), agent: assignee.value };
    },
  };
}
