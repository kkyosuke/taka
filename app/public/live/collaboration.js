// Human decisions stay separate from ordinary replies and result approvals.
function renderWorkInbox(waiting) {
  const box = $("#work-inbox");
  const pending = rows.filter((r) => r.raw?.pendingProposal || r.raw?.pendingFollowup);
  const queued = rows.filter(r => awaitsAgentResume(r.raw));
  const queue = $("#work-queue");
  queue.hidden = !queued.length;
  const delayed = (r) => r.raw.resumeOverdue || r.raw.stalled;
  const overdue = queued.filter(delayed).length;
  const content =
    `<summary>AI の再開待ち　${queued.length}件${overdue ? ` <span>1時間以上 ${overdue}件</span>` : ""}</summary>` +
    queued
      .map(
        (r) =>
          `<a href="${link(r, "todo")}">${r.title}<small>${names[r.a]} · ${r.time}${delayed(r) ? " <span>応答なし</span>" : ""}</small></a>`,
      )
      .join("");
  if (queue.dataset.key !== content) {
    queue.innerHTML = content;
    queue.dataset.key = content;
  }
  box.hidden = !pending.length;
  if (!pending.length) {
    box.replaceChildren();
    box.open = false;
    delete box.dataset.key;
    return 0;
  }
  if (!box.dataset.key) box.open = !waiting;
  const html =
    `<summary>判断が必要な提案 <b>${pending.length}</b></summary>` +
    pending
      .map(
        (r) => `<div>
      <a href="${link(r, "todo")}">${taskCode(r)}　${r.title}</a>
      ${r.raw.pendingProposal ? `<button type="button" class="detail-utility-action" data-view-work="${escapeHtml(r.id)}">提案を見る</button>` : ""}
      ${r.raw.pendingFollowup ? `<a class="detail-utility-action" href="${link(r, "todo")}">次の依頼案</a>` : ""}
    </div>`,
      )
      .join("");
  if (box.dataset.key !== html) {
    box.innerHTML = html;
    box.dataset.key = html;
  }
  return pending.length;
}

function artifactButton(task) {
  return task?.artifactCount
    ? `<button type="button" class="artifact-open" data-artifacts="${escapeHtml(task.id)}">成果物を見る　${task.artifactCount}件</button>`
    : "";
}

function previewElement(file, path) {
  const html = file.media === "text/html";
  const element = document.createElement(html ? "iframe" : "img");
  if (html) {
    element.title = file.name + " のプレビュー";
    element.setAttribute("sandbox", "");
  } else element.alt = file.name;
  element.referrerPolicy = "no-referrer";
  element.src = path;
  return element;
}

function workDialog(title) {
  const box = document.createElement("dialog");
  box.className = "work-dialog";
  box.setAttribute("aria-label", title);
  box.innerHTML = `<header><h2>${escapeHtml(title)}</h2><button class="detail-utility-quiet icon-button" type="button" aria-label="閉じる" title="閉じる">${actionIcons.close}</button></header>
    <div class="work-body" role="status">読み込み中…</div>`;
  box.querySelector("button").onclick = () => box.close();
  box.onclose = () => box.remove();
  document.body.append(box);
  box.showModal();
  return box;
}

