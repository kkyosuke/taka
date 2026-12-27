function taskProgress({ progress }) {
  if (!progress) return "";
  const { label, value, total } = progress;
  return `<div class="w-count">${label} <span><b>${value}</b> / ${total} 件</span></div>
    <progress value="${value}" max="${total}" aria-label="${label}"></progress>`;
}
// W02 — the same task should read the same way from either list.
function openTask(task, origin) {
  const { id, title, text, a, time, due, k } = task;
  const dialog = document.querySelector("#w02");
  const review = id === 123;
  const waiting = k === 2;
  const asked = waiting || task.reply;
  const log = [...(task.reports || [])];
  if (time) log.push([time, text]);
  const summary =
    task.resumed ||
    (review
      ? "手動で編集された 8 件は指摘なし。自動生成された 4 件を含めるか、判断を待っています。"
      : text);
  const progress = taskProgress(task);
  const icon = (d) =>
    `<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  const agentBadge = `<span class="w-agent" style="background:${colors[a]}" aria-hidden="true">${["–", "C", "✺", "✦"][a]}</span>`;
  const historyRows = log
    .map(([at, msg], index) => {
      const ask = asked && index === log.length - 1;
      return `<div class="w-row">${agentBadge}<div><div class="w-author">${names[a]} <time>${at}</time></div>
      <div class="w-message ${ask ? "w-ask" : ""}">
        ${ask ? "<strong>確認のお願い</strong>" : ""}${msg}
      </div></div></div>`;
    })
    .join("");
  dialog.setAttribute("aria-labelledby", "w-title");
  dialog.innerHTML = `
    <div class="w-bar"><div class="w-max">
      <div class="w-brand"><img src="../../assets/brand/icon.svg" alt="" width="36"><img src="../../assets/brand/wordmark.svg" alt="taka" width="79"> <span>開発チーム</span></div>
      <button class="w-return" autofocus aria-label="${origin}に戻る">${icon("M15 18l-6-6 6-6")}<span>${origin}に戻る</span></button>
      <span class="w-code">TK-${id}</span>
      <span class="w-demo">デモ</span>
      <button type="button" class="w-dismiss" aria-label="閉じる">×</button>
    </div></div>
    <div class="w-max w-inner">
      <div class="w-titlebar"><h1 id="w-title">${title}</h1><span class="w-status" style="background:${states[k][1]};color:${waiting ? "#805000" : states[k][2]}">${states[k][0]}</span></div>
      <div class="w-grid">
        <div class="w-info">
          <div class="w-summary">
            <div class="w-caption">${icon("M3 5H21M3 12H21M3 19H13")}${k === 3 ? "結果の要約" : k === 0 ? "作業内容" : "要約"}</div>
            <div class="w-text">${summary}</div>${progress}
          </div>
          <dl>
            <div><dt>担当 AI</dt><dd>${agentBadge}${names[a]}</dd></div>
            ${due ? `<div><dt>実行予定</dt><dd>${icon("M20 10A8 8 0 1 0 20 15M20 4V10H14M12 8V12L15 14")}6月16日 ${due}</dd></div>` : ""}
            <div><dt>最終報告</dt><dd>${task.reply ? "10:30" : time || "報告なし"}</dd></div>
            <div><dt>タスク ID</dt><dd>TK-${id}</dd></div>
          </dl>
        </div>
        <div class="w-feed">
          <div class="w-heading"><strong>報告履歴</strong><small>6月16日（月）</small></div>
          ${historyRows || '<div class="w-empty">まだ報告はありません</div>'}
          ${waiting ? composer(task) : ""}
          ${
            task.reply
              ? `<div class="mine"><b>あなた　10:30</b><p></p></div>
          <div class="w-row">${agentBadge}<div><div class="w-author">${names[a]} <time>10:30</time></div><div class="w-message">${task.resumed}</div></div></div>`
              : ""
          }
        </div>
      </div>
    </div>`;
  if (task.reply) dialog.querySelector(".mine p").textContent = task.reply;
  dialog.querySelector(".w-dismiss").onclick = goBack;
  dialog.querySelector(".w-return").onclick = goBack;
  document.body.style.overflow = "hidden";
  dialog.showModal();
  dialog.scrollTop = 0;
}
