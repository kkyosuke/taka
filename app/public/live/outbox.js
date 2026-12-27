// Offline Outbox queue: preserves replies, owner completions, and task requests when offline
// and replays them sequentially once connectivity returns.
(() => {
  const STORAGE_PREFIX = "taka.outbox.v1:";
  const MAX_ITEMS = 25;
  const MAX_BYTES = 128 * 1024;
  const ALLOWED_KINDS = ["reply", "owner-complete", "request"];

  function storageKey(boardId) {
    return STORAGE_PREFIX + String(boardId || "default");
  }

  function isNetworkFailure(
    err,
    online = typeof navigator === "undefined" ? true : navigator.onLine,
  ) {
    if (online === false) return true;
    if (!err) return false;
    if (typeof err.status === "number" && err.status >= 400) return false;
    if (err.name === "TypeError") return true;
    return /Failed to fetch|NetworkError|Load failed|offline/i.test(String(err.message || ""));
  }

  function sanitizeOutboxItem(item) {
    if (!item || typeof item !== "object") return null;
    if (!ALLOWED_KINDS.includes(item.kind)) return null;
    if (typeof item.path !== "string" || !item.path || item.path.startsWith("http")) return null;
    if (item.method !== "POST") return null;
    if (!item.payload || typeof item.payload !== "object") return null;
    const id =
      typeof item.id === "string" && item.id
        ? item.id
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return {
      id,
      kind: item.kind,
      label: typeof item.label === "string" ? item.label.slice(0, 120) : "送信待ちの操作",
      path: item.path,
      method: "POST",
      payload: item.payload,
      createdAt:
        typeof item.createdAt === "number" && Number.isFinite(item.createdAt)
          ? item.createdAt
          : Date.now(),
      status: item.status === "failed" ? "failed" : "queued",
      error: typeof item.error === "string" ? item.error.slice(0, 200) : "",
    };
  }

  let clearGeneration = 0;
  const clearGenerationsByKey = new Map();

  function createOutboxStore(storage, boardId) {
    const key = storageKey(boardId);

    function read() {
      if (!storage) return [];
      try {
        const raw = storage.getItem(key);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.map(sanitizeOutboxItem).filter(Boolean).slice(0, MAX_ITEMS);
      } catch {
        return [];
      }
    }

    function write(list) {
      if (!storage) return false;
      const serialized = JSON.stringify(list);
      if (serialized.length > MAX_BYTES) return false;
      try {
        if (!list.length) storage.removeItem(key);
        else storage.setItem(key, serialized);
        return true;
      } catch {
        return false;
      }
    }

    function enqueue(rawItem) {
      const item = sanitizeOutboxItem(rawItem);
      if (!item) return { ok: false, reason: "invalid" };
      const current = read();
      if (current.length >= MAX_ITEMS) return { ok: false, reason: "full" };
      const next = [...current, item];
      if (!write(next)) return { ok: false, reason: "quota" };
      return { ok: true, item, count: next.length };
    }

    function remove(id) {
      const current = read();
      const next = current.filter((entry) => entry.id !== id);
      write(next);
      return next.length;
    }

    function clear() {
      clearGenerationsByKey.set(key, (clearGenerationsByKey.get(key) || 0) + 1);
      if (!storage) return;
      try {
        storage.removeItem(key);
      } catch {
        /* ignore storage removal failures */
      }
    }

    async function flush(sender) {
      const startClearGen = clearGeneration;
      const startKeyGen = clearGenerationsByKey.get(key) || 0;
      const list = read();
      if (!list.length) return { sent: 0, remaining: 0, failed: 0 };
      const snapshotIds = new Set(list.map((entry) => entry.id));
      let sent = 0;
      let failed = 0;
      const remaining = [];
      for (let i = 0; i < list.length; i++) {
        if (clearGeneration !== startClearGen || (clearGenerationsByKey.get(key) || 0) !== startKeyGen) {
          return { sent, remaining: read().length, failed };
        }
        const item = list[i];
        try {
          await sender(item);
          sent++;
        } catch (err) {
          if (typeof err?.status === "number" && err.status >= 400 && err.status < 500) {
            failed++;
            remaining.push({
              ...item,
              status: "failed",
              error: err.message || "最新の状態と競合したため送信できませんでした。",
            });
          } else {
            remaining.push(item, ...list.slice(i + 1));
            break;
          }
        }
      }
      if (clearGeneration !== startClearGen || (clearGenerationsByKey.get(key) || 0) !== startKeyGen) {
        return { sent, remaining: read().length, failed };
      }
      const latest = read();
      const latestIds = new Set(latest.map((entry) => entry.id));
      const kept = remaining.filter((entry) => latestIds.has(entry.id));
      const appended = latest.filter((entry) => !snapshotIds.has(entry.id));
      const merged = [...kept, ...appended].slice(0, MAX_ITEMS);
      write(merged);
      return { sent, remaining: merged.length, failed };
    }

    return { read, enqueue, remove, clear, flush };
  }

  const LAST_BOARD_KEY = "taka.outbox.lastBoardId.v1";
  let flushing = false;
  let bannerEl = null;

  function boardRef() {
    if (typeof liveBoard !== "undefined") return liveBoard;
    if (typeof window !== "undefined" && window.takaBoard) return window.takaBoard;
    return null;
  }

  function resolveBoardId(storage) {
    const liveId = boardRef()?.boardId?.() || "";
    if (liveId) {
      try {
        storage?.setItem?.(LAST_BOARD_KEY, liveId);
      } catch {
        /* ignore storage write failures */
      }
      return liveId;
    }
    try {
      const remembered = storage?.getItem?.(LAST_BOARD_KEY);
      if (remembered) return remembered;
      if (storage && typeof storage.length === "number" && typeof storage.key === "function") {
        for (let i = 0; i < storage.length; i++) {
          const k = storage.key(i);
          if (k && k.startsWith(STORAGE_PREFIX)) return k.slice(STORAGE_PREFIX.length) || "default";
        }
      }
    } catch {
      /* ignore storage read failures */
    }
    return "default";
  }

  function currentStore() {
    const storage = typeof localStorage !== "undefined" ? localStorage : null;
    return createOutboxStore(storage, resolveBoardId(storage));
  }

  function renderBanner() {
    if (typeof document === "undefined" || !document.body?.hasAttribute("data-authenticated")) return;
    const items = currentStore().read();
    if (!items.length) {
      bannerEl?.remove();
      bannerEl = null;
      return;
    }
    if (!bannerEl || !bannerEl.isConnected) {
      bannerEl = document.createElement("aside");
      bannerEl.className = "outbox-banner";
      bannerEl.setAttribute("role", "status");
      bannerEl.setAttribute("aria-live", "polite");
      bannerEl.setAttribute("aria-label", "オフライン送信キュー");
      document.body.append(bannerEl);
    }
    const failed = items.filter((it) => it.status === "failed");
    const queued = items.length - failed.length;
    const head = failed.length
      ? `送信できなかった操作が ${failed.length} 件あります（${failed[0].error || "要確認"}）`
      : `相棒が ${queued} 件預かりました（通信復帰後に自動送信）`;
    bannerEl.dataset.state = failed.length ? "error" : "queued";
    bannerEl.innerHTML = `<div class="outbox-banner__body">
        <strong class="outbox-banner__title"></strong>
        <small class="outbox-banner__sub"></small>
      </div>
      <div class="outbox-banner__actions">
        <button type="button" data-outbox-retry>今すぐ再送</button>
        <button type="button" data-outbox-clear>取り消し</button>
      </div>`;
    bannerEl.querySelector(".outbox-banner__title").textContent = head;
    bannerEl.querySelector(".outbox-banner__sub").textContent = items
      .slice(0, 2)
      .map((it) => it.label)
      .join(" / ");
    bannerEl.querySelector("[data-outbox-retry]").onclick = () => void flushNow();
    bannerEl.querySelector("[data-outbox-clear]").onclick = () => {
      currentStore().clear();
      renderBanner();
    };
  }

  async function flushNow() {
    if (flushing) return { sent: 0, remaining: 0, failed: 0 };
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      renderBanner();
      return { sent: 0, remaining: currentStore().read().length, failed: 0 };
    }
    const board = boardRef();
    if (!board?.api) return { sent: 0, remaining: 0, failed: 0 };
    flushing = true;
    const retryBtn = bannerEl?.querySelector("[data-outbox-retry]") || null;
    const clearBtn = bannerEl?.querySelector("[data-outbox-clear]") || null;
    window.takaLoading?.setButtonBusy(retryBtn, true, "再送しています…");
    if (clearBtn) clearBtn.disabled = true;
    try {
      const store = currentStore();
      const result = await store.flush((item) => board.api(item.path, item.method, item.payload));
      if (result.sent > 0) {
        await board.syncAfterSave?.();
        window.takaPulse?.("sent");
      }
      return result;
    } finally {
      flushing = false;
      window.takaLoading?.setButtonBusy(retryBtn, false, "再送しています…");
      if (clearBtn) clearBtn.disabled = false;
      renderBanner();
    }
  }

  function enqueueOffline(item) {
    const result = currentStore().enqueue(item);
    if (result.ok) renderBanner();
    return result;
  }

  function clearAllOutboxes(storage = typeof localStorage !== "undefined" ? localStorage : null) {
    clearGeneration++;
    if (!storage) return;
    try {
      const keys = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX)) keys.push(k);
      }
      for (const k of keys) storage.removeItem(k);
      storage.removeItem(LAST_BOARD_KEY);
    } catch {
      /* ignore storage cleanup failures */
    }
    bannerEl?.remove();
    bannerEl = null;
  }

  const api = {
    STORAGE_PREFIX,
    MAX_ITEMS,
    MAX_BYTES,
    isNetworkFailure,
    sanitizeOutboxItem,
    createOutboxStore,
    enqueue: enqueueOffline,
    flush: flushNow,
    render: renderBanner,
    clearAll: clearAllOutboxes,
  };

  if (typeof window !== "undefined") {
    window.takaOutbox = api;
    window.addEventListener("online", () => {
      void flushNow();
    });
    if (typeof document !== "undefined") {
      document.addEventListener("DOMContentLoaded", () => {
        renderBanner();
      });
    }
    window.addEventListener("load", () => {
      renderBanner();
      if (typeof navigator !== "undefined" && navigator.onLine) void flushNow();
    });
  }
})();
