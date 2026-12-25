// Landscape-only Desk / StandBy "Hawk-Eye Monitor" mode for mobile devices.
(() => {
  const MAX_COMPACT_HEIGHT = 540;
  const MIN_LANDSCAPE_WIDTH = 560;

  function isDeskLandscapeViewport(width, height) {
    if (typeof width !== "number" || typeof height !== "number") return false;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
    return width >= MIN_LANDSCAPE_WIDTH && height <= MAX_COMPACT_HEIGHT && width > height;
  }

  function shouldAutoOpenDeskMonitor(opts) {
    if (!opts || !opts.enabled) return false;
    if (!opts.authenticated || opts.hidden || opts.hasOpenDialog || opts.editing) return false;
    if (opts.dismissedInSession) return false;
    return isDeskLandscapeViewport(opts.width, opts.height);
  }

  function formatDeskClock(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    if (!Number.isFinite(d.getTime())) return { time: "--:--", date: "" };
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
    return {
      time: `${hh}:${mm}`,
      date: `${d.getMonth() + 1}月${d.getDate()}日（${weekdays[d.getDay()]}）`,
    };
  }

  function summarizeDeskTasks(overview, snoozedIds = []) {
    const tasks = Array.isArray(overview?.tasks) ? overview.tasks : [];
    const agents = Array.isArray(overview?.agents) ? overview.agents : [];
    const agentsById = new Map(agents.map((a) => [a.id, a.name]));
    const snoozed = new Set(snoozedIds);
    const activeAgents = agents.filter((a) => a.recentlyActive || a.connected).length;
    const inProgress = tasks.filter((t) => t.status === "in_progress" && !t.sharedProject);
    const waiting = tasks.filter(
      (t) =>
        t.status === "waiting_for_input" &&
        t.latestKind === "question" &&
        !t.sharedProject &&
        !snoozed.has(t.latestEventId ?? t.id),
    );
    const completed = tasks.filter((t) => t.status === "completed" && !t.sharedProject);
    return {
      activeAgents,
      totalAgents: agents.length,
      inProgressCount: inProgress.length,
      waitingCount: waiting.length,
      completedCount: completed.length,
      highlights: inProgress.slice(0, 3).map((t) => ({
        id: t.id,
        title: t.title || "進行中のタスク",
        agentName: agentsById.get(t.agentId || t.assignedAgentId) || t.assignedAgentName || "担当 AI",
      })),
    };
  }

  let activeDialog = null;
  let wakeLock = null;
  let clockTimer = null;
  let dismissedInSession = false;

  async function acquireWakeLock() {
    if (typeof navigator === "undefined" || !navigator.wakeLock?.request) return;
    if (typeof document !== "undefined" && document.hidden) return;
    try {
      wakeLock = await navigator.wakeLock.request("screen");
    } catch {
      wakeLock = null;
    }
  }

  async function releaseWakeLock() {
    const current = wakeLock;
    wakeLock = null;
    if (!current) return;
    try {
      await current.release();
    } catch {
      /* Ignore wake lock release errors. */
    }
  }

  function renderMonitor(dialog) {
    if (!dialog?.open) return;
    const clock = formatDeskClock(new Date());
    dialog.querySelector(".desk-monitor__time").textContent = clock.time;
    dialog.querySelector(".desk-monitor__date").textContent = clock.date;

    const board =
      typeof liveBoard !== "undefined"
        ? liveBoard
        : typeof window !== "undefined"
          ? window.takaBoard
          : null;
    const overview = board?.overview?.() || null;
    const snoozedIds =
      typeof board?.snoozed === "function" ? board.snoozed().map((s) => s.questionId) : [];
    const stats = summarizeDeskTasks(overview, snoozedIds);
    dialog.querySelector("[data-desk-waiting]").textContent = String(stats.waitingCount);
    dialog.querySelector("[data-desk-running]").textContent = String(stats.inProgressCount);
    dialog.querySelector("[data-desk-agents]").textContent = `${stats.activeAgents} / ${stats.totalAgents}`;
    dialog.querySelector(".desk-monitor__status").textContent =
      stats.waitingCount > 0
        ? `確認待ちが ${stats.waitingCount} 件あります`
        : stats.inProgressCount > 0
          ? `AI が ${stats.inProgressCount} 件の作業を進行中`
          : "待機中・すべて順調です";

    const list = dialog.querySelector(".desk-monitor__list");
    list.replaceChildren();
    if (!stats.highlights.length) {
      const empty = document.createElement("li");
      empty.className = "desk-monitor__empty";
      empty.textContent = "いま進行中のタスクはありません";
      list.append(empty);
    } else {
      for (const item of stats.highlights) {
        const li = document.createElement("li");
        const title = document.createElement("strong");
        title.textContent = item.title;
        const meta = document.createElement("small");
        meta.textContent = item.agentName;
        li.append(title, meta);
        list.append(li);
      }
    }
  }

  function closeDeskMonitor(markDismissed = false) {
    if (markDismissed) dismissedInSession = true;
    if (clockTimer != null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
    void releaseWakeLock();
    if (activeDialog?.open) activeDialog.close();
  }

  function openDeskMonitor() {
    if (typeof document === "undefined") return null;
    if (activeDialog?.open) return activeDialog;
    dismissedInSession = false;

    const companion = window.takaCompanion?.current || { name: "ハヤテ", front: "" };
    const dialog = document.createElement("dialog");
    dialog.className = "desk-monitor-dialog";
    dialog.setAttribute("aria-labelledby", "desk-monitor-heading");
    dialog.innerHTML = `<div class="desk-monitor__grid">
      <section class="desk-monitor__left">
        <span class="desk-monitor__eyebrow">卓上・鷹の目モニター</span>
        <h2 id="desk-monitor-heading" class="sr-only">卓上・鷹の目モニターモード</h2>
        <div class="desk-monitor__clock">
          <strong class="desk-monitor__time">--:--</strong>
          <span class="desk-monitor__date"></span>
        </div>
        <div class="desk-monitor__companion">
          ${companion.front ? `<img src="${companion.front}" alt="" width="68" height="68">` : ""}
          <p class="desk-monitor__status"></p>
        </div>
      </section>
      <section class="desk-monitor__right">
        <div class="desk-monitor__kpis">
          <div class="desk-monitor__kpi"><span>確認待ち Todo</span><strong data-desk-waiting>0</strong></div>
          <div class="desk-monitor__kpi"><span>進行中</span><strong data-desk-running>0</strong></div>
          <div class="desk-monitor__kpi"><span>稼働 AI</span><strong data-desk-agents>0 / 0</strong></div>
        </div>
        <ul class="desk-monitor__list" aria-label="進行中のタスク"></ul>
        <div class="desk-monitor__actions">
          <button type="button" class="desk-monitor__exit" data-desk-exit>通常画面に戻る</button>
        </div>
      </section>
    </div>`;

    document.body.append(dialog);
    activeDialog = dialog;
    dialog.querySelector("[data-desk-exit]").onclick = () => closeDeskMonitor(true);
    dialog.onclose = () => {
      if (clockTimer != null) {
        clearInterval(clockTimer);
        clockTimer = null;
      }
      void releaseWakeLock();
      dialog.remove();
      if (activeDialog === dialog) activeDialog = null;
    };

    dialog.showModal();
    renderMonitor(dialog);
    void acquireWakeLock();
    if (
      typeof liveBoard !== "undefined" &&
      !liveBoard.overview?.() &&
      typeof liveBoard.initialRead === "function"
    ) {
      Promise.resolve(liveBoard.initialRead()).then(
        () => renderMonitor(dialog),
        () => {},
      );
    }
    clockTimer = setInterval(() => renderMonitor(dialog), 15000);
    return dialog;
  }

  function isAutoEnabled() {
    try {
      const saved = JSON.parse(localStorage.getItem("taka.display.v1") || "{}");
      return Boolean(saved?.deskMonitorAuto);
    } catch {
      return false;
    }
  }

  function ensureLaunchButton() {
    if (typeof document === "undefined" || !document.body?.hasAttribute("data-authenticated")) return;
    if (document.querySelector(".desk-monitor-fab")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "desk-monitor-fab";
    btn.setAttribute("aria-label", "卓上モニターモードを開く");
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/></svg><span>卓上モニター</span>';
    btn.onclick = () => openDeskMonitor();
    document.body.append(btn);
  }

  function evaluateOrientation() {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const isLandscape = isDeskLandscapeViewport(w, h);
    if (!isLandscape) {
      dismissedInSession = false;
      if (activeDialog?.open) closeDeskMonitor(false);
      return;
    }
    const editing = Boolean(
      document.activeElement?.matches?.("input, textarea, select, [contenteditable]"),
    );
    const hasOpenDialog = Boolean(document.querySelector("dialog[open]"));
    if (
      shouldAutoOpenDeskMonitor({
        enabled: isAutoEnabled(),
        authenticated: document.body?.hasAttribute("data-authenticated"),
        hidden: document.hidden,
        hasOpenDialog,
        editing,
        dismissedInSession,
        width: w,
        height: h,
      })
    ) {
      openDeskMonitor();
    }
  }

  const api = {
    MAX_COMPACT_HEIGHT,
    MIN_LANDSCAPE_WIDTH,
    isDeskLandscapeViewport,
    shouldAutoOpenDeskMonitor,
    formatDeskClock,
    summarizeDeskTasks,
    open: openDeskMonitor,
    close: closeDeskMonitor,
    refresh: () => renderMonitor(activeDialog),
    evaluateOrientation,
  };

  if (typeof window !== "undefined") {
    window.takaDeskMonitor = api;
    ensureLaunchButton();
    window.addEventListener("resize", evaluateOrientation);
    window.addEventListener("orientationchange", evaluateOrientation);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) void releaseWakeLock();
        else if (activeDialog?.open) {
          renderMonitor(activeDialog);
          void acquireWakeLock();
        } else {
          evaluateOrientation();
        }
      });
    }
    evaluateOrientation();
  }
})();
