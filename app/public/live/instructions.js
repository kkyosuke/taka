// Rule text comes from people and connected clients. Render it as plain text only.
function mountInstructions(host, projects) {
  const boardId = liveBoard.boardId();
  const hooks = window.instructionHooks || [];
  const hookById = new Map(hooks.map(item => [item.id, item]));
  const hookIcons = {
    on_pick: "M21 21l-4.3-4.3M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16Z",
    on_claim: "M5 3l14 9-14 9V3Z",
    on_resume: "M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5",
    before_review: "M9 12l2 2 4-4M12 22c5.5 0 10-4.5 10-10S17.5 2 12 2 2 6.5 2 12s4.5 10 10 10Z",
    on_intake: "M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5",
    on_complete: "M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7",
  };
  const clock = icon("M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2");
  const backIcon = icon("M15 18l-6-6 6-6");
  const chevron = icon("M9 5l7 7-7 7");
  const chatIcon = icon("M20 11a8 8 0 0 1-8 8H5l1-3a8 8 0 1 1 14-5Z");
  host.innerHTML = `<div class="rules-scope-bar">
      <div class="rules-top">
        <label for="rule-scope">適用先</label>
        <small data-board-version></small>
      </div>
      <select id="rule-scope"><option value="">ボード全体</option></select>
    </div>
    <div class="rules-list-view" data-view="list">
      <div class="rules-list-stage">
        <div class="rules-groups" data-hook-groups></div>
        <div class="rules-progress" data-list-progress role="status"></div>
      </div>
      <div class="rules-actions">
        <button type="button" data-consult-overview class="s-primary" aria-haspopup="dialog">
          ${chatIcon}<span></span>
        </button>
      </div>
      <div role="status" data-list-note></div>
      <button type="button" data-reload-summary hidden>最新版を読み込む</button>
    </div>
    <div class="rules-detail-view" data-view="detail" hidden>
      <div class="rules-top rules-detail-nav">
        <button type="button" data-back class="rules-back">${backIcon}タイミング一覧</button>
        <button type="button" data-history aria-controls="rule-history" aria-haspopup="dialog">${clock}変更履歴</button>
      </div>
      <div class="rules-detail-head">
        <h2 data-hook-title tabindex="-1"></h2>
        <small data-version></small>
      </div>
      <p class="rules-board-only" data-board-only hidden>このタイミングはプロジェクト確定前に発火するため、ボード全体のルールのみ設定できます。</p>
      <div class="rules-editor">
        <div class="rules-top"><label id="rule-label" for="rule-text" data-body-label>作業・報告のルール</label></div>
        <div class="task-message rules-jiku" hidden tabindex="0" role="region" aria-labelledby="rule-label" aria-describedby="rule-sharing"></div>
        <textarea id="rule-text" rows="6" readonly inputmode="none" aria-describedby="rule-sharing" placeholder="このタイミングに指示はありません"></textarea>
        <div class="rules-progress" data-detail-progress role="status"></div>
        <div class="rules-meta"><small id="rule-sharing">接続したAIは該当タイミングの操作時にこの指示を自動で受け取ります。相談ボタンを押すとコンテキストブロックとして添付され、送信するまで通信しません。</small></div>
      </div>
      <div class="rules-trigger-box" data-trigger-box>
        <p class="rules-when" data-hook-when></p>
        <div class="rules-tools" data-hook-tools></div>
      </div>
      <details class="rules-inherited" data-inherited hidden>
        <summary>一緒に送信されるボード全体のルール</summary>
        <div data-inherited-text></div>
      </details>
      <div class="rules-actions">
        <button type="button" data-consult class="s-primary" aria-haspopup="dialog">
          ${chatIcon}<span></span>
        </button>
      </div>
      <div role="status" data-detail-note></div>
      <button type="button" data-reload hidden>最新版を読み込む</button>
    </div>
    <dialog id="rule-history" aria-labelledby="rules-history-heading">
      <div class="rules-top"><h2 id="rules-history-heading">変更履歴</h2>
        <button type="button" aria-label="閉じる" data-close>${icon("M6 6l12 12M18 6L6 18")}</button>
      </div>
      <p data-target></p>
      <div data-entries></div>
      <button type="button" data-more hidden>続きを見る</button>
    </dialog>`;

  const find = selector => host.querySelector(selector);
  const scope = find("select");
  const boardVersion = find("[data-board-version]");
  const listView = find('[data-view="list"]');
  const detailView = find('[data-view="detail"]');
  const hookGroups = find("[data-hook-groups]");
  const listProgress = find("[data-list-progress]");
  const listNote = find("[data-list-note]");
  const reloadSummary = find("[data-reload-summary]");
  const consultOverview = find("[data-consult-overview]");
  const backButton = find("[data-back]");
  const hookTitle = find("[data-hook-title]");
  const hookWhen = find("[data-hook-when]");
  const hookTools = find("[data-hook-tools]");
  const boardOnlyNotice = find("[data-board-only]");
  const bodyLabel = find("[data-body-label]");
  const field = find("textarea");
  const preview = find(".rules-jiku");

  // Leave plain or incomplete documents in their original text representation.
  async function instructionMarkup(text) {
    if (!text) return null;
    let source = text;
    if (!/(?:`{3,}|~{3,})[ \t]*jiku\b/i.test(text)) {
      if (!/^\s*\[\[[a-zA-Z_][^\n]*\]\]/.test(text) || text.includes("~~~")) return null;
      source = "~~~jiku\n" + text + "\n~~~";
    }
    const render = await loadTaskMessageRenderer([source]);
    const template = document.createElement("template");
    template.innerHTML = render(source);
    return template.content.querySelector(".jiku-fence") ? template.content : null;
  }
  const detailProgress = find("[data-detail-progress]");
  const detailNote = find("[data-detail-note]");
  const detailVersion = find("[data-version]");
  const inherited = find("[data-inherited]");
  const inheritedText = find("[data-inherited-text]");
  const consult = find("[data-consult]");
  const reload = find("[data-reload]");
  const history = find("#rule-history");
  const toggle = find("[data-history]");
  const more = find("[data-more]");
  const entries = find("[data-entries]");

  const companionName = window.takaCompanion.current.name;
  consultOverview.querySelector("span").textContent = companionName + "に相談";
  consult.querySelector("span").textContent = companionName + "に相談";

  if (projects.length) {
    const group = document.createElement("optgroup");
    group.label = "プロジェクト";
    for (const p of projects) group.append(new Option(p.name, p.id));
    scope.append(group);
  }
  mountBoardChoices(host, projects);

  let view = "list";
  let selectedHook = null;
  let lastOpenedHook = null;
  let summary, summaryScope;
  let current;
  let busy = false;
  let before;
  let historySeq = 0;
  let readSeq = 0;

  const active = () => host.isConnected && liveBoard.boardId() === boardId;
  const effectiveProjectId = hookId => {
    const meta = hookById.get(hookId);
    return scope.value && meta?.projectSupported ? scope.value : "";
  };
  const detailParams = hookId => {
    const projectId = effectiveProjectId(hookId);
    return projectId ? { project_id: projectId, hook: hookId } : { hook: hookId };
  };

  function statusFor(item, isProject) {
    if (isProject && !item.project_supported) {
      return item.board_configured
        ? { text: "全体のみ", tone: "inherited" }
        : { text: "未設定", tone: "empty" };
    }
    if (isProject) {
      if (item.project_configured && item.board_configured) return { text: "設定あり", tone: "set" };
      if (item.project_configured) return { text: "個別あり", tone: "own" };
      if (item.board_configured) return { text: "全体適用", tone: "inherited" };
      return { text: "未設定", tone: "empty" };
    }
    return item.board_configured
      ? { text: "設定あり", tone: "set" }
      : { text: "未設定", tone: "empty" };
  }

  function renderSummaryList() {
    hookGroups.replaceChildren();
    if (!summary) return;
    const isProject = Boolean(summary.project_id);
    const byId = new Map(summary.hooks.map(item => [item.hook, item]));
    const sections = [
      ["core", "基本のタイミング"],
      ["ext", "拡張タイミング"],
    ];
    for (const [tier, heading] of sections) {
      const items = hooks.filter(h => h.tier === tier);
      if (!items.length) continue;
      const configuredCount = items.filter(h => {
        const row = byId.get(h.id);
        return row && (row.board_configured || row.project_configured);
      }).length;
      const section = document.createElement("section");
      section.className = "rules-group";
      const header = document.createElement("div");
      header.className = "rules-group-head";
      const h3 = document.createElement("h3");
      h3.textContent = heading;
      const count = document.createElement("small");
      count.textContent = configuredCount + " / " + items.length + " 件設定";
      header.append(h3, count);
      const list = document.createElement("div");
      list.className = "rules-hook-list";
      for (const meta of items) {
        const row = byId.get(meta.id) || {
          hook: meta.id, project_supported: meta.projectSupported,
          board_configured: false, project_configured: false,
        };
        const badge = statusFor(row, isProject);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "rules-hook-row";
        button.dataset.hook = meta.id;
        button.dataset.state = badge.tone;
        button.disabled = busy;
        const badgeIcon = document.createElement("span");
        badgeIcon.className = "rules-hook-icon";
        badgeIcon.setAttribute("aria-hidden", "true");
        badgeIcon.innerHTML = icon(hookIcons[meta.id] || "M4 6h16M4 12h16M4 18h10");
        const title = document.createElement("span");
        title.className = "rules-hook-name";
        title.textContent = meta.label;
        const pill = document.createElement("span");
        pill.className = "rules-hook-status";
        pill.dataset.tone = badge.tone;
        pill.textContent = badge.text;
        const arrowEl = document.createElement("span");
        arrowEl.className = "rules-hook-arrow";
        arrowEl.setAttribute("aria-hidden", "true");
        arrowEl.innerHTML = chevron;
        button.append(badgeIcon, title, pill, arrowEl);
        button.onclick = () => openDetail(meta.id);
        list.append(button);
      }
      section.append(header, list);
      hookGroups.append(section);
    }
  }

  function renderDetailMeta() {
    const meta = hookById.get(selectedHook);
    if (!meta) return;
    hookTitle.textContent = meta.label;
    hookWhen.textContent = meta.when;
    hookTools.replaceChildren();
    for (const name of meta.tools) {
      const code = document.createElement("code");
      code.textContent = name;
      hookTools.append(code);
    }
    const boardOnly = Boolean(scope.value && !meta.projectSupported);
    boardOnlyNotice.hidden = !boardOnly;
    bodyLabel.textContent = boardOnly
      ? "ボード全体のルール"
      : scope.value
        ? "プロジェクトのルール"
        : "作業・報告のルール";
  }

  function refresh() {
    const inDetail = view === "detail";
    listView.hidden = inDetail;
    detailView.hidden = !inDetail;
    scope.disabled = busy;
    boardVersion.hidden = inDetail;
    boardVersion.textContent = summary ? "v" + summary.version : "";
    consultOverview.disabled = busy || !summary;
    reloadSummary.hidden = busy || !!summary;
    hookGroups.querySelectorAll("button[data-hook]").forEach(btn => { btn.disabled = busy; });
    backButton.disabled = busy;
    field.disabled = consult.disabled = toggle.disabled = busy || !current;
    field.setAttribute("aria-busy", String(busy));
    reload.hidden = busy || !!current;
    detailVersion.textContent = current ? "v" + current.version : "";
  }

  function closeHistory() {
    historySeq++;
    if (history.open) history.close();
    find("[data-target]").textContent = "";
    entries.replaceChildren();
    more.hidden = true;
    before = undefined;
  }

  async function loadSummary() {
    const ticket = ++readSeq;
    const requestedScope = scope.value;
    closeHistory();
    busy = true;
    summary = undefined;
    summaryScope = undefined;
    hookGroups.replaceChildren();
    listNote.textContent = "";
    listProgress.textContent = "指示を読み込んでいます";
    refresh();
    try {
      const query = requestedScope ? "?" + new URLSearchParams({ project_id: requestedScope }) : "";
      const result = await liveBoard.api("instructions/summary" + query);
      if (!active() || ticket !== readSeq) return;
      if (result.boardId !== boardId || (result.project_id ?? "") !== requestedScope)
        throw Error("指示の適用先が一致しません");
      summary = result;
      summaryScope = requestedScope;
      listNote.textContent = "";
      renderSummaryList();
    } catch {
      if (!active() || ticket !== readSeq) return;
      listNote.textContent = "指示を取得できませんでした。";
    } finally {
      if (ticket === readSeq) {
        listProgress.textContent = "";
        busy = false;
        refresh();
      }
    }
  }

  async function loadDetail(hookId) {
    const ticket = ++readSeq;
    const expectedProjectId = effectiveProjectId(hookId);
    closeHistory();
    busy = true;
    current = undefined;
    field.hidden = false;
    field.value = "";
    preview.hidden = true;
    preview.replaceChildren();
    inherited.hidden = true;
    inherited.open = false;
    inheritedText.textContent = "";
    detailNote.textContent = "";
    detailProgress.textContent = "指示を読み込んでいます";
    renderDetailMeta();
    refresh();
    try {
      const result = await liveBoard.api("instructions?" + new URLSearchParams(detailParams(hookId)));
      if (!active() || ticket !== readSeq) return;
      if (result.boardId !== boardId ||
          result.hook !== hookId ||
          (result.project_id ?? "") !== expectedProjectId)
        throw Error("指示の適用先が一致しません");
      const [body, common] = await Promise.all([
        instructionMarkup(result.instructions), instructionMarkup(result.board_instructions),
      ]);
      if (!active() || ticket !== readSeq) return;
      current = result;
      if (body) {
        preview.replaceChildren(body);
        preview.hidden = false;
        field.hidden = true;
      }
      field.value = current.instructions;
      detailNote.textContent = "";
      if (expectedProjectId) {
        inherited.hidden = false;
        inheritedText.classList.toggle("task-message", !!common);
        inheritedText.replaceChildren(common || current.board_instructions || "（ボード全体の指示はありません）");
      }
    } catch {
      if (!active() || ticket !== readSeq) return;
      detailNote.textContent = "指示を取得できませんでした。";
    } finally {
      if (ticket === readSeq) {
        detailProgress.textContent = "";
        busy = false;
        refresh();
      }
    }
  }

  function openDetail(hookId) {
    if (busy || !hookById.has(hookId)) return;
    selectedHook = hookId;
    lastOpenedHook = hookId;
    view = "detail";
    void loadDetail(hookId);
  }

  function returnToList() {
    if (busy) return;
    closeHistory();
    readSeq++;
    view = "list";
    selectedHook = null;
    current = undefined;
    detailNote.textContent = "";
    refresh();
    if (summaryScope !== scope.value || !summary) {
      void loadSummary();
    } else if (lastOpenedHook) {
      hookGroups.querySelector(`[data-hook="${CSS.escape(lastOpenedHook)}"]`)?.focus({ preventScroll: true });
    }
  }

  function openConsultDialog({ projectId, contexts, sourceEl, noteTarget }) {
    if (!active() || busy || document.querySelector(".hayate-ask[open]")) return;
    if (projectId && !liveBoard.overview()?.projects?.some(p => p.id === projectId && !p.archivedAt)) {
      noteTarget.textContent = "適用先を確認できません。画面を開き直してください。";
      return;
    }
    const sourceRect = sourceEl?.getBoundingClientRect?.() ?? null;
    // Open chat with a structured inline context block; never send until explicit submission.
    openHayate(null, { projectId, contexts, sourceRect, lockProject: true });
  }

  scope.onchange = () => {
    if (view === "detail" && selectedHook) void loadDetail(selectedHook);
    else void loadSummary();
  };
  reloadSummary.onclick = () => void loadSummary();
  reload.onclick = () => { if (selectedHook) void loadDetail(selectedHook); };
  backButton.onclick = returnToList;

  consultOverview.onclick = () => {
    if (!summary) return;
    const projectId = scope.value;
    const scopeName = projectId ? (scope.selectedOptions[0]?.textContent || "プロジェクト") : "ボード全体";
    openConsultDialog({
      projectId,
      noteTarget: listNote,
      sourceEl: consultOverview,
      contexts: [{
        kind: "instruction_overview",
        projectId,
        label: "AIへの指示（全体）",
        scopeName,
        version: summary.version,
      }],
    });
  };

  consult.onclick = () => {
    if (!current || !selectedHook) return;
    const meta = hookById.get(selectedHook);
    const projectId = effectiveProjectId(selectedHook);
    const scopeName = projectId ? (scope.selectedOptions[0]?.textContent || "プロジェクト") : "ボード全体";
    openConsultDialog({
      projectId,
      noteTarget: detailNote,
      sourceEl: find(".rules-detail-head") || consult,
      contexts: [{
        kind: "instruction",
        hook: selectedHook,
        projectId,
        label: meta.label,
        scopeName,
        version: current.version,
        instructions: current.instructions,
        ...(projectId ? { boardInstructions: current.board_instructions } : {}),
      }],
    });
  };

  async function readHistory() {
    const hookId = selectedHook;
    if (!hookId) return;
    const ticket = ++historySeq;
    more.disabled = true;
    more.hidden = false;
    more.textContent = "読み込み中…";
    try {
      const query = new URLSearchParams(detailParams(hookId));
      if (before) query.set("before_version", before);
      const result = await liveBoard.api("instructions/history?" + query);
      if (!active() || ticket !== historySeq) return;
      for (const item of result.history) {
        const entry = document.createElement("details");
        const summaryEl = document.createElement("summary");
        const date = new Date(item.updated_at).toLocaleString("ja-JP", {
          month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
        });
        const badge = document.createElement("b");
        badge.textContent = "v" + item.version;
        const by = document.createElement("span");
        by.textContent = item.updated_by ?? "自分";
        const time = document.createElement("time");
        time.dateTime = item.updated_at;
        time.textContent = date;
        summaryEl.append(badge, by, time);
        entry.open = !entries.childElementCount;
        const markup = await instructionMarkup(item.instructions);
        if (!active() || ticket !== historySeq) return;
        const text = document.createElement(markup ? "div" : "p");
        if (markup) text.className = "task-message";
        text.append(markup || item.instructions || "（指示なし）");
        entry.append(summaryEl, text);
        entries.append(entry);
      }
      if (!entries.childElementCount) entries.textContent = "変更履歴はありません。";
      before = result.next_before_version;
      more.hidden = !before;
      more.textContent = "続きを見る";
    } catch {
      if (active() && ticket === historySeq) more.textContent = "取得に失敗しました。再試行";
    } finally {
      if (ticket === historySeq) more.disabled = false;
    }
  }

  find("[data-close]").onclick = closeHistory;
  history.onclose = () => { if (!history.open) closeHistory(); };
  more.onclick = () => void readHistory();
  toggle.onclick = () => {
    if (!selectedHook) return;
    const meta = hookById.get(selectedHook);
    const scopeName = effectiveProjectId(selectedHook) ? scope.selectedOptions[0].textContent : "ボード全体";
    closeHistory();
    find("[data-target]").textContent = scopeName + " / " + meta.label;
    history.showModal();
    void readHistory();
  };

  void loadSummary();
}
