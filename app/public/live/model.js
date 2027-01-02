// Loaded only in the signed-in board. The public walkthrough uses demo/data.js.
// Reuse the safe exit of each dialog, including its disabled state.
function addDialogDismiss(dialog, dismiss, heading = null) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "dialog-dismiss";
  button.setAttribute("aria-label", "閉じる");
  button.textContent = "×";
  button.onclick = dismiss;
  if (heading) {
    const row = document.createElement("div");
    row.className = "dismiss-row";
    heading.replaceWith(row);
    row.append(heading, button);
  } else {
    dialog.prepend(button);
  }
  return button;
}

const states = [
  ["未着手", "#dfe6ef", "#536683"],
  ["進行中", "#d8e8ff", "#145bce"],
  ["確認待ち", "#ffeab0", "#944900"],
  ["完了", "#cceee4", "#078362"],
  ["中止", "#ececf1", "#69667b"],
];
const statusLabels = Object.fromEntries(taskStatuses.map((status, i) => [status, states[i][0]]));
const priorityLabels = {
  urgent: "緊急",
  high: "高",
  normal: "通常",
  low: "低",
};
function loadingFlight(companion = window.takaCompanion.current) {
  return `<div class="loading-flight" aria-hidden="true">
    <div class="flight-bird">
      <img alt="" data-companion-image="profile" src="${companion.profile}">
      <img alt="" data-companion-image="front" src="${companion.front}">
    </div>
  </div>`;
}
function geminiStatus(t) {
  const running = t.hayate === "classifying";
  return {
    off: "Gemini オフ",
    waiting: running ? "Gemini 確認前" : "Gemini 未実行",
    checking: running ? "Gemini に確認中" : "Gemini 結果不明",
    skipped: "Gemini 未実行",
    unavailable: "Gemini 利用不可",
    confirmed: "Gemini 確認済み",
    declined: "Gemini 見送り",
    failed: "Gemini 確認失敗",
  }[t.hayateDecision?.gemini] || "Gemini 結果不明";
}
function taskTagBadge(tag) {
  return `<span class="task-tag" style="--tag-color:${escapeHtml(tag.color)}">${escapeHtml(tag.name)}</span>`;
}
function planLabels(t, full = false, today) {
  const labels = [];
  const reason = waitingReason(t);
  if (reason && (full || !t.stalled))
    labels.push(`<span class="plan-label wait-label" title="${escapeHtml(reason[1])}">${escapeHtml(reason[0])}</span>`);
  if (t.paused) labels.push('<span class="plan-label">一時停止中</span>');
  if (t.pendingProposal) labels.push('<span class="plan-label">提案あり</span>');
  if (!reason && t.intake && t.status === "pending" && !t.assignedAgentId)
    labels.push(`<span class="plan-label">${t.hayate === "classifying" ? "分類中" : t.hayate === "manual" ? "担当待ち" : "受付中"}</span>`);
  if (!full && t.status === "pending" && t.hayateDecision && !["off", "waiting"].includes(t.hayateDecision.gemini))
    labels.push(`<span class="plan-label">${geminiStatus(t)}</span>`);
  if (full || t.priority !== "normal")
    labels.push(
      `<span class="plan-label ${t.priority}">優先度 ${priorityLabels[t.priority]}</span>`,
    );
  if (t.startAt && typeof formatTime === "function") {
    const startLabel = formatTime(t.startAt);
    if (startLabel) {
      labels.push(`<span class="plan-label start-at">開始 ${escapeHtml(startLabel)}</span>`);
    }
  }
  const dueToday = t.dueOn === today && !["completed", "cancelled"].includes(t.status);
  if (t.dueOn)
    labels.push(
      `<span class="plan-label deadline ${t.overdue ? "late" : dueToday ? "today" : ""}">${t.overdue ? "期限超過" : dueToday ? "今日が期限" : "期限"} ${escapeHtml(t.dueOn.replaceAll("-", "/"))}</span>`,
    );
  if (full && t.stalled)
    labels.push('<span class="plan-label late">停滞中</span>');
  if (!full && t.parentId)
    labels.push('<span class="plan-label">サブタスク</span>');
  if (!full && t.tags?.length) labels.push(...t.tags.map(taskTagBadge));
  if (full) labels.push(progressChart(liveBoard.progress(t.id)));
  if (full && reason)
    labels.push(`<span class="wait-hint">${escapeHtml(reason[1])}</span>`);
  return labels.join("");
}
const names = ["担当未定"],
  colors = ["#8392a8"],
  plans = [];
let rows = [],
  rowsById = new Map(),
  questions = [];
const findTask = (id) => rowsById.get(id) ?? rows.find((row) => row.id === id);
const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const timeFormatter = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Tokyo",
});
const yearTimeFormatter = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Tokyo",
});
const dateFormatter = new Intl.DateTimeFormat("ja-JP", {
  month: "long",
  day: "numeric",
  weekday: "short",
  timeZone: "Asia/Tokyo",
});
const jstYearOf = (date) => new Date(date.getTime() + 9 * 3600000).getUTCFullYear();
const formatTime = (iso) => {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return jstYearOf(date) === jstYearOf(new Date())
    ? timeFormatter.format(date)
    : yearTimeFormatter.format(date);
};

