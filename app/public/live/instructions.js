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
      <textarea id="rule-text" rows="6" aria-describedby="rule-sharing" placeholder="例　進捗は日本語で、結論から短く報告する"></textarea>
      <div class="rules-progress" role="status"></div>
      <div class="rules-meta"><small id="rule-sharing">履歴も接続したAIに共有されます</small><small data-length></small></div>
    </div>
    <div class="rules-actions">
      <button type="button" data-reset>元に戻す</button>
      <button type="button" data-save class="s-primary">${icon("M4 12l5 5L20 6")}保存</button>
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
  const save = find("[data-save]"), reset = find("[data-reset]"), reload = find("[data-reload]");
  const history = find("#rule-history"), toggle = find("[data-history]"), more = find("[data-more]");
  const entries = find("[data-entries]");
  if (projects.length) {
    const group = document.createElement("optgroup");
    group.label = "プロジェクト";
    for (const p of projects) group.append(new Option(p.name, p.id));
    scope.append(group);
  }
  mountBoardChoices(host, projects);
  let current, busy = false, before, sequence = 0, conflict = false;
  const active = () => host.isConnected && liveBoard.boardId() === boardId;
  const target = () => scope.value ? { project_id: scope.value } : {};
  function refresh() {
    const dirty = current && current.instructions !== field.value.trim();
    scope.disabled = busy || !!dirty;
    field.disabled = busy || !current;
    field.setAttribute("aria-busy", String(busy && !current));
    save.disabled = busy || !dirty || conflict;
    reset.disabled = busy || !current || !dirty;
    toggle.disabled = busy || !current;
    reload.hidden = busy || !(conflict || !current);
    find("[data-version]").textContent = current ? "v" + current.version : "";
    find("[data-length]").textContent = current ? field.value.length + " / " + field.maxLength : "";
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
    field.maxLength = scope.value ? 1200 : 4000;
    field.value = "";
    current = undefined;
    conflict = false;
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
  field.oninput = () => {
    if (!conflict) note.textContent = "";
    refresh();
  };
  reset.onclick = () => {
    field.value = current.instructions;
    field.oninput();
    field.focus();
  };
  scope.onchange = load;
  reload.onclick = () => {
    if (current && current.instructions !== field.value.trim() &&
        !confirm("編集中の内容を破棄し、最新版を読み込みますか？")) return;
    load();
  };
  save.onclick = async () => {
    if (!active() || busy || !current || conflict) return;
    const instructions = field.value.trim();
    if (!instructions && current.instructions && !confirm("この指示を空にしますか？変更履歴は残ります。")) return;
    busy = true;
    closeHistory();
    note.textContent = "保存中…";
    refresh();
    try {
      const result = await liveBoard.api("instructions", "PATCH", {
        boardId, ...target(), instructions, version: current.version,
      });
      if (!active()) return;
      current = { instructions, version: result.version };
      field.value = instructions;
      note.textContent = "保存しました。";
      if (scope.value) void liveBoard.sync(true).catch(() => {});
    } catch (error) {
      conflict = error.status === 409;
      note.textContent = conflict ? "別の変更があります。履歴で最新版を確認してください。" : "保存できませんでした。もう一度お試しください。";
    } finally {
      busy = false;
      refresh();
    }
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
