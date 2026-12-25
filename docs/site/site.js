// Legacy board and notification links on "/" forward to "/app" (or "/login" when logged out).
function forwardLegacyBoardHash() {
  const target = document.querySelector('a[href="/app"]')
    ? "/app"
    : document.querySelector('a[href="/login"]')
      ? "/login"
      : "";
  if (
    target &&
    /^#(todo|tasks(?:\/[a-zA-Z0-9_-]+)?|schedules(?:\/plan\/[a-zA-Z0-9_-]+)?|notices(?:\/[a-zA-Z0-9_-]+)?|notifications|agents|integrations|instructions|account|plan|support|create|projects|display|mcp\/[a-zA-Z0-9_-]+)$/.test(
      location.hash,
    )
  ) {
    location.replace(target + location.hash);
  }
}
forwardLegacyBoardHash();
window.addEventListener("hashchange", forwardLegacyBoardHash);

const menu = document.querySelector(".hamburger");
const nav = document.querySelector("#nav");
function setMenu(open) {
  menu.setAttribute("aria-expanded", String(open));
  menu.setAttribute("aria-label", open ? "メニューを閉じる" : "メニューを開く");
  nav.classList.toggle("open", open);
}
document.addEventListener("click", (event) => {
  setMenu(menu.contains(event.target) && !nav.classList.contains("open"));
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && nav.classList.contains("open")) {
    setMenu(false);
    menu.focus();
  }
});

// Accessible tablist switcher for demo videos and AI setup clients.
const tabControllers = new Map();
for (const tablist of document.querySelectorAll("[data-tabs]")) {
  const group = tablist.dataset.tabs;
  const tabs = [...tablist.querySelectorAll('[role="tab"][data-tab]')];
  const panels = [
    ...document.querySelectorAll(`[data-tab-panel^="${group}:"]`),
  ];

  const selectTab = (key, moveFocus = false) => {
    for (const tab of tabs) {
      const active = tab.dataset.tab === key;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && moveFocus) tab.focus();
    }
    for (const panel of panels) {
      const active = panel.dataset.tabPanel === `${group}:${key}`;
      if (!active) {
        for (const video of panel.querySelectorAll("video")) {
          if (!video.paused) video.pause();
        }
      }
      panel.hidden = !active;
    }
  };

  for (const tab of tabs) {
    tab.addEventListener("click", () => selectTab(tab.dataset.tab));
    tab.addEventListener("keydown", (event) => {
      const index = tabs.indexOf(tab);
      let next = -1;
      if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft")
        next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      if (next >= 0) {
        event.preventDefault();
        selectTab(tabs[next].dataset.tab, true);
      }
    });
  }
  tabControllers.set(group, selectTab);
}

// Navigating to #mcp selects the API-key MCP tab automatically so its guide is visible.
function syncHashTabs() {
  if (location.hash === "#mcp") {
    tabControllers.get("client")?.("apikey");
  }
}
syncHashTabs();
window.addEventListener("hashchange", syncHashTabs);

const frame = document.querySelector("#preview iframe");
const preview = document.querySelector("#preview");
for (const button of document.querySelectorAll("[data-preview]")) {
  button.addEventListener("click", () => {
    const section = button.dataset.preview;
    frame.src = frame.dataset.src + (section ? "#" + section : "");
    preview.showModal();
  });
}
preview.addEventListener("close", () => frame.removeAttribute("src"));

for (const box of document.querySelectorAll("dialog")) {
  box
    .querySelector("[data-close]")
    .addEventListener("click", () => box.close());
  box.addEventListener("click", (event) => {
    if (event.target !== box) return;
    const rect = box.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      box.close();
  });
}

for (const button of document.querySelectorAll("[data-copy]")) {
  const article = button.closest("article");
  const code =
    button.closest(".plugin-code, .prompt-box")?.querySelector("code") ??
    article?.querySelector(".plugin-code code, .prompt-copy code, code");
  const result = article?.querySelector("[role=status]");
  if (!code || !result) continue;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      result.textContent = "コピーしました。";
    } catch {
      window.getSelection()?.selectAllChildren(code);
      result.textContent = "上の内容を手動でコピーしてください。";
    }
  });
}
