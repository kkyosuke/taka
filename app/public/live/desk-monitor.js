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
    const sharedAgents = Array.isArray(overview?.sharedAgents) ? overview.sharedAgents : [];
    const agentsById = new Map([
      ...sharedAgents.map((a) => [a.id, a.name]),
      ...agents.map((a) => [a.id, a.name]),
    ]);
    const snoozed = new Set(snoozedIds);
    const activeAgents = agents.filter((a) => a.recentlyActive || a.connected).length;
    const inProgress = tasks.filter((t) => t.status === "in_progress" && !t.sharedProject);
    const nowMs = Date.now();
    const activeChildParents = new Set();
    const delayedChildParents = new Set();
    for (const child of tasks) {
      if (!child?.parentId || child.status === "cancelled") continue;
      if (child.status === "in_progress" || child.status === "waiting_for_input") {
        activeChildParents.add(child.parentId);
      } else if (
        child.status === "pending" &&
        child.stepStartAt &&
        Date.parse(child.stepStartAt) > nowMs
      ) {
        delayedChildParents.add(child.parentId);
      }
    }
    const running = inProgress.filter(
      (t) => !t.paused && !(delayedChildParents.has(t.id) && !activeChildParents.has(t.id)),
    );
    const waiting = tasks.filter(
      (t) =>
        t.status === "waiting_for_input" &&
        t.latestKind === "question" &&
        !t.sharedProject &&
        !t.paused &&
        t.canReply !== false &&
        !snoozed.has(t.latestEventId ?? t.id),
    );
    const completed = tasks.filter((t) => t.status === "completed" && !t.sharedProject);
    return {
      activeAgents,
      totalAgents: agents.length,
      inProgressCount: running.length,
      waitingCount: waiting.length,
      completedCount: completed.length,
      highlights: running.slice(0, 3).map((t) => ({
        id: t.id,
        title: t.title || "進行中のタスク",
        agentName:
          agentsById.get(t.agentId || t.assignedAgentId) ||
          t.agentName ||
          t.assignedAgentName ||
          "担当 AI",
      })),
    };
  }

  let activeDialog = null;
  let wakeLock = null;
  let wakeLockSeq = 0;
  let clockTimer = null;
  let dismissedInSession = false;

  async function acquireWakeLock() {
    if (typeof navigator === "undefined" || !navigator.wakeLock?.request) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const seq = ++wakeLockSeq;
    try {
      const sentinel = await navigator.wakeLock.request("screen");
      if (seq !== wakeLockSeq || !activeDialog?.open || (typeof document !== "undefined" && document.hidden)) {
        await sentinel.release?.().catch(() => {});
        return;
      }
      if (wakeLock && wakeLock !== sentinel) {
        await wakeLock.release?.().catch(() => {});
      }
      wakeLock = sentinel;
    } catch {
      if (seq === wakeLockSeq) wakeLock = null;
    }
  }

  async function releaseWakeLock() {
    wakeLockSeq++;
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
    const waitingEl = dialog.querySelector("[data-desk-waiting]");
    const runningEl = dialog.querySelector("[data-desk-running]");
    const agentsEl = dialog.querySelector("[data-desk-agents]");
    const statusEl = dialog.querySelector(".desk-monitor__status");
    const list = dialog.querySelector(".desk-monitor__list");

    const waitingForInitial =
      !overview &&
      typeof board?.initialRead === "function" &&
      dialog.dataset.deskSettled !== "true";
    if (waitingForInitial) {
      dialog.dataset.deskLoading = "true";
      dialog.setAttribute("aria-busy", "true");
      const kpiSk =
        '<span class="taka-sk taka-sk--strong" style="inline-size:2.4em;block-size:20px" aria-hidden="true"></span>';
      waitingEl.innerHTML = kpiSk;
      runningEl.innerHTML = kpiSk;
      agentsEl.innerHTML =
        '<span class="taka-sk taka-sk--strong" style="inline-size:3.6em;block-size:20px" aria-hidden="true"></span>';
      statusEl.innerHTML =
        '<span class="taka-sk" style="inline-size:12em;block-size:14px" aria-hidden="true"></span><span class="taka-sr-only">状況を読み込んでいます…</span>';
      list.innerHTML = `<li class="desk-monitor__sk-row" aria-hidden="true"><span class="taka-sk taka-sk--strong" style="inline-size:58%;block-size:13px"></span><span class="taka-sk" style="inline-size:64px;block-size:12px"></span></li>
        <li class="desk-monitor__sk-row" aria-hidden="true"><span class="taka-sk taka-sk--strong" style="inline-size:44%;block-size:13px"></span><span class="taka-sk" style="inline-size:56px;block-size:12px"></span></li>`;
      return;
    }

    delete dialog.dataset.deskLoading;
    dialog.removeAttribute("aria-busy");
    const snoozedIds =
      typeof board?.snoozed === "function" ? board.snoozed().map((s) => s.questionId) : [];
    const stats = summarizeDeskTasks(overview, snoozedIds);
    waitingEl.textContent = String(stats.waitingCount);
    runningEl.textContent = String(stats.inProgressCount);
    agentsEl.textContent = `${stats.activeAgents} / ${stats.totalAgents}`;
    statusEl.textContent =
      stats.waitingCount > 0
        ? `確認待ちが ${stats.waitingCount} 件あります`
        : stats.inProgressCount > 0
          ? `AI が ${stats.inProgressCount} 件の作業を進行中`
          : "待機中・すべて順調です";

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
    dialog.innerHTML = `<button type="button" class="dialog-dismiss" data-desk-close aria-label="閉じる">×</button>
    <div class="desk-monitor__grid">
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
    for (const exit of dialog.querySelectorAll("[data-desk-exit], [data-desk-close]")) {
      exit.onclick = () => closeDeskMonitor(true);
    }
    dialog.addEventListener("cancel", () => {
      dismissedInSession = true;
    });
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
    const board =
      typeof liveBoard !== "undefined"
        ? liveBoard
        : typeof window !== "undefined"
          ? window.takaBoard
          : null;
    if (board && !board.overview?.() && typeof board.initialRead === "function") {
      Promise.resolve(board.initialRead()).then(
        () => {
          dialog.dataset.deskSettled = "true";
          renderMonitor(dialog);
        },
        () => {
          dialog.dataset.deskSettled = "true";
          renderMonitor(dialog);
        },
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
