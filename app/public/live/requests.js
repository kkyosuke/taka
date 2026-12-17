// The draft stays outside the periodically refreshed board and task detail.
function editRequest(projects, task) {
  const editor = document.createElement("dialog");
  editor.id = "request-editor";
  editor.setAttribute("aria-labelledby", "request-heading");
  editor.innerHTML = `<form>
    <header><img src="/brand/icon.svg" width="40" height="40" alt="">
      <h2 id="request-heading">${task ? "依頼を編集" : "AI にタスクを依頼"}</h2>
      <button type="button" aria-label="閉じる">${icon("M6 6l12 12M18 6 6 18")}</button>
    </header>
    <label>タイトル<input required autocomplete="off" name="title" maxlength="160" placeholder="例　今週の変更をレビュー" autofocus></label>
    <label>作業内容 <small>任意</small><textarea name="description" rows="5" maxlength="10000" placeholder="目的、進め方、期待する成果など"></textarea></label>
    <label>プロジェクト <small>任意</small><select name="projectId"><option value="">タグなし</option></select></label>
    <p>AI が MCP で引き受けるまで、依頼内容を変更できます。</p>
    <p role="alert" hidden></p>
    <footer><button type="button">キャンセル</button>
      <button type="submit">${task ? "変更を保存" : "依頼を登録"}</button>
    </footer>
  </form>`;
  document.body.append(editor);
  const form = editor.querySelector("form");
  const { title, description, projectId } = form.elements;
  const error = form.querySelector('[role="alert"]');
  const requestId = task ? null : crypto.randomUUID();
  title.value = task?.title ?? "";
  description.value = task?.description ?? "";
  for (const project of projects)
    projectId.add(new Option(project.name, project.id));
  const selected = task ? task.projectId : $("#project-filter").value;
  if (task?.projectId && !projects.some((p) => p.id === selected))
    projectId.add(
      new Option(task.projectName + "（アーカイブ済み）", selected),
    );
  if (selected && selected !== "none") projectId.value = selected;
  const cancel = () => {
    if (form.inert) return;
    editor.close();
    if (task) liveBoard.sync(true);
  };
  form
    .querySelectorAll('button[type="button"]')
    .forEach((b) => (b.onclick = cancel));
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
  title.oninput = () => title.setCustomValidity("");
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (form.inert) return;
    if (!title.value.trim()) {
      title.setCustomValidity("タイトルを入力してください。");
      title.reportValidity();
      return;
    }
    form.inert = true;
    error.hidden = true;
    const payload = {
      title: title.value,
      description: description.value,
      ...(task && task.projectId === (projectId.value || null)
        ? {}
        : { projectId: projectId.value || null }),
    };
    try {
      const saved = task
        ? await liveBoard.api("requests/" + task.id, "PATCH", {
            ...payload,
            requestVersion: Date.parse(task.requestUpdatedAt),
          })
        : await liveBoard.api("requests", "POST", { ...payload, requestId });
      const loaded = await liveBoard.sync(true);
      if (!editor.open) return;
      editor.close();
      if (!task) {
        history.pushState({ from: "tasks" }, "", link(saved, "tasks"));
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
  editor.showModal();
}
