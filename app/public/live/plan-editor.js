function planControls(data) {
  if (!data || $("#new-plan")) return;
  const add = document.createElement("button");
  add.id = "new-plan";
  add.textContent = "＋ 定期予定を追加";
  add.className = "plan-edit";
  add.onclick = () => editPlan();
  $("#overview").before(add);
  $("#plans").addEventListener("click", event => {
    const id = event.target.closest("[data-edit-plan]")?.dataset.editPlan;
    if (id) editPlan(liveBoard.overview()?.schedules.find(p=>p.id===id));
  });
}

function editPlan(plan) {
  const data = liveBoard.overview();
  if (!data) return;
  const box = workDialog(plan ? "定期予定を編集" : "定期予定を追加");
  const body = box.querySelector(".work-body");
  if (!plan && !data.agents.length) {
    body.innerHTML = '<a href="#agents">先に担当AIを登録してください →</a>';
    body.querySelector("a").onclick = () => box.close();
    return;
  }
  const rule = plan?.rule ?? {frequency:"daily",hour:9,minute:0};
  const flow = plan?.workflow ?? {overlap:"parallel",steps:[],depends_on:[]};
  const options = (items, selected) => items.map(item =>
    `<option value="${escapeHtml(item.id)}" ${selected.includes(item.id)?"selected":""}>${escapeHtml(item.name)}</option>`).join("");
  const available = data.tasks.filter(t => !t.scheduleId && !t.parentId && t.status!=="cancelled")
    .map(t=>({id:t.id,name:"#"+t.number+" "+t.title}));
  for (const id of flow.depends_on)
    if (!available.some(t=>t.id===id)) available.push({id,name:"参照できないタスク（解除してください）"});
  const pad = n=>String(n).padStart(2,"0");
  body.innerHTML = `<form class="plan-form">
    <label>タイトル<input name="title" required maxlength="160"></label>
    ${plan ? '<label>実行状態<select name="enabled"><option value="yes">有効</option><option value="no">停止中</option></select></label>'
      : `<label>担当AI<select name="agentId" required>${options(data.agents,[])}</select></label>`}
    <label>プロジェクト<select name="project"><option value="">タグなし</option>${options(data.projects,[plan?.projectId])}</select></label>
    <div class="plan-time"><label>繰り返し<select name="frequency"><option value="hourly">毎時</option><option value="daily">毎日</option><option value="weekly">毎週</option></select></label>
    <label>曜日<select name="day">${[..."月火水木金土日"].map((d,i)=>`<option value="${i+1}">${d}曜</option>`).join("")}</select></label>
    <label>時刻<input type="time" name="clock" required value="${pad(rule.hour??0)}:${pad(rule.minute)}"></label>
    <label>分<input name="minute" type="number" min="0" max="59" value="${rule.minute}" required></label></div>
    <small>${escapeHtml(plan?.timeZone ?? "Asia/Tokyo")} ・ 変更は次回以降に適用</small>
    ${plan && !plan.structuredBrief ? '<small>登録済みの作業内容を引き継ぎます。</small>' :
      [["goal","目的",100],["work","作業",160],["done","完了条件",100]].map(([key,label,max])=>
        `<label>${label}<input name="${key}" required maxlength="${max}"></label>`).join("")}
    <label>前回が未完了のとき<select name="overlap"><option value="parallel">並行して実行</option><option value="serial">前回の終了を待つ</option></select></label>
    ${available.length ? `<label>完了を待つタスク（任意・複数可）<select multiple size="3" name="deps">${options(available,flow.depends_on)}</select></label>` : ""}
    <fieldset class="plan-steps">
      <legend>子タスクの実行順（任意）</legend>
      <small>担当AIが引き受けると最初の子タスクを作ります。完了するたびに次の子タスクを作ります。</small>
      <ol></ol>
      <button type="button" data-add-step>＋ 子タスクを追加</button>
      <small data-step-count aria-live="polite"></small>
    </fieldset>
    <p role="alert"></p><button type="submit">保存する</button></form>`;
  const form = body.querySelector("form"), f = form.elements;
  f.title.value = plan?.title ?? "";
  if (plan) f.enabled.value = plan.enabled?"yes":"no";
  for (const key of ["goal","work","done"]) if (f[key]) f[key].value = plan?.structuredBrief?.[key] ?? "";
  f.overlap.value = flow.overlap;
  setupPlanSteps(form, flow.steps);
  f.frequency.value = rule.frequency;
  f.day.value = rule.iso_weekday ?? 1;
  f.frequency.onchange = () => {
    for (const [field,show] of [[f.day,f.frequency.value==="weekly"],[f.clock,f.frequency.value!=="hourly"],[f.minute,f.frequency.value==="hourly"]])
      field.disabled = field.parentElement.hidden = !show;
  };
  f.frequency.onchange();
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector("[type=submit]");
    if (button.disabled) return;
    const frequency = f.frequency.value;
    const [hour,minute] = f.clock.value.split(":").map(Number);
    const change = {
      ...(plan ? {schedule_id:plan.id,version:plan.version,enabled:f.enabled.value==="yes"} : {agentId:f.agentId.value}),
      title:f.title.value, project_id:f.project.value || null, time_zone:plan?.timeZone ?? "Asia/Tokyo",
      rule: frequency==="hourly" ? {frequency,minute:+f.minute.value} :
        {frequency,hour,minute,...(frequency==="weekly" && {iso_weekday:+f.day.value})},
      ...(f.goal && {brief:{goal:f.goal.value,work:f.work.value,done:f.done.value}}),
      workflow:{overlap:f.overlap.value,depends_on:Array.from(f.deps?.selectedOptions??[],o=>o.value),
        steps:Array.from(form.querySelectorAll("[name=step]"),field=>field.value.trim())},
    };
    button.disabled = true;
    try {
      const result = await liveBoard.api("schedules","POST",change);
      if (result.duplicate) throw new Error("同じ定期予定が登録済みです。");
      box.close();
      if (!await liveBoard.sync(true)) location.reload();
    } catch (error) {
      form.querySelector("p").textContent = error.message;
      button.disabled = false;
    }
  };
}

