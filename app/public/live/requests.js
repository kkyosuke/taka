// The draft stays outside the periodically refreshed board and task detail.
let mobileCreationDraft;
let pendingIntakeDraft = null;

async function seedRequestDraft(draft) {
  const title = typeof draft?.title === "string" ? draft.title : "";
  const description = typeof draft?.description === "string" ? draft.description : "";
  if (phone.matches) {
    mobileCreationDraft = {
      attempts: new Map(),
      detailed: {
        title,
        description,
        priority: "normal",
        dependencyIds: [],
      },
    };
    const existingForm = document.querySelector("#create-editor form");
    if (currentPage === "create" && existingForm) {
      existingForm.elements.title.value = title;
      existingForm.elements.description.value = description;
      existingForm.elements.title.dispatchEvent(new Event("input", { bubbles: true }));
      existingForm.elements.description.dispatchEvent(new Event("input", { bubbles: true }));
      existingForm.elements.title.focus({ preventScroll: true });
      return;
    }
    location.hash = "#create";
    return;
  }
  const openForm = document.querySelector("#request-editor[open] form");
  if (openForm) {
    openForm.elements.title.value = title;
    openForm.elements.description.value = description;
    openForm.elements.title.dispatchEvent(new Event("input", { bubbles: true }));
    openForm.elements.description.dispatchEvent(new Event("input", { bubbles: true }));
    openForm.elements.title.focus({ preventScroll: true });
    return;
  }
  pendingIntakeDraft = { title, description };
  if (!liveBoard.overview()) {
    await Promise.resolve(liveBoard.initialRead()).catch(() => {});
  }
  if (liveBoard.overview()) liveBoard.edit();
  else pendingIntakeDraft = null;
}
if (typeof window !== "undefined") window.takaSeedRequestDraft = seedRequestDraft;

// Match saveRequest's trimming and dependency ordering. Keep unknown outcomes
// with this draft only, even if the user edits a field and later restores it.
function requestIdFor(attempts, payload) {
  const key = JSON.stringify({
    ...payload,
    title: payload.title.trim(),
    description: payload.description.trim(),
    dependencyIds: [...payload.dependencyIds].sort(),
  });
  if (!attempts.has(key)) attempts.set(key, crypto.randomUUID());
  return attempts.get(key);
}

// Read on submission so a preference change in another tab takes effect.
function quickRoutingPreference() {
  const boardId = liveBoard.boardId();
  try {
    const mode = boardId && localStorage.getItem("taka:hayate-routing:v1:" + boardId);
    if (mode === "gemini") {
      return { autoAssign: true,
        ...(liveBoard.geminiBoardId() === boardId
          ? { geminiBoardId: boardId } : {}),
      };
    }
  } catch { /* No consent can be read. Do not route. */ }
  return { autoAssign: false };
}
function selectedTagIds(host) {
  return [...host.querySelectorAll('input[name="tagIds"]:checked')].map(input => input.value).sort();
}

function showTagChoices(host, project, selected = []) {
  const tags = project?.tags ?? [];
  host.hidden = !tags.length && !project?.canManage;
  host.replaceChildren();
  if (host.hidden) return;
  host.innerHTML = `<legend>タグ</legend>
    <div class="tag-choices">
      ${tags.map(tag => `<label><input type="checkbox" name="tagIds" value="${escapeHtml(tag.id)}" ${selected.includes(tag.id) ? "checked" : ""}>${taskTagBadge(tag)}</label>`).join("")}
      ${project.canManage ? '<button type="button" class="detail-utility-action" data-create-tag>＋ タグを作成</button>' : ""}
    </div>`;
  const add = host.querySelector("[data-create-tag]");
  if (add) add.onclick = () => {
    preferences.editProjectTag(project.id, null, saved => {
      // Keep the draft's project choices in sync without rebuilding its form.
      project.tags = [...tags, saved];
      showTagChoices(host, project, [...selectedTagIds(host), saved.id]);
    });
  };
}
function validateRequestStartInputs({ startDate, startTime, dueOn }) {
  // Native date/time controls also return "" when only some segments are filled.
  for (const [input, label] of [[startDate, "開始日"], [startTime, "開始時刻"], [dueOn, "期限"]]) {
    if (input.validity && !input.validity.valid)
      return { error: label + "を最後まで正しく入力するか、欄を空にしてください。", focusEl: input };
  }
  const start = window.takaTaskStart;
  const composed = start.compose(startDate.value, startTime.value);
  if (composed.error) {
    return { error: composed.error, focusEl: startDate.value ? startTime : startDate };
  }
  const error = start.validateAgainstDueOn(start.parse(composed.value), dueOn.value);
  return { value: composed.value, error, focusEl: error ? startDate : null };
}

// Only the task fetched for the verified proposal version provides the unseen suffix.
function mergeRequestDescription(original, replacement, prefixLength) {
  return prefixLength === undefined ? replacement : replacement + original.slice(prefixLength);
}

function confirmRequestDeletion(editor, form, task) {
  if (form.inert || editor.querySelector(".request-delete-confirm[open]")) return;
  const guard = document.createElement("dialog");
  guard.className = "draft-discard request-delete-confirm";
  guard.setAttribute("aria-labelledby", "request-delete-heading");
  guard.setAttribute("aria-describedby", "request-delete-description");
  guard.innerHTML = `<h3 id="request-delete-heading">タスクを削除しますか？</h3>
    <div id="request-delete-description">
      <strong>${escapeHtml(task.title)}</strong>
      <p>削除すると元に戻せません。編集中の変更も破棄されます。</p>
    </div>
    <div class="request-delete-actions">
      <button type="button" autofocus>編集に戻る</button>
      <button type="button">削除する</button>
    </div>`;
  const [back, commit] = guard.querySelectorAll("button");
  back.onclick = () => guard.close();
  const close = addDialogDismiss(guard, () => back.click(), guard.querySelector("h3"));
  guard.oncancel = event => {
    event.stopPropagation();
    if (form.inert) event.preventDefault();
  };
  guard.onclose = () => guard.remove();
  commit.onclick = async () => {
    if (form.inert || !guard.open || !editor.open) return;
    form.inert = true;
    close.disabled = back.disabled = true;
    window.takaLoading.setButtonBusy(commit, true, "削除中…");
    try {
      await liveBoard.api("requests/" + task.id, "DELETE", {
        requestVersion: Date.parse(task.requestUpdatedAt),
        assignmentVersion: task.assignmentVersion,
        tagRevision: task.tagRevision,
      });
    } catch (cause) {
      form.inert = false;
      guard.close();
      window.takaToast?.error(
        cause instanceof TypeError ? "通信に失敗しました。接続を確認してもう一度お試しください。" : cause.message,
        { source: "request-delete" },
      );
      return;
    }
    guard.close();
    editor.close();
    window.takaToast?.success("タスクを削除しました。", { source: "request-delete" });
    await liveBoard.syncAfterTaskDeletion(task.id);
  };
  editor.append(guard);
  guard.showModal();
}

