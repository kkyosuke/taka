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

const CHOICE_ICON_PATHS = {
  project: "M3 6h6l2 2h10v11H3z",
  agent: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a8 6 0 0 1 16 0v2",
  priority: "M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0",
  priorityUrgent: "M12 3L2.5 19.5h19L12 3ZM12 9v4.5M12 16.8h.01",
  priorityHigh: "M12 19V5M7 10l5-5 5 5",
  priorityLow: "M12 5v14M7 14l5 5 5-5",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41",
  moon: "M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z",
  sparkle: "M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3ZM5 19h14",
  meadow: "M3 18l5-7 4 5 3-4 6 6H3ZM16.5 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z",
  shore: "M2 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0M2 19c2-2 4-2 6 0s4 2 6 0 4-2 6 0M7 11a5 5 0 0 1 10 0",
  flowers: "M12 13.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM12 9.5c-1.8-2.2-1.8-5 0-5s1.8 2.8 0 5ZM14 11.5c2.2-1.8 5-1.8 5 0s-2.8 1.8-5 0ZM10 11.5c-2.2-1.8-5-1.8-5 0s2.8 1.8 5 0ZM12 13.5v7.5M12 18c-2 0-3.5-1-4-2.5",
  partlyCloudy: "M12 3v2M5.6 5.6l1.4 1.4M18.4 5.6L17 7M8.5 11.5a3.5 3.5 0 0 1 6.6-1.6M7 19h10a3.5 3.5 0 0 0 .6-6.9A4.8 4.8 0 0 0 8 11.5a3.8 3.8 0 0 0-1 7.5Z",
  cloud: "M7 18h10a4 4 0 0 0 .7-7.9A5.5 5.5 0 0 0 7 9.5 4.3 4.3 0 0 0 7 18Z",
  rain: "M7 15h10a3.5 3.5 0 0 0 .6-6.9A5 5 0 0 0 7.7 7.5 3.8 3.8 0 0 0 7 15ZM8.5 18l-1 3M12.5 18l-1 3M16.5 18l-1 3",
  snow: "M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.5 5l2.5 2 2.5-2M9.5 19l2.5-2 2.5 2",
  mapPin: "M12 21s-6-5.6-6-10a6 6 0 1 1 12 0c0 4.4-6 10-6 10ZM12 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  handRight: "M18 11V6a1.5 1.5 0 0 0-3 0v4M15 10V5a1.5 1.5 0 0 0-3 0v5M12 10V6a1.5 1.5 0 0 0-3 0v7l-2.2-2.2a1.6 1.6 0 0 0-2.3 2.2l4.7 5.5A5 5 0 0 0 13 20h2a5 5 0 0 0 5-5v-4a1.5 1.5 0 0 0-2 0Z",
  handLeft: "M6 11V6a1.5 1.5 0 0 1 3 0v4M9 10V5a1.5 1.5 0 0 1 3 0v5M12 10V6a1.5 1.5 0 0 1 3 0v7l2.2-2.2a1.6 1.6 0 0 1 2.3 2.2l-4.7 5.5A5 5 0 0 1 11 20H9a5 5 0 0 1-5-5v-4a1.5 1.5 0 0 1 2 0Z",
  phoneShake: "M9 5h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM4 9c-.8 1.8-.8 4.2 0 6M20 9c.8 1.8.8 4.2 0 6",
  phoneOff: "M8 4h8a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 3l18 18",
  undo: "M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
  shield: "M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3Z",
  shieldCheck: "M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3ZM9.5 12l2 2 3.5-4",
  eye: "M2 12s3.8-6 10-6 10 6 10 6-3.8 6-10 6-10-6-10-6ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  edit: "M4 20l4-1L20 7l-3-3L5 16ZM14 7l3 3",
  infinity: "M7.5 15.5a3.5 3.5 0 1 1 0-7c2.4 0 4.5 7 9 7a3.5 3.5 0 1 0 0-7c-4.5 0-6.6 7-9 7Z",
  usersCount: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 8v6M17 11h6",
  calendar: "M4 6h16v15H4zM4 10h16M8 3v5M16 3v5M8 14h2M14 14h2",
  repeat: "M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3",
  playCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM10 8.5l6 3.5-6 3.5v-7Z",
  pauseCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM10 9v6M14 9v6",
  parallel: "M4 8h15m-3-3 3 3-3 3M4 16h15m-3-3 3 3-3 3",
  serial: "M4 12h6m-2-3 3 3-3 3M14 12a4 4 0 1 0 8 0 4 4 0 0 0-8 0ZM18 10v2l1.5 1",
  link: "M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1",
  filter: "M4 5h16l-6 7v6l-4 2v-8L4 5Z",
  circle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z",
  questionCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9.5a2.5 2.5 0 0 1 4.7 1.2c0 1.6-2.2 2-2.2 3.3M12 17h.01",
  checkCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8.5 12.5l2.5 2.5 4.8-5.2",
  cancelCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9 9l6 6M15 9l-6 6",
  parentTask: "M5 4h14v4H5zM9 16h10v4H9zM9 8v10",
  sendTask: "M22 2L11 13M22 2l-7 20-4-9-9-4 20-7Z",
  routing: "M3 12h5a4 4 0 0 0 4-4V5h8m-3-3 3 3-3 3M8 12a4 4 0 0 1 4 4v3h8m-3-3 3 3-3 3",
  duplicate: "M8 6h12v12H8zM4 10v10h10",
  chat: "M4 13a8 8 0 1 1 4 5L3 20l1-5Z",
  barChart: "M4 20h16M7 16v-5M12 16V7M17 16v-8",
  search: "M21 21l-4.3-4.3M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16Z",
  plusCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 8v8M8 12h8",
  lock: "M6 11h12v9H6zM8 11V8a4 4 0 1 1 8 0v3",
  mail: "M3 5h18v14H3zM3 6l9 7 9-7",
  wrench: "M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.2 2.2-2.2-2.2 1.4-3Z",
  bell: "M4 17h16l-2-3V9a6 6 0 1 0-12 0v5ZM10 20a2.3 2.3 0 0 0 4 0",
  list: "M4 6h2M10 6h10M4 12h2M10 12h10M4 18h2M10 18h10",
};

