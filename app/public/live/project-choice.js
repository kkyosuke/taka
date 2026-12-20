function projectChoiceMarkup(prefix) {
  return `<div class="ask-project" data-project-choice>
        <span class="ask-project-prefix" id="${prefix}-project-label">プロジェクト</span>
        <button type="button" role="combobox" aria-haspopup="listbox" aria-controls="${prefix}-project-options" aria-expanded="false"
          aria-labelledby="${prefix}-project-label ${prefix}-project-value">
          <span class="ask-project-icon" aria-hidden="true"></span>
          <span class="ask-project-name" id="${prefix}-project-value">未設定</span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div id="${prefix}-project-options" role="listbox" aria-labelledby="${prefix}-project-label" hidden></div>
        <template><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h6l2 2h10v11H3z"/></svg></template>
      </div>`;
}

// A native option cannot show a project thumbnail consistently on Android.
function mountProjectChoice(picker, { unsetName = "未設定", value = "", onChange } = {}) {
  const dialog = picker.closest("dialog");
  const trigger = picker.querySelector("[role=combobox]");
  const list = picker.querySelector("[role=listbox]");
  const unset = { id: "", name: unsetName };
  let projects = [unset], selected = 0, active = 0;
  const label = trigger.querySelector(".ask-project-name");
  const badge = trigger.querySelector(".ask-project-icon");
  function setIcon(target, project) {
    target.replaceChildren();
    target.style.removeProperty("--ask-project-color");
    if (/^#[0-9a-f]{6}$/i.test(project.color ?? "")) target.style.setProperty("--ask-project-color", project.color);
    const folder = picker.querySelector("template").content.cloneNode(true);
    const url = project.defaults?.icon;
    if (typeof url !== "string" || !/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(url)) {
      target.append(folder);
      return;
    }
    const image = document.createElement("img");
    image.alt = "";
    image.addEventListener("error", () => image.replaceWith(folder), { once: true });
    image.src = url;
    target.append(image);
  }
  function close() {
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
  }
  function point(index, scroll = true) {
    active = Math.max(0, Math.min(projects.length - 1, index));
    [...list.children].forEach((option, i) => option.classList.toggle("is-active", active === i));
    const option = list.children[active];
    if (!list.hidden) {
      trigger.setAttribute("aria-activedescendant", option.id);
      if (scroll) option.scrollIntoView({ block: "nearest" });
    }
  }
  function open() {
    list.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    point(selected);
  }
  function choose(index, commit = false) {
    selected = index;
    const project = projects[selected];
    label.textContent = project.name;
    setIcon(badge, project);
    [...list.children].forEach((option, i) => option.setAttribute("aria-selected", String(i === selected)));
    close();
    if (commit) onChange?.(project.id);
  }
  function update(items, preferred = projects[selected].id) {
    projects = [unset, ...(items ?? [])];
    list.replaceChildren(...projects.map((project, i) => {
      const option = document.createElement("div");
      option.id = list.id + "-" + i;
      option.setAttribute("role", "option");
      option.tabIndex = -1;
      const icon = document.createElement("span");
      icon.className = "ask-project-icon";
      icon.setAttribute("aria-hidden", "true");
      setIcon(icon, project);
      const name = document.createElement("span");
      name.className = "ask-project-name";
      name.textContent = project.name;
      option.append(icon, name);
      option.onclick = () => { choose(i, true); trigger.focus({ preventScroll: true }); };
      return option;
    }));
    choose(Math.max(0, projects.findIndex(project => project.id === preferred)));
  }
  trigger.onclick = () => list.hidden ? open() : close();
  trigger.onkeydown = event => {
    const { key } = event;
    if (key === "Tab") { close(); return; }
    if (key === "Escape" && !list.hidden) close();
    else if (key === "ArrowDown" || key === "ArrowUp") {
      if (list.hidden) open();
      else point(active + (key === "ArrowDown" ? 1 : -1));
    } else if (!list.hidden && (key === "Home" || key === "End")) point(key === "Home" ? 0 : projects.length - 1);
    else if (!list.hidden && (key === "Enter" || key === " ")) choose(active, true);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  dialog.addEventListener("focusin", event => { if (!picker.contains(event.target)) close(); });
  dialog.addEventListener("pointerdown", event => {
    if (!picker.contains(event.target)) close();
    // Keep focus on the combobox while choosing an option; no text input or IME.
    else if (list.contains(event.target) && event.pointerType === "mouse") event.preventDefault();
  });
  update([], value);
  return { update, close, setValue: id => choose(Math.max(0, projects.findIndex(project => project.id === id))),
    value: () => ({ id: projects[selected].id, name: projects[selected].name }) };
}

