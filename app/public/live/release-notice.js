const pollInterval = 5 * 60_000;
const focusCooldown = 30_000;

export function parseRelease(value) {
  if (!value || !Number.isSafeInteger(value.sequence) || value.sequence <= 0 ||
      typeof value.revision !== "string" || !/^[a-f0-9]{16}$/.test(value.revision)) return null;
  return { sequence: value.sequence, revision: value.revision };
}

export function hasNewRelease(current, observed, minimum) {
  return observed.sequence >= minimum && observed.sequence > current.sequence &&
    observed.revision !== current.revision;
}

function install() {
  const stamp = document.querySelector('meta[name="taka-release"]')?.content;
  const [number, revision] = stamp?.split(":") ?? [];
  const current = parseRelease({ sequence: Number(number), revision });
  const profile = document.querySelector("#profile");
  const menu = document.querySelector("#settings-menu");
  const list = menu?.querySelector(".preferences-list");
  if (!current || !profile || !list || !document.body.hasAttribute("data-authenticated")) return;

  // Reuse the account dialog and its mobile layout; a dot takes no header space.
  const item = document.createElement("div");
  item.id = "taka-release-item";
  item.hidden = true;
  item.innerHTML = `
    <button type="button" class="release-menu-entry" aria-expanded="false" aria-controls="taka-release-notice">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <path d="M20 8a8 8 0 0 0-14-2L4 9m0-5v5h5m-5 7a8 8 0 0 0 14 2l2-3m0 5v-5h-5" />
      </svg>
      更新する
    </button>
    <section id="taka-release-notice" aria-label="バージョン更新" hidden>
      <p tabindex="-1">この画面を更新すると、未送信の入力が失われることがあります。</p>
      <div class="release-notice-actions">
        <button type="button" data-release-reload>この画面を更新</button>
        <a target="_blank" rel="noopener noreferrer">新しいタブで開く</a>
        <button type="button" data-release-defer>あとで</button>
      </div>
    </section>`;
  const entry = item.querySelector(".release-menu-entry");
  const panel = item.querySelector("#taka-release-notice");
  const open = panel.querySelector("a");
  const standalone = window.matchMedia("(display-mode: standalone)");
  const reload = panel.querySelector("[data-release-reload]");
  function updateDisplayMode() {
    // Match TAKA's manifest. Safari on iOS also exposes a standalone flag.
    const inApp = standalone.matches || navigator.standalone === true;
    if (inApp && document.activeElement === open) reload.focus();
    open.hidden = inApp;
    reload.textContent = inApp ? "アプリを更新" : "この画面を更新";
  }
  updateDisplayMode();
  standalone.addEventListener?.("change", updateDisplayMode);
  const status = document.createElement("p");
  status.className = "sr-only";
  status.id = "taka-release-status";
  status.setAttribute("role", "status");
  const describedBy = profile.getAttribute("aria-describedby");
  list.prepend(item);
  document.body.append(status);
  let latest, highest = current.sequence, postponed, timer, lastCheck = -Infinity, checking = false;

  function hide() {
    if (menu.open && item.contains(document.activeElement)) {
      list.querySelector(":scope > a, :scope > button")?.focus();
    }
    item.hidden = true;
    delete profile.dataset.releaseAvailable;
    if (describedBy) profile.setAttribute("aria-describedby", describedBy);
    else profile.removeAttribute("aria-describedby");
    collapse();
    status.textContent = "";
  }
  function collapse() {
    panel.hidden = true;
    entry.setAttribute("aria-expanded", "false");
  }
  // Normal settings actions close this dialog. Keep the update controls in it.
  item.addEventListener("click", event => event.stopPropagation());
  menu.addEventListener("close", collapse);
  entry.addEventListener("click", () => {
    if (!panel.hidden) return collapse();
    panel.hidden = false;
    entry.setAttribute("aria-expanded", "true");
    panel.querySelector("p").focus();
  });
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    collapse();
    entry.focus();
  });
  function openHere() {
    // Keep the route and leave the old app untouched when opening a new tab.
    open.href = location.href;
  }
  panel.querySelector("[data-release-defer]").addEventListener("click", () => {
    postponed = latest?.revision;
    hide();
  });
  reload.addEventListener("click", () => location.reload());
  open.addEventListener("click", openHere);
  window.addEventListener("hashchange", openHere);
  window.addEventListener("popstate", openHere);

  function schedule(ms) {
    clearTimeout(timer);
    if (!document.hidden && navigator.onLine) timer = setTimeout(check, ms);
  }
  async function check() {
    if (checking || document.hidden || !navigator.onLine) return;
    checking = true;
    lastCheck = Date.now();
    try {
      const response = await fetch("/api/release", {
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
        hide();
        return;
      }
      const observed = parseRelease(await response.json());
      if (!observed || !navigator.onLine || !hasNewRelease(current, observed, highest) ||
          observed.revision === postponed) {
        if (observed) highest = Math.max(highest, observed.sequence);
        hide();
        return;
      }
      highest = observed.sequence;
      const announce = item.hidden || latest?.revision !== observed.revision;
      latest = observed;
      openHere();
      item.hidden = false;
      profile.dataset.releaseAvailable = "";
      profile.setAttribute("aria-describedby", [describedBy, status.id].filter(Boolean).join(" "));
      if (announce) status.textContent = "新しいバージョンがあります。設定メニューの「更新する」から確認できます。";
    } catch {
      hide();
    } finally {
      checking = false;
      schedule(pollInterval);
    }
  }
  function wake() {
    if (document.hidden || !navigator.onLine) {
      clearTimeout(timer);
      return;
    }
    if (!checking) schedule(Math.max(0, focusCooldown - (Date.now() - lastCheck)));
  }
  window.addEventListener("focus", wake);
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  window.addEventListener("offline", () => {
    clearTimeout(timer);
    hide();
  });
  schedule(1500);
}

if (typeof document !== "undefined") install();
