// A manual popover keeps the courier above the native sheet, even when its body scrolls.
function startTaskDelivery(card, companion) {
  const courier = document.createElement("div");
  if (!courier.showPopover) return;
  courier.className = "hayate-delivery";
  courier.popover = "manual";
  courier.setAttribute("aria-hidden", "true");
  courier.innerHTML = loadingFlight(companion);
  card.append(courier);
  function place() {
    const top = card.offsetTop;
    // On a short screen, use the free space in the sheet header.
    const size = Math.min(132, Math.max(48, top - 22));
    courier.style.width = size + "px";
    courier.style.top = (top >= 70 ? top - size - 8 : top + 6) + "px";
    courier.classList.toggle("compact", top < 70);
  }
  place();
  try { courier.showPopover(); }
  catch { courier.remove(); return; }
  window.addEventListener("resize", place);
  return {
    async deliver() {
      if (!courier.isConnected || reducedMotion.matches || document.hidden) return;
      // Start pickup at the current point of the lap, even for a fast response.
      const bird = courier.querySelector(".flight-bird");
      const start = getComputedStyle(bird).transform;
      const profile = bird.querySelector("[data-companion-image=profile]");
      const facing = getComputedStyle(profile).transform;
      const opacity = Number(getComputedStyle(profile).opacity);
      courier.dataset.carrying = "";
      const pickup = { duration:180, easing:"ease-out" };
      bird.animate([{transform:start},{transform:"scale(1.18)"}], pickup);
      profile.animate([{opacity,transform:facing},{opacity:0,transform:facing}], pickup);
      bird.lastElementChild.animate([{opacity:1-opacity},{opacity:1}], pickup);
      // Both top-layer elements use viewport coordinates. Move the real
      // dialog to the bird's feet, then keep the same grip throughout takeoff.
      const sheet = card.getBoundingClientRect();
      const origin = courier.getBoundingClientRect();
      const gripX = origin.left + origin.width / 2 - sheet.left - sheet.width / 2;
      const gripY = origin.top + origin.height / 2 - sheet.top - sheet.height / 2;
      const width = origin.width * .43;
      const path = [
        { offset:.42, x:0, y:6, scale:1 },
        { offset:.58, x:-12, y:0, scale:1 },
        { offset:.8, x:-innerWidth*.25, y:-origin.top*.35, scale:.78 },
        { offset:1, x:-origin.right, y:-origin.top*.7, scale:.48 },
      ];
      const timing = { duration:800, fill:"forwards" };
      // Face forward during pickup, then turn the selected companion toward
      // the task list. Flip only the profile, never the text on the sheet.
      const turn = { ...timing, duration:timing.duration * .45, delay:timing.duration * .55 };
      profile.animate([
        { opacity:1, transform:"scaleX(-.8)" },
        { opacity:1, transform:"rotate(12deg) scaleX(-1)" },
      ], turn);
      bird.lastElementChild.animate([{ opacity:0 }, { opacity:0 }], turn);
      const flight = courier.animate([
        { transform:"none", easing:"ease-in-out" },
        ...path.map(({offset,x,y,scale}) => ({
          offset, transform:"translate("+x+"px,"+y+"px) scale("+scale+")",
        })),
      ], timing);
      flight.id = "hayate-task-delivery";
      const fold = card.animate([
        { transform:"none", easing:"ease-in-out" },
        ...path.map(({offset,x,y,scale}) => ({
          offset, transform:"translate("+(gripX+x)+"px,"+(gripY+y+origin.height*.28*scale)+"px) " +
            "rotate(7deg) scale("+width*scale/sheet.width+","+width*.72*scale/sheet.height+")",
        })),
      ], timing);
      fold.id = "hayate-sheet-delivery";
      await Promise.allSettled([flight.finished, fold.finished]);
    },
    remove() {
      window.removeEventListener("resize", place);
      courier.remove();
    },
  };
}

