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

// The same picker serves the standalone chat and the board forms. The form
// control remains the source of truth for values, validation and submission.
let openBoardChoice;
let boardChoiceId = 0;
if (!window.__takaAgentIconErrorGuard) {
  window.__takaAgentIconErrorGuard = true;
  document.addEventListener("error", (event) => {
    if (event.target instanceof HTMLImageElement && event.target.classList.contains("agent-icon-img")) {
      event.target.remove();
    }
  }, true);
}

function renderStandaloneAgentIcon(target, meta) {
  const badge = document.createElement("i");
  badge.className = "agent";
  badge.style.background = meta.background;
  badge.setAttribute("aria-hidden", "true");
  if (meta.preset) badge.dataset.agentIcon = meta.preset;
  if (meta.svgInner) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "agent-icon-svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = meta.svgInner;
    badge.append(svg);
  } else {
    badge.textContent = meta.initial || "–";
  }
  if (typeof meta.imageUrl === "string" && meta.imageUrl.startsWith("/api/tasks/agents/")) {
    const img = document.createElement("img");
    img.className = "agent-icon-img";
    img.alt = "";
    img.src = meta.imageUrl;
    badge.dataset.agentCustom = "true";
    badge.append(img);
  }
  target.append(badge);
}

function mountProjectChoice(picker, { unsetName = "未設定", value = "", onChange, select, isAgent = false } = {}) {
  const trigger = picker.querySelector("[role=combobox]");
  const list = picker.querySelector("[role=listbox]");
  const label = trigger.querySelector(".ask-project-name");
  const badge = trigger.querySelector(".ask-project-icon");
  const unset = { id: "", name: unsetName };
  const multi = !!select?.multiple;
  if (multi) list.setAttribute("aria-multiselectable", "true");
  if (select && list.showPopover) list.popover = "manual";
  let items = [unset], active = 0, selected = 0;
  function setIcon(target, project) {
    target.replaceChildren();
    target.style.removeProperty("--ask-project-color");
    if (isAgent && project.id) {
      if (typeof liveBoard !== "undefined" && liveBoard?.assigneeAvatar) {
        const markup = liveBoard.assigneeAvatar(project.id);
        if (markup) {
          target.innerHTML = markup;
          if (project.id === "__owner__") liveBoard.attachOwnerProfileIcon?.(target.firstElementChild);
          else if (project.id === "__user__:" + liveBoard.currentUserId?.()) {
            liveBoard.attachOwnerProfileIcon?.(target.firstElementChild);
          }
          return;
        }
      } else if (project.agentIcon) {
        renderStandaloneAgentIcon(target, project.agentIcon);
        return;
      }
    }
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
  function makeIcon(item) {
    const mark = document.createElement("span");
    mark.className = "ask-project-icon";
    mark.setAttribute("aria-hidden", "true");
    setIcon(mark, item);
    return mark;
  }
  function close() {
    if (openBoardChoice?.picker === picker) openBoardChoice = null;
    if (list.popover && list.matches(":popover-open")) list.hidePopover();
    list.hidden = true;
    if (select) list.removeAttribute("aria-labelledby");
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
  }
  function point(index) {
    active = index;
    [...list.children].forEach((option, i) => option.classList.toggle("is-active", active === i));
    const option = list.children[active];
    if (!list.hidden && option) {
      trigger.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block:"nearest" });
    }
  }
  function display() {
    const item = items[selected] || unset;
    const count = select?.selectedOptions.length || 0;
    label.textContent = multi ? (count ? count + "件を選択" : "なし") : item.name;
    setIcon(badge, item);
    if (select) {
      trigger.disabled = select.disabled || !items.length;
      trigger.dataset.value = select.value;
      trigger.setAttribute("aria-required", String(select.required));
    }
    [...list.children].forEach((option,i) => option.setAttribute("aria-selected",
      String(multi ? select.options[i]?.selected : i === selected)));
  }
  function choose(i) {
    if (i < 0 || !items[i] || items[i].disabled || trigger.disabled) return;
    if (select) {
      if (multi) select.options[i].selected = !select.options[i].selected;
      else select.selectedIndex = i;
      select.dispatchEvent(new Event("input", { bubbles:true }));
      select.dispatchEvent(new Event("change", { bubbles:true }));
      selected = select.selectedIndex;
    } else {
      selected = i;
      onChange?.(items[i].id);
    }
    display();
    if (!multi) close();
    trigger.focus({ preventScroll:true });
  }
  function open() {
    if (!items.length || trigger.disabled) return;
    openBoardChoice?.close();
    const bounds = trigger.getBoundingClientRect();
    openBoardChoice = { picker, list, close, trigger, bounds };
    // Large parent and dependency lists need DOM nodes only while open.
    list.replaceChildren(...items.map((item,i) => {
      const option = document.createElement("div");
      option.id = list.id + "-" + i;
      option.setAttribute("role", "option");
      option.dataset.value = item.id;
      option.tabIndex = -1;
      if (item.disabled) option.setAttribute("aria-disabled","true");
      const mark = makeIcon(item);
      const text = document.createElement("span");
      text.className = "ask-project-name";
      text.textContent = item.name;
      option.append(mark, text);
      option.onclick = event => { event.preventDefault(); choose(i); };
      return option;
    }));
    display();
    list.hidden = false;
    if (select) list.setAttribute("aria-labelledby",trigger.id);
    if (list.popover) {
      const view = window.visualViewport;
      const top = view?.offsetTop || 0;
      const bottom = top + (view?.height || innerHeight);
      const width = Math.min(innerWidth - 24, Math.max(bounds.width,240));
      const above = bounds.top - top;
      const below = bottom - bounds.bottom;
      const upwards = below < Math.min(items.length * 44 + 20,240) && above > below;
      Object.assign(list.style, {
        width:width + "px", left:Math.max(12, Math.min(bounds.left,innerWidth - width - 12)) + "px",
        maxHeight:Math.min(300,Math.max(56,(upwards ? above : below) - 14)) + "px",
        top:upwards ? "auto" : (bounds.bottom + 5) + "px",
        bottom:upwards ? (innerHeight - bounds.top + 5) + "px" : "auto",
      });
      list.showPopover();
    }
    trigger.setAttribute("aria-expanded", "true");
    point(Math.max(0,selected));
  }
  trigger.onclick = () => list.hidden ? open() : close();
  trigger.onkeydown = event => {
    const { key } = event;
    if (key === "Tab") { close(); return; }
    if (key === "Escape" && !list.hidden) close();
    else if (key === "ArrowDown" || key === "ArrowUp") {
      if (list.hidden) open();
      else point(Math.min(items.length - 1, Math.max(0,active + (key === "ArrowDown" ? 1 : -1))));
    } else if (!list.hidden && (key === "Home" || key === "End")) point(key === "Home" ? 0 : items.length - 1);
    else if (!list.hidden && (key === "Enter" || key === " ")) choose(active);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  list.onpointerdown = event => { if (event.pointerType === "mouse") event.preventDefault(); };
  let initialized = false;
  function update(options, preferred = items[selected]?.id) {
    const nextItems = select ? options : [unset, ...(options ?? [])];
    const sameOptions = initialized && nextItems.length === items.length &&
      nextItems.every((item, i) => item.id === items[i].id && item.name === items[i].name &&
        item.disabled === items[i].disabled && item.color === items[i].color &&
        item.defaults?.icon === items[i].defaults?.icon &&
        item.iconKey === items[i].iconKey);
    if (select && sameOptions) {
      const nextSelected = select.selectedIndex;
      const nextDisabled = select.disabled || !items.length;
      if (list.hidden && !multi &&
          nextSelected === selected && trigger.disabled === nextDisabled &&
          trigger.dataset.value === select.value &&
          trigger.getAttribute("aria-required") === String(select.required)) {
        return;
      }
      // A background refresh of the same choices must not dismiss an open menu.
      if (list.hidden || !select.disabled) {
        selected = nextSelected;
        display();
        return;
      }
    }
    initialized = true;
    items = nextItems;
    selected = select ? select.selectedIndex : Math.max(0, items.findIndex(item => item.id === preferred));
    close();
    list.replaceChildren();
    display();
  }
  if (!select) update([], value);
  return { update, close, display, setValue: id => {
    selected = Math.max(0, items.findIndex(item => item.id === id));
    display();
    close();
  }, value() {
    const item = items[selected];
    return { id:item.id, name:item.name, makeIcon:() => makeIcon(item) };
  } };
}

