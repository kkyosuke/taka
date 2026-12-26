// Reports use the indices of the displayed page, never a second board snapshot.
function hayateReport(answer, view, labels, lines, preview) {
  if (!view.counts.length) return;
  const report = document.createElement("div");
  report.className = "hayate-report";
  const buttons = view.counts.map(({ label, count }) => {
    const row = document.createElement("div");
    const name = labels && Object.hasOwn(labels, label) ? labels[label] : label;
    const text = name + "　" + count + "件";
    lines.push(text);
    const caption = document.createElement("span");
    caption.textContent = text;
    const fill = document.createElement("i");
    fill.style.width = (view.total ? count * 100 / view.total : 0) + "%";
    const track = document.createElement("div");
    track.append(fill);
    row.append(caption, track);
    report.append(row);
    if (!count || !view.segments) return;
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", name + "のタスクを絞り込む");
    button.setAttribute("aria-pressed", "false");
    row.append(button);
    return button;
  });
  answer.append(report);
  if (!view.segments) return;
  const scope = document.createElement("div");
  scope.className = "hayate-report-scope";
  scope.setAttribute("role", "status");
  answer.append(scope);
  return (list, draft, onSelect) => {
    const rows = [...list.querySelectorAll(".hayate-pick-row")];
    const more = list.querySelector("details");
    let current = -1;
    buttons.forEach((button, index) => {
      if (!button) return;
      button.onclick = () => {
        current = index === current ? -1 : index;
        const visible = view.segments[current];
        buttons.forEach((b, i) => b?.setAttribute("aria-pressed", String(i === current)));
        rows.forEach((row, i) => { row.hidden = Boolean(visible && !visible.includes(i)); });
        if (more) {
          more.hidden = Boolean(visible && !visible.some(i => i >= preview));
          more.open = Boolean(visible);
          more.querySelector("summary").textContent = "ほか" + (visible ? visible.filter(i => i >= preview).length : rows.length - preview) + "件";
        }
        scope.replaceChildren();
        onSelect(visible, view.counts[current]);
        if (!visible) return;
        const { label, count } = view.counts[current];
        const name = labels && Object.hasOwn(labels, label) ? labels[label] : label;
        scope.textContent = name + " ・ このページに" + visible.length + "件";
        const reset = document.createElement("button");
        reset.type = "button";
        reset.textContent = "絞り込み解除";
        reset.onclick = () => button.click();
        scope.append(reset);
        if (visible.length < count) {
          const ask = document.createElement("button");
          ask.type = "button";
          ask.textContent = "全件を質問";
          ask.onclick = () => draft("この集計の「" + name + "」のタスクを全件見せて");
          scope.append(ask);
        }
      };
    });
  };
}

function hayateDayItems(data, date, schedules, projectId) {
  return (data.days[date] || []).filter(item => !projectId || schedules.get(item.scheduleId)?.projectId === projectId);
}

function hayateCalendar(host, answer, date, projectId, openTask, onSelect) {
  const calendar = window.takaScheduleCalendar;
  const board = liveBoard.boardId();
  const root = document.createElement("div");
  root.className = "hayate-calendar";
  answer.append(root);
  let ticket = 0;
  const alive = () => host.open && root.isConnected && answer.contains(root) && liveBoard.boardId() === board;
  const button = (label, click) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = () => { if (alive()) click(); };
    return b;
  };
  async function load(anchor) {
    if (!alive()) return;
    const seq = ++ticket;
    root.innerHTML = window.takaLoading.dialogBody("定期予定を確認中");
    try {
      // Calendar responses include a full week on either side of the requested month.
      const data = await liveBoard.api("schedules/calendar?month=" + encodeURIComponent(anchor.slice(0, 7)));
      if (alive() && ticket === seq) render(anchor, data);
    } catch {
      if (!alive() || ticket !== seq) return;
      root.replaceChildren("予定を取得できませんでした。", button("再読み込み", () => load(anchor)));
    }
  }
  function render(day, data) {
    const overview = liveBoard.overview();
    const schedules = new Map((overview?.schedules ?? []).map(s => [s.id, s]));
    const items = d => hayateDayItems(data, d, schedules, projectId);
    const nav = document.createElement("div");
    nav.className = "hayate-week-nav";
    const shift = (label, n) => {
      const target = calendar.shiftDateByZoom(day, "week", n);
      const b = button(label, () => load(target));
      b.disabled = target < "2000-01-01" || target > "2100-12-31";
      return b;
    };
    nav.append(shift("前週", -1), button("今日", () => load(data.today)), shift("翌週", 1));
    const title = document.createElement("strong");
    title.textContent = day.replaceAll("-", "/") + " ・ " + items(day).length + "件（日本時間）";
    const days = document.createElement("div");
    days.className = "hayate-week";
    for (const d of calendar.buildWeekDays(day)) {
      const count = items(d.date).length;
      const b = button(d.weekdayLabel + "\n" + d.day, () => render(d.date, data));
      b.setAttribute("aria-pressed", String(d.date === day));
      b.setAttribute("aria-label", d.date + " " + count + "件");
      b.disabled = d.date < "2000-01-01" || d.date > "2100-12-31";
      b.toggleAttribute("data-event", count > 0);
      days.append(b);
    }
    root.replaceChildren(nav, days, title);
    onSelect(day);
    const edit = plan => editPlan(plan, calendar.seedRuleForDate(day), { projectId, onSaved: () => load(day) });
    for (const item of items(day)) {
      const plan = schedules.get(item.scheduleId);
      const task = item.taskId && (overview?.tasks ?? []).find(t => t.id === item.taskId);
      const entry = document.createElement("div");
      entry.className = "hayate-appointment";
      const label = document.createElement("b");
      label.textContent = item.time + "　" + item.title;
      const detail = document.createElement("span");
      const assignee = item.assignedToOwner ? (item.assignedToMe ? "自分" : item.assignedUserName || "所有者") : item.agentName;
      detail.textContent = [item.kind === "planned" ? "予定" : statusLabels[item.status], assignee].filter(Boolean).join(" ・ ");
      entry.append(label, detail);
      if (task?.number) entry.append(button("タスク #" + task.number, () => openTask(hayateContextFromTask(task))));
      if (item.canEdit && plan && plan.canEdit !== false) entry.append(button("予定を編集", () => edit(plan)));
      root.append(entry);
    }
    if (!items(day).length) root.append("この日の定期予定はありません。");
    if (!projectId || (overview?.projects ?? []).some(p => p.id === projectId && p.canEditTasks !== false))
      root.append(button("定期予定を追加", () => edit(null)));
  }
  load(date);
}
