// Offer manual steps only for browsers whose menus we know. In-app webviews
// often identify as Chrome or Safari without exposing either browser's menu.
export function installMode(ua, hasPrompt) {
  if (!/Mobile/.test(ua) || /; wv\)|FBAN|FBAV|Instagram|Line\//i.test(ua))
    return null;
  if (hasPrompt) return "prompt";
  if (
    /iPhone/.test(ua) &&
    /Version\/.*Safari\//.test(ua) &&
    !/CriOS|FxiOS|EdgiOS/.test(ua)
  )
    return "safari";
  if (!/Android/.test(ua)) return null;
  if (/Firefox\//.test(ua)) return "firefox";
  if (/SamsungBrowser\//.test(ua)) return "samsung";
  if (
    /Chrome\/.*Mobile Safari\/[\d.]+$/.test(ua) &&
    !/Version\/|OPR\/|EdgA\//.test(ua)
  )
    return "chrome";
  return null;
}

const steps = {
  safari: [
    "Safari の共有ボタンをタップします。",
    "「ホーム画面に追加」を選び、「追加」をタップします。",
  ],
  chrome: [
    "Chrome のメニュー（︙）を開きます。",
    "「ホーム画面に追加」を選び、画面の指示に従います。",
  ],
  firefox: [
    "Firefox のメニュー（︙）を開きます。",
    "「インストール」または「ホーム画面に追加」を選びます。",
  ],
  samsung: [
    "ブラウザのメニュー（☰）から「ページを追加」を選びます。",
    "「ホーム画面」を選び、「追加」をタップします。",
  ],
};

function setup() {
  const key = "taka.install.dismissed";
  const standalone = matchMedia(
    "(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)",
  );
  const phone = matchMedia("(max-width: 800px)");
  const ua = navigator.userAgent;
  if (
    !window.isSecureContext ||
    navigator.standalone ||
    standalone.matches ||
    !/Mobile/.test(ua)
  )
    return;
  let dismissed;
  try {
    dismissed = !!sessionStorage.getItem(key);
  } catch {
    // If the dismissal cannot survive a reload, skip this optional invitation.
    dismissed = true;
  }

  let promptEvent;
  let checking = true;
  function update() {
    const show =
      !checking &&
      !dismissed &&
      phone.matches &&
      !standalone.matches &&
      installMode(ua, !!promptEvent);
    document.body.toggleAttribute("data-installable", !!show);
  }
  function dismiss() {
    dismissed = true;
    promptEvent = null;
    update();
    try {
      sessionStorage.setItem(key, "1");
    } catch {
      // Storage access can change while this tab is open.
    }
  }
  function guide(mode) {
    const dialog = document.createElement("dialog");
    dialog.className = "install-guide";
    dialog.setAttribute("aria-labelledby", "install-title");
    dialog.innerHTML = `<form method="dialog"><button class="dialog-dismiss" aria-label="閉じる">×</button></form>
      <img width="48" height="48" alt="">
      <h2 id="install-title">ホーム画面に追加</h2>
      <ol><li>${steps[mode][0]}</li><li>${steps[mode][1]}</li></ol>`;
    dialog.querySelector("img").src = document.querySelector('link[rel="apple-touch-icon"]').getAttribute("href");
    dialog.onclose = () => {
      dialog.remove();
      dismiss();
    };
    document.body.append(dialog);
    dialog.showModal();
  }
  async function install() {
    if (dismissed) return;
    const manual = installMode(ua, false);
    if (!promptEvent) return manual && guide(manual);
    const event = promptEvent;
    // A browser prompt is single-use. Suppress the chip even on cancellation.
    dismiss();
    try {
      await event.prompt();
      await event.userChoice;
    } catch {
      if (manual) guide(manual);
    }
  }
  window.addEventListener("beforeinstallprompt", (event) => {
    if (!phone.matches || !installMode(ua, true)) return;
    event.preventDefault();
    if (!dismissed) {
      promptEvent = event;
      update();
    }
  });
  if (dismissed) return;
  // A deferred prompt belongs to the previous manifest. Use the browser's
  // menu until it offers a new prompt for the saved character.
  document.addEventListener("taka-manifest-change", () => {
    promptEvent = null;
    update();
  });
  window.addEventListener("appinstalled", () => {
    document.querySelector(".install-guide")?.close();
    dismiss();
  });
  phone.addEventListener("change", update);
  standalone.addEventListener("change", update);

  // Task details recreate their own header whenever the history changes.
  customElements.define(
    "taka-install",
    class extends HTMLElement {
      connectedCallback() {
        this.innerHTML = `<button type="button"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>ホーム画面に追加</button>
        <button type="button" aria-label="ホーム画面への追加案内を閉じる">×</button>`;
        this.firstElementChild.onclick = install;
        this.lastElementChild.onclick = dismiss;
      }
    },
  );

  async function checkInstalled() {
    try {
      const apps = await navigator.getInstalledRelatedApps?.();
      if (apps?.some((app) => app.platform === "webapp")) dismiss();
    } catch {
      // Some browsers expose the API but deny it in private contexts.
    }
    checking = false;
    update();
  }
  checkInstalled();
}

if (typeof window !== "undefined") setup();
