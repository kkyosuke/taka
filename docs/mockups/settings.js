// Settings for the board demo. Only the authenticated build uses Better Auth.
const preferences = (() => {
  const get = (selector) => document.querySelector(selector);
  const menu = get("#settings-menu"),
    profile = get("#profile"),
    editor = get("#edit-setting"),
    content = get("#settings-content");
  const live = document.body.hasAttribute("data-authenticated");
  const displayForm = get("#display-settings");
  const labels = {
    ...(live ? {usage: "使用量", plan: "プラン・お支払い", display: "表示と振動", integrations: "外部連携", instructions: "AIへの指示", support: "サポートに問い合わせ"} : {}),
    projects: "プロジェクト管理",
    project: "プロジェクト詳細",
    agents: "AIエージェント管理",
    notifications: "通知設定",
    account: "アカウント設定",
    mcp: "MCP接続設定",
  };
  const paths = {
    usage: "M4 20h16M7 16v-5M12 16V7M17 16v-8",
    plan: "M3 7l5 4 4-7 4 7 5-4-2 10H5zM6 20h12",
    projects: "M3 5h6l3 3h9v11H3z M3 11h18",
    agents:
      "M6 7h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3M12 7V3m-1 0h2M8 12v2m8-2v2M10 17h4",
    instructions: "M4 3h16v18H4zM8 8h8M8 12h8M8 16h5",
    integrations: "M9 15l6-6M7 11l-2 2a4.24 4.24 0 0 0 6 6l2-2M11 7l2-2a4.24 4.24 0 0 1 6 6l-2 2",
    notifications: "M4 17h16l-2-3V9a6 6 0 1 0-12 0v5z M10 20a2.3 2.3 0 0 0 4 0",
    account: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a8 6 0 0 1 16 0v2Z",
    display: "M3 4h18v13H3zM8 21h8M12 17v4",
    logout: "M10 4H4v16h6M9 12h12m-5-5 5 5-5 5",
    back: "M15 18l-6-6 6-6",
    plus: "M12 5v14M5 12h14",
    edit: "M4 20l4-1L20 7l-3-3L5 16zM14 7l3 3",
    tag: "M3 4h9l9 9-8 8-10-10zM8 8h.01",
    copy: "M9 9h11v12H9zM15 6V3H4v12h2",
    key: "M14 9a5 5 0 1 1 2 4L9 20H4v-5l7-7",
    check: "M5 12l4 4L19 6",
    close: "M6 6l12 12M6 18 18 6",
    trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
    question: "M3 5h18v12H10l-6 4v-4H3zM10 9a2 2 0 1 1 3 2l-1 1m0 2h.01",
    clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
    mail: "M3 5h18v14H3zM3 6l9 7 9-7",
    share: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75",
    todo: "M4 13V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v6l-4 6H8zM4 13h5l1.5 2.5h3L15 13h5",
    routing: "M3 12h5a4 4 0 0 0 4-4V5h8m-3-3 3 3-3 3M8 12a4 4 0 0 1 4 4v3h8m-3-3 3 3-3 3",
    schedule: "M21 10A9 9 0 0 0 4 8l-1 2m0-6v6h6M3 14a9 9 0 0 0 17 2l1-2m0 6v-6h-6M12 8v4l3 1",
    alert: "M12 9v4m0 4h.01M10.3 3.8L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z",
    megaphone: "M3 11v2a1 1 0 0 0 1 1h2l4 5V5L6 10H4a1 1 0 0 0-1 1Zm12-3.5a5 5 0 0 1 0 9M18 5a8.5 8.5 0 0 1 0 14",
    mention: "M16 12a4 4 0 1 1-4-4 4 4 0 0 1 4 4Zm0 0v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-5.5 8.28",
  };
  const glyph = (name) => icon(paths[name]);
  const menuTile = (name, tone = name) =>
    `<span class="menu-icon-tile" data-menu-tone="${tone}" aria-hidden="true">${glyph(name)}</span>`;
  const palette = [
    ["#205bda", "青"],
    ["#8354d6", "紫"],
    ["#09977d", "緑"],
    ["#e88719", "オレンジ"],
  ];
  const projects = live
    ? []
    : [
        { name: "taka", color: palette[0][0], ids: [123, 125, 120, 122] },
        { name: "クライアント A", color: palette[1][0], ids: [124, 126, 128] },
        { name: "個人", color: palette[2][0], ids: [121, 119] },
      ];
  const agents = live
    ? []
    : [
        { name: "Codex", a: 1, last: "2 分前", active: true },
        { name: "Claude Code", a: 2, last: "6 分前", active: true },
        { name: "Gemini CLI", a: 3, last: "昨日 18:42", active: false },
      ];
  const alerts = [
    ["question", "返信待ち", "AIから質問が届いたとき"],
    ["completion", "タスクの完了", "AIが作業を終えたとき"],
    ["schedule_start", "定期タスクの開始", "AIが作業を始めたとき"],
    ["schedule_overdue", "定期タスクの未着手", "予定から1時間後も未着手"],
    ["mention", "チームメモの @メンション", "共有タスクでメンションされたとき"],
    ["announcement", "運営からのお知らせ", "新機能やメンテナンス情報"],
  ];
  const channels = { push: "プッシュ", email: "メール" };
  const demoChoices = live ? null : {
    emailEnabled: true, pushEnabled: false,
    push: { question: true, schedule_overdue: true, mention: true },
    email: { question: true, completion: true, mention: true, announcement: true },
  };
  let origin = "todo",
    demoName = "Kyosuke",
    passkey = "自分のスマホ";
  function escape(text) {
    if (typeof escapeHtml === "function") return escapeHtml(text);
    return String(text ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }
  const iconRevisionPattern =
    window.takaAgentIcons?.revisionPattern ??
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  let iconRevision = document.body.dataset.profileIcon ?? null;
  function paintProfileIcon() {
    for (const el of document.querySelectorAll(".initials")) {
      if (el.querySelector("img")?.dataset.revision === iconRevision) continue;
      el.querySelector("img")?.remove();
      if (!iconRevision || !iconRevisionPattern.test(iconRevision)) continue;
      const img = document.createElement("img");
      img.alt = "";
      img.dataset.revision = iconRevision;
      img.addEventListener("error", () => img.remove(), { once: true });
      img.src = "/api/account/profile-icon?v=" + encodeURIComponent(iconRevision);
      el.append(img);
    }
  }
  function identity(name, email, revision) {
    get("#profile-name").textContent = name;
    get("#profile-email").textContent = email;
    const initials = Array.from(name.trim()).slice(0, 2).join("").toUpperCase();
    for (const el of document.querySelectorAll(".initials")) {
      if (el.firstChild?.nodeType === Node.TEXT_NODE) el.firstChild.data = initials;
      else el.prepend(document.createTextNode(initials));
    }
    if (revision !== undefined) {
      iconRevision = revision;
      if (revision) document.body.dataset.profileIcon = revision;
      else delete document.body.dataset.profileIcon;
      if (live) liveBoard.refreshOwnerAvatars?.();
    }
    if (live) paintProfileIcon();
  }
  const menuGroups = [
    ["個人設定", ["account", "notifications", ...(live ? ["display", "integrations", "instructions"] : [])]],
    ["ボード管理", [...(live ? ["usage", "plan"] : []), "projects", "agents"]],
  ];
  function list(current, { mobileShortcut = false } = {}) {
    const trailing = current ? arrow : "";
    const link = (key) =>
      `<a href="#${key}" ${key === "display" ? "data-display" : ""} ${key === current ? 'aria-current="page"' : ""}>${glyph(key)}${labels[key]}${trailing}</a>`;
    const groups = menuGroups.map(([name, keys]) =>
      `<div class="preference-group" role="group" aria-label="${name}">
        <div class="preference-heading" aria-hidden="true">${name}</div>
        ${keys.map(link).join("")}
        ${mobileShortcut && name === "個人設定" ? '<button type="button" data-ask-companion aria-haspopup="dialog">' + glyph("question") + '<span data-ask-companion-label>ハヤテに聞く</span></button>' : ""}
      </div>`,
    );
    return groups.join("") + `<button type="button" data-action="logout">${glyph("logout")}ログアウト</button>`;
  }
  function init() {
    get("#settings-menu .preferences-list").innerHTML = list(undefined, { mobileShortcut: live });
    profile.onclick = () => {
      const askLabel = menu.querySelector("[data-ask-companion-label]");
      if (askLabel) askLabel.textContent = `${window.takaCompanion.current.name}に聞く`;
      const rect = profile.getBoundingClientRect();
      menu.style.setProperty(
        "--menu-right",
        Math.max(10, innerWidth - rect.right) + "px",
      );
      menu.style.setProperty("--menu-top", rect.bottom + 8 + "px");
      profile.focus({ preventScroll: true });
      const arrive = window.takaSettings?.beforeMenu();
      menu.showModal();
      arrive?.(menu);
      profile.setAttribute("aria-expanded", "true");
    };
    menu.onclose = () => profile.setAttribute("aria-expanded", "false");
    for (const popup of [editor, menu])
      popup.addEventListener("click", (e) => {
        if (e.target === popup) {
          const r = popup.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            popup.close();
        }
      });
    menu.addEventListener("click", (e) => {
      const askCompanion = e.target.closest("[data-ask-companion]");
      const start = e.target.closest(".dialog-dismiss")?.getBoundingClientRect();
      if (e.target.closest("a,button")) menu.close();
      if (start) window.takaSettings?.returnFromMenu(start);
      if (askCompanion) openHayate();
    });
    if (live) {
      paintProfileIcon();
      fetch("/api/auth/get-session")
        .then((r) => r.json())
        .then((s) => {
          if (s?.user) identity(s.user.name, s.user.email);
        })
        .catch(() => {});
    }
  }
  function heading(key, back, meta) {
    const title = `<h1>${meta?.title ? escape(meta.title) : labels[key]}</h1>`;
    if (live && window.takaSettings)
      return window.takaSettings.heading(back, title, key, meta);
    const returnTo = (
      key === "mcp"
        ? labels.agents
        : key === "project"
          ? (back === "notifications" ? labels.notifications : labels.projects)
          : pages[back]
    ) + "に戻る";
    const backLink = `<a href="#${back}" class="s-back icon-button" title="${returnTo}" aria-label="${returnTo}">${glyph("back")}</a>`;
    return `<div class="s-page-heading">${backLink}${title}</div>`;
  }
  let loaded = !live, boardFailed = false;
  function pendingSettings(label, count = 2, kind = "list") {
    return `<div class="settings-pending" data-settings-pending="${kind}">
      <span class="sr-only" role="status">${label}を取得しています</span>
      <div class="s-list settings-placeholder" aria-busy="true">
        ${Array.from({ length: count }, () =>
          '<div class="settings-placeholder-line" aria-hidden="true"><i class="taka-sk taka-sk--rect"></i><b class="taka-sk taka-sk--strong"></b><small class="taka-sk"></small></div>',
        ).join("")}
      </div></div>`;
  }
  const boardError = () => '<div class="settings-fetch-error"><p role="alert">設定を取得できませんでした。</p><button type="button" class="s-primary" data-board-retry>再読み込み</button></div>';
  function boardSettingsState(failed) {
    if (loaded || boardFailed === failed) return;
    boardFailed = failed;
    const [key, id, sub] = location.hash.slice(1).split("/");
    if (currentPage !== "settings" || !["agents", "projects", "project", "mcp", "instructions"].includes(key)) return;
    const refocus = document.activeElement?.matches("#settings-content [data-board-retry]");
    route(key, id, "", sub);
    if (refocus) get("#settings-content .settings-up")?.focus({preventScroll:true});
  }
  const boardPending = label => boardFailed ? boardError() : pendingSettings(label);
  function listHeading(kind, name, count, description) {
    const label = name + "を追加";
    const summary = count ? description : name + "はまだありません。";
    return `<div class="s-list-heading">
      <h2>${name}一覧 ${loaded ? `<small>${count}</small>` : ""}</h2>
      <button class="s-primary icon-button" type="button" data-action="${kind}" aria-label="${label}" title="${label}" ${kind === "project" && !loaded ? "disabled" : ""}>${glyph("plus")}</button>
      ${loaded ? `<p class="s-note">${summary}</p>` : '<p class="s-note s-note-skeleton" aria-hidden="true"><span class="taka-sk" style="inline-size:56%;block-size:12px"></span></p>'}
    </div>`;
  }
  function update(items, tags, tasks) {
    loaded = true;
    const now = Date.now();
    const workByAgent = new Map();
    const idsByProject = new Map();
    for (const t of tasks) {
      if (t.agentId && (t.status === "in_progress" || t.status === "waiting_for_input")) {
        let work = workByAgent.get(t.agentId);
        if (!work) workByAgent.set(t.agentId, (work = []));
        work.push(t);
      }
      if (t.projectId) {
        let ids = idsByProject.get(t.projectId);
        if (!ids) idsByProject.set(t.projectId, (ids = []));
        ids.push(t.id);
      }
    }
    agents.splice(
      0,
      agents.length,
      ...items.map((a, i) => ({
        ...a,
        a: i + 1,
        work: workByAgent.get(a.id) || [],
        last: a.lastSeenAt ? formatTime(a.lastSeenAt) : "未使用",
        oauth: Date.parse(a.oauthExpiresAt) > now,
        active: !a.revokedAt && Date.parse(a.expiresAt) > now,
      })),
    );
    projects.splice(
      0,
      projects.length,
      ...tags.map((tag) => ({
        ...tag,
        ids: idsByProject.get(tag.id) || [],
      })),
    );
    renderProjectTags(tasks);
    refreshProjectPreferencesSection();
  }
  function workLinks(work) {
    return work.map(task=>{
      const label=task.stalled ? "停滞中" : task.latestKind==="question" ? "返信待ち" : task.latestKind==="reply" ? "再開待ち":"進行中";
      return `<a class="agent-work" href="#tasks/${task.id}"><span>${escape(task.title)}</span><b class="${task.stalled?"late":""}">${label} ›</b></a>`;
    }).join("");
  }
  function agentTasks(item, counts, expanded) {
    return `<details class="s-agent-tasks" data-agent-work="${item.id}" ${expanded ? "open" : ""}>
      <summary><span class="sr-only">${escape(item.name)}のタスク: </span>${counts}${arrow}</summary>
      ${workLinks(item.work)}</details>`;
  }
  function compactTime(iso, empty) {
    if (!iso) return empty;
    const full = formatTime(iso);
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0,10);
    const sameDay = new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0,10) === today;
    return `<time datetime="${escape(iso)}" title="${full}">${sameDay ? full.slice(-5) : full}</time>`;
  }
  function agentsView(expanded = new Set()) {
    const guide = live ? `<a class="s-line s-guide-link" href="/#plugins">${menuTile("integrations")}<strong>プラグインの接続ガイド</strong>${arrow}</a>` : "";
    return (
      listHeading("agent", "エージェント", agents.length,
        live ? `直近5分に通信あり ${agents.filter(a => a.recentlyActive).length}件 · 日本時間`
          : `接続中 ${agents.filter(a => a.active).length}件`,
      ) +
      (!loaded ? boardPending("AIエージェント") : `<div class="s-list">${agents
        .map((item, i) => {
          const counts = live
            ? `進行中 ${item.work.filter((t) => t.status === "in_progress").length}・確認待ち ${item.work.filter((t) => t.status === "waiting_for_input").length}`
            : "";
          return `
      <a class="s-line agent-summary" href="#mcp/${live ? item.id : i}">
        ${avatar(item.a)}
        <div><strong>${escape(item.name)}</strong>${live && (item.oauth || item.active) ? `<small class="agent-method">${[item.oauth && "OAuth", item.active && "API キー"].filter(Boolean).join(" ・ ")}</small>` : ""}
          ${live ? `<small class="agent-times"><span>最終通信 ${compactTime(item.lastSeenAt,"未使用")}</span>
            <span title="自分宛ての依頼・返信・作業を検索した最終時刻">担当巡回 ${compactTime(item.lastPatrolAt,"未確認")}</span></small>`
            : `<small>最終接続　${item.last}</small>`}</div>
        <span class="s-state ${(live ? item.recentlyActive : item.active) ? "online" : ""}">${live ? (item.recentlyActive ? "通信あり" : item.active || item.oauth ? "通信なし" : "未接続") : item.active ? "接続中" : "未接続"}</span>${arrow}
      </a>${live && item.work.length ? agentTasks(item, counts, expanded.has(item.id)) : ""}`;
        })
        .join("")}</div>`) + guide
    );
  }
  function integrationsView() {
    return `<div id="integrations"><div class="s-list-heading">
      <h2>サービス <small>0</small></h2>
      <button type="button" class="s-primary" aria-label="サービスを追加" aria-haspopup="dialog">${glyph("plus")}追加</button>
      <p class="s-note" role="status"></p>
    </div>
    <dialog id="integration-picker" closedby="any" aria-labelledby="integration-title" aria-describedby="integration-empty">
      <form method="dialog" class="s-top">
        <h2 id="integration-title">サービスを追加</h2>
        <button type="submit" aria-label="閉じる">${glyph("close")}</button>
      </form>
      <p id="integration-empty">${glyph("integrations")}現在、連携できる<wbr>サービスはありません。</p>
    </dialog></div>`;
  }
  const shareRoleLabels = window.takaSharing?.roleLabels ?? {
    owner: "所有者",
    admin: "管理者",
    editor: "編集者",
    viewer: "閲覧者",
  };
  let projectDetailParent = "projects";
  function normalizeProjectTab(tab) {
    if (!live) return "edit";
    return tab === "share" || tab === "notify" || tab === "tags" ? tab : "edit";
  }
  function projectRowHtml(p, i) {
    const href = "#project/" + encodeURIComponent(live ? p.id : String(i));
    const memberTotal = p.memberCount ? p.memberCount + 1 : 0;
    const muted = live && p.preferences && p.preferences.emailEnabled === false && p.preferences.pushEnabled === false;
    const badges = [
      p.shared
        ? `<span class="s-role-badge">${shareRoleLabels[p.role] || "閲覧者"}</span>`
        : live && p.memberCount
          ? '<span class="s-role-badge">共有中</span>'
          : "",
      muted ? '<span class="s-project-muted-badge">通知オフ</span>' : "",
    ].filter(Boolean).join("");
    const meta = p.shared
      ? `所有者: ${escape(p.ownerName || "")} ・ ${p.ids.length} 件`
      : `${p.ids.length} 件${live && memberTotal > 1 ? ` ・ 共有 ${memberTotal}人` : ""}`;
    return `<div class="s-project-row" data-project-id="${escape(p.id ?? i)}">
      <a class="s-line s-project-item${p.shared ? " s-line-shared" : ""}" href="${href}">
        <span class="s-tile" style="--accent:${p.color}">${p.defaults?.icon ? `<img width="36" height="36" alt="" src="${escape(p.defaults.icon)}">` : glyph("tag")}</span>
        <span class="s-project-copy">
          <span class="s-project-title-row"><strong id="proj-name-${escape(p.id ?? i)}">${escape(p.name)}</strong>${badges}</span>
          <small>${meta}</small>
        </span>
        ${arrow}
      </a>
    </div>`;
  }
  function projectsView() {
    const ownEntries = projects
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => !p.shared);
    const sharedEntries = projects
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.shared);
    const ownMarkup = ownEntries.map(({ p, i }) => projectRowHtml(p, i)).join("");
    const sharedMarkup = sharedEntries.length
      ? `<div class="s-shared-section"><h3 class="s-subheading">共有されているプロジェクト</h3><div class="s-list s-project-list">${sharedEntries
          .map(({ p, i }) => projectRowHtml(p, i))
          .join("")}</div></div>`
      : "";
    return (
      listHeading(
        "project",
        "プロジェクト",
        ownEntries.length,
        live
          ? "プロジェクトを選ぶと、編集・共有・通知設定をまとめて管理できます。"
          : "タスクを分類するタグとして使えます。",
      ) +
      (!loaded
        ? boardPending("プロジェクト")
        : `<div class="s-list s-project-list">${ownMarkup}</div>${sharedMarkup}`)
    );
  }
  let saving;
  const noticePath = "notifications/channels";
  function pendingNotices() {
    return pendingSettings("通知の設定", alerts.length, "notifications");
  }
  async function loadNotices() {
    const panel = get("#channel-options");
    if (!panel) return;
    if (!panel.querySelector("[data-settings-pending]"))
      panel.innerHTML = pendingNotices();
    try {
      await saving;
      const choices = await liveBoard.api(noticePath);
      if (!panel.isConnected) return;
      if (typeof choices.emailEnabled !== "boolean" || !alerts.every(([topic]) => Object.keys(channels).every(
        (key) => typeof choices?.[key]?.[topic] === "boolean",
      ))) throw Error("Invalid notification settings");
      panel.innerHTML = channelTable(choices);
      arrangeNotices();
    } catch {
      if (!panel.isConnected) return;
      panel.innerHTML =
        '<div class="settings-fetch-error"><p role="alert">通知の設定を読み込めませんでした。</p><button class="s-primary" type="button">再読み込み</button></div>';
      panel.querySelector("button").onclick = loadNotices;
    }
  }
  function channelTitle(channel) {
    const push = channel === "push";
    return `<span class="channel-symbol">${glyph(push ? "notifications" : "mail")}</span>
      <span class="channel-copy"><strong>${channels[channel]}通知</strong>
      <small>${push ? "この端末で受け取る" : "確認済みのアドレスに送信"}</small></span>`;
  }
  function channelGroup(channel, enabled) {
    return `<section id="${channel}-group" class="channel-group">
      <label class="channel-master">${channelTitle(channel)}
        <input type="checkbox" role="switch" aria-label="${channels[channel]}通知"
          data-master="${channel}" ${enabled ? "checked" : ""}>
      </label>
      <div class="topic-list" id="${channel}-topics"></div>
    </section>`;
  }
  let projectPrefSaving = false;
  const projectPrefLabels = {
    showInTodo: "Todo に表示",
    emailEnabled: "メール通知",
    pushEnabled: "プッシュ通知",
  };
  function projectPrefControlsHtml(p) {
    const prefs = p.preferences || { showInTodo: p.role !== "viewer", emailEnabled: true, pushEnabled: true };
    const viewerOnly = p.role === "viewer";
    const showChecked = !viewerOnly && prefs.showInTodo !== false;
    const emailChecked = prefs.emailEnabled !== false;
    const pushChecked = prefs.pushEnabled !== false;
    const pid = escape(p.id);
    const pname = escape(p.name);
    return `<div class="project-pref-controls" data-project-pref-group="${pid}">
      <label class="project-pref-row" data-disabled="${viewerOnly}">
        ${menuTile("todo")}
        <span class="project-pref-copy">Todo に表示${viewerOnly ? "<small>閲覧者は変更できません</small>" : "<small>質問カード・提案・お知らせを Todo に表示</small>"}</span>
        <input type="checkbox" role="switch" aria-label="${pname}のTodo に表示"
          data-project-pref="showInTodo" data-project-id="${pid}" ${showChecked ? "checked" : ""} ${viewerOnly ? "disabled" : ""}>
      </label>
      <label class="project-pref-row">
        ${menuTile("mail")}
        <span class="project-pref-copy">メール通知<small>このプロジェクトのメール通知を受け取る</small></span>
        <input type="checkbox" role="switch" aria-label="${pname}のメール通知"
          data-project-pref="emailEnabled" data-project-id="${pid}" ${emailChecked ? "checked" : ""}>
      </label>
      <label class="project-pref-row">
        ${menuTile("notifications")}
        <span class="project-pref-copy">プッシュ通知<small>このプロジェクトの端末通知を受け取る</small></span>
        <input type="checkbox" role="switch" aria-label="${pname}のプッシュ通知"
          data-project-pref="pushEnabled" data-project-id="${pid}" ${pushChecked ? "checked" : ""}>
      </label>
    </div>`;
  }
  function projectPreferencesInner() {
    const header = `<div class="channel-heading"><h3 id="project-prefs-heading">プロジェクト別の通知・Todo 設定</h3></div>
      <p class="channel-guide">プロジェクトごとに、Todo への表示とメール・プッシュ通知の受信を切り替えられます。</p>`;
    if (!loaded) return header + boardPending("プロジェクト別の通知設定");
    if (!projects.length) return header + '<p class="s-note">プロジェクトはまだありません。</p>';
    const cards = projects
      .map((p) => {
        const sub = p.shared
          ? `所有者: ${escape(p.ownerName || "")} ・ ${shareRoleLabels[p.role] || "閲覧者"}`
          : "自分のプロジェクト";
        return `<article class="project-pref-card" data-project-pref-card="${escape(p.id)}">
          <div class="project-pref-head">
            <span class="project-pref-dot" style="--accent:${escape(p.color || "#205bda")}" aria-hidden="true"></span>
            <div class="project-pref-title">
              <strong>${escape(p.name)}${p.shared ? '<span class="project-shared-badge">共有</span>' : ""}</strong>
              <small>${sub}</small>
            </div>
            <a class="project-pref-detail-link" href="#project/${encodeURIComponent(p.id)}/notify" aria-label="${escape(p.name)}の詳細を開く">詳細${arrow}</a>
          </div>
          ${projectPrefControlsHtml(p)}
        </article>`;
      })
      .join("");
    return `${header}<div class="project-prefs-list">${cards}</div>`;
  }
  function refreshProjectPreferencesSection() {
    if (!live || projectPrefSaving) return;
    const host = get("#project-notification-preferences");
    if (!host || host.hidden) return;
    host.innerHTML = projectPreferencesInner();
  }
  function notificationsView() {
    return `<div id="notices">
      <div class="channel-heading"><h3 id="channels-heading">受け取る通知</h3></div>
      ${live ? '<p class="channel-guide">種類ごとの選択は、すべての端末で共通です。</p>' : ""}
      <div id="channel-preferences">
        ${live ? "" : channelGroup("push", demoChoices.pushEnabled)}
        <div id="channel-options">${live ? pendingNotices() : channelTable(demoChoices)}</div>
      </div>
      ${live ? `<section id="project-notification-preferences" class="project-prefs-section" aria-labelledby="project-prefs-heading" hidden></section>` : ""}
    </div>`;
  }
  const topicIcons = {
    question: ["question", "question"],
    completion: ["check", "check"],
    schedule_start: ["schedule", "schedule"],
    schedule_overdue: ["alert", "alert"],
    mention: ["mention", "mention"],
    announcement: ["megaphone", "notifications"],
  };
  function channelTable(choices) {
    const columns = Object.entries(channels);
    return `<table class="channel-table" aria-labelledby="channels-heading">
      <thead><tr><th scope="col">通知の種類</th>${columns.map(([key, title]) =>
        `<th scope="col"><span class="channel-th-label">${glyph(key === "push" ? "notifications" : "mail")}<span>${title}</span></span></th>`).join("")}</tr></thead>
      <tbody>${alerts.map(([topic, title, sub]) => {
        const [iconName, tone] = topicIcons[topic] || ["notifications", "notifications"];
        return `<tr><th scope="row"><span class="notice-topic-head">${menuTile(iconName, tone)}<span class="notice-topic-copy">${title}<small>${sub}</small></span></span></th>${columns.map(([key, label]) =>
          `<td data-slot="${key}-${topic}"><label class="topic-choice">
            <span class="topic-choice-label">${menuTile(iconName, tone)}<span class="topic-choice-copy">${title}${topic === "schedule_overdue" ? `<small>${sub}</small>` : ""}</span></span>
            <input type="checkbox" role="switch" aria-label="${title}の${label}通知"
              data-notice="${topic}" data-channel="${key}" ${choices[key][topic] ? "checked" : ""}>
          </label></td>`,
        ).join("")}</tr>`;
      }).join("")}</tbody>
    </table>
    ${channelGroup("email", choices.emailEnabled)}
    <p class="s-note notice-auto-hint">${live ? "変更は自動で保存されます。" : "デモでは通知は送信されません。"}</p>`;
  }
  function updateMasters(panel) {
    for (const master of panel.querySelectorAll("[data-master]")) {
      // A layout change during a save must not unlock controls or reveal unsaved choices.
      if (master.disabled) continue;
      const channel = master.dataset.master;
      master.closest(".channel-group").dataset.enabled = String(master.checked);
      for (const input of panel.querySelectorAll(`[data-channel="${channel}"]`))
        input.disabled = !master.checked && (channel === "email" || phone.matches);
    }
  }
  // Move the same controls between the two layouts, preserving edits on rotation.
  function arrangeNotices() {
    const panel = get("#channel-preferences");
    if (!panel) return;
    const device = panel.querySelector(".device-push");
    if (device) {
      if (phone.matches) panel.prepend(device);
      else panel.append(device);
    }
    for (const input of panel.querySelectorAll("[data-notice]")) {
      const { channel, notice } = input.dataset;
      const host = panel.querySelector(phone.matches
        ? `#${channel}-topics` : `[data-slot="${channel}-${notice}"]`);
      host?.append(input.closest("label"));
    }
    updateMasters(panel);
  }
  phone.addEventListener("change", arrangeNotices);
  function deletionSection(agent) {
    return `<section class="agent-deletion">
      <h3>エージェントの削除</h3>
      ${agent.work.length
        ? `<p class="s-note">削除するには、次のタスクを別の AI に引き継ぐか、完了または中止してください。</p>
           ${workLinks(agent.work)}`
        : '<p class="s-note">OAuth 接続を解除し、API キーを失効させます。タスクと報告履歴は残ります。</p>'}
      <button type="button" class="s-danger" data-action="delete-agent" data-agent-id="${agent.id}"
        ${agent.work.length ? "disabled" : ""}>${glyph("trash")}エージェントを削除</button>
    </section>`;
  }
  function mcpCapabilitiesSection() {
    const taskApi = `<div class="mcp-capabilities-group">
          <h4>タスク API の URL</h4>
          <div class="s-code"><code>${escape(location.origin)}/api/tasks</code></div>
        </div>`;
    const caps = window.takaMcpCapabilities;
    if (!caps || (!caps.prompts?.length && !caps.resources?.length && !caps.resourceTemplates?.length)) {
      return `<details><summary>タスク API の URL</summary><div class="s-code"><code>${escape(location.origin)}/api/tasks</code></div></details>`;
    }
    const promptItems = (caps.prompts || [])
      .map(
        (p) => `<div class="mcp-cap-item" data-mcp-prompt="${escape(p.name)}">
          <div class="mcp-cap-meta">
            <code class="mcp-cap-code">/${escape(p.name)}</code>
            <span class="mcp-cap-title">${escape(p.title)}</span>
            <span class="mcp-cap-desc">${escape(p.description)}</span>
          </div>
          <button type="button" class="mcp-cap-copy" data-action="copy-mcp-cap" data-copy-value="/${escape(p.name)}" aria-label="${escape(p.name)} をコピー" title="${escape(p.name)} をコピー">${glyph("copy")}</button>
        </div>`,
      )
      .join("");
    const resourceItems = [...(caps.resources || []), ...(caps.resourceTemplates || [])]
      .map((r) => {
        const uri = r.uri || r.uriTemplate;
        return `<div class="mcp-cap-item" data-mcp-resource="${escape(uri)}">
          <div class="mcp-cap-meta">
            <code class="mcp-cap-code">${escape(uri)}</code>
            <span class="mcp-cap-title">${escape(r.title)}</span>
            <span class="mcp-cap-desc">${escape(r.description)}</span>
          </div>
          <button type="button" class="mcp-cap-copy" data-action="copy-mcp-cap" data-copy-value="${escape(uri)}" aria-label="${escape(uri)} をコピー" title="${escape(uri)} をコピー">${glyph("copy")}</button>
        </div>`;
      })
      .join("");
    return `<details class="mcp-capabilities" data-mcp-capabilities>
      <summary>定型プロンプト・API 詳細</summary>
      <div class="mcp-capabilities-body">
        <p class="s-note">スキル機能を持たない MCP クライアントでも、次の定型プロンプト（Prompts）と参照リソース（Resources）を直接利用できます。</p>
        <div class="mcp-capabilities-group">
          <h4>定型プロンプト（Prompts）</h4>
          ${promptItems}
        </div>
        <div class="mcp-capabilities-group">
          <h4>参照リソース（Resources）</h4>
          ${resourceItems}
        </div>
        ${taskApi}
      </div>
    </details>`;
  }
  function mcpView(i) {
    const agent = agents[i];
    if (live) {
      if (!agent) return loaded ? '<p class="s-note" role="status">エージェントが見つかりません。</p>' : boardPending("接続設定");
      return `<div class="s-line mcp-agent">${avatar(agent.a)}<div><strong>${escape(agent.name)}</strong><small>最終利用　${agent.last}</small></div><button type="button" class="icon-button agent-icon-edit" data-action="agent-icon" data-agent-id="${agent.id}" aria-label="アイコンを変更" title="アイコンを変更">${glyph("edit")}</button></div>
        <h3>接続と認証</h3>
        <div class="mcp-states">
          <span>OAuth　${agent.oauth ? "接続中" : "未接続"}</span>
          <span>${agent.active ? "API キー　有効" : "有効な API キーなし"}</span>
        </div>
        <p class="s-note">Codex・ChatGPT・Claude Code に次の URL（Streamable HTTP）を設定し、OAuth でこの AI を選択します。</p>
        <div class="s-code"><code>${escape(location.origin)}/mcp</code><button data-action="copy" aria-label="MCP の URL をコピー" title="MCP の URL をコピー">${glyph("copy")}</button></div>
        <p class="s-note">${agent.oauth ? "OAuth　" + escape(agent.oauthName) + "　有効期限 " + formatTime(agent.oauthExpiresAt) + "（日本時間）" : "OAuth なら API キーの発行は不要です。"}</p>
        ${agent.oauth ? `<button class="s-danger" data-action="disconnect-oauth" data-agent-id="${agent.id}">OAuth 接続を解除</button>` : ""}
        <div class="mcp-permissions" role="group" aria-labelledby="mcp-permissions-title">
          <h3 id="mcp-permissions-title">このAIの権限</h3>
          <label class="s-line">${menuTile("projects")}<div><strong>プロジェクトの作成・編集を許可</strong><small>この AI の OAuth と API キーに適用されます。削除はできません。</small></div>
            <input type="checkbox" role="switch" data-projects-permission="${agent.id}" ${agent.manageProjects ? "checked" : ""}></label>
          <label class="s-line">${menuTile("instructions")}<div><strong>指示の更新を許可</strong><small>ボード全体とプロジェクトの指示を変更できます。</small></div>
            <input type="checkbox" role="switch" data-instructions-permission="${agent.id}" ${agent.manageInstructions ? "checked" : ""}></label>
          <label class="s-line">${menuTile("routing")}<div><strong>受付依頼の振り分けを許可</strong><small>未割当のざっくり依頼だけに担当予定を設定できます。AI は自動で起動しません。</small></div>
            <input type="checkbox" role="switch" data-intake-permission="${agent.id}" ${agent.routeIntake ? "checked" : ""}></label>
          <label class="s-line">${menuTile("schedule")}<div><strong>子タスクの担当変更を許可</strong><small>担当する定期予定で、同じボードの他のAIに子タスクを割り当てられます。</small></div>
            <input type="checkbox" role="switch" data-schedule-steps-permission="${agent.id}" ${agent.assignScheduleSteps ? "checked" : ""}></label>
        </div>
        <h3>API キー</h3>
        <p class="s-note">このキーを持つ AI はボード全体のタスクと返信を読み、タスクを登録・更新できます。AI ごとに別のキーを使ってください。</p>
        <p class="s-note">${agent.active ? "有効期限　" + formatTime(agent.expiresAt) + "（日本時間）" : "キーは発行から 90 日間有効です。"}</p>
        <div id="key-result" role="status"></div>
        <button class="s-primary" data-action="issue" data-agent-id="${agent.id}">${agent.active ? "API キーを再発行" : "API キーを発行"}</button>
        ${agent.active ? `<button class="s-danger" data-action="revoke" data-agent-id="${agent.id}">API キーを失効</button>` : ""}
        ${mcpCapabilitiesSection()}
        ${deletionSection(agent)}`;
    }
    return `<div class="s-line">${avatar(agent.a)}<div><strong>${escape(agent.name)}</strong><small>最終接続　${agent.last}</small></div><span class="s-state ${agent.active ? "online" : ""}">${agent.active ? "接続中" : "未接続"}</span></div>
    <h3>接続方法</h3><ol class="s-guide"><li>AI クライアントで MCP サーバーを追加します。</li><li>通信方式に Streamable HTTP を選び、以下の URL を入力します。</li></ol>
    <div class="s-code"><code>https://taka.example/mcp</code><button data-action="copy" aria-label="URLをコピー" title="URLをコピー">${glyph("copy")}</button></div>
    <p class="s-note">接続手順のデモ用 URL です。</p>
    <button class="s-primary" data-action="connect" data-index="${i}">${agent.active ? "接続を解除" : "接続を試す"}（デモ）</button>`;
  }
  function accountTitle(key) {
    return key === "support"
      ? "お問い合わせフォーム"
      : key === "usage"
        ? labels.usage
        : key === "plan"
          ? labels.plan
          : labels.account;
  }
  function accountView(key) {
    if (live) return `<div id="account-controls" data-view="${key}">${pendingSettings(accountTitle(key), 4, key === "plan" || key === "usage" ? "plan" : "account")}</div>`;
    return `<h3>プロフィール</h3><div class="s-list">
    <button class="s-line" data-action="name"><span class="s-tile">${glyph("account")}</span><div><strong>${escape(demoName)}</strong><small>kyosuke@example.com</small></div>${glyph("edit")}</button></div>
    <h3>パスキー</h3><p class="s-lead">Face ID、指紋、端末の PIN でログインできます。</p>
    ${passkey ? `<div class="s-line"><span class="s-tile">${glyph("key")}</span><strong>${escape(passkey)}</strong><button class="s-danger" data-action="remove-key">削除</button></div>` : `<button class="s-primary" data-action="key">${glyph("plus")}パスキーを登録</button>`}
    <p class="s-note">このプレビューでは端末にパスキーを保存しません。</p>`;
  }
  function agentViewState() {
    const expanded = new Set(
      Array.from(
        content.querySelectorAll("[data-agent-work][open]"),
        (group) => group.dataset.agentWork,
      ),
    );
    const active = document.activeElement;
    return {
      expanded,
      href: content.contains(active) ? active.getAttribute("href") : null,
      agentId: active?.closest("[data-agent-work]")?.dataset.agentWork,
      addFocused: content.contains(active) && active.matches('[data-action="agent"]'),
    };
  }
  function restoreAgentFocus({ href, agentId, addFocused }) {
    const byHref = (value) =>
      Array.from(content.querySelectorAll("a[href]")).find(
        (link) => link.getAttribute("href") === value,
      );
    const summary = agentId
      ? content.querySelector(`[data-agent-work="${CSS.escape(agentId)}"] summary`)
      : null;
    const target = byHref(href) || summary ||
      (agentId ? byHref("#mcp/" + agentId) : null) ||
      (addFocused ? content.querySelector('[data-action="agent"]') : null);
    target?.focus({ preventScroll: true });
  }
  let unmountAccount;
  async function loadAccount(host) {
    try {
      const { mount } = await import("/live/account.bundle.js");
      if (host.isConnected) unmountAccount = mount(host, identity);
    } catch {
      if (host.isConnected) {
        const support = host.dataset.view === "support";
        const title = accountTitle(host.dataset.view);
        host.innerHTML = `<div class="settings-fetch-error"><p role="alert">${title}を開けませんでした。</p><a href="${support ? "/account/support" : "/account"}">${title}を直接開く</a></div>`;
      }
    }
  }
  function projectEditFieldsHtml(project) {
    const defaults = project?.defaults;
    const projectAgents = project ? (liveBoard.availableAgents?.(project.id) ?? agents) : agents;
    return projectColors(project?.color) + (live ? `
      <div class="project-upload">
        <label class="project-upload-pick">
          <span class="s-tile">${defaults?.icon ? `<img alt="" src="${escape(defaults.icon)}">` : glyph("tag")}</span>
          <span>アイコンを選ぶ<small>PNG・JPEG・WebP / 8MBまで</small></span>
          <input name="icon" type="file" accept="image/png,image/jpeg,image/webp">
        </label>
        <input type="hidden" name="removeIcon" value="">
        <button type="button" class="project-icon-clear" aria-label="アイコンを削除" title="アイコンを削除"${defaults?.icon ? "" : " hidden"}>${glyph("close")}</button>
      </div>
      <label>既定の担当 AI<select name="defaultAgent"><option value="">指定なし</option>
      ${projectAgents.map(a => `<option value="${escape(a.id)}" ${a.id===defaults?.agentId ? "selected" : ""}>${escape(a.name)}</option>`).join("")}</select></label>
      <label>詳細<textarea name="instructions" maxlength="1200" rows="3">${escape(defaults?.instructions || "")}</textarea></label>
      <small>詳細は担当AIに共有されます。秘密情報は入力しないでください。</small>` : "");
  }
  function bindProjectEditControls(root, onColorChange) {
    const picker = root.querySelector("[name=customColor]");
    if (picker) {
      const mark = picker.nextElementSibling;
      const radios = root.querySelectorAll("[name=color]");
      picker.oninput = () => {
        for (const radio of radios) radio.checked = false;
        mark.style.setProperty("--accent", picker.value);
        mark.textContent = "✓";
        onColorChange?.(picker.value);
      };
      for (const radio of radios) radio.onchange = () => {
        mark.textContent = "+";
        picker.value = radio.value;
        onColorChange?.(radio.value);
      };
    }
    const file = root.querySelector("[name=icon]");
    if (file) {
      const tile = root.querySelector(".project-upload .s-tile");
      const removeIcon = root.querySelector('input[name="removeIcon"]');
      const clearBtn = root.querySelector(".project-icon-clear");
      const fallbackTile = glyph("tag");
      if (clearBtn) {
        clearBtn.onclick = () => {
          file.value = "";
          if (removeIcon) removeIcon.value = "1";
          tile.innerHTML = fallbackTile;
          clearBtn.hidden = true;
        };
      }
      file.onchange = () => {
        const image = file.files[0];
        if (!image || image.size > 8000000 || !["image/png","image/jpeg","image/webp"].includes(image.type)) return;
        if (removeIcon) removeIcon.value = "";
        const reader = new FileReader();
        reader.onload = () => {
          if (file.files[0] !== image) return;
          const img = new Image();
          img.alt = "選択したアイコン";
          img.src = reader.result;
          tile.replaceChildren(img);
          if (clearBtn) clearBtn.hidden = false;
        };
        reader.readAsDataURL(image);
      };
    }
  }
  async function saveProjectRecord(project, name, data) {
    if (!live) {
      if (projects.some((p) => p !== project && p.name === name))
        return "同じ名前のプロジェクトがあります。";
      const attrs = { name, color: data.get("color") || data.get("customColor") };
      if (project) Object.assign(project, attrs);
      else projects.push({ ...attrs, ids: [] });
      return "";
    }
    const defaults = project?.defaults;
    const body = { name, color: data.get("color") || data.get("customColor") };
    let icon = data.get("removeIcon") === "1" ? null : defaults?.icon ?? null;
    const file = data.get("icon");
    if (file?.size) {
      if (file.size > 8000000 || !["image/png","image/jpeg","image/webp"].includes(file.type))
        return "8MB以下のPNG、JPEG、WebPを選んでください。";
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const side = Math.min(bitmap.width, bitmap.height);
      canvas.getContext("2d").drawImage(bitmap, (bitmap.width-side)/2, (bitmap.height-side)/2, side, side, 0, 0, 64, 64);
      bitmap.close();
      icon = canvas.toDataURL();
    }
    if (project) body.instructionsVersion = project.instructionsVersion ?? 0;
    body.defaults = {icon, agentId:data.get("defaultAgent") || null,
      instructions:data.get("instructions")};
    const path = "projects" + (project ? "/" + project.id : "");
    await liveBoard.api(path, project ? "PATCH" : "POST", body);
    await liveBoard.sync(true);
    return "";
  }
  function editProjectTag(projectId, tag, onCreated) {
    const path = "projects/" + encodeURIComponent(projectId) + "/tags";
    modal(
      tag ? "タグを編集" : "タグを追加",
      `<label>タグ名<input name="name" required maxlength="48" value="${escape(tag?.name)}" placeholder="例　要確認"></label>${projectColors(tag?.color)}`,
      tag ? "保存" : "追加",
      async (name, data) => {
        const body = { name, color: data.get("color") || data.get("customColor") };
        try {
          const saved = await liveBoard.api(tag ? path + "/" + tag.id : path, tag ? "PATCH" : "POST", body);
          onCreated?.(saved);
          await liveBoard.syncAfterSave();
        } catch (error) {
          return error.message;
        }
      },
      { focusName: !phone.matches && !matchMedia("(pointer: coarse)").matches },
    );
    bindProjectEditControls(editor);
  }
  function renderProjectTags(tasks) {
    const host = get("#project-panel-tags");
    if (!host) return;
    const project = projects.find(p => p.id === host.closest("#project-detail").dataset.projectId);
    if (!project) {
      host.tagMarkup = null;
      host.replaceChildren();
      return;
    }
    const tags = project.tags ?? [];
    const counts = new Map();
    for (const task of tasks) {
      if (task.projectId !== project.id) continue;
      for (const { id } of task.tags ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const manage = project.canManage;
    const markup = `<div class="s-list-heading">
      <h2>タグ一覧 <small>${tags.length}</small></h2>
      ${manage ? `<button type="button" class="s-primary icon-button" data-tag-add aria-label="タグを追加" title="タグを追加">${glyph("plus")}</button>` : ""}
      <p class="s-note">${tags.length ? "このプロジェクトのタスクに複数のタグを付けられます。" : "タグはまだありません。"}</p>
    </div>
    <div class="s-list">${tags.map(tag => `<div class="s-line project-tag-row">
      <div>${taskTagBadge(tag)}<small>${counts.get(tag.id) ?? 0}件のタスク</small></div>
      ${manage ? `<button type="button" class="icon-button" data-tag-edit="${escape(tag.id)}" aria-label="${escape(tag.name)}を編集" title="タグを編集">${glyph("edit")}</button>
        <button type="button" class="icon-button" data-tag-delete="${escape(tag.id)}" aria-label="${escape(tag.name)}を削除" title="タグを削除">${glyph("trash")}</button>` : ""}
    </div>`).join("")}</div>`;
    if (host.tagMarkup === markup) return;
    host.tagMarkup = markup;
    host.innerHTML = markup;
    host.onclick = (event) => {
      const button = event.target.closest("button");
      if (!manage || !button) return;
      if (button.hasAttribute("data-tag-add")) return editProjectTag(project.id);
      const tag = tags.find(t => t.id === (button.dataset.tagEdit || button.dataset.tagDelete));
      if (!tag) return;
      if (button.dataset.tagEdit) return editProjectTag(project.id, tag);
      modal(
        "タグを削除しますか？",
        `<p>${taskTagBadge(tag)} をこのプロジェクトのすべてのタスクから外し、削除します。タスクと履歴は残ります。</p>`,
        "削除する",
        async () => {
          try {
            await liveBoard.api("projects/" + encodeURIComponent(project.id) + "/tags/" + tag.id, "DELETE");
          } catch (error) {
            if (error.status !== 404) return error.message;
          }
          await liveBoard.syncAfterSave();
        },
        { destructive: true },
      );
    };
  }
  function projectDetailMeta(i) {
    const project = projects[i];
    if (!project) return null;
    const roleLabel = shareRoleLabels[project.role] || "閲覧者";
    return {
      title: project.name,
      subtitle: project.shared
        ? `共有プロジェクト（${roleLabel}）`
        : "自分のプロジェクト",
      countLabel: `${project.ids.length} 件のタスク`,
      color: project.color || palette[0][0],
      icon: project.defaults?.icon || "",
    };
  }
  function projectDetailView(i, initialTab = "edit") {
    const project = projects[i];
    if (!project) {
      return loaded
        ? '<p class="s-note" role="status">プロジェクトが見つかりません。</p>'
        : boardPending("プロジェクト詳細", 3);
    }
    const tab = normalizeProjectTab(initialTab);
    const canManage = !live || !project.shared || Boolean(project.canManage);
    const roleLabel = shareRoleLabels[project.role] || "閲覧者";
    const defAgent = live && project.defaults?.agentId
      ? (liveBoard.availableAgents?.(project.id) ?? agents).find((a) => a.id === project.defaults.agentId)
      : null;
    const memberTotal = project.memberCount ? project.memberCount + 1 : 1;
    const editPanelHtml = canManage
      ? `<form class="project-detail-form" data-project-edit-form="${escape(project.id ?? i)}" data-project-index="${i}">
          <label>プロジェクト名<input name="name" maxlength="48" required></label>
          ${projectEditFieldsHtml(project)}
          <button class="s-primary" type="submit">保存</button>
        </form>`
      : `<div class="project-readonly-card">
          <dl class="project-readonly-list">
            <div><dt>所有者</dt><dd>${escape(project.ownerName || "")}</dd></div>
            <div><dt>あなたの権限</dt><dd><span class="s-role-badge">${roleLabel}</span></dd></div>
            <div><dt>既定の担当 AI</dt><dd>${escape(defAgent?.name || "指定なし")}</dd></div>
            <div><dt>詳細</dt><dd>${escape(project.defaults?.instructions || "記載なし")}</dd></div>
          </dl>
          <p class="s-note">基本情報の編集は所有者・管理者のみ行えます。共有状況や通知設定は各タブから確認・変更できます。</p>
        </div>`;

    const tabsHtml = live
      ? `<div class="project-detail-tabs" role="tablist" aria-label="プロジェクト詳細の切替">
          <button type="button" role="tab" id="project-tab-edit" aria-controls="project-panel-edit"
            aria-selected="${tab === "edit" ? "true" : "false"}" tabindex="${tab === "edit" ? "0" : "-1"}"
            data-project-tab="edit">${glyph("edit")}<span>${canManage ? "編集" : "基本情報"}</span></button>
          <button type="button" role="tab" id="project-tab-share" aria-controls="project-panel-share"
            aria-selected="${tab === "share" ? "true" : "false"}" tabindex="${tab === "share" ? "0" : "-1"}"
            data-project-tab="share">${glyph("share")}<span>共有</span><span class="project-tab-count" data-share-member-count>${memberTotal}</span></button>
          <button type="button" role="tab" id="project-tab-notify" aria-controls="project-panel-notify"
            aria-selected="${tab === "notify" ? "true" : "false"}" tabindex="${tab === "notify" ? "0" : "-1"}"
            data-project-tab="notify">${glyph("notifications")}<span>通知設定</span></button>
          <button type="button" role="tab" id="project-tab-tags" aria-controls="project-panel-tags"
            aria-selected="${tab === "tags"}" tabindex="${tab === "tags" ? "0" : "-1"}"
            data-project-tab="tags">${glyph("tag")}<span>タグ</span></button>
        </div>`
      : "";

    return `<div id="project-detail" class="project-detail" data-project-id="${escape(project.id ?? i)}" data-active-tab="${tab}">
      ${tabsHtml}
      <div id="project-panel-edit" class="project-detail-panel" role="tabpanel" aria-labelledby="project-tab-edit" ${tab === "edit" ? "" : "hidden"}>
        ${editPanelHtml}
      </div>
      ${live ? `
      <div id="project-panel-share" class="project-detail-panel" role="tabpanel" aria-labelledby="project-tab-share" ${tab === "share" ? "" : "hidden"}>
        <div class="s-share-panel" data-share-host></div>
      </div>
      <div id="project-panel-notify" class="project-detail-panel" role="tabpanel" aria-labelledby="project-tab-notify" ${tab === "notify" ? "" : "hidden"}>
        <p class="channel-guide">このプロジェクトの Todo 表示とメール・プッシュ通知の受信を切り替えられます。変更は自動で保存されます。</p>
        <div class="project-pref-card project-detail-notify-card">${projectPrefControlsHtml(project)}</div>
        <a class="s-line s-guide-link project-global-notices-link" href="#notifications">${menuTile("notifications")}<strong>全体の通知チャンネル設定を開く</strong>${arrow}</a>
      </div>
      <div id="project-panel-tags" class="project-detail-panel" role="tabpanel" aria-labelledby="project-tab-tags" ${tab === "tags" ? "" : "hidden"}></div>` : ""}
    </div>`;
  }
  function mountProjectDetail(i, initialTab = "edit") {
    const root = get("#project-detail");
    const project = projects[i];
    if (!root || !project) return;
    let activeTab = normalizeProjectTab(initialTab);
    if (live) renderProjectTags(liveBoard.overview()?.tasks ?? []);
    let shareLoaded = false;

    const form = root.querySelector("[data-project-edit-form]");
    if (form) {
      const nameInput = form.querySelector('input[name="name"]');
      if (nameInput) nameInput.value = project.name || "";
      if (live) mountBoardChoices(form, projects);
      bindProjectEditControls(form, (nextColor) => {
        const heroTile = content.querySelector(".settings-detail-tile");
        if (heroTile) heroTile.style.setProperty("--accent", nextColor);
      });
      form.onsubmit = async (ev) => {
        ev.preventDefault();
        const submitBtn = form.querySelector('[type="submit"]');
        if (submitBtn.disabled) return;
        const data = new FormData(form);
        const name = String(data.get("name") || "").trim();
        if (!name) {
          window.takaToast?.error("名前を入力してください。", { source: "project-edit" });
          return;
        }
        window.takaToast?.hide?.("project-edit");
        submitBtn.disabled = true;
        window.takaLoading?.setButtonBusy?.(submitBtn, true);
        try {
          const currentProject = live
            ? (projects.find((item) => item.id === project.id) ?? project)
            : project;
          const err = await saveProjectRecord(currentProject, name, data);
          if (!form.isConnected) return;
          if (err) {
            window.takaToast?.error(err, { source: "project-edit" });
            return;
          }
          const latest = live ? projects.find((item) => item.id === project.id) : project;
          if (latest) {
            const headingEl = content.querySelector(".settings-detail-head h1, .s-page-heading h1");
            if (headingEl) headingEl.textContent = latest.name;
            const heroTile = content.querySelector(".settings-detail-tile");
            if (heroTile) {
              heroTile.style.setProperty("--accent", latest.color || palette[0][0]);
              heroTile.innerHTML = latest.defaults?.icon
                ? `<img width="36" height="36" alt="" src="${escape(latest.defaults.icon)}">`
                : glyph("tag");
            }
            const removeInput = form.querySelector('input[name="removeIcon"]');
            if (removeInput) removeInput.value = "";
            const fileInput = form.querySelector('input[name="icon"]');
            if (fileInput) fileInput.value = "";
          }
          window.takaToast?.success("変更を保存しました。", { source: "project-edit" });
        } catch {
          if (form.isConnected) {
            window.takaToast?.error("操作を完了できませんでした。もう一度お試しください。", { source: "project-edit" });
          }
        } finally {
          if (form.isConnected) {
            window.takaLoading?.setButtonBusy?.(submitBtn, false);
            submitBtn.disabled = false;
          }
        }
      };
    }

    if (!live) return;
    const tabButtons = [...root.querySelectorAll("[data-project-tab]")];
    const shareHost = root.querySelector("[data-share-host]");
    const activateTab = (nextTab, { moveFocus = false, replaceHash = true } = {}) => {
      activeTab = normalizeProjectTab(nextTab);
      root.dataset.activeTab = activeTab;
      for (const tabBtn of tabButtons) {
        const selected = tabBtn.dataset.projectTab === activeTab;
        tabBtn.setAttribute("aria-selected", selected ? "true" : "false");
        tabBtn.tabIndex = selected ? 0 : -1;
        const panel = root.querySelector("#" + tabBtn.getAttribute("aria-controls"));
        if (panel) panel.hidden = !selected;
        if (selected && moveFocus) tabBtn.focus({ preventScroll: true });
      }
      if (replaceHash) {
        const targetHash = activeTab === "edit"
          ? "#project/" + encodeURIComponent(project.id)
          : "#project/" + encodeURIComponent(project.id) + "/" + activeTab;
        if (location.hash !== targetHash) {
          history.replaceState(history.state, "", targetHash);
        }
      }
      if (activeTab === "share" && !shareLoaded && shareHost) {
        shareLoaded = true;
        void loadProjectSharingPanel(shareHost, project.id);
      }
    };
    for (const tabBtn of tabButtons) {
      tabBtn.addEventListener("click", () => activateTab(tabBtn.dataset.projectTab));
      tabBtn.addEventListener("keydown", (ev) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) return;
        ev.preventDefault();
        const idx = tabButtons.indexOf(tabBtn);
        const nextIdx =
          ev.key === "Home"
            ? 0
            : ev.key === "End"
              ? tabButtons.length - 1
              : (idx + (ev.key === "ArrowRight" ? 1 : -1) + tabButtons.length) % tabButtons.length;
        activateTab(tabButtons[nextIdx].dataset.projectTab, { moveFocus: true });
      });
    }
    if (activeTab === "share" && shareHost) {
      shareLoaded = true;
      void loadProjectSharingPanel(shareHost, project.id);
    }
  }
  function show(key, i = 0, refreshing = false, sub = "") {
    const agentState = refreshing ? agentViewState() : null;
    const projectTab = key === "project" ? normalizeProjectTab(sub) : "edit";
    const views = {
      usage: () => accountView(key),
      plan: () => accountView(key),
      projects: projectsView,
      project: () => projectDetailView(i, projectTab),
      agents: () => agentsView(agentState?.expanded),
      notifications: notificationsView,
      integrations: integrationsView,
      instructions: () =>
        loaded
          ? '<div id="board-instructions"></div>'
          : boardFailed
            ? boardError()
            : window.takaLoading
              ? window.takaLoading.instructionList("AIへの指示を取得しています")
              : boardPending(labels.instructions),
      account: () => accountView(key),
      support: () => accountView(key),
      display: () => "",
      mcp: () => mcpView(i),
    };
    const sidebarActive =
      key === "mcp"
        ? "agents"
        : key === "support"
          ? "account"
          : key === "project"
            ? (projectDetailParent === "notifications" ? "notifications" : "projects")
            : key;
    const parent =
      key === "mcp"
        ? "agents"
        : key === "support"
          ? "account"
          : key === "project"
            ? projectDetailParent
            : null;
    const headingMeta = key === "project" ? projectDetailMeta(i) : null;
    get("#page-settings .preferences-list").innerHTML = list(sidebarActive);
    const view = views[key]();
    content.innerHTML = heading(key, parent ?? origin, headingMeta) +
      (live ? '<div class="settings-panel">' + view + '</div>' : view);
    if (key === "project") mountProjectDetail(i, projectTab);
    if (key === "display") {
      (content.querySelector(".settings-panel") ?? content).append(displayForm);
      displayForm.dispatchEvent(new Event("display-settings"));
    }
    if (key === "instructions" && loaded) mountInstructions(get("#board-instructions"), projects);
    if (key === "integrations") mountIntegrations(get("#integrations"), pendingSettings(labels.integrations, 1));
    if (agentState) restoreAgentFocus(agentState);
    if (key === "notifications") {
      if (live) {
        const noticesRoot = get("#notices");
        const prefHost = get("#project-notification-preferences");
        void Promise.allSettled([
          setupPush(noticesRoot, channelTitle("push")),
          loadNotices(),
        ]).then(() => {
          if (!prefHost?.isConnected) return;
          prefHost.hidden = false;
          refreshProjectPreferencesSection();
        });
      }
      arrangeNotices();
    }
    const host = get("#account-controls");
    if (live && host) loadAccount(host);
  }
  function releaseAccount() {
    unmountAccount?.();
    unmountAccount = undefined;
    get("#account-controls")?.remove();
  }
  let lastSettingsKey = "";
  function route(key, id, previous, sub = "") {
    const host = get("#account-controls");
    if (host && key !== host.dataset.view && document.body.dataset.settingsFlight !== "out")
      releaseAccount();
    if (previous) {
      menu.close();
      editor.close();
      get("#integration-picker[open]")?.close();
      get("#rule-history[open]")?.close();
    }
    if (live) get("#key-result")?.replaceChildren();
    if (!Object.hasOwn(labels, key)) {
      lastSettingsKey = "";
      return;
    }
    if (previous && previous !== "settings") origin = previous;
    if (key === "project") {
      if (previous === "settings" && (lastSettingsKey === "notifications" || lastSettingsKey === "projects")) {
        projectDetailParent = lastSettingsKey;
      } else if (previous && previous !== "settings") {
        projectDetailParent = "projects";
      }
    }
    lastSettingsKey = key;
    if (host && key === host.dataset.view) return;
    if (!previous && key === "display" && content.contains(displayForm)) return;
    // Notifications load independently. A late board snapshot must not replace
    // the controls while the browser is asking for permission.
    if (!previous && key === "notifications" && get("#notices")) return;
    if (!previous && key === "instructions" && get("#board-instructions")) return;
    if (!previous && key === "integrations" && get("#integrations")) return;
    if (!previous && key === "project" && get("#project-detail")?.dataset.projectId === String(id ?? "")) return;
    const refreshing = live && key === "agents" && previous === "";
    const resolvedIndex =
      key === "project"
        ? live
          ? projects.findIndex((p) => p.id === id)
          : projects[Number(id)]
            ? Number(id)
            : 0
        : live
          ? agents.findIndex((a) => a.id === id)
          : agents[Number(id)]
            ? Number(id)
            : 0;
    show(key, resolvedIndex, refreshing, sub);
    if (!refreshing) scrollTo(0, 0);
  }
  function modal(title, html, submit, callback, { focusName = false, destructive = false } = {}) {
    editor.onclick = null;
    const confirm = `<button class="s-primary" type="submit">${submit}</button>`;
    editor.innerHTML = `<form><div class="s-top"><h2 id="edit-title">${title}</h2><button type="button" aria-label="閉じる" data-action="close">${glyph("close")}</button></div>
    ${html}
    ${destructive ? `<div class="agent-delete-actions"><button type="button" data-action="close">キャンセル</button>${confirm}</div>` : confirm}</form>`;
    editor.oncancel = (e) => {
      if (destructive && editor.querySelector('[type="submit"]:disabled')) e.preventDefault();
    };
    editor.querySelector("form").onsubmit = async (e) => {
      e.preventDefault();
      const form = e.currentTarget,
        button = form.querySelector('[type="submit"]');
      if (button.disabled) return;
      const data = new FormData(form);
      const name = String(data.get("name") || "").trim();
      const dismiss = destructive ? form.querySelectorAll("[data-action=close]") : [];
      for (const control of dismiss) control.disabled = true;
      button.disabled = true;
      // The spinner hides the visible text, so keep the action's accessible name.
      window.takaLoading?.setButtonBusy?.(button, true, submit);
      try {
        const error =
          data.has("name") && !name
            ? "名前を入力してください。"
            : await callback(name, data);
        if (error) window.takaToast?.error(error, { source: "settings-modal" });
        else if (form.isConnected) editor.close();
      } catch {
        window.takaToast?.error(
          "操作を完了できませんでした。もう一度お試しください。",
          { source: "settings-modal" },
        );
      } finally {
        for (const control of dismiss) control.disabled = false;
        window.takaLoading?.setButtonBusy?.(button, false, submit);
        button.disabled = false;
      }
    };
    // Choose the initial target before showModal to avoid briefly raising the keyboard.
    editor.querySelector(focusName ? "[name=name]" : "[data-action=close]").autofocus = true;
    if (live) mountBoardChoices(editor);
    editor.showModal();
  }
  function confirmDeleteAgent(button) {
    // An incoming board refresh can change array positions while settings are open.
    const id = button.dataset.agentId;
    const agent = agents.find((item) => item.id === id);
    if (!agent || location.hash !== "#mcp/" + id) return;
    modal(
      "エージェントを削除しますか？",
      `<p><strong>${escape(agent.name)}</strong> の OAuth 接続を解除し、API キーを失効させます。</p>
       <p class="s-note">未着手のタスクとプロジェクトの既定担当から外れます。タスク、報告履歴、定期予定は残ります。削除は取り消せません。</p>`,
      "削除する",
      async () => {
        try {
          await liveBoard.api("agents/" + id, "DELETE");
        } catch (error) {
          if (error.status === 409) {
            if (await liveBoard.sync(true) && button.isConnected) {
              const latest = agents.find((item) => item.id === id);
              if (latest) button.closest(".agent-deletion").outerHTML = deletionSection(latest);
            }
            return error.message;
          }
          // Another tab may have already removed this agent.
          if (error.status !== 404) return "削除を確認できませんでした。もう一度お試しください。";
        }
        await liveBoard.syncAfterAgentDeletion(id);
        if (location.hash !== "#mcp/" + id) return;
        if (history.state?.from === "settings") history.back();
        else location.replace("#agents");
      },
      { destructive: true },
    );
  }
  function projectColors(current) {
    const selected = /^#[0-9a-f]{6}$/i.test(current) ? current : palette[0][0];
    const color = selected.toLowerCase();
    const custom = !palette.some(([value]) => value === color);
    return `<fieldset><legend>タグの色</legend><div class="s-project-colors">
      ${palette.map(([value,name]) =>
        `<input aria-label="${name}" title="${name}" style="--accent:${value}" type="radio" value="${value}" name="color" ${value === color ? "checked" : ""}>`
      ).join("")}
      <label class="project-picker" title="その他の色">
        <input type="color" name="customColor" aria-label="その他の色" value="${color}">
        <span aria-hidden="true" style="--accent:${color}">${custom ? "✓" : "+"}</span>
      </label>
    </div></fieldset>`;
  }
  const AGENT_ICON_MAX_FILE_BYTES = 8 * 1024 * 1024;
  const AGENT_ICON_PNG_BUDGET = 32 * 1024;
  async function prepareAgentIconBlob(file) {
    if (!file || file.size > AGENT_ICON_MAX_FILE_BYTES || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      throw Error("8MB以下のPNG、JPEG、WebPを選んでください。");
    }
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      const side = Math.min(bitmap.width, bitmap.height);
      if (!side) throw Error("画像を読み込めませんでした。");
      const sx = (bitmap.width - side) / 2;
      const sy = (bitmap.height - side) / 2;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 128;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("画像を変換できませんでした。");
      ctx.clearRect(0, 0, 128, 128);
      ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, 128, 128);
      const pixels = ctx.getImageData(0, 0, 128, 128).data;
      let hasAlpha = false;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] < 255) {
          hasAlpha = true;
          break;
        }
      }
      if (hasAlpha) {
        const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        if (pngBlob && pngBlob.type === "image/png" && pngBlob.size <= AGENT_ICON_PNG_BUDGET) {
          return { blob: pngBlob, media: "image/png", src: canvas.toDataURL("image/png") };
        }
      }
      const opaque = document.createElement("canvas");
      opaque.width = opaque.height = 128;
      const octx = opaque.getContext("2d", { alpha: false });
      if (!octx) throw Error("画像を変換できませんでした。");
      octx.fillStyle = "#ffffff";
      octx.fillRect(0, 0, 128, 128);
      octx.drawImage(bitmap, sx, sy, side, side, 0, 0, 128, 128);
      const jpegBlob = await new Promise((resolve) => opaque.toBlob(resolve, "image/jpeg", 0.86));
      if (!jpegBlob || jpegBlob.type !== "image/jpeg") throw Error("画像を変換できませんでした。");
      return { blob: jpegBlob, media: "image/jpeg", src: opaque.toDataURL("image/jpeg", 0.86) };
    } finally {
      bitmap.close();
    }
  }
  async function uploadAgentIcon(agentId, prepared) {
    const response = await fetch("/api/tasks/agents/" + encodeURIComponent(agentId) + "/icon", {
      method: "POST",
      headers: { "Content-Type": prepared.media },
      body: prepared.blob,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !window.takaAgentIcons?.revisionPattern.test(data.revision || "")) {
      throw Error(data.error || "アイコン画像を保存できませんでした。");
    }
    return data.revision;
  }
  async function deleteAgentIcon(agentId) {
    const response = await fetch("/api/tasks/agents/" + encodeURIComponent(agentId) + "/icon", {
      method: "DELETE",
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw Error(data.error || "アイコン画像を削除できませんでした。");
    }
  }
  function renderPickerBadge(resolved, customSrc = "") {
    const icons = window.takaAgentIcons;
    const inner = resolved.kind === "preset"
      ? icons.renderSvg(resolved.svgInner)
      : escape(resolved.initial);
    const img = customSrc
      ? `<img class="agent-icon-img" src="${escape(customSrc)}" alt="">`
      : "";
    const kind = resolved.kind === "preset" ? resolved.preset : "initial";
    return `<i class="agent" style="background:${resolved.background}" data-agent-icon="${kind}"${img ? ' data-agent-custom="true"' : ""} aria-hidden="true">${inner}${img}</i>`;
  }
  function agentIconPickerHtml(initialPreset = "") {
    const icons = window.takaAgentIcons;
    if (!icons) return "";
    const choices = [
      { value: "", label: "自動", attr: 'data-agent-auto-tile' },
      ...icons.presets.map((preset) => ({
        value: preset.id,
        label: preset.label,
        badge: `<i class="agent" style="background:${preset.background}" data-agent-icon="${preset.id}" aria-hidden="true">${icons.renderSvg(preset.svgInner)}</i>`,
      })),
      { value: "initial", label: "頭文字", attr: 'data-agent-initial-tile' },
    ];
    return `<div class="agent-icon-editor">
      <div class="agent-icon-bar">
        <span class="agent-icon-preview" data-agent-preview></span>
        <div class="agent-icon-meta">
          <strong data-agent-icon-caption>自動</strong>
          <small>PNG・JPEG・WebP / 8MBまで</small>
        </div>
        <div class="agent-icon-bar-actions">
          <label class="agent-icon-choose">
            <span>画像を選ぶ</span>
            <input name="agentIconFile" type="file" accept="image/png,image/jpeg,image/webp">
          </label>
          <button type="button" class="agent-icon-remove icon-button" data-agent-icon-clear hidden aria-label="画像を削除" title="画像を削除">${glyph("close")}</button>
        </div>
      </div>
      <fieldset class="agent-icon-presets">
        <legend>アイコンを選ぶ</legend>
        <div class="agent-icon-grid">
          ${choices.map((choice) => `<label class="agent-icon-choice">
            <input type="radio" name="iconPreset" value="${choice.value}" ${choice.value === initialPreset ? "checked" : ""}>
            <span class="agent-icon-tile"${choice.attr ? " " + choice.attr : ""}>${choice.badge || ""}</span>
            <span class="agent-icon-label">${choice.label}</span>
          </label>`).join("")}
        </div>
      </fieldset>
    </div>`;
  }
  function bindAgentIconPicker(root, { getName, paletteIndex, agentId = "", savedRevision = null, initialPreset = "" }) {
    const icons = window.takaAgentIcons;
    if (!icons) return { getState: () => ({ preset: null, uploaded: null, removeSaved: false }) };
    const preview = root.querySelector("[data-agent-preview]");
    const caption = root.querySelector("[data-agent-icon-caption]");
    const autoTile = root.querySelector("[data-agent-auto-tile]");
    const initialTile = root.querySelector("[data-agent-initial-tile]");
    const fileInput = root.querySelector('[name="agentIconFile"]');
    const clearButton = root.querySelector("[data-agent-icon-clear]");
    const radios = [...root.querySelectorAll('input[name="iconPreset"]')];
    let preset = initialPreset || "";
    let uploaded = null;
    let removeSaved = false;
    let fileSeq = 0;
    const savedSrc = agentId && savedRevision && icons.revisionPattern.test(savedRevision)
      ? icons.url(agentId, savedRevision)
      : "";

    const editorRoot = root.querySelector(".agent-icon-editor");
    function syncPreview() {
      const currentName = getName();
      const autoResolved = icons.resolve(currentName, null, paletteIndex);
      const initialResolved = icons.resolve(currentName, "initial", paletteIndex);
      if (autoTile) autoTile.innerHTML = renderPickerBadge(autoResolved);
      if (initialTile) initialTile.innerHTML = renderPickerBadge(initialResolved);
      const resolved = icons.resolve(currentName, preset || null, paletteIndex);
      const activeSrc = uploaded?.src || (!removeSaved ? savedSrc : "");
      if (editorRoot) editorRoot.dataset.customActive = activeSrc ? "true" : "false";
      if (preview) preview.innerHTML = renderPickerBadge(resolved, activeSrc);
      if (caption) {
        if (uploaded) caption.textContent = "選択した画像";
        else if (activeSrc) caption.textContent = "カスタム画像";
        else if (!preset) caption.textContent = resolved.kind === "preset" ? `自動（${resolved.label}）` : "自動（頭文字）";
        else if (preset === "initial") caption.textContent = "頭文字";
        else caption.textContent = resolved.label;
      }
      if (clearButton) {
        clearButton.hidden = !activeSrc;
        const label = uploaded ? "選択を取り消す" : "画像を削除";
        clearButton.setAttribute("aria-label", label);
        clearButton.title = label;
      }
    }

    function selectPreset(value) {
      fileSeq++;
      preset = value;
      uploaded = null;
      if (fileInput) fileInput.value = "";
      if (savedSrc) removeSaved = true;
      syncPreview();
    }
    for (const radio of radios) {
      radio.addEventListener("change", () => {
        if (radio.checked) selectPreset(radio.value);
      });
      radio.addEventListener("click", () => {
        if (radio.checked && (uploaded || (savedSrc && !removeSaved))) {
          selectPreset(radio.value);
        }
      });
    }
    if (fileInput) {
      fileInput.addEventListener("change", async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const seq = ++fileSeq;
        try {
          const prepared = await prepareAgentIconBlob(file);
          if (seq !== fileSeq) return;
          uploaded = prepared;
          removeSaved = false;
          syncPreview();
        } catch (error) {
          if (seq !== fileSeq) return;
          uploaded = null;
          fileInput.value = "";
          window.takaToast?.error(
            error.message || "8MB以下のPNG、JPEG、WebPを選んでください。",
            { source: "agent-icon" },
          );
          syncPreview();
        }
      });
    }
    if (clearButton) {
      clearButton.addEventListener("click", () => {
        fileSeq++;
        if (uploaded) {
          uploaded = null;
          if (fileInput) fileInput.value = "";
        } else if (savedSrc) {
          removeSaved = true;
        }
        syncPreview();
      });
    }
    syncPreview();
    return {
      syncPreview,
      getState: () => ({ preset: preset || null, uploaded, removeSaved }),
    };
  }
  function editAgentIcon(button) {
    const id = button.dataset.agentId;
    const agent = agents.find((item) => item.id === id);
    if (!agent || location.hash !== "#mcp/" + id) return;
    let picker;
    modal(
      "アイコンを変更",
      `<p class="agent-icon-target"><strong>${escape(agent.name)}</strong></p>${agentIconPickerHtml(agent.iconPreset ?? "")}`,
      "保存",
      async () => {
        const state = picker.getState();
        try {
          if (state.uploaded) {
            await uploadAgentIcon(agent.id, state.uploaded);
          } else if (state.removeSaved && agent.iconRevision) {
            await deleteAgentIcon(agent.id);
          }
          if ((state.preset ?? null) !== (agent.iconPreset ?? null)) {
            await liveBoard.api("agents/" + agent.id, "PATCH", { iconPreset: state.preset });
          }
        } catch (error) {
          await liveBoard.sync(true);
          return error.message || "アイコンを保存できませんでした。もう一度お試しください。";
        }
        await liveBoard.sync(true);
        const latestIndex = agents.findIndex((item) => item.id === id);
        if (latestIndex >= 0 && location.hash === "#mcp/" + id) {
          show("mcp", latestIndex);
          content.querySelector('[data-action="agent-icon"]')?.focus({ preventScroll: true });
        }
        window.takaToast?.success("アイコンを更新しました。", { source: "agent-icon" });
      },
      { focusName: false },
    );
    picker = bindAgentIconPicker(editor, {
      getName: () => agent.name,
      paletteIndex: agent.a,
      agentId: agent.id,
      savedRevision: agent.iconRevision ?? null,
      initialPreset: agent.iconPreset ?? "",
    });
  }
  function edit(action, i) {
    const project = projects[i];
    const isTag = action === "project";
    const isAgent = action === "agent";
    const title = isTag
      ? project
        ? "プロジェクトを編集"
        : "プロジェクトを追加"
      : {
          agent: "エージェントを追加",
          key: "パスキーを登録",
          name: "プロフィールを編集",
        }[action];
    const label = {
      agent: "エージェント名",
      key: "パスキーの名前",
      name: "名前",
      project: "プロジェクト名",
    }[action];
    const extra = isTag
      ? projectEditFieldsHtml(project)
      : isAgent && live
        ? agentIconPickerHtml("")
        : "";
    const reviewFirst = phone.matches || matchMedia("(pointer: coarse)").matches;
    let agentIconPicker = null;
    let createdAgentId = null;
    modal(
      title,
      `<label>${label}<input name="name" maxlength="48" required></label>${extra}`,
      project || action === "name" ? "保存" : "追加",
      async (name, data) => {
        if (isTag) {
          const err = await saveProjectRecord(project, name, data);
          if (err) return err;
          show("projects");
          return;
        }
        if (live && isAgent) {
          const iconState = agentIconPicker?.getState() ?? { preset: null, uploaded: null };
          let targetId = createdAgentId;
          try {
            if (!targetId) {
              const body = iconState.preset ? { name, iconPreset: iconState.preset } : { name };
              const created = await liveBoard.api("agents", "POST", body);
              targetId = created.id;
              createdAgentId = targetId;
            } else {
              await liveBoard.api("agents/" + targetId, "PATCH", { iconPreset: iconState.preset });
            }
            if (iconState.uploaded) {
              await uploadAgentIcon(targetId, iconState.uploaded);
            }
          } catch (error) {
            if (createdAgentId) await liveBoard.sync(true);
            return error.message || "操作を完了できませんでした。もう一度お試しください。";
          }
          await liveBoard.sync(true);
          openBoardLink("#mcp/" + targetId);
          return;
        }
        if (isAgent) {
          agents.push({ name, a: 0, last: "未接続", active: false });
          show("agents");
          location.hash = "mcp/" + (agents.length - 1);
        } else {
          if (action === "name") {
            demoName = name;
            identity(name, "kyosuke@example.com");
          } else passkey = name;
          show("account");
        }
      },
      { focusName: !reviewFirst },
    );
    const nameInput = editor.querySelector('input[name="name"]');
    if (nameInput) {
      nameInput.value = action === "name" ? demoName : project?.name || "";
    }
    if (isAgent && live) {
      agentIconPicker = bindAgentIconPicker(editor, {
        getName: () => nameInput?.value || "",
        paletteIndex: agents.length + 1,
        initialPreset: "",
      });
      nameInput?.addEventListener("input", () => agentIconPicker.syncPreview());
    }
    if (isTag) {
      bindProjectEditControls(editor);
    }
  }
  document.addEventListener("change", async (e) => {
    const input = e.target;
    const permission = [
      ["projectsPermission", "manageProjects"],
      ["instructionsPermission", "manageInstructions"],
      ["intakePermission", "routeIntake"],
      ["scheduleStepsPermission", "assignScheduleSteps"],
    ].find(([name]) => input.dataset?.[name]);
    if (permission) {
      const [name, key] = permission;
      const agentId = input.dataset[name];
      if (!live || !agentId) return;
      const enabled = input.checked;
      input.disabled = true;
      input.setAttribute("aria-busy", "true");
      try {
        const result = await liveBoard.api("agents/" + agentId, "PATCH", { [key]: enabled });
        const agent = agents.find((a) => a.id === agentId);
        if (agent) agent[key] = result[key];
        input.checked = result[key];
        window.takaToast?.success(
          result[key] ? "許可しました。" : "許可を取り消しました。",
          { source: "mcp-permission" },
        );
      } catch {
        input.checked = !enabled;
        window.takaToast?.error(
          "保存を確認できませんでした。設定を開き直して確認してください。",
          { source: "mcp-permission" },
        );
      } finally {
        input.removeAttribute("aria-busy");
        input.disabled = false;
      }
      return;
    }
    if (input.matches("[data-project-pref]")) {
      if (!live) return;
      const projectId = input.dataset.projectId;
      const key = input.dataset.projectPref;
      if (!projectId || !Object.hasOwn(projectPrefLabels, key)) return;
      const project = projects.find((item) => item.id === projectId);
      const enabled = input.checked;
      const switches = [
        ...document.querySelectorAll(`[data-project-pref][data-project-id="${CSS.escape(projectId)}"]`),
      ];
      const focused = document.activeElement === input;
      projectPrefSaving = true;
      switches.forEach((el) => {
        el.disabled = true;
        el.setAttribute("aria-busy", "true");
      });
      try {
        const result = await liveBoard.api(
          "projects/" + encodeURIComponent(projectId) + "/preferences",
          "PATCH",
          { [key]: enabled },
        );
        if (project && result?.preferences) {
          project.preferences = { ...result.preferences };
        }
        const confirmed = result?.preferences ?? { [key]: enabled };
        switches.forEach((el) => {
          const prefKey = el.dataset.projectPref;
          if (prefKey && typeof confirmed[prefKey] === "boolean") {
            el.checked = confirmed[prefKey];
          }
        });
        const label = projectPrefLabels[key];
        const title = project ? `「${project.name}」の` : "";
        window.takaToast?.success(
          `${title}${label}を${confirmed[key] ? "オン" : "オフ"}にしました。`,
          { source: "project-pref" },
        );
        await liveBoard.sync(true).catch(() => {});
      } catch (error) {
        input.checked = !enabled;
        window.takaToast?.error(
          error?.message || "保存を確認できませんでした。もう一度お試しください。",
          { source: "project-pref" },
        );
      } finally {
        projectPrefSaving = false;
        const latestProject = projects.find((item) => item.id === projectId);
        const viewerOnly = latestProject?.role === "viewer";
        switches.forEach((el) => {
          el.removeAttribute("aria-busy");
          el.disabled = viewerOnly && el.dataset.projectPref === "showInTodo";
        });
        if (focused && document.activeElement === document.body && input.isConnected && !input.disabled) {
          input.focus({ preventScroll: true });
        }
      }
      return;
    }
    if (!input.matches("[data-notice], [data-master]")) return;
    const { notice: topic, master } = input.dataset;
    const channel = master || input.dataset.channel;
    const { checked: enabled } = input;
    const panel = input.closest("#channel-preferences");
    if (!live) {
      if (master) demoChoices[channel + "Enabled"] = enabled;
      else demoChoices[channel][topic] = enabled;
      updateMasters(panel);
      return;
    }
    const focused = document.activeElement === input;
    const change = master ? { channel, enabled } : { channel, topic, enabled };
    const switches = panel.querySelectorAll("[data-notice], [data-master]");
    switches.forEach((el) => {
      el.disabled = true;
      el.setAttribute("aria-busy", "true");
    });
    saving = liveBoard
      .api(noticePath, "PATCH", change)
      .then((result) => {
        if (result.channel !== channel || result.topic !== topic || result.enabled !== enabled)
          throw Error("Notification setting not confirmed");
        const title = master ? "" : "「" + alerts.find(([key]) => key === topic)[1] + "」の";
        window.takaToast?.success(
          `${title}${channels[channel]}通知を${enabled ? "オン" : "オフ"}にしました。`,
          { source: "notice-pref" },
        );
      })
      .catch(() => {
        input.checked = !enabled;
        if (!input.isConnected) return;
        window.takaToast?.error(
          "保存を確認できませんでした。もう一度お試しください。",
          { source: "notice-pref" },
        );
      })
      .finally(() => {
        switches.forEach((el) => {
          el.removeAttribute("aria-busy");
          el.disabled = false;
        });
        updateMasters(panel);
        if (focused && document.activeElement === document.body && input.isConnected)
          input.focus({ preventScroll: true });
      });
  });
  let shareLoadSeq = 0;
  async function loadProjectSharingPanel(
    host,
    projectId,
    freshBanner = "",
    activeTab = "email",
    { preserveContent = false } = {},
  ) {
    const project = projects.find((item) => item.id === projectId);
    if (!live || !project || !host?.isConnected) return;
    const seq = ++shareLoadSeq;
    let currentTab = activeTab === "link" ? "link" : "email";
    if (!preserveContent || host.dataset.shareState !== "ready") {
      host.onclick = null;
      host.dataset.shareState = "loading";
      host.innerHTML = `<div class="s-share-body">
        <p class="s-share-role-line s-share-role-placeholder" aria-hidden="true"><span class="taka-sk s-share-skeleton-pill"></span></p>
        <p class="s-note" role="status">共有設定を読み込んでいます…</p>
        <div class="s-share-skeleton" aria-hidden="true">
          <div class="taka-sk s-share-skeleton-block"></div>
          <div class="taka-sk s-share-skeleton-block s-share-skeleton-tall"></div>
        </div>
      </div>`;
    }
    let sharing;
    try {
      sharing = await liveBoard.api("projects/" + encodeURIComponent(projectId) + "/sharing");
    } catch (error) {
      if (!host.isConnected || seq !== shareLoadSeq) return;
      if (preserveContent && host.dataset.shareState === "ready") {
        window.takaToast?.error(
          error?.message || "共有設定を再読み込みできませんでした。",
          { source: "project-share" },
        );
        return;
      }
      host.dataset.shareState = "error";
      host.innerHTML = `<div class="s-share-body">
        <p role="alert" class="s-danger">${escape(error?.message || "共有設定を読み込めませんでした。")}</p>
        <button type="button" class="s-primary" data-retry-share>再読み込み</button>
      </div>`;
      host.onclick = (ev) => {
        if (ev.target.closest("[data-retry-share]")) {
          void loadProjectSharingPanel(host, projectId, freshBanner, currentTab);
        }
      };
      return;
    }
    if (!host.isConnected || seq !== shareLoadSeq) return;
    const memberTotal = sharing.members.length + 1;
    const detailRoot = host.closest("#project-detail");
    const countBadge = detailRoot?.querySelector("[data-share-member-count]");
    if (countBadge) countBadge.textContent = String(memberTotal);

    const formatExpiry = (iso) => new Date(iso).toISOString().slice(0, 10);
    const shareMemberRoles = window.takaSharing?.memberRoles
      ? [...window.takaSharing.memberRoles].reverse()
      : ["viewer", "editor", "admin"];
    const roleOptions = (selected) =>
      shareMemberRoles
        .map(
          (value) =>
            `<option value="${value}" ${value === selected ? "selected" : ""}>${shareRoleLabels[value] || value}</option>`,
        )
        .join("");

    const memberListHtml = `<div class="s-share-members">
      <div class="s-share-member">
        <div class="s-share-member-info">
          <strong>${escape(sharing.owner.name)}${sharing.owner.isMe ? "（あなた）" : ""}</strong>
          ${sharing.owner.email ? `<small>${escape(sharing.owner.email)}</small>` : ""}
        </div>
        <span class="s-role-badge">${shareRoleLabels.owner}</span>
      </div>
      ${sharing.members
        .map(
          (m) => `<div class="s-share-member" data-member-row="${escape(m.userId)}">
            <div class="s-share-member-info">
              <strong>${escape(m.name)}${m.isMe ? "（あなた）" : ""}</strong>
              ${m.email ? `<small>${escape(m.email)}</small>` : ""}
            </div>
            <div class="s-share-member-controls">
              ${
                sharing.canManage && !m.isMe
                  ? `<label class="s-share-role-select"><span class="sr-only">${escape(m.name)}の権限</span>
                      <select data-member-role="${escape(m.userId)}" aria-label="${escape(m.name)}の権限">${roleOptions(m.role)}</select>
                    </label>
                    <button type="button" class="s-share-remove" data-remove-member="${escape(m.userId)}" data-member-name="${escape(m.name)}">外す</button>`
                  : `<span class="s-role-badge">${shareRoleLabels[m.role] || escape(m.role)}</span>`
              }
            </div>
          </div>`,
        )
        .join("")}
    </div>`;

    const limits = sharing.limits || null;
    const quotaHtml = limits
      ? `<p class="s-share-quota" data-share-quota>共有メンバー ${limits.projectMembers} / ${
          limits.projectMembersLimit === null ? "無制限" : `${limits.projectMembersLimit}名`
        } ・ 共有プロジェクト ${limits.sharedProjects} / ${
          limits.sharedProjectsLimit === null ? "無制限" : `${limits.sharedProjectsLimit}件`
        }（${escape(limits.planName)}プラン）</p>`
      : "";
    const limitBannerHtml =
      sharing.canManage && limits && limits.canInvite === false
        ? `<p class="s-share-limit-banner" role="status">${
            sharing.myRole === "owner"
              ? `プランの共有上限に達しているため、新しい招待を作成できません。不要なメンバーを整理するか、<a href="#plan" data-share-plan-link>プランを変更</a>してください。`
              : `プロジェクト所有者のプランの共有上限に達しているため、新しい招待を作成できません。`
          }</p>`
        : "";

    const inviteSections = sharing.canManage
      ? `<section class="s-share-block s-share-invite-section" aria-label="メンバーを招待">
          ${limitBannerHtml}
          <div class="s-share-tabs" role="tablist" aria-label="招待方法">
            <button type="button" role="tab" id="share-tab-email" aria-controls="share-panel-email"
              aria-selected="${currentTab === "email" ? "true" : "false"}"
              tabindex="${currentTab === "email" ? "0" : "-1"}"
              data-share-tab="email">${glyph("mail")}<span>メールで招待</span></button>
            <button type="button" role="tab" id="share-tab-link" aria-controls="share-panel-link"
              aria-selected="${currentTab === "link" ? "true" : "false"}"
              tabindex="${currentTab === "link" ? "0" : "-1"}"
              data-share-tab="link">${glyph("integrations")}<span>招待リンクを発行</span></button>
          </div>
          <div id="share-panel-email" class="s-share-tabpanel" role="tabpanel" aria-labelledby="share-tab-email" ${currentTab === "email" ? "" : "hidden"}>
            <form class="s-share-form" data-share-email-form>
              <label>メールアドレス<input type="email" name="email" placeholder="member@example.com" required maxlength="254"></label>
              <label>権限<select name="role" aria-label="招待する権限">${roleOptions("editor")}</select></label>
              <button type="submit" class="s-primary">招待を送る</button>
            </form>
            ${
              sharing.invitations.length
                ? `<div class="s-share-sublist"><h4>送信済みの招待</h4>${sharing.invitations
                    .map(
                      (inv) => `<div class="s-share-subrow">
                        <div><strong>${escape(inv.email)}</strong><small>${shareRoleLabels[inv.role]} ・ 期限 ${formatExpiry(inv.expiresAt)}</small></div>
                        <button type="button" data-revoke-invitation="${escape(inv.id)}">取り消す</button>
                      </div>`,
                    )
                    .join("")}</div>`
                : ""
            }
          </div>
          <div id="share-panel-link" class="s-share-tabpanel" role="tabpanel" aria-labelledby="share-tab-link" ${currentTab === "link" ? "" : "hidden"}>
            <form class="s-share-form" data-share-link-form>
              <label>権限<select name="role" aria-label="リンクの権限">${roleOptions("viewer")}</select></label>
              <div class="s-share-form-row">
                <label>有効期限<select name="expiresInDays" aria-label="リンクの有効期限">
                  <option value="1">1日</option>
                  <option value="7" selected>7日</option>
                  <option value="30">30日</option>
                </select></label>
                <label>利用回数上限<select name="maxUses" aria-label="利用回数上限">
                  <option value="">制限なし</option>
                  <option value="1">1回</option>
                  <option value="5">5回</option>
                  <option value="10">10回</option>
                </select></label>
              </div>
              <button type="submit" class="s-primary">招待リンクを発行</button>
            </form>
            ${
              sharing.inviteLinks.length
                ? `<div class="s-share-sublist"><h4>有効な招待リンク</h4>${sharing.inviteLinks
                    .map(
                      (link) => `<div class="s-share-subrow">
                        <div><strong>${shareRoleLabels[link.role]}用リンク</strong><small>${link.maxUses ? `${link.useCount}/${link.maxUses}回利用` : `${link.useCount}回利用`} ・ 期限 ${formatExpiry(link.expiresAt)}</small></div>
                        <button type="button" data-revoke-link="${escape(link.id)}">失効させる</button>
                      </div>`,
                    )
                    .join("")}</div>`
                : ""
            }
          </div>
        </section>`
      : "";

    const leaveSection =
      sharing.myRole !== "owner"
        ? `<section class="s-share-block s-share-leave">
            <button type="button" class="s-share-remove" data-leave-project="${escape(projectId)}">このプロジェクトから退出する</button>
          </section>`
        : "";

    host.dataset.shareState = "ready";
    host.innerHTML = `<div class="s-share-body">
      <p class="s-share-role-line">あなたの権限: <span class="s-role-badge">${shareRoleLabels[sharing.myRole] || escape(sharing.myRole)}</span></p>
      <div id="share-issued-url">${freshBanner}</div>
      <section class="s-share-block" aria-labelledby="share-members-heading">
        <h3 id="share-members-heading">メンバー（${memberTotal}人）</h3>
        ${quotaHtml}
        ${memberListHtml}
      </section>
      ${inviteSections}
      ${leaveSection}
    </div>`;

    mountBoardChoices(host);
    const showIssued = (url, caption) => {
      const safeUrl = escape(url);
      return `<div class="s-share-issued">
        <p class="s-note">${escape(caption)}</p>
        <div class="s-code"><code>${safeUrl}</code><button type="button" data-action="copy-share-url" data-copy-value="${safeUrl}" aria-label="招待 URL をコピー" title="招待 URL をコピー">${glyph("copy")}</button></div>
      </div>`;
    };

    const shareTabs = [...host.querySelectorAll("[data-share-tab]")];
    const activateShareTab = (nextTab, moveFocus = false) => {
      currentTab = nextTab === "link" ? "link" : "email";
      for (const tab of shareTabs) {
        const selected = tab.dataset.shareTab === currentTab;
        tab.setAttribute("aria-selected", selected ? "true" : "false");
        tab.tabIndex = selected ? 0 : -1;
        const panel = host.querySelector("#" + tab.getAttribute("aria-controls"));
        if (panel) panel.hidden = !selected;
        if (selected && moveFocus) tab.focus({ preventScroll: true });
      }
    };
    for (const tab of shareTabs) {
      tab.addEventListener("keydown", (ev) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) return;
        ev.preventDefault();
        const idx = shareTabs.indexOf(tab);
        const nextIdx =
          ev.key === "Home"
            ? 0
            : ev.key === "End"
              ? shareTabs.length - 1
              : (idx + (ev.key === "ArrowRight" ? 1 : -1) + shareTabs.length) % shareTabs.length;
        activateShareTab(shareTabs[nextIdx].dataset.shareTab, true);
      });
    }

    const emailForm = host.querySelector("[data-share-email-form]");
    if (emailForm) {
      emailForm.onsubmit = async (ev) => {
        ev.preventDefault();
        const btn = emailForm.querySelector('[type="submit"]');
        if (btn.disabled) return;
        btn.disabled = true;
        window.takaLoading?.setButtonBusy?.(btn, true);
        try {
          const fd = new FormData(emailForm);
          const res = await liveBoard.api(
            "projects/" + encodeURIComponent(projectId) + "/invitations",
            "POST",
            { email: String(fd.get("email") || "").trim(), role: String(fd.get("role") || "editor") },
          );
          const msg = res.mailSent
            ? `${res.email} 宛てに招待メールを送信しました。`
            : `${res.email} 宛ての招待を作成しました（URL を共有してください）。`;
          await loadProjectSharingPanel(host, projectId, showIssued(res.inviteUrl, msg), "email", {
            preserveContent: true,
          });
          window.takaToast?.success(msg, { source: "project-share" });
        } catch (error) {
          window.takaToast?.error(error?.message || "招待を作成できませんでした。", {
            source: "project-share",
          });
          window.takaLoading?.setButtonBusy?.(btn, false);
          btn.disabled = false;
        }
      };
    }

    const linkForm = host.querySelector("[data-share-link-form]");
    if (linkForm) {
      linkForm.onsubmit = async (ev) => {
        ev.preventDefault();
        const btn = linkForm.querySelector('[type="submit"]');
        if (btn.disabled) return;
        btn.disabled = true;
        window.takaLoading?.setButtonBusy?.(btn, true);
        try {
          const fd = new FormData(linkForm);
          const rawMax = String(fd.get("maxUses") || "").trim();
          const res = await liveBoard.api(
            "projects/" + encodeURIComponent(projectId) + "/invite-links",
            "POST",
            {
              role: String(fd.get("role") || "viewer"),
              expiresInDays: Number(fd.get("expiresInDays") || 7),
              maxUses: rawMax ? Number(rawMax) : null,
            },
          );
          await loadProjectSharingPanel(
            host,
            projectId,
            showIssued(res.url, "招待リンクを発行しました。URL は一度だけ表示されます。"),
            "link",
            { preserveContent: true },
          );
          window.takaToast?.success("招待リンクを発行しました。", { source: "project-share" });
        } catch (error) {
          window.takaToast?.error(error?.message || "招待リンクを発行できませんでした。", {
            source: "project-share",
          });
          window.takaLoading?.setButtonBusy?.(btn, false);
          btn.disabled = false;
        }
      };
    }

    host.querySelectorAll("[data-member-role]").forEach((selectEl) => {
      let currentRole = selectEl.value;
      selectEl.onchange = async () => {
        const targetId = selectEl.dataset.memberRole;
        const role = selectEl.value;
        selectEl.disabled = true;
        selectEl.setAttribute("aria-busy", "true");
        try {
          await liveBoard.api(
            "projects/" + encodeURIComponent(projectId) + "/members/" + encodeURIComponent(targetId),
            "PATCH",
            { role },
          );
          currentRole = role;
          await liveBoard.sync(true);
          await loadProjectSharingPanel(host, projectId, "", currentTab, { preserveContent: true });
          window.takaToast?.success("権限を更新しました。", { source: "project-share" });
        } catch (error) {
          window.takaToast?.error(error?.message || "権限を変更できませんでした。", {
            source: "project-share",
          });
          selectEl.value = currentRole;
          selectEl.syncChoice?.();
          selectEl.removeAttribute("aria-busy");
          selectEl.disabled = false;
        }
      };
    });

    host.onclick = async (ev) => {
      const shareTabBtn = ev.target.closest("[data-share-tab]");
      if (shareTabBtn) {
        activateShareTab(shareTabBtn.dataset.shareTab);
        return;
      }
      const copyBtn = ev.target.closest("[data-action='copy-share-url']");
      if (copyBtn) {
        const val = copyBtn.dataset.copyValue || "";
        try {
          await navigator.clipboard.writeText(val);
          window.takaToast?.success("招待 URL をコピーしました。", { source: "project-share" });
        } catch {
          window.takaToast?.info("URL を選択してコピーしてください。", { source: "project-share" });
        }
        return;
      }
      const revokeInv = ev.target.closest("[data-revoke-invitation]");
      if (revokeInv) {
        revokeInv.disabled = true;
        window.takaLoading?.setButtonBusy?.(revokeInv, true);
        try {
          await liveBoard.api(
            "projects/" + encodeURIComponent(projectId) + "/invitations/" + encodeURIComponent(revokeInv.dataset.revokeInvitation),
            "DELETE",
          );
          await loadProjectSharingPanel(host, projectId, "", "email", { preserveContent: true });
          window.takaToast?.success("招待を取り消しました。", { source: "project-share" });
        } catch (error) {
          window.takaToast?.error(error?.message || "招待を取り消せませんでした。", {
            source: "project-share",
          });
          window.takaLoading?.setButtonBusy?.(revokeInv, false);
          revokeInv.disabled = false;
        }
        return;
      }
      const revokeLink = ev.target.closest("[data-revoke-link]");
      if (revokeLink) {
        revokeLink.disabled = true;
        window.takaLoading?.setButtonBusy?.(revokeLink, true);
        try {
          await liveBoard.api(
            "projects/" + encodeURIComponent(projectId) + "/invite-links/" + encodeURIComponent(revokeLink.dataset.revokeLink),
            "DELETE",
          );
          await loadProjectSharingPanel(host, projectId, "", "link", { preserveContent: true });
          window.takaToast?.success("招待リンクを失効しました。", { source: "project-share" });
        } catch (error) {
          window.takaToast?.error(error?.message || "招待リンクを失効できませんでした。", {
            source: "project-share",
          });
          window.takaLoading?.setButtonBusy?.(revokeLink, false);
          revokeLink.disabled = false;
        }
        return;
      }
      const removeBtn = ev.target.closest("[data-remove-member]");
      if (removeBtn) {
        const targetId = removeBtn.dataset.removeMember;
        const memberName = removeBtn.dataset.memberName || "このメンバー";
        if (!confirm(`${memberName} さんをこのプロジェクトから外しますか？`)) return;
        removeBtn.disabled = true;
        window.takaLoading?.setButtonBusy?.(removeBtn, true);
        try {
          await liveBoard.api(
            "projects/" + encodeURIComponent(projectId) + "/members/" + encodeURIComponent(targetId),
            "DELETE",
          );
          await liveBoard.sync(true);
          await loadProjectSharingPanel(host, projectId, "", currentTab, { preserveContent: true });
          window.takaToast?.success("メンバーを外しました。", { source: "project-share" });
        } catch (error) {
          window.takaToast?.error(error?.message || "メンバーを外せませんでした。", {
            source: "project-share",
          });
          window.takaLoading?.setButtonBusy?.(removeBtn, false);
          removeBtn.disabled = false;
        }
        return;
      }
      const leaveBtn = ev.target.closest("[data-leave-project]");
      if (leaveBtn) {
        const currentProject = projects.find((item) => item.id === projectId) ?? project;
        if (!confirm(`「${currentProject.name}」から退出しますか？`)) return;
        leaveBtn.disabled = true;
        window.takaLoading?.setButtonBusy?.(leaveBtn, true);
        try {
          await liveBoard.api(
            "projects/" + encodeURIComponent(projectId) + "/leave",
            "POST",
            {},
          );
          await liveBoard.sync(true);
          window.takaToast?.success("プロジェクトから退出しました。", { source: "project-share" });
          if (window.takaSettings?.back) window.takaSettings.back();
          else openBoardLink("#projects");
        } catch (error) {
          window.takaToast?.error(error?.message || "退出できませんでした。", {
            source: "project-share",
          });
          window.takaLoading?.setButtonBusy?.(leaveBtn, false);
          leaveBtn.disabled = false;
        }
      }
    };
  }
  function reflectConnection(agent) {
    // The write succeeded even if the follow-up board read is slow or fails.
    agent.connected = agent.active || agent.oauth;
    window.updateAgentGuide(agents);
  }
  document.addEventListener("click", async (e) => {
    const button = e.target.closest("[data-action]");
    if (!button) return;
    const { action, index } = button.dataset;
    if (action === "close") editor.close();
    if (live && action === "share-project" && button.dataset.projectId) {
      openBoardLink("#project/" + encodeURIComponent(button.dataset.projectId) + "/share");
    }
    if (live && action === "agent-icon") editAgentIcon(button);
    if (live && action === "delete-agent") confirmDeleteAgent(button);
    if (["agent", "project", "key", "name"].includes(action))
      edit(action, Number(index));
    if (action === "remove-key") {
      passkey = "";
      show("account");
    }
    if (action === "connect") {
      const a = agents[index];
      a.active = !a.active;
      a.last = "たった今";
      show("mcp", index);
    }
    if (live && action === "disconnect-oauth") {
      const agent = agents.find(a => a.id === button.dataset.agentId);
      if (!agent) return;
      if (!confirm("このエージェントの OAuth 接続を解除しますか？")) return;
      button.disabled = true;
      window.takaLoading?.setButtonBusy?.(button, true);
      try {
        await liveBoard.api("agents/" + agent.id + "/oauth", "DELETE");
        void liveBoard.syncAfterSave();
        const current = agents.findIndex(a => a.id === agent.id);
        if (!button.isConnected || current < 0) return;
        agents[current].oauth = false;
        reflectConnection(agents[current]);
        show("mcp", current);
        window.takaToast?.success("OAuth 接続を解除しました。", { source: "mcp-oauth" });
      } catch {
        if (!button.isConnected) return;
        window.takaLoading?.setButtonBusy?.(button, false);
        button.disabled = false;
        window.takaToast?.error("接続を解除できませんでした。", { source: "mcp-oauth" });
      }
    }
    if (live && (action === "issue" || action === "revoke")) {
      const agent = agents.find(a => a.id === button.dataset.agentId),
        revoke = action === "revoke";
      if (!agent) return;
      if (
        agent.active &&
        !confirm("現在のキーは使えなくなります。続けますか？")
      )
        return;
      button.disabled = true;
      window.takaLoading?.setButtonBusy?.(button, true);
      const hash = location.hash;
      try {
        const result = await liveBoard.api(
          "agents/" + agent.id + "/key",
          revoke ? "DELETE" : "POST",
          {},
        );
        void liveBoard.syncAfterSave();
        const current = agents.findIndex(a => a.id === agent.id);
        if (location.hash !== hash || current < 0) return;
        agents[current].active = !revoke;
        agents[current].expiresAt = result.expiresAt;
        reflectConnection(agents[current]);
        show("mcp", current);
        const panel = get("#key-result");
        if (revoke) {
          if (panel) panel.textContent = "";
          window.takaToast?.success("キーを失効しました。", { source: "mcp-key" });
        } else {
          if (panel) {
            panel.innerHTML = `<p class="s-note">このキーは一度だけ表示します。安全な場所に保存してください。</p>
              <div class="s-code"><code></code><button data-action="copy" aria-label="API キーをコピー" title="API キーをコピー">${glyph("copy")}</button></div>`;
            panel.querySelector("code").textContent = result.token;
          }
          window.takaToast?.success("新しい API キーを発行しました。", { source: "mcp-key" });
        }
      } catch {
        window.takaLoading?.setButtonBusy?.(button, false);
        button.disabled = false;
        window.takaToast?.error("キーを更新できませんでした。", { source: "mcp-key" });
      }
    }
    if (action === "copy") {
      const url = button.closest(".s-code").querySelector("code");
      try {
        await navigator.clipboard.writeText(url.textContent);
        window.takaToast?.success(
          button.closest("#key-result")
            ? "キーをコピーしました。"
            : "URL をコピーしました。",
          { source: "mcp-copy" },
        );
      } catch {
        window.getSelection().selectAllChildren(url);
        window.takaToast?.info("選択された内容をコピーしてください。", { source: "mcp-copy" });
      }
    }
    if (action === "copy-mcp-cap") {
      const value = button.dataset.copyValue || "";
      const code = button.closest(".mcp-cap-item")?.querySelector("code");
      try {
        await navigator.clipboard.writeText(value);
        window.takaToast?.success(`${value} をコピーしました。`, { source: "mcp-cap-copy" });
      } catch {
        if (code) window.getSelection().selectAllChildren(code);
        window.takaToast?.info("選択された内容をコピーしてください。", { source: "mcp-cap-copy" });
      }
    }
    if (action === "logout")
      modal(
        "ログアウトしますか？",
        `<p>${live ? "この端末での利用を終了します。" : "デモを終了し、変更をリセットします。"}</p>`,
        "ログアウト",
        async () => {
          if (live) {
            await Promise.allSettled([
              disablePush(),
              window.takaAppBadge?.clear(),
              window.takaOutbox?.clearAll?.(),
            ]);
            const result = await fetch("/api/auth/sign-out", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            });
            if (!result.ok) throw Error();
            location.replace("/login");
          } else {
            history.replaceState(null, "", "#todo");
            document.querySelector("header").hidden = true;
            document.querySelector("main").innerHTML =
              '<div class="s-done"><img src="../../assets/brand/mascot.svg" width="80" alt=""><h1>ログアウトしました</h1><button class="s-primary" data-action="restart">デモをもう一度開く</button></div>';
          }
        },
      );
    if (action === "restart") location.reload();
  });
  return {
    init,
    update,
    editProjectTag,
    boardSettingsState,
    route,
    releaseAccount,
    title: (key) => (Object.hasOwn(labels, key) ? labels[key] : ""),
  };
})();
