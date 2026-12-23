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
  const code = article.querySelector("code");
  const result = article.querySelector("[role=status]");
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
