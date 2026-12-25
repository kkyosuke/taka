// Handle OS Web Share Target payloads and expose a shared quick-intake helper.
(() => {
  const MAX_TITLE = 160;
  const MAX_TEXT = 4000;
  const MAX_URL = 2000;

  function cleanText(raw, limit) {
    if (typeof raw !== "string") return "";
    return raw
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .replace(/\r\n?/g, "\n")
      .trim()
      .slice(0, limit);
  }

  function sanitizeSharedUrl(raw) {
    const trimmed = cleanText(raw, MAX_URL);
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
      if (parsed.username || parsed.password) return "";
      return parsed.href;
    } catch {
      return "";
    }
  }

  function parseShareParams(search) {
    const params = search instanceof URLSearchParams ? search : new URLSearchParams(search || "");
    const rawTitle = cleanText(params.get("share_title") ?? "", MAX_TITLE);
    let rawText = cleanText(params.get("share_text") ?? "", MAX_TEXT);
    let url = sanitizeSharedUrl(params.get("share_url") ?? "");
    // Android Chrome often shares a page URL inside `text` when `url` is empty.
    if (!url && rawText) {
      const single = sanitizeSharedUrl(rawText);
      if (single) {
        url = single;
        rawText = "";
      } else {
        const match = rawText.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/);
        if (match) {
          const candidate = sanitizeSharedUrl(match[0]);
          if (candidate) url = candidate;
        }
      }
    }
    const text = rawText === url ? "" : rawText;
    if (!rawTitle && !text && !url) return null;
    return { title: rawTitle, text, url };
  }

  function deriveTitleFromUrl(url) {
    try {
      const parsed = new URL(url);
      const path = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname.slice(0, 48) : "";
      return cleanText(`${parsed.hostname}${path} を確認`, MAX_TITLE);
    } catch {
      return "共有されたリンクを確認";
    }
  }

  function buildShareTaskDraft(shared) {
    const firstLine = (shared.text || "").split("\n").map((l) => l.trim()).find(Boolean) || "";
    const title = shared.title
      ? shared.title.slice(0, MAX_TITLE)
      : firstLine
        ? firstLine.slice(0, 80)
        : shared.url
          ? deriveTitleFromUrl(shared.url)
          : "共有からの依頼";
    const bodyParts = [];
    if (shared.text) bodyParts.push(shared.text);
    if (shared.url && !shared.text.includes(shared.url)) bodyParts.push(shared.url);
    return {
      title,
      description: bodyParts.join("\n\n").slice(0, MAX_TEXT),
    };
  }

  function buildShareHayateDraft(shared) {
    const lines = [];
    if (shared.title) lines.push(shared.title);
    if (shared.text) lines.push(shared.text);
    if (shared.url && !shared.text.includes(shared.url)) lines.push(shared.url);
    return lines.join("\n").slice(0, MAX_TEXT);
  }

  async function openTaskDraft(draft) {
    if (typeof window === "undefined" || typeof window.takaSeedRequestDraft !== "function") {
      return false;
    }
    const normalized = {
      title: cleanText(draft?.title ?? "", MAX_TITLE),
      description: cleanText(draft?.description ?? "", MAX_TEXT),
    };
    await window.takaSeedRequestDraft(normalized);
    return true;
  }

  function openHayateDraft(text) {
    if (typeof window === "undefined" || typeof window.openHayate !== "function") return false;
    const cleaned = cleanText(text, MAX_TEXT);
    window.openHayate(null, { draft: cleaned, lockProject: false });
    return true;
  }

  function openShareTargetSheet(shared) {
    if (typeof document === "undefined") return;
    document.querySelector(".share-target-sheet")?.remove();
    const companion = window.takaCompanion?.current;
    const companionName = companion?.name || "ハヤテ";
    const dialog = document.createElement("dialog");
    dialog.className = "share-target-sheet";
    dialog.setAttribute("aria-labelledby", "share-target-heading");

    const handle = document.createElement("div");
    handle.className = "sheet-handle";
    handle.setAttribute("aria-hidden", "true");

    const header = document.createElement("header");
    const heading = document.createElement("h2");
    heading.id = "share-target-heading";
    heading.tabIndex = -1;
    heading.textContent = "共有内容を受け取りました";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "icon-button share-target-close";
    closeBtn.setAttribute("aria-label", "閉じる");
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    header.append(heading, closeBtn);

    const preview = document.createElement("div");
    preview.className = "share-target-preview";
    if (shared.title) {
      const strong = document.createElement("strong");
      strong.className = "share-target-title";
      strong.textContent = shared.title;
      preview.append(strong);
    }
    if (shared.text) {
      const p = document.createElement("p");
      p.className = "share-target-text";
      p.textContent = shared.text.length > 220 ? shared.text.slice(0, 220) + "…" : shared.text;
      preview.append(p);
    }
    if (shared.url) {
      const urlEl = document.createElement("p");
      urlEl.className = "share-target-url";
      urlEl.textContent = shared.url;
      preview.append(urlEl);
    }

    const note = document.createElement("p");
    note.className = "share-target-note";
    note.textContent = "選んだ画面に下書きを入れます。送信・登録するまで保存されません。";

    const actions = document.createElement("div");
    actions.className = "share-target-actions";

    const createBtn = document.createElement("button");
    createBtn.type = "button";
    createBtn.className = "share-target-primary";
    createBtn.textContent = "タスクを依頼する";

    const askBtn = document.createElement("button");
    askBtn.type = "button";
    askBtn.className = "share-target-secondary";
    askBtn.textContent = `${companionName}に相談する`;

    actions.append(createBtn, askBtn);
    dialog.append(handle, header, preview, note, actions);

    const close = () => {
      if (dialog.open) dialog.close();
    };
    closeBtn.onclick = close;
    createBtn.onclick = () => {
      close();
      void openTaskDraft(buildShareTaskDraft(shared));
    };
    askBtn.onclick = () => {
      close();
      openHayateDraft(buildShareHayateDraft(shared));
    };
    dialog.addEventListener("pointerdown", (event) => {
      if (event.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (
        event.clientX < r.left ||
        event.clientX > r.right ||
        event.clientY < r.top ||
        event.clientY > r.bottom
      ) {
        close();
      }
    });
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
    heading.focus({ preventScroll: true });
  }

  function consumeShareTarget() {
    if (typeof window === "undefined" || typeof document === "undefined") return null;
    if (!document.body?.hasAttribute("data-authenticated")) return null;
    const url = new URL(location.href);
    const hasParam =
      url.searchParams.has("share_title") ||
      url.searchParams.has("share_text") ||
      url.searchParams.has("share_url");
    if (!hasParam) return null;
    const shared = parseShareParams(url.searchParams);
    url.searchParams.delete("share_title");
    url.searchParams.delete("share_text");
    url.searchParams.delete("share_url");
    history.replaceState(history.state, "", url);
    if (!shared) return null;
    const open = () => openShareTargetSheet(shared);
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", open, { once: true });
    } else {
      queueMicrotask(open);
    }
    return shared;
  }

  const api = {
    sanitizeSharedUrl,
    parseShareParams,
    buildShareTaskDraft,
    buildShareHayateDraft,
    openTaskDraft,
    openHayateDraft,
    openShareTargetSheet,
    consumeShareTarget,
  };
  if (typeof window !== "undefined") {
    window.takaQuickIntake = api;
    consumeShareTarget();
  }
})();
