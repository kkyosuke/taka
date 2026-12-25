// Show a thumb-zone quick-create chip when the user pastes or returns with a
// newly copied URL/text, without auto-submitting or prompting for permissions.
(() => {
  const MIN_LEN = 3;
  const MAX_LEN = 4000;
  const STORAGE_KEY = "taka.clipboard.dismissed.v1";

  const SENSITIVE_PATTERNS = [
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
    /\btaka_[A-Za-z0-9_-]{16,}\b/i,
    /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i,
    /-----BEGIN [A-Z ]+PRIVATE KEY-----/,
  ];

  function cleanText(raw, limit = MAX_LEN) {
    if (typeof raw !== "string") return "";
    return raw
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .replace(/\r\n?/g, "\n")
      .trim()
      .slice(0, limit);
  }

  function looksSensitive(text) {
    if (typeof text !== "string" || !text) return false;
    return SENSITIVE_PATTERNS.some((pattern) => pattern.test(text));
  }

  function fingerprint(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36) + ":" + text.length;
  }

  function sanitizeUrl(raw) {
    if (typeof window !== "undefined" && typeof window.takaQuickIntake?.sanitizeSharedUrl === "function") {
      return window.takaQuickIntake.sanitizeSharedUrl(raw);
    }
    const trimmed = cleanText(raw, 2000);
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

  function buildDrafts(kind, text, url) {
    const shared = { title: "", text: kind === "url" ? "" : text, url };
    if (typeof window !== "undefined" && window.takaQuickIntake?.buildShareTaskDraft) {
      return {
        taskDraft: window.takaQuickIntake.buildShareTaskDraft(shared),
        hayateDraft: window.takaQuickIntake.buildShareHayateDraft(shared),
      };
    }
    const firstLine = (shared.text || "").split("\n").map((l) => l.trim()).find(Boolean) || "";
    const title = firstLine ? firstLine.slice(0, 80) : url ? `${new URL(url).hostname} を確認` : "コピーからの依頼";
    const parts = [];
    if (shared.text) parts.push(shared.text);
    if (url && !shared.text.includes(url)) parts.push(url);
    const description = parts.join("\n\n").slice(0, MAX_LEN);
    return {
      taskDraft: { title, description },
      hayateDraft: parts.join("\n").slice(0, MAX_LEN),
    };
  }

  function isSelfOriginUrl(url, selfOrigin) {
    if (!url) return false;
    const origin =
      typeof selfOrigin === "string"
        ? selfOrigin
        : typeof window !== "undefined" && typeof window.location?.origin === "string"
          ? window.location.origin
          : "";
    if (!origin || origin === "null") return false;
    try {
      return new URL(url).origin === origin;
    } catch {
      return false;
    }
  }

  function classifyClipboardText(raw, selfOrigin) {
    const cleaned = cleanText(raw, MAX_LEN);
    if (cleaned.length < MIN_LEN) return null;
    if (looksSensitive(cleaned)) return null;
    const directUrl = sanitizeUrl(cleaned);
    let kind = "text";
    let url = directUrl;
    if (directUrl) {
      kind = "url";
      if (isSelfOriginUrl(directUrl, selfOrigin)) return null;
    } else {
      const match = cleaned.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/);
      if (match) url = sanitizeUrl(match[0]);
    }
    const compact = cleaned.replace(/\s+/g, " ");
    const preview = compact.length > 56 ? compact.slice(0, 56) + "…" : compact;
    const { taskDraft, hayateDraft } = buildDrafts(kind, cleaned, url);
    return {
      kind,
      url,
      text: cleaned,
      preview,
      fingerprint: fingerprint(cleaned),
      taskDraft,
      hayateDraft,
    };
  }

  function isDismissed(fp) {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const list = JSON.parse(raw);
      return Array.isArray(list) && list.includes(fp);
    } catch {
      return false;
    }
  }

  function rememberDismissed(fp) {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      const parsed = JSON.parse(raw || "[]");
      const list = Array.isArray(parsed) ? parsed : [];
      if (!list.includes(fp)) list.push(fp);
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(-30)));
    } catch {
      /* Ignore storage restrictions in private browsing. */
    }
  }

  let activeChip = null;
  let activeFp = null;

  function dismissChip(remember = false) {
    if (remember && activeFp) rememberDismissed(activeFp);
    activeChip?.remove();
    activeChip = null;
    activeFp = null;
  }

  function canShowChip() {
    if (typeof document === "undefined") return false;
    if (!document.body?.hasAttribute("data-authenticated")) return false;
    if (document.querySelector("dialog[open]")) return false;
    const createPage = document.getElementById("page-create");
    if (createPage && !createPage.hidden) return false;
    const focused = document.activeElement;
    if (focused?.matches?.("input, textarea, select, [contenteditable]")) return false;
    return true;
  }

  function showChip(item) {
    if (!item || !canShowChip()) return false;
    if (isDismissed(item.fingerprint)) return false;
    if (activeFp === item.fingerprint && activeChip?.isConnected) return true;
    dismissChip(false);

    const companionName = window.takaCompanion?.current?.name || "ハヤテ";
    const chip = document.createElement("aside");
    chip.className = "clipboard-quick-chip";
    chip.setAttribute("role", "region");
    chip.setAttribute("aria-label", "コピー内容からのクイック作成");

    const head = document.createElement("div");
    head.className = "clipboard-quick-chip__head";
    const badge = document.createElement("span");
    badge.className = "clipboard-quick-chip__badge";
    badge.textContent = item.kind === "url" ? "コピーした URL" : "コピーしたテキスト";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "clipboard-quick-chip__close";
    closeBtn.setAttribute("aria-label", "クイック作成チップを閉じる");
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    head.append(badge, closeBtn);

    const preview = document.createElement("p");
    preview.className = "clipboard-quick-chip__preview";
    preview.textContent = item.preview;

    const actions = document.createElement("div");
    actions.className = "clipboard-quick-chip__actions";
    const taskBtn = document.createElement("button");
    taskBtn.type = "button";
    taskBtn.className = "clipboard-quick-chip__primary";
    taskBtn.textContent = "タスクにする";
    const askBtn = document.createElement("button");
    askBtn.type = "button";
    askBtn.className = "clipboard-quick-chip__secondary";
    askBtn.textContent = `${companionName}に聞く`;
    actions.append(taskBtn, askBtn);

    chip.append(head, preview, actions);

    closeBtn.onclick = () => dismissChip(true);
    taskBtn.onclick = () => {
      rememberDismissed(item.fingerprint);
      dismissChip(false);
      void window.takaQuickIntake?.openTaskDraft(item.taskDraft);
    };
    askBtn.onclick = () => {
      rememberDismissed(item.fingerprint);
      dismissChip(false);
      window.takaQuickIntake?.openHayateDraft(item.hayateDraft);
    };

    document.body.append(chip);
    activeChip = chip;
    activeFp = item.fingerprint;
    return true;
  }

  async function inspectGrantedClipboard() {
    if (!canShowChip() || typeof navigator === "undefined") return false;
    if (typeof navigator.clipboard?.readText !== "function") return false;
    if (typeof navigator.permissions?.query !== "function") return false;
    try {
      const status = await navigator.permissions.query({ name: "clipboard-read" });
      if (status?.state !== "granted") return false;
      const text = await navigator.clipboard.readText();
      const item = classifyClipboardText(text);
      return item ? showChip(item) : false;
    } catch {
      return false;
    }
  }

  function install() {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (!document.body?.hasAttribute("data-authenticated")) return;

    document.addEventListener("paste", (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]")) return;
      if (!canShowChip()) return;
      const text = event.clipboardData?.getData("text/plain") ?? "";
      const item = classifyClipboardText(text);
      if (item) showChip(item);
    });

    window.addEventListener("focus", () => {
      void inspectGrantedClipboard();
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void inspectGrantedClipboard();
    });
    window.addEventListener("hashchange", () => {
      if (!canShowChip()) dismissChip(false);
    });
    document.addEventListener("focusin", () => {
      const focused = document.activeElement;
      if (activeChip && focused && !activeChip.contains(focused) && focused.matches?.("input, textarea, select, [contenteditable]")) {
        dismissChip(false);
      }
    });
    // Check once shortly after load if clipboard permission is already granted.
    setTimeout(() => {
      void inspectGrantedClipboard();
    }, 600);
  }

  const api = {
    looksSensitive,
    fingerprint,
    classifyClipboardText,
    showChip,
    dismissChip,
    inspectGrantedClipboard,
  };
  if (typeof window !== "undefined") {
    window.takaClipboardChip = api;
    install();
  }
})();
