// The model can propose a brief. Only the active card can submit it.
function installHayateQuick({ dialog, form, field, section, answer, submit, board, feedback, syncSubmit, attachments }) {
  const placeholder = field.placeholder;
  // A lost response may mean this task already exists. Reuse the same
  // registration key if a reply revises it before the next attempt.
  let registration;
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
  function clear() {
    field.placeholder = placeholder;
    registration = undefined;
  }
  function propose({ title, description }, turn, project) {
    field.placeholder = "修正点を返信";
    const text = "タイトル：" + title + "\n概要：" + description;
    const paper = icon("M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M14 3v5h5M9 14l2 2 4-4");
    const preview = document.createElement("button");
    preview.type = "button";
    preview.className = "hayate-task-trigger";
    preview.setAttribute("aria-haspopup", "dialog");
    preview.innerHTML = `${paper}<small>タスク案を確認</small><strong></strong>${arrow}`;
    preview.querySelector("strong").textContent = title;
    const card = document.createElement("dialog");
    card.className = "hayate-task-confirm";
    card.setAttribute("aria-label", "タスク案の確認");
    card.setAttribute("closedby", "any");
    card.innerHTML = `<div class="hayate-proposal-label">
        ${paper}タスク案
        <button type="button" class="hayate-proposal-close" aria-label="チャットに戻る" autofocus>${actionIcons.close}</button>
      </div>
      <div class="hayate-proposal-body">
        <dl class="hayate-task-snapshot">
          <dt class="hayate-title-label">タイトル</dt><dd></dd>
          <dt>概要</dt><dd></dd>
        </dl>
        <p role="status" hidden></p>
      </div>
      <h3 class="hayate-proposal-question">この内容でタスクを作成しますか？</h3>
      <div class="hayate-task-choices">
        <button type="button">${actionIcons.add}タスクを作成</button>
        <button type="button">今回は作らない</button>
      </div>`;
    attachmentNote = document.createElement("p");
    attachmentNote.className = "hayate-task-attachment-note";
    const question = card.querySelector(".hayate-proposal-question");
    const brief = card.querySelector(".hayate-task-snapshot");
    brief.after(attachmentNote);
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
    const [back, create, cancel] = card.querySelectorAll("button");
    const status = card.querySelector("[role=status]");
    answer.replaceChildren(preview, card);
    syncAttachmentNote();
    const current = () => dialog.open && !form.inert && !section.inert && liveBoard.boardId() === board &&
      answer.contains(card) && !field.value.trim();
    preview.onclick = () => {
      if (current() && !pending && !card.open) card.showModal();
    };
    back.onclick = () => card.close();
    card.oncancel = event => {
      event.stopPropagation();
      if (pending) event.preventDefault();
    };
    cancel.onclick = () => {
      if (!current() || !card.open || pending) return;
      feedback.creation("cancel");
      card.close();
      clear();
      answer.textContent = "タスクの作成を見送りました。";
      turn.answer = "利用者が作成を見送りました。再提案は不要です。 " + text;
    };
    let savedTask;
    let savedAttachments = false;
    create.onclick = async () => {
      if (!current() || !card.open || pending) return;
      back.disabled = create.disabled = cancel.disabled = field.readOnly = submit.disabled = pending = true;
      attachments?.lock(true);
      status.textContent = savedTask ? "画像を保存しています…" : "タスクを登録しています…";
      status.hidden = false;
      try {
        if (!savedTask) {
          registration ??= {
            requestId: crypto.randomUUID(), sourceBoardId: board, ...quickRoutingPreference(),
            ...(project?.id ? { projectId: project.id } : {}),
          };
          savedTask = await liveBoard.api("requests", "POST", { ...registration, title, quickText: description });
          clear();
          turn.answer = "タスクを作成しました。 " + text;
        }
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
        card.close();
        answer.replaceChildren(result);
      } catch (cause) {
        if (current()) {
          feedback.creation("error");
          if (savedTask) {
            question.hidden = cancel.hidden = true;
            preview.querySelector("small").textContent = "添付を再確認";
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
          status.scrollIntoView({ block: "nearest" });
        }
      } finally {
        pending = field.readOnly = back.disabled = create.disabled = cancel.disabled = false;
        attachments?.lock(false);
        syncSubmit();
      }
    };
  }
  return { clear, propose };
}
