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
  const headerActions = document.querySelector(".header-actions");
  if (!current || !headerActions || !document.body.hasAttribute("data-authenticated")) return;

  const launcher = document.createElement("button");
  launcher.type = "button";
  launcher.id = "taka-release-launcher";
  launcher.hidden = true;
  launcher.textContent = "更新";
  launcher.setAttribute("aria-label", "新しいバージョンがあります");
  launcher.setAttribute("aria-expanded", "false");
  launcher.setAttribute("aria-controls", "taka-release-notice");
  const panel = document.createElement("aside");
  panel.id = "taka-release-notice";
  panel.setAttribute("aria-label", "バージョン更新");
  panel.hidden = true;
  panel.innerHTML = `
    <div>
      <strong>新しいバージョンがあります</strong>
      <p>このページの入力はそのまま残せます。</p>
    </div>
    <div class="release-notice-actions">
      <button type="button">あとで</button>
      <a target="_blank" rel="noopener noreferrer">新しいタブで開く</a>
    </div>`;
  const status = document.createElement("p");
  status.className = "sr-only";
  status.setAttribute("role", "status");
  headerActions.prepend(launcher, panel);
  document.body.append(status);
  const open = panel.querySelector("a");
  let latest, highest = current.sequence, postponed, timer, lastCheck = -Infinity, checking = false;

  function hide() {
    launcher.hidden = true;
    collapse();
    status.textContent = "";
  }
  function collapse() {
    panel.hidden = true;
    launcher.setAttribute("aria-expanded", "false");
  }
  launcher.addEventListener("click", () => {
    if (!panel.hidden) return collapse();
    panel.hidden = false;
    launcher.setAttribute("aria-expanded", "true");
  });
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    collapse();
    launcher.focus();
  });
  function openHere() {
    // Preserve the route, but never navigate or reload this tab: drafts can
    // live outside the active view (e.g. Todo replies and the creation modes).
    open.href = location.href;
  }
  function defer() {
    postponed = latest?.revision;
    hide();
  }
  panel.querySelector("button").addEventListener("click", defer);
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
      const announce = launcher.hidden || latest?.revision !== observed.revision;
      latest = observed;
      openHere();
      launcher.hidden = false;
      if (announce) status.textContent = "新しいバージョンがあります。ヘッダーの更新ボタンから確認できます。";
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
