// Only a person can submit a change. Suggestions prefill a freshly fetched task.
const hayateActions = {
  assign: "担当を変更", handoff: "担当を引き継ぐ", reply: "質問に返信",
  pause: "一時停止", restart: "作業を再開", edit: "依頼・期限を編集", child: "サブタスクを追加",
};

function hayateAvailableActions(task, now = Date.now()) {
  if (task.canEdit === false || ["completed", "cancelled"].includes(task.status)) return [];
  const actions = [];
  if (task.status === "pending") {
    actions.push("assign");
    if (task.requestUpdatedAt) actions.push("edit");
  }
  if (task.status === "waiting_for_input" && task.latestKind === "question" && task.canReply !== false && !task.paused)
    actions.push("reply");
  if (task.status === "in_progress") actions.push(task.paused ? "restart" : "pause");
  if (!task.paused && task.handoffCandidates?.length && (task.status === "in_progress" ||
    (task.status === "waiting_for_input" && task.latestKind === "reply"))) actions.push("handoff");
  const futureStepStart = Boolean(task.stepStartAt && Date.parse(task.stepStartAt) > now);
  if (!task.assignedToOwner && !(task.status === "pending" && (task.scheduleId || futureStepStart))) actions.push("child");
  return actions;
}

// Keep task text, internal IDs and the person's optional note out of Live messages.
function hayateDecision(value, proposal) {
  if (proposal) {
    if (value === "approve") return { message: proposal + "を承認しました", positive: true };
    if (value === "reject") return { message: proposal + "を却下しました", positive: false };
    return;
  }
  switch (value) {
    case "approve": return { message: "成果を承認しました", positive: true };
    case "request_changes": return { message: "成果の修正を依頼しました", positive: false };
    case "allow": return { message: "実行を許可しました", positive: true };
    case "deny": return { message: "実行を拒否しました", positive: false };
  }
}

function hayateActionControls(host, task, onDecision) {
  const controls = document.createElement("div");
  controls.className = "hayate-controls";
  if (task.artifactCount) {
    const artifacts = document.createElement("button");
    artifacts.type = "button";
    artifacts.dataset.artifacts = task.id;
    artifacts.textContent = "成果物を見る（" + task.artifactCount + "件）";
    controls.append(artifacts);
  }
  for (const action of hayateAvailableActions(task)) {
    const button = document.createElement("button");
    button.type = "button";
    const decisionLabel = task.questionType === "review" ? "承認・修正依頼"
      : task.questionType === "permission" ? "許可・拒否" : "";
    button.textContent = action === "reply" && decisionLabel ? decisionLabel : hayateActions[action];
    button.onclick = () => openHayateAction(host, task, { action, questionId: task.latestEventId }, button, onDecision);
    controls.append(button);
  }
  return controls;
}

function hayateActionTarget(tasks, proposal) {
  const matches = proposal.action === "edit" && proposal.number !== undefined
    ? tasks.filter(t => t.number === proposal.number) : tasks;
  return matches.length === 1 ? matches[0] : null;
}

function hayateStartLabel(value) {
  const { date, time } = window.takaTaskStart.formatJstParts(value);
  return date ? date.replaceAll("-", "/") + " " + time : "未設定";
}

function hayateTaskDates(task) {
  const start = task.startAt || task.stepStartAt || task.scheduledAt;
  return "開始 " + hayateStartLabel(start) + " ・ 期限 " + (task.dueOn?.replaceAll("-", "/") || "未設定");
}

// A spoken or written instruction alone is never an actionable proposal.
function hayateRequestsConfirmation(text) {
  return /(?:確定|確てい|かくてい)(?:ボタン)?(?:を|の)?(?:お願い|おねがい|して(?:くださ|下さい|いただ|もら|ね|ほしい|欲しい|[。！!])|しましょう|押し|タップ|クリック|選んで|進めて)/u
    .test(text.replace(/[\s「」『』【】*、]/gu, ""));
}

function hayateNoProposal(canEdit) {
  return canEdit
    ? "変更案はありません。"
    : "確定できる変更案はありません。対象と変更内容を指定してください。";
}

