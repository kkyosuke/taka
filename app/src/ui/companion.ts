import { catalog, type Companion } from "./companions.ts";

function showScene(container: HTMLElement, { scene }: Companion) {
  const style = container.style;
  style.setProperty("--landscape", `url("${scene.landscape}")`);
  style.setProperty("--landscape-preview", `url("${scene.landscape}#settings")`);
  style.setProperty("--landscape-still", `url("${scene.landscape}#still")`);
  style.setProperty("--landscape-preview-still", `url("${scene.landscape}#settings-still")`);
  style.setProperty("--world-accent", scene.accent);
  style.setProperty("--world-ink", scene.ink);
  style.setProperty("--world-daylight", scene.daylight ?? "");
  style.setProperty("--world-light", scene.nightLight ?? "none");
}

// Authenticated board presentation only. Application data and the brand stay
// independent of the character chosen for this browser.
function createCompanionUI() {
  const root = document.body;
  const { options, resolve, step } = catalog;
  const key = "taka.display.v1";
  let saved: string | undefined;
  try { saved = JSON.parse(localStorage.getItem(key) ?? "null")?.companion; }
  catch { /* An unavailable preference does not block loading the board. */ }
  let active = resolve(saved);
  let serial = 0;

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
    showScene(root, active);
    root.style.setProperty("--orb-background", active.orb.background);
    root.style.setProperty("--orb-horizon", `url("${active.orb.horizon}")`);
    root.style.setProperty("--orb-highlights", `url("${active.orb.highlights}")`);
    const greeting = document.querySelector("#todo-greeting-text");
    if (greeting) greeting.textContent = active.greeting;
    root.style.setProperty("--companion-front", `url("${active.front}")`);
    root.style.setProperty("--companion-profile", `url("${active.profile}")`);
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
  function choose(id: string) {
    const next = resolve(id);
    if (next === active) return;
    active = next;
    paint();
    document.dispatchEvent(new Event("taka-companion-change"));
  }
  paint();
  document.addEventListener("DOMContentLoaded", paint, { once: true });
  return Object.freeze({ get current() { return active; }, normalize: (id: string) => resolve(id).id, choose, clone, step, options, key, showScene });
}

Object.assign(window, { takaCompanion: createCompanionUI() });
