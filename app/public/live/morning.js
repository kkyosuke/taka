function morningIcon(path) {
  return typeof icon === "function"
    ? icon(path)
    : `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>`;
}

function morningText(data) {
  const groups = hayateGroups(data);
  const scheduled = groups["今日の定期タスク"];
  const esc = typeof escapeHtml === "function"
    ? escapeHtml
    : (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const morningLinks = (items) =>
    items.map((t) => `<a href="#tasks/${encodeURIComponent(t.id)}"><span>#${Number(t.number) || ""}</span><strong>${esc(t.title)}</strong><span>›</span></a>`).join("");
  function line(label, items, message) {
    return items.length ? `<details><summary>${message}</summary><div class="hayate-answer">${morningLinks(items)}</div></details>`
      : `<p>${label}はありません。</p>`;
  }
  const done = groups["昨夜の完了"], decisions = groups["判断待ち"], idle = groups["AIの停滞"];
  const sunPath = "M12 3v2m0 14v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M3 12h2m14 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z";
  const sunIcon = morningIcon(sunPath);
  return `<div class="morning-head">
      <span class="notice-kind morning" data-notice-type="morning">${sunIcon}<span>朝の報告</span></span>
      <strong>おはようございます！</strong>
    </div>
    ${line("昨夜の完了",done,`昨夜は <b>${done.length}件</b> の仕事が完了しました。`)}
    ${line("判断待ち",decisions,`あなたの判断が必要な仕事は <b>${decisions.length}件</b> です。`)}
    ${line("AIの停滞",idle,`<b>${idle.length}件</b>、AIの作業が停滞しています。`)}
    ${line("今日の定期タスク",scheduled,`今日の定期タスクは <b>${scheduled.length}件</b> です。`)}
    <small>昨夜は18時〜翌朝6時（日本時間）</small>`;
}

function showMorning(data, refreshNotices) {
  let panel = $("#morning-report");
  if (!panel) {
    panel = document.createElement("aside");
    panel.id = "morning-report";
    $("#notice-page-list").prepend(panel);
  }
  panel.dataset.noticeKind = "morning";
  panel.hidden = true;
  if (!data?.boardId || !data.tasks.length) return;
  const start = Date.parse(data.today + "T00:00:00+09:00");
  const hour = (Date.now()-start)/3600000;
  if (hour < 5 || hour >= 12 || !data.tasks.some(t => Date.parse(t.createdAt) < start)) return;
  const key = "taka.morning." + data.boardId;
  try { if (localStorage.getItem(key) === data.today) return; } catch { /* session only */ }
  if (panel.dataset.dismissed === key + data.today) return;
  panel.hidden = false;
  const html = morningText(data);
  if (panel.lastReport === html && panel.reportId === key + data.today) return;
  panel.reportId = key + data.today;
  panel.lastReport = html;
  panel.innerHTML = html + `
    <div class="morning-actions">
      <button type="button" data-morning-radio>${morningIcon("M4 13a8 8 0 0 1 16 0v4a2 2 0 0 1-2 2h-1a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3M4 13h3a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2z")}耳で聴く</button>
      <button type="button" data-morning-dismiss>${morningIcon("M5 12l4 4L19 6")}確認済みにする</button>
    </div>`;
  function dismiss() {
    if (panel.reportId !== key + data.today || panel.hidden) throw Error("朝の報告を開き直してください。");
    panel.hidden = true;
    panel.dataset.dismissed = key + data.today;
    try { localStorage.setItem(key, data.today); } catch { /* session only */ }
    refreshNotices();
  }
  panel.querySelector("[data-morning-radio]").onclick = event => {
    const fresh = liveBoard.overview();
    if (fresh?.boardId !== data.boardId || fresh.today !== data.today) return;
    window.takaRadioMode?.open(fresh, { playOnOpen: event.isTrusted, dismiss });
  };
  panel.querySelector("[data-morning-dismiss]").onclick = () => {
    dismiss();
    $("#notice-heading").focus({ preventScroll:true });
  };
}