function resolveChoiceKind(key, name, hasMemberRole = false) {
  if (["project", "projectId", "project-filter", "rule-scope"].includes(key)) return "project";
  if (/agent/i.test(key) || (name && name.includes("担当"))) return "agent";
  if (key === "priority") return "priority";
  if (key === "landscape") return "landscape";
  if (key === "theme") return "theme";
  if (key === "sky") return "sky";
  if (key === "region") return "region";
  if (key === "handedness") return "handedness";
  if (key === "shakeAction") return "shakeAction";
  if (key === "role" || hasMemberRole || (name && name.includes("権限"))) return "role";
  if (key === "expiresInDays") return "expiresInDays";
  if (key === "maxUses") return "maxUses";
  if (key === "stage") return "stage";
  if (key === "parentId") return "parentId";
  if (key === "intake") return "intake";
  if (key === "duplicate-target") return "duplicate";
  if (key === "enabled") return "enabled";
  if (key === "frequency") return "frequency";
  if (key === "day" || key === "monthDay") return "calendar";
  if (key === "stepDay") return "stepDay";
  if (key === "overlap") return "overlap";
  if (key === "deps") return "deps";
  if (key === "intent" || (name && name.includes("目的"))) return "intent";
  if (key === "method") return "method";
  if (key === "tagMode") return "tagMode";
  if (key === "kind") return "kind";
  return "default";
}

