// Rule text comes from people and connected clients. Render it as plain text only.
function mountInstructions(host, projects) {
  const boardId = liveBoard.boardId();
  const clock = icon("M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2");
  host.innerHTML = `<div class="rules-top">
      <label for="rule-scope">適用先</label>
      <button type="button" data-history aria-controls="rule-history" aria-haspopup="dialog">${clock}変更履歴</button>
    </div>
    <select id="rule-scope"><option value="">ボード全体</option></select>
    <div class="rules-editor">
      <div class="rules-top"><label for="rule-text">作業・報告のルール</label><small data-version></small></div>
      <textarea id="rule-text" rows="6" readonly inputmode="none" aria-describedby="rule-sharing" placeholder="この適用先に指示はありません"></textarea>
      <div class="rules-progress" role="status"></div>
      <div class="rules-meta"><small id="rule-sharing">接続したAIは指示と履歴を閲覧できます。相談には本文を含めません。</small></div>
    </div>
    <div class="rules-actions">
      <button type="button" data-consult class="s-primary" aria-haspopup="dialog">
        ${icon("M20 11a8 8 0 0 1-8 8H5l1-3a8 8 0 1 1 14-5Z")}<span></span>
      </button>
    </div>
    <div role="status"></div>
    <button type="button" data-reload hidden>最新版を読み込む</button>
    <dialog id="rule-history" aria-labelledby="rules-history-heading">
      <div class="rules-top"><h2 id="rules-history-heading">変更履歴</h2>
        <button type="button" aria-label="閉じる" data-close>${icon("M6 6l12 12M18 6L6 18")}</button>
      </div>
      <p data-target></p>
      <div data-entries></div>
      <button type="button" data-more hidden>続きを見る</button>
    </dialog>`;
  const find = selector => host.querySelector(selector);
  const scope = find("select"), field = find("textarea"), note = find(":scope > [role=status]");
  const progress = find(".rules-progress");
  const consult = find("[data-consult]"), reload = find("[data-reload]");
  consult.querySelector("span").textContent = window.takaCompanion.current.name + "に相談";
  const history = find("#rule-history"), toggle = find("[data-history]"), more = find("[data-more]");
  const entries = find("[data-entries]");
  if (projects.length) {
    const group = document.createElement("optgroup");
    group.label = "プロジェクト";
    for (const p of projects) group.append(new Option(p.name, p.id));
    scope.append(group);
  }
  mountBoardChoices(host, projects);
  let current, busy = false, before, sequence = 0;
  const active = () => host.isConnected && liveBoard.boardId() === boardId;
  const target = () => scope.value ? { project_id: scope.value } : {};
  function refresh() {
    scope.disabled = busy;
    field.disabled = consult.disabled = toggle.disabled = busy || !current;
    field.setAttribute("aria-busy", String(busy));
    reload.hidden = busy || !!current;
    find("[data-version]").textContent = current ? "v" + current.version : "";
  }
  function closeHistory() {
    sequence++;
    if (history.open) history.close();
    find("[data-target]").textContent = "";
    entries.replaceChildren();
    more.hidden = true;
    before = undefined;
  }
  async function load() {
    closeHistory();
    busy = true;
    field.value = "";
    current = undefined;
    note.textContent = "";
    progress.textContent = "指示を読み込んでいます";
    refresh();
    try {
      const result = await liveBoard.api("instructions?" + new URLSearchParams(target()));
      if (!active()) return;
      if (result.boardId !== boardId || (result.project_id ?? "") !== scope.value)
        throw Error("指示の適用先が一致しません");
      current = result;
      field.value = current.instructions;
      note.textContent = "";
    } catch {
      note.textContent = "指示を取得できませんでした。";
    } finally {
      progress.textContent = "";
      busy = false;
      refresh();
    }
  }
  scope.onchange = load;
  reload.onclick = load;
  consult.onclick = () => {
    if (!active() || busy || !current || document.querySelector(".hayate-ask[open]")) return;
    const projectId = scope.value;
    if (projectId && !liveBoard.overview()?.projects?.some(p => p.id === projectId && !p.archivedAt)) {
      note.textContent = "適用先を確認できません。画面を開き直してください。";
      return;
    }
    // The chat only receives the visible draft and the existing project selection.
    const label = projectId ? "選択中のプロジェクト" : "ボード全体";
    openHayate(null, {
      projectId,
      draft: `${label}の「AIへの指示」（v${current.version}）を見直したいです。変更はせず、まず相談に乗ってください。`,
    });
  };
  async function readHistory() {
    const ticket = ++sequence;
    more.disabled = true;
    more.hidden = false;
    more.textContent = "読み込み中…";
    try {
      const query = new URLSearchParams(target());
      if (before) query.set("before_version", before);
      const result = await liveBoard.api("instructions/history?" + query);
      if (!active() || ticket !== sequence) return;
      for (const item of result.history) {
        const entry = document.createElement("details");
        const summary = document.createElement("summary");
        const date = new Date(item.updated_at).toLocaleString("ja-JP", {
          month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit",
        });
        const badge = document.createElement("b");
        badge.textContent = "v" + item.version;
        const by = document.createElement("span");
        by.textContent = item.updated_by ?? "自分";
        const time = document.createElement("time");
        time.dateTime = item.updated_at;
        time.textContent = date;
        summary.append(badge, by, time);
        entry.open = !entries.childElementCount;
        const text = document.createElement("p");
        text.textContent = item.instructions || "（指示なし）";
        entry.append(summary, text);
        entries.append(entry);
      }
      if (!entries.childElementCount) entries.textContent = "変更履歴はありません。";
      before = result.next_before_version;
      more.hidden = !before;
      more.textContent = "続きを見る";
    } catch {
      if (active() && ticket === sequence) more.textContent = "取得に失敗しました。再試行";
    } finally {
      if (ticket === sequence) more.disabled = false;
    }
  }
  find("[data-close]").onclick = closeHistory;
  history.onclose = () => { if (!history.open) closeHistory(); };
  toggle.onclick = () => {
    closeHistory();
    find("[data-target]").textContent = scope.selectedOptions[0].textContent;
    history.showModal();
    readHistory();
  };
  load();
}
