function morningText(data) {
  const groups = hayateGroups(data);
  const day = Date.parse(data.today + "T00:00:00+09:00");
  const scheduled = data.tasks.filter(t => {
    const at = Date.parse(t.scheduledAt);
    return at >= day && at < day + 86400000 && t.status !== "cancelled";
  });
  function line(label, items, message) {
    return items.length ? `<details><summary>${message}</summary><div class="hayate-answer">${hayateLinks(items)}</div></details>`
      : `<p>${label}はありません。</p>`;
  }
  const done = groups["昨夜の完了"], decisions = groups["判断待ち"], idle = groups["AIの停滞"];
  return `<strong>おはようございます！</strong>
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
  panel.hidden = true;
  if (!data?.boardId || !data.tasks.length) return;
  const start = Date.parse(data.today + "T00:00:00+09:00");
  const hour = (Date.now()-start)/3600000;
  if (hour < 5 || hour >= 12 || !data.tasks.some(t => Date.parse(t.createdAt) < start)) return;
  const key = "taka.morning." + data.boardId;
  try { if (localStorage.getItem(key) === data.today) return; } catch { /* session only */ }
  if (panel.dataset.dismissed === data.today) return;
  panel.hidden = false;
  const html = morningText(data);
  if (panel.lastReport === html) return;
  panel.lastReport = html;
  panel.innerHTML = html + '<button type="button">確認済みにする</button>';
  panel.querySelector("button").onclick = () => {
    panel.hidden = true;
    panel.dataset.dismissed = data.today;
    try { localStorage.setItem(key, data.today); } catch { /* session only */ }
    refreshNotices();
    $("#notice-heading").focus({ preventScroll:true });
  };
}
