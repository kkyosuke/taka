// Keep the native controls mounted so filtering never resets focus or selection.
function createTaskFilterBar(root, onChange) {
  const search = root.querySelector("input[type=search]");
  const assignee = root.querySelector("select");
  search.addEventListener("input", onChange);
  root.addEventListener("change", (event) => {
    if (event.target instanceof HTMLSelectElement) onChange();
  });
  return {
    read() {
      return { query: search.value.trim().toLowerCase(), agent: assignee.value };
    },
  };
}