function hayateEditSuggestion(proposal, number) {
  if (proposal.action !== "edit") return;
  const changes = {};
  const lines = [];
  for (const [key, label] of Object.entries({
    title: "タイトル", description: "概要", startAt: "開始", dueOn: "期限", priority: "優先度",
  })) {
    if (!Object.hasOwn(proposal, key)) continue;
    const value = changes[key] = proposal[key];
    const display = key === "startAt" ? hayateStartLabel(value) : key === "dueOn" ? value?.replaceAll("-", "/")
      : key === "priority" ? priorityLabels[value] : value;
    lines.push(label + "　" + (value ? display : "解除"));
  }
  // The task detail's regular editor keeps its own save behavior.
  if (!lines.length && !proposal.fromLookup && proposal.tool !== "propose_action") return;
  return { number, heading: lines.length ? "編集案を確認" : "日付・依頼を編集", changes, lines,
    descriptionPrefixLength: proposal.descriptionPrefixLength };
}

function hayateProposal(host, answer, turn, proposal, sentContexts, onDecision) {
  const target = hayateActionTarget(sentContexts.filter(c => c.kind === "task"), proposal);
  if (!target || !Object.hasOwn(hayateActions, proposal.action)) throw Error();
  const suggestion = hayateEditSuggestion(proposal, target.number);
  // A Live turn may have already displayed a lookup for this same task.
  if (proposal.action === "edit") {
    for (const lookup of host.querySelectorAll(".hayate-edit-lookup")) {
      if (lookup.dataset.task === target.taskId) lookup.remove();
    }
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "hayate-action-proposal";
  button.setAttribute("aria-haspopup", "dialog");
  button.textContent = suggestion?.heading || "操作を確認（" + hayateActions[proposal.action] + "）";
  const manual = suggestion && !suggestion.lines.length;
  if (manual) button.dataset.manualEdit = "";
  turn.answer = "#" + target.number + " " + target.title +
    (manual ? "" : suggestion ? " の編集案（未確定）" : " の操作案（未確定）");
  const label = document.createElement("p");
  label.textContent = turn.answer;
  const detail = document.createElement("div");
  if (suggestion && !manual) {
    detail.className = "hayate-edit-summary";
    detail.textContent = suggestion.lines.join("\n");
    turn.answer += "\n" + detail.textContent;
  } else {
    detail.textContent = [proposal.agent && "担当候補　" + proposal.agent, proposal.message].filter(Boolean).join(" · ");
  }
  button.onclick = () => openHayateAction(host, { id: target.taskId, number: target.number }, proposal, button, onDecision, decision => {
    turn.answer = "#" + target.number + (suggestion ? " の変更を保存しました" : " " + hayateActions[proposal.action] + "・保存済み");
    label.textContent = turn.answer;
    if (suggestion) detail.remove();
    if (!decision) turn.notify?.("画面での操作結果：" + turn.answer);
    button.remove();
  });
  answer.append(label, detail, button);
}

function refreshHayateTask(host, id, board) {
  if (!host.open || liveBoard.boardId() !== board) return;
  const panel = host.querySelector(".hayate-workspace[open]");
  if (panel?.dataset.task === id) panel.reloadTask();
  const task = liveBoard.overview()?.tasks.find(t => t.id === id);
  if (!task) return;
  const item = hayateContextFromTask(task);
  const startRef = task.status === "pending"
    ? Math.max(
        task.scheduledAt ? Date.parse(task.scheduledAt) : -Infinity,
        task.stepStartAt ? Date.parse(task.stepStartAt) : -Infinity,
        task.startAt ? Date.parse(task.startAt) : -Infinity,
      )
    : -Infinity;
  const timing = startRef > Date.now()
    ? formatTime(new Date(startRef).toISOString()) + " 開始予定"
    : formatTime(task.updatedAt) + " 更新";
  for (const card of host.querySelectorAll(".hayate-result")) {
    if (card.dataset.task !== id) continue;
    card.dataset.status = task.status;
    card.querySelector("strong").textContent = task.title;
    card.querySelector("small").textContent = "#" + task.number + " · " + hayateTaskStatus(task);
    card.querySelector("small:last-of-type").textContent = item.assigneeName + " · " + timing;
    const dates = card.querySelector(".hayate-result-dates");
    if (dates) dates.textContent = hayateTaskDates(task);
  }
  host.dispatchEvent(new CustomEvent("hayate:updated", { detail: item }));
}

function hayateSameQuestion(task, questionId) {
  return Boolean(questionId) && questionId === task.latestEventId;
}

async function openHayateAction(host, { id, number }, proposal, trigger, onDecision, onSaved) {
  const board = liveBoard.boardId();
  if (!board || host.dataset.boardId !== board || !host.open || !trigger.isConnected || trigger.disabled) return;
  const { action } = proposal;
  const box = workDialog(hayateActions[action]);
  box.classList.add("hayate-action-dialog");
  const body = box.querySelector(".work-body");
  const alive = () => host.open && box.open && liveBoard.boardId() === board;
  const saved = decision => {
    if (!host.open || board !== liveBoard.boardId()) return;
    onSaved?.(decision);
    refreshHayateTask(host, id, board);
  };
  let task;
  try {
    task = await liveBoard.api(encodeURIComponent(id));
  } catch {
    if (alive()) body.textContent = "最新の情報を取得できませんでした。閉じて再度お試しください。";
    return;
  }
  if (!alive() || !trigger.isConnected) return box.close();
  if (task.id !== id || !hayateAvailableActions(task).includes(action)) {
    body.textContent = "このタスクは現在その操作ができません。最新の状態と権限を確認してください。";
    return;
  }
  if (action === "reply" && !hayateSameQuestion(task, proposal.questionId)) {
    body.textContent = "質問が変わりました。タスクを開き直して、新しい質問を確認してください。";
    return;
  }
  if (action === "assign") {
    box.close();
    return liveBoard.editAssignment(trigger, { task, preferred: proposal.agent, onSaved: saved });
  }
  if (action === "edit" || action === "child") {
    if (action === "edit" && proposal.requestVersion !== undefined &&
        proposal.requestVersion !== Date.parse(task.requestUpdatedAt)) {
      body.textContent = "編集案の作成後にタスクが更新されました。最新の内容で、もう一度編集を依頼してください。";
      return;
    }
    if (action === "child" && !liveBoard.overview()?.tasks?.some(t => t.id === id)) {
      await liveBoard.sync(true);
      if (!alive() || !trigger.isConnected) return box.close();
      if (!liveBoard.overview()?.tasks?.some(t => t.id === id)) {
        body.textContent = "親タスクが見つかりません。ボードを再読み込みしてやり直してください。";
        return;
      }
    }
    box.close();
    return liveBoard.edit(action === "edit" ? task : null, action === "child" ? id : undefined, () => saved(),
      hayateEditSuggestion(proposal, number));
  }
  const title = document.createElement("strong");
  title.textContent = "#" + number + " " + task.title;
  const context = document.createElement("p");
  const form = document.createElement("form");
  const message = document.createElement("textarea");
  message.rows = 3;
  message.maxLength = 5000;
  message.value = proposal.message || "";
  const submit = document.createElement("button");
  submit.type = "submit";
  if (action === "reply") {
    context.textContent = task.message;
    message.setAttribute("aria-label", "返信内容");
    form.append(message);
    liveBoard.bindReplyOptions(form, { raw: task }, message, { standalone: true });
    submit.textContent = "この内容で返信";
  } else if (action === "handoff") {
    context.textContent = (task.agentName || "現在の担当") + " から引き継ぎます。前の担当は更新できなくなり、未判断の分解・引き継ぎ案は却下されます。";
    form.innerHTML = '<label>次の担当 AI<select name="agent"><option value="">選択してください</option></select></label>';
    const select = form.querySelector("select");
    for (const agent of task.handoffCandidates) select.add(new Option(agent.name, agent.id));
    const matches = task.handoffCandidates.filter(a => a.name === proposal.agent);
    if (matches.length === 1) select.value = matches[0].id;
    message.setAttribute("aria-label", "引き継ぎメモ");
    message.placeholder = "引き継ぎメモ（必須）";
    message.required = true;
    form.append(message);
    submit.textContent = "引き継ぎを確定";
  } else {
    context.textContent = action === "pause"
      ? "TAKAへの報告を一時停止します。実行中の外部処理は直接停止できません。"
      : "担当AIが再び報告できるようにします。";
    submit.textContent = action === "pause" ? "一時停止する" : "再開する";
  }
  form.append(submit);
  body.replaceChildren(title, context, form);
  mountBoardChoices(form);
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.inert || submit.disabled || !alive()) return;
    const payload = { version: task.version };
    if (action === "reply") {
      const decision = form.elements.namedItem("reviewDecision")?.value;
      if (decision) payload[task.questionType === "permission" ? "permissionDecision" : "reviewDecision"] = decision;
      payload.questionId = task.latestEventId;
      payload.message = message.value.trim();
      if (!decision && !payload.message) {
        window.takaToast?.error("返信を入力してください。", { source: "hayate-action" });
        return;
      }
    } else {
      payload.kind = action;
      if (action === "handoff") {
        payload.targetId = form.querySelector("select").value;
        payload.note = message.value.trim();
        if (!payload.targetId || !payload.note) {
          window.takaToast?.error("次の担当と引き継ぎメモを入力してください。", {
            source: "hayate-action",
          });
          return;
        }
      }
    }
    form.inert = true;
    window.takaLoading.setButtonBusy(submit, true);
    try {
      await liveBoard.api(encodeURIComponent(id) + (action === "reply" ? "/replies" : "/work"), "POST", payload);
    } catch (cause) {
      window.takaToast?.error(
        cause.status === 409
          ? "更新がありました。閉じて最新の状態を確認してください。"
          : "保存できませんでした。内容を確認して再試行してください。",
        { source: "hayate-action" },
      );
      form.inert = false;
      window.takaLoading.setButtonBusy(submit, false);
      if (cause.status === 409) submit.disabled = true;
      return;
    }
    box.close();
    const decision = hayateDecision(payload.reviewDecision ?? payload.permissionDecision);
    if (decision) onDecision({ ...task, number }, decision);
    await liveBoard.syncAfterSave();
    saved(decision);
  };
}