window.takaBoard = (() => {
  let data,
    loading = false,
    initialError = false,
    sending = false,
    lastBoardContent = "",
    lastAgentMeta = "",
    lastBoardEtag = "",
    lastSyncAt = 0,
    boardAbort = null,
    lastPlanMarkup = "",
    generation = 0,
    ownerIndex = -1,
    ownerTodoTimer,
    nextStartBoundaryAt = Infinity;
  const drafts = new Map();
  const reviewDrafts = new Map();
  function stripVolatileAgentMeta(agents) {
    return agents.map(
      ({ lastPatrolAt: _p, lastUsedAt: _u, oauthUsedAt: _o, lastSeenAt: _s, ...stable }) => stable,
    );
  }
  function detailSignature(row) {
    if (!row) return "";
    const relatedIds = [
      ...(row.raw.parentId ? [row.raw.parentId] : []),
      ...(row.raw.childIds || []),
      ...(row.raw.dependencyIds || []),
      ...(downstreamByTask.get(row.id) || []).map((t) => t.id),
    ];
    const linked = relatedIds.map((id) => {
      const target = findTask(id);
      return target
        ? [id, target.raw.version, target.raw.status, target.raw.title, target.raw.updatedAt]
        : [id];
    });
    const agentsSummary = [
      ...(data?.agents || []).map((a) => [
        a.id,
        a.name,
        a.recentlyActive,
        a.connected,
        a.iconPreset ?? null,
        a.iconRevision ?? null,
      ]),
      ...(data?.sharedAgents || []).map((a) => [
        a.id,
        a.name,
        a.iconPreset ?? null,
        a.ownerName ?? null,
        Boolean(a.disabled),
      ]),
    ];
    const waitLabel = typeof waitingReason === "function" ? (waitingReason(row.raw)?.[0] ?? null) : null;
    return JSON.stringify([row.raw, row.a, row.tag, row.readiness, waitLabel, linked, agentsSummary,
      projectsById.get(row.raw.projectId)?.tags]);
  }
  async function api(path, method = "GET", payload) {
    const response = await fetch("/api/tasks/" + path, {
      method,
      cache: "no-store",
      // Allow a stalled read to finish before the next 15-second poll.
      signal: method === "GET" && (path === "board" || path.startsWith("schedules/calendar?"))
        ? AbortSignal.timeout(12000) : undefined,
      headers: { "Content-Type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    if (response.status === 401) {
      location.replace("/login");
      throw Error("再ログインしてください。");
    }
    const json = await response.json().catch(() => null);
    if (json?.code === "CONSENT_REQUIRED")
      location.replace("/consent" + location.hash);
    if (!response.ok || !json || typeof json !== "object") {
      const failure = Error(json?.error || "操作に失敗しました。");
      failure.status = response.status;
      failure.code = json?.code;
      failure.receipt = response.headers.get("X-Taka-Trace");
      throw failure;
    }
    return json;
  }
  async function fetchBoardResponse(controller, useEtag = true, preflight = null) {
    let response;
    if (preflight) {
      response = await preflight.promise;
    } else {
      const signal =
        typeof AbortSignal.any === "function"
          ? AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
          : controller.signal;
      const headers = { "Content-Type": "application/json" };
      if (useEtag && lastBoardEtag && data) headers["If-None-Match"] = lastBoardEtag;
      response = await fetch("/api/tasks/board", {
        method: "GET",
        cache: "no-store",
        signal,
        headers,
      });
    }
    if (response.status === 401) {
      location.replace("/login");
      throw Error("再ログインしてください。");
    }
    if (response.status === 304) {
      const etag = response.headers.get("ETag");
      if (etag) lastBoardEtag = etag;
      return { notModified: true };
    }
    const json = await response.json().catch(() => null);
    if (json?.code === "CONSENT_REQUIRED")
      location.replace("/consent" + location.hash);
    if (!response.ok || !json || typeof json !== "object") {
      const failure = Error(json?.error || "操作に失敗しました。");
      failure.status = response.status;
      failure.code = json?.code;
      failure.receipt = response.headers.get("X-Taka-Trace");
      throw failure;
    }
    lastBoardEtag = response.headers.get("ETag") || "";
    return { notModified: false, snapshot: json };
  }
  function options(select, choices) {
    const signature = JSON.stringify(choices);
    if (select.dataset.optionSig === signature) return;
    select.dataset.optionSig = signature;
    const before = select.value;
    select.replaceChildren(
      ...choices.map(([id, label]) => new Option(label, id)),
    );
    if (choices.some(([id]) => id === before)) select.value = before;
  }
  let downstreamByTask = new Map();
  let projectsById = new Map();
  function inTodoScope(row) {
    const pid = row?.raw?.projectId;
    return !pid || projectsById.get(pid)?.preferences?.showInTodo !== false;
  }

  let historyQuery = null, historyScope = null, historyMatches = new Set(), searchTimer, searchGeneration = 0;
  function invalidateConversationSearch() {
    clearTimeout(searchTimer);
    ++searchGeneration;
    historyQuery = null;
    historyScope = null;
    historyMatches = new Set();
  }
  function sameConversationScope(snapshot) {
    // Conversation events are append-only. Heartbeats and other board metadata
    // do not change event history. Keep the previous scope independent of the
    // mutable board data (e.g. an immediate local reply).
    return historyScope && snapshot.boardId === historyScope.boardId
      && snapshot.tasks.length === historyScope.tasks.size
      && snapshot.tasks.every((task) => {
        const previous = historyScope.tasks.get(task.id);
        return previous && task.version === previous.version
          && task.latestEventId === previous.latestEventId;
      });
  }
  function searchConversation(query) {
    if (historyQuery === query) return historyMatches;
    invalidateConversationSearch();
    const ticket = searchGeneration;
    const field = $(".task-filter-bar input[type=search]");
    field.maxLength = 500;
    field.title = "過去の会話も検索します";
    field.removeAttribute("aria-busy");
    if (!query) historyQuery = query;
    if (query && data?.boardId) {
      historyQuery = query;
      historyScope = {
        boardId: data.boardId,
        tasks: new Map(data.tasks.map(({ id, version, latestEventId }) => [id, { version, latestEventId }])),
      };
      field.setAttribute("aria-busy","true");
      searchTimer = setTimeout(async () => {
        try {
          const ids = await api("search","POST",{q:query});
          if (ticket !== searchGeneration) return;
          historyMatches = new Set(ids.filter((id) => historyScope.tasks.has(id)));
          renderBoard();
        } catch {
          if (ticket === searchGeneration) {
            historyScope = null;
            field.title = "会話検索に失敗しました。もう一度入力してください";
            field.placeholder = field.title;
          }
        } finally {
          if (ticket === searchGeneration) field.removeAttribute("aria-busy");
        }
      },250);
    }
    return historyMatches;
  }
  let progress = new Map();
  let agentIndexById = new Map();
  let agentById = new Map();
  let memberIndexById = new Map();
  let memberMetaByIndex = new Map();
  function apply(snapshot) {
    const boardChanged = data && data.boardId !== snapshot.boardId;
    if (boardChanged) {
      document.querySelector(".hayate-ask[open]")?.close();
      document.querySelector("#board-instructions")?.remove();
    }
    if (historyQuery && !sameConversationScope(snapshot)) invalidateConversationSearch();
    progress = childProgress(snapshot.tasks);
    data = snapshot;
    const { agents, sharedAgents = [], projects, tasks, reports, replies } = data;
    names.length = colors.length = 1;
    const projectById = new Map(projects.map((p) => [p.id, p]));
    projectsById = projectById;
    const projectLabel = (id, name = projectById.get(id)?.name) => {
      if (!name) return "";
      const proj = projectById.get(id);
      const iconUrl = proj?.defaults?.icon;
      const image = iconUrl
        ? `<img width="16" height="16" alt="" src="${escapeHtml(iconUrl)}">`
        : "";
      const sharedBadge = proj?.shared
        ? `<span class="project-shared-badge" title="${escapeHtml(`共有プロジェクト（所有者: ${proj.ownerName || ""}）`)}">共有</span>`
        : "";
      return `<span class="project-label">${image}${escapeHtml(name)}${sharedBadge}</span>`;
    };
    window.takaScheduleCalendar?.setProjectLabel(projectLabel);
    const formatAgentLabel = (a, sharedFallback = false) => {
      if (a.proxyProjectId) {
        if (a.proxyUserId && a.proxyUserId === data.currentUserId) return `${a.name}（自分のAI）`;
        if (a.ownerName) return `${a.name}（${a.ownerName}）`;
      }
      return sharedFallback ? `${a.name}（共有）` : a.name;
    };
    const agentIndexes = new Map();
    const activeAgentIndexes = new Map();
    const agentsMap = new Map();
    for (const a of agents) {
      const idx = names.push(escapeHtml(a.name)) - 1;
      agentIndexes.set(a.id, idx);
      activeAgentIndexes.set(a.id, idx);
      agentsMap.set(a.id, a);
      colors.push(
        ["#162747", "#cf643d", "#5865de", "#167064"][(colors.length - 1) % 4],
      );
    }
    for (const a of sharedAgents) {
      if (agentIndexes.has(a.id)) continue;
      const idx = names.push(escapeHtml(formatAgentLabel(a))) - 1;
      agentIndexes.set(a.id, idx);
      if (!a.disabled) activeAgentIndexes.set(a.id, idx);
      agentsMap.set(a.id, a);
      colors.push(
        ["#162747", "#cf643d", "#5865de", "#167064"][(colors.length - 1) % 4],
      );
    }
    agentIndexById = agentIndexes;
    agentById = agentsMap;
    ownerIndex = names.push("自分") - 1;
    colors.push("#0c7c66");
    const memberIndexes = new Map();
    const memberMeta = new Map();
    const memberPalette = ["#2563eb", "#7c3aed", "#b45309", "#0f766e", "#be123c"];
    const ensureMemberIndex = (key, rawName) => {
      if (!key) return ownerIndex;
      const existing = memberIndexes.get(key);
      if (existing !== undefined) return existing;
      const label = rawName || "メンバー";
      const idx = names.push(escapeHtml(label)) - 1;
      colors.push(memberPalette[memberIndexes.size % memberPalette.length]);
      memberIndexes.set(key, idx);
      memberMeta.set(idx, { key, name: label });
      return idx;
    };
    const projectOwnerIdOf = (pid) =>
      projectById.get(pid)?.members?.find((m) => m.role === "owner")?.userId || null;
    for (const proj of projects) {
      for (const m of proj.members || []) {
        if (!m.isSelf) ensureMemberIndex(m.userId, m.name);
      }
    }
    const humanAssigneeIndex = (assignedToMe, assignedUserId, projId, assignedUserName) => {
      if (assignedToMe) return ownerIndex;
      if (assignedUserId) return ensureMemberIndex(assignedUserId, assignedUserName || "メンバー");
      const ownerUid = projId ? projectOwnerIdOf(projId) : null;
      if (ownerUid) {
        return ensureMemberIndex(
          ownerUid,
          assignedUserName || projectById.get(projId)?.ownerName || "所有者",
        );
      }
      return ensureMemberIndex(
        `shared-owner:${projId || ""}`,
        assignedUserName || projectById.get(projId)?.ownerName || "所有者",
      );
    };
    const filterMemberMap = new Map();
    for (const t of tasks) {
      if (!t.assignedToOwner || t.assignedToMe) continue;
      if (t.assignedUserId) {
        const label = t.assignedUserName || "メンバー";
        ensureMemberIndex(t.assignedUserId, label);
        if (!filterMemberMap.has(t.assignedUserId)) filterMemberMap.set(t.assignedUserId, label);
      } else {
        const ownerUid = t.projectId ? projectOwnerIdOf(t.projectId) : null;
        if (ownerUid && !filterMemberMap.has(ownerUid)) {
          const label = t.assignedUserName || projectById.get(t.projectId)?.ownerName || "所有者";
          ensureMemberIndex(ownerUid, label);
          filterMemberMap.set(ownerUid, label);
        }
      }
    }
    memberIndexById = memberIndexes;
    memberMetaByIndex = memberMeta;
    const editableProjects = projects.filter((p) => p.canEditTasks !== false);
    const sharedAgentIdsInTasks = new Set(
      tasks.flatMap((t) => [t.agentId, t.assignedAgentId]).filter(Boolean),
    );
    const filterSharedAgents = sharedAgents.filter(
      (a) => !agents.some((own) => own.id === a.id) && sharedAgentIdsInTasks.has(a.id),
    );
    options($(".search select"), [
      ["", "すべての担当"],
      ["owner", "自分"],
      ...[...filterMemberMap.entries()].map(([uid, label]) => [`user:${uid}`, label]),
      ...agents.map((a) => [a.id, a.name]),
      ...filterSharedAgents.map((a) => [a.id, formatAgentLabel(a, true)]),
      ...(tasks.some((t) => t.hayate === "classifying") ? [["hayate", "ハヤテ（分類中）"]] : []),
      ["none", "担当未定"],
    ]);
    options($("#project-filter"), [
      ["", "全プロジェクト"],
      ...projects.map((p) => [p.id, p.shared ? `${p.name}（共有）` : p.name]),
      ["none", "プロジェクトなし"],
    ]);
    $(".search select").disabled = false;
    $("#project-filter").disabled = false;
    mountBoardChoices($("#task-filter-options"),projects);
    window.updateAgentGuide(agents);
    preferences.update(agents, projects, tasks);
    if (boardChanged && location.hash === "#instructions") preferences.route("instructions", null, "");
    const stalled = tasks.filter((t) => t.stalled);
    const notice = $("#stall-alert");
    notice.hidden = !stalled.length;
    if (stalled.length) {
      const count = stalled.length;
      notice.querySelector("span").textContent =
        `停滞 ${count > 99 ? "99+" : count} 件`;
      notice.title = stalled.some(t => Date.parse(t.stallAt) - Date.parse(t.updatedAt) < 3600000) ? `AI の報告が遅れているタスク ${count} 件を確認する` : `AI の進捗が1時間以上ないタスク ${count} 件を確認する`;
      notice.setAttribute("aria-label", notice.title);
      notice.href =
        stalled.length === 1 ? link(stalled[0], "tasks") : "#agents";
    }
    $("#new-request").disabled = false;
    $("#new-request").onclick = () => editRequest(editableProjects);
    const details = new Map();
    for (const report of reports) {
      if (!details.has(report.taskId)) details.set(report.taskId, []);
      details
        .get(report.taskId)
        .push([formatTime(report.at), escapeHtml(report.body), report.body]);
    }
    // Past assignees still have a name in the task history. Keep these
    // display-only entries out of the active agent and eligibility maps.
    const former = new Map();
    for (const { agentId, agentName } of tasks) {
      if (!agentId || agentIndexes.has(agentId) || former.has(agentId)) continue;
      former.set(agentId, names.push(escapeHtml(agentName) + "（削除済み）") - 1);
      colors.push(colors[0]);
    }
    const snapshotTime = new Date();
    rows = tasks.map((t) => {
      const text =
        t.status === "cancelled"
          ? "中止しました"
          : t.paused ? "作業を一時停止しました"
          : t.controlKind === "handoff" ? "担当を引き継ぎました"
          : t.controlKind === "restart" ? "作業を再開できます"
          : t.latestKind === "reply"
            ? "返信済み · AI の再開待ち"
            : t.latestKind === "claim"
              ? "作業を開始しました"
          : t.quickRequest && t.status === "pending" && t.description === t.title
            ? ""
            : t.message || t.description;
      const draftKey = () => (t.assignedToOwner ? "owner:" + t.id : t.latestEventId);
      const row = {
        id: t.id,
        number: t.number,
        readiness: t.status === "pending" ? snapshotEligibility(t, activeAgentIndexes, snapshotTime) : null,
        shortId: escapeHtml(t.id.slice(0, 8)),
        raw: t,
        title: escapeHtml(t.title),
        text: escapeHtml(text),
        messageText: text,
        a: t.assignedToOwner
          ? humanAssigneeIndex(t.assignedToMe, t.assignedUserId, t.projectId, t.assignedUserName)
          : agentIndexes.get(t.agentId || t.assignedAgentId) || former.get(t.agentId) || 0,
        k: taskStatuses.indexOf(t.status),
        labels: planLabels(t, false, data.today),
        childProgress: progressChart(progress.get(t.id), "border"),
        tag: projectLabel(t.projectId, t.projectName ?? ""),
        time: formatTime(t.updatedAt),
        due: (() => {
          const sMs = t.scheduledAt ? Date.parse(t.scheduledAt) : -Infinity;
          const stepMs = t.stepStartAt ? Date.parse(t.stepStartAt) : -Infinity;
          const taskStartMs = t.startAt ? Date.parse(t.startAt) : -Infinity;
          const bestMs = Math.max(sMs, stepMs, taskStartMs);
          if (!Number.isFinite(bestMs)) return "";
          const bestIso =
            bestMs === taskStartMs ? t.startAt : stepMs >= sMs ? t.stepStartAt : t.scheduledAt;
          return formatTime(bestIso);
        })(),
        reports: details.get(t.id) || [],
        get draft() {
          return drafts.get(draftKey()) || "";
        },
        set draft(value) {
          const key = draftKey();
          if (value) drafts.set(key, value);
          else drafts.delete(key);
        },
      };
      return row;
    });
    attachRunSteps(rows);
    const day = Date.parse(data.today + "T00:00:00+09:00");
    const grouped = new Map();
    for (const row of rows) {
      const id = row.raw.scheduleId;
      if (!id) continue;
      if (!grouped.has(id)) grouped.set(id, []);
      grouped.get(id).push(row);
    }
    plans.length = 0;
    for (const schedule of data.schedules) {
      const all = (grouped.get(schedule.id) || []).sort((a, b) =>
        a.raw.scheduledAt.localeCompare(b.raw.scheduledAt),
      );
      const today = all.filter(
        (r) =>
          Date.parse(r.raw.scheduledAt) >= day &&
          Date.parse(r.raw.scheduledAt) < day + 86400000,
      );
      const past = all
        .filter((r) => Date.parse(r.raw.scheduledAt) < day)
        .reverse();
      plans.push({
        ...schedule,
        creator: schedule.assignedToOwner
          ? humanAssigneeIndex(
              schedule.assignedToMe,
              schedule.assigneeUserId,
              schedule.projectId,
              schedule.assigneeUserName,
            )
          : agentIndexes.get(schedule.assigneeAgentId ?? schedule.createdBy),
        when: scheduleText(schedule),
        today,
        runs: [...today, ...past],
        tag: projectLabel(schedule.projectId),
      });
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    rowsById = byId;
    // The authenticated board already scopes this snapshot and its dependency IDs.
    downstreamByTask = new Map();
    for (const row of byId.values()) {
      if (!["pending", "in_progress", "waiting_for_input"].includes(row.raw.status)) continue;
      for (const id of new Set(row.raw.dependencyIds)) {
        if (id === row.id || !byId.has(id)) continue;
        if (!downstreamByTask.has(id)) downstreamByTask.set(id, []);
        downstreamByTask.get(id).push(row);
      }
    }
    const dueNow = snapshotTime.getTime();
    clearTimeout(ownerTodoTimer);
    nextStartBoundaryAt = Infinity;
    const ownerTodos = [];
    for (const row of rows) {
      if (row.raw.status !== "pending") continue;
      const startMs = Math.max(
        row.raw.scheduledAt ? Date.parse(row.raw.scheduledAt) : -Infinity,
        row.raw.stepStartAt ? Date.parse(row.raw.stepStartAt) : -Infinity,
        row.raw.startAt ? Date.parse(row.raw.startAt) : -Infinity,
      );
      if (Number.isFinite(startMs) && startMs > dueNow && startMs < nextStartBoundaryAt) {
        nextStartBoundaryAt = startMs;
      }
      if (
        !row.raw.assignedToMe ||
        row.raw.blockedBy.length ||
        row.raw.hasPrivateBlocker ||
        row.raw.canEdit === false ||
        !inTodoScope(row)
      ) continue;
      if (Number.isFinite(startMs) && startMs > dueNow) continue;
      ownerTodos.push({
        ...row,
        ownerTodo: true,
        questionKey: "owner-" + row.id,
        questionBody: row.raw.description || "",
      });
    }
    if (Number.isFinite(nextStartBoundaryAt)) {
      ownerTodoTimer = setTimeout(() => {
        if (data && !editingBoard()) {
          const active = detailIsOpen() ? findTask(location.hash.split("/")[1]) : null;
          const prevSig = detailSignature(active);
          apply(data);
          refresh();
          if (active) {
            const fresh = findTask(active.id);
            if (fresh && detailSignature(fresh) !== prevSig) showDetail(fresh);
          }
        }
      }, Math.min(Math.max(250, nextStartBoundaryAt - dueNow + 250), 3_600_000));
    }
    questions = rankQuestions(
      [
        ...rows.filter((r) =>
          r.k === 2 &&
          r.raw.latestKind === "question" &&
          r.raw.canReply !== false &&
          inTodoScope(r),
        ),
        ...ownerTodos,
      ],
      downstreamByTask, data.today,
    );
    for (const reply of replies) {
      const row = byId.get(reply.taskId);
      if (row?.raw.latestKind === "question" && reply.sequence < row.raw.version &&
          (!row.previousReview || row.previousReview.sequence < reply.sequence))
        row.previousReview = reply;
      if (row && reply.sequence <= row.raw.version)
        questions.push({
          ...row,
          text: escapeHtml(reply.question),
          questionBody: reply.question,
          questionKey: `${row.id}-reply-${reply.sequence}`,
          time: formatTime(reply.askedAt),
          reply: reply.body,
          actedByName: reply.actedByName,
          reviewDecision: reply.reviewDecision,
          permissionDecision: reply.permissionDecision,
        });
    }
  }
  function setDate() {
    const todayText = dateFormatter.format(new Date());
    document.querySelectorAll(".title time").forEach((el) => {
      if (el.textContent !== todayText) el.textContent = todayText;
    });
  }
  function initialPanel(kind = "list") {
    if (initialError) {
      return '<div class="empty board-load" role="alert">タスクを取得できませんでした。<button type="button" data-board-retry>再読み込み</button></div>';
    }
    const loader = window.takaLoading;
    if (loader) {
      if (kind === "board") return loader.taskBoard();
      if (kind === "schedules") return loader.scheduleList();
      if (kind === "dependencies") return loader.dependencyView();
      if (kind === "create") return loader.createForm();
      return loader.taskList();
    }
    return '<div class="empty board-load" role="status">タスクを読み込んでいます…</div>';
  }
  function showTodoLoading() {
    const state = data ? "ready" : initialError ? "error" : "loading";
    const cards = $("#cards");
    if (cards.dataset.todoState === state) return state !== "ready";
    cards.dataset.todoState = state;
    const busy = state === "loading";
    $("#page-todo").toggleAttribute("data-todo-loading", busy);
    const status = $("#todo-load-status");
    status.textContent = busy ? status.dataset.message : "";
    if (busy) {
      cards.setAttribute("aria-busy", "true");
      cards.replaceChildren($("#todo-loading-template").content.cloneNode(true));
    } else {
      cards.removeAttribute("aria-busy");
      if (state === "error") cards.innerHTML = initialPanel();
    }
    return state !== "ready";
  }
  let boardRefreshFailed = false;
  function failure(saved = false) {
    if (!data) {
      initialError = true;
      preferences.boardSettingsState(true);
      refresh();
      showNoticePresence();
      return;
    }
    boardRefreshFailed = true;
    if ($("#page-todo[data-todo-compact], #cards .todo-empty-card")) renderTodo();
    const el = $("#load-state");
    el.hidden = false;
    el.innerHTML =
      (saved ? "保存しました。表示を更新できませんでした。" : "タスクを更新できませんでした。") +
      '<button type="button" data-board-retry>再読み込み</button>';
  }
  let notices = [];
  let latestNoticeProjection = "";
  // A read started before an acknowledgement or undo can only update other panels.
  let noticeVersion = 0;
  let closeNoticeUndo;
  function offerNoticeUndo(notice) {
    closeNoticeUndo?.();
    const bar = document.createElement("div");
    bar.className = "notice-undo";
    bar.innerHTML = `<span role="status">確認済み</span><button type="button">${icon("M9 5l-6 6 6 6M4 11h10a6 6 0 0 1 6 6v2")}元に戻す</button>`;
    const text = bar.querySelector("span");
    const undo = bar.querySelector("button");
    const {kind,taskId,eventId} = notice;
    const dismiss = () => {
      clearTimeout(timer);
      bar.remove();
      if (closeNoticeUndo === dismiss) closeNoticeUndo = null;
      window.removeEventListener("hashchange",dismiss);
    };
    const expire = () => {
      if (!bar.contains(document.activeElement) && !undo.disabled) dismiss();
    };
    let timer = setTimeout(expire,8000);
    bar.onfocusout = () => {
      clearTimeout(timer);
      timer = setTimeout(expire,8000);
    };
    undo.onclick = async () => {
      if (undo.disabled) return;
      undo.disabled = true;
      try {
        await api("todo-notices","POST",{kind,taskId,eventId,read:false});
        noticeVersion++;
        lastBoardEtag = "";
        dismiss();
        // Re-read eligibility. A resolved or expired notice must not reappear.
        await activeBoardRead?.result;
        await sync(true);
      } catch (error) {
        text.textContent = error.message;
        undo.disabled = false;
        clearTimeout(timer);
        timer = setTimeout(expire,8000);
      }
    };
    window.addEventListener("hashchange",dismiss);
    document.body.append(bar);
    closeNoticeUndo = dismiss;
  }
  const noticeKey = (n) => [n.kind, n.taskId, n.eventId].join(":");
  const dedicatedNoticePage = () => $("#notice-page-list").contains($("#todo-notices"));
  let todoNoticesExpanded = false;
  function showNoticePresence() {
    const panel = $("#todo-notices");
    const dedicated = dedicatedNoticePage();
    const count = notices.length;
    panel.hidden = !count;
    if (!count && !dedicated) panel.open = false;
    if (dedicated) panel.open = true;
    showMorning(data, showNoticePresence);
    const unread = count + ($("#morning-report").hidden ? 0 : 1);
    const badge = $("#mobile-notice-count");
    const total = $("#notice-unread");
    total.hidden = !unread;
    total.textContent = "未確認 " + unread + "件";
    badge.hidden = !unread;
    badge.textContent = unread > 99 ? "99+" : unread;
    $("#mobile-notices-link").setAttribute("aria-label", unread ? `お知らせ 未確認 ${unread}件` : "お知らせ");
    const status = $("#notice-page-status");
    const listHost = $("#notice-page-list");
    const loadingNotices = dedicated && !data && !initialError;
    let skeleton = listHost.querySelector("[data-notice-skeleton]");
    if (loadingNotices) {
      if (!skeleton) {
        skeleton = document.createElement("div");
        skeleton.dataset.noticeSkeleton = "";
        skeleton.innerHTML = window.takaLoading
          ? window.takaLoading.taskList("お知らせを読み込んでいます…", 3)
          : '<div class="empty board-load" role="status">お知らせを読み込んでいます…</div>';
        listHost.append(skeleton);
      }
      status.hidden = true;
    } else {
      skeleton?.remove();
      status.hidden = !dedicated || !!unread;
      const message = initialError
        ? "お知らせを取得できませんでした"
        : "新しいお知らせはありません";
      if (status.textContent !== message) status.textContent = message;
    }
  }
  function placeTodoNotices(panel) {
    const anchor = $("#deck-status");
    if (panel.previousElementSibling === anchor) return;
    const focused = panel.contains(document.activeElement) ? document.activeElement : null;
    anchor.after(panel);
    focused?.focus({ preventScroll: true });
  }
  function setNoticeDestination(dedicated) {
    if (dedicated === dedicatedNoticePage()) return;
    const panel = $("#todo-notices");
    if (dedicated) {
      todoNoticesExpanded = panel.open;
      $("#notice-page-list").append(panel);
    } else {
      placeTodoNotices(panel);
      panel.open = todoNoticesExpanded;
    }
    panel.querySelectorAll("li a").forEach((a) => {
      a.hash = `#${dedicated ? "notices" : "tasks"}/${a.hash.split("/")[1]}`;
    });
    showNoticePresence();
  }
  function noticeReturnFocus(panel) {
    if (dedicatedNoticePage())
      return currentPage === "notices" && !detailIsOpen() ? $("#notice-heading") : null;
    return currentPage === "todo" && !detailIsOpen()
      ? panel.hidden ? $("#page-todo") : panel.querySelector("summary")
      : null;
  }
  function renderNotices(items) {
    const projection = JSON.stringify(items);
    if (projection === latestNoticeProjection) {
      showNoticePresence();
      return;
    }
    latestNoticeProjection = projection;
    notices = items;
    const panel = $("#todo-notices");
    const list = panel.querySelector("ul");
    const focused = document.activeElement;
    const focusedKey = list.contains(focused) && focused.closest("li")?.dataset.noticeKey;
    const focusedKind = focused?.matches("a") ? "a" : "button";
    showNoticePresence();
    panel.querySelector("summary b").textContent = items.length;
    const labels = {
      available: "引き受け候補になりました。",
      reserved: "担当予定のAIが引き受けられます。",
      owner: "自分で着手できます。",
      scheduled: "実行予定の時刻を待っています。",
      intake: "担当の振り分けを待っています。",
      unavailable: "引き受け可能なAIがいません。",
    };
    const noticeKindMeta = (kind) => {
      if (kind === "instruction_proposal") {
        return {
          kind: "instruction_proposal",
          tone: "learning",
          label: "AIへの指示の改善",
          path: "M12 3l1.9 4.6L19 9.5l-4.2 3.2 1.4 4.8L12 14.8 7.8 17.5l1.4-4.8L5 9.5l5.1-1.9Z",
        };
      }
      if (kind === "instruction_auto_applied") {
        return {
          kind: "instruction_auto_applied",
          tone: "learning-applied",
          label: "AIへの指示を自動更新",
          path: "M9 12l2 2 4-4M12 22c5.5 0 10-4.5 10-10S17.5 2 12 2 2 6.5 2 12s4.5 10 10 10Z",
        };
      }
      if (kind === "stalled") {
        return {
          kind: "stalled",
          tone: "stalled",
          label: "作業の停滞",
          path: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
        };
      }
      return {
        kind: "dependency",
        tone: "ready",
        label: "先行タスク完了",
        path: "M5 3v10a4 4 0 0 0 4 4h10m-4-4 4 4-4 4M10 7l3 3 6-6",
      };
    };
    const renderNoticeBadge = (meta, subLabel = "") => `<div class="notice-meta">
      <span class="notice-kind ${meta.tone}" data-notice-type="${meta.kind}">${icon(meta.path)}<span>${meta.label}</span></span>
      ${subLabel ? `<span class="notice-kind-sub">${escapeHtml(subLabel)}</span>` : ""}
    </div>`;
    list.innerHTML = items.map((item, i) => {
      const taskLabel = (item.taskNumber ? "#" + Number(item.taskNumber) + " " : "") + item.title;
      const taskHref = escapeHtml(link({ id: item.taskId }, dedicatedNoticePage() ? "notices" : "tasks"));
      if (item.kind === "instruction_proposal") {
        const meta = noticeKindMeta(item.kind);
        const target = `${item.projectName || "ボード全体"} / ${item.hookLabel}`;
        const summary = (item.policy || item.reason || "").replace(/\s+/gu, " ").trim();
        const note = `${target} — ${summary}`;
        return `<li data-notice-key="${escapeHtml(noticeKey(item))}" data-notice-kind="${meta.kind}">
          ${renderNoticeBadge(meta, item.fallbackReason ? "自動反映見送り" : "")}
          <a href="${taskHref}">${escapeHtml(taskLabel)}</a>
          <p>${escapeHtml(note)}</p>
          <button type="button" data-instruction-review="${i}" aria-label="修正方針を確認する：${escapeHtml(item.title)}" title="修正方針を確認する">${icon("M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z")}<span>確認する</span></button>
        </li>`;
      }
      if (item.kind === "instruction_auto_applied") {
        const meta = noticeKindMeta(item.kind);
        const target = `${item.projectName || "ボード全体"} / ${item.hookLabel}`;
        const ver = item.appliedVersion ? `v${Number(item.appliedVersion)}` : "";
        const note = `${target} — ${item.reason}`;
        return `<li data-notice-key="${escapeHtml(noticeKey(item))}" data-notice-kind="${meta.kind}">
          ${renderNoticeBadge(meta, ver)}
          <a href="${taskHref}">${escapeHtml(taskLabel)}</a>
          <p>${escapeHtml(note)} <button type="button" class="notice-inline-action" data-instruction-review="${i}">内容・取消</button></p>
          <button type="button" data-todo-read="${i}" aria-label="確認済みにする：${escapeHtml(item.title)}" title="確認済みにする">${icon("M5 12l4 4L19 6")}<span>確認済みにする</span></button>
        </li>`;
      }
      const meta = noticeKindMeta(item.kind);
      const depLabel = item.eligibility === "owner" && item.assignee && item.assignee !== "自分"
        ? `${escapeHtml(item.assignee)}が着手できます。`
        : labels[item.eligibility];
      return `<li data-notice-key="${escapeHtml(noticeKey(item))}" data-notice-kind="${meta.kind}">
      ${renderNoticeBadge(meta)}
      <a href="${taskHref}">${escapeHtml(item.title)}</a>
      <p>${item.kind === "stalled" ? (item.minutes === 60 ? "1時間以上、進捗の報告がありません。" : `次の報告予定（${Number(item.minutes)}分）を過ぎています。`) : depLabel}</p>
      <button type="button" data-todo-read="${i}" aria-label="確認済みにする：${escapeHtml(item.title)}" title="確認済みにする">${icon("M5 12l4 4L19 6")}<span>確認済みにする</span></button>
    </li>`;
    }).join("");
    if (focusedKey) {
      const replacement = [...list.children].find((li) => li.dataset.noticeKey === focusedKey)?.querySelector(focusedKind);
      (replacement || noticeReturnFocus(panel))?.focus({ preventScroll: true });
    }
  }
  let learningDialog;
  let learningDialogSeq = 0;
  function ensureLearningDialog() {
    if (learningDialog) return learningDialog;
    learningDialog = document.createElement("dialog");
    learningDialog.id = "instruction-learning-dialog";
    learningDialog.className = "instruction-learning-dialog";
    learningDialog.setAttribute("aria-labelledby", "instruction-learning-dialog-title");
    learningDialog.innerHTML = `<form class="learning-dialog-form" data-learning-form novalidate>
      <div class="learning-dialog-head">
        <h2 id="instruction-learning-dialog-title" tabindex="-1">AIへの指示の修正方針</h2>
        <button type="button" class="learning-dialog-close" data-learning-close aria-label="閉じる">${icon("M6 6l12 12M18 6L6 18")}</button>
      </div>
      <div class="learning-dialog-body" data-learning-body></div>
      <p class="learning-dialog-progress sr-only taka-sr-only" role="status" data-learning-progress></p>
      <div class="learning-dialog-actions" data-learning-actions></div>
    </form>`;
    document.body.append(learningDialog);
    learningDialog.addEventListener("cancel", (event) => {
      if (learningDialog.dataset.busy === "true") event.preventDefault();
    });
    learningDialog.querySelector("[data-learning-close]").onclick = () => {
      if (learningDialog.dataset.busy !== "true") learningDialog.close();
    };
    return learningDialog;
  }
  async function openInstructionLearningDialog(notice, trigger) {
    const dialog = ensureLearningDialog();
    const ticket = ++learningDialogSeq;
    const formEl = dialog.querySelector("[data-learning-form]");
    const titleEl = dialog.querySelector("#instruction-learning-dialog-title");
    const headCloseBtn = dialog.querySelector("[data-learning-close]");
    const bodyEl = dialog.querySelector("[data-learning-body]");
    const progressEl = dialog.querySelector("[data-learning-progress]");
    const actionsEl = dialog.querySelector("[data-learning-actions]");
    const isPending = notice.kind === "instruction_proposal";
    const setButtonLoading = (button, isBusy, busyLabel) => {
      if (window.takaLoading?.setButtonBusy) {
        window.takaLoading.setButtonBusy(button, isBusy, busyLabel);
      } else {
        button.classList.add("taka-busy-btn");
        button.dataset.busy = isBusy ? "true" : "false";
        button.disabled = Boolean(isBusy);
        if (isBusy) button.setAttribute("aria-busy", "true");
        else button.removeAttribute("aria-busy");
      }
    };
    titleEl.textContent = isPending ? "AIへの指示の修正方針" : "AIへの指示の自動更新";
    formEl.onsubmit = null;
    delete dialog.dataset.busy;
    bodyEl.replaceChildren();
    actionsEl.replaceChildren();
    actionsEl.classList.remove("learning-dialog-actions--decision");
    headCloseBtn.disabled = false;
    progressEl.textContent = "";
    if (window.takaLoading) {
      bodyEl.innerHTML = window.takaLoading.dialogBody("内容を読み込んでいます…", "learning");
    } else {
      const loading = document.createElement("p");
      loading.className = "learning-dialog-loading";
      loading.textContent = "内容を読み込んでいます…";
      bodyEl.append(loading);
    }
    let submitting = false;
    dialog.oncancel = (event) => {
      if (submitting) event.preventDefault();
    };
    dialog.onclose = () => {
      submitting = false;
      delete dialog.dataset.busy;
      headCloseBtn.disabled = false;
      formEl.onsubmit = null;
      if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
      else noticeReturnFocus($("#todo-notices"))?.focus({ preventScroll: true });
    };
    if (!dialog.open) dialog.showModal();
    titleEl.focus({ preventScroll: true });

    async function loadDetail() {
      const detail = await api("instructions/learning/proposals/" + encodeURIComponent(notice.proposalId));
      if (ticket !== learningDialogSeq || !dialog.open) return;
      renderDialogDetail(detail);
    }

    function renderDialogDetail(detail) {
      formEl.onsubmit = null;
      delete dialog.dataset.busy;
      bodyEl.replaceChildren();
      actionsEl.replaceChildren();
      actionsEl.classList.remove("learning-dialog-actions--decision");
      headCloseBtn.disabled = false;
      progressEl.textContent = "";

      const meta = document.createElement("div");
      meta.className = "learning-dialog-meta";
      const scopeChip = document.createElement("span");
      scopeChip.className = "learning-chip";
      scopeChip.textContent = detail.projectName || "ボード全体";
      const hookChip = document.createElement("span");
      hookChip.className = "learning-chip";
      hookChip.textContent = detail.hookLabel;
      meta.append(scopeChip, hookChip);
      if (detail.appliedVersion) {
        const verChip = document.createElement("span");
        verChip.className = "learning-chip";
        verChip.textContent = "v" + detail.appliedVersion;
        meta.append(verChip);
      }

      const sourceLine = document.createElement("p");
      sourceLine.className = "learning-dialog-source";
      sourceLine.textContent = "元タスク：" + (detail.taskNumber ? "#" + detail.taskNumber + " " : "") + detail.taskTitle;

      const reasonBlock = document.createElement("div");
      reasonBlock.className = "learning-dialog-section";
      const reasonHeading = document.createElement("strong");
      reasonHeading.textContent = "抽出された指摘・理由";
      const reasonText = document.createElement("p");
      reasonText.textContent = detail.reason;
      reasonBlock.append(reasonHeading, reasonText);

      bodyEl.append(meta, sourceLine, reasonBlock);

      if (detail.fallbackReason) {
        const warn = document.createElement("p");
        warn.className = "learning-dialog-warn";
        warn.textContent = detail.fallbackReason;
        bodyEl.append(warn);
      }
      if (detail.projectArchived) {
        const warn = document.createElement("p");
        warn.className = "learning-dialog-warn";
        warn.textContent = "対象のプロジェクトはアーカイブ済みのため反映・取消はできません。";
        bodyEl.append(warn);
      }
      if (detail.status === "pending" && !detail.eligible) {
        const warn = document.createElement("p");
        warn.className = "learning-dialog-warn";
        warn.textContent = "修正方針のAI反映は Premium・Apex プランで利用できます。不要であれば却下してください。";
        bodyEl.append(warn);
      }

      if (detail.status === "pending") {
        const policyMax = detail.policyMaxLength || 1000;
        const policySection = document.createElement("div");
        policySection.className = "learning-dialog-section";
        const policyHead = document.createElement("div");
        policyHead.className = "learning-dialog-field-head";
        const policyLabel = document.createElement("label");
        policyLabel.htmlFor = "learning-policy-text";
        policyLabel.textContent = "修正方針（編集可）";
        const counter = document.createElement("small");
        const updateCount = () => {
          counter.textContent = `${textarea.value.trim().length} / ${policyMax} 文字`;
        };
        const textarea = document.createElement("textarea");
        textarea.id = "learning-policy-text";
        textarea.rows = 5;
        textarea.maxLength = policyMax;
        textarea.value = detail.policy;
        textarea.oninput = updateCount;
        updateCount();
        policyHead.append(policyLabel, counter);
        policySection.append(policyHead, textarea);
        bodyEl.append(policySection);

        const hint = document.createElement("p");
        hint.className = "learning-dialog-hint";
        hint.textContent = "承認すると、最新の「AIへの指示」を読み込んだうえで、この方針に合わせて AI がルールを更新します。";
        bodyEl.append(hint);

        // Unify approval/rejection buttons and busy loading with the task review decision UI.
        const approveBlocked = Boolean(detail.projectArchived || !detail.eligible);
        const choices = document.createElement("div");
        choices.className = "review-decision__choices review-decision__choices--buttons";
        choices.setAttribute("role", "group");
        choices.setAttribute("aria-label", "方針の確認");
        let busy = false;

        const rejectBtn = document.createElement("button");
        rejectBtn.type = "button";
        rejectBtn.className = "review-decision__btn taka-busy-btn";
        rejectBtn.dataset.learningDecision = "reject";
        rejectBtn.innerHTML = '<span class="taka-busy-label">却下</span>';

        const approveBtn = document.createElement("button");
        approveBtn.type = "button";
        approveBtn.className = "review-decision__btn taka-busy-btn";
        approveBtn.dataset.learningDecision = "approve";
        approveBtn.disabled = approveBlocked;
        approveBtn.innerHTML = '<span class="taka-busy-label">承認</span>';

        choices.append(rejectBtn, approveBtn);

        const setBusy = (isBusy, activeBtn, busyLabel = "") => {
          busy = isBusy;
          submitting = isBusy;
          if (isBusy) dialog.dataset.busy = "true";
          else delete dialog.dataset.busy;
          rejectBtn.disabled = isBusy;
          approveBtn.disabled = isBusy || approveBlocked;
          textarea.disabled = isBusy;
          headCloseBtn.disabled = isBusy;
          if (activeBtn) {
            setButtonLoading(activeBtn, isBusy, busyLabel);
            if (!isBusy && activeBtn === approveBtn) approveBtn.disabled = approveBlocked;
          }
          progressEl.textContent = isBusy ? busyLabel : "";
        };

        formEl.onsubmit = (event) => event.preventDefault();

        approveBtn.onclick = async () => {
          if (busy || approveBlocked) return;
          const policy = textarea.value.trim();
          if (!policy || policy.length > policyMax) {
            window.takaToast?.error(`修正方針は 1〜${policyMax} 文字で入力してください。`, {
              source: "learning-dialog",
            });
            textarea.focus({ preventScroll: true });
            return;
          }
          const busyLabel = "AIが方針に合わせてルールを更新しています…";
          setBusy(true, approveBtn, busyLabel);
          try {
            await api(`instructions/learning/proposals/${encodeURIComponent(detail.id)}/decision`, "POST", {
              decision: "approve",
              policy,
            });
            busy = false;
            noticeVersion++;
            renderNotices(notices.filter(item => noticeKey(item) !== noticeKey(notice)));
            if (ticket === learningDialogSeq && dialog.open) {
              submitting = false;
              delete dialog.dataset.busy;
              progressEl.textContent = "";
              dialog.close();
            }
            window.takaToast?.success("AIへの指示を更新しました。", { source: "learning-dialog" });
            void syncAfterSave();
          } catch (error) {
            // Keep the edited policy draft intact so the user can adjust or retry directly.
            if (ticket === learningDialogSeq && dialog.open) {
              setBusy(false, approveBtn, busyLabel);
              window.takaToast?.error(error?.message || "反映できませんでした。", {
                source: "learning-dialog",
              });
            }
          }
        };

        rejectBtn.onclick = async () => {
          if (busy) return;
          const busyLabel = "却下しています…";
          setBusy(true, rejectBtn, busyLabel);
          try {
            await api(`instructions/learning/proposals/${encodeURIComponent(detail.id)}/decision`, "POST", {
              decision: "reject",
            });
            busy = false;
            noticeVersion++;
            renderNotices(notices.filter(item => noticeKey(item) !== noticeKey(notice)));
            if (ticket === learningDialogSeq && dialog.open) {
              submitting = false;
              delete dialog.dataset.busy;
              progressEl.textContent = "";
              dialog.close();
            }
            window.takaToast?.success("修正方針を却下しました。", { source: "learning-dialog" });
            void syncAfterSave();
          } catch (error) {
            if (ticket === learningDialogSeq && dialog.open) {
              setBusy(false, rejectBtn, busyLabel);
              window.takaToast?.error(error?.message || "却下できませんでした。", {
                source: "learning-dialog",
              });
            }
          }
        };

        actionsEl.classList.add("learning-dialog-actions--decision");
        actionsEl.append(choices);
        return;
      }

      if (detail.status === "auto_applied") {
        const policySection = document.createElement("div");
        policySection.className = "learning-dialog-section";
        const policyLabel = document.createElement("strong");
        policyLabel.textContent = "適用した修正方針";
        const policyText = document.createElement("p");
        policyText.textContent = detail.policy;
        policySection.append(policyLabel, policyText);
        bodyEl.append(policySection);

        const beforeSection = document.createElement("div");
        beforeSection.className = "learning-dialog-section";
        const beforeLabel = document.createElement("strong");
        beforeLabel.textContent = "自動更新前のルール";
        const beforePre = document.createElement("pre");
        beforePre.className = "learning-diff-box";
        beforePre.textContent = detail.previousInstructions || "（未設定）";
        beforeSection.append(beforeLabel, beforePre);
        bodyEl.append(beforeSection);

        const afterSection = document.createElement("div");
        afterSection.className = "learning-dialog-section";
        const afterLabel = document.createElement("strong");
        afterLabel.textContent = "自動更新後のルール";
        const afterPre = document.createElement("pre");
        afterPre.className = "learning-diff-box";
        afterPre.textContent = detail.appliedInstructions || "（未設定）";
        afterSection.append(afterLabel, afterPre);
        bodyEl.append(afterSection);

        if (!detail.canRevert && !detail.projectArchived) {
          const note = document.createElement("p");
          note.className = "learning-dialog-warn";
          note.textContent = "自動反映の後に別の更新があるため、ここからは自動で取り消せません。AIへの指示の変更履歴から確認してください。";
          bodyEl.append(note);
        }

        let busy = false;
        const revertBlocked = !detail.canRevert || detail.projectArchived;
        const ackBtn = document.createElement("button");
        ackBtn.type = "button";
        ackBtn.className = "learning-btn-primary taka-busy-btn";
        ackBtn.innerHTML = '<span class="taka-busy-label">確認済みにする</span>';

        const revertBtn = document.createElement("button");
        revertBtn.type = "button";
        revertBtn.className = "learning-btn-danger taka-busy-btn";
        revertBtn.innerHTML = '<span class="taka-busy-label">この反映を取り消す</span>';
        revertBtn.disabled = revertBlocked;

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "learning-btn-ghost";
        closeBtn.textContent = "閉じる";
        closeBtn.onclick = () => {
          if (!busy) dialog.close();
        };

        const setBusy = (isBusy, activeBtn, busyLabel = "") => {
          busy = isBusy;
          submitting = isBusy;
          if (isBusy) dialog.dataset.busy = "true";
          else delete dialog.dataset.busy;
          ackBtn.disabled = isBusy;
          revertBtn.disabled = isBusy || revertBlocked;
          closeBtn.disabled = isBusy;
          headCloseBtn.disabled = isBusy;
          if (activeBtn) {
            setButtonLoading(activeBtn, isBusy, busyLabel);
            if (!isBusy && activeBtn === revertBtn) revertBtn.disabled = revertBlocked;
          }
          progressEl.textContent = isBusy ? busyLabel : "";
        };

        ackBtn.onclick = async () => {
          if (busy) return;
          const busyLabel = "確認済みにしています…";
          setBusy(true, ackBtn, busyLabel);
          try {
            await api("todo-notices", "POST", {
              taskId: notice.taskId,
              eventId: notice.eventId,
              kind: "instruction_auto_applied",
            });
            busy = false;
            noticeVersion++;
            renderNotices(notices.filter(item => noticeKey(item) !== noticeKey(notice)));
            if (ticket === learningDialogSeq && dialog.open) {
              submitting = false;
              delete dialog.dataset.busy;
              progressEl.textContent = "";
              dialog.close();
            }
            window.takaToast?.success("確認済みにしました。", { source: "learning-dialog" });
            void syncAfterSave();
          } catch (error) {
            if (ticket === learningDialogSeq && dialog.open) {
              window.takaToast?.error(error?.message || "確認済みにできませんでした。", {
                source: "learning-dialog",
              });
              setBusy(false, ackBtn, busyLabel);
            }
          }
        };

        revertBtn.onclick = async () => {
          if (busy || revertBlocked) return;
          const busyLabel = "反映を取り消しています…";
          setBusy(true, revertBtn, busyLabel);
          try {
            await api(`instructions/learning/proposals/${encodeURIComponent(detail.id)}/decision`, "POST", {
              decision: "revert",
            });
            busy = false;
            noticeVersion++;
            renderNotices(notices.filter(item => noticeKey(item) !== noticeKey(notice)));
            if (ticket === learningDialogSeq && dialog.open) {
              submitting = false;
              delete dialog.dataset.busy;
              progressEl.textContent = "";
              dialog.close();
            }
            window.takaToast?.success("自動反映を取り消しました。", { source: "learning-dialog" });
            void syncAfterSave();
          } catch (error) {
            if (ticket === learningDialogSeq && dialog.open) {
              window.takaToast?.error(error?.message || "取り消せませんでした。", {
                source: "learning-dialog",
              });
              setBusy(false, revertBtn, busyLabel);
            }
          }
        };

        actionsEl.append(ackBtn, revertBtn, closeBtn);
        return;
      }

      const resolved = document.createElement("p");
      resolved.className = "learning-dialog-source";
      resolved.textContent = "この項目はすでに処理されています。";
      bodyEl.append(resolved);
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "learning-btn-ghost";
      closeBtn.textContent = "閉じる";
      closeBtn.onclick = () => dialog.close();
      actionsEl.append(closeBtn);
    }

    try {
      await loadDetail();
    } catch (error) {
      if (ticket !== learningDialogSeq || !dialog.open) return;
      bodyEl.replaceChildren();
      const loadErr = document.createElement("p");
      loadErr.className = "learning-dialog-error";
      loadErr.setAttribute("role", "alert");
      loadErr.textContent = error?.message || "内容を取得できませんでした。";
      bodyEl.append(loadErr);
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "learning-btn-ghost";
      closeBtn.textContent = "閉じる";
      closeBtn.onclick = () => dialog.close();
      actionsEl.append(closeBtn);
    }
  }
  function removeReadNotice(notice) {
    noticeVersion++;
    lastBoardEtag = "";
    renderNotices(notices.filter(item => noticeKey(item) !== noticeKey(notice)));
  }

  // Use the Todo eligibility calculation (start time, dependencies, project
  // preferences and permissions). Rebuild it from current rows before writing.
  function morningItems() {
    const own = questions.filter(row => row.ownerTodo && row.raw.assignedToMe &&
      !row.raw.sharedProject && !row.raw.paused && !drafts.has("owner:" + row.id));
    const tasks = new Set(data.tasks.filter(t => !t.sharedProject).map(t => t.id));
    return [
      ...own.map(({raw}) => ({
        kind: "owner", id: raw.id, title: raw.title, assignmentVersion: raw.assignmentVersion,
        speaker: "自分の Todo", text: "自分の Todo です。",
      })),
      ...notices.filter(n => tasks.has(n.taskId) && ["stalled", "dependency"].includes(n.kind))
        .map(n => ({
          kind: n.kind, id: n.taskId, title: n.title, eventId: n.eventId,
          speaker: "お知らせ", text: n.kind === "stalled" ? "作業が停滞しています。" : "先行タスクが完了しました。",
        })),
    ];
  }

  let morningBusy = false;
  async function saveMorningItem(board, item) {
    if (morningBusy || sending || boardRefreshFailed || !board || board !== data?.boardId ||
        !morningItems().some(n => n.kind === item.kind && n.id === item.id &&
          n.assignmentVersion === item.assignmentVersion && n.eventId === item.eventId))
      throw Error("状況が変わりました。朝の報告を開き直してください。");
    morningBusy = true;
    try {
      if (item.kind === "owner") {
        await api(item.id + "/owner-complete", "POST", { assignmentVersion: item.assignmentVersion });
      } else {
        const notice = { taskId: item.id, eventId: item.eventId, kind: item.kind };
        await api("todo-notices", "POST", notice);
        if (board === data?.boardId) removeReadNotice(notice);
      }
      if (board === data?.boardId) await syncAfterSave();
    } finally {
      morningBusy = false;
    }
  }

  async function acknowledgeNotice(event) {
    const reviewButton = event.target.closest("button[data-instruction-review]");
    if (reviewButton && !reviewButton.disabled) {
      const notice = notices[Number(reviewButton.dataset.instructionReview)];
      if (notice) void openInstructionLearningDialog(notice, reviewButton);
      return;
    }
    const button = event.target.closest("button[data-todo-read]");
    if (!button || button.disabled) return;
    const notice = notices[Number(button.dataset.todoRead)];
    if (!notice) return;
    const { taskId, eventId, kind } = notice;
    const source = location.hash;
    const board = data?.boardId;
    button.disabled = true;
    try {
      await api("todo-notices", "POST", { taskId, eventId, kind });
      if (board !== data?.boardId) return;
      const hadFocus = document.activeElement === button || document.activeElement === document.body;
      removeReadNotice(notice);
      if (location.hash === source) offerNoticeUndo(notice);
      if (hadFocus && document.activeElement === document.body) {
        const panel = $("#todo-notices");
        noticeReturnFocus(panel)?.focus({ preventScroll: true });
      }
      void sync();
    } catch (error) {
      button.disabled = false;
      window.takaToast?.error(error.message || "確認済みにできませんでした。", {
        source: "todo-notices",
      });
    }
  }
  let hayatePoll, activeBoardRead, pullRefresh;
  function editingBoard() {
    return sending ||
      $(".voice-active, #request-editor[open], .work-dialog[open], .image-editor[open], #instruction-learning-dialog[open], [data-work-controls] details[open]") ||
      document.activeElement?.matches("textarea, .review-decision input, #cards :is(.todo-question-preview, .todo-context) a") ||
      // Replacing the deck during the 500ms hold detaches the popup anchor.
      $("#cards [data-skip-hold], .later-popup[open]") ||
      $("#cards [data-binary-swipe-state]") ||
      $("#cards .outgoing, #cards [data-send-swipe], #cards [data-binary-pending]");
  }
  function syncAfterSave() {
    // A successful write must never be retried or discard another form's draft.
    return sync(true, { saved: true });
  }
  async function syncAfterTaskDeletion(id) {
    // Drop the confirmed deletion even if the next board read fails. The
    // regular refresh can then never navigate back a second time for this id.
    if (data?.tasks.some(t => t.id === id)) {
      apply({ ...data, tasks: data.tasks.filter(t => t.id !== id) });
      lastBoardContent = "";
      lastBoardEtag = "";
      refresh();
    }
    if (detailIsOpen() && dialog.dataset.task === id && location.hash.split("/")[1] === id) goBack();
    return syncAfterSave();
  }
  async function syncAfterAgentDeletion(id) {
    if (await syncAfterSave() !== false || !data?.agents.some(a => a.id === id)) return;
    // Keep the retry banner, but never offer a confirmed deletion as a choice.
    apply({
      ...data,
      agents: data.agents.filter(a => a.id !== id),
      tasks: data.tasks.map(t => t.assignedAgentId === id
        ? { ...t, assignedAgentId: null, assignedAgentName: null, intakeRoutingReason: null }
        : t),
      projects: data.projects.map(p => p.defaults?.agentId === id
        ? { ...p, defaults: { ...p.defaults, agentId: null } }
        : p),
    });
    lastBoardContent = "";
    lastBoardEtag = "";
    refresh();
  }
  async function sync(force = false, { manual = false, saved = false } = {}) {
    if (loading && !force) {
      // A deliberate pull joins the same request as polling or window focus.
      // Its result still goes through the original editing/sending guards.
      if (!manual || !activeBoardRead) return;
      activeBoardRead.manual = true;
      return activeBoardRead.result;
    }
    if (
      !force &&
      (editingBoard() ||
        document.hidden ||
        (!manual && typeof navigator !== "undefined" && navigator.onLine === false) ||
        (currentPage === "settings" && !$("#agent-guide[open]") &&
          (location.hash !== "#agents" ||
            document.querySelector("dialog[open]"))))
    )
      return;
    const read = { manual, saved };
    activeBoardRead = read;
    read.result = fetchSnapshot(force, read);
    return read.result;
  }
  async function fetchSnapshot(force, read) {
    const ticket = ++generation;
    const noticesAtStart = noticeVersion;
    const preflight =
      !data && typeof window !== "undefined" && window.__takaBoardPreflight
        ? window.__takaBoardPreflight
        : null;
    if (preflight) delete window.__takaBoardPreflight;
    if (force) boardAbort?.abort();
    const controller = preflight?.controller ?? new AbortController();
    boardAbort = controller;
    loading = true;
    if (!data && initialError) {
      initialError = false;
      preferences.boardSettingsState(false);
      refresh();
    }
    try {
      const result = await fetchBoardResponse(controller, !force, preflight);
      if (ticket !== generation) return;
      if (!force && editingBoard()) return;
      clearTimeout(hayatePoll);
      lastSyncAt = Date.now();
      if (result.notModified) {
        if (data?.tasks.some((task) => task.hayate === "classifying"))
          hayatePoll = setTimeout(() => sync(), 2000);
        $("#load-state").hidden = true;
        pullRefresh?.recovered();
        const recovered = boardRefreshFailed;
        boardRefreshFailed = false;
        if (nextStartBoundaryAt <= Date.now()) {
          const active = detailIsOpen() ? findTask(location.hash.split("/")[1]) : null;
          const prevSig = detailSignature(active);
          apply(data);
          showNoticePresence();
          setDate();
          refresh();
          if (active) {
            const fresh = findTask(active.id);
            if (fresh && detailSignature(fresh) !== prevSig) showDetail(fresh);
          }
        } else if (recovered) {
          renderTodo();
        }
        return true;
      }
      const snapshot = result.snapshot;
      const { todoNotices = [], ...snapshotContent } = snapshot;
      if (snapshot.tasks.some((task) => task.hayate === "classifying"))
        hayatePoll = setTimeout(() => sync(), 2000);
      if (data && data.boardId !== snapshot.boardId) closeNoticeUndo?.();
      if (noticeVersion === noticesAtStart || data?.boardId !== snapshot.boardId) renderNotices(todoNotices);
      const agentMetaKey = JSON.stringify(snapshotContent.agents);
      const boardContentKey = JSON.stringify({
        ...snapshotContent,
        agents: stripVolatileAgentMeta(snapshotContent.agents),
      });
      $("#load-state").hidden = true;
      pullRefresh?.recovered();
      const recovered = boardRefreshFailed;
      boardRefreshFailed = false;
      if (!force && boardContentKey === lastBoardContent && nextStartBoundaryAt > Date.now()) {
        if (agentMetaKey !== lastAgentMeta) {
          data.agents = snapshotContent.agents;
          lastAgentMeta = agentMetaKey;
          preferences.update(data.agents, data.projects, data.tasks);
          if (location.hash === "#agents" && !document.querySelector("dialog[open]"))
            preferences.route("agents", null, "");
        }
        if (recovered) renderTodo();
        return true;
      }
      const first = !data;
      const active = detailIsOpen() ? findTask(location.hash.split("/")[1]) : null;
      const prevDetailSig = detailSignature(active);
      apply(snapshotContent);
      showNoticePresence();
      setDate();
      lastBoardContent = boardContentKey;
      lastAgentMeta = agentMetaKey;
      refresh();
      if (first) {
        window.takaOutbox?.render?.();
        if (typeof navigator === "undefined" || navigator.onLine !== false) {
          void window.takaOutbox?.flush?.();
        }
        // The initial route is already visible. Hydrate only data-dependent
        // settings or a bookmarked detail without closing an active modal.
        const [target, id, sub] = location.hash.slice(1).split("/");
        if (currentPage === "settings") {
          preferences.route(target, id, "", sub);
        } else if (!planId && id && !document.querySelector("dialog[open]")) {
          const requested = findTask(id);
          if (requested) showDetail(requested);
        }
      } else if (
        location.hash === "#agents" &&
        !document.querySelector("dialog[open]")
      )
        preferences.route("agents", null, "");
      else if (active) {
        const fresh = findTask(active.id);
        if (!fresh) goBack();
        else if (detailSignature(fresh) !== prevDetailSig)
          showDetail(fresh);
      }
      return true;
    } catch {
      if (ticket === generation) {
        if (read.saved || !read.manual || !data) failure(read.saved);
        return false;
      }
    } finally {
      if (boardAbort === controller) boardAbort = null;
      if (ticket === generation) {
        loading = false;
        activeBoardRead = null;
        window.takaPwaStartup?.ready?.();
      }
    }
  }
  function bindReplyOptions(form, row, field, { standalone = false } = {}) {
    // Closing a detail dialog can bind the same Todo form again.
    form.querySelector(".reply-options")?.remove();
    const options = row.raw.replyOptions;
    const previous = form.querySelector(".review-decision");
    const focused =
      previous?.contains(document.activeElement) &&
      document.activeElement.matches?.('input[name="reviewDecision"]')
        ? document.activeElement.value
        : null;
    previous?.remove();
    if (row.raw.latestKind !== "question") return;
    const choices = document.createElement("fieldset");
    choices.className = "review-decision";
    choices.disabled = field.readOnly;
    const legend = document.createElement("legend");
    const type = row.raw.questionType;
    const modes = {
      review: ["成果の確認", { request_changes: "修正依頼", approve: "承認" }],
      permission: ["実行の許可", { deny: "拒否", allow: "許可" }],
      choice: ["方針を選択・編集", {}],
      text: ["回答", {}],
    };
    const [title, decisions] = modes[type] ?? [
      "確認結果", { request_changes: "修正依頼", "": "通常返信", approve: "承認" },
    ];
    const binary = type === "review" || type === "permission";
    legend.textContent = title;
    const buttons = document.createElement("div");
    buttons.className = "review-decision__choices";
    const selected = standalone ? "" : reviewDrafts.get(row.raw.latestEventId) || "";
    const replyPlaceholder = field.dataset.replyPlaceholder ??= field.placeholder;
    const sendLabel = form.querySelector("[data-send-label]");
    const desktopReply = form.closest("#cards") && form.querySelector("button.icon-button[type=submit]");
    const updateField = (value) => {
      const action = value ? decisions[value] : "";
      if (sendLabel) {
        sendLabel.dataset.action = action;
        sendLabel.textContent = todoSendLabel(action);
      } else if (desktopReply) {
        desktopReply.title = action ? todoSendLabel(action) : "返信";
        desktopReply.setAttribute("aria-label", desktopReply.title);
      }
      field.required = !binary && !value;
      field.placeholder = binary
        ? value === "request_changes" ? "修正内容を入力（任意）" : "メモを添える（任意）"
        : type === "choice" ? "候補を選ぶか、別の回答を入力…"
        : type === "text" ? "回答を入力…"
        : value ? "メモを添える（任意）" : replyPlaceholder;
    };
    for (const [value, text] of Object.entries(decisions)) {
      const label = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "reviewDecision";
      radio.value = value;
      radio.required = binary;
      radio.checked = value === selected;
      radio.onchange = () => {
        if (!standalone) {
          if (value) reviewDrafts.set(row.raw.latestEventId, value);
          else reviewDrafts.delete(row.raw.latestEventId);
        }
        updateField(value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      };
      label.append(radio, text);
      buttons.append(label);
    }
    choices.addEventListener("taka-clear-review-decision", () => {
      if (!standalone) reviewDrafts.delete(row.raw.latestEventId);
      updateField("");
    });
    updateField(selected);
    choices.append(legend);
    if (buttons.childElementCount) choices.append(buttons);
    form.prepend(choices);
    if (!standalone && decisions.request_changes && !row.raw.paused)
      revisionImages.bind(form, choices, field, row.raw.latestEventId);
    if (!standalone) enableVoice(field, choices);
    if (focused !== null) {
      const radios = form.elements.namedItem("reviewDecision");
      const radioList = radios ? ("length" in radios ? Array.from(radios) : [radios]) : [];
      radioList.find((radio) => radio.value === focused)?.focus({ preventScroll: true });
    }
    if (!options?.length) return;
    const group = document.createElement("div");
    group.className = "reply-options";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "担当AIの返信候補");
    for (const text of options) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = text;
      button.onclick = () => {
        if (field.readOnly || form.closest("[inert]")) return;
        const previous = field.value;
        const overwriting = Boolean(previous.trim() && !options.includes(previous));
        const mobileUndo = overwriting && phone.matches && Boolean(window.takaUndo);
        if (
          overwriting &&
          !mobileUndo &&
          !confirm("入力中の返信を選んだ候補に置き換えますか？")
        ) return;
        field.value = text;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        if (mobileUndo) {
          window.takaUndo.show({
            message: "入力中の返信を候補に置き換えました",
            onUndo: () => {
              if (!field.isConnected || field.readOnly) return;
              field.value = previous;
              field.dispatchEvent(new Event("input", { bubbles: true }));
              field.focus({ preventScroll: true });
            },
          });
        }
      };
      group.append(button);
    }
    field.before(group);
  }

  async function decideTodoProposal(deck, button, entry, task, proposal) {
    if (sending || !deck.isConnected || deck.inert || findTask(task.id) !== entry.source) return;
    const decision = button.dataset.vote;
    const swipe = window.takaTodoBinarySwipe?.saving(deck);
    sending = true;
    generation++;
    loading = false;
    deck.inert = true;
    window.takaLoading.setButtonBusy(button, true, "保存しています…");
    try {
      try {
        await postProposalDecision(task, entry.kind, proposal.id, decision);
      } catch (e) {
        deck.inert = false;
        window.takaLoading.setButtonBusy(button, false, "保存しています…");
        swipe?.restore();
        window.takaToast?.error(e?.message || "保存できませんでした。", {
          source: "todo-proposal",
        });
        if (document.activeElement === document.body) button.focus({ preventScroll: true });
        return;
      }
      // Remove only the saved decision. A failed refresh must not offer it again.
      entry.source.raw[entry.kind === "followups" ? "pendingFollowup" : "pendingProposal"] = false;
      lastBoardContent = lastBoardEtag = "";
      window.takaPulse?.("sent");
      if (deck.isConnected && currentPage === "todo" && !detailIsOpen()) {
        deck.inert = false;
        await advanceCard(deck, "deliver", swipe);
      } else refresh();
    } finally {
      sending = false;
    }
    await sync(false, { saved: true });
  }
  async function send(form, row, message, deck) {
    if (sending || row.raw.latestKind !== "question") return;
    sending = true;
    generation++;
    loading = false;
    const field = form.querySelector("textarea");
    const submitBtn = form.querySelector('button[type="submit"]');
    const swipeSending = deck?.dataset.sendSwipe === "sending";
    const swipe = window.takaTodoBinarySwipe?.saving(deck);
    const decision = form.elements.namedItem("reviewDecision")?.value;
    const decisionKey = row.raw.questionType === "permission" ? "permissionDecision" : "reviewDecision";
    const choices = form.querySelector(".review-decision");
    if (choices) choices.disabled = true;
    field.readOnly = true;
    if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, true, "送信しています…");
    form.querySelectorAll("button").forEach((b) => (b.disabled = true));
    const replyPayload = {
      questionId: row.raw.latestEventId,
      version: row.raw.version,
      message,
      ...(decision ? { [decisionKey]: decision } : {}),
      ...(decision === "request_changes" ? revisionImages.payload(row.raw.latestEventId) : {}),
    };
    let result;
    try {
      result = await api(row.id + "/replies", "POST", replyPayload);
    } catch (error) {
      if (
        typeof navigator !== "undefined" &&
        navigator.onLine === false &&
        !replyPayload.revisionImage &&
        window.takaOutbox
      ) {
        const queued = window.takaOutbox.enqueue({
          kind: "reply",
          label: "返信：" + row.raw.title,
          path: row.id + "/replies",
          method: "POST",
          payload: replyPayload,
        });
        if (queued.ok) {
          if (deck) clearSendSwipe(deck);
          swipe?.restore();
          drafts.delete(row.raw.latestEventId);
          reviewDrafts.delete(row.raw.latestEventId);
          field.value = "";
          field.readOnly = false;
          if (choices) {
            choices.disabled = false;
            for (const radio of choices.querySelectorAll('input[name="reviewDecision"]'))
              radio.checked = radio.value === "";
            choices.dispatchEvent(new CustomEvent("taka-clear-review-decision", { bubbles: true }));
          }
          if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, false, "送信しています…");
          form.querySelectorAll("button").forEach((b) => (b.disabled = false));
          field.dispatchEvent(new Event("input", { bubbles: true }));
          sending = false;
          return;
        }
      }
      if (deck) clearSendSwipe(deck);
      swipe?.restore();
      window.takaToast?.error(
        error instanceof TypeError
          ? "送信できませんでした。接続を確認して再送してください。"
          : error.message,
        { source: "todo-reply" },
      );
      field.readOnly = false;
      if (choices) choices.disabled = false;
      if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, false, "送信しています…");
      form.querySelectorAll("button").forEach((b) => (b.disabled = false));
      sending = false;
      return;
    }
    try {
      window.takaPulse?.("sent");
      drafts.delete(row.raw.latestEventId);
      reviewDrafts.delete(row.raw.latestEventId);
      revisionImages.clear(row.raw.latestEventId);
      const { events, ...summary } = result;
      const reply = events.find((e) => e.questionId === row.raw.latestEventId);
      // Reply details omit the board-only occurrence metadata until the next sync.
      data.tasks = data.tasks.map((t) => t.id === row.id
        ? {...summary, runWorkflow:t.runWorkflow, flowStep:t.flowStep, number:t.number}
        : t);
      data.replies.unshift({
        taskId: row.id,
        question: row.raw.message,
        askedAt: row.raw.updatedAt,
        body: reply.body,
        actedByName: reply.actedByName,
        reviewDecision: reply.reviewDecision,
        permissionDecision: reply.permissionDecision,
        sequence: reply.sequence,
      });
      apply(data);
      lastBoardContent = "";
      lastBoardEtag = "";
      if (deck?.isConnected && currentPage === "todo" && !detailIsOpen())
        await advanceCard(deck, "deliver", swipe);
      else {
        refresh();
        if (detailIsOpen() && location.hash.endsWith("/" + row.id))
          showDetail(findTask(row.id));
        else {
          window.takaToast?.success("返信しました", {
            duration: 3000,
            source: "todo-reply",
          });
        }
      }
    } finally {
      sending = false;
    }
  }
  async function completeOwn(form, row, message, deck) {
    if (sending || !row.raw.assignedToMe || row.raw.status !== "pending") return;
    sending = true;
    generation++;
    loading = false;
    const field = form.querySelector("textarea");
    const submitBtn = form.querySelector('button[type="submit"]');
    const swipeSending = deck?.dataset.sendSwipe === "sending";
    field.readOnly = true;
    if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, true, "完了を記録しています…");
    form.querySelectorAll("button").forEach((b) => (b.disabled = true));
    const completePayload = {
      assignmentVersion: row.raw.assignmentVersion,
      ...(message ? { message } : {}),
    };
    let result;
    try {
      result = await api(row.id + "/owner-complete", "POST", completePayload);
    } catch (error) {
      if (
        typeof navigator !== "undefined" &&
        navigator.onLine === false &&
        window.takaOutbox
      ) {
        const queued = window.takaOutbox.enqueue({
          kind: "owner-complete",
          label: "完了：" + row.raw.title,
          path: row.id + "/owner-complete",
          method: "POST",
          payload: completePayload,
        });
        if (queued.ok) {
          if (deck) clearSendSwipe(deck);
          drafts.delete("owner:" + row.id);
          field.value = "";
          field.readOnly = false;
          if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, false, "完了を記録しています…");
          form.querySelectorAll("button").forEach((b) => (b.disabled = false));
          field.dispatchEvent(new Event("input", { bubbles: true }));
          sending = false;
          return;
        }
      }
      if (deck) clearSendSwipe(deck);
      window.takaToast?.error(
        error instanceof TypeError
          ? "完了を記録できませんでした。接続を確認して再試行してください。"
          : error.message,
        { source: "todo-complete" },
      );
      field.readOnly = false;
      if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, false, "完了を記録しています…");
      form.querySelectorAll("button").forEach((b) => (b.disabled = false));
      sending = false;
      return;
    }
    try {
      window.takaPulse?.("sent");
      drafts.delete("owner:" + row.id);
      const { events, ...summary } = result;
      data.tasks = data.tasks.map((t) => t.id === row.id
        ? {
            ...summary,
            completedAt: summary.completedAt ?? summary.ownerCompletedAt,
            runWorkflow: t.runWorkflow,
            flowStep: t.flowStep,
            number: t.number,
          }
        : t);
      apply(data);
      lastBoardContent = "";
      lastBoardEtag = "";
      if (deck?.isConnected && currentPage === "todo" && !detailIsOpen())
        await advanceCard(deck, "deliver");
      else {
        refresh();
        if (detailIsOpen() && location.hash.endsWith("/" + row.id))
          showDetail(findTask(row.id));
        else {
          window.takaToast?.success("完了にしました", {
            duration: 3000,
            source: "todo-complete",
          });
        }
      }
    } finally {
      sending = false;
    }
  }
  function scheduleText({ rule, timeZone }) {
    const pad = (n) => String(n).padStart(2, "0");
    const days = rule.frequency === "weekdays" ? (rule.iso_weekdays ?? [1, 2, 3, 4, 5]) : null;
    const isWorkdays = days && days.length === 5 && days.every((d, i) => d === i + 1);
    const when =
      rule.frequency === "hourly"
        ? "毎時 " + pad(rule.minute) + " 分"
        : (rule.frequency === "weekly"
            ? "毎週" + " 月火水木金土日"[rule.iso_weekday] + "曜"
            : rule.frequency === "weekdays"
              ? (isWorkdays
                  ? "平日"
                  : "毎週 " + days.map((d) => " 月火水木金土日"[d]).join("・"))
            : rule.frequency === "monthly"
              ? (rule.day_of_month === "last" ? "毎月末" : "毎月" + rule.day_of_month + "日")
              : "毎日") +
          " " +
          pad(rule.hour) +
          ":" +
          pad(rule.minute);
    return (
      when +
      " · " +
      (timeZone === "Asia/Tokyo" ? "日本時間" : escapeHtml(timeZone))
    );
  }
  const scheduleBriefFields = [
    ["goal", "目的"],
    ["work", "作業"],
    ["done", "完了条件"],
  ];
  function scheduleBody(plan) {
    if (plan.structuredBrief) {
      return `<dl class="schedule-description schedule-brief">${scheduleBriefFields.map(([key, label]) =>
        `<div><dt>${label}</dt><dd class="task-message" data-schedule-brief="${key}">${escapeHtml(plan.structuredBrief[key])}</dd></div>`,
      ).join("")}</dl>`;
    }
    return plan.description
      ? `<div class="schedule-description task-message">${escapeHtml(plan.description)}</div>`
      : "";
  }
  function scheduleBodyTargets(card, plan) {
    if (plan.structuredBrief) {
      return scheduleBriefFields.map(([key]) => [
        card.querySelector(`[data-schedule-brief="${key}"]`),
        plan.structuredBrief[key],
      ]);
    }
    const node = card.querySelector(".schedule-description");
    return node ? [[node, plan.description]] : [];
  }
  function connection(agent) {
    if (agent.recentlyActive) return {state:"recent", label:"直近5分に通信あり"};
    if (agent.connected) return {state:"idle", label:"直近5分に通信なし"};
    return {state:"offline", label:"未接続"};
  }
  let planId = null;
  let planReturnScroll = 0;
  function routePlan(id) {
    const previous = planId;
    planId = id;
    if (planId) document.title = "taka | 定期タスクの詳細";
    if (previous === planId) return false;
    if (!previous) planReturnScroll = window.scrollY;
    $("#page-schedules").toggleAttribute("data-plan-detail", !!planId);
    renderRuns();
    $("#plan-heading").textContent = planId ? "定期タスクの詳細" : "定期タスク";
    if (planId) {
      scrollTo(0, 0);
      $("#plan-heading").focus({ preventScroll: true });
    } else if (currentPage === "schedules") {
      scrollTo(0, planReturnScroll);
      const card = document.getElementById("plan-" + previous);
      (card || $("#active button[aria-pressed=true]")).focus({ preventScroll: true });
    }
    return true;
  }
  function renderRuns() {
    const pending = !data;
    const today = plans.flatMap((p) => p.today);
    const todayIds = new Set(today.map((r) => r.id));
    const crossDayActive = !pending
      ? plans.flatMap((p) => p.runs).filter((run) => {
          if (todayIds.has(run.id) || run.k === 3 || run.k === 4) return false;
          return (run.stops || []).some((stop) => {
            const child = stop.task?.raw;
            if (!child?.stepStartAt || child.status === "cancelled") return false;
            const ms = Date.parse(child.stepStartAt);
            return Number.isFinite(ms) && new Date(ms + 9 * 3600000).toISOString().slice(0, 10) === data.today;
          });
        })
      : [];
    const timelineRuns = [...today, ...crossDayActive];
    planControls(data);
    const count = (k) => today.filter((r) => r.k === k).length;
    $("#overview").innerHTML =
      `<img src="${window.takaCompanion.current.front}" width="728" height="832" data-companion-image="front" alt=""><div><strong>今日の実行状況${pending ? "" : `　<b>${count(3)}</b> / ${today.length} 件完了`}</strong><small>${pending ? "実行件数を確認中" : `進行中 ${count(1)}　確認待ち ${count(2)}　未着手 ${count(0)}`}</small></div>`;
    const matches = (p, i) => i === 0 || p.enabled === (i === 1);
    tabs(
      "#active",
      ["すべて", "有効", "停止中"].map(
        (label, i) =>
          label + " <b>" + (pending ? "–" : plans.filter((p) => matches(p, i)).length) + "</b>",
      ),
      planFilter,
      (i) => {
        planFilter = i;
        renderRuns();
      },
    );
    if (pending) {
      $("#plans").innerHTML = initialPanel("schedules");
      scheduleTimeline([]);
      return;
    }
    const container = $("#plans");
    const visible = plans.filter(p => planId ? encodeURIComponent(p.id) === planId : matches(p, planFilter));
    const selected = planId && visible[0];
    const markup =
      visible
        .map((p) => {
          const done = p.today.filter((r) => r.k === 3).length;
          const next = p.enabled
            ? p.nextRunAt
              ? "次回 " + formatTime(p.nextRunAt) + " JST"
              : "次回未定"
            : "停止中";
          const bar =
            p.today.length > 1
              ? `<div class="slots" aria-hidden="true">${p.today.map((r) => `<i class="${r.k === 3 ? "finished" : ""}"></i>`).join("")}</div>`
              : "";
          const summary = `<span class="plan-title"><strong>${escapeHtml(p.title)}</strong>${planId ? "" : arrow}</span>
        <span class="hint"><span class="plan-when">${repeat}${p.when}</span>${p.tag}</span>${bar}
        <span class="meta"><b>本日 ${done} / ${p.today.length} 件完了</b><span>${icon(p.enabled ? "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2" : "M8 5v14M16 5v14")}${next}</span></span>`;
          const id = encodeURIComponent(p.id);
          if (!planId) return `<a class="card plan plan-summary" id="plan-${id}" href="#schedules/plan/${id}">${summary}</a>`;
          const body = scheduleBody(p);
          const label = p.structuredBrief ? "目的・作業・完了条件" : "作業内容";
          return `<article class="card plan" id="plan-${id}">
        <div class="plan-summary">${summary}</div>
        <div class="plan-tools">
        ${p.assignedToOwner
          ? `<div class="plan-agent plan-agent-owner">${avatar(p.creator || ownerIndex)}<span>新規実行の担当 · ${p.assignedToMe ? "自分" : escapeHtml(p.assigneeUserName || "所有者")}</span><small>${p.assignedToMe ? "予定時刻に Todo へ表示" : "予定時刻に担当メンバーの Todo へ表示"}</small></div>`
          : p.creator
            ? data.agents[p.creator - 1]
              ? `<a class="plan-agent" href="#mcp/${escapeHtml(p.assigneeAgentId ?? p.createdBy)}">${avatar(p.creator)}
          <span>新規実行の担当 · ${names[p.creator]}</span>
          <small>${connection(data.agents[p.creator - 1]).label}</small></a>`
              : `<div class="plan-agent">${avatar(p.creator)}
          <span>新規実行の担当 · ${names[p.creator]}</span>
          <small>共有プロジェクトの AI</small></div>`
            : ""}
        ${p.canEdit === false ? "" : `<button type="button" class="plan-edit icon-button" aria-label="予定を編集" title="予定を編集" data-edit-plan="${escapeHtml(p.id)}">${actionIcons.edit}</button>`}
        </div>
        ${planPreview(p.workflow, availableAgentsForProject(p.projectId))}
        ${body ? `<details class="plan-brief"${p.workflow?.steps.length ? "" : " open"}>
          <summary>${label}</summary>${body}</details>` : ""}
        <h2 class="plan-history">実行履歴</h2>
        <div class="runs">
        ${p.runs.map((run) => `<a href="${link(run, "schedules")}"><time>${run.due}</time>${statusTag(run.k)}${run.a ? avatar(run.a) : ""}<span>${names[run.a]}</span><small>${taskCode(run)}</small>${arrow}</a>`).join("") || "<p>表示できる実行回はありません。</p>"}</div></article>`;
        })
        .join("") ||
      `<div class="empty">${planId ? "この定期タスクは見つかりません。" : plans.length ? "該当する予定はありません。" : "定期予定はまだありません。"}</div>`;
    // Preserve focus, scroll and hydrated links on unrelated board updates.
    if (markup === lastPlanMarkup) {
      scheduleTimeline(timelineRuns, data.today);
      return;
    }
    lastPlanMarkup = markup;
    const runsScroll = container.querySelector(".runs")?.scrollTop ?? 0;
    const brief = container.querySelector(".plan-brief");
    const samePlan = selected && brief?.closest("article").id === "plan-" + planId;
    const restoreFocus = samePlan && document.activeElement === brief.querySelector(":scope > summary");
    container.innerHTML = markup;
    scheduleTimeline(timelineRuns, data.today);
    const nextBrief = container.querySelector(".plan-brief");
    if (samePlan && nextBrief) {
      nextBrief.open = brief.open;
      if (restoreFocus) nextBrief.querySelector(":scope > summary").focus({ preventScroll: true });
    }
    if (selected) {
      container.querySelector(".runs").scrollTop = runsScroll;
      const targets = scheduleBodyTargets(container, selected);
      if (targets.length) void hydrateTaskMessageTargets(container, targets);
    }
  }
  function emptyInbox() {
    if (boardRefreshFailed || data?.agents.length || data?.sharedAgents?.some((a) => !a.disabled)) return;
    $("#prompt").innerHTML =
      "<strong>AI と仕事を始めましょう</strong><small>エージェントを登録すると、AI からの質問にここで返信できます。</small>";
  }
  function agentDisplayLabel(id, fallback = "") {
    const a = id ? agentById.get(id) : null;
    if (!a) return fallback;
    if (a.proxyProjectId) {
      if (a.proxyUserId && a.proxyUserId === data?.currentUserId) return `${a.name}（自分のAI）`;
      if (a.ownerName) return `${a.name}（${a.ownerName}）`;
    }
    return a.name || fallback;
  }
  function availableAgentsForProject(projectId) {
    if (!data) return [];
    const proj = projectId ? data.projects.find((p) => p.id === projectId) : null;
    const memberAgents = Array.isArray(proj?.memberAgents)
      ? proj.memberAgents.map((a) => ({
          id: a.id,
          name: a.isOwnAgent ? `${a.name}（自分のAI）` : `${a.name}（${a.ownerName}）`,
          iconPreset: a.iconPreset ?? null,
          proxyProjectId: proj.id,
          proxyUserId: a.ownerUserId,
          ownerName: a.ownerName,
        }))
      : [];
    if (proj?.shared) {
      const ownerNative = (data.sharedAgents || []).filter(
        (a) => a.boardId === proj.boardId && !a.proxyProjectId && !a.disabled,
      );
      return [...ownerNative, ...memberAgents];
    }
    return memberAgents.length ? [...data.agents, ...memberAgents] : data.agents;
  }
  function availableMembersForProject(projectId) {
    if (!data || !projectId) return [];
    const proj = data.projects.find((p) => p.id === projectId);
    return Array.isArray(proj?.members) ? proj.members : [];
  }
  function projectOwnerIdFor(projectId) {
    if (!data || !projectId) return null;
    const proj = data.projects.find((p) => p.id === projectId);
    return proj?.members?.find((m) => m.role === "owner")?.userId || null;
  }
  function assignmentButton(row) {
    if (row.raw.canEdit === false) return "";
    const label = row.raw.hayate === "classifying"
      ? "ハヤテ · 担当を選ぶ"
      : row.raw.assignedToOwner
        ? (row.raw.assignedToMe
            ? "担当予定: 自分"
            : `担当予定: ${row.raw.assignedUserName || "所有者"}`)
        : row.raw.assignedAgentName
          ? `担当予定: ${agentDisplayLabel(row.raw.assignedAgentId, row.raw.assignedAgentName)}`
          : "担当未定 · 担当をつける";
    return `<button type="button" class="assignment-button" data-assignment="${escapeHtml(row.id)}" aria-label="${escapeHtml(label)}（${row.title}）">${escapeHtml(label)}</button>`;
  }
  function attachOwnerProfileIcon(target) {
    const photo = document.querySelector("#profile .initials img");
    if (!photo || !target || target.querySelector?.("img")) return;
    const image = photo.cloneNode();
    image.alt = "";
    image.addEventListener("error", () => image.remove(), { once: true });
    target.append(image);
  }
  function editAssignment(button, { task, preferred, onSaved } = {}) {
    const row = task
      ? { id:task.id, raw:task, title:escapeHtml(task.title) }
      : findTask(button.dataset.assignment);
    if (row?.raw.status !== "pending" || row.raw.canEdit === false) return;
    if (document.querySelector(".assignment-dialog[open]")) return;
    const isSharedTask = Boolean(row.raw.sharedProject);
    const boardAgents = availableAgentsForProject(row.raw.projectId);
    const projectMembers = availableMembersForProject(row.raw.projectId);
    const projectOwnerId = projectOwnerIdFor(row.raw.projectId);
    const box = document.createElement("dialog");
    box.className = "assignment-dialog";
    box.setAttribute("aria-labelledby", "assignment-title");
    box.innerHTML = `<form><h2 id="assignment-title">担当を選ぶ</h2>
      <p>${row.title}</p><p>AI を選ぶと引き受けるまで未着手のままです。人を選ぶと担当メンバーの Todo や詳細から完了できます。</p>
      <fieldset class="assignment-choices"><legend>担当予定</legend><div class="assignment-options"></div></fieldset>
      <div class="assignment-actions"><button type="button" data-dismiss>キャンセル</button><button type="submit">保存</button></div></form>`;
    const form = box.querySelector("form");
    const choices = box.querySelector("fieldset");
    const options = box.querySelector(".assignment-options");
    const cancel = box.querySelector("[data-dismiss]");
    const save = box.querySelector('[type="submit"]');
    const surface = button.closest("#board, #list, #w02");
    const current = row.raw.assignedToOwner
      ? (!isSharedTask && row.raw.assignedToMe
          ? "__owner__"
          : row.raw.assignedUserId
            ? "__user__:" + row.raw.assignedUserId
            : isSharedTask && projectOwnerId
              ? "__user__:" + projectOwnerId
              : "__owner__")
      : (row.raw.assignedAgentId || "");
    const ownerUnavailable = Boolean(
      !row.raw.assignedToOwner && (
        row.raw.parentId ||
        row.raw.childIds?.length ||
        downstreamByTask.get(row.id)?.length ||
        data.schedules.some((s) => s.enabled && s.workflow?.depends_on?.includes(row.id))
      ),
    );
    const addedIds = new Set();
    const addChoice = (id, name, index, unavailable = false) => {
      addedIds.add(id);
      const expected = current === id;
      const choice = document.createElement("label");
      choice.className = "assignment-choice";
      const control = document.createElement("input");
      control.type = "radio";
      control.name = "agent";
      control.value = id;
      control.checked = expected;
      control.disabled = unavailable;
      if (expected) (unavailable ? cancel : control).autofocus = true;
      const badge = document.createElement("span");
      badge.className = "assignment-avatar";
      badge.setAttribute("aria-hidden", "true");
      if (index) {
        badge.innerHTML = avatar(index);
        if (id === "__owner__") attachOwnerProfileIcon(badge.firstElementChild);
        else if (id === "__user__:" + data?.currentUserId) {
          attachOwnerProfileIcon(badge.firstElementChild);
        }
      } else {
        badge.textContent = "—";
      }
      const title = document.createElement("span");
      title.className = "assignment-choice-name";
      title.textContent = name;
      choice.append(control, badge, title);
      options.append(choice);
    };
    addChoice("", "担当未定", 0);
    for (const agent of boardAgents) {
      addChoice(agent.id, agent.name, agentIndexById.get(agent.id) ?? 0);
    }
    if (!isSharedTask) {
      addChoice("__owner__", ownerUnavailable ? "自分（親子・依存タスクあり）" : "自分", ownerIndex, ownerUnavailable);
      for (const m of projectMembers) {
        if (m.isSelf) continue;
        addChoice(
          "__user__:" + m.userId,
          ownerUnavailable ? `${m.name}（親子・依存タスクあり）` : m.name,
          memberIndexById.get(m.userId) ?? 0,
          ownerUnavailable,
        );
      }
    } else {
      for (const m of projectMembers) {
        const baseLabel = m.isSelf ? `自分（${m.name}）` : m.name;
        addChoice(
          "__user__:" + m.userId,
          ownerUnavailable ? `${baseLabel}（親子・依存タスクあり）` : baseLabel,
          m.isSelf ? ownerIndex : (memberIndexById.get(m.userId) ?? 0),
          ownerUnavailable,
        );
      }
    }
    if (current && !addedIds.has(current)) {
      const label = row.raw.assignedToOwner
        ? `${row.raw.assignedUserName || "プロジェクト所有者"}（変更不可）`
        : `${row.raw.assignedAgentName || "担当予定"}（利用停止）`;
      addChoice(current, label, row.raw.assignedToOwner ? (row.a || ownerIndex) : 0, true);
    }
    if (preferred) {
      const matches = boardAgents.filter(agent => agent.name === preferred);
      if (matches.length === 1) {
        const candidate = Array.from(options.querySelectorAll("input")).find(input => input.value === matches[0].id);
        if (candidate && !candidate.disabled) candidate.checked = true;
      }
    }
    cancel.onclick = () => box.close();
    const dismiss = addDialogDismiss(box, () => cancel.click(), box.querySelector("h2"));
    box.addEventListener("close", () => {
      box.remove();
      const replacement = surface?.querySelector(`[data-assignment="${CSS.escape(row.id)}"]`);
      (replacement ?? (button.isConnected ? button : surface?.querySelector("a, button")))?.focus();
    }, { once: true });
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      const target = options.querySelector("input:checked")?.value ?? "";
      if (target === current && row.raw.hayate !== "classifying") return box.close();
      save.disabled = dismiss.disabled = cancel.disabled = choices.disabled = true;
      window.takaLoading?.setButtonBusy?.(save, true, "保存中…");
      try {
        await api(row.id + "/assignment", "PATCH", target === "__owner__"
          ? {
              assignedToOwner: true,
              assignedUserId: null,
              agentId: null,
              assignmentVersion: row.raw.assignmentVersion,
            }
          : target.startsWith("__user__:")
            ? {
                assignedToOwner: true,
                assignedUserId: target.slice(9),
                agentId: null,
                assignmentVersion: row.raw.assignmentVersion,
              }
            : {
                assignedToOwner: false,
                agentId: target || null,
                assignmentVersion: row.raw.assignmentVersion,
              });
        await syncAfterSave();
        box.close();
        window.takaToast?.success("担当を更新しました。", { source: "assignment" });
        onSaved?.();
      } catch (error) {
        await sync(true);
        window.takaLoading?.setButtonBusy?.(save, false, "保存");
        window.takaToast?.error(
          error.message + " 閉じて最新の担当を確認してください。",
          { source: "assignment" },
        );
        dismiss.disabled = cancel.disabled = false;
        cancel.focus();
      }
    };
    document.body.append(box);
    box.showModal();
  }

  function start() {
    $("#page-todo").tabIndex = -1;
    $("#mobile-new-request").hidden = false;
    $("#mobile-notices-link").hidden = false;
    $("#todo-notices").onclick = acknowledgeNotice;
    placeTodoNotices($("#todo-notices"));
    phone.addEventListener("change", () => {
      if (!dedicatedNoticePage()) placeTodoNotices($("#todo-notices"));
    });
    document.addEventListener("click", (event) => {
      const button = event.target.closest("[data-assignment]");
      if (button) editAssignment(button);
    });
    const notice = document.createElement("a");
    notice.id = "stall-alert";
    notice.hidden = true;
    notice.innerHTML =
      icon("M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2") +
      "<span></span>";
    $("#page-tasks h1").after(notice);
    document.addEventListener("click", (event) => {
      if (event.target.closest("[data-board-retry]") && !loading) sync(true);
      if (event.target.closest("#ask-hayate") && typeof openHayate !== "function") {
        window.__takaPendingAskHayate = true;
      }
    });
    setDate();
    refresh();
    route();
    pullRefresh = installBoardPullRefresh(() => sync(false, { manual: true }));
    installTodoSendSwipe();
    sync(true);
    setInterval(() => sync(), 15000);
    window.addEventListener("focus", () => sync());
    window.addEventListener("online", () => sync());
    let wasHidden = document.hidden;
    document.addEventListener("visibilitychange", () => {
      const hidden = document.hidden;
      if (wasHidden && !hidden && Date.now() - lastSyncAt >= 2000) sync();
      wasHidden = hidden;
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) location.reload();
    });
  }
  return {
    api,
    agentIndex: id => agentIndexById.get(id) ?? 0,
    agentLabel: id => agentDisplayLabel(id),
    agentName: id => {
      const label = agentDisplayLabel(id);
      return label ? escapeHtml(label) : "";
    },
    assignmentButton,
    editAssignment,
    sync,
    initialRead: () => activeBoardRead?.result,
    syncAfterSave,
    syncAfterAgentDeletion,
    syncAfterTaskDeletion,
    resetPullRefresh: options => pullRefresh?.reset(options),
    isReady: () => !!data,
    morningItems,
    saveMorningItem,
    overview: () => data && !boardRefreshFailed ? data : null,
    searchConversation,
    progress: id => progress.get(id),
    availableAgents: availableAgentsForProject,
    project: id => projectsById.get(id),
    availableMembers: availableMembersForProject,
    projectOwnerId: projectOwnerIdFor,
    currentUserId: () => data?.currentUserId,
    snoozed: () => data?.snoozed ?? [],
    boardId: () => data?.boardId,
    today: () => data?.today,
    geminiBoardId: () => data?.geminiBoardId,
    initialPanel,
    showTodoLoading,
    downstreamTasks(id) {
      return downstreamByTask.get(id) || [];
    },
    setNoticeDestination,
    completedToday(row) {
      const day = Date.parse(data?.today + "T00:00:00+09:00");
      const at = Date.parse(row.raw.completedAt);
      return at >= day && at < day + 86_400_000;
    },
    start,
    send,
    decideTodoProposal,
    completeOwn,
    emptyInbox,
    readyPrerequisites: () => data?.readyPrerequisites ?? [],
    todoEmptyStatus: () => boardRefreshFailed ? "stale" : (data?.agents.length || data?.sharedAgents?.some((a) => !a.disabled)) ? "ready" : "setup",
    bindReplyOptions,
    routePlan,
    renderRuns,
    renderCreate({ preview = false } = {}) {
      const host = $("#create-editor");
      if (!host) return;
      const form = host.querySelector("form");
      if (!form && !data) {
        const markup = initialPanel("create");
        if (host.dataset.loading !== markup) {
          host.dataset.loading = markup;
          host.innerHTML = markup;
        }
        return;
      }
      if (!form) {
        delete host.dataset.loading;
        editRequest(data.projects.filter((p) => p.canEditTasks !== false), undefined, undefined, host);
      }
      if (!preview) host.activateRequest?.();
    },
    unmountCreate() {
      const host = $("#create-editor");
      // Leave an in-flight form attached (but hidden with the page) so a Back/
      // Forward round trip cannot start a second submission with the same draft.
      if (!host || host.querySelector("form")?.inert) return;
      host.saveRequestDraft?.();
      host.replaceChildren();
      delete host.dataset.loading;
      delete host.activateRequest;
      delete host.saveRequestDraft;
    },
    edit(task, parentId, onSaved, suggestion) {
      editRequest(data.projects.filter((p) => p.canEditTasks !== false), task, parentId, undefined, onSaved, suggestion);
    },
    assigneeAvatar(id) {
      if (id === "__owner__" || id === "owner" || (data?.currentUserId && id === "__user__:" + data.currentUserId)) {
        return ownerIndex > 0 ? this.avatar(ownerIndex) : "";
      }
      if (typeof id === "string" && (id.startsWith("__user__:") || id.startsWith("user:"))) {
        const uid = id.startsWith("__user__:") ? id.slice(9) : id.slice(5);
        const idx = memberIndexById.get(uid);
        return idx ? this.avatar(idx) : "";
      }
      if (id === "hayate") return '<img class="agent" src="/brand/mascot.svg" alt="">';
      const ownIndex = data?.agents.findIndex(agent => agent.id === id) ?? -1;
      if (ownIndex >= 0) return this.avatar(ownIndex + 1);
      const uniqueShared = (data?.sharedAgents || []).filter(
        a => !data.agents.some(own => own.id === a.id),
      );
      const sharedIndex = uniqueShared.findIndex(agent => agent.id === id);
      return sharedIndex >= 0 ? this.avatar(data.agents.length + sharedIndex + 1) : "";
    },
    assigneeIconKey(id) {
      if (id === "__owner__" || id === "owner" || (data?.currentUserId && id === "__user__:" + data.currentUserId)) {
        const rev = document.body?.dataset.profileIcon || "";
        return "owner:" + rev;
      }
      if (typeof id === "string" && (id.startsWith("__user__:") || id.startsWith("user:"))) {
        const uid = id.startsWith("__user__:") ? id.slice(9) : id.slice(5);
        const idx = memberIndexById.get(uid);
        return idx ? `member:${uid}:${names[idx]}` : "";
      }
      if (id === "hayate") return "hayate";
      const agent = data?.agents.find(a => a.id === id);
      if (agent) {
        const { state } = connection(agent);
        return `agent:${agent.id}:${agent.name}:${agent.iconPreset ?? ""}:${agent.iconRevision ?? ""}:${state}`;
      }
      const shared = (data?.sharedAgents || []).find(a => a.id === id);
      return shared ? `shared:${shared.id}:${shared.name}:${shared.iconPreset ?? ""}` : "";
    },
    avatar(index) {
      const icons = window.takaAgentIcons;
      if (index === ownerIndex) {
        const rev = document.body?.dataset.profileIcon || "";
        const revPattern = icons?.revisionPattern ?? /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
        const img = rev && revPattern.test(rev)
          ? `<img class="agent-icon-img" src="/api/account/profile-icon?v=${encodeURIComponent(rev)}" alt="">`
          : "";
        return `<i class="agent" style="background:${colors[index] || "#0c7c66"}" data-agent-icon="owner" aria-hidden="true">自${img}</i>`;
      }
      const member = memberMetaByIndex.get(index);
      if (member) {
        const bg = colors[index] || "#2563eb";
        const ch = escapeHtml(icons ? icons.initial(member.name) : Array.from(member.name)[0].toUpperCase());
        return `<i class="agent" style="background:${bg}" data-agent-icon="member" aria-hidden="true">${ch}</i>`;
      }
      const ownAgent = data?.agents[index - 1];
      const uniqueShared = !ownAgent && index > 0 && index < ownerIndex
        ? (data?.sharedAgents || []).filter(a => !data.agents.some(own => own.id === a.id))
        : null;
      const agent = ownAgent || uniqueShared?.[index - 1 - (data?.agents?.length || 0)];
      if (!agent) {
        const bg = colors[index] || colors[0];
        return `<i class="agent" style="background:${bg}" data-agent-icon="${index > ownerIndex ? "former" : "none"}" aria-hidden="true">–</i>`;
      }
      const lamp = this.agentLamp(index);
      const resolved = icons?.resolve(agent.name, agent.iconPreset, index);
      const bg = resolved ? resolved.background : colors[index];
      const inner = resolved
        ? (resolved.kind === "preset" ? icons.renderSvg(resolved.svgInner) : escapeHtml(resolved.initial))
        : this.initial(index);
      const rev = ownAgent?.iconRevision;
      const img = rev && icons?.revisionPattern.test(rev)
        ? `<img class="agent-icon-img" src="${escapeHtml(icons.url(ownAgent.id, rev))}" alt="">`
        : "";
      const presetAttr = resolved
        ? (resolved.kind === "preset" ? resolved.preset : "initial")
        : "initial";
      return `<i class="agent" style="background:${bg}" data-agent-icon="${presetAttr}"${img ? ' data-agent-custom="true"' : ""} ${lamp}>${inner}${img}</i>`;
    },
    refreshOwnerAvatars() {
      if (!data) return;
      for (const select of document.querySelectorAll("select")) select.refreshChoice?.();
      lastPlanMarkup = "";
      refresh();
    },
    attachOwnerProfileIcon,
    agentLamp(index) {
      const agent = data?.agents[index - 1];
      if (!agent) return 'aria-hidden="true"';
      const {state, label} = connection(agent);
      return `role="img" data-connection="${state}" aria-label="${label}" title="${label}"`;
    },
    initial(index) {
      if (index === ownerIndex) return "自";
      const member = memberMetaByIndex.get(index);
      if (member) {
        return escapeHtml(window.takaAgentIcons ? window.takaAgentIcons.initial(member.name) : Array.from(member.name)[0].toUpperCase());
      }
      const ownAgents = data?.agents || [];
      const uniqueShared = (data?.sharedAgents || []).filter(
        a => !ownAgents.some(own => own.id === a.id),
      );
      const name = [...ownAgents, ...uniqueShared][index - 1]?.name;
      if (!name) return "–";
      return escapeHtml(window.takaAgentIcons ? window.takaAgentIcons.initial(name) : Array.from(name)[0].toUpperCase());
    },
    inTodoScope,
    matches(row) {
      const id = $("#project-filter").value;
      return !id || (row.raw.projectId || "none") === id;
    },
  };
})();