async function showArtifacts(button) {
  const id = button.dataset.artifacts;
  const form = button.closest("article.card, .w-feed")?.querySelector("form.reply");
  const box = workDialog("成果物");
  const body = box.querySelector(".work-body");
  const base = "/api/tasks/" + encodeURIComponent(id) + "/attachments";
  const list = document.createElement("select");
  list.setAttribute("aria-label", "成果物を選ぶ");
  const preview = document.createElement("div");
  preview.className = "attachment-preview";
  const more = document.createElement("button");
  more.type = "button";
  more.className = "detail-utility-quiet";
  more.textContent = "さらに読み込む";
  const files = [];
  const compare = document.createElement("button");
  compare.className = "detail-utility-action";
  compare.textContent = "変更前と比較";
  compare.hidden = true;
  const annotate = document.createElement("button");
  annotate.type = "button";
  annotate.className = "detail-utility-action revision-start";
  const annotationLabel = actionIcons.edit + "修正箇所を書き込む";
  annotate.onclick = () => revisionImages.edit(form, files[list.selectedIndex], box);
  const actions = document.createElement("div");
  actions.className = "artifact-actions";
  actions.append(compare, annotate);
  const before = document.createElement("select");
  before.setAttribute("aria-label", "比較元の成果物");
  before.hidden = true;
  const scrubber = document.createElement("div");
  scrubber.className = "comparison-slider";
  scrubber.innerHTML = `<button type="button" data-position="100">変更前</button>
    <input type="range" min="0" max="100" value="50" aria-label="変更前を表示する割合">
    <button type="button" data-position="0">変更後</button>`;
  const range = scrubber.querySelector("input");
  range.oninput = () => {
    preview.style.setProperty("--split", range.value + "%");
    range.setAttribute("aria-valuetext", `変更前 ${range.value}%、変更後 ${100 - range.value}%`);
  };
  for (const button of scrubber.querySelectorAll("button")) {
    button.onclick = () => {
      range.value = button.dataset.position;
      range.oninput();
    };
  }
  const frame = (file, label) => {
    const block = document.createElement("div");
    const caption = document.createElement("strong");
    caption.textContent = label + "　" + file.name;
    block.append(caption,previewElement(file, base + "/" + encodeURIComponent(file.id)));
    return block;
  };
  before.onchange = list.onchange = () => {
    const file = files[list.selectedIndex];
    annotate.hidden = !before.hidden || !revisionImages.canEdit(form) || file.media === "text/html";
    annotate.disabled = !file.shared;
    annotate.innerHTML = file.shared ? annotationLabel : "担当 AI に画像を共有すると書き込めます";
    if (before.hidden) {
      preview.replaceChildren(previewElement(file, base + "/" + encodeURIComponent(file.id)));
      return;
    }
    if (before.value === list.value) before.selectedIndex = list.selectedIndex === 0 ? 1 : 0;
    for (const option of before.options) option.disabled = option.value === list.value;
    preview.replaceChildren(frame(files[before.selectedIndex],"変更前"),frame(file,"変更後"));
    range.value = "50";
    range.oninput();
  };
  compare.onclick = () => {
    before.hidden = !before.hidden;
    box.classList.toggle("comparing", !before.hidden);
    compare.textContent = before.hidden ? "変更前と比較" : "比較を閉じる";
    if (!before.hidden) before.selectedIndex = Math.min(list.selectedIndex + 1,files.length - 1);
    list.onchange();
  };
  let cursor;
  async function load() {
    more.disabled = true;
    try {
      const response = await fetch(
        base + "?artifacts=1" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!box.open) return;
      for (const file of data.attachments) {
        files.push(file);
        before.add(new Option(file.name + " · " + formatTime(file.submittedAt), file.id));
        list.add(new Option(file.name + " · " + formatTime(file.submittedAt), file.id));
      }
      compare.hidden = files.length < 2;
      if (!files.length) {
        body.textContent = "成果物は削除されました。";
        return;
      }
      if (!cursor) {
        body.replaceChildren(list, more, actions, before, scrubber, preview);
        list.onchange();
        mountBoardChoices(body);
      }
      cursor = data.cursor;
      more.hidden = !cursor;
    } catch {
      body.textContent = "取得できませんでした。閉じてもう一度お試しください。";
    } finally {
      more.disabled = false;
    }
  }
  more.onclick = load;
  await load();
}

