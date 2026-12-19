// Authenticated board presentation only. Application data and the brand stay
// independent of the character chosen for this browser.
window.takaCompanion = (() => {
  const root = document.body;
  const shelf = document.querySelector("#companion-artwork");
  const defaultId = shelf.dataset.defaultCompanion;
  const entries = new Map(Array.from(shelf.querySelectorAll("template"), template => {
    const { companionId: id, name, front, profile, courier } = template.dataset;
    return [id, { public: Object.freeze({ id, name, front, profile }), courier, template }];
  }));
  const resolve = id => entries.get(id) ?? entries.get(defaultId);
  const options = Object.freeze(Array.from(entries.values(), entry => entry.public));
  function step(id, direction) {
    const index = options.indexOf(resolve(id).public);
    return options[(index + options.length + direction) % options.length];
  }
  const key = "taka.display.v1";
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key))?.companion; }
  catch { /* An unavailable preference does not block loading the board. */ }
  let active = resolve(saved);
  let serial = 0;

  function clone(role = "front", id = active.public.id) {
    const entry = resolve(id);
    const special = role === "courier" && entry.courier
      ? document.getElementById(entry.courier)?.content.querySelector("svg")
      : null;
    const svg = (special ?? entry.template.content.firstElementChild).cloneNode(true);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.dataset.companionId = entry.public.id;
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
    const ids = new Set();
    for (const part of [svg, ...svg.querySelectorAll("[id]")]) {
      if (!part.id || ids.has(part.id)) continue;
      ids.add(part.id);
      part.id = prefix + part.id;
    }
    for (const part of [svg, ...svg.querySelectorAll("*")]) {
      for (const { name, value } of [...part.attributes]) {
        if (name === "id") continue;
        let local = value.replace(/url\(#([^()]+)\)/g, (full, id) => ids.has(id) ? `url(#${prefix}${id})` : full);
        if (name.endsWith("href") && local.startsWith("#") && ids.has(local.slice(1))) local = "#" + prefix + local.slice(1);
        if (local !== value) part.setAttribute(name, local);
      }
    }
    return svg;
  }

  function paint() {
    root.dataset.companion = active.public.id;
    root.style.setProperty("--companion-front", `url("${active.public.front}")`);
    for (const mount of document.querySelectorAll("[data-companion-art]")) {
      if (mount.firstElementChild?.dataset.companionId !== active.public.id)
        mount.replaceChildren(clone(mount.dataset.companionArt));
    }
    for (const image of document.querySelectorAll("[data-companion-image]")) {
      const path = image.dataset.companionImage === "profile" ? active.public.profile : active.public.front;
      if (image.getAttribute("src") !== path) image.setAttribute("src", path);
    }
    for (const node of document.querySelectorAll("[data-companion-label]")) {
      node.setAttribute("aria-label", node.dataset.companionLabel.replace("{name}", active.public.name));
    }
    for (const node of document.querySelectorAll("[data-companion-title]")) {
      node.title = node.dataset.companionTitle.replace("{name}", active.public.name);
    }
  }
  function choose(id) {
    const next = resolve(id);
    if (next === active) return;
    active = next;
    paint();
    document.dispatchEvent(new Event("taka-companion-change"));
  }
  paint();
  document.addEventListener("DOMContentLoaded", paint, { once: true });
  return Object.freeze({ get current() { return active.public; }, normalize: id => resolve(id).public.id, choose, clone, step, options, key });
})();