function setupPlanSteps(form, steps) {
  const list = form.querySelector(".plan-steps ol");
  const add = form.querySelector("[data-add-step]");
  function refreshSteps() {
    const rows = Array.from(list.children);
    add.disabled = rows.length >= 20;
    form.querySelector("[data-step-count]").textContent = `${rows.length} / 20件`;
    rows.forEach((row, i) => {
      const label = `子タスク ${i+1}`;
      row.querySelector("input").setAttribute("aria-label",label);
      for (const button of row.querySelectorAll("button")) {
        button.setAttribute("aria-label",label + "を" + button.title);
        button.disabled = (button.dataset.move === "up" && !i) ||
          (button.dataset.move === "down" && i === rows.length-1);
      }
    });
  }
  function appendStep(value) {
    const row = document.createElement("li");
    row.innerHTML = `<input name="step" required maxlength="160" placeholder="作業名">
      <button type="button" title="上へ" data-move="up">↑</button>
      <button type="button" title="下へ" data-move="down">↓</button>
      <button type="button" title="削除" data-move="remove">×</button>`;
    const field = row.querySelector("input");
    field.value = value;
    field.oninput = () => field.setCustomValidity(field.value.trim() ? "" : "作業名を入力してください");
    list.append(row);
    return field;
  }
  list.onclick = event => {
    const button = event.target.closest("button");
    if (!button) return;
    const row = button.closest("li");
    const action = button.dataset.move;
    let focus = row;
    if (action === "up") list.insertBefore(row, row.previousElementSibling);
    if (action === "down") list.insertBefore(row.nextElementSibling, row);
    if (action === "remove") {
      focus = row.nextElementSibling || row.previousElementSibling;
      row.remove();
    }
    refreshSteps();
    (focus?.querySelector("input") || add).focus();
  };
  add.onclick = () => {
    const input = appendStep("");
    refreshSteps();
    input.focus();
  };
  steps.forEach(appendStep);
  refreshSteps();
}