function proposalCard(task, p) {
  const target = liveBoard.agentName(p.targetId);
  const allowed =
    !task.paused &&
    task.agentId === p.agentId &&
    liveBoard.agentName(p.agentId) &&
    (p.targetId
      ? target && task.status === "in_progress"
      : ["in_progress", "waiting_for_input"].includes(task.status));
  const heading = p.targetId
    ? "引き継ぎ先　" + (target || "利用不可")
    : "タスク分解案　" + p.steps.length + "件";
  return `<section class="work-card" data-proposal="${escapeHtml(p.id)}">
    <h3>${heading}</h3>
    <p>${liveBoard.agentName(p.agentId) || "旧担当"} の提案 · ${formatTime(p.createdAt)}</p>
    <p>${escapeHtml(p.reason)}</p>
    ${p.targetId ? "" : `<ol>${p.steps.map((step) => `<li><strong>${escapeHtml(step.title)}</strong><p>${escapeHtml(step.description)}</p></li>`).join("")}</ol>`}
    ${
      p.decision
        ? `<strong>${p.decision === "approve" ? "承認済み" : "却下済み"} · ${formatTime(p.decidedAt)}</strong>`
        : `
      <p>${
        !allowed
          ? "現在は承認できません。"
          : p.targetId
            ? "承認後は新しい担当だけが更新できます。AI の起動は別途必要です。"
            : "承認すると未着手のサブタスクをまとめて作成します。成果の承認は別に行います。"
      }</p>
      <div class="work-buttons">
        <button class="detail-utility-quiet" type="button" data-vote="reject">却下</button>
        ${allowed ? `<button class="detail-utility-action" type="button" data-vote="approve">${p.targetId ? "承認して引き継ぐ" : "承認して分解"}</button>` : ""}
      </div>`
    }
    <p role="alert" hidden></p></section>`;
}