// A document listener per menu would retain every closed editor.
for (const type of ["focusin","pointerdown","close","wheel","touchmove"]) {
  document.addEventListener(type, event => {
    const current = openBoardChoice;
    if (!current || current.picker.contains(event.target)) return;
    if (type === "close" && !event.target.contains(current.picker)) return;
    current.close();
  }, { capture:true, passive:true });
}
// A fixed popover loses its anchor on keyboard, momentum and scripted scrolls.
// Scrolls inside the options or unrelated board panels must not dismiss it.
document.addEventListener("scroll", event => {
  const current = openBoardChoice;
  if (!current || !event.target.contains(current.picker)) return;
  // A scroll that brought the button into view may be dispatched after open.
  const now = current.trigger.getBoundingClientRect();
  if (now.top !== current.bounds.top || now.left !== current.bounds.left) current.close();
}, { capture:true, passive:true });
window.addEventListener("resize", () => openBoardChoice?.close());
window.visualViewport?.addEventListener("resize", () => openBoardChoice?.close());
window.visualViewport?.addEventListener("scroll", () => openBoardChoice?.close());
window.addEventListener("hashchange", () => openBoardChoice?.close());

function mountBoardChoices(root, projects = (typeof liveBoard !== "undefined" ? liveBoard.overview()?.projects : null) ?? [], optionIcons = null) {
  const projectMap = new Map(projects.map(project => [project.id, project]));
  for (const select of root.querySelectorAll("select")) {
    if (select.refreshChoice) { select.refreshChoice(projectMap, optionIcons); continue; }
    const caption = select.labels?.[0];
    const copy = caption?.cloneNode(true);
    copy?.querySelectorAll("select,small").forEach(el => el.remove());
    const name = select.getAttribute("aria-label") || copy?.textContent.trim() || "選択";
    select.removeAttribute("aria-label");
    const key = select.name || select.dataset.filterDraft || select.id;
    const prefix = "choice-" + (++boardChoiceId);
    select.insertAdjacentHTML("afterend", projectChoiceMarkup(prefix));
    const picker = select.nextElementSibling;
    picker.classList.add("taka-select");
    const trigger = picker.querySelector("button");
    trigger.id = prefix;
    trigger.setAttribute("aria-label",name);
    trigger.removeAttribute("aria-labelledby");
    trigger.setAttribute("aria-describedby", prefix + "-project-value");
    picker.querySelector(".ask-project-prefix").textContent = name;
    if (caption) caption.htmlFor = prefix;
    const isProject = ["project","projectId","project-filter","rule-scope"].includes(key);
    const isAgent = !isProject && (/agent/i.test(key) || name.includes("担当"));
    if (!isProject) {
      const path = isAgent ?
        "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a8 6 0 0 1 16 0v2" :
        key === "priority" ? "M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0" :
        /frequency|day|monthDay|overlap/.test(key) ? "M4 6h16v15H4zM4 10h16M8 3v5M16 3v5M8 14h2M14 14h2" :
        "M4 6h2M10 6h10M4 12h2M10 12h10M4 18h2M10 18h10";
      picker.querySelector("template").content.querySelector("path").setAttribute("d", path);
    }
    const component = mountProjectChoice(picker, { select, isAgent });
    select.classList.add("taka-choice-source");
    let icons = projectMap;
    let agentIconMap = optionIcons;
    select.refreshChoice = (map = icons, nextAgentIcons = agentIconMap) => {
      icons = map;
      if (nextAgentIcons) agentIconMap = nextAgentIcons;
      component.update([...select.options].map(option => {
        const agentIcon = isAgent && agentIconMap && Object.hasOwn(agentIconMap, option.value)
          ? agentIconMap[option.value]
          : undefined;
        const iconKey = isAgent
          ? (typeof liveBoard !== "undefined" && liveBoard?.assigneeIconKey
              ? liveBoard.assigneeIconKey(option.value)
              : agentIcon
                ? `${agentIcon.preset ?? ""}:${agentIcon.imageUrl ?? ""}:${agentIcon.background}:${agentIcon.initial ?? ""}`
                : "")
          : "";
        return {
          ...(isProject && icons.get(option.value)),
          id: option.value,
          name: option.text,
          disabled: option.disabled,
          iconKey,
          agentIcon,
        };
      }));
    };
    select.addEventListener("change", () => {
      for (const field of root.querySelectorAll("select")) {
        if (field !== select || !field.multiple) field.syncChoice?.();
      }
    });
    select.syncChoice = () => component.setValue(select.value);
    select.addEventListener("invalid", event => {
      event.preventDefault();
      trigger.focus();
    });
    new MutationObserver(() => select.refreshChoice()).observe(select, {
      childList:true, subtree:true, attributes:true, attributeFilter:["disabled","selected","hidden"],
    });
    select.refreshChoice();
  }
}
