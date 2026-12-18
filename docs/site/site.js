// Notification links retain their destination when a session has expired.
if (
  document.querySelector('a[href="/login"]') &&
  /^#(notifications|tasks\/[a-zA-Z0-9_-]+)$/.test(location.hash)
) {
  location.replace("/login" + location.hash);
}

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

for (const button of document.querySelectorAll("[data-open]")) {
  button.addEventListener("click", () => {
    button.closest("dialog")?.close();
    const box = document.getElementById(button.dataset.open);
    box.showModal();
    box.scrollTop = 0;
  });
}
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

const form = document.querySelector("#inquiry form");
const feedback = form.querySelector("[role=status]");
const message = form.elements.message;
form.addEventListener("input", () => {
  message.setCustomValidity("");
  feedback.textContent = "";
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!message.value.trim()) {
    message.setCustomValidity("お問い合わせ内容を入力してください。");
    message.reportValidity();
    return;
  }
  const draft =
    "【" + form.elements.subject.value + "】\n" + message.value.trim();
  try {
    await navigator.clipboard.writeText(draft);
    feedback.textContent = "下書きをコピーしました。送信はしていません。";
  } catch {
    const copy = document.createElement("textarea");
    copy.readOnly = true;
    copy.value = draft;
    copy.setAttribute("aria-label", "コピー用の下書き");
    feedback.replaceChildren("以下の下書きを手動でコピーしてください。", copy);
    copy.select();
  }
});
