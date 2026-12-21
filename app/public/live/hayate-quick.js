// The model can propose a brief. Only the active card can submit it.
function installHayateQuick({ dialog, form, field, section, answer, submit, board, feedback, syncSubmit, attachments }) {
  let offer;
  let pending = false;
  let attachmentNote;
  const syncAttachmentNote = () => {
    const count = attachments?.count() ?? 0;
    if (attachmentNote?.isConnected) {
      attachmentNote.hidden = !count;
      attachmentNote.textContent = count ? "画像 " + count + " 枚は非共有で添付します。担当AIに見せるには、作成後のタスク詳細から「AI に共有」を選んでください。" : "";
    }
  };
  form.addEventListener("hayate:attachments", syncAttachmentNote);
  function edited() {
    if (!offer) return;
    feedback.creation("edit");
    offer.turn.answer = "直前の作成案（未登録） " + offer.text;
    offer = undefined;
  }
  function propose({ title, description }, turn, attempted, project) {
    const text = "タイトル：" + title + "\n概要：" + description;
    const card = document.createElement("div");
    card.className = "hayate-task-confirm";
    card.innerHTML = `<div class="hayate-proposal-label">
        ${icon("M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5")}タスク案
      </div>
      <dl class="hayate-task-snapshot">
        <dt class="hayate-title-label">タイトル</dt><dd></dd>
        <dt>概要</dt><dd></dd>
      </dl>
      <h3 class="hayate-proposal-question">この内容でタスクを作成しますか？</h3>
      <div class="hayate-task-choices">
        <button type="button">${actionIcons.add}タスクを作成</button>
        <button type="button">${actionIcons.edit}内容を直す</button>
        <button type="button">今回は作らない</button>
      </div><p role="status" hidden></p>`;
    const snapshot = offer = { text, turn };
    attachmentNote = document.createElement("p");
    attachmentNote.className = "hayate-task-attachment-note";
    const question = card.querySelector(".hayate-proposal-question");
    question.before(attachmentNote);
    const brief = card.querySelector(".hayate-task-snapshot");
    const [heading, overview] = brief.querySelectorAll("dd");
    heading.textContent = title;
    overview.textContent = description;
    if (project?.id) {
      const tag = document.createElement("p");
      tag.className = "hayate-proposal-project";
      tag.textContent = "プロジェクト： " + project.name;
      brief.before(tag);
    }
    turn.answer = "作成案（未登録） " + text;
    const [create, edit, cancel] = card.querySelectorAll("button");
    const status = card.querySelector("[role=status]");
    answer.replaceChildren(card);
    syncAttachmentNote();
    const current = () => dialog.open && !form.inert && !section.inert && liveBoard.boardId() === board &&
      offer === snapshot && card.isConnected;
    cancel.onclick = () => {
      if (!current() || pending) return;
      feedback.creation("cancel");
      offer = undefined;
      answer.textContent = "タスクの作成を見送りました。";
      turn.answer = "利用者が作成を見送りました。再提案は不要です。 " + text;
    };
    edit.onclick = () => {
      if (!current() || pending) return;
      feedback.creation("edit");
      const editor = document.createElement("div");
      editor.className = "hayate-proposal-editor";
      editor.innerHTML = `<label>タイトル<input maxlength="160"></label>
        <label>概要<textarea rows="3" maxlength="3000"></textarea></label>`;
      const titleField = editor.querySelector("input");
      const descriptionField = editor.querySelector("textarea");
      titleField.value = title;
      descriptionField.value = description;
      brief.replaceWith(editor);
      status.hidden = create.hidden = question.hidden = true;
      edit.textContent = "変更を確認";
      editor.oninput = () => { edit.disabled = !titleField.value.trim() || !descriptionField.value.trim(); };
      edit.onclick = () => {
        if (!current() || edit.disabled) return;
        propose({ title: titleField.value.trim(), description: descriptionField.value.trim() }, turn, payload, project);
      };
      titleField.focus();
    };
    // A lost response may mean the server has already saved this proposal.
    // Keep the registration key through edits so changed text yields a conflict.
    let savedTask;
    let savedAttachments = false;
    let payload = attempted && { ...attempted, title, quickText: description };
    create.onclick = async () => {
      if (!current() || pending || create.hidden) return;
      // Reuse the exact request after a lost response, even if preferences change.
      payload ??= {
        title, quickText: description, requestId: crypto.randomUUID(), sourceBoardId: board, ...quickRoutingPreference(),
        ...(project?.id ? { projectId: project.id } : {}),
      };
      create.disabled = edit.disabled = cancel.disabled = field.readOnly = submit.disabled = pending = true;
      attachments?.lock(true);
      status.textContent = savedTask ? "画像を保存しています…" : "タスクを登録しています…";
      status.hidden = false;
      try {
        if (!savedTask) savedTask = await liveBoard.api("requests", "POST", payload);
        if (!current()) return;
        const saved = savedTask;
        if (attachments?.count()) {
          status.textContent = "画像を保存しています…";
          const pendingImages = attachments.count();
          try {
            await attachments.save(saved.id, current);
          } finally {
            savedAttachments ||= attachments.count() < pendingImages;
          }
        }
        if (!current()) return;
        feedback.creation("save");
        const loaded = await liveBoard.sync(true).catch(() => false);
        if (!current()) return;
        offer = undefined;
        const number = liveBoard.overview()?.tasks.find(t => t.id === saved.id)?.number;
        const heading = document.createElement("h3");
        heading.textContent = "タスクを作成しました" + (number ? "　#" + number : "");
        turn.answer = heading.textContent + " " + text;
        const detail = document.createElement("a");
        detail.href = loaded ? link(saved, currentPage === "todo" ? "todo" : "tasks")
          : "/" + link(saved, "tasks");
        detail.textContent = "作成したタスクを見る";
        const result = document.createElement("div");
        result.setAttribute("role", "status");
        result.append(heading);
        if (savedAttachments) {
          const sharing = document.createElement("p");
          sharing.className = "hayate-task-attachment-note";
          sharing.textContent = "画像は非共有で保存しました。担当AIに見せるには、タスク詳細で「AI に共有」を選んでください。";
          result.append(sharing);
        }
        result.append(detail);
        answer.replaceChildren(result);
      } catch (cause) {
        if (current()) {
          feedback.creation("error");
          if (savedTask) {
            edit.hidden = cancel.hidden = true;
            create.textContent = "残りの添付を再確認";
            status.textContent = "タスクは作成済みです。画像を保存できませんでした。添付を外すか、もう一度お試しください。";
            const detail = document.createElement("a");
            detail.href = link(savedTask, "tasks");
            detail.textContent = "作成したタスクを見る";
            status.append(" ", detail);
          } else {
            status.textContent = cause instanceof TypeError
              ? "通信に失敗しました。接続を確認してもう一度お試しください。" : cause.message;
          }
        }
      } finally {
        pending = field.readOnly = create.disabled = edit.disabled = cancel.disabled = false;
        attachments?.lock(false);
        syncSubmit();
      }
    };
  }
  return { edited, propose };
}