function resolveBoardChoiceIcon(kind, value = "") {
  const v = String(value ?? "");
  switch (kind) {
    case "project": return CHOICE_ICON_PATHS.project;
    case "agent": return CHOICE_ICON_PATHS.agent;
    case "priority":
      if (v === "urgent") return CHOICE_ICON_PATHS.priorityUrgent;
      if (v === "high") return CHOICE_ICON_PATHS.priorityHigh;
      if (v === "low") return CHOICE_ICON_PATHS.priorityLow;
      return CHOICE_ICON_PATHS.priority;
    case "landscape":
      if (v === "auto") return CHOICE_ICON_PATHS.sparkle;
      if (v === "shore") return CHOICE_ICON_PATHS.shore;
      if (v === "flowers") return CHOICE_ICON_PATHS.flowers;
      return CHOICE_ICON_PATHS.meadow;
    case "theme":
      if (v === "light") return CHOICE_ICON_PATHS.sun;
      if (v === "dark") return CHOICE_ICON_PATHS.moon;
      return CHOICE_ICON_PATHS.clock;
    case "sky":
      if (v === "off") return CHOICE_ICON_PATHS.clock;
      if (v === "clear") return CHOICE_ICON_PATHS.sun;
      if (v === "cloud") return CHOICE_ICON_PATHS.cloud;
      if (v === "rain") return CHOICE_ICON_PATHS.rain;
      if (v === "snow") return CHOICE_ICON_PATHS.snow;
      return CHOICE_ICON_PATHS.partlyCloudy;
    case "region":
      return CHOICE_ICON_PATHS.mapPin;
    case "handedness":
      return v === "left" ? CHOICE_ICON_PATHS.handLeft : CHOICE_ICON_PATHS.handRight;
    case "shakeAction":
      if (v === "off") return CHOICE_ICON_PATHS.phoneOff;
      if (v === "undo") return CHOICE_ICON_PATHS.undo;
      if (v === "hayate") return CHOICE_ICON_PATHS.sparkle;
      return CHOICE_ICON_PATHS.phoneShake;
    case "role":
      if (v === "viewer" || v === "閲覧者") return CHOICE_ICON_PATHS.eye;
      if (v === "editor" || v === "編集者") return CHOICE_ICON_PATHS.edit;
      if (v === "admin" || v === "管理者" || v === "owner") return CHOICE_ICON_PATHS.shieldCheck;
      return CHOICE_ICON_PATHS.shield;
    case "expiresInDays":
      return CHOICE_ICON_PATHS.clock;
    case "maxUses":
      return v === "" ? CHOICE_ICON_PATHS.infinity : CHOICE_ICON_PATHS.usersCount;
    case "stage":
      if (v === "0") return CHOICE_ICON_PATHS.circle;
      if (v === "1") return CHOICE_ICON_PATHS.playCircle;
      if (v === "2") return CHOICE_ICON_PATHS.questionCircle;
      if (v === "ai-resume") return CHOICE_ICON_PATHS.clock;
      if (v === "3") return CHOICE_ICON_PATHS.checkCircle;
      if (v === "4") return CHOICE_ICON_PATHS.cancelCircle;
      return CHOICE_ICON_PATHS.filter;
    case "parentId":
      return CHOICE_ICON_PATHS.parentTask;
    case "intake":
      return v === "true" ? CHOICE_ICON_PATHS.routing : CHOICE_ICON_PATHS.sendTask;
    case "duplicate":
      return CHOICE_ICON_PATHS.duplicate;
    case "enabled":
      return v === "no" ? CHOICE_ICON_PATHS.pauseCircle : CHOICE_ICON_PATHS.playCircle;
    case "frequency":
      return CHOICE_ICON_PATHS.repeat;
    case "calendar":
      return CHOICE_ICON_PATHS.calendar;
    case "stepDay":
      return v === "" ? CHOICE_ICON_PATHS.playCircle : CHOICE_ICON_PATHS.clock;
    case "overlap":
      return v === "serial" ? CHOICE_ICON_PATHS.serial : CHOICE_ICON_PATHS.parallel;
    case "deps":
      return CHOICE_ICON_PATHS.link;
    case "intent":
      if (v === "greeting") return CHOICE_ICON_PATHS.chat;
      if (v === "help") return CHOICE_ICON_PATHS.questionCircle;
      if (v === "summary") return CHOICE_ICON_PATHS.barChart;
      if (v === "search") return CHOICE_ICON_PATHS.search;
      if (v === "create") return CHOICE_ICON_PATHS.plusCircle;
      if (v === "ask") return CHOICE_ICON_PATHS.sparkle;
      return CHOICE_ICON_PATHS.chat;
    case "method":
      return v === "email" ? CHOICE_ICON_PATHS.mail : CHOICE_ICON_PATHS.lock;
    case "tagMode":
      if (v === "add") return CHOICE_ICON_PATHS.plusCircle;
      if (v === "remove") return CHOICE_ICON_PATHS.cancelCircle;
      return CHOICE_ICON_PATHS.edit;
    case "kind":
      if (v === "メンテナンス") return CHOICE_ICON_PATHS.wrench;
      if (v === "新機能") return CHOICE_ICON_PATHS.sparkle;
      return CHOICE_ICON_PATHS.bell;
    default:
      return CHOICE_ICON_PATHS.list;
  }
}

