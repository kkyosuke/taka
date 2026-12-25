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
function editRequest(projects, task, parentId, createHost) {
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
  const optional = fromMobileAdd ? "" : " <small>任意</small>";
  editor.innerHTML = `<form>
    ${fromMobileAdd ? "" : `<header><img src="/brand/icon.svg" width="40" height="40" alt="">
      <h2 id="request-heading" ${focusHeading ? 'tabindex="-1" autofocus' : ""}>${task ? "依頼を編集" : parentId ? "サブタスクを追加" : "AI にタスクを依頼"}</h2>
      <button type="button" aria-label="閉じる">${icon("M6 6l12 12M18 6 6 18")}</button>
    </header>`}
    <div data-detailed-fields>
    <label>タイトル${fromMobileAdd ? ' <small class="required-mark" aria-hidden="true">必須</small>' : ""}<input aria-label="タイトル" required autocomplete="off" name="title" maxlength="160" placeholder="例　今週の変更をレビュー" ${focusHeading || fromMobileAdd ? "" : "autofocus"}></label>
    <label>作業内容${optional}<textarea name="description" rows="3" maxlength="10000" placeholder="目的、進め方、期待する成果など"></textarea></label>
    ${fromMobileAdd || task ? '<div class="request-plan" role="group" aria-label="分類と予定">' : ""}
    <label>プロジェクト${optional}<select name="projectId"><option value="">タグなし</option></select></label>
    ${task ? "" : `<label>担当${optional}<select name="assignedAgentId"><option value="">指定しない</option></select></label>`}
    ${task?.quickRequest && !task.quickProjectLocked && !task.projectId
      ? '<label class="request-unclassified"><input type="checkbox" name="keepUnclassified"><span>未分類のままにする（AIで分類しない）</span></label>' : ""}
    <div class="plan-inputs">
      <label>${task ? '<span class="request-plan-caption">優先度</span>' : "優先度"}<select name="priority"></select></label>
      <label>${task ? '<span class="request-plan-caption">期限 <small>日本時間</small></span>' : '期限 <small>日本時間</small>'}<input type="date" name="dueOn" max="9999-12-31"></label>
    </div>
    ${fromMobileAdd || task ? "</div>" : ""}
    <details class="task-links" ${parentId || task?.parentId || task?.dependencyIds.length ? "open" : ""}>
      <summary>${icon("M5 3h6v6H5zM8 9v8h5M13 14h6v6h-6z")}親タスク・先行タスク<span class="link-count" hidden></span>${arrow}</summary>
      <label>親タスク<select name="parentId"><option value="">なし</option></select></label>
      <fieldset><legend>先行タスク</legend><small>すべて完了すると着手できます。</small><div class="prerequisites"></div></fieldset>
    </details>
    ${!task && !parentId ? `<label>受付方法<select name="intake"><option value="">通常の依頼</option><option value="true">AI に担当の振り分けを依頼</option></select></label>` : ""}
    <p>${task?.assignedToOwner ? "完了するまで編集できます。" : "着手または完了するまで編集できます。"}</p>
    </div>
    <p role="alert" hidden></p>
    <footer><button type="button">キャンセル</button>
      <button type="submit">${task ? "変更を保存" : "依頼を登録"}</button>
    </footer>
  </form>`;
  if (!createHost) document.body.append(editor);
  const form = editor.querySelector("form");
  const { title, description, projectId } = form.elements;
  const error = form.querySelector('[role="alert"]');
  const attempts = draft?.attempts ?? new Map();
  title.value = task?.title ?? draft?.detailed?.title ?? seeded?.title ?? "";
  description.value = task?.description ?? draft?.detailed?.description ?? seeded?.description ?? "";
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
  let manualAssignee = draft?.detailed?.manualAssignee ?? false;
  if (assignee) {
    for (const a of liveBoard.availableAgents()) assignee.add(new Option(a.name, a.id));
    if (!parentId) assignee.add(new Option("自分", "__owner__"));
    assignee.value = draft?.detailed?.agentId ?? "";
    assignee.addEventListener("change", () => { manualAssignee = true; });
    function suggestAgent() {
      if (manualAssignee || form.elements.intake?.value) return;
      const id = projects.find(p => p.id === projectId.value)?.defaults?.agentId;
      assignee.value = liveBoard.availableAgents().some(a => a.id === id) ? id : "";
      assignee.onchange();
    }
    projectId.addEventListener("change", suggestAgent);
    assignee.onchange = () => {
      if (assignee.value && form.elements.intake) {
        form.elements.intake.value = "";
        form.elements.intake.syncChoice?.();
      }
      if (assignee.value === "__owner__" && form.elements.parentId.value) {
        form.elements.parentId.value = "";
        form.elements.parentId.syncChoice?.();
      }
    };
    if (form.elements.intake) form.elements.intake.onchange = () => {
      if (form.elements.intake.value) {
        assignee.value = "";
        assignee.syncChoice?.();
        assignee.onchange();
      }
    };
    assignee.onchange();
    suggestAgent();
  }
  function populateLinks() {
    const parents = document.createDocumentFragment();
    const prerequisites = document.createDocumentFragment();
    const candidates = [];
    const selected = new Set(task?.dependencyIds ?? draft?.detailed?.dependencyIds);
    for (const row of rows) {
      const t = row.raw;
      if (t.id === task?.id || t.assignedToOwner || (t.scheduleId && t.status === "pending")) continue;
      const label = taskCode(row) + " " + t.title;
      const canParent = !["completed", "cancelled"].includes(t.status);
      const checked = selected.has(t.id);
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
    if (!prerequisites.childElementCount)
      prerequisites.textContent = "選択できるタスクはありません";
    form.querySelector(".prerequisites").append(prerequisites);
    form.elements.parentId.append(parents);
    form.elements.parentId.value = task?.parentId ?? parentId ?? draft?.detailed?.parentId ?? "";
    const links = form.querySelector(".task-links");
    const count = links.querySelector(".link-count");
    function updateLinks() {
      const parentId = form.elements.parentId.value;
      if (parentId && assignee?.value === "__owner__") {
        assignee.value = "";
        assignee.syncChoice?.();
      }
      if (task?.assignedToOwner) {
        form.elements.parentId.value = "";
        form.elements.parentId.disabled = true;
      }
      for (const { input, parent, label } of candidates) {
        const isParent = parentId === input.value;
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
      count.hidden = !total;
      count.textContent = total ? total + "件" : "";
    }
    links.addEventListener("change", updateLinks);
    updateLinks();
    form.elements.parentId.refreshChoice?.();
  }
  const deps = () => [...form.querySelectorAll('input[name="dependency"]:checked')].map((el) => el.value);
  const choice = form.elements.keepUnclassified;
  if (choice) {
    choice.onchange = () => {
      if (choice.checked) { projectId.value = ""; projectId.syncChoice(); }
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
    .querySelectorAll('header button[type="button"], footer button[type="button"]')
    .forEach((b) => (b.onclick = cancel));
  enableVoice(description, description.closest("label").parentElement, true);
  const drawing = task ? null : attachDrawing(form);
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
      draft.detailed = {
        agentId: assignee.value, manualAssignee,
        title: title.value, description: description.value, projectId: projectId.value,
        dueOn: form.elements.dueOn.value, priority: form.elements.priority.value,
        parentId: form.elements.parentId.value, intake: form.elements.intake?.value,
        dependencyIds: deps(),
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
      if (assignee?.value === "__owner__") payload.assignedToOwner = true;
      else if (assignee?.value) payload.assignedAgentId = assignee.value;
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
      if (attachment) {
        try { await attachment(saved.id); }
        catch (error) { alert("依頼は登録済みです。画像の添付・共有を確認できません。詳細から確認してください。"); }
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
      error.textContent =
        cause instanceof TypeError
          ? task ? "通信に失敗しました。接続を確認してもう一度お試しください。"
            : "通信に失敗しました。同じ内容で再送できます。内容を変更すると別の依頼になります。"
          : cause.message;
      error.hidden = false;
    }
  };
  mountBoardChoices(form, projects);
  if (!createHost) editor.showModal();
}
