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
    <div class="rules-views" data-subview-stage>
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
        <section class="rules-learning" data-learning-panel aria-labelledby="rules-learning-heading">
          <div class="rules-learning-head">
            <h3 id="rules-learning-heading">修正依頼からの自動学習</h3>
            <span class="rules-premium-badge">Pro・Apex</span>
          </div>
          <p class="rules-learning-desc">修正依頼があったタスクの完了時に、再発防止ルールを抽出してボード全体またはプロジェクトの適切なタイミングへ反映します。確認待ちや反映結果はお知らせに届きます。</p>
          <fieldset class="rules-learning-modes" data-learning-modes>
            <legend class="sr-only">修正依頼からの反映方法</legend>
          </fieldset>
          <p class="rules-learning-upsell" data-learning-upsell hidden>Pro・Apex プランで利用できます。<a href="#plan">プランを確認</a></p>
          <p class="rules-learning-privacy" data-learning-privacy>「都度確認」または「自動反映」を選ぶと、修正依頼の返信本文と現在のAIへの指示を Gemini に送信します（月次の相棒 AI 枠を使用）。</p>
        </section>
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
          <span id="rule-sharing" hidden>対象のAIと共有する指示です。</span>
        </div>
        <details class="rules-inherited" data-inherited hidden>
          <summary>一緒に送信されるボード全体のルール</summary>
          <div data-inherited-text></div>
        </details>
        <div class="rules-actions">
          <button type="button" data-consult aria-haspopup="dialog">
            ${chatIcon}<span></span>
          </button>
        </div>
        <div role="status" data-detail-note></div>
        <button type="button" data-reload hidden>最新版を読み込む</button>
      </div>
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
  const viewStage = find("[data-subview-stage]");
  const listView = find('[data-view="list"]');
  const detailView = find('[data-view="detail"]');
  const hookGroups = find("[data-hook-groups]");
  const listProgress = find("[data-list-progress]");
  const listNote = find("[data-list-note]");
  const reloadSummary = find("[data-reload-summary]");
  const consultOverview = find("[data-consult-overview]");
  const learningPanel = find("[data-learning-panel]");
  const learningModesEl = find("[data-learning-modes]");
  const learningUpsell = find("[data-learning-upsell]");
  const backButton = find("[data-back]");
  const hookTitle = find("[data-hook-title]");
  const boardOnlyNotice = find("[data-board-only]");
  const bodyLabel = find("[data-body-label]");
  const field = find("textarea");
  const preview = find(".rules-jiku");

  // Leave plain or incomplete documents in their original text representation.
  async function instructionMarkup(text) {
    if (!text) return null;
    try {
      const { renderInstructionDocument } = await import("/live/task-message.bundle.js");
      const html = await renderInstructionDocument(text);
      if (!html) return null;
      const template = document.createElement("template");
      template.innerHTML = withMessageLinkIcons(html);
      return template.content.querySelector(".instruction-document") ? template.content : null;
    } catch {
      return null;
    }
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

  const learningModeList = window.instructionLearningModes || [
    { id: "off", label: "反映しない", description: "タスク完了時に自動でルール案を抽出しません。" },
    { id: "confirm", label: "都度確認", description: "修正依頼から抽出した修正方針をお知らせに出し、承認するとAIが最新のルールへ反映します。" },
    { id: "auto", label: "自動反映", description: "修正依頼から抽出したルールを完了後に自動で反映し、お知らせで通知します。" },
  ];
  const learningModeIcons = {
    off: "M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20ZM5.6 5.6l12.8 12.8",
    confirm: "M9 12l2 2 4-4M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20Z",
    auto: "M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3zM5 19h14",
  };
  for (const item of learningModeList) {
    const label = document.createElement("label");
    label.className = "rules-learning-option";
    label.dataset.learningMode = item.id;
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "instruction-learning-mode";
    radio.value = item.id;
    radio.disabled = true;
    const body = document.createElement("span");
    body.className = "rules-learning-option-body";
    const titleEl = document.createElement("strong");
    titleEl.className = "rules-learning-option-title";
    const iconSpan = document.createElement("span");
    iconSpan.className = "rules-learning-mode-icon";
    iconSpan.setAttribute("aria-hidden", "true");
    iconSpan.innerHTML = icon(learningModeIcons[item.id] || learningModeIcons.confirm);
    const labelSpan = document.createElement("span");
    labelSpan.textContent = item.label;
    titleEl.append(iconSpan, labelSpan);
    const descEl = document.createElement("small");
    descEl.textContent = item.description;
    body.append(titleEl, descEl);
    label.append(radio, body);
    learningModesEl.append(label);
  }

  const projectById = new Map(projects.map((p) => [p.id, p]));
  if (projects.length) {
    const group = document.createElement("optgroup");
    group.label = "プロジェクト";
    for (const p of projects) group.append(new Option(p.shared ? `${p.name}（共有）` : p.name, p.id));
    scope.append(group);
  }
  mountBoardChoices(host, projects);

  let view = "list";
  let selectedHook = null;
  let lastOpenedHook = null;
  let summary, summaryScope;
  let current;
  let busy = false;
  let sliding = false;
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
    const selectedProject = scope.value ? projectById.get(scope.value) : null;
    const isSharedProject = Boolean(selectedProject?.shared);
    const sharedBoardOnlyHook = Boolean(
      isSharedProject && selectedHook && !hookById.get(selectedHook)?.projectSupported,
    );
    if (!viewStage.classList.contains("is-subview-sliding")) {
      listView.hidden = inDetail;
      detailView.hidden = !inDetail;
    }
    scope.disabled = busy;
    boardVersion.hidden = inDetail;
    boardVersion.textContent = summary ? "v" + summary.version : "";
    consultOverview.hidden = false;
    consultOverview.disabled = busy || !summary;
    learningPanel.hidden = Boolean(selectedProject?.shared);
    reloadSummary.hidden = busy || !!summary;
    hookGroups.querySelectorAll("button[data-hook]").forEach(btn => { btn.disabled = busy; });
    backButton.disabled = false;
    consult.hidden = sharedBoardOnlyHook;
    field.disabled = consult.disabled = toggle.disabled = busy || sliding || !current;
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

  async function loadSummary(initial = false) {
    const ticket = ++readSeq;
    const requestedScope = scope.value;
    closeHistory();
    busy = true;
    summary = undefined;
    summaryScope = undefined;
    hookGroups.replaceChildren();
    listNote.textContent = "";
    if (window.takaLoading) {
      listProgress.innerHTML = window.takaLoading.instructionList("指示を読み込んでいます");
    } else {
      listProgress.textContent = "指示を読み込んでいます";
    }
    refresh();
    const learningDone = initial ? loadLearningSetting() : Promise.resolve();
    try {
      const query = requestedScope ? "?" + new URLSearchParams({ project_id: requestedScope }) : "";
      const result = await liveBoard.api("instructions/summary" + query);
      if (!active() || ticket !== readSeq) return;
      if (result.boardId !== boardId || (result.project_id ?? "") !== requestedScope)
        throw Error("指示の適用先が一致しません");
      await learningDone;
      if (!active() || ticket !== readSeq) return;
      summary = result;
      summaryScope = requestedScope;
      listNote.textContent = "";
      renderSummaryList();
    } catch {
      await learningDone;
      if (!active() || ticket !== readSeq) return;
      listNote.textContent = "指示を取得できませんでした。";
    } finally {
      if (ticket === readSeq) {
        listProgress.replaceChildren();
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
      const isSharedScope = Boolean(expectedProjectId && projectById.get(expectedProjectId)?.shared);
      if (expectedProjectId && !isSharedScope) {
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
    renderDetailMeta();
    if (window.takaSettings?.slideSubview) {
      sliding = true;
      window.takaSettings.slideSubview({
        stage: viewStage,
        listEl: listView,
        detailEl: detailView,
        direction: "push",
        onDone: () => {
          sliding = false;
          if (active()) refresh();
        },
      });
    }
    void loadDetail(hookId);
  }

  function returnToList() {
    closeHistory();
    readSeq++;
    busy = false;
    detailProgress.textContent = "";
    sliding = false;
    view = "list";
    selectedHook = null;
    current = undefined;
    detailNote.textContent = "";
    const focusHook = lastOpenedHook;
    const afterPop = () => {
      if (summaryScope !== scope.value || !summary) {
        void loadSummary();
      } else if (focusHook) {
        hookGroups.querySelector(`[data-hook="${CSS.escape(focusHook)}"]`)?.focus({ preventScroll: true });
      }
    };
    if (window.takaSettings?.slideSubview) {
      window.takaSettings.slideSubview({
        stage: viewStage,
        listEl: listView,
        detailEl: detailView,
        direction: "pop",
        onDone: afterPop,
      });
      refresh();
    } else {
      refresh();
      afterPop();
    }
  }

  function openConsultDialog({ projectId, contexts, sourceEl }) {
    if (!active() || busy || document.querySelector(".hayate-ask[open]")) return;
    if (projectId && !liveBoard.overview()?.projects?.some(p => p.id === projectId && !p.archivedAt)) {
      window.takaToast?.error("適用先を確認できません。画面を開き直してください。", { source: "instructions" });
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
    const isInitial = !before && !entries.querySelector("details");
    if (isInitial) {
      more.hidden = true;
      entries.innerHTML = window.takaLoading
        ? window.takaLoading.dialogBody("変更履歴を読み込んでいます…")
        : '<p role="status">読み込み中…</p>';
    } else {
      more.hidden = false;
      window.takaLoading?.setButtonBusy?.(more, true, "読み込み中…");
    }
    try {
      const query = new URLSearchParams(detailParams(hookId));
      if (before) query.set("before_version", before);
      const result = await liveBoard.api("instructions/history?" + query);
      if (!active() || ticket !== historySeq) return;
      if (isInitial) entries.replaceChildren();
      const sourceLabels = {
        learning_auto: "相棒AI（自動反映）",
        learning_confirm: "自分（ルール案から反映）",
        learning_revert: "自分（自動反映を取消）",
      };
      for (const item of result.history) {
        const entry = document.createElement("details");
        const summaryEl = document.createElement("summary");
        const date = new Date(item.updated_at).toLocaleString("ja-JP", {
          month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
        });
        const badge = document.createElement("b");
        badge.textContent = "v" + item.version;
        const by = document.createElement("span");
        by.textContent = sourceLabels[item.source] || item.updated_by || "自分";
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
      if (active() && ticket === historySeq) {
        if (isInitial) entries.replaceChildren();
        more.hidden = false;
        more.textContent = "取得に失敗しました。再試行";
      }
    } finally {
      if (ticket === historySeq) {
        window.takaLoading?.setButtonBusy?.(more, false, "読み込み中…");
        more.disabled = false;
      }
    }
  }

  let learningState;
  let learningBusy = false;
  let learningSeq = 0;

  function renderLearningState() {
    const radios = [...learningModesEl.querySelectorAll('input[type="radio"]')];
    const currentMode = learningState?.effectiveMode || "off";
    const eligible = Boolean(learningState?.eligible);
    for (const radio of radios) {
      radio.checked = radio.value === currentMode;
      radio.disabled = !learningState || learningBusy || (!eligible && radio.value !== "off");
    }
    learningUpsell.hidden = !learningState || eligible;
  }

  async function loadLearningSetting() {
    const ticket = ++learningSeq;
    learningBusy = true;
    renderLearningState();
    try {
      const result = await liveBoard.api("instructions/learning");
      if (!active() || ticket !== learningSeq) return;
      if (result.boardId !== boardId) return;
      learningState = result;
    } catch {
      if (!active() || ticket !== learningSeq) return;
      learningState = undefined;
      window.takaToast?.error("自動学習の設定を取得できませんでした。", { source: "instruction-learning" });
    } finally {
      if (ticket === learningSeq) {
        learningBusy = false;
        renderLearningState();
      }
    }
  }

  learningModesEl.onchange = async (event) => {
    const radio = event.target.closest('input[type="radio"]');
    if (!radio || !learningState || learningBusy) return;
    const nextMode = radio.value;
    if (nextMode === learningState.effectiveMode && nextMode === learningState.mode) return;
    learningBusy = true;
    learningModesEl.setAttribute("aria-busy", "true");
    renderLearningState();
    try {
      const saved = await liveBoard.api("instructions/learning", "PATCH", {
        boardId,
        mode: nextMode,
      });
      if (!active() || saved.boardId !== boardId) return;
      learningState = saved;
      const matched = learningModeList.find(item => item.id === saved.effectiveMode);
      window.takaToast?.success(
        matched ? `「${matched.label}」に保存しました。` : "設定を保存しました。",
        { source: "instruction-learning" },
      );
    } catch (error) {
      if (!active()) return;
      window.takaToast?.error(error?.message || "設定を保存できませんでした。", { source: "instruction-learning" });
    } finally {
      learningBusy = false;
      learningModesEl.removeAttribute("aria-busy");
      renderLearningState();
    }
  };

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

  void loadSummary(true);
}