if (typeof window !== "undefined") {
  window.takaChoiceIcons = {
    CHOICE_ICON_PATHS,
    resolveChoiceKind,
    resolveBoardChoiceIcon,
  };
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
    if (project.iconPath) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", project.iconPath);
      svg.append(path);
      target.append(svg);
      return;
    }
    if (/^#[0-9a-f]{6}$/i.test(project.color ?? "")) target.style.setProperty("--ask-project-color", project.color);
    const folder = picker.querySelector("template").content.cloneNode(true);
    if (select?.name === "stepAgent" && !project.id)
      folder.querySelector("path").setAttribute("d", "M8 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5 8v5a4 4 0 0 0 4 4h12m-5-5 5 5-5 5");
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
      if (select.name === "stepAgent") trigger.title = item.name;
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
      pendingId = null;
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
  let initialized = false, pendingId = null;
  function update(options, preferred = pendingId ?? items[selected]?.id) {
    const nextItems = select ? options : [unset, ...(options ?? [])];
    const sameOptions = initialized && nextItems.length === items.length &&
      nextItems.every((item, i) => item.id === items[i].id && item.name === items[i].name &&
        item.disabled === items[i].disabled && item.color === items[i].color &&
        item.defaults?.icon === items[i].defaults?.icon &&
        item.iconKey === items[i].iconKey &&
        item.iconPath === items[i].iconPath);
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
    if (select) {
      selected = select.selectedIndex;
    } else {
      const matched = items.findIndex(item => item.id === preferred);
      if (pendingId !== null && matched >= 0) pendingId = null;
      selected = Math.max(0, matched);
    }
    close();
    list.replaceChildren();
    display();
  }
  if (!select) update([], value);
  return { update, close, display, setValue: id => {
    const index = items.findIndex(item => item.id === id);
    if (index >= 0) {
      pendingId = null;
      selected = index;
    } else {
      pendingId = id || null;
      selected = 0;
    }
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
    const choiceKind = resolveChoiceKind(key, name, select.hasAttribute("data-member-role"));
    const isProject = choiceKind === "project";
    const isAgent = choiceKind === "agent";
    if (!isProject) {
      const path = resolveBoardChoiceIcon(choiceKind, "");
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
        const iconPath = !isProject && !isAgent
          ? resolveBoardChoiceIcon(choiceKind, option.value)
          : "";
        return {
          ...(isProject && icons.get(option.value)),
          id: option.value,
          name: option.text,
          disabled: option.disabled,
          iconKey,
          iconPath,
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