function hayateSuggestions(view) {
  if (!view.total) return [["条件を広げる", "条件を広げて、未完了のタスクを見せて"]];
  const prompts = [];
  if (view.more) prompts.push(["続きを見る", "続きのタスクを見せて"]);
  if (view.items.some(t => t.status === "waiting_for_input"))
    prompts.push(["回答待ちを確認", "この中で私の回答が必要なタスクと質問内容を教えて"]);
  if (view.items.some(t => t.status === "pending"))
    prompts.push(["担当を相談", "この中で担当が決まっていない仕事と、割り振りの候補を教えて"]);
  if (view.items.some(t => t.status === "in_progress"))
    prompts.push(["停滞を確認", "この中で進行が止まっているタスクと理由を教えて"]);
  prompts.push(["優先順を相談", "この中で次に進めるべきタスクを理由と一緒に教えて"]);
  return prompts.slice(0, 3);
}

// A batch must have a common operation. Never silently omit a task.
function hayateCommonAction(tasks) {
  return ["assign", "pause", "restart"].find(action =>
    tasks.length && tasks.every(t => hayateAvailableActions(t).includes(action)));
}

function hayateCommonAgents(tasks, agentsFor) {
  if (!tasks.length) return [];
  const lists = tasks.map(task => agentsFor(task.projectId));
  return lists[0].filter(agent => lists.every(list => list.some(a => a.id === agent.id)));
}

