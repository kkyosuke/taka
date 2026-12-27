// The desktop selects and shared search hold the applied query. The mobile
// dialog edits separate draft controls, committing all fields together.
function createTaskFilterBar(root, stages, getStage, setStage, onChange) {
  const search = root.querySelector("input[type=search]");
  const selects = [...root.querySelectorAll(".task-filter-bar__options select")];
  if (liveBoard) mountBoardChoices(root.querySelector(".task-filter-bar__options"), []);
  const [assignee] = selects;
  const toggle = root.querySelector(".task-filter-bar__toggle");
  const countBadge = toggle.querySelector(".task-filter-bar__count");
  const active = root.querySelector(".task-filter-bar__active");
  const labels = active.querySelector("ul");
  const sheet = root.querySelector("#task-filter-sheet");
  const stageDraft = sheet.querySelector('[data-filter-draft="stage"]');
  const drafts = ["agent", "project"]
    .map((name) => sheet.querySelector('[data-filter-draft="' + name + '"]'));
  // The standalone demo does not have the live project filter.
  if (!selects[1]) drafts[1].closest("label").hidden = true;
  stageDraft.add(new Option("すべてのステータス", ""));
  for (const [key, label] of stages) stageDraft.add(new Option(label, key));

  function syncDraftOptions() {
    selects.forEach((source, i) => {
      const destination = drafts[i];
      const options = Array.from(source.options, (option) => [option.value, option.text]);
      const signature = JSON.stringify(options);
      if (destination.dataset.options !== signature) {
        const value = destination.value;
        destination.replaceChildren(...options.map(([id, name]) => new Option(name, id)));
        destination.value = options.some(([id]) => id === value) ? value : "";
        destination.dataset.options = signature;
        if (sheet.open && liveBoard) {
          if (destination === drafts[1]) {
            const projects = liveBoard.overview()?.projects || [];
            destination.refreshChoice?.(new Map(projects.map(project => [project.id, project])));
          } else {
            destination.refreshChoice?.();
          }
        }
      }
      if (destination.disabled !== source.disabled) destination.disabled = source.disabled;
    });
  }
  toggle.addEventListener("click", () => {
    if (sheet.open) return;
    syncDraftOptions();
    selects.forEach((select, i) => { drafts[i].value = select.value; });
    stageDraft.value = getStage() === -1 ? "" : String(getStage());
    if (liveBoard) mountBoardChoices(sheet);
    sheet.showModal();
    toggle.setAttribute("aria-expanded", "true");
    sheet.querySelector("h2").focus({ preventScroll: true });
  });
  sheet.addEventListener("close", () => {
    if (sheet.open) return;
    toggle.setAttribute("aria-expanded", "false");
    if (toggle.getClientRects().length) toggle.focus({ preventScroll: true });
  });
  matchMedia("(max-width: 800px)").addEventListener("change", (event) => {
    if (!event.matches && sheet.open) sheet.close();
  });
  sheet.querySelector("[data-filter-reset]").onclick = () => {
    [...drafts, stageDraft].forEach((select) => { select.value = ""; select.syncChoice?.(); });
  };
  sheet.querySelector(".dialog-dismiss").onclick = sheet.querySelector("[data-filter-cancel]").onclick = () => sheet.close();
  sheet.querySelector("form").onsubmit = (event) => {
    event.preventDefault();
    selects.forEach((select, i) => { select.value = drafts[i].value; select.syncChoice?.(); });
    setStage(stageDraft.value);
    sheet.close();
    onChange();
  };
  active.querySelector("button").addEventListener("click", () => {
    search.value = "";
    selects.forEach((select) => { select.value = ""; select.syncChoice?.(); });
    setStage("");
    toggle.focus({ preventScroll: true });
    onChange();
  });
  search.addEventListener("input", onChange);
  selects.forEach((select) => select.addEventListener("change", onChange));

  return {
    close() { if (sheet.open) sheet.close(); },
    read() {
      if (sheet.open) syncDraftOptions();
      const applied = selects.flatMap((select, index) => select.value ? [{
        kind: index ? "プロジェクト" : "担当", name:select.selectedOptions[0].text,
        clear:() => { select.value = ""; select.syncChoice?.(); },
      }] : []);
      const stage = stages.find(([key]) => key === getStage());
      if (stage) applied.push({kind:"ステータス",name:stage[1],clear:() => setStage("")});
      const count = applied.length;
      const signature = JSON.stringify(applied);
      if (signature !== labels.dataset.applied) {
        labels.dataset.applied = signature;
        labels.replaceChildren(...applied.map(({kind,name,clear}) => {
          const item = document.createElement("li");
          const button = document.createElement("button");
          button.type = "button";
          button.setAttribute("aria-label",kind + "「" + name + "」を解除");
          const text = document.createElement("span");
          text.textContent = name;
          button.append(text);
          button.onclick = () => {
            clear();
            toggle.focus({preventScroll:true});
            onChange();
          };
          item.append(button);
          return item;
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
