function taskProgress(row) {
  const info = row.raw.description;
  return info ? `<p class="instructions">${escapeHtml(info)}</p>` : "";
}
const eventLabels = {
  claim: "作業を開始しました",
  question: "確認のお願い",
  resume: "作業を再開",
  complete: "完了",
  progress: "進捗報告",
};
function eventRow(event, row) {
  const time = formatTime(event.occurredAt);
  const body = escapeHtml(event.body);
  if (event.kind === "reply")
    return `<div class="mine"><b>あなた　${time}</b><p>${body}</p></div>`;
  return `<div class="w-row">${avatar(row.a)}<div>
  <div class="w-author">${names[row.a]} <time>${time}</time></div>
  <div class="w-message ${event.kind === "question" ? "w-ask" : ""}"><strong>${eventLabels[event.kind]}</strong>${body}</div></div></div>`;
}
let detailRequest = 0;
async function openTask(row, origin) {
  const request = ++detailRequest;
  const hash = location.hash;
  const same = dialog.open && dialog.dataset.task === row.id;
  dialog.dataset.task = row.id;
  if (!same) {
    dialog.innerHTML = '<p class="empty">履歴を読み込んでいます…</p>';
    dialog.showModal();
    document.body.style.overflow = "hidden";
  }
  const back = `<button class="w-return" aria-label="${origin}に戻る">← ${origin}に戻る</button>`;
  try {
    const task = await liveBoard.api(row.id);
    if (request !== detailRequest || hash !== location.hash || !dialog.open)
      return;
    if (
      task.version !== row.raw.version ||
      task.requestUpdatedAt !== row.raw.requestUpdatedAt
    ) {
      if (!(await liveBoard.sync(true))) throw Error();
      return;
    }
    document.title = "taka | " + task.title;
    const completed = task.status === "completed";
    const url = task.artifactUrl && URL.parse(task.artifactUrl);
    const result = completed
      ? `<div class="w-caption">結果の要約</div><div class="w-text">${escapeHtml(task.message)}</div>
      ${url?.protocol === "https:" ? `<a class="artifact" href="${escapeHtml(url.href)}" rel="noopener noreferrer" target="_blank">成果物を開く ↗</a>` : ""}`
      : "";
    const waiting = task.requestUpdatedAt && task.status === "pending";
    const empty = waiting
      ? 'AI の引き受けを待っています。<br><a class="artifact" href="#agents">AI エージェントの接続を確認 →</a>'
      : "まだ報告はありません";
    dialog.setAttribute("aria-labelledby", "w-title");
    dialog.innerHTML = `<div class="w-bar"><div class="w-max">
      <div class="w-brand"><img src="/brand/icon.svg" alt="" width="36"><img src="/brand/wordmark.svg" alt="taka" width="79"></div>
      ${back}<span class="w-code">TK-${row.shortId}</span>
    </div></div>
    <div class="w-max w-inner">
      <div class="w-titlebar"><h1 id="w-title">${escapeHtml(task.title)}</h1>${statusTag(row.k)}</div>
      <div class="w-grid"><div class="w-info">
        <div class="w-summary">${result}
          <div class="w-caption">作業内容${waiting ? '<button id="edit-request">依頼を編集</button>' : ""}</div>
          <div class="w-text">${escapeHtml(task.description) || "説明なし"}</div>
        </div>
        <dl><div><dt>担当 AI</dt><dd>${avatar(row.a)}${names[row.a]}</dd></div>
        ${task.requestUpdatedAt ? "<div><dt>依頼者</dt><dd>あなた</dd></div>" : ""}
        ${task.projectName ? `<div><dt>プロジェクト</dt><dd>${escapeHtml(task.projectName)}</dd></div>` : ""}
        ${row.due ? `<div><dt>実行予定</dt><dd>${row.due}</dd></div>` : ""}
        <div><dt>最終更新</dt><dd>${row.time}</dd></div>
        <div><dt>タスク ID</dt><dd>${escapeHtml(task.id)}</dd></div></dl>
      </div>
      <div class="w-feed"><div class="w-heading"><strong>報告履歴</strong><small>日本時間</small></div>
      ${task.events.map((event) => eventRow(event, row)).join("") || `<div class="w-empty">${empty}</div>`}
      ${task.latestKind === "question" ? composer(row) : task.latestKind === "reply" ? '<p class="awaiting">返信済み · AI の再開を待っています</p>' : ""}
      </div></div></div>`;
    const edit = dialog.querySelector("#edit-request");
    if (edit) edit.onclick = () => liveBoard.edit(task);
    bindDrafts(dialog);
    if (!same) dialog.scrollTop = 0;
  } catch {
    if (request !== detailRequest || hash !== location.hash) return;
    dialog.innerHTML = `<div class="empty">履歴を取得できませんでした。${back}</div>`;
  }
  dialog.querySelector(".w-return").onclick = goBack;
}