// The model can propose a brief. Only the active card can submit it.
function installHayateQuick({ companion, dialog, form, field, section, answer, submit, board, feedback, syncSubmit, attachments, onTaskCreated }) {
  const placeholder = field.placeholder;
  // A lost response may mean this task already exists. Reuse the same
  // registration key if a reply revises it before the next attempt.
  let registration;
  let pending = false;
  function syncAttachmentNote() {
    // Keep the sheet and its action buttons stationary while files are saved.
    const card = answer.querySelector(".hayate-task-confirm");
    if (pending || !card || card.hasAttribute("data-review") || card.hasAttribute("data-live")) return;
    const note = card.querySelector(".hayate-task-attachment-note");
    const images = card.querySelector(".hayate-confirm-images");
    const choices = attachments.choices();
    const count = attachments.count();
    images.hidden = note.hidden = !choices.length;
    images.replaceChildren(...choices);
    note.textContent = count
      ? "画像" + count + "枚" + (attachmentSharing.notice ? "を" + attachmentSharing.notice : "を担当 AI と引き継ぎ先に共有")
      : "下書き ・ この案には添付しません";
  }
  form.addEventListener("hayate:attachments", syncAttachmentNote);
  function clear() {
    field.placeholder = placeholder;
    registration = undefined;
  }
  function propose({ title, description, startAt, dueOn, priority }, turn, project, review, output = answer) {
    // A live card is independent of any text draft, attachments and retry key.
    const isLive = output !== answer;
    let liveRegistration;
    if (!review && !isLive) field.placeholder = "修正点を返信";
    const briefText = "タイトル：" + title + "\n概要：" + description;
    let text = briefText;
    const paper = icon("M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M14 3v5h5M9 14l2 2 4-4");
    // Keep the document icon, title and dimensions in all three states.
    function taskRow(tag, label, mark) {
      const row = document.createElement(tag);
      row.className = "hayate-task-row";
      row.innerHTML = `${paper}<small></small><strong></strong>${mark}`;
      row.querySelector("small").textContent = label;
      row.querySelector("strong").textContent = title;
      return row;
    }
    const preview = taskRow("button", "タスク案を確認", arrow);
    preview.type = "button";
    preview.setAttribute("aria-haspopup", "dialog");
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
        ${review ? "" : `<fieldset class="hayate-plan">
          <legend>日程 <small>日本時間・開始時刻の省略時は00:00</small></legend>
          <div>
            <label>開始日<input type="date" name="startDate" max="9999-12-31"></label>
            <label>開始時刻<input type="time" name="startTime"></label>
            <label>期限<input type="date" name="dueOn" max="9999-12-31"></label>
            <label>優先度<select name="priority"></select></label>
          </div>
        </fieldset>`}
        <p class="hayate-task-attachment-note" hidden></p>
        <div class="hayate-confirm-images" hidden></div>
      </div>
      <div role="status"></div>
      <h3 class="hayate-proposal-question">この内容でタスクを作成しますか？</h3>
      <div class="hayate-task-choices">
        <button type="button" data-swipe-create>${actionIcons.add}タスクを作成</button>
        <button type="button">今回は作らない</button>
      </div>`;
    const question = card.querySelector(".hayate-proposal-question");
    const brief = card.querySelector(".hayate-task-snapshot");
    const [heading, overview] = brief.querySelectorAll("dd");
    heading.textContent = title;
    overview.textContent = description;
    if (project) {
      const tag = document.createElement("p");
      tag.className = "hayate-proposal-project";
      tag.append(project.makeIcon(), project.id ? "プロジェクト： " + project.name : "未設定");
      if (!project.id) tag.title = "プロジェクト未設定";
      if (project.id) brief.before(tag);
      else card.querySelector(".hayate-proposal-close").before(tag);
    }
    const back = card.querySelector(".hayate-proposal-close");
    const [create, cancel] = card.querySelectorAll(".hayate-task-choices button");
    const status = card.querySelector("[role=status]");
    const plan = card.querySelector(".hayate-plan");
    function readPlan() {
      const { startDate, startTime, dueOn, priority } = plan.elements;
      const check = validateRequestStartInputs(plan.elements);
      status.textContent = check.error || "";
      create.disabled = Boolean(check.error);
      if (check.error) return;
      text = briefText + "\n開始：" + (startDate.value ? startDate.value + " " + (startTime.value || "00:00") : "未設定") +
        "（日本時間） 期限：" + (dueOn.value || "未設定") + " 優先度：" + priorityLabels[priority.value];
      turn.answer = "作成案（未登録） " + text;
      return { startAt: check.value, dueOn: dueOn.value || null, priority: priority.value };
    }
    if (review) {
      card.dataset.review = "";
      card.addEventListener("close", () => card.remove(), { once:true });
      answer.append(card);
    } else {
      if (isLive) card.dataset.live = "";
      output.replaceChildren(preview, card);
      const start = window.takaTaskStart.formatJstParts(startAt);
      plan.elements.startDate.value = start.date;
      plan.elements.startTime.value = start.time;
      plan.elements.dueOn.value = dueOn ?? "";
      for (const [value, label] of Object.entries(priorityLabels))
        plan.elements.priority.add(new Option(label, value));
      plan.elements.priority.value = priority ?? "normal";
      mountBoardChoices(plan);
      // Partial native fields can change validity without changing their value.
      plan.oninput = plan.onchange = plan.onkeyup = plan.onfocusout = readPlan;
      readPlan();
      if (!isLive) syncAttachmentNote();
    }
    const current = () => dialog.open && !form.inert && !section.inert && liveBoard.boardId() === board &&
      answer.contains(card) && (isLive || !field.value.trim());
    function openProposal() {
      if (current() && !pending && !attachments.busy() && !card.open) card.showModal();
      else if (review) card.remove();
    }
    preview.onclick = openProposal;
    back.onclick = () => card.close();
    card.oncancel = event => {
      event.stopPropagation();
      if (pending) event.preventDefault();
    };
    let savedTask;
    let savedAttachments = false;
    function finish(row) {
      const result = document.createElement("div");
      result.setAttribute("role", "status");
      result.append(row);
      if (savedAttachments) {
        const sharing = document.createElement("p");
        sharing.className = "hayate-task-attachment-note";
        sharing.textContent = "画像をタスクに添付しました。";
        sharing.insertAdjacentHTML("afterbegin", icon("M5 12l4 4L19 6"));
        result.append(sharing);
      }
      card.close();
      // Draft buttons are reused. Release their link to the previous proposal and saved files.
      card.querySelector(".hayate-confirm-images").replaceChildren();
      output.replaceChildren(result);
    }
    cancel.onclick = () => {
      if (!current() || !card.open || pending || savedTask) return;
      if (review) return card.close();
      feedback.creation("cancel");
      if (!isLive) attachments.deferAll();
      clear();
      const skipped = taskRow("div", "作成を見送りました", actionIcons.close);
      skipped.dataset.outcome = "skipped";
      finish(skipped);
      turn.notify?.("画面でタスクの作成を見送りました。");
      turn.answer = "利用者が作成を見送りました。再提案は不要です。 " + text;
    };
    create.onclick = async () => {
      if (!current() || !card.open || pending) return;
      const schedule = plan && !savedTask ? readPlan() : null;
      if (plan && !savedTask && !schedule) return;
      if (plan) plan.inert = true;
      back.disabled = create.disabled = cancel.disabled = field.readOnly = submit.disabled = pending = true;
      attachments.lock(true);
      showHayateThinking(status, companion, savedTask ? "画像を保存中" : "登録中");
      status.scrollIntoView({ block: "nearest" });
      const courier = startTaskDelivery(card, companion);
      try {
        if (review) {
          const { id, title: original, url } = review.item;
          savedTask = await liveBoard.api("github-reviews/task", "POST", {
            boardId: board, id, title: original, url, ...(project?.id ? { projectId: project.id } : {}),
          });
        } else if (!savedTask) {
          const newRegistration = () => ({
            requestId: crypto.randomUUID(), sourceBoardId: board, ...quickRoutingPreference(),
            ...(project?.id ? { projectId: project.id } : {}),
          });
          const request = isLive ? (liveRegistration ??= newRegistration()) : (registration ??= newRegistration());
          savedTask = await liveBoard.api("requests", "POST", { ...request, title, quickText: description, ...schedule });
          clear();
          turn.answer = "タスクを作成しました。 " + text;
        }
        if (!current()) return;
        const saved = savedTask;
        if (!review && !isLive && attachments.count()) {
          showHayateThinking(status, companion, "画像を保存中");
          const pendingImages = attachments.count();
          try {
            await attachments.save(saved.id, current);
          } finally {
            savedAttachments ||= attachments.count() < pendingImages;
          }
        }
        if (!current()) return;
        if (!review) feedback.creation("save");
        const loaded = await liveBoard.sync(true).catch(() => false);
        if (!current()) return;
        status.textContent = "作成しました";
        await courier?.deliver().catch(() => {});
        if (!current()) return;
        const syncedTask = liveBoard.overview()?.tasks.find(t => t.id === saved.id);
        const createdCtx = typeof hayateContextFromTask === "function"
          ? hayateContextFromTask(syncedTask || {
              id: saved.id,
              number: saved.number,
              title: saved.title || title,
              status: saved.status || "pending",
              description: saved.description || description,
              startAt: saved.startAt,
              dueOn: saved.dueOn,
              priority: saved.priority,
              projectId: project?.id || "",
              projectName: project?.name || "",
              blockedBy: [],
            })
          : null;
        if (review) {
          card.close();
          if (createdCtx?.number) onTaskCreated?.(createdCtx);
          review.saved(saved);
          return;
        }
        const number = syncedTask?.number ?? saved.number;
        const heading = "タスクを作成しました" + (number ? " #" + number : "");
        turn.answer = heading + " " + text;
        const detail = taskRow("a", heading, icon("M5 12.5l4.5 4.5L19 7"));
        detail.dataset.outcome = "created";
        detail.setAttribute("aria-label", heading + " " + title + " 作成したタスクを見る");
        detail.href = loaded ? link(saved, currentPage === "todo" ? "todo" : "tasks")
          : "/app" + link(saved, "tasks");
        finish(detail);
        if (createdCtx) onTaskCreated?.(createdCtx);
        turn.notify?.("画面での操作結果：" + heading);
      } catch (cause) {
        if (current()) {
          if (review && (cause.status === 403 || cause.status === 409)) {
            card.close();
            review.invalid(cause);
            return;
          }
          if (!review) feedback.creation("error");
          if (savedTask) {
            create.removeAttribute("data-swipe-create");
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
        courier?.remove();
        if (plan && !savedTask) plan.inert = false;
        pending = field.readOnly = back.disabled = create.disabled = cancel.disabled = false;
        attachments.lock(false);
        syncAttachmentNote();
        syncSubmit();
      }
    };
    if (review) openProposal();
  }
  return { clear, propose };
}