function editRequest(projects, task, parentId, createHost, onSaved, suggestion) {
  const fromMobileAdd = Boolean(createHost);
  if (!createHost && document.querySelector("#request-editor[open]")) return;
  const seeded = !task && !parentId && !createHost ? pendingIntakeDraft : null;
  if (seeded) pendingIntakeDraft = null;
  const focusHeading = !createHost && matchMedia("(max-width: 800px), (pointer: coarse)").matches;
  const draft = fromMobileAdd ? (mobileCreationDraft ??= {
    attempts: new Map(),
  }) : null;
  let savedOnce = false;
  const editor = createHost ?? document.createElement("dialog");
  if (!createHost) {
    editor.id = "request-editor";
    editor.className = task ? "request-composer request-edit" : "request-composer";
    editor.setAttribute("aria-labelledby", "request-heading");
  }
  const canDelete = !createHost && !suggestion && task?.requestUpdatedAt &&
    task.status === "pending" && task.canEdit !== false;
  const optional = fromMobileAdd ? "" : " <small>任意</small>";
  editor.innerHTML = `<form>
    ${fromMobileAdd ? "" : `<header><img src="/brand/icon.svg" width="40" height="40" alt="">
      <h2 id="request-heading" ${focusHeading ? 'tabindex="-1" autofocus' : ""}>${task ? "依頼を編集" : parentId ? "サブタスクを追加" : "AI にタスクを依頼"}</h2>
      <button type="button" aria-label="閉じる">${icon("M6 6l12 12M18 6 6 18")}</button>
    </header>`}
    <div data-detailed-fields>
    ${!task && !parentId ? `<div class="template-bar" role="region" aria-label="テンプレートレシピ">
      <button type="button" class="template-bar-open" data-open-templates aria-haspopup="dialog">${icon("M5 4h14v16H5zM9 8h6M9 12h6M9 16h4")}<span>レシピから入力</span></button>
      <button type="button" class="template-bar-save" data-save-template-draft aria-haspopup="dialog"><span>この内容をレシピ保存</span></button>
    </div>` : ""}
    <label>タイトル${fromMobileAdd ? ' <small class="required-mark" aria-hidden="true">必須</small>' : ""}<input aria-label="タイトル" required autocomplete="off" name="title" maxlength="160" placeholder="例　今週の変更をレビュー" ${focusHeading || fromMobileAdd ? "" : "autofocus"}></label>
    <label>作業内容${optional}<textarea name="description" rows="3" maxlength="10000" placeholder="目的、進め方、期待する成果など"></textarea></label>
    ${!task ? '<section class="dup-suggest-box" aria-label="似ているタスクの候補" aria-live="polite" hidden></section>' : ""}
    ${fromMobileAdd || task ? '<div class="request-plan" role="group" aria-label="分類と予定">' : ""}
    <label>プロジェクト${optional}<select name="projectId"><option value="">プロジェクトなし</option></select></label>
    <fieldset class="task-tag-picker" hidden></fieldset>
    ${task ? "" : `<label>担当${optional}<select name="assignedAgentId"><option value="">指定しない</option></select></label>`}
    ${task?.quickRequest && !task.quickProjectLocked && !task.projectId
      ? '<label class="request-unclassified"><input type="checkbox" name="keepUnclassified"><span>未分類のままにする（AIで分類しない）</span></label>' : ""}
    <div class="plan-inputs">
      <label>${task ? '<span class="request-plan-caption">優先度</span>' : "優先度"}<select name="priority"></select></label>
      <label>${task ? '<span class="request-plan-caption">期限 <small>日本時間</small></span>' : '期限 <small>日本時間</small>'}<input type="date" name="dueOn" max="9999-12-31"></label>
    </div>
    <div class="plan-start-inputs" role="group" aria-label="開始日時（日本時間）">
      <label><span class="request-plan-caption">開始日 <small>日本時間</small></span><input type="date" name="startDate" max="9999-12-31"></label>
      <label><span class="request-plan-caption">開始時刻 <small>省略時は00:00</small></span><input type="time" name="startTime"></label>
    </div>
    ${fromMobileAdd || task ? "</div>" : ""}
    <details class="task-links" ${parentId || task?.parentId || task?.dependencyIds.length ? "open" : ""}>
      <summary>${icon("M5 3h6v6H5zM8 9v8h5M13 14h6v6h-6z")}親タスク・先行タスク<span class="link-count" hidden></span>${arrow}</summary>
      <label>親タスク<select name="parentId"><option value="">なし</option></select></label>
      <fieldset><legend>先行タスク</legend><small>すべて完了すると着手できます。</small><div class="prerequisites"></div></fieldset>
    </details>
    ${task?.quickRequest || task?.assignedToOwner ? "" : `<details class="task-workflow"${(task?.workflow?.steps?.length || task?.workflow?.stages?.length || task?.runWorkflow?.steps?.length || task?.runWorkflow?.stages?.length || draft?.detailed?.workflow?.steps?.length || draft?.detailed?.workflow?.stages?.length) ? " open" : ""}${parentId ? " hidden" : ""}>
      <summary>${icon("M4 6h16M4 12h10M4 18h14")}子タスクの実行順<span class="workflow-count" hidden></span>${arrow}</summary>
      <fieldset class="plan-steps">
        <legend class="sr-only">子タスクの実行順</legend>
        <small>親タスクの着手後に上から順に子タスクを自動作成します。「＋ 並列を追加」で同ステージの並列分岐（すべて完了で次へ）も設定できます（時刻省略時は 00:00）。</small>
        <ol></ol>
        <button type="button" data-add-step class="icon-button" aria-label="＋ 子タスクを追加" title="子タスクを追加">${actionIcons.add}</button>
        <small data-step-count aria-live="polite"></small>
      </fieldset>
    </details>`}
    ${!task && !parentId ? `<label>受付方法<select name="intake"><option value="">通常の依頼</option><option value="true">AI に担当の振り分けを依頼</option></select></label>` : ""}
    <p>${task?.assignedToOwner ? "完了するまで編集できます。" : "着手または完了するまで編集できます。"}</p>
    </div>
    <footer>
      ${canDelete ? `<button type="button" data-delete-request aria-label="タスクを削除" aria-haspopup="dialog">
        ${icon("M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7")}削除</button>` : ""}
      <button type="button" data-cancel-request>キャンセル</button>
      <button type="submit">${task ? "変更を保存" : "依頼を登録"}</button>
    </footer>
  </form>`;
  if (!createHost) document.body.append(editor);
  const form = editor.querySelector("form");
  const { title, description, projectId } = form.elements;
  const attempts = draft?.attempts ?? new Map();
  if (suggestion) {
    editor.querySelector("#request-heading").textContent = "#" + suggestion.number + " " + suggestion.heading;
    form.querySelector("button[type=submit]").textContent = "変更を確定";
  }
  const initial = suggestion ? { ...task, ...suggestion.changes } : task;
  title.value = initial?.title ?? draft?.detailed?.title ?? seeded?.title ?? "";
  description.value = initial?.description ?? draft?.detailed?.description ?? seeded?.description ?? "";
  if (suggestion && Object.hasOwn(suggestion.changes, "description")) {
    const original = task.description ?? "";
    const prefix = suggestion.descriptionPrefixLength;
    const comparison = document.createElement("details");
    comparison.className = "request-original-description";
    comparison.innerHTML = `<summary><span>変更前の作業内容</span>${arrow}</summary><div></div>`;
    comparison.querySelector("div").textContent = original || "未設定";
    description.closest("label").before(comparison);
    description.value = mergeRequestDescription(original, suggestion.changes.description, prefix);
    if (prefix !== undefined) {
      const note = document.createElement("small");
      note.textContent = "AIの編集範囲は先頭" + prefix.toLocaleString("ja-JP") + "文字です。続きは元のまま残しています。";
      comparison.after(note);
    }
  }
  const parentRow = parentId ? rows.find((r) => r.id === parentId) : null;
  const lockedSharedProjectId = task?.sharedProject
    ? task.projectId
    : parentRow?.raw?.sharedProject
      ? parentRow.raw.projectId
      : null;
  const selectableProjects =
    !task && parentRow && !parentRow.raw?.sharedProject
      ? projects.filter((p) => !p.shared)
      : projects;
  if (lockedSharedProjectId) {
    const locked = projects.find((p) => p.id === lockedSharedProjectId);
    projectId.replaceChildren(
      new Option(locked?.name ?? task?.projectName ?? parentRow?.raw?.projectName ?? "共有プロジェクト", lockedSharedProjectId),
    );
    projectId.value = lockedSharedProjectId;
  } else {
    for (const project of selectableProjects)
      projectId.add(new Option(project.name, project.id));
    const selected = task ? task.projectId : draft?.detailed?.projectId ?? $("#project-filter").value;
    if (task?.projectId && !selectableProjects.some((p) => p.id === selected))
      projectId.add(
        new Option(task.projectName + "（アーカイブ済み）", selected),
      );
    if (selected && selected !== "none" && selectableProjects.some((p) => p.id === selected)) {
      projectId.value = selected;
    } else if (task?.projectId && selected) {
      projectId.value = selected;
    }
  }
  const selectedProject = () => projects.find((p) => p.id === projectId.value) ?? null;
  const tagPicker = form.querySelector(".task-tag-picker");
  const originalTags = (task?.tags ?? []).map(tag => tag.id).sort();
  showTagChoices(tagPicker, selectedProject(), task ? originalTags : draft?.detailed?.tagIds);
  // Archived projects have no picker. Editing the title must preserve their tags.
  const initialSelection = task ? selectedTagIds(tagPicker) : [];
  projectId.addEventListener("change", () => {
    showTagChoices(tagPicker, selectedProject(), projectId.value === task?.projectId ? originalTags : []);
  });
  for (const [key, label] of Object.entries(priorityLabels))
    form.elements.priority.add(new Option(label, key));
  form.elements.priority.value = initial?.priority ?? draft?.detailed?.priority ?? "normal";
  form.elements.dueOn.value = initial?.dueOn ?? draft?.detailed?.dueOn ?? "";
  const initialStart = task
    ? window.takaTaskStart.formatJstParts(initial.startAt)
    : {
        date: draft?.detailed?.startDate ?? "",
        time: draft?.detailed?.startTime ?? "",
      };
  form.elements.startDate.value = initialStart.date;
  form.elements.startTime.value = initialStart.time;
  if (form.elements.intake) form.elements.intake.value = draft?.detailed?.intake ?? "";
  const assignee = form.elements.assignedAgentId;
  let manualAssignee = draft?.detailed?.manualAssignee ?? false;
  let linksReady = false;
  let candidates = [];
  const links = form.querySelector(".task-links");
  const linkCount = links.querySelector(".link-count");
  const workflowDetails = form.querySelector(".task-workflow");
  const workflowCount = workflowDetails?.querySelector(".workflow-count");
  const deps = () => [...form.querySelectorAll('input[name="dependency"]:checked')].map((el) => el.value);
  const isHumanAssigneeValue = (val) => val === "__owner__" || String(val || "").startsWith("__user__:");
  const initialWorkflow = task
    ? (task.workflow ?? task.runWorkflow ?? null)
    : (draft?.detailed?.workflow ?? null);
  const workflowStageRows = () =>
    workflowDetails ? Array.from(workflowDetails.querySelectorAll(".plan-steps > ol > li")) : [];
  const workflowLaneEls = () =>
    workflowDetails ? Array.from(workflowDetails.querySelectorAll(".plan-steps .step-lane")) : [];
  function readWorkflowDraft() {
    if (!workflowDetails || workflowDetails.hidden) return null;
    const stageRows = workflowStageRows();
    if (!stageRows.length) return null;
    if (typeof collectWorkflowStages === "function") {
      const collected = collectWorkflowStages(stageRows);
      if (collected.workflow) return collected.workflow;
    }
    const lanes = workflowLaneEls();
    const steps = lanes.map((el) => el.querySelector("[name=step]")?.value ?? "");
    const targets = lanes.map((el) => el.querySelector("[name=stepAgent]")?.value || null);
    const { stepStarts } = collectAndValidateStepStarts(lanes);
    return {
      steps,
      ...(targets.some(Boolean) ? { step_agent_ids: targets } : {}),
      ...(stepStarts.some(Boolean) ? { step_starts: stepStarts } : {}),
    };
  }
  function syncWorkflowCount() {
    if (!workflowDetails || !workflowCount) return;
    const total = workflowLaneEls().length;
    workflowCount.hidden = !total;
    workflowCount.textContent = total ? total + "件" : "";
  }
  function syncWorkflowLiveValidation() {
    syncWorkflowCount();
    if (!workflowDetails || workflowDetails.hidden) {
      window.takaToast?.hide("request-workflow");
      return;
    }
    const stageRows = workflowStageRows();
    if (!stageRows.length) {
      window.takaToast?.hide("request-workflow");
      return;
    }
    const check = typeof collectWorkflowStages === "function"
      ? collectWorkflowStages(stageRows)
      : collectAndValidateStepStarts(workflowLaneEls());
    if (check.error) {
      window.takaToast?.error(check.error, { source: "request-workflow" });
    } else {
      window.takaToast?.hide("request-workflow");
    }
  }
  function syncWorkflowAvailability() {
    if (!workflowDetails) return;
    const disabled = Boolean(
      task?.quickRequest ||
      task?.assignedToOwner ||
      form.elements.parentId.value ||
      isHumanAssigneeValue(assignee?.value),
    );
    workflowDetails.hidden = disabled;
    for (const input of workflowDetails.querySelectorAll("[name=step], [name=stepDay]")) {
      input.disabled = disabled;
    }
    for (const lane of workflowLaneEls()) {
      const day = lane.querySelector("[name=stepDay]");
      const clock = lane.querySelector("[name=stepClock]");
      if (clock) {
        const hasDay = Boolean(day?.value);
        clock.hidden = !hasDay;
        clock.disabled = disabled || !hasDay;
      }
    }
    if (disabled) window.takaToast?.hide("request-workflow");
  }
  let planStepsApi = null;
  if (workflowDetails && typeof setupPlanSteps === "function") {
    planStepsApi = setupPlanSteps(
      form,
      initialWorkflow ?? { steps: [] },
      () => liveBoard.availableAgents(projectId.value).filter((a) => !a.proxyProjectId),
    );
    form.addEventListener("taka-step-timing-change", syncWorkflowLiveValidation);
    syncWorkflowCount();
  }
  function updateLinks() {
    const currentParentId = form.elements.parentId.value;
    if (currentParentId && isHumanAssigneeValue(assignee?.value)) {
      assignee.value = "";
      assignee.syncChoice?.();
    }
    if (task?.assignedToOwner) {
      form.elements.parentId.value = "";
      form.elements.parentId.disabled = true;
    }
    for (const { input, parent, label } of candidates) {
      const isParent = currentParentId === input.value;
      if (input.disabled !== isParent) {
        input.disabled = isParent;
        if (isParent) {
          const hint = document.createElement("small");
          hint.textContent = "親に選択中";
          input.parentElement.append(hint);
        } else input.parentElement.querySelector("small")?.remove();
      }
      if (parent.disabled !== input.checked) {
        parent.disabled = input.checked;
        parent.text = input.checked ? "先行に選択中 · " + label : label;
      }
    }
    const total = Number(!!form.elements.parentId.value) + deps().length;
    linkCount.hidden = !total;
    linkCount.textContent = total ? total + "件" : "";
    syncWorkflowAvailability();
  }
  links.addEventListener("change", updateLinks);
  function populateLinks(preserveCurrent = false) {
    linksReady = true;
    const proj = selectedProject();
    const prevParent = preserveCurrent
      ? form.elements.parentId.value
      : (task?.parentId ?? parentId ?? draft?.detailed?.parentId ?? "");
    const selectedDeps = new Set(
      preserveCurrent ? deps() : (task?.dependencyIds ?? draft?.detailed?.dependencyIds),
    );
    const parents = document.createDocumentFragment();
    const prerequisites = document.createDocumentFragment();
    candidates = [];
    for (const row of rows) {
      const t = row.raw;
      if (proj?.shared ? t.projectId !== proj.id : t.sharedProject) continue;
      if (t.id === task?.id || t.assignedToOwner || (t.scheduleId && t.status === "pending")) continue;
      const label = taskCode(row) + " " + t.title;
      const canParent = !["completed", "cancelled"].includes(t.status);
      const checked = selectedDeps.has(t.id);
      if (t.status === "cancelled" && !checked) continue;
      const input = document.createElement("input");
      input.type = "checkbox";
      input.name = "dependency";
      input.value = t.id;
      input.checked = checked;
      const option = document.createElement("label");
      option.append(input, (t.status === "cancelled" ? "中止済み · " : "") + label);
      prerequisites.append(option);
      if (canParent) {
        const parent = new Option(label, t.id);
        parents.append(parent);
        candidates.push({ input, parent, label });
      }
    }
    const prereqHost = form.querySelector(".prerequisites");
    prereqHost.replaceChildren();
    if (!prerequisites.childElementCount)
      prereqHost.textContent = "選択できるタスクはありません";
    else prereqHost.append(prerequisites);
    form.elements.parentId.replaceChildren(new Option("なし", ""), parents);
    form.elements.parentId.value = [...form.elements.parentId.options].some((o) => o.value === prevParent)
      ? prevParent
      : "";
    updateLinks();
    form.elements.parentId.refreshChoice?.();
  }
  if (assignee) {
    function rebuildAssignees(preferredValue) {
      const proj = selectedProject();
      const boardAgents = liveBoard.availableAgents(proj?.id);
      const members = liveBoard.availableMembers?.(proj?.id) || [];
      assignee.replaceChildren(new Option("指定しない", ""));
      for (const a of boardAgents) assignee.add(new Option(a.name, a.id));
      if (!parentId) {
        if (!proj?.shared) {
          assignee.add(new Option("自分", "__owner__"));
          for (const m of members) {
            if (!m.isSelf) assignee.add(new Option(m.name, "__user__:" + m.userId));
          }
        } else {
          for (const m of members) {
            assignee.add(new Option(m.isSelf ? `自分（${m.name}）` : m.name, "__user__:" + m.userId));
          }
        }
      }
      const valid = preferredValue && [...assignee.options].some((o) => o.value === preferredValue);
      assignee.value = valid ? preferredValue : "";
      assignee.refreshChoice?.();
      assignee.syncChoice?.();
    }
    function suggestAgent() {
      const proj = selectedProject();
      const boardAgents = liveBoard.availableAgents(proj?.id);
      const prev = assignee.value;
      rebuildAssignees(manualAssignee ? prev : "");
      if (manualAssignee && assignee.value) {
        assignee.onchange();
        return;
      }
      if (manualAssignee && !assignee.value) manualAssignee = false;
      if (form.elements.intake?.value) {
        assignee.onchange();
        return;
      }
      const id = proj?.defaults?.agentId;
      assignee.value = boardAgents.some((a) => a.id === id) ? id : "";
      assignee.syncChoice?.();
      assignee.onchange();
    }
    assignee.addEventListener("change", () => { manualAssignee = true; });
    assignee.onchange = () => {
      if (assignee.value && form.elements.intake) {
        form.elements.intake.value = "";
        form.elements.intake.syncChoice?.();
      }
      if (isHumanAssigneeValue(assignee.value) && form.elements.parentId.value) {
        form.elements.parentId.value = "";
        form.elements.parentId.syncChoice?.();
      }
      syncWorkflowAvailability();
    };
    if (form.elements.intake) form.elements.intake.onchange = () => {
      if (form.elements.intake.value) {
        assignee.value = "";
        assignee.syncChoice?.();
        assignee.onchange();
      }
    };
    rebuildAssignees(draft?.detailed?.agentId ?? "");
    if (!manualAssignee) suggestAgent();
    else assignee.onchange();
    projectId.addEventListener("change", () => {
      suggestAgent();
      if (linksReady) populateLinks(true);
    });
  } else {
    projectId.addEventListener("change", () => {
      if (linksReady) populateLinks(true);
    });
  }
  const choice = form.elements.keepUnclassified;
  if (choice) {
    choice.onchange = () => {
      if (choice.checked) { projectId.value = ""; projectId.syncChoice(); showTagChoices(tagPicker, null); }
    };
    projectId.onchange = () => { if (projectId.value) choice.checked = false; };
  }
  const cancel = () => {
    if (form.inert) return;
    if (createHost) return leaveCreate();
    editor.close();
    if (task) liveBoard.sync(true);
  };
  form
    .querySelectorAll('header button[type="button"], [data-cancel-request]')
    .forEach((b) => (b.onclick = cancel));
  const remove = form.querySelector("[data-delete-request]");
  if (remove) remove.onclick = () => confirmRequestDeletion(editor, form, task);
  enableVoice(description, description.closest("label").parentElement, true);
  const drawing = task ? null : attachDrawing(form);
  const dupBox = !task ? form.querySelector(".dup-suggest-box") : null;
  let dupTimer = null;
  let dupSeq = 0;
  let dupDismissedKey = "";
  const clearDuplicateSuggest = () => {
    if (dupTimer) {
      clearTimeout(dupTimer);
      dupTimer = null;
    }
    dupSeq += 1;
    if (dupBox) {
      dupBox.hidden = true;
      dupBox.replaceChildren();
    }
  };
  const renderDuplicateSuggestions = (items, queryKey) => {
    if (!dupBox || !form.isConnected) return;
    if (!items.length || dupDismissedKey === queryKey) {
      dupBox.hidden = true;
      dupBox.replaceChildren();
      return;
    }
    const basePath = typeof location !== "undefined" && location.pathname ? location.pathname : "/app";
    dupBox.innerHTML = `<div class="dup-suggest-head">
      <span class="dup-suggest-title">
        ${icon("M8 7h12M8 12h12M8 17h12M4 7h.01M4 12h.01M4 17h.01")}
        <span>似ている既存タスクがあります<span class="dup-suggest-count">（${items.length}件）</span></span>
      </span>
      <button type="button" class="dup-suggest-dismiss" data-dup-dismiss aria-label="重複候補を閉じる">${icon("M6 6l12 12M18 6 6 18")}</button>
    </div>
    <ul class="dup-suggest-list">
      ${items.map((item) => {
        const code = item.number ? "#" + item.number : "";
        const statusText = statusLabels[item.status] || item.status;
        const href = `${basePath}#tasks/${encodeURIComponent(item.id)}`;
        return `<li class="dup-suggest-item">
          <div class="dup-suggest-main">
            <div class="dup-suggest-meta">
              ${code ? `<span class="dup-suggest-code">${escapeHtml(code)}</span>` : ""}
              <span class="dup-suggest-status" data-status="${escapeHtml(item.status)}">${escapeHtml(statusText)}</span>
              <span class="dup-suggest-reason">${escapeHtml(item.reason)}</span>
            </div>
            <div class="dup-suggest-name">${escapeHtml(item.title)}</div>
          </div>
          <a class="dup-suggest-link" href="${escapeHtml(href)}" target="_blank" rel="noopener">詳細を確認</a>
        </li>`;
      }).join("")}
    </ul>`;
    dupBox.dataset.queryKey = queryKey;
    dupBox.hidden = false;
  };
  const scheduleDuplicateSuggest = () => {
    if (!dupBox || !form.isConnected) return;
    if (dupTimer) {
      clearTimeout(dupTimer);
      dupTimer = null;
    }
    const qTitle = title.value.trim();
    const qDesc = description.value.trim();
    const qProj = projectId.value || null;
    const minLen = window.takaDuplicateSuggest?.MIN_QUERY_LENGTH ?? 4;
    const norm = window.takaDuplicateSuggest?.normalizeText
      ? window.takaDuplicateSuggest.normalizeText(`${qTitle} ${qDesc}`).replace(/\s+/g, "")
      : `${qTitle}${qDesc}`.replace(/\s+/g, "");
    const queryKey = JSON.stringify([qTitle, qDesc, qProj]);
    if (norm.length < minLen) {
      dupSeq += 1;
      dupDismissedKey = "";
      dupBox.hidden = true;
      dupBox.replaceChildren();
      return;
    }
    if (dupDismissedKey && dupDismissedKey !== queryKey) {
      dupDismissedKey = "";
    }
    if (dupDismissedKey === queryKey) return;
    const seq = ++dupSeq;
    dupTimer = setTimeout(async () => {
      dupTimer = null;
      if (seq !== dupSeq || !form.isConnected || form.inert) return;
      try {
        const res = await liveBoard.api("duplicates/suggest", "POST", {
          title: qTitle,
          description: qDesc,
          projectId: qProj,
        });
        if (seq !== dupSeq || !form.isConnected) return;
        const list = Array.isArray(res?.suggestions) ? res.suggestions : [];
        renderDuplicateSuggestions(list, queryKey);
      } catch {
        if (seq !== dupSeq || !form.isConnected) return;
        dupBox.hidden = true;
      }
    }, 280);
  };
  if (dupBox) {
    title.addEventListener("input", scheduleDuplicateSuggest);
    description.addEventListener("input", scheduleDuplicateSuggest);
    projectId.addEventListener("change", scheduleDuplicateSuggest);
    dupBox.addEventListener("click", (event) => {
      if (!event.target.closest("[data-dup-dismiss]")) return;
      dupDismissedKey = dupBox.dataset.queryKey || JSON.stringify([title.value.trim(), description.value.trim(), projectId.value || null]);
      dupBox.hidden = true;
      dupBox.replaceChildren();
    });
  }
  if (createHost) {
    // The collapsed choices can contain the entire board. A swipe preview
    // neither needs those nodes nor owns the draft until it becomes interactive.
    editor.activateRequest = () => {
      populateLinks();
      delete editor.activateRequest;
      editor.saveRequestDraft = () => { if (!savedOnce) rememberDraft(); };
    };
  } else {
    populateLinks();
    editor.addEventListener("cancel", (event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      cancel();
    });
    const leave = () => editor.close();
    window.addEventListener("popstate", leave);
    editor.onclose = () => {
      window.removeEventListener("popstate", leave);
      clearDuplicateSuggest();
      drawing?.dispose?.();
      window.takaToast?.hide("request-start");
      window.takaToast?.hide("request-workflow");
      editor.remove();
    };
  }
  syncWorkflowAvailability();
  // Compare links and workflow with the controls the person actually saw.
  // Some dependencies may not be available in the current board view.
  const beforeEdit = suggestion && {
    title: task.title, description: task.description ?? "", priority: task.priority,
    dueOn: task.dueOn ?? null, projectId: projectId.value || null,
    parentId: form.elements.parentId.value || null, dependencyIds: deps(), workflow: readWorkflowDraft(),
  };
  function syncStartLiveValidation() {
    const check = validateRequestStartInputs(form.elements);
    if (check.error) {
      window.takaToast?.error(check.error, { source: "request-start" });
    } else {
      window.takaToast?.hide("request-start");
    }
  }
  for (const el of [form.elements.startDate, form.elements.startTime, form.elements.dueOn]) {
    el.addEventListener("input", syncStartLiveValidation);
    el.addEventListener("change", syncStartLiveValidation);
  }
  if (suggestion) syncStartLiveValidation();
  function rememberDraft() {
      draft.detailed = {
        agentId: assignee.value, manualAssignee,
        title: title.value, description: description.value, projectId: projectId.value,
        tagIds: selectedTagIds(tagPicker),
        dueOn: form.elements.dueOn.value, priority: form.elements.priority.value,
        startDate: form.elements.startDate.value, startTime: form.elements.startTime.value,
        parentId: form.elements.parentId.value, intake: form.elements.intake?.value,
        dependencyIds: deps(),
        workflow: readWorkflowDraft(),
      };
  }
  title.oninput = () => title.setCustomValidity("");
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (form.inert) return;
    if (!title.value.trim()) {
      title.setCustomValidity("タイトルを入力してください。");
      title.reportValidity();
      return;
    }
    // A prefilled suggestion and the preserved tail together can exceed maxlength.
    if (description.value.length > description.maxLength) {
      window.takaToast?.error(
        "作業内容を" + description.maxLength.toLocaleString("ja-JP") + "文字以内にしてください。",
        { source: "request-submit" },
      );
      description.focus();
      return;
    }
    const startCheck = validateRequestStartInputs(form.elements);
    if (startCheck.error) {
      window.takaToast?.error(startCheck.error, { source: "request-start" });
      startCheck.focusEl?.focus();
      return;
    }
    const allowWorkflow = Boolean(workflowDetails && !workflowDetails.hidden);
    const stageRows = allowWorkflow ? workflowStageRows() : [];
    const laneEls = allowWorkflow ? workflowLaneEls() : [];
    let workflowPayload;
    if (stageRows.length) {
      for (const lane of laneEls) {
        const stepInput = lane.querySelector("[name=step]");
        if (!stepInput?.value.trim()) {
          if (workflowDetails) workflowDetails.open = true;
          stepInput?.setCustomValidity("作業名を入力してください");
          stepInput?.reportValidity();
          return;
        }
      }
      const collected = collectWorkflowStages(stageRows);
      if (collected.error) {
        if (workflowDetails) workflowDetails.open = true;
        window.takaToast?.error(collected.error, { source: "request-workflow" });
        collected.focusEl?.focus();
        return;
      }
      workflowPayload = collected.workflow;
    } else if (task && (task.workflow || task.runWorkflow)) {
      workflowPayload = null;
    }
    if (draft) rememberDraft();
    form.inert = true;
    const tagIds = selectedTagIds(tagPicker);
    const payload = {
      title: title.value,
      priority: form.elements.priority.value,
      dueOn: form.elements.dueOn.value || null,
      startAt: startCheck.value,
      parentId: form.elements.parentId.value || null,
      dependencyIds: deps(),
      description: description.value,
      ...(JSON.stringify(tagIds) !== JSON.stringify(initialSelection)
        ? { tagIds, ...(task ? { tagRevision: task.tagRevision } : {}) } : {}),
      ...(workflowPayload !== undefined ? { workflow: workflowPayload } : {}),
      ...(choice?.checked ? { keepUnclassified: true } : {}),
      ...(task && task.projectId === (projectId.value || null)
        ? {}
        : { projectId: projectId.value || null }),
    };
    if (beforeEdit) {
      for (const [key, value] of Object.entries(beforeEdit)) {
        if (JSON.stringify(payload[key]) === JSON.stringify(value)) delete payload[key];
      }
      // Keep the exact stored time if the minute-resolution inputs did not change.
      const original = window.takaTaskStart.formatJstParts(task.startAt);
      if (original.date === form.elements.startDate.value && original.time === form.elements.startTime.value)
        delete payload.startAt;
      if (!Object.keys(payload).length) {
        form.inert = false;
        window.takaToast?.error("変更する内容を入力してください。", {
          source: "request-submit",
        });
        return;
      }
      window.takaLoading.setButtonBusy(form.querySelector("button[type=submit]"), true);
    }
    try {
      const attachment = await drawing?.prepare();
      if (assignee?.value === "__owner__") payload.assignedToOwner = true;
      else if (assignee?.value.startsWith("__user__:")) {
        payload.assignedToOwner = true;
        payload.assignedUserId = assignee.value.slice(9);
      } else if (assignee?.value) payload.assignedAgentId = assignee.value;
      if (form.elements.intake?.value) payload.intake = true;
      const requestPayload = task
        ? null
        : { ...payload, requestId: requestIdFor(attempts, payload) };
      if (
        !task &&
        !attachment &&
        typeof navigator !== "undefined" &&
        navigator.onLine === false &&
        window.takaOutbox
      ) {
        const queued = window.takaOutbox.enqueue({
          kind: "request",
          label: "依頼：" + payload.title,
          path: "requests",
          method: "POST",
          payload: requestPayload,
        });
        if (queued.ok) {
          savedOnce = true;
          if (draft) {
            delete draft.detailed;
            attempts.clear();
          }
          form.inert = false;
          if (createHost) {
            history.replaceState({}, "", "#tasks");
            route();
          } else if (editor.open) {
            editor.close();
          }
          return;
        }
      }
      const saved = task
        ? await liveBoard.api("requests/" + task.id, "PATCH", {
            ...payload,
            requestVersion: Date.parse(task.requestUpdatedAt),
          })
        : await liveBoard.api("requests", "POST", requestPayload);
      savedOnce = true;
      clearDuplicateSuggest();
      if (attachment) {
        try { await attachment(saved.id); }
        catch {
          window.takaToast?.error(
            "依頼は登録済みです。画像の添付・共有を確認できません。詳細から確認してください。",
            { source: "request-attachment", duration: 6000 },
          );
        }
      }
      if (draft) {
        delete draft.detailed;
        attempts.clear();
      }
      const loaded = await liveBoard.syncAfterSave();
      if (createHost) {
        if (currentPage !== "create" || !form.isConnected) {
          editor.replaceChildren();
          delete editor.saveRequestDraft;
          return;
        }
        form.inert = false;
        history.replaceState({}, "", loaded ? link(saved, "tasks") : "#tasks");
        route();
        return;
      }
      if (!editor.open) return;
      editor.close();
      if (onSaved) return onSaved(saved);
      if (!task && loaded) {
        history.pushState(
          parentId ? {} : { from: "tasks" },
          "",
          link(saved, "tasks"),
        );
        route();
      }
    } catch (cause) {
      form.inert = false;
      if (suggestion) window.takaLoading.setButtonBusy(form.querySelector("button[type=submit]"), false);
      window.takaToast?.error(
        cause instanceof TypeError
          ? task ? "通信に失敗しました。接続を確認してもう一度お試しください。"
            : "通信に失敗しました。同じ内容で再送できます。内容を変更すると別の依頼になります。"
          : cause.message,
        { source: "request-submit" },
      );
    }
  };
  const templateOpenBtn = form.querySelector("[data-open-templates]");
  const templateSaveBtn = form.querySelector("[data-save-template-draft]");
  if (templateOpenBtn) {
    templateOpenBtn.onclick = () => {
      openTemplatePicker({
        onApply: (tpl) => {
          title.value = tpl.title || (tpl.quick ? tpl.name : "");
          description.value = tpl.description || "";
          if (tpl.priority && [...form.elements.priority.options].some((o) => o.value === tpl.priority)) {
            form.elements.priority.value = tpl.priority;
            form.elements.priority.syncChoice?.();
          }
          if (tpl.projectId && [...projectId.options].some((o) => o.value === tpl.projectId)) {
            projectId.value = tpl.projectId;
            projectId.syncChoice?.();
            projectId.dispatchEvent(new Event("change"));
          } else if (!tpl.projectId && [...projectId.options].some((o) => o.value === "")) {
            projectId.value = "";
            projectId.syncChoice?.();
            projectId.dispatchEvent(new Event("change"));
          }
          showTagChoices(tagPicker, selectedProject(), tpl.tagIds || []);
          if (assignee && tpl.assignedAgentId && [...assignee.options].some((o) => o.value === tpl.assignedAgentId)) {
            assignee.value = tpl.assignedAgentId;
            manualAssignee = true;
            assignee.syncChoice?.();
            assignee.onchange?.();
          }
          if (workflowDetails && planStepsApi) {
            if (tpl.workflow?.steps?.length || tpl.workflow?.stages?.length) {
              planStepsApi.replaceSteps(tpl.workflow);
              workflowDetails.open = true;
            } else {
              planStepsApi.replaceSteps({ steps: [] });
            }
            syncWorkflowAvailability();
            syncWorkflowLiveValidation();
          }
          window.takaToast?.success(`レシピ「${tpl.name}」を反映しました。`, {
            source: "task-templates",
          });
          if (draft) rememberDraft();
          scheduleDuplicateSuggest();
          title.focus({ preventScroll: true });
        },
      });
    };
  }
  if (templateSaveBtn) {
    templateSaveBtn.onclick = () => {
      const proj = selectedProject();
      const wfDraft = readWorkflowDraft();
      const validWf = wfDraft?.stages?.length && wfDraft.stages.every((st) => st.lanes?.length && st.lanes.every((l) => l.title?.trim()))
        ? {
            stages: wfDraft.stages.map((st) => ({
              lanes: st.lanes.map((l) => ({
                title: l.title.trim(),
                ...(l.agent_id ? { agent_id: l.agent_id } : {}),
                ...(l.start ? { start: l.start } : {}),
              })),
              ...(st.merge ? { merge: st.merge } : {}),
            })),
          }
        : wfDraft?.steps?.length && wfDraft.steps.every((s) => s.trim())
          ? {
              steps: wfDraft.steps.map((s) => s.trim()),
              ...(wfDraft.step_agent_ids?.length ? { step_agent_ids: wfDraft.step_agent_ids } : {}),
              ...(wfDraft.step_starts?.length ? { step_starts: wfDraft.step_starts } : {}),
            }
          : null;
      const agentVal = assignee?.value || "";
      const assignedAgentId = agentVal && !isHumanAssigneeValue(agentVal) ? agentVal : null;
      openSaveTemplateDialog({
        name: title.value.trim().slice(0, 60),
        title: title.value.trim(),
        description: description.value,
        priority: form.elements.priority.value || "normal",
        projectId: proj?.id || null,
        projectName: proj?.name || null,
        shared: Boolean(proj?.shared),
        canShare: Boolean(proj && proj.canEditTasks !== false),
        tagIds: selectedTagIds(tagPicker),
        assignedAgentId,
        workflow: validWf,
      }, {
        onSaved: (savedName) => {
          window.takaToast?.success(`レシピ「${savedName}」を保存しました。`, {
            source: "task-templates",
          });
        },
      });
    };
  }
  mountBoardChoices(form, projects);
  if (!createHost) editor.showModal();
}

function openTemplatePicker({ onApply }) {
  const box = workDialog("テンプレート（定型レシピ）");
  box.classList.add("template-picker-dialog");
  const body = box.querySelector(".work-body");
  let allItems = [];
  let scopeFilter = "all";
  let query = "";

  const workflowTitles = (wf) =>
    wf?.stages?.length
      ? wf.stages.flatMap((st) => st.lanes.map((l) => l.title))
      : (wf?.steps ?? []);
  const workflowPreview = (wf) =>
    wf?.stages?.length
      ? wf.stages.map((st) => st.lanes.length > 1 ? `[${st.lanes.map((l) => l.title).join(" ∥ ")}]` : st.lanes[0]?.title || "").join(" → ")
      : (wf?.steps ?? []).join(" → ");

  function render() {
    const q = query.trim().toLocaleLowerCase();
    const filtered = allItems.filter((item) => {
      if (scopeFilter === "personal" && item.shared) return false;
      if (scopeFilter === "shared" && !item.shared) return false;
      if (!q) return true;
      const hay = [item.name, item.title, item.description, item.projectName, ...workflowTitles(item.workflow)]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase();
      return hay.includes(q);
    });

    const host = body.querySelector(".template-list-host");
    const countEl = body.querySelector(".template-picker-count");
    if (countEl) countEl.textContent = `${filtered.length}件`;
    if (!host) return;
    host.replaceChildren();

    if (!filtered.length) {
      const empty = document.createElement("p");
      empty.className = "template-empty";
      empty.textContent = allItems.length
        ? "条件に一致するレシピはありません。"
        : "まだ保存済みのレシピはありません。作成画面やタスク詳細の「レシピ保存」から登録できます。";
      host.append(empty);
      return;
    }

    for (const item of filtered) {
      const card = document.createElement("article");
      card.className = "template-card";
      card.dataset.templateId = item.id;

      const head = document.createElement("div");
      head.className = "template-card-head";
      const titleEl = document.createElement("strong");
      titleEl.className = "template-card-name";
      titleEl.textContent = item.name;
      head.append(titleEl);

      const badges = document.createElement("div");
      badges.className = "template-card-badges";
      const scopeBadge = document.createElement("span");
      scopeBadge.className = "template-pill " + (item.shared ? "is-shared" : "is-personal");
      scopeBadge.textContent = item.shared ? "共有" : "個人";
      badges.append(scopeBadge);
      if (item.projectName) {
        const projBadge = document.createElement("span");
        projBadge.className = "template-pill";
        projBadge.textContent = item.projectName;
        badges.append(projBadge);
      }
      const wfTitles = workflowTitles(item.workflow);
      if (wfTitles.length) {
        const stepBadge = document.createElement("span");
        stepBadge.className = "template-pill is-workflow";
        stepBadge.textContent = `${wfTitles.length}工程`;
        badges.append(stepBadge);
      }
      if (item.priority === "high") {
        const prioBadge = document.createElement("span");
        prioBadge.className = "template-pill is-high";
        prioBadge.textContent = "優先度 高";
        badges.append(prioBadge);
      }
      head.append(badges);
      card.append(head);

      if (item.title && item.title !== item.name) {
        const subTitle = document.createElement("p");
        subTitle.className = "template-card-title";
        subTitle.textContent = item.title;
        card.append(subTitle);
      }
      if (item.description) {
        const desc = document.createElement("p");
        desc.className = "template-card-desc";
        desc.textContent = item.description.length > 120 ? item.description.slice(0, 120) + "…" : item.description;
        card.append(desc);
      }
      if (wfTitles.length) {
        const flowPreview = document.createElement("p");
        flowPreview.className = "template-card-flow";
        flowPreview.textContent = workflowPreview(item.workflow);
        card.append(flowPreview);
      }

      const actions = document.createElement("div");
      actions.className = "template-card-actions";
      const useBtn = document.createElement("button");
      useBtn.type = "button";
      useBtn.className = "s-primary template-use-btn";
      useBtn.textContent = "このレシピを使う";
      useBtn.onclick = () => {
        box.close();
        onApply?.(item);
      };
      actions.append(useBtn);

      if (item.canManage) {
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "detail-utility-quiet template-edit-btn";
        editBtn.textContent = "編集";
        editBtn.onclick = () => {
          openSaveTemplateDialog({
            id: item.id,
            name: item.name,
            title: item.title || item.name,
            description: item.description || "",
            priority: item.priority || "normal",
            projectId: item.projectId,
            projectName: item.projectName,
            shared: item.shared,
            canShare: Boolean(item.projectId),
            tagIds: item.tagIds || [],
            assignedAgentId: item.assignedAgentId,
            workflow: item.workflow,
          }, {
            onSaved: (savedName, updatedList) => {
              if (Array.isArray(updatedList)) {
                allItems = updatedList;
                render();
              } else {
                void fetchTemplates();
              }
              window.takaToast?.success(`レシピ「${savedName}」を更新しました。`, {
                source: "task-templates",
              });
            },
          });
        };
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "detail-utility-quiet template-delete-btn";
        delBtn.textContent = "削除";
        delBtn.onclick = async () => {
          if (!window.confirm(`レシピ「${item.name}」を削除しますか？`)) return;
          delBtn.disabled = true;
          try {
            const res = await liveBoard.api("templates/" + encodeURIComponent(item.id), "DELETE");
            allItems = res.templates ?? [];
            render();
            window.takaToast?.success(`レシピ「${item.name}」を削除しました。`, {
              source: "task-templates",
            });
          } catch (err) {
            window.takaToast?.error(err.message || "レシピを削除できませんでした。", {
              source: "task-templates",
            });
            delBtn.disabled = false;
          }
        };
        actions.append(editBtn, delBtn);
      }
      card.append(actions);
      host.append(card);
    }
  }

  function buildChrome() {
    body.innerHTML = `<div class="template-picker-controls">
      <input type="search" class="template-search" placeholder="レシピ名・タイトル・工程で検索…" aria-label="レシピを検索">
      <div class="template-scope-tabs" role="group" aria-label="レシピの種別">
        <button type="button" class="template-scope-btn" data-scope="all" aria-pressed="true">すべて</button>
        <button type="button" class="template-scope-btn" data-scope="personal" aria-pressed="false">個人</button>
        <button type="button" class="template-scope-btn" data-scope="shared" aria-pressed="false">共有</button>
        <span class="template-picker-count">0件</span>
      </div>
    </div>
    <div class="template-list-host"></div>`;
    const searchInput = body.querySelector(".template-search");
    searchInput.oninput = () => {
      query = searchInput.value;
      render();
    };
    for (const btn of body.querySelectorAll(".template-scope-btn")) {
      btn.onclick = () => {
        scopeFilter = btn.dataset.scope;
        for (const other of body.querySelectorAll(".template-scope-btn")) {
          other.setAttribute("aria-pressed", String(other === btn));
        }
        render();
      };
    }
  }

  async function fetchTemplates() {
    try {
      const data = await liveBoard.api("templates", "GET");
      if (!box.open) return;
      allItems = data.templates ?? [];
      buildChrome();
      render();
    } catch (err) {
      if (!box.open) return;
      body.innerHTML = `<p role="alert">${escapeHtml(err.message || "テンプレートを取得できませんでした。")}</p>`;
    }
  }
  void fetchTemplates();
}

function openSaveTemplateDialog(seed, { onSaved } = {}) {
  const editing = Boolean(seed.id);
  const box = workDialog(editing ? "レシピを編集" : "レシピとして保存");
  box.classList.add("template-save-dialog");
  const body = box.querySelector(".work-body");
  const stepCount = seed.workflow?.stages?.length
    ? seed.workflow.stages.reduce((sum, st) => sum + (st.lanes?.length ?? 0), 0)
    : (seed.workflow?.steps?.length ?? 0);
  const stepSummary = seed.workflow?.stages?.length
    ? seed.workflow.stages.map((st) => st.lanes.length > 1 ? `[${st.lanes.map((l) => l.title).join(" ∥ ")}]` : st.lanes[0]?.title || "").join(" → ")
    : (seed.workflow?.steps ?? []).join(" → ");
  const tagCount = seed.tagIds?.length ?? 0;
  body.innerHTML = `<form class="template-save-form">
    <label>レシピ名 <small class="required-mark" aria-hidden="true">必須</small>
      <input name="name" required maxlength="60" placeholder="例：週次リリース確認" autocomplete="off">
    </label>
    <label>タスクのタイトル <small class="required-mark" aria-hidden="true">必須</small>
      <input name="title" required maxlength="160" placeholder="タスク作成時に入るタイトル">
    </label>
    <label>作業内容
      <textarea name="description" rows="4" maxlength="10000" placeholder="目的・手順・完了条件など"></textarea>
    </label>
    ${seed.canShare && seed.projectId ? `<label class="template-check-row">
      <input type="checkbox" name="shared"${seed.shared ? " checked" : ""}>
      <span>プロジェクト「${escapeHtml(seed.projectName || "共有プロジェクト")}」で共有する</span>
    </label>` : ""}
    ${stepCount ? `<label class="template-check-row">
      <input type="checkbox" name="includeWorkflow" checked>
      <span>ワークフロー工程（${stepCount}工程：${escapeHtml(stepSummary)}）を含める</span>
    </label>` : ""}
    ${tagCount ? `<label class="template-check-row">
      <input type="checkbox" name="includeTags" checked>
      <span>設定中のタグ（${tagCount}件）を含める</span>
    </label>` : ""}
    <div class="template-save-actions">
      <button type="button" class="detail-utility-quiet" data-cancel-save>キャンセル</button>
      <button type="submit" class="s-primary">${editing ? "変更を保存" : "レシピを保存"}</button>
    </div>
  </form>`;
  const form = body.querySelector("form");
  form.elements.name.value = seed.name || "";
  form.elements.title.value = seed.title || "";
  form.elements.description.value = seed.description || "";
  const submitBtn = form.querySelector('[type="submit"]');
  form.querySelector("[data-cancel-save]").onclick = () => box.close();
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (form.inert) return;
    const name = form.elements.name.value.trim();
    const titleVal = form.elements.title.value.trim();
    if (!name || !titleVal) {
      window.takaToast?.error("レシピ名とタイトルを入力してください。", {
        source: "task-templates",
      });
      return;
    }
    const includeWorkflow = !stepCount || Boolean(form.elements.includeWorkflow?.checked);
    const includeTags = !tagCount || Boolean(form.elements.includeTags?.checked);
    const shared = Boolean(form.elements.shared?.checked);
    const payload = {
      name,
      quick: false,
      title: titleVal,
      description: form.elements.description.value,
      priority: seed.priority || "normal",
      projectId: seed.projectId || null,
      shared,
      tagIds: includeTags && seed.projectId ? (seed.tagIds ?? []) : [],
      assignedAgentId: seed.assignedAgentId || null,
      workflow: includeWorkflow && stepCount ? seed.workflow : null,
    };
    form.inert = true;
    window.takaLoading?.setButtonBusy(submitBtn, true);
    try {
      const res = editing
        ? await liveBoard.api("templates/" + encodeURIComponent(seed.id), "PATCH", payload)
        : await liveBoard.api("templates", "POST", payload);
      box.close();
      onSaved?.(name, res.templates);
    } catch (err) {
      window.takaToast?.error(err.message || "レシピを保存できませんでした。", {
        source: "task-templates",
      });
      form.inert = false;
      window.takaLoading?.setButtonBusy(submitBtn, false);
    }
  };
  form.elements.name.focus({ preventScroll: true });
}
