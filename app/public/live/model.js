// Loaded only in the signed-in board. The public walkthrough uses demo/data.js.
const states = [
  ["未着手", "#dfe6ef", "#536683"],
  ["進行中", "#d8e8ff", "#145bce"],
  ["確認待ち", "#ffeab0", "#944900"],
  ["完了", "#cceee4", "#078362"],
];
const names = ["担当未定"],
  colors = ["#8392a8"],
  plans = [];
let rows = [],
  questions = [];
const findTask = (id) => rows.find((row) => row.id === id);
const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const formatTime = (iso) =>
  new Date(iso).toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Tokyo",
  });

window.takaBoard = (() => {
  let data,
    loading = false,
    sending = false,
    lastSnapshot = "",
    generation = 0;
  const drafts = new Map();
  async function api(path, method = "GET", payload) {
    const response = await fetch("/api/tasks/" + path, {
      method,
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    if (response.status === 401) {
      location.replace("/login");
      throw Error("再ログインしてください。");
    }
    const json = await response.json();
    if (!response.ok) throw Error(json.error || "操作に失敗しました。");
    return json;
  }
  function options(select, choices) {
    const before = select.value;
    select.replaceChildren(
      ...choices.map(([id, label]) => new Option(label, id)),
    );
    if (choices.some(([id]) => id === before)) select.value = before;
  }
  function apply(snapshot) {
    data = snapshot;
    const { agents, projects, tasks, reports, replies } = data;
    names.length = colors.length = 1;
    const agentIndexes = new Map();
    for (const a of agents) {
      agentIndexes.set(a.id, names.push(escapeHtml(a.name)) - 1);
      colors.push(
        ["#162747", "#cf643d", "#5865de", "#167064"][(colors.length - 1) % 4],
      );
    }
    options($(".search select"), [
      ["", "すべての担当"],
      ...agents.map((a) => [a.id, a.name]),
      ["none", "担当未定"],
    ]);
    options($("#project-filter"), [
      ["", "全プロジェクト"],
      ...projects.map((p) => [p.id, p.name]),
      ["none", "タグなし"],
    ]);
    $("#project-filter").hidden = !projects.length;
    preferences.update(agents, projects, tasks);
    const details = new Map();
    for (const report of reports) {
      if (!details.has(report.taskId)) details.set(report.taskId, []);
      details
        .get(report.taskId)
        .push([formatTime(report.at), escapeHtml(report.body)]);
    }
    rows = tasks.map((t) => {
      const text =
        t.latestKind === "reply"
          ? "返信済み · AI の再開待ち"
          : t.latestKind === "claim"
            ? "作業を開始しました"
            : t.message || t.description;
      const row = {
        id: t.id,
        shortId: escapeHtml(t.id.slice(0, 8)),
        raw: t,
        title: escapeHtml(t.title),
        text: escapeHtml(text),
        a: agentIndexes.get(t.agentId) || 0,
        k: ["pending", "in_progress", "waiting_for_input", "completed"].indexOf(
          t.status,
        ),
        tag: t.projectName
          ? `<span class="project-label">${escapeHtml(t.projectName)}</span>`
          : "",
        time: formatTime(t.updatedAt),
        due: t.scheduledAt ? formatTime(t.scheduledAt) : "",
        reports: details.get(t.id) || [],
        get draft() {
          return drafts.get(t.latestEventId) || "";
        },
        set draft(value) {
          if (value) drafts.set(t.latestEventId, value);
          else drafts.delete(t.latestEventId);
        },
      };
      return row;
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    questions = rows.filter((r) => r.raw.latestKind === "question").reverse();
    for (const reply of replies) {
      const row = byId.get(reply.taskId);
      if (row && reply.sequence <= row.raw.version)
        questions.push({
          ...row,
          text: escapeHtml(reply.question),
          time: formatTime(reply.askedAt),
          reply: reply.body,
        });
    }
    document.querySelectorAll(".title time").forEach(
      (el) =>
        (el.textContent = new Date().toLocaleDateString("ja-JP", {
          month: "long",
          day: "numeric",
          weekday: "short",
          timeZone: "Asia/Tokyo",
        })),
    );
  }
  function failure() {
    const el = $("#load-state");
    el.hidden = false;
    el.innerHTML = "タスクを取得できませんでした。<button>再読み込み</button>";
    el.querySelector("button").onclick = () => sync(true);
  }
  async function sync(force = false) {
    if (
      !force &&
      (loading ||
        sending ||
        document.hidden ||
        document.activeElement?.matches("textarea") ||
        $("#cards .outgoing") ||
        currentPage === "settings")
    )
      return;
    const ticket = ++generation;
    loading = true;
    try {
      const snapshot = await api("board");
      if (ticket !== generation) return;
      if (
        !force &&
        (sending ||
          document.activeElement?.matches("textarea") ||
          $("#cards .outgoing"))
      )
        return;
      const serialized = JSON.stringify(snapshot);
      $("#load-state").hidden = true;
      if (!force && serialized === lastSnapshot) return;
      const first = !data;
      const active = dialog.open ? findTask(location.hash.split("/")[1]) : null;
      apply(snapshot);
      lastSnapshot = serialized;
      refresh();
      if (first) route();
      else if (active) {
        const fresh = findTask(active.id);
        if (!fresh) goBack();
        else if (JSON.stringify(active.raw) !== JSON.stringify(fresh.raw))
          showDetail(fresh);
      }
      return true;
    } catch {
      if (ticket === generation) failure();
    } finally {
      if (ticket === generation) loading = false;
    }
  }
  async function send(form, row, message, deck) {
    if (sending || row.raw.latestKind !== "question") return;
    sending = true;
    generation++;
    loading = false;
    const field = form.querySelector("textarea");
    field.readOnly = true;
    form.querySelectorAll("button").forEach((b) => (b.disabled = true));
    form.parentElement.querySelector(".reply-error")?.remove();
    let result;
    try {
      result = await api(row.id + "/replies", "POST", {
        questionId: row.raw.latestEventId,
        version: row.raw.version,
        message,
      });
    } catch (error) {
      const alert = document.createElement("p");
      alert.className = "reply-error";
      alert.setAttribute("role", "alert");
      alert.textContent =
        error instanceof TypeError
          ? "送信できませんでした。接続を確認して再送してください。"
          : error.message;
      form.before(alert);
      field.readOnly = false;
      form.querySelectorAll("button").forEach((b) => (b.disabled = false));
      sending = false;
      return;
    }
    try {
      drafts.delete(row.raw.latestEventId);
      const { events, ...summary } = result;
      const reply = events.find((e) => e.questionId === row.raw.latestEventId);
      data.tasks = data.tasks.map((t) => (t.id === row.id ? summary : t));
      data.replies.unshift({
        taskId: row.id,
        question: row.raw.message,
        askedAt: row.raw.updatedAt,
        body: reply.body,
        sequence: reply.sequence,
      });
      apply(data);
      lastSnapshot = "";
      if (deck?.isConnected && currentPage === "todo" && !dialog.open)
        await advanceCard(deck, "deliver");
      else {
        refresh();
        if (dialog.open && location.hash.endsWith("/" + row.id))
          showDetail(findTask(row.id));
        else {
          $("#sent").textContent = "返信しました";
          $("#sent").hidden = false;
          clearTimeout(toastTimer);
          toastTimer = setTimeout(() => ($("#sent").hidden = true), 3000);
        }
      }
    } finally {
      sending = false;
    }
  }
  function renderRuns() {
    const runs = rows
      .filter((r) => r.raw.scheduledAt)
      .sort((a, b) => a.raw.scheduledAt.localeCompare(b.raw.scheduledAt));
    $("#active").hidden = true;
    $("#overview").hidden = true;
    $("#plans").innerHTML =
      runs
        .map(
          (r) =>
            `<a class="card run" href="${link(r, "schedules")}"><strong>${r.title}</strong><time>${r.due} 予定</time>${statusTag(r.k)}</a>`,
        )
        .join("") ||
      '<div class="empty">定期予定から作成されたタスクはありません。</div>';
  }
  function emptyInbox() {
    if (data?.agents.length) return;
    $("#prompt").innerHTML =
      "<strong>AI と仕事を始めましょう</strong><small>エージェントを登録すると、AI からの質問にここで返信できます。</small>";
    $("#cards").innerHTML =
      '<div class="empty"><a class="setup-agent" href="#agents">AI エージェントを登録する →</a></div>';
  }
  function start() {
    $("#project-filter").onchange = renderBoard;
    sync(true);
    setInterval(() => sync(), 15000);
    window.addEventListener("focus", () => sync());
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) location.reload();
    });
  }
  return {
    api,
    sync,
    start,
    send,
    emptyInbox,
    renderRuns,
    initial(index) {
      const name = data?.agents[index - 1]?.name;
      if (!name) return "–";
      if (name === "Claude Code") return "✺";
      if (name === "Gemini CLI") return "✦";
      return escapeHtml(Array.from(name)[0].toUpperCase());
    },
    matches(row) {
      const id = $("#project-filter").value;
      return !id || (row.raw.projectId || "none") === id;
    },
  };
})();
