// The draft stays outside the periodically refreshed board and task detail.
let mobileCreationDraft;
// Read on submission so a preference change in another tab takes effect.
function geminiPermission() {
  const geminiBoardId = liveBoard.geminiBoardId();
  try {
    if (geminiBoardId && localStorage.getItem("taka:gemini:v1:" + geminiBoardId) === "yes")
      return { geminiBoardId };
  } catch { /* Browser storage unavailable. Use local history only. */ }
  return {};
}
function editRequest(projects, task, parentId, createHost) {
  const fromMobileAdd = Boolean(createHost);
  if (!createHost && document.querySelector("#request-editor[open]")) return;
  const focusHeading = !createHost && !task && matchMedia("(max-width: 800px)").matches;
  const draft = fromMobileAdd ? (mobileCreationDraft ??= {
    quickId: crypto.randomUUID(), detailedId: crypto.randomUUID(), quickText: "",
  }) : null;
  let quickMode = fromMobileAdd;
  let savedOnce = false;
  const editor = createHost ?? document.createElement("dialog");
  if (!createHost) {
    editor.id = "request-editor";
    editor.className = "request-composer";
    editor.setAttribute("aria-labelledby", "request-heading");
  }
  editor.innerHTML = `<form>
    ${fromMobileAdd ? `<div class="request-modes" role="group" aria-label="作成方法">
      <button type="button" data-request-mode="quick" aria-label="ざっくり依頼に切り替える">ざっくり依頼</button>
      <button type="button" data-request-mode="detailed" aria-label="詳細作成に切り替える">詳細作成</button>
    </div>
    <div data-quick-fields>
      <label>やりたいこと<textarea name="quickText" rows="4" maxlength="10000" required placeholder="例：スマホの検索欄を使いやすくしたい"></textarea></label>
      <label class="auto-assignment">
        <span>自動で割り振る</span>
        <input type="checkbox" role="switch" name="autoAssign" aria-describedby="auto-assignment-note">
        <span class="switch-state" aria-hidden="true"><span>オフ</span><span>オン</span></span>
      </label>
      <small id="auto-assignment-note"></small>
    </div>` : `<header><img src="/brand/icon.svg" width="40" height="40" alt="">
      <h2 id="request-heading" ${focusHeading ? 'tabindex="-1" autofocus' : ""}>${task ? "依頼を編集" : parentId ? "サブタスクを追加" : "AI にタスクを依頼"}</h2>
      <button type="button" aria-label="閉じる">${icon("M6 6l12 12M18 6 6 18")}</button>
    </header>`}
    <div data-detailed-fields ${fromMobileAdd ? "hidden" : ""}>
    <label>タイトル<input required autocomplete="off" name="title" maxlength="160" placeholder="例　今週の変更をレビュー" ${focusHeading || fromMobileAdd ? "" : "autofocus"}></label>
    <label>作業内容 <small>任意</small><textarea name="description" rows="3" maxlength="10000" placeholder="目的、進め方、期待する成果など"></textarea></label>
    ${fromMobileAdd ? '<div class="request-plan" role="group" aria-label="分類と予定">' : ""}
    <label>プロジェクト <small>任意</small><select name="projectId"><option value="">タグなし</option></select></label>
    ${task?.quickRequest && !task.quickProjectLocked && !task.projectId
      ? '<label><input type="checkbox" name="keepUnclassified">未分類のままにする（AIで分類しない）</label>' : ""}
    <div class="plan-inputs">
      <label>優先度<select name="priority"></select></label>
      <label>期限 <small>日本時間</small><input type="date" name="dueOn" max="9999-12-31"></label>
    </div>
    ${fromMobileAdd ? "</div>" : ""}
    <details class="task-links" ${parentId || task?.parentId || task?.dependencyIds.length ? "open" : ""}>
      <summary>親タスク・先行タスク</summary>
      <label>親タスク<select name="parentId"><option value="">なし</option></select></label>
      <fieldset><legend>先行タスク</legend><small>選んだすべてのタスクが完了すると着手できます。</small><div class="prerequisites"></div></fieldset>
    </details>
    ${!task && !parentId ? `<label>受付方法<select name="intake"><option value="">通常の依頼</option><option value="true">AI に担当の振り分けを依頼</option></select></label>` : ""}
    <p>AI が MCP で引き受けるまで、依頼内容を変更できます。</p>
    </div>
    ${task ? "" : `<label>担当 AI（任意）<select name="assignedAgentId"><option value="">指定しない</option></select></label>`}
    <p role="alert" hidden></p>
    <footer><button type="button">キャンセル</button>
      <button type="submit">${task ? "変更を保存" : "依頼を登録"}</button>
    </footer>
  </form>`;
  if (!createHost) document.body.append(editor);
  const form = editor.querySelector("form");
  const { title, description, projectId } = form.elements;
  const quickText = form.elements.quickText;
  const autoAssign = form.elements.autoAssign;
  const autoNote = form.querySelector("#auto-assignment-note");
  if (autoAssign) autoAssign.checked = draft.autoAssign === true;
  const modes = form.querySelectorAll("[data-request-mode]");
  const error = form.querySelector('[role="alert"]');
  const requestId = task ? null : crypto.randomUUID();
  title.value = task?.title ?? draft?.detailed?.title ?? "";
  description.value = task?.description ?? draft?.detailed?.description ?? "";
  if (quickText) quickText.value = draft.quickText;
  for (const project of projects)
    projectId.add(new Option(project.name, project.id));
  const selected = task ? task.projectId : draft?.detailed?.projectId ?? $("#project-filter").value;
  if (task?.projectId && !projects.some((p) => p.id === selected))
    projectId.add(
      new Option(task.projectName + "（アーカイブ済み）", selected),
    );
  if (selected && selected !== "none") projectId.value = selected;
  for (const [key, label] of Object.entries(priorityLabels))
    form.elements.priority.add(new Option(label, key));
  form.elements.priority.value = task?.priority ?? draft?.detailed?.priority ?? "normal";
  form.elements.dueOn.value = task?.dueOn ?? draft?.detailed?.dueOn ?? "";
  if (form.elements.intake) form.elements.intake.value = draft?.detailed?.intake ?? "";
  const assignee = form.elements.assignedAgentId;
  function syncAutoAssignment() {
    if (!autoAssign) return;
    autoAssign.disabled = !quickMode || Boolean(assignee.value);
    if (assignee.value) autoAssign.checked = false;
    autoNote.textContent = assignee.value
      ? "選んだ担当 AI に割り当てます。"
      : autoAssign.checked
        ? "関連する実績をもとにプロジェクトと担当 AI を選びます。外部利用が設定で許可されている場合のみ、分類・匿名の候補番号・実績件数を外部に送信します。"
        : "プロジェクトと担当 AI は自動で選びません。";
  }
  if (autoAssign) autoAssign.onchange = syncAutoAssignment;
  if (assignee) {
    for (const a of liveBoard.availableAgents()) assignee.add(new Option(a.name, a.id));
    assignee.value = draft?.agentId ?? "";
    let manual = !!draft?.agentId;
    assignee.addEventListener("change", () => { manual = true; });
    function suggestAgent() {
      if (manual || form.elements.intake?.value) return;
      const id = !quickMode && projects.find(p => p.id === projectId.value)?.defaults?.agentId;
      assignee.value = liveBoard.availableAgents().some(a => a.id === id) ? id : "";
      assignee.onchange();
    }
    projectId.addEventListener("change", suggestAgent);
    assignee.onchange = () => {
      if (assignee.value && form.elements.intake) form.elements.intake.value = "";
      syncAutoAssignment();
    };
    if (form.elements.intake) form.elements.intake.onchange = () => {
      if (form.elements.intake.value) { assignee.value = ""; assignee.onchange(); }
    };
    assignee.onchange();
    suggestAgent();
  }
  const prerequisites = form.querySelector(".prerequisites");
  for (const { raw: t } of rows) {
    if (t.id === task?.id || (t.scheduleId && t.status === "pending")) continue;
    const label = t.title + " · " + t.id.slice(0, 6);
    if (!["completed", "cancelled"].includes(t.status))
      form.elements.parentId.add(new Option(label, t.id));
    const checked = task?.dependencyIds.includes(t.id) ?? draft?.detailed?.dependencyIds.includes(t.id) ?? false;
    if (t.status === "cancelled" && !checked) continue;
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "dependency";
    input.value = t.id;
    input.checked = checked;
    const option = document.createElement("label");
    option.append(
      input,
      (t.status === "cancelled" ? "中止済み · " : "") + label,
    );
    prerequisites.append(option);
  }
  if (!prerequisites.childElementCount)
    prerequisites.textContent = "選択できるタスクはありません";
  form.elements.parentId.value = task?.parentId ?? parentId ?? draft?.detailed?.parentId ?? "";
  const deps = () => [...form.querySelectorAll('input[name="dependency"]:checked')].map((el) => el.value);
  function syncMode() {
    if (!draft) return;
    for (const button of modes)
      button.setAttribute("aria-pressed", String((button.dataset.requestMode === "quick") === quickMode));
    form.querySelector("[data-quick-fields]").hidden = !quickMode;
    const detailed = form.querySelector("[data-detailed-fields]");
    detailed.hidden = quickMode;
    quickText.disabled = !quickMode;
    syncAutoAssignment();
    // Hidden controls still participate in native validation, including dates.
    for (const control of detailed.querySelectorAll("input, textarea, select"))
      control.disabled = quickMode;
    error.hidden = true;
  }
  syncMode();
  for (const button of modes) button.onclick = () => {
    if (form.inert || button.getAttribute("aria-pressed") === "true") return;
    quickMode = button.dataset.requestMode === "quick";
    projectId.dispatchEvent(new Event("change"));
    syncMode();
  };
  const choice = form.elements.keepUnclassified;
  if (choice) {
    choice.onchange = () => { if (choice.checked) projectId.value = ""; };
    projectId.onchange = () => { if (projectId.value) choice.checked = false; };
  }
  const cancel = () => {
    if (form.inert) return;
    if (createHost) return leaveCreate();
    editor.close();
    if (task) liveBoard.sync(true);
  };
  form
    .querySelectorAll('button[type="button"]:not([data-request-mode])')
    .forEach((b) => (b.onclick = cancel));
  for (const field of [quickText, description]) {
    if (field) enableVoice(field, field.closest("label").parentElement, true);
  }
  const drawing = task ? null : attachDrawing(form);
  if (createHost) {
    editor.saveRequestDraft = () => { if (!savedOnce) rememberDraft(); };
  } else {
    editor.oncancel = (event) => {
      event.preventDefault();
      cancel();
    };
    const leave = () => editor.close();
    window.addEventListener("popstate", leave);
    editor.onclose = () => {
      window.removeEventListener("popstate", leave);
      editor.remove();
    };
  }
  function rememberDraft() {
      draft.agentId = assignee.value;
      draft.quickText = quickText.value;
      draft.autoAssign = autoAssign.checked;
      draft.detailed = {
        title: title.value, description: description.value, projectId: projectId.value,
        dueOn: form.elements.dueOn.value, priority: form.elements.priority.value,
        parentId: form.elements.parentId.value, intake: form.elements.intake?.value,
        dependencyIds: deps(),
      };
  }
  title.oninput = () => title.setCustomValidity("");
  if (quickText) quickText.oninput = () => quickText.setCustomValidity("");
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (form.inert) return;
    const requiredField = quickMode ? quickText : title;
    if (!requiredField.value.trim()) {
      requiredField.setCustomValidity(quickMode ? "やりたいことを入力してください。" : "タイトルを入力してください。");
      requiredField.reportValidity();
      return;
    }
    if (draft) rememberDraft();
    form.inert = true;
    error.hidden = true;
    const payload = {
      title: title.value,
      priority: form.elements.priority.value,
      dueOn: form.elements.dueOn.value || null,
      parentId: form.elements.parentId.value || null,
      dependencyIds: deps(),
      description: description.value,
      ...(choice?.checked ? { keepUnclassified: true } : {}),
      ...(task && task.projectId === (projectId.value || null)
        ? {}
        : { projectId: projectId.value || null }),
    };
    try {
      const attachment = await drawing?.prepare();
      const assignment = assignee?.value ? { assignedAgentId: assignee.value } : {};
      const automatic = quickMode && !assignee.value && autoAssign.checked;
      const saved = task
        ? await liveBoard.api("requests/" + task.id, "PATCH", {
            ...payload,
            requestVersion: Date.parse(task.requestUpdatedAt),
          })
        : await liveBoard.api("requests", "POST", quickMode
            ? { ...assignment, quickText: quickText.value, requestId: draft.quickId,
                autoAssign: automatic, ...(automatic ? geminiPermission() : {}) }
            : { ...assignment, ...payload, requestId: draft?.detailedId ?? requestId, ...(form.elements.intake?.value ? { intake: true } : {}) });
      savedOnce = true;
      if (attachment) {
        try { await attachment(saved.id); }
        catch (error) { alert("依頼は登録済みです。画像の添付・共有を確認できません。詳細から確認してください。"); }
      }
      if (draft) {
        delete draft.agentId;
        // Keep the *other* mode's unsent draft; reset only the submitted mode.
        if (quickMode) { draft.quickText = ""; draft.autoAssign = false; draft.quickId = crypto.randomUUID(); }
        else { delete draft.detailed; draft.detailedId = crypto.randomUUID(); }
      }
      const loaded = await liveBoard.sync(true);
      if (createHost) {
        if (currentPage !== "create" || !form.isConnected) {
          editor.replaceChildren();
          delete editor.saveRequestDraft;
          return;
        }
        form.inert = false;
        history.replaceState({}, "", link(saved, "tasks"));
        route();
        if (!loaded) location.reload();
        return;
      }
      if (!editor.open) return;
      editor.close();
      if (!task) {
        history.pushState(
          parentId ? {} : { from: "tasks" },
          "",
          link(saved, "tasks"),
        );
        route();
      }
      if (!loaded) location.reload();
    } catch (cause) {
      form.inert = false;
      error.textContent =
        cause instanceof TypeError
          ? "通信に失敗しました。接続を確認してもう一度お試しください。"
          : cause.message;
      error.hidden = false;
    }
  };
  if (!createHost) editor.showModal();
}
