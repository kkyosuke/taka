function planControls(data) {
  // Keep the date and heading in place during the first fetch and retries.
  const current = $("#new-plan");
  if (current) {
    current.disabled = !data;
    return;
  }
  const add = document.createElement("button");
  add.id = "new-plan";
  add.disabled = !data;
  add.title = "定期予定を追加";
  add.setAttribute("aria-label", add.title);
  add.innerHTML = actionIcons.add;
  add.className = "icon-button";
  add.onclick = () => editPlan();
  const title = $("#page-schedules > .title");
  title.append(add);
  const back = document.createElement("button");
  back.className = "plan-back icon-button";
  back.title = "定期タスク一覧に戻る";
  back.setAttribute("aria-label", back.title);
  back.innerHTML = actionIcons.back;
  back.onclick = goBack;
  title.prepend(back);
  title.querySelector("h1").id = "plan-heading";
  title.querySelector("h1").tabIndex = -1;
  $("#plans").addEventListener("click", event => {
    const id = event.target.closest("[data-edit-plan]")?.dataset.editPlan;
    if (id) editPlan(liveBoard.overview()?.schedules.find(p=>p.id===id));
  });
}

const OWNER_ASSIGNEE_VALUE = "__owner__";
const USER_ASSIGNEE_PREFIX = "__user__:";
const isHumanScheduleAssignee = (val) =>
  val === OWNER_ASSIGNEE_VALUE || String(val || "").startsWith(USER_ASSIGNEE_PREFIX);