function workControls(task) {
  const resumeWait = task.status === "waiting_for_input" && task.latestKind === "reply";
  const toggleLabel = task.paused ? "作業を再開" : "一時停止";
  return task.status === "in_progress" || (resumeWait && task.handoffCandidates?.length)
      ? `<section class="work-card" data-work-controls>
    ${
      resumeWait
        ? "<strong>AI の再開待ち</strong>"
        : `<div class="work-buttons"><strong class="work-status"${task.paused ? " data-paused" : ""}>${task.paused ? "一時停止中" : "作業の管理"}</strong>
    <button class="detail-utility-action" type="button" data-work="${task.paused ? "restart" : "pause"}" aria-label="${toggleLabel}">${detailActionLabel(task.paused ? "play" : "pause", task.paused ? "再開" : "一時停止", toggleLabel)}</button></div>
    <p${task.paused ? "" : ' class="work-pause-hint"'}>${task.paused ? "TAKA への報告を停止しています。解除後、担当 AI が再開できます。" : "一時停止すると TAKA は報告を受け付けません。外部で実行中の処理は直接停止できません。"}</p>`
    }
    ${
      !task.paused && task.handoffCandidates?.length
        ? `<details><summary>担当を引き継ぐ</summary>
      <label>次の担当 AI<select name="handoffAgentId"><option value="">選択してください</option>${task.handoffCandidates
        .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`)
        .join("")}</select></label>
      <label>引き継ぎメモ<textarea maxlength="5000" placeholder="これまでの作業、残っていること"></textarea></label>
      <button class="detail-utility-action" type="button" data-work="handoff">引き継ぎを確定</button>
    </details>`
        : ""
    }
    <p role="alert" hidden></p></section>`
      : "";
}

function workProposals(task) {
  const proposals = task.proposals || [];
  const past = proposals.filter((p) => p.decision);
  return (
    proposals
      .filter((p) => !p.decision)
      .map((p) => proposalCard(task, p))
      .join("") +
    (past.length
      ? `<details class="work-card"><summary>判断の履歴　${past.length}件</summary>${past.map((p) => proposalCard(task, p)).join("")}</details>`
      : "")
  );
}

function bindWork(root, task, modal) {
  for (const button of root.querySelectorAll("[data-work], [data-vote]"))
    button.onclick = async () => {
      const card = button.closest(".work-card");
      const error = card.querySelector('[role="alert"]');
      const kind = button.dataset.work;
      const input = { version: task.version, kind, decision: button.dataset.vote };
      const mobileUndoPause =
        kind === "pause" && matchMedia("(max-width: 800px)").matches && Boolean(window.takaUndo);
      if (
        kind === "pause" &&
        !mobileUndoPause &&
        !confirm("一時停止しますか？ TAKA への報告を停止します。実行中の外部処理は直接停止できません。")
      )
        return;
      if (kind === "handoff") {
        input.targetId = card.querySelector("select").value;
        input.note = card.querySelector("textarea").value.trim();
        if (!input.targetId || !input.note) {
          error.textContent = "次の担当と引き継ぎメモを入力してください。";
          error.hidden = false;
          return;
        }
        if (
          !confirm(
            "担当を変更しますか？ 前の担当は更新できなくなり、未判断の分解・引き継ぎ案は却下されます。",
          )
        )
          return;
      }
      const restoreToggle = (kind === "pause" || kind === "restart") && root.id === "w02" &&
        button.matches(":focus-visible") && matchMedia("(max-width: 800px)").matches;
      if (restoreToggle) restoreWorkToggleFor = task.id;
      card.inert = true;
      try {
        const path = kind ? "/work" : "/proposals/" + card.dataset.proposal + "/decision";
        await liveBoard.api(task.id + path, "POST", input);
        modal?.close();
        await liveBoard.syncAfterSave();
        if (mobileUndoPause) {
          const pausedTaskId = task.id;
          window.takaUndo.show({
            message: "作業を一時停止しました",
            onUndo: async () => {
              const latest = liveBoard.overview()?.tasks.find((t) => t.id === pausedTaskId);
              if (!latest?.paused) return;
              try {
                await liveBoard.api(pausedTaskId + "/work", "POST", {
                  version: latest.version,
                  kind: "restart",
                });
                await liveBoard.syncAfterSave();
              } catch (err) {
                if (error.isConnected) {
                  error.textContent = err.message;
                  error.hidden = false;
                }
              }
            },
          });
        }
      } catch (e) {
        card.inert = false;
        if (restoreToggle && restoreWorkToggleFor === task.id) {
          restoreWorkToggleFor = undefined;
          if (document.activeElement === document.body && button.isConnected) button.focus({ preventScroll: true });
        }
        error.textContent = e.message;
        error.hidden = false;
      }
    };
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-artifacts], [data-view-work]");
  if (!button) return;
  if (button.dataset.artifacts) return showArtifacts(button);
  const box = workDialog("提案を確認");
  const body = box.querySelector(".work-body");
  try {
    const task = await liveBoard.api(button.dataset.viewWork);
    const pending = task.proposals.find((p) => !p.decision);
    body.innerHTML = pending
      ? `<h3>${escapeHtml(task.title)}</h3>${proposalCard(task, pending)}`
      : "この提案は判断済みです。";
    bindWork(body, task, box);
  } catch (e) {
    body.textContent = e.message;
  }
});

function confirmDraftDiscard(dialog, title, proceed) {
  const guard = document.createElement("dialog");
  guard.className = "draft-discard";
  guard.setAttribute("aria-label", title);
  guard.innerHTML = `<h3>${escapeHtml(title)}</h3>
    <div class="hayate-task-choices">
      <button type="button" autofocus>編集に戻る</button>
      <button type="button">破棄して閉じる</button>
    </div>`;
  dialog.append(guard);
  const [edit, discard] = guard.querySelectorAll("button");
  guard.oncancel = event => event.stopPropagation();
  guard.onclose = () => guard.remove();
  edit.onclick = () => guard.close();
  discard.onclick = () => {
    guard.close();
    proceed();
  };
  guard.showModal();
}