function openHayateBulk(host, targets, proposal = {}, onSaved) {
  const board = liveBoard.boardId();
  if (!host.open || !board || host.dataset.boardId !== board || targets.length < 2 ||
    targets.length > hayateContextMax || new Set(targets.map(t => t.taskId)).size !== targets.length) return;
  const box = workDialog("まとめて操作");
  box.classList.add("hayate-action-dialog", "hayate-bulk-dialog");
  const body = box.querySelector(".work-body");
  const alive = () => host.open && box.open && board === liveBoard.boardId();
  let pending = targets;
  let action = proposal.action;
  let preferredId;
  const completed = () => targets.length - pending.length;
  const retryButton = label => {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = label;
    retry.onclick = load;
    body.append(retry);
  };
  async function load() {
    body.innerHTML = window.takaLoading.dialogBody("選択したタスクを確認中");
    let tasks;
    try {
      tasks = await Promise.all(pending.map(async item => {
        const task = await liveBoard.api(encodeURIComponent(item.taskId));
        if (task.id !== item.taskId) throw Error();
        return { ...task, number: item.number };
      }));
    } catch {
      if (!alive()) return;
      body.textContent = "最新の情報を取得できませんでした。";
      retryButton("再読み込み");
      return;
    }
    if (!alive()) return;
    const rows = tasks.map(task => {
      const row = document.createElement("p");
      const statusText = typeof hayateTaskStatus === "function"
        ? hayateTaskStatus(task)
        : statusLabels[task.status] + (task.paused ? "（一時停止中）" : "");
      row.textContent = "#" + task.number + " " + task.title + " ・ " + statusText +
        " ・ " + hayateContextFromTask(task).assigneeName;
      return row;
    });
    body.replaceChildren(...rows);
    const common = hayateCommonAction(tasks);
    if (!common || (action && common !== action)) {
      body.append("全件に同じ操作を行えません。状態や編集権限を確認し、選び直してください。");
      return;
    }
    action = common;
    const form = document.createElement("form");
    const save = document.createElement("button");
    save.type = "submit";
    save.textContent = tasks.length + (action === "assign" ? "件の担当を変更" : action === "pause" ? "件を一時停止" : "件を再開");
    let select;
    if (action === "assign") {
      const agents = hayateCommonAgents(tasks, liveBoard.availableAgents);
      if (!agents.length) {
        body.append("全件を担当できるAIがいません。個別に担当を選んでください。");
        return;
      }
      form.innerHTML = '<label>全件の担当AI<select name="agent"><option value="">選択してください</option></select></label>';
      select = form.querySelector("select");
      for (const agent of agents) select.add(new Option(agent.name, agent.id));
      const matches = agents.filter(a => preferredId ? a.id === preferredId : a.name === proposal.agent);
      if (matches.length === 1) select.value = matches[0].id;
      save.disabled = !select.value;
      select.onchange = () => { save.disabled = !select.value; };
    } else if (action === "pause") {
      form.append("TAKAへの報告を一時停止します。実行中の外部処理は直接停止できません。");
    } else {
      form.append("担当AIが再び報告できるようにします。");
    }
    form.append(save);
    body.append(form);
    mountBoardChoices(form);
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled || form.inert || !alive() || (select && !select.value)) return;
      form.inert = true;
      window.takaLoading.setButtonBusy(save, true);
      preferredId = select?.value;
      const results = await Promise.allSettled(tasks.map(task => {
        const path = encodeURIComponent(task.id);
        if (action === "assign") {
          if (task.assignedAgentId === preferredId && !task.assignedToOwner) return;
          return liveBoard.api(path + "/assignment", "PATCH", {
            assignedToOwner: false, agentId: preferredId, assignmentVersion: task.assignmentVersion,
          });
        }
        return liveBoard.api(path + "/work", "POST", { kind: action, version: task.version });
      }));
      pending = pending.filter((_, i) => results[i].status === "rejected");
      if (completed() && host.open && liveBoard.boardId() === board) onSaved?.(completed());
      await liveBoard.syncAfterSave();
      for (const [i, result] of results.entries()) {
        if (result.status === "fulfilled") refreshHayateTask(host, tasks[i].id, board);
        rows[i].textContent = "#" + tasks[i].number + " " + tasks[i].title + " ・ " +
          (result.status === "fulfilled" ? "保存済み" : result.reason?.status === 409 ? "競合・要確認" : "保存できませんでした");
      }
      if (!alive()) return;
      const status = document.createElement("strong");
      status.setAttribute("role", "status");
      status.textContent = targets.length + "件中" + completed() + "件を保存しました";
      body.replaceChildren(status, ...rows);
      if (pending.length) retryButton("未保存の" + pending.length + "件を再確認");
    };
  }
  load();
}