function editPlan(plan, seedRule, { projectId, onSaved } = {}) {
  const data = liveBoard.overview();
  if (!data || plan?.canEdit === false) return;
  if (typeof document !== "undefined" && document.querySelector?.(".work-dialog[open] .plan-form")) return;
  const editableProjects = data.projects.filter((p) => p.canEditTasks !== false);
  const lockedShared = Boolean(plan?.sharedProject && plan.projectId);
  const projectList = lockedShared
    ? editableProjects.filter((p) => p.id === plan.projectId)
    : plan
      ? editableProjects.filter((p) => !p.shared)
      : editableProjects;
  const box = workDialog(plan ? "定期予定を編集" : "定期予定を追加");
  const body = box.querySelector(".work-body");
  const rule = plan?.rule ?? seedRule ?? {frequency:"daily",hour:9,minute:0};
  const flow = plan?.workflow ?? {overlap:"parallel",steps:[],depends_on:[]};
  const options = (items, selected) => items.map(item =>
    `<option value="${escapeHtml(item.id)}" ${selected.includes(item.id)?"selected":""}${item.disabled ? " disabled" : ""}>${escapeHtml(item.name)}</option>`).join("");
  const currentAssignee = plan
    ? plan.assignedToOwner
      ? !lockedShared && plan.assignedToMe
        ? OWNER_ASSIGNEE_VALUE
        : plan.assigneeUserId
          ? USER_ASSIGNEE_PREFIX + plan.assigneeUserId
          : lockedShared
            ? (liveBoard.projectOwnerId?.(plan.projectId)
                ? USER_ASSIGNEE_PREFIX + liveBoard.projectOwnerId(plan.projectId)
                : "")
            : OWNER_ASSIGNEE_VALUE
      : (plan.assigneeAgentId ?? plan.createdBy ?? "")
    : (data.agents[0]?.id ?? OWNER_ASSIGNEE_VALUE);
  const initialProjectId = plan?.projectId ?? projectId ?? "";
  const buildAssignees = (projId, preferredValue) => {
    const proj = editableProjects.find((p) => p.id === projId) ?? null;
    const boardAgents = liveBoard.availableAgents(proj?.id);
    const members = liveBoard.availableMembers?.(proj?.id) || [];
    const list = boardAgents.map((a) => ({ id: a.id, name: a.name }));
    if (!proj?.shared) {
      list.push({ id: OWNER_ASSIGNEE_VALUE, name: "自分" });
      for (const m of members) {
        if (!m.isSelf) list.push({ id: USER_ASSIGNEE_PREFIX + m.userId, name: m.name });
      }
    } else {
      for (const m of members) {
        list.push({
          id: USER_ASSIGNEE_PREFIX + m.userId,
          name: m.isSelf ? `自分（${m.name}）` : m.name,
        });
      }
    }
    const keepUnlistedHuman = Boolean(
      plan && plan.assignedToOwner && (proj?.id ?? null) === (plan.projectId ?? null) &&
      currentAssignee && !list.some((a) => a.id === currentAssignee),
    );
    if (keepUnlistedHuman) {
      list.unshift({
        id: "",
        name: `${plan.assigneeUserName || (plan.sharedProject ? "プロジェクト所有者" : "元メンバー")}（変更しない）`,
      });
    }
    const deletedCurrentAgent = Boolean(
      plan && !plan.assignedToOwner && currentAssignee &&
      (proj?.id ?? null) === (plan.projectId ?? null) &&
      !boardAgents.some((a) => a.id === currentAssignee),
    );
    if (deletedCurrentAgent) {
      list.unshift({ id: "", name: "担当 AI（削除済み）" });
    }
    const selected = list.some((a) => a.id === preferredValue)
      ? preferredValue
      : (list[0]?.id ?? "");
    return { proj, list, selected, allowBlank: keepUnlistedHuman || deletedCurrentAgent };
  };
  const buildAvailableDeps = (projId) => {
    const proj = editableProjects.find((p) => p.id === projId) ?? null;
    const list = data.tasks
      .filter((t) =>
        (proj?.shared ? t.projectId === proj.id : !t.sharedProject) &&
        !t.scheduleId && !t.parentId && !t.assignedToOwner && t.status !== "cancelled",
      )
      .map((t) => ({ id: t.id, name: "#" + t.number + " " + t.title }));
    if (plan && projId === (plan.projectId ?? "")) {
      for (const id of flow.depends_on) {
        if (!list.some((t) => t.id === id)) list.push({ id, name: "参照できないタスク（解除してください）" });
      }
    }
    return list;
  };
  const initialAssignees = buildAssignees(initialProjectId, currentAssignee);
  const initialAvailable = buildAvailableDeps(initialProjectId);
  const pad = n=>String(n).padStart(2,"0");
  body.innerHTML = `<form class="plan-form">
    <label>タイトル<input name="title" required maxlength="160"></label>
    ${plan ? '<label>実行状態<select name="enabled"><option value="yes">有効</option><option value="no">停止中</option></select></label>' : ""}
    <label>担当<select name="agentId" ${initialAssignees.allowBlank ? "" : "required"}>${options(initialAssignees.list, [initialAssignees.selected])}</select></label>
    <small class="plan-owner-hint" hidden>自分担当の定期タスクは予定時刻に Todo へ表示され、Todo またはタスク詳細から完了できます。</small>
    <label>プロジェクト<select name="project">${lockedShared ? "" : '<option value="">タグなし</option>'}${options(projectList,[initialProjectId])}</select></label>
    <div class="plan-time"><label>繰り返し<select name="frequency"><option value="hourly">毎時</option><option value="daily">毎日</option><option value="weekdays">平日・曜日指定</option><option value="weekly">毎週</option><option value="monthly">毎月</option></select></label>
    <label>曜日<select name="day">${[..."月火水木金土日"].map((d,i)=>`<option value="${i+1}">${d}曜</option>`).join("")}</select></label>
    <label>日にち<select name="monthDay">
      ${Array.from({length:31},(_,i)=>`<option value="${i+1}">${i+1}日</option>`).join("")}<option value="last">月末</option>
    </select></label>
    <label>時刻<input type="time" name="clock" required value="${pad(rule.hour??0)}:${pad(rule.minute)}"></label>
    <label>分<input name="minute" type="number" min="0" max="59" value="${rule.minute}" required></label></div>
    <fieldset class="plan-weekdays" hidden>
      <div class="plan-weekdays-head">
        <legend>実行する曜日</legend>
        <button type="button" class="plan-weekdays-preset" data-weekday-preset="workdays" aria-pressed="false">平日（月〜金）</button>
      </div>
      <div class="plan-weekday-checks" role="group" aria-label="実行する曜日">
        ${[..."月火水木金土日"].map((d,i)=>`<label class="plan-weekday-chip"><input type="checkbox" name="weekday" value="${i+1}" aria-label="${d}曜"><span aria-hidden="true">${d}</span></label>`).join("")}
      </div>
    </fieldset>
    <div class="plan-timing">
      <div class="plan-next" aria-live="polite" hidden></div>
      <small class="plan-month-hint" hidden>指定日がない月はスキップします。</small>
      <small>${escapeHtml(plan?.timeZone ?? "Asia/Tokyo")} ・ 変更は次回以降に適用</small>
    </div>
    ${plan && !plan.structuredBrief ? '<small>登録済みの作業内容を引き継ぎます。</small>' :
      [["goal","目的",100],["work","作業",160],["done","完了条件",100]].map(([key,label,max])=>
        `<label>${label}<input name="${key}" required maxlength="${max}"></label>`).join("")}
    <label>前回が未完了のとき<select name="overlap"><option value="parallel">並行して実行</option><option value="serial">前回の終了を待つ</option></select></label>
    <label class="plan-deps-field"${initialAvailable.length ? "" : " hidden"}>完了を待つタスク（任意・複数可）<select multiple size="3" name="deps">${options(initialAvailable,flow.depends_on)}</select></label>
    <div class="plan-dependencies" hidden></div>
    <fieldset class="plan-steps">
      <legend>子タスクの実行順（任意）</legend>
      <small>担当AIと開始タイミングを指定。上から順に実行し、「＋ 並列を追加」で同ステージの並列分岐（すべて完了で次へ）を設定できます（時刻省略時は 00:00）。</small>
      <ol></ol>
      <button type="button" data-add-step class="icon-button" aria-label="＋ 子タスクを追加" title="子タスクを追加">${actionIcons.add}</button>
      <small data-step-count aria-live="polite"></small>
    </fieldset>
    <p role="alert"></p><button type="submit">保存する</button></form>`;
  const form = body.querySelector("form"), f = form.elements;
  f.title.value = plan?.title ?? "";
  if (plan) f.enabled.value = plan.enabled?"yes":"no";
  for (const key of ["goal","work","done"]) if (f[key]) f[key].value = plan?.structuredBrief?.[key] ?? "";
  f.overlap.value = flow.overlap;
  setupPlanSteps(form, flow, () => liveBoard.availableAgents(f.project.value).filter(a => !a.proxyProjectId), options, pad);
  const stepsBox = form.querySelector(".plan-steps");
  const ownerHint = form.querySelector(".plan-owner-hint");
  function syncAssigneeMode() {
    const val = f.agentId.value;
    const keepHuman = Boolean(plan?.assignedToOwner && !val);
    const isHuman = isHumanScheduleAssignee(val) || keepHuman;
    const isSelf = val === OWNER_ASSIGNEE_VALUE || val === USER_ASSIGNEE_PREFIX + liveBoard.currentUserId?.();
    ownerHint.hidden = !isHuman;
    ownerHint.textContent = isSelf
      ? "自分担当の定期タスクは予定時刻に Todo へ表示され、Todo またはタスク詳細から完了できます。"
      : "人担当の定期タスクは予定時刻に担当メンバーの Todo へ表示され、本人が完了できます。";
    stepsBox.hidden = isHuman;
    for (const input of form.querySelectorAll("[name=step], [name=stepDay]")) input.disabled = isHuman;
    for (const lane of form.querySelectorAll(".plan-steps .step-lane")) {
      const day = lane.querySelector("[name=stepDay]");
      const clock = lane.querySelector("[name=stepClock]");
      if (clock) {
        const hasDay = Boolean(day?.value);
        clock.hidden = !hasDay;
        clock.disabled = isHuman || !hasDay;
      }
    }
    const alert = form.querySelector("p[role=alert]");
    if (isHuman && alert?.textContent.startsWith("子タスク")) alert.textContent = "";
  }
  f.agentId.addEventListener("change", syncAssigneeMode);
  syncAssigneeMode();
  f.frequency.value = rule.frequency;
  f.day.value = rule.iso_weekday ?? 1;
  f.monthDay.value = rule.day_of_month ?? 1;
  const weekdaysBox = form.querySelector(".plan-weekdays");
  const weekdayInputs = [...weekdaysBox.querySelectorAll('input[name="weekday"]')];
  const workdaysButton = weekdaysBox.querySelector('[data-weekday-preset="workdays"]');
  const initialWeekdays = rule.frequency === "weekdays" ? (rule.iso_weekdays ?? [1,2,3,4,5]) : [1,2,3,4,5];
  for (const input of weekdayInputs) input.checked = initialWeekdays.includes(+input.value);
  const selectedWeekdays = () => weekdayInputs.filter(input => input.checked).map(input => +input.value);
  const syncWeekdayPreset = () => {
    const days = selectedWeekdays();
    const isWorkdays = days.length === 5 && days.every((d, i) => d === i + 1);
    workdaysButton.setAttribute("aria-pressed", String(isWorkdays));
  };
  syncWeekdayPreset();
  f.frequency.onchange = () => {
    for (const [field,show] of [[f.day,f.frequency.value==="weekly"],[f.monthDay,f.frequency.value==="monthly"],[f.clock,f.frequency.value!=="hourly"],[f.minute,f.frequency.value==="hourly"]])
      field.disabled = field.parentElement.hidden = !show;
    weekdaysBox.disabled = weekdaysBox.hidden = f.frequency.value !== "weekdays";
    showMonthHint();
  };
  f.frequency.onchange();
  function showMonthHint() {
    form.querySelector(".plan-month-hint").hidden = !(f.frequency.value === "monthly" && +f.monthDay.value > 28);
  }
  f.monthDay.addEventListener("change", showMonthHint);
  mountBoardChoices(form, data.projects);
  const depsField = form.querySelector(".plan-deps-field");
  const selectedDepsBox = form.querySelector(".plan-dependencies");
  const showDependencies = () => {
    const names = Array.from(f.deps.selectedOptions,o=>o.text);
    selectedDepsBox.hidden = !names.length;
    selectedDepsBox.replaceChildren(...names.slice(0,2).map(name => {
      const tag = document.createElement("span");
      tag.textContent = names.length === 1 ? name : name.split(" ")[0];
      tag.title = name;
      return tag;
    }));
    if (names.length > 2) selectedDepsBox.append("ほか" + (names.length - 2) + "件");
  };
  f.deps.addEventListener("change",showDependencies);
  showDependencies();
  f.project.addEventListener("change", () => {
    const nextAssignees = buildAssignees(f.project.value, f.agentId.value);
    f.agentId.required = !nextAssignees.allowBlank;
    f.agentId.replaceChildren(
      ...nextAssignees.list.map((a) => new Option(a.name, a.id, false, a.id === nextAssignees.selected)),
    );
    f.agentId.value = nextAssignees.selected;
    f.agentId.refreshChoice?.();
    f.agentId.syncChoice?.();
    syncAssigneeMode();
    const prevDeps = new Set(Array.from(f.deps.selectedOptions, (o) => o.value));
    const nextDeps = buildAvailableDeps(f.project.value);
    f.deps.replaceChildren(
      ...nextDeps.map((t) => new Option(t.name, t.id, false, prevDeps.has(t.id))),
    );
    depsField.hidden = !nextDeps.length;
    f.deps.refreshChoice?.();
    showDependencies();
  });
  const button = form.querySelector("[type=submit]");
  const snapshot = () => JSON.stringify([...new FormData(form)]);
  const initial = snapshot();
  function requestClose() {
    if (button.disabled || box.querySelector(".draft-discard[open]")) return;
    if (snapshot() === initial) return box.close();
    confirmDraftDiscard(box,"変更を破棄しますか？",()=>box.close());
  }
  box.querySelector("header button").onclick = requestClose;
  box.addEventListener("cancel",event=>{
    if (event.defaultPrevented) return; // the step drag handled Escape
    event.preventDefault();
    requestClose();
  });

  const zone = plan?.timeZone ?? "Asia/Tokyo";
  function timing() {
    const frequency = f.frequency.value;
    const [hour,minute] = f.clock.value.split(":").map(Number);
    const rule = frequency==="hourly" ? {frequency,minute:+f.minute.value} :
      {frequency,hour,minute,...(frequency==="weekly" && {iso_weekday:+f.day.value}),
        ...(frequency==="weekdays" && {iso_weekdays:selectedWeekdays()}),
        ...(frequency==="monthly" && {day_of_month:f.monthDay.value==="last" ? "last" : +f.monthDay.value})};
    return {rule, time_zone:zone, ...(plan && {schedule_id:plan.id,version:plan.version})};
  }
  const next = form.querySelector(".plan-next");
  const date = new Intl.DateTimeFormat("ja-JP",{timeZone:zone,month:"long",day:"numeric",weekday:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  let timer, revision = 0;
  function preview() {
    clearTimeout(timer);
    const ticket = ++revision;
    next.hidden = true;
    if (f.enabled?.value === "no" || !(f.frequency.value === "hourly" ? f.minute : f.clock).validity.valid) return;
    if (f.frequency.value === "weekdays" && !selectedWeekdays().length) {
      next.hidden = false;
      next.textContent = "曜日を1つ以上選んでください";
      return;
    }
    const draft = timing();
    next.hidden = false;
    next.textContent = "次回を確認中…";
    timer = setTimeout(async () => {
      try {
        const {nextRunAt,skippedMonth} = await liveBoard.api("schedules/preview","POST",draft);
        if (ticket !== revision || !box.open) return;
        next.textContent = nextRunAt ? "次回 " + date.format(new Date(nextRunAt)) +
          (skippedMonth ? " ・ " + skippedMonth + "月はスキップ" : "") : "次回未定";
      } catch {
        if (ticket === revision && box.open) next.textContent = "次回の日時を確認できませんでした";
      }
    },220);
  }
  const syncLiveStepStartValidation = () => {
    const alert = form.querySelector("p[role=alert]");
    if (!alert) return;
    if (stepsBox.hidden) {
      if (alert.textContent.startsWith("子タスク")) alert.textContent = "";
      return;
    }
    const validTiming = (f.frequency.value === "hourly" ? f.minute : f.clock).validity.valid;
    if (!validTiming) return;
    const stageRows = Array.from(form.querySelectorAll(".plan-steps > ol > li"));
    const check = collectWorkflowStages(stageRows, timing().rule);
    if (check.error) alert.textContent = check.error;
    else if (alert.textContent.startsWith("子タスク")) alert.textContent = "";
  };
  for (const input of [f.clock,f.minute]) input.addEventListener("input", () => { syncLiveStepStartValidation(); preview(); });
  for (const select of [f.frequency,f.day,f.monthDay,f.enabled]) select?.addEventListener("change", () => { syncLiveStepStartValidation(); preview(); });
  form.addEventListener("taka-step-timing-change", syncLiveStepStartValidation);
  weekdaysBox.addEventListener("change", () => {
    syncWeekdayPreset();
    if (selectedWeekdays().length && form.querySelector("p[role=alert]").textContent === "曜日を1つ以上選んでください。")
      form.querySelector("p[role=alert]").textContent = "";
    preview();
  });
  workdaysButton.onclick = () => {
    for (const input of weekdayInputs) input.checked = +input.value <= 5;
    syncWeekdayPreset();
    if (form.querySelector("p[role=alert]").textContent === "曜日を1つ以上選んでください。")
      form.querySelector("p[role=alert]").textContent = "";
    preview();
  };
  box.addEventListener("close",()=>clearTimeout(timer));
  preview();
  form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    if (f.frequency.value === "weekdays" && !selectedWeekdays().length) {
      form.querySelector("p[role=alert]").textContent = "曜日を1つ以上選んでください。";
      weekdayInputs[0].focus();
      return;
    }
    const selectedProj = editableProjects.find((p) => p.id === f.project.value) ?? null;
    const keepUnlistedHuman = Boolean(plan?.assignedToOwner && !f.agentId.value);
    if (selectedProj?.shared && !f.agentId.value && !keepUnlistedHuman) {
      form.querySelector("p[role=alert]").textContent = "有効な担当を選択してください。";
      return;
    }
    form.querySelector("p[role=alert]").textContent = "";
    const val = f.agentId.value;
    const isOwner = val === OWNER_ASSIGNEE_VALUE;
    const isMember = val.startsWith(USER_ASSIGNEE_PREFIX);
    const assigneeFields = isOwner
      ? { assignee: "owner", assigneeUserId: null }
      : isMember
        ? { assignee: "owner", assigneeUserId: val.slice(USER_ASSIGNEE_PREFIX.length) }
        : val
          ? { agentId: val }
          : {};
    const human = isOwner || isMember || keepUnlistedHuman;
    const stageRows = human ? [] : Array.from(form.querySelectorAll(".plan-steps > ol > li"));
    const draft = timing();
    let collected = { error: null, focusEl: null, hasParallel: false, workflow: { steps: [] } };
    if (!human) {
      collected = collectWorkflowStages(stageRows, draft.rule);
      if (collected.error) {
        form.querySelector("p[role=alert]").textContent = collected.error;
        collected.focusEl?.focus();
        return;
      }
    }
    const workflowPayload = {
      overlap: f.overlap.value,
      depends_on: Array.from(f.deps?.selectedOptions ?? [], (o) => o.value),
      ...(human ? { steps: [] } : collected.workflow),
    };
    const change = {
      ...draft,
      ...(plan ? { enabled: f.enabled.value === "yes" } : {}),
      ...assigneeFields,
      title:f.title.value, project_id:f.project.value || null,
      ...(f.goal && {brief:{goal:f.goal.value,work:f.work.value,done:f.done.value}}),
      workflow: workflowPayload,
    };
    button.disabled = true;
    try {
      const result = await liveBoard.api("schedules","POST",change);
      if (result.duplicate) throw new Error("同じ定期予定が登録済みです。");
      box.close();
      await liveBoard.syncAfterSave();
      window.takaScheduleCalendar?.refresh?.();
      onSaved?.();
    } catch (error) {
      form.querySelector("p[role=alert]").textContent = error.message;
      button.disabled = false;
    }
  };
}

function stepSelectOptions(items, selected) {
  return items.map(item =>
    `<option value="${escapeHtml(item.id)}" ${selected.includes(item.id) ? "selected" : ""}${item.disabled ? " disabled" : ""}>${escapeHtml(item.name)}</option>`).join("");
}

function collectAndValidateStepStarts(stepRows, scheduleRule) {
  const stepStarts = [];
  for (let i = 0; i < stepRows.length; i++) {
    const dayEl = stepRows[i].querySelector("[name=stepDay]");
    const clockEl = stepRows[i].querySelector("[name=stepClock]");
    const dayVal = dayEl?.value ?? "";
    if (dayVal === "") {
      stepStarts.push(null);
      continue;
    }
    if (clockEl?.validity.badInput) {
      return {
        error: `子タスク ${i + 1} の開始時刻を正しく入力してください。`,
        focusEl: clockEl,
        stepStarts,
      };
    }
    const day_offset = Number(dayVal);
    if (clockEl?.value) {
      const [h, m] = clockEl.value.split(":").map(Number);
      stepStarts.push({ day_offset, hour: h, minute: m });
    } else {
      stepStarts.push({ day_offset });
    }
  }
  const ssotValidate = window.takaScheduleValidation?.validateStepStarts;
  if (typeof ssotValidate === "function") {
    const message = ssotValidate(stepStarts, scheduleRule);
    if (message) {
      const match = /^子タスク (\d+)/.exec(message);
      const idx = match ? Math.max(0, Number(match[1]) - 1) : 0;
      const targetRow = stepRows[idx];
      const clockEl = targetRow?.querySelector("[name=stepClock]");
      const focusEl = (clockEl && !clockEl.hidden)
        ? clockEl
        : targetRow?.querySelector('[name="stepDay"] + .taka-select [role="combobox"]');
      return { error: message, focusEl, stepStarts };
    }
    return { error: null, focusEl: null, stepStarts };
  }
  const minParent = scheduleRule
    ? (scheduleRule.frequency === "hourly"
        ? 23 * 60 + scheduleRule.minute
        : scheduleRule.hour * 60 + scheduleRule.minute)
    : null;
  let prevIndex = null;
  let prevMinutes = -1;
  for (let i = 0; i < stepStarts.length; i++) {
    const entry = stepStarts[i];
    if (!entry) continue;
    const curMinutes = entry.day_offset * 1440 + (entry.hour ?? 0) * 60 + (entry.minute ?? 0);
    const clockEl = stepRows[i]?.querySelector("[name=stepClock]");
    const focusEl = (clockEl && !clockEl.hidden)
      ? clockEl
      : stepRows[i]?.querySelector('[name="stepDay"] + .taka-select [role="combobox"]');
    if (minParent !== null && curMinutes < minParent) {
      return {
        error: scheduleRule.frequency === "hourly"
          ? `子タスク ${i + 1} の開始時刻は毎時予定の当日最終回以降（翌日以降など）を指定してください。`
          : `子タスク ${i + 1} の開始時刻は親の予定時刻以降を指定してください。`,
        focusEl,
        stepStarts,
      };
    }
    if (prevIndex !== null && curMinutes < prevMinutes) {
      return {
        error: `子タスク ${i + 1} の開始時刻は子タスク ${prevIndex + 1} 以降を指定してください。`,
        focusEl,
        stepStarts,
      };
    }
    prevIndex = i;
    prevMinutes = curMinutes;
  }
  return { error: null, focusEl: null, stepStarts };
}

function fallbackNormalizeStages(flow) {
  if (!flow) return [];
  if (typeof window !== "undefined" && typeof window.takaScheduleValidation?.normalizeWorkflowStages === "function") {
    return window.takaScheduleValidation.normalizeWorkflowStages(flow);
  }
  if (Array.isArray(flow.stages) && flow.stages.length) {
    return flow.stages.map((s) => ({
      lanes: (s.lanes || []).map((l) => ({
        title: l.title || "",
        ...(l.agent_id ? { agent_id: l.agent_id } : {}),
        ...(l.start ? { start: l.start } : {}),
      })),
      merge: "all",
    }));
  }
  if (Array.isArray(flow.steps) && flow.steps.length) {
    return flow.steps.map((title, i) => ({
      lanes: [
        {
          title,
          ...(flow.step_agent_ids?.[i] ? { agent_id: flow.step_agent_ids[i] } : {}),
          ...(flow.step_starts?.[i] ? { start: flow.step_starts[i] } : {}),
        },
      ],
      merge: "all",
    }));
  }
  return [];
}

function collectWorkflowStages(stageRows, scheduleRule) {
  const stages = [];
  const laneEls = [];
  for (const row of stageRows) {
    const rawLanes = Array.from(row.querySelectorAll(".step-lane"));
    const lanes = rawLanes.length ? rawLanes : [row];
    const stageLanes = [];
    for (const laneEl of lanes) {
      const idx = laneEls.length;
      laneEls.push(laneEl);
      const title = laneEl.querySelector("[name=step]")?.value.trim() ?? "";
      const agentId = laneEl.querySelector("[name=stepAgent]")?.value || null;
      const dayEl = laneEl.querySelector("[name=stepDay]");
      const clockEl = laneEl.querySelector("[name=stepClock]");
      const dayVal = dayEl?.value ?? "";
      let start = null;
      if (dayVal !== "") {
        if (clockEl?.validity.badInput) {
          return {
            error: `子タスク ${idx + 1} の開始時刻を正しく入力してください。`,
            focusEl: clockEl,
            hasParallel: false,
            totalLanes: laneEls.length,
            workflow: null,
          };
        }
        const day_offset = Number(dayVal);
        if (clockEl?.value) {
          const [h, m] = clockEl.value.split(":").map(Number);
          start = { day_offset, hour: h, minute: m };
        } else {
          start = { day_offset };
        }
      }
      stageLanes.push({
        title,
        ...(agentId ? { agent_id: agentId } : {}),
        ...(start ? { start } : {}),
      });
    }
    if (stageLanes.length) stages.push({ lanes: stageLanes, merge: "all" });
  }
  const hasParallel = stages.some((s) => s.lanes.length > 1);
  if (!hasParallel) {
    const validated = collectAndValidateStepStarts(laneEls, scheduleRule);
    if (validated.error) {
      return {
        error: validated.error,
        focusEl: validated.focusEl,
        hasParallel: false,
        totalLanes: laneEls.length,
        workflow: null,
      };
    }
    const steps = stages.map((s) => s.lanes[0].title);
    const targets = stages.map((s) => s.lanes[0].agent_id ?? null);
    return {
      error: null,
      focusEl: null,
      hasParallel: false,
      totalLanes: laneEls.length,
      workflow: {
        steps,
        ...(targets.some(Boolean) ? { step_agent_ids: targets } : {}),
        ...(validated.stepStarts.some(Boolean) ? { step_starts: validated.stepStarts } : {}),
      },
    };
  }
  const ssotValidateStages = window.takaScheduleValidation?.validateStageStarts;
  let stageError = null;
  if (typeof ssotValidateStages === "function") {
    stageError = ssotValidateStages(stages, scheduleRule);
  } else {
    const minParent = scheduleRule
      ? (scheduleRule.frequency === "hourly"
          ? 23 * 60 + scheduleRule.minute
          : (scheduleRule.hour ?? 0) * 60 + scheduleRule.minute)
      : null;
    let prevStageIndex = null;
    let prevStageMax = -1;
    let flatIndex = 0;
    for (let s = 0; s < stages.length && !stageError; s++) {
      let stageMax = -1;
      for (const lane of stages[s].lanes) {
        const curIndex = flatIndex++;
        if (!lane.start) continue;
        const cur = lane.start.day_offset * 1440 + (lane.start.hour ?? 0) * 60 + (lane.start.minute ?? 0);
        if (minParent !== null && cur < minParent) {
          stageError = scheduleRule.frequency === "hourly"
            ? `子タスク ${curIndex + 1} の開始時刻は毎時予定の当日最終回以降（翌日以降など）を指定してください。`
            : `子タスク ${curIndex + 1} の開始時刻は親の予定時刻以降を指定してください。`;
          break;
        }
        if (prevStageIndex !== null && cur < prevStageMax) {
          stageError = `子タスク ${curIndex + 1}（ステージ ${s + 1}）の開始時刻は前ステージ（ステージ ${prevStageIndex + 1}）以降を指定してください。`;
          break;
        }
        if (cur > stageMax) stageMax = cur;
      }
      if (stageMax >= 0) {
        prevStageIndex = s;
        prevStageMax = stageMax;
      }
    }
  }
  if (stageError) {
    const match = /^子タスク (\d+)/.exec(stageError);
    const idx = match ? Math.max(0, Number(match[1]) - 1) : 0;
    const targetLane = laneEls[idx];
    const clockEl = targetLane?.querySelector("[name=stepClock]");
    const focusEl = (clockEl && !clockEl.hidden)
      ? clockEl
      : targetLane?.querySelector('[name="stepDay"] + .taka-select [role="combobox"]');
    return {
      error: stageError,
      focusEl,
      hasParallel: true,
      totalLanes: laneEls.length,
      workflow: null,
    };
  }
  return {
    error: null,
    focusEl: null,
    hasParallel: true,
    totalLanes: laneEls.length,
    workflow: {
      steps: [],
      stages,
    },
  };
}

function setupPlanSteps(
  form,
  flow,
  availableAgents,
  options = stepSelectOptions,
  pad = (n) => String(n).padStart(2, "0"),
) {
  const list = form.querySelector(".plan-steps ol");
  const add = form.querySelector("[data-add-step]");
  const dialog = form.closest("dialog");
  const count = form.querySelector("[data-step-count]");
  let drag = null;

  const getScrollTop = () => (dialog ? dialog.scrollTop : window.scrollY);
  const setScrollTop = (value) => {
    if (dialog) dialog.scrollTop = value;
    else window.scrollTo(0, value);
  };
  const getScrollBounds = () =>
    dialog ? dialog.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };

  const maxStepDayOffset = window.takaScheduleValidation?.MAX_STEP_DAY_OFFSET ?? 30;
  const maxTotalSteps = window.takaScheduleValidation?.MAX_WORKFLOW_STEPS ?? 20;
  const dayChoices = [
    { id: "", name: "前工程の後すぐ" },
    { id: "0", name: "当日" },
    { id: "1", name: "翌日 (+1日)" },
    ...Array.from({ length: Math.max(0, maxStepDayOffset - 1) }, (_, idx) => {
      const day = idx + 2;
      return { id: String(day), name: `${day}日後 (+${day}日)` };
    }),
  ];

  function allLaneEls() {
    return Array.from(list.querySelectorAll(".step-lane"));
  }

  function refreshSteps() {
    const rows = Array.from(list.children);
    const totalLanes = allLaneEls().length;
    const atLimit = totalLanes >= maxTotalSteps;
    add.disabled = atLimit;
    count.textContent = `${totalLanes} / ${maxTotalSteps}件`;
    rows.forEach((row, i) => {
      const lanes = Array.from(row.querySelectorAll(".step-lane"));
      const isParallel = lanes.length > 1;
      row.classList.toggle("is-parallel-stage", isParallel);
      row.dataset.laneCount = String(lanes.length);
      const stageMeta = row.querySelector(".step-stage-meta");
      if (stageMeta) stageMeta.hidden = !isParallel;
      const stageRemove = row.querySelector(":scope > [data-remove]");
      if (stageRemove) {
        stageRemove.hidden = isParallel;
        stageRemove.setAttribute("aria-label", `子タスク ${i + 1}を削除`);
      }
      const addParallelBtn = row.querySelector("[data-add-parallel]");
      if (addParallelBtn) {
        addParallelBtn.disabled = atLimit;
        addParallelBtn.setAttribute(
          "aria-label",
          isParallel ? `ステージ ${i + 1} に並列工程を追加` : `子タスク ${i + 1} に並列工程を追加`,
        );
      }
      const handle = row.querySelector(".step-handle");
      handle.disabled = rows.length < 2;
      handle.setAttribute(
        "aria-label",
        isParallel ? `ステージ ${i + 1}を並べ替え` : `子タスク ${i + 1}を並べ替え`,
      );
      lanes.forEach((laneEl, laneIdx) => {
        const label = isParallel ? `子タスク ${i + 1}-${laneIdx + 1}` : `子タスク ${i + 1}`;
        laneEl.querySelector('[name="step"]').setAttribute("aria-label", label);
        laneEl.querySelector('[name="stepAgent"] + .taka-select [role="combobox"]')?.setAttribute("aria-label", label + "の担当");
        laneEl.querySelector('[name="stepDay"] + .taka-select [role="combobox"]')?.setAttribute("aria-label", label + "の開始日");
        laneEl.querySelector('[name="stepClock"]')?.setAttribute("aria-label", label + "の開始時刻");
        const laneRemove = laneEl.querySelector("[data-remove-lane]");
        if (laneRemove) {
          laneRemove.hidden = !isParallel;
          laneRemove.setAttribute("aria-label", label + "を削除");
        }
      });
    });
  }

  function agentOptions(target) {
    const agents = availableAgents();
    const choices = [{id:"", name:"親タスクの担当を継承"}, ...agents];
    if (target && !agents.some(a => a.id === target))
      choices.push({id:target, name:"削除済みのAI（変更してください）"});
    return options(choices, [target]);
  }
  function syncDeletedStepAgentWarning(row) {
    const field = row.querySelector("[name=stepAgent]");
    const warn = row.querySelector(".step-agent-warning");
    if (!field || !warn) return;
    const isDeleted = Boolean(field.value && !availableAgents().some(a => a.id === field.value));
    row.toggleAttribute("data-deleted-step-agent", isDeleted);
    const stageRow = row.closest("li");
    if (stageRow) {
      const anyDeleted = Array.from(stageRow.querySelectorAll(".step-lane")).some((el) =>
        el.hasAttribute("data-deleted-step-agent"),
      );
      stageRow.toggleAttribute("data-deleted-step-agent", anyDeleted);
    }
    warn.hidden = !isDeleted;
  }
  const projectField = form.elements.project || form.elements.projectId;
  projectField?.addEventListener("change", () => {
    for (const laneEl of list.querySelectorAll(".step-lane")) {
      const field = laneEl.querySelector("[name=stepAgent]");
      if (!field) continue;
      field.innerHTML = agentOptions(field.value);
      field.refreshChoice?.();
      field.syncChoice?.();
      syncDeletedStepAgentWarning(laneEl);
    }
  });
  const notifyStepTimingChange = () => {
    form.dispatchEvent(new CustomEvent("taka-step-timing-change"));
  };

  function createLaneElement(stageRow, value = "", target = "", start = null) {
    const laneEl = document.createElement("div");
    laneEl.className = "step-lane";
    const dayVal = start && Number.isInteger(start.day_offset) ? String(start.day_offset) : "";
    const clockVal = start && start.hour !== undefined && start.minute !== undefined
      ? `${pad(start.hour)}:${pad(start.minute)}`
      : "";
    laneEl.innerHTML = `<div class="step-fields">
        <input name="step" required maxlength="160" placeholder="作業名">
        <select name="stepAgent" aria-label="担当">${agentOptions(target)}</select>
        <small class="step-agent-warning" hidden>削除済みのAIです（担当を変更してください）</small>
        <div class="step-start">
          <select name="stepDay" aria-label="開始日">${options(dayChoices, [dayVal])}</select>
          <input type="time" name="stepClock" aria-label="開始時刻" value="${clockVal}" ${dayVal ? "" : "hidden disabled"}>
        </div>
      </div>
      <button type="button" data-remove-lane class="step-lane-remove" title="この並列工程を削除" hidden>×</button>`;
    const field = laneEl.querySelector('[name="step"]');
    field.value = value;
    field.oninput = () => field.setCustomValidity(field.value.trim() ? "" : "作業名を入力してください");
    const agentSelect = laneEl.querySelector('[name="stepAgent"]');
    agentSelect.addEventListener("change", () => syncDeletedStepAgentWarning(laneEl));
    const daySelect = laneEl.querySelector('[name="stepDay"]');
    const clockInput = laneEl.querySelector('[name="stepClock"]');
    daySelect.addEventListener("change", () => {
      const hasDay = daySelect.value !== "";
      clockInput.hidden = !hasDay;
      clockInput.disabled = daySelect.disabled || !hasDay;
      if (!hasDay) clockInput.value = "";
      notifyStepTimingChange();
    });
    clockInput.addEventListener("input", notifyStepTimingChange);
    laneEl.querySelector("[data-remove-lane]").onclick = () => {
      if (drag) return;
      const lanesContainer = stageRow.querySelector(".step-lanes");
      const focusTarget = laneEl.nextElementSibling || laneEl.previousElementSibling;
      laneEl.remove();
      if (!lanesContainer.children.length) {
        const nextRow = stageRow.nextElementSibling || stageRow.previousElementSibling;
        stageRow.remove();
        refreshSteps();
        notifyStepTimingChange();
        (nextRow?.querySelector('[name="step"]') || add).focus();
        return;
      }
      refreshSteps();
      notifyStepTimingChange();
      (focusTarget?.querySelector('[name="step"]') || add).focus();
    };
    return { laneEl, field };
  }

  function appendStage(lanes = [{ title: "", agent_id: "", start: null }]) {
    const row = document.createElement("li");
    row.className = "step-stage";
    row.innerHTML = `<button type="button" class="step-handle" title="ドラッグまたは上下キーで並べ替え" aria-keyshortcuts="ArrowUp ArrowDown">
        <svg width="20" height="24" fill="currentColor" aria-hidden="true">
          <circle cx="6" cy="5" r="2"/><circle cx="14" cy="5" r="2"/>
          <circle cx="6" cy="12" r="2"/><circle cx="14" cy="12" r="2"/>
          <circle cx="6" cy="19" r="2"/><circle cx="14" cy="19" r="2"/>
        </svg>
      </button>
      <div class="step-stage-body">
        <div class="step-stage-meta" hidden>
          <span class="step-parallel-badge">並列実行 · すべて完了で次へ</span>
        </div>
        <div class="step-lanes"></div>
        <div class="step-stage-actions">
          <button type="button" data-add-parallel class="step-parallel-add">＋ 並列を追加</button>
        </div>
      </div>
      <button type="button" data-remove title="削除">×</button>`;
    const lanesBox = row.querySelector(".step-lanes");
    let firstField = null;
    for (const lane of lanes) {
      const { laneEl, field } = createLaneElement(row, lane.title ?? "", lane.agent_id ?? "", lane.start ?? null);
      if (!firstField) firstField = field;
      lanesBox.append(laneEl);
    }
    row.querySelector("[data-add-parallel]").onclick = () => {
      if (drag || allLaneEls().length >= maxTotalSteps) return;
      const { laneEl, field } = createLaneElement(row, "", "", null);
      lanesBox.append(laneEl);
      mountBoardChoices(laneEl);
      syncDeletedStepAgentWarning(laneEl);
      refreshSteps();
      notifyStepTimingChange();
      field.focus();
    };
    row.querySelector(":scope > [data-remove]").onclick = () => {
      if (drag) return;
      const focus = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      refreshSteps();
      notifyStepTimingChange();
      (focus?.querySelector('[name="step"]') || add).focus();
    };
    list.append(row);
    mountBoardChoices(row);
    for (const laneEl of row.querySelectorAll(".step-lane")) syncDeletedStepAgentWarning(laneEl);
    return firstField;
  }

  function move(row, from, to) {
    if (to === from || to < 0 || to >= list.children.length) return;
    const target = list.children[to];
    list.insertBefore(row, from < to ? target.nextSibling : target);
    refreshSteps();
    notifyStepTimingChange();
    row.querySelector(".step-handle").focus({preventScroll:true});
    row.scrollIntoView({block:"nearest"});
    count.textContent += ` ・ ${to + 1}番目へ移動`;
  }

  // Keep the DOM order unchanged until drop. Pointer cancellation leaves the form intact.
  // Use measured per-row geometry so variable-height steps (with/without stepClock or parallel lanes) reorder accurately.
  function preview() {
    const {rows, row, from, y, start, scroll, heights, tops, height} = drag;
    const dy = y - start + getScrollTop() - scroll;
    const minOffset = tops[0] - tops[from];
    const lastIdx = rows.length - 1;
    const maxOffset = (tops[lastIdx] + heights[lastIdx] - height) - tops[from];
    const clampedDy = Math.max(minOffset, Math.min(dy, maxOffset));
    const leadingEdge = clampedDy < 0 ? tops[from] + clampedDy : tops[from] + height + clampedDy;
    let to = from;
    if (clampedDy < 0) {
      for (let i = from - 1; i >= 0; i--) {
        if (leadingEdge < tops[i] + heights[i] / 2) to = i;
      }
    } else if (clampedDy > 0) {
      for (let i = from + 1; i < rows.length; i++) {
        if (leadingEdge > tops[i] + heights[i] / 2) to = i;
      }
    }
    drag.to = to;
    rows.forEach((item, i) => {
      const offset = item === row ? clampedDy
        : i > from && i <= to ? -height : i < from && i >= to ? height : 0;
      item.style.transform = `translateY(${offset}px)`;
    });
  }

  function scrollAtEdge() {
    drag.frame = 0;
    const bounds = getScrollBounds();
    const direction = drag.y < bounds.top + 48 ? -1 : drag.y > bounds.bottom - 48 ? 1 : 0;
    const previous = getScrollTop();
    if (direction && drag.to + direction >= 0 && drag.to + direction < drag.rows.length)
      setScrollTop(previous + direction * 7);
    if (previous !== getScrollTop()) {
      preview();
      drag.frame = requestAnimationFrame(scrollAtEdge);
    }
  }

  function finish(commit) {
    if (!drag) return;
    const {row,rows,from,to,frame} = drag;
    drag = null;
    cancelAnimationFrame(frame);
    row.classList.remove("step-dragging");
    for (const item of rows) item.style.removeProperty("transform");
    if (commit) move(row,from,to);
  }

  list.onpointerdown = event => {
    const handle = event.target.closest(".step-handle");
    if (!handle || handle.disabled || event.button !== 0 || !event.isPrimary || drag) return;
    const row = handle.closest("li");
    const rows = Array.from(list.children);
    const from = rows.indexOf(row);
    const rects = rows.map(item => item.getBoundingClientRect());
    const heights = rects.map(rect => Math.max(1, rect.height));
    const tops = rects.map(rect => rect.top);
    handle.setPointerCapture(event.pointerId);
    drag = {row, rows, from, to:from, id:event.pointerId, start:event.clientY, y:event.clientY,
      scroll:getScrollTop(), height:heights[from], heights, tops, frame:0};
    row.classList.add("step-dragging");
  };
  list.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    drag.y = event.clientY;
    preview();
    if (!drag.frame) drag.frame = requestAnimationFrame(scrollAtEdge);
  };
  list.onpointerup = event => {
    if (drag?.id !== event.pointerId) return;
    drag.y = event.clientY;
    preview();
    finish(true);
  };
  list.onpointercancel = list.onlostpointercapture = event => {
    if (drag?.id === event.pointerId) finish(false);
  };
  dialog?.addEventListener("close", () => finish(false));
  dialog?.addEventListener("cancel", event => {
    if (!drag) return;
    event.preventDefault();
    finish(false);
  });
  list.onkeydown = event => {
    if (!event.target.matches(".step-handle") || !["ArrowUp","ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    if (drag) return;
    const row = event.target.closest("li");
    const index = Array.from(list.children).indexOf(row);
    move(row, index, index + (event.key === "ArrowUp" ? -1 : 1));
  };
  add.onclick = () => {
    if (drag || allLaneEls().length >= maxTotalSteps) return;
    const input = appendStage([{ title: "", agent_id: "", start: null }]);
    refreshSteps();
    notifyStepTimingChange();
    input?.focus();
  };
  function replaceSteps(nextFlow) {
    list.replaceChildren();
    for (const stage of fallbackNormalizeStages(nextFlow)) {
      appendStage(stage.lanes);
    }
    refreshSteps();
    notifyStepTimingChange();
  }
  for (const stage of fallbackNormalizeStages(flow)) {
    appendStage(stage.lanes);
  }
  refreshSteps();
  return { replaceSteps };
}
