// Keep the native controls mounted so filtering never resets focus or selection.
function createTaskFilterBar(root, onChange) {
  const search = root.querySelector("input[type=search]");
  const selects = [...root.querySelectorAll("select")];
  const [assignee] = selects;
  const toggle = root.querySelector(".task-filter-bar__toggle");
  const countBadge = toggle.querySelector(".task-filter-bar__count");
  const active = root.querySelector(".task-filter-bar__active");
  const labels = active.querySelector("ul");
  active.querySelector("button").addEventListener("click", () => {
    search.value = "";
    selects.forEach((select) => { select.value = ""; });
    // The clear action removes itself; return focus to a stable control.
    search.focus({ preventScroll: true });
    onChange();
  });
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
      const selected = selects.filter((select) => select.value);
      const count = selected.length;
      const names = selected.map((select) => select.selectedOptions[0]?.text ?? "");
      if (labels.childElementCount !== count ||
          names.some((name, index) => labels.children[index]?.textContent !== name)) {
        labels.replaceChildren(...names.map((name) => {
          const chip = document.createElement("li");
          chip.textContent = name;
          return chip;
        }));
      }
      labels.hidden = !count;
      active.hidden = !count && !search.value.trim();
      countBadge.textContent = String(count);
      countBadge.hidden = count === 0;
      return { query: search.value.trim().toLowerCase(), agent: assignee.value };
    },
  };
}
