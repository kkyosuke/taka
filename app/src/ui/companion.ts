import { catalog, landscapeFor, type Companion } from "./companions.ts";
import { reactTap } from "./companion-effects.ts";
import { homeChoice, homeCookie, homeScreen } from "./home-screen.ts";
import { resolvePlanId } from "../shared/plans.ts";

function showScene(container: HTMLElement, companion: Companion, choice?: string) {
  const { id, image } = landscapeFor(companion, choice);
  const style = container.style;
  container.dataset.landscape = id;
  style.setProperty("--landscape-preview", `url("${image}#settings")`);
  style.setProperty("--landscape-preview-still", `url("${image}#settings-still")`);
  style.setProperty("--world-accent", companion.accent);
  style.setProperty("--world-ink", companion.ink);
}

// Authenticated board presentation only. Application data and the brand stay
// independent of the character chosen for this browser.
function createCompanionUI() {
  const root = document.body;
  const { options, resolve, step } = catalog;
  const key = "taka.display.v1";
  let saved: { companion?: string; landscape?: string; homeIcon?: boolean } | null = null;
  try { saved = JSON.parse(localStorage.getItem(key) ?? "null"); }
  catch { /* An unavailable preference does not block loading the board. */ }
  const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!;
  // A newly installed web app can inherit cookies without browser storage.
  const installed = homeChoice(manifest.dataset.homeCompanion);
  const stored = saved ? homeChoice(saved.companion) : installed;
  let active = stored ?? catalog.fallback;
  let homeIcon = !!stored && (!saved || saved.homeIcon === true);
  let landscape = saved?.landscape;
  let serial = 0;

  function applyHomeIcon(enabled: boolean) {
    homeIcon = enabled;
    const choice = enabled ? active : undefined;
    const home = homeScreen(choice);
    root.style.setProperty("--launch-background", home.background);
    if (manifest.dataset.homeCompanion === choice?.id) return;
    // Store only the allowlisted ID. Private browsing can block cookies.
    try {
      document.cookie = `${homeCookie}=${choice?.id ?? ""}; Path=/; Max-Age=${enabled ? 31536000 : 0}; SameSite=Lax` +
        (location.protocol === "https:" ? "; Secure" : "");
    } catch { /* The current document still has the correct install links. */ }
    if (choice) manifest.dataset.homeCompanion = choice.id;
    else delete manifest.dataset.homeCompanion;
    document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')!.href = home.appleIcon;
    for (const link of document.querySelectorAll<HTMLLinkElement>("link[data-launch-size]"))
      link.href = home.launchPrefix + link.dataset.launchSize + ".png";
    if (manifest.getAttribute("href") !== home.manifest) {
      manifest.href = home.manifest;
      document.dispatchEvent(new Event("taka-manifest-change"));
    }
  }

  function clone(role = "front", id = active.id) {
    const entry = resolve(id);
    const special = role === "courier" && entry.courier
      ? document.querySelector<HTMLTemplateElement>("#" + entry.courier)?.content.querySelector("svg")
      : null;
    const template = document.querySelector<HTMLTemplateElement>(`#companion-artwork [data-companion-id="${entry.id}"]`)!;
    const svg = (special ?? template.content.firstElementChild!).cloneNode(true) as SVGSVGElement;
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.dataset.companionId = entry.id;
    if (role === "courier") {
      svg.classList.add("bird");
      if (!special) {
        for (const wing of svg.querySelectorAll(".hayate-flap, .hayate-wave")) wing.classList.add("flap");
        for (const feet of svg.querySelectorAll(".hayate-feet")) feet.classList.add("foot");
      }
    }
    // Duplicate symbols, clip paths and gradients must not resolve into
    // another visible bird when multiple views are painted together.
    const prefix = `companion-${++serial}-`;
    const ids = new Set<string>();
    for (const part of [svg, ...svg.querySelectorAll("[id]")]) {
      if (!part.id || ids.has(part.id)) continue;
      ids.add(part.id);
      part.id = prefix + part.id;
    }
    for (const part of [svg, ...svg.querySelectorAll("*")]) {
      for (const { name, value } of part.attributes) {
        if (name === "id") continue;
        let local = value.replace(/url\(#([^()]+)\)/g, (full, id) => ids.has(id) ? `url(#${prefix}${id})` : full);
        if (name.endsWith("href") && local.startsWith("#") && ids.has(local.slice(1))) local = "#" + prefix + local.slice(1);
        if (local !== value) part.setAttribute(name, local);
      }
    }
    return svg;
  }

  function paint() {
    root.dataset.companion = active.id;
    root.dataset.companionIdle = active.idle;
    showScene(root, active, landscape);
    root.style.setProperty("--orb-background", active.orb.background);
    root.style.setProperty("--orb-horizon", `url("${active.orb.horizon}")`);
    root.style.setProperty("--orb-highlights", `url("${active.orb.highlights}")`);
    const greeting = document.querySelector("#todo-greeting-text");
    if (greeting) greeting.textContent = active.greeting;
    root.style.setProperty("--companion-front", `url("${active.front}")`);
    for (const mount of document.querySelectorAll<HTMLElement>("[data-companion-art]")) {
      if (mount.firstElementChild?.getAttribute("data-companion-id") !== active.id)
        mount.replaceChildren(clone(mount.dataset.companionArt));
    }
    for (const image of document.querySelectorAll<HTMLElement>("[data-companion-image]")) {
      const path = image.dataset.companionImage === "profile" ? active.profile : active.front;
      if (image.getAttribute("src") !== path) image.setAttribute("src", path);
    }
    for (const node of document.querySelectorAll<HTMLElement>("[data-companion-label]")) {
      node.setAttribute("aria-label", node.dataset.companionLabel!.replace("{name}", active.name));
    }
    for (const node of document.querySelectorAll<HTMLElement>("[data-companion-title]")) {
      node.title = node.dataset.companionTitle!.replace("{name}", active.name);
    }
  }
  function choose(id: string, background: string) {
    const next = resolve(id);
    landscape = background;
    if (next === active) {
      showScene(root, active, landscape);
      return;
    }
    active = next;
    paint();
    document.dispatchEvent(new Event("taka-companion-change"));
  }
  applyHomeIcon(homeIcon);
  paint();
  document.addEventListener("DOMContentLoaded", paint, { once: true });
  return Object.freeze({
    get current() { return active; }, get homeIcon() { return homeIcon; },
    plan: () => resolvePlanId(root.dataset.plan),
    reactTap,
    normalize: (id: string) => resolve(id).id, choose, clone, step, options, key, showScene,
    homeScreen, applyHomeIcon,
  });
}

Object.assign(window, { takaCompanion: createCompanionUI() });
