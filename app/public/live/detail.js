function taskProgress(row) {
  const info = row.raw.description;
  return info
    ? `<div class="instructions task-message" data-todo-description>${escapeHtml(info)}</div>`
    : "";
}
const eventLabels = {
  claim: "作業を開始しました",
  question: "確認のお願い",
  resume: "作業を再開",
  complete: "完了",
  progress: "進捗報告",
};
function reviewDecisionBadge(value) {
  const label = value === "allow" ? "許可" : value === "deny" ? "拒否"
    : value === "approve" ? "承認" : value === "request_changes" ? "修正依頼" : "";
  return label ? ` <span class="review-badge">${label}</span>` : "";
}
function structuredReportHtml(report, fallback, renderMessage) {
  if (!report) return renderMessage(fallback);
  const links = (report.links ?? []).map(({ url, label }) => {
    const parsed = URL.parse(url);
    return parsed?.protocol === "https:" && !parsed.username && !parsed.password
      ? withMessageLinkIcons(`<li><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)} ↗</a></li>`) : "";
  }).filter(Boolean);
  return `<div class="structured-report">
    <p class="structured-summary">${escapeHtml(report.summary)}</p>
    ${report.checks?.length ? `<div><strong>確認すること</strong><ul>${report.checks.map((check) => `<li>${escapeHtml(check)}</li>`).join("")}</ul></div>` : ""}
    ${links.length ? `<div><strong>リンク</strong><ul class="structured-links">${links.join("")}</ul></div>` : ""}
    ${report.details ? `<details><summary>詳しく見る</summary><div class="task-message">${renderMessage(report.details)}</div></details>` : ""}
  </div>`;
}
function structuredBriefHtml(brief, fallback, renderMessage) {
  if (!brief) return renderMessage(fallback) || "説明なし";
  return `<div class="structured-report structured-brief">${[["目的", brief.goal], ["作業", brief.work], ["完了条件", brief.done]]
    .map(([label, value]) => `<div><strong>${label}</strong><p>${escapeHtml(value)}</p></div>`).join("")}</div>`;
}
function eventRow(event, row, renderMessage, currentQuestion) {
  const time = formatTime(event.occurredAt);
  if (event.fromId) {
    const text = event.kind === "handoff" ? `${liveBoard.agentName(event.fromId) || "旧担当"} → ${liveBoard.agentName(event.agentId) || "新担当"} に引き継ぎ`
      : event.kind === "pause" ? "一時停止" : "一時停止を解除";
    return `<div class="mine"><b>あなた　${time}</b><div class="task-message">${text}${event.note ? "<br>" + escapeHtml(event.note) : ""}</div></div>`;
  }
  const body = structuredReportHtml(event.structuredReport, event.body, renderMessage);
  if (event.kind === "reply") {
    const replier = event.actedByName ? escapeHtml(event.actedByName) : "あなた";
    return `<div class="mine"><b>${replier}　${time}${reviewDecisionBadge(event.reviewDecision ?? event.permissionDecision)}</b><div class="task-message">${body}</div></div>`;
  }
  const label = currentQuestion
    ? `<h2 id="detail-current-question" tabindex="-1">${eventLabels.question}</h2>`
    : `<strong>${eventLabels[event.kind]}</strong>`;
  const author = event.agentId ? liveBoard.agentIndex(event.agentId) : row.a;
  const authorName = event.formerAgentName
    ? (event.agentId && liveBoard.agentName(event.agentId)) || escapeHtml(event.formerAgentName) + "（削除済み）"
    : names[author];
  return `<div class="w-row">${avatar(author)}<div>
  <div class="w-author">${authorName} <time>${time}</time></div>
  <div class="w-message ${event.kind === "question" ? "w-ask" : ""}">${label}<div class="task-message">${body}</div></div></div></div>`;
}
function hayateSummary(task) {
  const decision = task.hayateDecision;
  if (!decision) return "";
  const running = task.hayate === "classifying";
  const reason = decision.reason || (running
    ? decision.gemini === "checking" ? "実績から選んだ担当候補を確認しています。" : "ボード全体の完了実績を調べています。"
    : task.hayate === "manual" ? "制限時間内に振り分けが完了しませんでした。"
    : "依頼の変更または中止により、自動振り分けを終了しました。");
  return `<section class="hayate-result" role="status">
    <div><strong>${running ? "ハヤテが分類中" : "登録時の判断"}</strong>
    <span data-gemini-status="${escapeHtml(decision.gemini)}">${geminiStatus(task)}</span></div>
    <p>${escapeHtml(reason)}</p>
  </section>`;
}
let detailRequest = 0;
let activeDetailTab = { taskId: null, tab: "ai" };
let restoreWorkToggleFor;
const workToggle = '[data-work="pause"], [data-work="restart"]';
document.querySelector("#w02").addEventListener("click", (event) => {
  if (event.target.closest(".w-return")) goBack();
  if (event.target.closest(".detail-question-jump")) {
    if (dialog.querySelector("#detail-panel-ai")?.hidden) dialog.querySelector("#detail-tab-ai")?.click();
    const heading = dialog.querySelector("#detail-current-question");
    if (!heading) return;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start", behavior: "instant" });
  }
});
function detailTagRow(tags, editable) {
  if (!tags?.length && !editable) return "";
  return `<div class="detail-task-tags"><dt>タグ</dt><dd>
    ${tags?.length ? `<span class="detail-tag-list">${tags.map(taskTagBadge).join("")}</span>` : ""}
    ${editable ? `<button type="button" class="icon-button" id="edit-task-tags" aria-label="タグを編集" title="タグを編集" aria-haspopup="dialog">${actionIcons.edit}</button>` : ""}
  </dd></div>`;
}

function editTaskTags(task, project) {
  const box = workDialog("タグを編集");
  box.querySelector(".work-body").innerHTML = `<form class="tag-assignment">
    <fieldset class="task-tag-picker"></fieldset>
    <p role="alert" hidden></p>
    <button type="submit" class="s-primary">保存</button>
  </form>`;
  const form = box.querySelector("form");
  showTagChoices(form.querySelector("fieldset"), project, (task.tags ?? []).map(tag => tag.id));
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.inert) return;
    const submit = form.querySelector('[type="submit"]');
    const error = form.querySelector('[role="alert"]');
    form.inert = true;
    error.hidden = true;
    window.takaLoading?.setButtonBusy(submit, true);
    try {
      await liveBoard.api(task.id + "/tags", "PATCH", {
        tagIds: selectedTagIds(form), tagRevision: task.tagRevision,
      });
      box.close();
      await liveBoard.syncAfterSave();
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      form.inert = false;
      window.takaLoading?.setButtonBusy(submit, false);
    }
  };
}
async function openTask(row, origin) {
  const chatDetail = dialog.parentElement?.classList.contains("hayate-task-detail");
  if (chatDetail) origin = "チャット";
  const request = ++detailRequest;
  const hash = location.hash;
  const same = detailIsOpen() && dialog.dataset.task === row.id;
  let preserveBackFocus = false;
  const backButton = chatDetail
    ? `<button type="button" class="w-return w-consult">${actionIcons.back}チャットに戻る</button>`
    : `<button type="button" class="w-return icon-button" aria-label="${origin}に戻る" title="${origin}に戻る">${actionIcons.back}</button>`;
  const back = `<div class="w-context">
    ${backButton}
    <span class="w-task-code task-number">${taskCode(row)}</span>${statusTag(row.k)}
  </div>`;
  const titleBar = (title) =>
    `<div class="w-titlebar"><h1 id="w-title" tabindex="-1">${title}</h1></div>`;
  dialog.dataset.task = row.id;
  if (!same) {
    const detailLoading = window.takaLoading
      ? window.takaLoading.detail("履歴を読み込んでいます")
      : `<div class="detail-loading" role="status">${loadingFlight()}履歴を読み込んでいます</div>`;
    dialog.innerHTML = `<div class="w-max w-inner">
      ${back}${titleBar(row.title)}
      ${detailLoading}</div>`;
    dialog.hidden = false;
    if (!chatDetail) scrollTo(0, 0);
  }
  try {
    const task = await liveBoard.api(row.id);
    if (request !== detailRequest || hash !== location.hash || !detailIsOpen())
      return;
    if (
      task.version !== row.raw.version ||
      task.status !== row.raw.status ||
      task.assignmentVersion !== row.raw.assignmentVersion ||
      task.assignedToOwner !== row.raw.assignedToOwner ||
      task.assignedUserId !== row.raw.assignedUserId ||
      task.ownerCompletedAt !== row.raw.ownerCompletedAt ||
      task.hayate !== row.raw.hayate ||
      task.hayateDecision?.gemini !== row.raw.hayateDecision?.gemini ||
      task.requestUpdatedAt !== row.raw.requestUpdatedAt ||
      task.stepStartAt !== row.raw.stepStartAt ||
      task.startAt !== row.raw.startAt ||
      JSON.stringify(task.runWorkflow ?? null) !== JSON.stringify(row.raw.runWorkflow ?? null)
    ) {
      if (!(await liveBoard.sync(true))) throw Error();
      return;
    }
    const renderMessage = await loadTaskMessageRenderer([
      task.description,
      task.message,
      task.structuredReport?.details,
      task.ownerCompletionNote,
      ...task.events.map((event) => event.body),
      ...task.events.map((event) => event.structuredReport?.details),
    ]);
    if (request !== detailRequest || hash !== location.hash || !detailIsOpen())
      return;
    document.title = "taka | " + task.title;
    const cancelled = task.status === "cancelled";
    const completed = task.status === "completed";
    const currentQuestion = task.status === "waiting_for_input" && task.latestKind === "question"
      ? task.events.find((event) => event.id === task.latestEventId && event.kind === "question")
      : null;
    const url = task.artifactUrl && URL.parse(task.artifactUrl);
    const result = completed
      ? `<div class="w-caption">結果の要約</div><div class="w-text task-message">${structuredReportHtml(task.structuredReport, task.message, renderMessage)}</div>
      ${url?.protocol === "https:" ? withMessageLinkIcons(`<a class="artifact" href="${escapeHtml(url.href)}" rel="noopener noreferrer" target="_blank">成果物を開く ↗</a>`) : ""}`
      : "";
    const readOnly = task.canEdit === false;
    const project = liveBoard.project(task.projectId);
    const editTags = !readOnly && !completed && !cancelled && (project?.tags?.length || project?.canManage);
    const canReply = task.canReply !== false;
    const roleLabels = window.takaSharing?.roleLabels ?? {
      owner: "所有者",
      admin: "管理者",
      editor: "編集者",
      viewer: "閲覧者",
    };
    const roleLabel = roleLabels[task.projectRole] || roleLabels.viewer;
    const waiting = task.requestUpdatedAt && task.status === "pending";
    const description = structuredBriefHtml(task.structuredBrief, task.description, renderMessage);
    // When the first line is also the entire request, the title already shows it.
    // Keep the rendered body for links, structured content and multiline requests.
    const titleOnly = waiting && task.description === task.title && !description.includes("<");
    const pencil = waiting && !readOnly
      ? `<button type="button" class="icon-button" id="edit-request" aria-label="依頼を編集" title="依頼を編集">${actionIcons.edit}</button>`
      : "";
    const tags = `<div class="detail-labels">${planLabels(task, true, liveBoard.today?.())}</div>`;
    const requestBody = titleOnly
      ? `<div class="w-compact">${tags}${pencil}</div>`
      : `<div class="w-caption">
          <h2>${icon("M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h4")}作業内容</h2>
          ${pencil}
        </div>
        <div class="w-text task-message">${description}</div>
        ${tags}`;
    const nowMs = Date.now();
    const waitUntil = Math.max(
      task.scheduledAt ? Date.parse(task.scheduledAt) : -Infinity,
      task.stepStartAt ? Date.parse(task.stepStartAt) : -Infinity,
      task.startAt ? Date.parse(task.startAt) : -Infinity,
    );
    const futureStart = Number.isFinite(waitUntil) && waitUntil > nowMs;
    const ownerBlockedByStartGate =
      task.status === "pending" &&
      ((task.stepStartAt && Date.parse(task.stepStartAt) > nowMs) ||
        (task.startAt && Date.parse(task.startAt) > nowMs));
    const empty =
      (task.blockedBy.length || task.hasPrivateBlocker) && !cancelled
        ? "先行タスクの完了を待っています。"
        : task.assignedToOwner && task.status === "pending"
          ? task.assignedToMe
            ? (ownerBlockedByStartGate
                ? "開始時刻になると Todo に表示され、完了できます。"
                : futureStart
                  ? "予定時刻になると Todo にも表示されます。ここから先に完了することもできます。"
                  : "自分担当のタスクです。作業が終わったら完了を記録できます。")
            : `${escapeHtml(task.assignedUserName || "所有者")}担当のタスクです。`
        : task.status === "pending" && futureStart
          ? (task.assignedAgentId
              ? "開始時刻になると担当 AI が引き受けられます。"
              : readOnly
                ? "開始時刻になると着手できます。"
                : "開始時刻になると着手できます。担当 AI を指定しておけます。")
        : task.hayate === "classifying"
          ? "ハヤテが完了実績をもとに担当 AI を選んでいます。"
        : task.hayate === "manual"
          ? "担当を自動で決められませんでした。「担当をつける」から選べます。"
        : waiting && task.intake && !task.assignedAgentId
          ? "受付中です。担当 AI の振り分けを待っています。"
          : waiting && !readOnly
          ? '作業が始まると、ここに進捗が届きます。<br><a class="artifact" href="#agents">AI エージェントの接続を確認 →</a>'
          : "まだ報告はありません";
    const ownerCompletionEntry = task.assignedToOwner && task.ownerCompletedAt && !cancelled
      ? `<div class="mine"><b>${task.assignedToMe ? "あなた" : escapeHtml(task.assignedUserName || "所有者")}　${formatTime(task.ownerCompletedAt)} <span class="review-badge">完了</span></b><div class="task-message">${renderMessage(task.ownerCompletionNote || "完了しました")}</div></div>`
      : "";
    const ownerCompleteComposer = !readOnly && task.assignedToMe && task.status === "pending" && !task.blockedBy.length && !task.hasPrivateBlocker && !ownerBlockedByStartGate
      ? `<form class="reply owner-complete-form" data-task="${row.id}" data-owner-todo="true"><textarea aria-label="${row.title}の完了メモ（任意）" placeholder="完了メモ（任意）" rows="2"></textarea><button type="submit" class="owner-complete-submit">${icon("M5 12l4 4L19 6")}<span>完了にする</span></button></form>`
      : "";
    preserveBackFocus = document.activeElement?.matches("#w02 .w-return");
    // Keep the FileList and any in-flight upload across same-task refreshes.
    const upload = same && dialog.querySelector(".task-attachments:has(.attachment-selection:not([hidden]))");
    const active = document.activeElement;
    const restoreToggle = same && matchMedia("(max-width: 800px)").matches &&
      ((active?.matches(workToggle) && active.matches(":focus-visible")) || (active === document.body && restoreWorkToggleFor === row.id));
    if (restoreWorkToggleFor === row.id) restoreWorkToggleFor = undefined;
    const companionName = window.takaCompanion?.current?.name || "ハヤテ";
    const consultAction = !chatDetail && typeof openHayate === "function"
      ? `<button type="button" class="w-consult" data-task-consult aria-haspopup="dialog" aria-label="${escapeHtml(companionName)}にこのタスクを相談" title="${escapeHtml(companionName)}に相談">${icon("M20 11a8 8 0 0 1-8 8H5l1-3a8 8 0 1 1 14-5Z")}<span><span class="w-consult-prefix">${escapeHtml(companionName)}に</span>相談</span></button>`
      : "";
    const loadedBack = `<div class="w-context">
      ${backButton}
      <span class="w-task-code task-number">${taskCode(row)}</span>${statusTag(row.k)}${consultAction}
    </div>`;
    const isSharedTask = Boolean(task.sharedProject || (project && project.memberCount > 0));
    const selectedTab = isSharedTask && activeDetailTab.taskId === task.id && activeDetailTab.tab === "memos" ? "memos" : "ai";
    const aiFeedHtml = `<div class="w-feed"><div class="w-heading"><h2>${icon("M3 5v5h5 M3.4 10a9 9 0 1 1 2 8 M12 7v5l3 2")}報告履歴</h2><small>日本時間</small></div>
      ${[...task.events, ...(task.controls || [])].sort((a,b) => a.sequence - b.sequence).map((event) => eventRow(event, row, renderMessage, event === currentQuestion)).join("") || ownerCompletionEntry || `<div class="w-empty">${empty}</div>`}
      ${artifactButton(task)}
      ${isSharedTask ? '<p class="memo-quote-status" data-memo-quote-status role="status" hidden></p>' : ""}
      ${cancelled ? "" : ownerCompleteComposer || (task.latestKind === "question" && canReply ? composer(row) : task.latestKind === "reply" ? '<p class="awaiting">返信済み · AI の再開を待っています</p>' : "")}
      </div>`;
    const activityMainHtml = isSharedTask
      ? `<div class="detail-activity-tabs" role="tablist" aria-label="やり取りの表示切替">
          <button type="button" role="tab" id="detail-tab-ai" aria-controls="detail-panel-ai" aria-selected="${selectedTab === "ai"}" data-detail-tab="ai">
            ${icon("M3 5v5h5 M3.4 10a9 9 0 1 1 2 8 M12 7v5l3 2")}<span>AI との履歴・返信</span>
          </button>
          <button type="button" role="tab" id="detail-tab-memos" aria-controls="detail-panel-memos" aria-selected="${selectedTab === "memos"}" data-detail-tab="memos">
            ${icon("M7 11V7a5 5 0 0 1 10 0v4 M5 11h14v10H5z")}<span>チームメモ</span><span class="detail-tab-badge" data-memo-badge hidden></span>
          </button>
        </div>
        <div id="detail-panel-ai" role="tabpanel" aria-labelledby="detail-tab-ai"${selectedTab === "memos" ? " hidden" : ""}>${aiFeedHtml}</div>
        <section id="detail-panel-memos" class="detail-memos-panel" role="tabpanel" aria-labelledby="detail-tab-memos"${selectedTab === "memos" ? "" : " hidden"}>${teamMemosShell()}</section>`
      : aiFeedHtml;
    dialog.innerHTML = `<div class="w-max w-inner">
      ${loadedBack}
      ${titleBar(escapeHtml(task.title))}
      ${readOnly ? `<p class="detail-readonly-note" role="status">共有プロジェクト（${escapeHtml(roleLabel)}・閲覧のみ）</p>` : task.sharedProject ? `<p class="detail-shared-note" role="status">共有プロジェクト（${escapeHtml(roleLabel)}）</p>` : ""}
      ${revisionHistory(task.events)}
      ${currentQuestion && canReply ? '<div class="detail-question-action"><button type="button" class="detail-question-jump" aria-controls="detail-current-question">質問・返信へ <span aria-hidden="true">↓</span></button></div>' : ""}
      <div class="w-grid"><div class="w-info">
        <div class="w-summary">
          ${task.assigneeDisabled && (task.status === "in_progress" || task.status === "waiting_for_input") ? '<p class="stall-note" data-assignee-disabled-note>担当 AI は現在このプロジェクトで操作できません。引き継ぎまたは中止してください。</p>' : ""}
          ${task.stalled ? `<p class="stall-note">${Date.parse(task.stallAt) - Date.parse(task.updatedAt) < 3600000 ? "報告予定を過ぎました。" : "1時間以上、AI からの進捗報告がありません。"} 担当の確認や引き継ぎができます。</p>` : ""}
          ${result}
          ${requestBody}
        </div>
        <dl><div><dt>担当</dt><dd>${task.status === "pending" && !readOnly ? (row.a ? avatar(row.a) : "") + liveBoard.assignmentButton(row) : avatar(row.a) + names[row.a]}</dd></div>
        ${task.intake ? `<div><dt>受付方法</dt><dd>${task.quickRequest ? "ざっくり依頼" : "AI に担当の振り分けを依頼"}</dd></div>` : ""}
        ${task.intakeRoutingReason && !task.hayateDecision?.reserved ? `<div><dt>振り分け理由</dt><dd>${escapeHtml(task.intakeRoutingReason)}</dd></div>` : ""}
        ${task.requestUpdatedAt ? `<div><dt>依頼者</dt><dd>${task.sharedProject ? "プロジェクトメンバー" : "あなた"}</dd></div>` : ""}
        ${task.quickProjectReason && task.quickProjectReason !== task.hayateDecision?.reason && task.quickProjectReason !== task.intakeRoutingReason ? `<div><dt>分類理由</dt><dd>${escapeHtml(task.quickProjectReason)}</dd></div>` : ""}
        ${task.projectName ? `<div><dt>プロジェクト</dt><dd>${row.tag || escapeHtml(task.projectName)}</dd></div>` : ""}
        ${detailTagRow(task.tags, editTags)}
        ${row.due ? (task.scheduleId || task.stepStartAt ? `<div><dt>実行予定</dt><dd>${row.due}（日本時間）</dd></div>` : `<div><dt>開始予定</dt><dd>${row.due}（日本時間）</dd></div>`) : ""}
        <div><dt>最終更新</dt><dd>${row.time}</dd></div>
        <div><dt>タスク ID</dt><dd>${escapeHtml(task.id)}</dd></div></dl>
        ${hayateSummary(task)}
        ${taskWorkflowSection(task)}
        ${taskLinks(task)}
      </div>
      <div class="w-activity">
      ${activityMainHtml}
      ${readOnly ? "" : workProposals(task)}
      ${readOnly ? "" : followupSection(task)}
      <div class="detail-action-card">
        <h2 class="detail-action-heading">${readOnly ? "添付ファイル" : "このタスクでできること"}</h2>
        ${readOnly ? "" : workControls(task)}
        ${readOnly ? "" : taskControls(task)}
        ${readOnly ? "" : duplicateSection(task.duplicateGroup, task)}
        ${attachmentSection(readOnly)}
      </div>
      </div></div>
    </div>`;
    const taskConsult = dialog.querySelector("[data-task-consult]");
    if (taskConsult && typeof openHayate === "function" && typeof hayateContextFromTask === "function") {
      taskConsult.onclick = () => {
        const sourceRect = (dialog.querySelector("#w-title") || taskConsult).getBoundingClientRect();
        openHayate(null, {
          projectId: task.projectId || "",
          lockProject: Boolean(task.sharedProject),
          contexts: [hayateContextFromTask({ ...task, number: row.number })],
          sourceRect,
        });
      };
    }
    const edit = dialog.querySelector("#edit-request");
    if (edit) edit.onclick = () => liveBoard.edit(task);
    const tagButton = dialog.querySelector("#edit-task-tags");
    if (tagButton) tagButton.onclick = () => editTaskTags(task, project);
    if (!readOnly) {
      bindDuplicateActions(task, row, origin);
      bindTaskActions(task);
      bindWork(dialog, task);
      bindFollowups(task);
    }
    mountBoardChoices(dialog);
    if (upload && !readOnly) dialog.querySelector(".task-attachments").replaceWith(upload);
    else bindAttachments(task, readOnly);
    bindDrafts(dialog);
    if (isSharedTask) bindTaskMemos(task, row, { canReply, cancelled, roleLabels });
    for (const button of dialog.querySelectorAll("[data-revision-id]")) {
      const request = task.events.find(e => e.id === button.dataset.revisionId);
      button.onclick = () => revisionImages.view(task.id, request.revisionImage);
    }
    if (restoreToggle) dialog.querySelector(workToggle)?.focus({ preventScroll: true });
  } catch {
    if (request !== detailRequest || hash !== location.hash || !detailIsOpen()) return;
    preserveBackFocus = document.activeElement?.matches("#w02 .w-return");
    dialog.innerHTML = `<div class="w-max w-inner">${back}
      ${titleBar(row.title)}
      <p class="empty" role="alert">履歴を取得できませんでした。</p></div>`;
  }
  if ((document.activeElement === document.body || document.activeElement === dialog.parentElement) && (preserveBackFocus || !same))
    dialog.querySelector(preserveBackFocus ? ".w-return" : "#w-title")?.focus({ preventScroll: true });
}

const detailUtilityIcons = {
  group: "M8 7h12M8 12h12M8 17h12M4 7h.01M4 12h.01M4 17h.01",
  file: "M6 3h8l4 4v14H6z M14 3v5h4",
  image: "M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 5 M15 9h.01",
  plus: "M12 5v14M5 12h14",
  pause: "M9 5H6v14h3z M18 5h-3v14h3z",
  play: "M8 5l11 7-11 7z",
  stop: "M6 6h12v12H6z",
  retry: "M20 10a8 8 0 1 0-.7 6 M20 4v6h-6",
  clip: "M9 13l5-5a2 2 0 0 1 3 3l-7 7a4 4 0 0 1-6-6l7-7a6 6 0 0 1 9 8l-7 7",
  chevron: "M9 6l6 6-6 6",
};

// The same control keeps its handler, accessible name and tab order at both widths.
function detailActionLabel(glyph, short, full) {
  const glyphHtml = '<span class="detail-action-label">' + icon(detailUtilityIcons[glyph]);
  if (short === full) return glyphHtml + '</span>' + full;
  return '<span class="detail-action-full">' + full + '</span>' + glyphHtml + '<span>' + short + '</span></span>';
}

function detailUtilityHeader(id, title, glyph, count, action, short, mobileGlyph = glyph) {
  return `<div class="detail-utility-head">
    <span class="detail-utility-icon" aria-hidden="true">${mobileGlyph === glyph ? icon(detailUtilityIcons[glyph]) : `<span class="detail-utility-desktop-glyph">${icon(detailUtilityIcons[glyph])}</span><span class="detail-utility-mobile-glyph">${icon(detailUtilityIcons[mobileGlyph])}</span>`}</span>
    <h2 id="${id}"${short ? ' aria-label="' + title + '"' : ""}>${short ? '<span class="detail-action-full">' + title + '</span><span class="detail-action-label" aria-hidden="true">' + short + '</span>' : title}</h2><span class="detail-utility-count">${count}</span>
    ${action}
  </div>`;
}

function suggestedDuplicatesFor(task) {
  const api = window.takaDuplicateSuggest;
  if (!task || !api || !Array.isArray(rows)) return [];
  const candidates = [];
  for (const r of rows) {
    const raw = r.raw;
    if (!raw || r.id === task.id || raw.duplicateOf || raw.isDuplicateChild) continue;
    if (task.sharedProject ? raw.projectId !== task.projectId : raw.sharedProject) continue;
    candidates.push({
      id: r.id,
      number: raw.number ?? r.number ?? null,
      title: raw.title,
      description: raw.description ?? null,
      status: raw.status,
      projectId: raw.projectId ?? null,
      duplicateOf: raw.duplicateOf ?? (raw.isDuplicateChild ? "__child__" : null),
      updatedAt: raw.updatedAt ?? raw.createdAt ?? null,
    });
  }
  return api.rankCandidates(
    {
      title: task.title,
      description: task.description ?? "",
      projectId: task.projectId ?? null,
    },
    candidates,
    {
      excludeId: task.id,
      onlyRepresentatives: true,
      limit: api.MAX_SUGGESTIONS,
    },
  );
}

function duplicateSection(group, task) {
  if (!group) return "";
  const relatedLink = (t, representative = false) =>
    `<a href="${link(t, currentPage)}"><span>${escapeHtml(t.title)}</span><small>${representative ? "代表タスク · " : ""}${statusLabels[t.status]}</small></a>`;
  const count = group.members.length + Number(Boolean(group.representativeId));
  const select = group.representativeId ? "代表タスクを変更" : "同じ作業のタスクをまとめる";
  const selectLabel = group.representativeId ? "変更" : "まとめる";
  const action = !group.members.length
    ? `<button class="detail-utility-action" type="button" data-duplicate-select aria-label="${select}"><span class="detail-action-full">${selectLabel}</span><span class="detail-utility-affordance">${icon(detailUtilityIcons.chevron)}</span></button>` : "";
  const suggestions = !group.representativeId && !group.members.length && task?.canEditTasks !== false
    ? suggestedDuplicatesFor(task)
    : [];
  const suggestionsHtml = suggestions.length
    ? `<div class="dup-suggest-inline" aria-label="似ているタスクの候補">
        <p class="dup-suggest-inline-head">似ているタスクの候補</p>
        <ul class="dup-suggest-inline-list">
          ${suggestions.map(({ candidate, reason }) => {
            const code = candidate.number ? "#" + candidate.number : "";
            const statusText = statusLabels[candidate.status] || candidate.status;
            return `<li class="dup-suggest-inline-item">
              <a class="dup-suggest-inline-link" href="${link(candidate, currentPage)}">
                <span class="dup-suggest-inline-title">${code ? `<span class="dup-suggest-code">${escapeHtml(code)}</span> ` : ""}${escapeHtml(candidate.title)}</span>
                <small class="dup-suggest-inline-meta">${escapeHtml(statusText)} · ${escapeHtml(reason)}</small>
              </a>
              <button type="button" class="dup-suggest-quick-btn taka-busy-btn" data-duplicate-quick-link="${escapeHtml(candidate.id)}" aria-label="${escapeHtml(candidate.title)}を代表にまとめる">代表にまとめる</button>
            </li>`;
          }).join("")}
        </ul>
      </div>`
    : "";
  return `<section class="task-duplicates detail-utility" aria-labelledby="duplicate-heading">
    ${detailUtilityHeader("duplicate-heading", "同じ作業のまとめ", "group", count + "件", action, "まとめ")}
    ${group.representative ? `<ul class="detail-utility-list"><li>${relatedLink(group.representative, true)} <button class="detail-utility-quiet" type="button" data-duplicate-detach aria-label="まとめを解除">解除</button></li></ul>` :
      group.representativeId ? '<p class="detail-utility-muted">代表タスクは表示できません。</p><button class="detail-utility-quiet" type="button" data-duplicate-detach>まとめを解除</button>' : ""}
    ${group.members.length ? `<ul class="detail-utility-list" aria-label="まとまっているタスク">${group.members.map((member) =>
      `<li>${relatedLink(member)} <button class="detail-utility-quiet" type="button" data-duplicate-detach="${escapeHtml(member.id)}" aria-label="${escapeHtml(member.title)}のまとめを解除">解除</button></li>`
    ).join("")}</ul>` : ""}
    ${count === 0 ? '<p class="detail-utility-muted duplicate-empty">まとまっているタスクはありません。</p>' : ""}
    ${suggestionsHtml}
    <p role="alert" hidden></p>
  </section>`;
}

function bindDuplicateActions(task, row, origin) {
  const group = task.duplicateGroup;
  const section = dialog.querySelector(".task-duplicates");
  if (!group || !section) return;
  const alert = section.querySelector('[role="alert"]');
  const save = async (id, representativeId, version) => {
    await liveBoard.api(id + "/duplicates", "PATCH", { representativeId, version });
  };
  const reload = () => {
    void liveBoard.sync?.(true);
    const isOpen = typeof detailIsOpen === "function" ? detailIsOpen() : dialog.open;
    if (!isOpen || dialog.dataset.task !== row.id) return;
    void openTask(row, origin);
  };
  section.addEventListener("click", async (event) => {
    const select = event.target.closest("[data-duplicate-select]");
    const detach = event.target.closest("[data-duplicate-detach]");
    const quickLink = event.target.closest("[data-duplicate-quick-link]");
    if (select) {
      openDuplicatePicker(task, async (id) => {
        await save(row.id, id, group.version);
        reload();
      }, select);
    } else if (quickLink && !quickLink.disabled) {
      const targetId = quickLink.dataset.duplicateQuickLink;
      if (!targetId) return;
      const quickButtons = [...section.querySelectorAll("[data-duplicate-quick-link]")];
      for (const btn of quickButtons) btn.disabled = true;
      window.takaLoading?.setButtonBusy(quickLink, true);
      alert.hidden = true;
      try {
        await save(row.id, targetId, group.version);
        reload();
      } catch (error) {
        alert.textContent = error.message;
        alert.hidden = false;
        window.takaLoading?.setButtonBusy(quickLink, false);
        for (const btn of quickButtons) btn.disabled = false;
      }
    } else if (detach && !detach.disabled) {
      const member = group.members.find((m) => m.id === detach.dataset.duplicateDetach);
      detach.disabled = true;
      alert.hidden = true;
      try {
        await save(member?.id ?? row.id, null, member?.version ?? group.version);
        reload();
      } catch (error) {
        alert.textContent = error.message;
        alert.hidden = false;
        detach.disabled = false;
      }
    }
  });
}

function openDuplicatePicker(task, save, opener) {
  const picker = document.createElement("dialog");
  picker.className = "duplicate-picker";
  picker.setAttribute("aria-labelledby", "duplicate-picker-title");
  const focusHeading = matchMedia("(max-width: 800px), (pointer: coarse)").matches;
  picker.innerHTML = `<form><h2 id="duplicate-picker-title" tabindex="-1" ${focusHeading ? "autofocus" : ""}>代表タスクを選ぶ</h2>
    <p>まとめても、元のタスクや担当、状態、履歴は変わりません。</p>
    <label for="duplicate-query">タスク名・番号で検索</label><input id="duplicate-query" type="search" placeholder="タスク名の一部、または #123" ${focusHeading ? "" : "autofocus"}>
    <label for="duplicate-target">代表タスク</label><select id="duplicate-target" required></select>
    <p role="alert" hidden></p><div class="duplicate-actions">
    <button type="button" data-duplicate-cancel>キャンセル</button><button type="submit">まとめる</button></div></form>`;
  const input = picker.querySelector("input");
  const target = picker.querySelector("select");
  const cancel = picker.querySelector("[data-duplicate-cancel]");
  const submit = picker.querySelector('[type="submit"]');
  const alert = picker.querySelector('[role="alert"]');
  const candidates = rows.filter(
    (r) =>
      r.id !== task.id &&
      (task.sharedProject ? r.raw.projectId === task.projectId : !r.raw.sharedProject),
  );
  const suggestedRank = new Map(
    suggestedDuplicatesFor(task).map((entry, idx) => [entry.candidate.id, idx]),
  );
  const selectCandidates = () => {
    const query = input.value.trim().toLocaleLowerCase();
    const prev = target.value;
    const exactNumber = isTaskNumberQuery(query);
    const matched = candidates.filter((r) =>
      exactNumber ? taskCode(r) === query : r.raw.title.toLocaleLowerCase().includes(query),
    );
    if (!query && suggestedRank.size > 0) {
      matched.sort((a, b) => {
        const ra = suggestedRank.has(a.id) ? suggestedRank.get(a.id) : Number.MAX_SAFE_INTEGER;
        const rb = suggestedRank.has(b.id) ? suggestedRank.get(b.id) : Number.MAX_SAFE_INTEGER;
        return ra - rb;
      });
    }
    target.replaceChildren(
      new Option("代表タスクを選択", ""),
      ...matched.map((r) => {
        const prefix = suggestedRank.has(r.id) ? "★ 候補 · " : "";
        return new Option(`${prefix}${r.raw.title} · ${taskCode(r)} · ${statusLabels[r.raw.status]}`, r.id);
      }),
    );
    if ([...target.options].some((o) => o.value === prev)) target.value = prev;
    submit.disabled = !target.value;
    target.refreshChoice?.();
  };
  input.oninput = selectCandidates;
  target.onchange = () => { submit.disabled = !target.value; };
  cancel.onclick = () => picker.close();
  const heading = picker.querySelector("h2");
  const dismiss = addDialogDismiss(picker, () => cancel.click(), heading);
  // Tab from the initially focused heading goes straight to search. Shift+Tab reaches ×.
  heading.before(dismiss);
  picker.addEventListener("close", () => {
    picker.remove();
    if (opener.isConnected) opener.focus();
  }, { once: true });
  picker.querySelector("form").onsubmit = async (event) => {
    event.preventDefault();
    if (!target.value || submit.disabled) return;
    alert.hidden = true;
    submit.disabled = target.disabled = input.disabled = dismiss.disabled = cancel.disabled = true;
    try {
      await save(target.value);
      picker.close();
    } catch (error) {
      alert.textContent = error.message;
      alert.hidden = false;
      submit.disabled = target.disabled = input.disabled = dismiss.disabled = cancel.disabled = false;
      (target.nextElementSibling?.querySelector("button") || input).focus();
    }
  };
  selectCandidates();
  document.body.append(picker);
  mountBoardChoices(picker);
  picker.showModal();
}

function followupSection(task) {
  if (!task.followupSource && !task.followupProposals?.length) return "";
  const source = task.followupSource;
  return `<section class="followup-section" aria-labelledby="followup-heading">
    <h2 id="followup-heading">${source && !task.followupProposals.length ? "提案元" : "フォローアップの提案"}</h2>
    ${source ? `<p>提案元のタスク：<a href="${escapeHtml(link(source, "tasks"))}">${escapeHtml(source.title)}</a></p>` : ""}
    ${task.followupProposals.map(followupCard).join("")}
  </section>`;
}

function followupInfo(proposal) {
  return {
    allowed: proposal.canApprove,
    heading: "次の依頼案",
    action: "承認して作成",
    effect: proposal.canApprove
      ? "承認すると、未着手・担当なしで作成します。"
      : "元タスクの状態または提案した AI の変更により、現在は作成できません。",
  };
}

function followupCard(proposal) {
  const { effect, action, allowed } = followupInfo(proposal);
  const status = proposal.decision === "approve" ? "作成済み" :
    proposal.decision === "reject" ? "却下済み" : "未承認";
  return `<article class="followup-card" data-followup-id="${escapeHtml(proposal.id)}">
    <p class="followup-meta">${escapeHtml(proposal.agentName)} の提案 · <span tabindex="-1">${status}</span></p>
    <h3>${escapeHtml(proposal.title)}</h3>
    <dl><div><dt>作業内容</dt><dd>${escapeHtml(proposal.description)}</dd></div>
    <div><dt>提案理由</dt><dd>${escapeHtml(proposal.reason)}</dd></div></dl>
    ${proposal.createdTaskId ? `<a href="${escapeHtml(link({ id: proposal.createdTaskId }, "tasks"))}">作成したタスクを開く →</a>` : ""}
    ${proposal.decision ? "" : `<p class="followup-meta">${effect}</p>
    <div class="task-buttons">
      ${allowed ? `<button class="detail-utility-action" type="button" data-followup-decision="approve">${action}</button>` : ""}
      <button class="detail-utility-quiet" type="button" data-followup-decision="reject">却下</button>
    </div><p role="alert" hidden></p>`}
  </article>`;
}

function bindFollowups(task, root = dialog, onVote) {
  const section = root.querySelector(".followup-section");
  if (!section) return;
  const board = liveBoard.boardId();
  section.onclick = async (event) => {
    const button = event.target.closest("button[data-followup-decision]");
    const card = button?.closest("[data-followup-id]");
    if (!card?.isConnected || board !== liveBoard.boardId() || card.dataset.sending) return;
    const proposal = task.followupProposals.find(({ id }) => id === card.dataset.followupId);
    if (!proposal || proposal.decision) return;
    card.dataset.sending = "true";
    const buttons = card.querySelectorAll("button");
    buttons.forEach((element) => { element.disabled = true; });
    const errorText = card.querySelector('[role="alert"]');
    errorText.hidden = true;
    try {
      const response = await postProposalDecision(task, "followups", proposal.id, button.dataset.followupDecision);
      Object.assign(proposal, response);
      if (card.isConnected) {
        const shouldFocus = card.contains(document.activeElement) || document.activeElement === document.body;
        card.outerHTML = followupCard(proposal);
        if (shouldFocus) {
          const updated = [...section.querySelectorAll("[data-followup-id]")]
            .find((element) => element.dataset.followupId === proposal.id);
          updated?.querySelector(".followup-meta span")?.focus({ preventScroll: true });
        }
      }
      // The #tasks link uses the board cache. Sync before it is needed.
      await liveBoard.syncAfterSave();
    } catch (error) {
      if (!card.isConnected) return;
      errorText.textContent = error.message;
      errorText.hidden = false;
      buttons.forEach((element) => { element.disabled = false; });
      delete card.dataset.sending;
      if (document.activeElement === document.body) button.focus({ preventScroll: true });
      return;
    }
    onVote?.(proposal.decision);
  };
}

function taskWorkflowSection(task) {
  const flow = task.runWorkflow;
  const stages = typeof window !== "undefined" && typeof window.takaScheduleValidation?.normalizeWorkflowStages === "function"
    ? window.takaScheduleValidation.normalizeWorkflowStages(flow)
    : flow?.stages?.length
      ? flow.stages
      : (flow?.steps ?? []).map((title, i) => ({
          lanes: [{
            title,
            ...(flow.step_agent_ids?.[i] ? { agent_id: flow.step_agent_ids[i] } : {}),
            ...(flow.step_starts?.[i] ? { start: flow.step_starts[i] } : {}),
          }],
          merge: "all",
        }));
  if (!stages.length) return "";
  const hasParallel = stages.some((s) => s.lanes.length > 1);
  const boardRows = typeof rows !== "undefined" ? rows : [];
  const childrenByStep = new Map();
  const childrenByStageLane = new Map();
  for (const r of boardRows) {
    if (r.raw?.parentId !== task.id) continue;
    if (Number.isInteger(r.raw.flowStep)) childrenByStep.set(r.raw.flowStep, r);
    if (Number.isInteger(r.raw.flowStage) && Number.isInteger(r.raw.flowLane)) {
      childrenByStageLane.set(`${r.raw.flowStage}:${r.raw.flowLane}`, r);
    }
  }
  const overview = typeof liveBoard !== "undefined" ? liveBoard.overview?.() : null;
  const allAgents = [...(overview?.agents ?? []), ...(overview?.sharedAgents ?? [])];
  if (!hasParallel) {
    const steps = flow.steps?.length ? flow.steps : stages.map((s) => s.lanes[0].title);
    const doneCount = steps.reduce((acc, _, idx) => {
      const child = childrenByStep.get(idx);
      return acc + (child && child.raw.status === "completed" ? 1 : 0);
    }, 0);
    let chainStopped = task.status === "cancelled";
    const items = steps.map((name, index) => {
      const child = childrenByStep.get(index);
      if (child && (child.k === 4 || child.raw?.status === "cancelled")) chainStopped = true;
      const lane = stages[index]?.lanes[0];
      const stepAgentId = lane?.agent_id ?? flow.step_agent_ids?.[index];
      const stepAgentName = child
        ? (child.raw.agentName || child.raw.assignedAgentName || "")
        : stepAgentId
          ? (allAgents.find((a) => a.id === stepAgentId)?.name || "削除済みのAI")
          : "";
      const startLabel = child?.raw.stepStartAt && typeof formatTime === "function"
        ? formatTime(child.raw.stepStartAt) + "〜"
        : typeof formatStepStart === "function"
          ? formatStepStart(lane?.start ?? flow.step_starts?.[index])
          : "";
      const waitLabel = child?.raw && typeof waitingReason === "function"
        ? (waitingReason(child.raw)?.[0] || "")
        : "";
      const meta = [
        stepAgentName ? `担当 · ${stepAgentName}` : "",
        startLabel ? `開始 · ${startLabel}` : "",
      ].filter(Boolean);
      const num = String(index + 1).padStart(2, "0");
      if (child) {
        return `<li class="detail-workflow-step" data-step-state="${escapeHtml(child.raw.status)}">
          <a href="${link(child, currentPage)}">
            <span class="detail-workflow-num" aria-hidden="true">${num}</span>
            <span class="detail-workflow-body">
              <strong class="detail-workflow-title">${child.title}</strong>
              ${meta.length ? `<small class="detail-workflow-meta">${escapeHtml(meta.join(" / "))}</small>` : ""}
            </span>
            <span class="detail-workflow-badges">${waitLabel ? `<small class="stop-wait">${escapeHtml(waitLabel)}</small>` : ""}${statusTag(child.k)}</span>
          </a>
        </li>`;
      }
      const pendingTag = chainStopped
        ? '<span class="detail-workflow-state is-cancelled">中止</span>'
        : '<span class="detail-workflow-state">未生成</span>';
      return `<li class="detail-workflow-step is-unspawned">
        <div class="detail-workflow-static">
          <span class="detail-workflow-num" aria-hidden="true">${num}</span>
          <span class="detail-workflow-body">
            <strong class="detail-workflow-title">${escapeHtml(name)}</strong>
            ${meta.length ? `<small class="detail-workflow-meta">${escapeHtml(meta.join(" / "))}</small>` : ""}
          </span>
          <span class="detail-workflow-badges">${pendingTag}</span>
        </div>
      </li>`;
    }).join("");
    return `<section class="detail-workflow" aria-labelledby="detail-workflow-heading">
      <div class="detail-workflow-head">
        <h2 id="detail-workflow-heading">${icon("M4 6h16M4 12h10M4 18h14")}実行フロー</h2>
        <span class="detail-workflow-progress">${doneCount}/${steps.length}工程</span>
      </div>
      <ol class="detail-workflow-steps">${items}</ol>
    </section>`;
  }

  let flatCursor = 0;
  let doneCount = 0;
  let totalLanes = 0;
  const resolvedStages = stages.map((stage, stageIdx) => {
    const lanes = stage.lanes.map((lane, laneIdx) => {
      const flatIdx = flatCursor++;
      totalLanes += 1;
      const child = childrenByStageLane.get(`${stageIdx}:${laneIdx}`) ?? childrenByStep.get(flatIdx) ?? null;
      if (child && child.raw.status === "completed") doneCount += 1;
      return { lane, laneIdx, flatIdx, child };
    });
    const completed = lanes.filter((x) => x.child && x.child.raw.status === "completed").length;
    const cancelled = lanes.some((x) => x.child && (x.child.k === 4 || x.child.raw.status === "cancelled"));
    return { stageIdx, lanes, completed, cancelled };
  });

  let chainStopped = task.status === "cancelled";
  const stageMarkup = resolvedStages.map((st, idx) => {
    let bridge = "";
    if (idx > 0) {
      const prev = resolvedStages[idx - 1];
      const prevParallel = prev.lanes.length > 1;
      const curParallel = st.lanes.length > 1;
      if (prevParallel) {
        const merged = prev.completed === prev.lanes.length && !chainStopped;
        const gateClass = chainStopped ? "is-cancelled" : merged ? "is-merged" : "is-waiting";
        const gateText = chainStopped
          ? "合流中止"
          : merged
            ? `合流完了（${prev.completed}/${prev.lanes.length}）`
            : `合流待ち ${prev.completed}/${prev.lanes.length} · すべて完了で次へ`;
        bridge = `<div class="dag-bridge is-fan-in" aria-label="${escapeHtml(gateText)}">
          <svg class="dag-connector" viewBox="0 0 240 28" preserveAspectRatio="none" aria-hidden="true">
            <path d="M52 0 C52 16 120 12 120 28 M188 0 C188 16 120 12 120 28"/>
          </svg>
          <span class="dag-gate-pill ${gateClass}">${escapeHtml(gateText)}</span>
        </div>`;
      } else if (curParallel) {
        const splitText = `並列分岐（${st.lanes.length}件同時実行）`;
        bridge = `<div class="dag-bridge is-fan-out" aria-label="${escapeHtml(splitText)}">
          <span class="dag-gate-pill is-split">${escapeHtml(splitText)}</span>
          <svg class="dag-connector" viewBox="0 0 240 28" preserveAspectRatio="none" aria-hidden="true">
            <path d="M120 0 C120 16 52 12 52 28 M120 0 C120 16 188 12 188 28"/>
          </svg>
        </div>`;
      } else {
        bridge = `<div class="dag-bridge is-linear" aria-hidden="true">
          <svg class="dag-connector" viewBox="0 0 40 22" aria-hidden="true"><path d="M20 0 V22"/></svg>
        </div>`;
      }
    }
    const stageStoppedHere = chainStopped;
    if (st.cancelled) chainStopped = true;
    const isParallelStage = st.lanes.length > 1;
    const laneCards = st.lanes.map(({ lane, laneIdx, child }) => {
      const stepAgentId = lane.agent_id ?? null;
      const stepAgentName = child
        ? (child.raw.agentName || child.raw.assignedAgentName || "")
        : stepAgentId
          ? (allAgents.find((a) => a.id === stepAgentId)?.name || "削除済みのAI")
          : "";
      const startLabel = child?.raw.stepStartAt && typeof formatTime === "function"
        ? formatTime(child.raw.stepStartAt) + "〜"
        : typeof formatStepStart === "function"
          ? formatStepStart(lane.start)
          : "";
      const waitLabel = child?.raw && typeof waitingReason === "function"
        ? (waitingReason(child.raw)?.[0] || "")
        : "";
      const meta = [
        stepAgentName ? `担当 · ${stepAgentName}` : "",
        startLabel ? `開始 · ${startLabel}` : "",
      ].filter(Boolean);
      const code = isParallelStage
        ? `${String(idx + 1).padStart(2, "0")}-${String.fromCharCode(65 + (laneIdx % 26))}`
        : String(idx + 1).padStart(2, "0");
      if (child) {
        return `<a class="dag-node" data-step-state="${escapeHtml(child.raw.status)}" href="${link(child, currentPage)}">
          <div class="dag-node-top">
            <span class="detail-workflow-num" aria-hidden="true">${code}</span>
            <span class="detail-workflow-badges">${waitLabel ? `<small class="stop-wait">${escapeHtml(waitLabel)}</small>` : ""}${statusTag(child.k)}</span>
          </div>
          <strong class="detail-workflow-title">${child.title}</strong>
          ${meta.length ? `<small class="detail-workflow-meta">${escapeHtml(meta.join(" / "))}</small>` : ""}
        </a>`;
      }
      const pendingTag = stageStoppedHere
        ? '<span class="detail-workflow-state is-cancelled">中止</span>'
        : '<span class="detail-workflow-state">未生成</span>';
      return `<div class="dag-node is-unspawned">
        <div class="dag-node-top">
          <span class="detail-workflow-num" aria-hidden="true">${code}</span>
          <span class="detail-workflow-badges">${pendingTag}</span>
        </div>
        <strong class="detail-workflow-title">${escapeHtml(lane.title)}</strong>
        ${meta.length ? `<small class="detail-workflow-meta">${escapeHtml(meta.join(" / "))}</small>` : ""}
      </div>`;
    }).join("");
    return `${bridge}<div class="dag-stage" data-stage-index="${idx}" data-stage-lanes="${st.lanes.length}">
      <div class="dag-stage-head">
        <span class="dag-stage-label">ステージ ${idx + 1}</span>
        ${isParallelStage ? `<span class="dag-parallel-tag">${st.lanes.length}件並列</span>` : ""}
      </div>
      <div class="dag-lanes">${laneCards}</div>
    </div>`;
  }).join("");

  return `<section class="detail-workflow is-parallel-flow" aria-labelledby="detail-workflow-heading">
    <div class="detail-workflow-head">
      <h2 id="detail-workflow-heading">${icon("M4 6h16M4 12h10M4 18h14")}実行フロー</h2>
      <span class="detail-workflow-mode">並列・AND合流</span>
      <span class="detail-workflow-progress">${doneCount}/${totalLanes}工程</span>
    </div>
    <div class="detail-workflow-dag">${stageMarkup}</div>
  </section>`;
}

function taskLinks(task) {
  const items = new Map(rows.map((r) => [r.id, r]));
  function section(title, ids) {
    if (!ids.length) return "";
    const links = ids
      .map((id) => {
        const row = items.get(id);
        return row
          ? `<a href="${link(row, currentPage)}"><span>${row.title}</span>${statusTag(row.k)} ›</a>`
          : "";
      })
      .filter(Boolean);
    if (!links.length) return "";
    return `<div class="related"><b>${title}</b>${links.join("")}</div>`;
  }
  const hasWorkflow = Boolean(task.runWorkflow?.steps?.length || task.runWorkflow?.stages?.length);
  const regularChildIds = hasWorkflow
    ? task.childIds.filter((id) => !Number.isInteger(items.get(id)?.raw?.flowStep))
    : task.childIds;
  return `
    ${section("親タスク", task.parentId ? [task.parentId] : [])}
    ${section("先行タスク", task.dependencyIds)}
    ${section("サブタスク", regularChildIds)}
    ${section("再実行元", task.retryOf ? [task.retryOf] : [])}
    ${section("再実行先", task.retryId ? [task.retryId] : [])}
    ${task.cancelledAt ? `<p>中止日時　${formatTime(task.cancelledAt)}（日本時間）</p>` : ""}
  `;
}

function taskControls(task) {
  const closed = ["completed", "cancelled"].includes(task.status);
  const futureStepStart = Boolean(
    task.status === "pending" && task.stepStartAt && Date.parse(task.stepStartAt) > Date.now(),
  );
  const action = (command, glyph, short, full) =>
    '<button type="button" data-command="' + command + '" aria-label="' + full + '">' + detailActionLabel(glyph, short, full) + '</button>';
  const saveRecipe = !task.quickRequest && typeof openSaveTemplateDialog === "function"
    ? action("save-template", "file", "レシピ保存", "レシピとして保存")
    : "";
  return `<section class="task-actions" aria-label="タスクの管理">
    <div class="task-buttons">
    ${
      closed
        ? task.retryId || task.ownerCompletedAt
          ? ""
          : action("retry", "retry", "再実行", "再実行する")
        : `${(task.scheduleId && task.status === "pending") || futureStepStart || task.assignedToOwner ? "" : action("child", "plus", "サブタスクを追加", "＋ サブタスクを追加")}
    ${action("cancel", "stop", "中止", "中止する")}`
    }
    ${saveRecipe}
    </div><p role="alert" hidden></p></section>`;
}

function bindTaskActions(task) {
  const actions = dialog.querySelector(".task-actions");
  actions.onclick = async (event) => {
    const command = event.target.closest("button")?.dataset.command;
    if (!command || actions.inert) return;
    if (command === "child") {
      const modal = dialog.parentElement;
      return liveBoard.edit(null, task.id, modal?.openTaskDetail ? saved => modal.openTaskDetail(saved.id) : undefined);
    }
    if (command === "save-template" && typeof openSaveTemplateDialog === "function") {
      const wf = task.workflow ?? task.runWorkflow ?? null;
      const cleanWorkflow = wf?.stages?.length
        ? {
            stages: wf.stages.map((stage) => ({
              lanes: stage.lanes.map((lane) => ({
                title: lane.title,
                ...(lane.agent_id ? { agent_id: lane.agent_id } : {}),
                ...(lane.start ? { start: lane.start } : {}),
              })),
              ...(stage.merge ? { merge: stage.merge } : {}),
            })),
          }
        : wf?.steps?.length
          ? {
              steps: [...wf.steps],
              ...(wf.step_agent_ids?.length ? { step_agent_ids: [...wf.step_agent_ids] } : {}),
              ...(wf.step_starts?.length ? { step_starts: [...wf.step_starts] } : {}),
            }
          : null;
      openSaveTemplateDialog({
        name: (task.title || "").slice(0, 60),
        title: task.title || "",
        description: task.description || "",
        priority: task.priority || "normal",
        projectId: task.projectId || null,
        projectName: task.projectName || null,
        shared: Boolean(task.sharedProject),
        canShare: Boolean(task.projectId && task.canEdit !== false),
        tagIds: (task.tags ?? []).map((t) => t.id),
        assignedAgentId: task.assignedToOwner ? null : (task.assignedAgentId || null),
        workflow: cleanWorkflow,
      }, {
        onSaved: (name) => {
          const message = actions.querySelector('[role="alert"]');
          if (message) {
            message.hidden = false;
            message.textContent = `レシピ「${name}」を保存しました。`;
          }
        },
      });
      return;
    }
    const executeCommand = async () => {
      try {
        const saved = await liveBoard.api(task.id + "/" + command, "POST", {
          version: task.version,
        });
        const loaded = await liveBoard.syncAfterSave();
        if (dialog.dataset.task !== task.id || !detailIsOpen()) return;
        if (loaded && command === "retry") {
          if (dialog.parentElement?.openTaskDetail) return dialog.parentElement.openTaskDetail(saved.id);
          history.pushState({}, "", link(saved, "tasks"));
          route();
        }
      } catch (error) {
        if (actions.isConnected) {
          actions.inert = false;
          const message = actions.querySelector('[role="alert"]');
          if (message) {
            message.hidden = false;
            message.textContent = error.message;
          }
        }
      }
    };
    if (command === "cancel" && phone.matches && window.takaUndo) {
      actions.inert = true;
      window.takaUndo.show({
        message: Number.isInteger(task.flowStep)
          ? "工程を中止します（後続工程は生成されません）…"
          : "タスクを中止します…",
        duration: 5000,
        onUndo: () => {
          if (actions.isConnected) actions.inert = false;
        },
        onCommit: () => {
          void executeCommand();
        },
      });
      return;
    }
    const stepCancelNote = Number.isInteger(task.flowStep)
      ? " この工程を中止すると、同じ実行回の後続工程は自動生成されません。"
      : "";
    const warning =
      command === "cancel"
        ? (task.assignedToOwner
            ? "このタスクを中止しますか？"
            : "タスクを中止しますか？ TAKA は以後の報告を拒否します。外部 AI で実行中の処理は直接停止できません。") + stepCancelNote
        : "同じ内容を新しい単発タスクとして依頼しますか？ 元の履歴は残ります。外部で作業が停止していることを確認してください。";
    if (!window.confirm(warning)) return;
    actions.inert = true;
    await executeCommand();
  };
}

function attachmentSection(readOnly = false) {
  const { notice } = attachmentSharing;
  const hint = "PNG・JPEG・静的 HTML・Markdown・CSV・テキスト · 最大 512 KiB／PDF · 最大 5 MB" +
    (notice ? "" : "<br>添付時に担当 AI に共有します。引き継ぎ先の AI も閲覧できます。");
  return `<section class="task-attachments detail-utility" aria-labelledby="task-attachments-heading">
    ${readOnly
      ? detailUtilityHeader("task-attachments-heading", "添付ファイル", "file", "—", "", undefined, "clip")
      : `<form>
      ${detailUtilityHeader("task-attachments-heading", "添付ファイル", "file", "—",
        `<label class="detail-utility-action attachment-choose">
          <input type="file" required accept=".png,.jpg,.jpeg,.html,.htm,.md,.markdown,.csv,.txt,.pdf" aria-label="ファイルを選ぶ">
          <span class="attachment-pick-full">${icon(detailUtilityIcons.plus)} ファイルを選ぶ</span>
          <span class="detail-utility-affordance" aria-hidden="true">${icon(detailUtilityIcons.plus)}</span>
        </label>`, undefined, "clip")}
      <div class="attachment-selection" hidden>
        <span class="attachment-filename"></span>
        <button type="button" class="attachment-clear icon-button" aria-label="選択を解除" title="選択を解除">${actionIcons.close}</button>
        <button class="detail-utility-action" type="submit" aria-describedby="attachment-hint">${notice ? notice + "して保存" : "添付する"}</button>
      </div>
      <p id="attachment-hint" class="detail-utility-muted attachment-hint">${hint}</p>
    </form>`}
    <p class="detail-utility-muted attachment-status" role="status">添付ファイルを読み込んでいます…</p>
    <p class="attachment-error" role="alert" hidden></p>
    <ul class="detail-utility-list"></ul><button class="detail-utility-quiet" type="button" data-attachments-more hidden>添付ファイルをもっと表示</button>
    <div class="attachment-preview"></div>
  </section>`;
}

function bindAttachments(task, readOnly = false) {
  const section = dialog.querySelector(".task-attachments");
  if (!section) return;
  const base = "/api/tasks/" + encodeURIComponent(task.id) + "/attachments";
  const list = section.querySelector("ul");
  const form = section.querySelector("form");
  const input = section.querySelector("input");
  const submit = form?.querySelector("[type=submit]");
  const clear = form?.querySelector(".attachment-clear");
  const selection = section.querySelector(".attachment-selection");
  const filename = selection?.querySelector(".attachment-filename");
  const count = section.querySelector(".detail-utility-count");
  const syncSelection = () => {
    if (!input || !selection || !filename) return;
    const file = input.files?.[0];
    filename.textContent = file?.name || "";
    selection.hidden = !file;
  };
  if (input && clear && submit) {
    input.onchange = () => {
      alert.hidden = true;
      syncSelection();
      if (!selection.hidden && selection.getBoundingClientRect().bottom > innerHeight - 118)
        selection.scrollIntoView({block:"center",behavior:"instant"});
    };
    clear.onclick = () => {
      if (submit.disabled) return;
      input.value = "";
      alert.hidden = true;
      syncSelection();
      input.focus({preventScroll:true});
    };
  }
  const updateCount = () => {
    count.textContent = list.childElementCount + (cursor ? "件以上" : "件");
  };
  const more = section.querySelector("[data-attachments-more]");
  const preview = section.querySelector(".attachment-preview");
  const status = section.querySelector(".attachment-status");
  const setStatus = (message, empty = false) => {
    status.classList.toggle("attachment-empty", empty);
    status.textContent = message;
  };
  const alert = section.querySelector(".attachment-error");
  let cursor = null;
  let operation = 0;
  const fail = (error) => {
    alert.textContent = error.message;
    alert.hidden = false;
  };
  async function api(url, options) {
    const response = await fetch(url, options);
    if (response.status === 204) return;
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) throw new Error(payload?.error || "添付ファイルを取得できませんでした。");
    return payload;
  }
  function item(file) {
    const path = base + "/" + encodeURIComponent(file.id);
    const row = document.createElement("li");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "detail-utility-file";
    const badge = attachmentFormatBadge(file.media);
    const glyph = isImageAttachment(file.media) ? "image" : "file";
    open.innerHTML = `<span aria-hidden="true">${icon(detailUtilityIcons[glyph])}</span><span class="attachment-filename"></span><span class="attachment-format-badge" data-format="${escapeHtml(badge.toLowerCase())}">${escapeHtml(badge)}</span><span class="attachment-view-label">表示</span>`;
    open.querySelector(".attachment-filename").textContent = file.name;
    open.setAttribute("aria-label", file.name + " をプレビュー");
    open.onclick = () => {
      const element = previewElement(file, path);
      const close = document.createElement("button");
      close.type = "button";
      close.className = "detail-utility-quiet";
      close.title = "プレビューを閉じる";
      close.setAttribute("aria-label", close.title);
      close.innerHTML = actionIcons.close;
      close.classList.add("icon-button");
      close.onclick = () => {
        preview.replaceChildren();
        open.focus();
      };
      preview.dataset.file = file.id;
      preview.replaceChildren(close, ...(sharing ? [sharing] : []), element);
      if (file.annotations) {
        const note = document.createElement("p");
        const {width, height, circles} = file.annotations;
        note.textContent = `元画像 ${width}×${height}px・左上基準 ` + circles.map((c,i) =>
          `${i+1}番 (${c.x}, ${c.y}) 半径${c.radius}px`).join(" / ");
        preview.append(note);
      }
      close.focus({ preventScroll: true });
      preview.scrollIntoView({ block: "nearest" });
    };
    const remove = readOnly ? null : document.createElement("button");
    if (remove) {
      remove.type = "button";
      remove.className = "detail-utility-quiet icon-button attachment-delete";
      remove.title = "削除";
      remove.innerHTML = icon("M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6");
      remove.setAttribute("aria-label", file.name + " を削除");
      remove.onclick = async () => {
        const warning = file.deleteOnly ? "\n担当AIは今後取得できません。取得済みの内容は回収できません。" : "";
        if (!confirm(file.name + " を削除しますか？" + warning)) return;
        remove.disabled = true;
        alert.hidden = true;
        try {
          await api(path, { method: "DELETE" });
          if (!section.isConnected) return;
          if (preview.dataset.file === file.id) preview.replaceChildren();
          row.remove();
          updateCount();
          setStatus("添付ファイルを削除しました。");
          input?.focus();
        } catch (error) {
          fail(error);
          remove.disabled = false;
        }
      };
    }
    row.dataset.file = file.id;
    const sharing = readOnly || file.deleteOnly ? null : document.createElement("label");
    if (sharing) {
      sharing.className = "attachment-sharing";
      const share = document.createElement("input");
      share.type = "checkbox";
      share.checked = file.shared;
      share.setAttribute("aria-label",file.name + " の担当 AI への共有");
      sharing.append(share, "担当 AI と共有");
      share.onchange = async () => {
        share.disabled = true;
        alert.hidden = true;
        try {
          const saved = await api(path, { method:"PATCH", headers:{ "Content-Type":"application/json" },
            body:JSON.stringify({ shared:share.checked }) });
          file.shared = saved.shared;
          setStatus(file.shared ? "担当 AI に共有しました。" : "共有を解除しました。");
        } catch (error) { fail(error); }
        finally { share.checked = file.shared; share.disabled = false; }
      };
    }
    if (file.submittedBy) open.querySelector(".attachment-view-label").textContent = "成果物";
    row.append(open, ...(remove ? [remove] : []));
    return row;
  }
  async function load(after = null) {
    const current = ++operation;
    more.disabled = true;
    alert.hidden = true;
    try {
      const { attachments, cursor: next } = await api(base + (after ? "?cursor=" + encodeURIComponent(after) : ""));
      if (current !== operation || !section.isConnected) return;
      const ids = new Set([...list.children].map((row) => row.dataset.file));
      const rows = attachments.filter((file) => !ids.has(file.id)).map(item);
      list.append(...rows);
      cursor = next;
      updateCount();
      more.hidden = !next;
      setStatus(list.childElementCount ? "" : "添付ファイルはありません。", !list.childElementCount);
    } catch (error) {
      setStatus("");
      fail(error);
    } finally {
      if (current === operation) more.disabled = false;
    }
  }
  more.onclick = () => void load(cursor);
  if (form && input && submit && clear) {
    form.onsubmit = async (event) => {
      event.preventDefault();
      const file = input.files?.[0];
      if (!file || submit.disabled || event.submitter !== submit) return;
      alert.hidden = true;
      const extension = file.name.toLowerCase().split(".").at(-1);
      const media = {
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        html: "text/html",
        htm: "text/html",
        md: "text/markdown",
        markdown: "text/markdown",
        csv: "text/csv",
        txt: "text/plain",
        pdf: "application/pdf",
      }[extension];
      const maxBytes = window.takaAttachmentTypes?.maxBytes?.(media) ?? (media === "application/pdf" ? 5 * 1024 * 1024 : 512 * 1024);
      if (!media) {
        fail(new Error("PNG・JPEG・HTML・Markdown・CSV・テキスト・PDF を選んでください。"));
        return;
      }
      if (!file.size || file.size > maxBytes) {
        fail(new Error(media === "application/pdf" ? "PDF ファイルは 5 MB 以下にしてください。" : "512 KiB 以下の PNG・JPEG・HTML・Markdown・CSV・テキストを選んでください。"));
        return;
      }
      submit.disabled = true;
      input.disabled = clear.disabled = true;
      try {
        const stored = await api(base, {
          method: "POST",
          headers: { "Content-Type": media, "X-Attachment-Name": encodeURIComponent(file.name), ...attachmentSharing.headers },
          body: file,
        });
        if (!section.isConnected) return;
        if (![...list.children].some((row) => row.dataset.file === stored.id))
          list.prepend(item(stored));
        form.reset();
        syncSelection();
        updateCount();
        setStatus("ファイルを添付しました。");
      } catch (error) {
        fail(error);
      } finally {
        submit.disabled = false;
        input.disabled = clear.disabled = false;
        if (selection.hidden && section.isConnected) input.focus({ preventScroll: true });
      }
    };
  }
  void load();
}

function revisionHistory(events) {
  const rounds = [];
  const questions = new Map();
  let active;
  for (const e of events) {
    if (active && ["progress","resume","question","complete"].includes(e.kind)) active.result = e;
    if (e.kind === "question") {
      questions.set(e.id,e);
      active = null;
    }
    if (e.kind === "reply" && e.reviewDecision === "request_changes") {
      active = { request:e,question:questions.get(e.questionId) };
      rounds.push(active);
    }
  }
  if (!rounds.length) return "";
  return `<details class="revision-history"><summary>修正依頼の履歴　${rounds.length}件</summary>
    ${rounds.map(({question,request,result},i) => `<section>
      <strong>${i+1}回目　${formatTime(request.occurredAt)}</strong>
      <p>${escapeHtml(question?.body)}</p>
      <div><p><b>修正依頼</b>${escapeHtml(request.body || "メモなし")}${request.revisionImage ?
        `<button type="button" class="detail-utility-action revision-view" data-revision-id="${escapeHtml(request.id)}">書き込みを見る（${imageEditor.summary(request.revisionImage.marks)}）　${escapeHtml(request.revisionImage.name)}</button>` : ""}</p>
      <p><b>その後の報告</b>${escapeHtml(result?.body || "報告待ち")}</p></div></section>`).join("")}
    </details>`;
}

function teamMemosShell() {
  return `<div class="memo-shell">
    <div class="memo-isolation-banner" role="note">
      ${icon("M7 11V7a5 5 0 0 1 10 0v4 M5 11h14v10H5z")}
      <span>共有メンバー専用のメモ欄です（<strong>AI には共有・送信されません</strong>）</span>
    </div>
    <p class="memo-status" data-memo-status role="status">チームメモを読み込んでいます…</p>
    <p class="memo-error" data-memo-error role="alert" hidden></p>
    <ul class="memo-list" data-memo-list></ul>
    <div class="memo-composer-wrap" data-memo-composer-wrap></div>
  </div>`;
}

function memoInitials(name) {
  const chars = Array.from(String(name || "?").trim());
  return (chars.slice(0, 2).join("") || "?").toUpperCase();
}

function renderMemoBody(body, members) {
  const text = String(body ?? "");
  const tokens = ["全員", ...(members || []).map((m) => m.name).filter(Boolean)]
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .sort((a, b) => b.length - a.length);
  const asciiIdent = /[0-9A-Za-z_-]/;
  const emailLocal = /[0-9A-Za-z_.-]/;
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "@" && (i === 0 || !emailLocal.test(text[i - 1]))) {
      let matched = "";
      for (const token of tokens) {
        const end = i + 1 + token.length;
        if (text.slice(i + 1, end) !== token) continue;
        if (end < text.length && asciiIdent.test(token[token.length - 1]) && asciiIdent.test(text[end])) continue;
        matched = token;
        break;
      }
      if (matched) {
        out += `<mark class="memo-mention-token">@${escapeHtml(matched)}</mark>`;
        i += 1 + matched.length;
        continue;
      }
    }
    const ch = text[i];
    out += ch === "\n" ? "<br>" : escapeHtml(ch);
    i++;
  }
  return out;
}

function bindTaskMemos(task, row, { canReply, cancelled, roleLabels }) {
  const tablist = dialog.querySelector(".detail-activity-tabs");
  const aiTab = dialog.querySelector("#detail-tab-ai");
  const memosTab = dialog.querySelector("#detail-tab-memos");
  const aiPanel = dialog.querySelector("#detail-panel-ai");
  const memosPanel = dialog.querySelector("#detail-panel-memos");
  const badge = dialog.querySelector("[data-memo-badge]");
  const statusEl = dialog.querySelector("[data-memo-status]");
  const errorEl = dialog.querySelector("[data-memo-error]");
  const listEl = dialog.querySelector("[data-memo-list]");
  const composerWrap = dialog.querySelector("[data-memo-composer-wrap]");
  if (!tablist || !aiTab || !memosTab || !aiPanel || !memosPanel || !listEl || !composerWrap) return;

  const canQuoteToAi = Boolean(canReply && task.latestKind === "question" && !cancelled);
  const state = {
    loaded: false,
    canPost: false,
    archived: false,
    unreadCount: 0,
    unreadMentionCount: 0,
    members: [],
    memos: [],
  };

  const syncBadge = () => {
    if (!badge) return;
    badge.removeAttribute("data-mention-unread");
    badge.removeAttribute("data-muted");
    if (state.unreadMentionCount > 0) {
      badge.textContent = "@" + state.unreadMentionCount;
      badge.dataset.mentionUnread = "true";
      badge.hidden = false;
    } else if (state.unreadCount > 0) {
      badge.textContent = String(state.unreadCount);
      badge.hidden = false;
    } else if (state.memos.length > 0) {
      badge.textContent = String(state.memos.length);
      badge.dataset.muted = "true";
      badge.hidden = false;
    } else {
      badge.textContent = "";
      badge.hidden = true;
    }
  };

  const markReadIfNeeded = () => {
    if (!state.loaded || state.unreadCount <= 0) return;
    state.unreadCount = 0;
    state.unreadMentionCount = 0;
    syncBadge();
    void liveBoard.api(task.id + "/memos/read", "POST", {}).catch(() => {});
  };

  const switchTab = (next, moveFocus = false) => {
    const isMemos = next === "memos";
    activeDetailTab = { taskId: task.id, tab: isMemos ? "memos" : "ai" };
    aiTab.setAttribute("aria-selected", String(!isMemos));
    memosTab.setAttribute("aria-selected", String(isMemos));
    aiPanel.hidden = isMemos;
    memosPanel.hidden = !isMemos;
    if (moveFocus) (isMemos ? memosTab : aiTab).focus();
    if (isMemos) markReadIfNeeded();
  };

  tablist.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-detail-tab]");
    if (!btn) return;
    switchTab(btn.dataset.detailTab);
  });
  tablist.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const current = aiTab.getAttribute("aria-selected") === "true" ? "ai" : "memos";
    if (event.key === "Home") switchTab("ai", true);
    else if (event.key === "End") switchTab("memos", true);
    else switchTab(current === "ai" ? "memos" : "ai", true);
  });

  const renderList = () => {
    if (!state.memos.length) {
      listEl.innerHTML = "";
      if (statusEl) {
        statusEl.textContent = "まだチームメモはありません。共有メンバー同士の相談や確認に使えます。";
        statusEl.hidden = false;
      }
      return;
    }
    if (statusEl) statusEl.hidden = true;
    listEl.innerHTML = state.memos.map((memo, index) => {
      const roleText = memo.authorRole ? (roleLabels[memo.authorRole] || memo.authorRole) : "元メンバー";
      return `<li class="memo-item" data-memo-id="${escapeHtml(memo.id)}"${memo.mentionsMe ? ' data-mentions-me="true"' : ""}${memo.isMine ? ' data-mine="true"' : ""}>
        <div class="memo-item-head">
          <span class="memo-avatar" aria-hidden="true">${escapeHtml(memoInitials(memo.authorName))}</span>
          <strong class="memo-author">${escapeHtml(memo.authorName)}</strong>
          <span class="memo-role-chip">${escapeHtml(roleText)}</span>
          ${memo.mentionsMe ? '<span class="memo-mention-me-badge">@あなた宛て</span>' : ""}
          <time class="memo-time">${formatTime(memo.createdAt)}</time>
        </div>
        <div class="memo-item-body">${renderMemoBody(memo.body, state.members)}</div>
        ${canQuoteToAi ? `<div class="memo-item-actions">
          <button type="button" class="memo-quote-btn" data-memo-quote="${index}">
            ${icon("M9 14 4 9l5-5 M4 9h10a5 5 0 0 1 5 5v4")}<span>この内容を AI 返信の下書きに引用</span>
          </button>
        </div>` : ""}
      </li>`;
    }).join("");
  };

  listEl.addEventListener("click", (event) => {
    const quoteBtn = event.target.closest("[data-memo-quote]");
    if (!quoteBtn) return;
    const memo = state.memos[Number(quoteBtn.dataset.memoQuote)];
    if (!memo) return;
    switchTab("ai");
    const aiTextarea = aiPanel.querySelector("form.reply textarea");
    if (!aiTextarea) return;
    const quoted = memo.body.split("\n").map((line) => "> " + line).join("\n");
    const snippet = `> ${memo.authorName} のメモ:\n${quoted}\n\n`;
    const existing = aiTextarea.value;
    aiTextarea.value = existing.trim() ? existing.replace(/\s+$/, "") + "\n\n" + snippet : snippet;
    aiTextarea.dispatchEvent(new Event("input", { bubbles: true }));
    aiTextarea.focus({ preventScroll: false });
    aiTextarea.setSelectionRange(aiTextarea.value.length, aiTextarea.value.length);
    const quoteStatus = aiPanel.querySelector("[data-memo-quote-status]");
    if (quoteStatus) {
      quoteStatus.textContent = "メモの内容を AI 返信の下書きに引用しました（まだ送信されていません）。";
      quoteStatus.hidden = false;
    }
  });

  const mountComposer = () => {
    if (!state.canPost) {
      composerWrap.innerHTML = state.archived
        ? '<p class="memo-readonly-note">アーカイブ済みのプロジェクトのため新しいメモは投稿できません。</p>'
        : "";
      return;
    }
    composerWrap.innerHTML = `<form class="memo-composer" data-memo-form>
      <div class="memo-composer-input-wrap">
        <div class="memo-mention-menu" role="listbox" aria-label="メンション候補" hidden></div>
        <textarea class="memo-textarea" aria-label="チームメモを入力" placeholder="共有メンバーへメモを残す（@ でメンション）" rows="2" maxlength="2000" required></textarea>
      </div>
      <div class="memo-composer-actions">
        <button type="button" class="memo-at-btn" data-memo-at-trigger aria-haspopup="listbox" aria-expanded="false">@ メンション</button>
        <span class="memo-composer-hint">AI には送信されません</span>
        <button type="submit" class="memo-submit-btn" disabled>メモを投稿</button>
      </div>
    </form>`;
    const form = composerWrap.querySelector("[data-memo-form]");
    const textarea = form.querySelector("textarea");
    const menu = form.querySelector(".memo-mention-menu");
    const atBtn = form.querySelector("[data-memo-at-trigger]");
    const submitBtn = form.querySelector("[type=submit]");
    const selectedIds = new Set();
    let selectedAll = false;
    let menuItems = [];
    let activeIdx = 0;
    let activeRange = null;

    const allCandidates = () => [
      { id: "__all__", name: "全員", role: "共有メンバー全員に通知", isAll: true },
      ...state.members
        .filter((m) => !m.isSelf)
        .map((m) => ({ id: m.userId, name: m.name, role: roleLabels[m.role] || m.role, isAll: false })),
    ];

    const closeMenu = () => {
      menu.hidden = true;
      atBtn.setAttribute("aria-expanded", "false");
      activeRange = null;
      menuItems = [];
      activeIdx = 0;
    };

    const renderMenu = (query, range) => {
      const q = String(query || "").toLowerCase();
      menuItems = allCandidates().filter((c) => !q || c.name.toLowerCase().includes(q));
      if (!menuItems.length) {
        closeMenu();
        return;
      }
      activeRange = range;
      if (activeIdx >= menuItems.length) activeIdx = 0;
      menu.innerHTML = menuItems.map((item, idx) =>
        `<button type="button" role="option" class="memo-mention-option" data-mention-idx="${idx}" aria-selected="${idx === activeIdx}">
          <span class="memo-mention-opt-name">@${escapeHtml(item.name)}</span>
          <span class="memo-mention-opt-role">${escapeHtml(item.role)}</span>
        </button>`
      ).join("");
      menu.hidden = false;
      atBtn.setAttribute("aria-expanded", "true");
    };

    const pickCandidate = (candidate) => {
      if (!candidate) return;
      const value = textarea.value;
      const start = activeRange ? activeRange.start : (textarea.selectionStart ?? value.length);
      const end = activeRange ? activeRange.end : (textarea.selectionEnd ?? value.length);
      const insertion = "@" + candidate.name + " ";
      const prefix = value.slice(0, start);
      const needsSpace = !activeRange && prefix.length > 0 && !/\s$/.test(prefix);
      const nextValue = prefix + (needsSpace ? " " : "") + insertion + value.slice(end);
      const nextCaret = prefix.length + (needsSpace ? 1 : 0) + insertion.length;
      textarea.value = nextValue;
      if (candidate.isAll) selectedAll = true;
      else selectedIds.add(candidate.id);
      closeMenu();
      textarea.focus();
      textarea.setSelectionRange(nextCaret, nextCaret);
      updateSubmit();
    };

    const updateSubmit = () => {
      submitBtn.disabled = !textarea.value.trim();
    };

    const detectInlineMention = () => {
      const pos = textarea.selectionStart ?? textarea.value.length;
      const before = textarea.value.slice(0, pos);
      const match = before.match(/(?:^|[^0-9A-Za-z_.-])@([^\s@]{0,40})$/);
      if (!match) {
        if (activeRange) closeMenu();
        return;
      }
      const query = match[1];
      const atStart = pos - query.length - 1;
      activeIdx = 0;
      renderMenu(query, { start: atStart, end: pos });
    };

    textarea.addEventListener("input", () => {
      updateSubmit();
      detectInlineMention();
    });
    textarea.addEventListener("keydown", (event) => {
      if (menu.hidden) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        activeIdx = (activeIdx + 1) % menuItems.length;
        renderMenu(activeRange ? textarea.value.slice(activeRange.start + 1, activeRange.end) : "", activeRange);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        activeIdx = (activeIdx - 1 + menuItems.length) % menuItems.length;
        renderMenu(activeRange ? textarea.value.slice(activeRange.start + 1, activeRange.end) : "", activeRange);
      } else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        pickCandidate(menuItems[activeIdx]);
      } else if (event.key === "Escape") {
        event.preventDefault();
        closeMenu();
      }
    });
    atBtn.addEventListener("click", () => {
      if (!menu.hidden && !activeRange) {
        closeMenu();
        return;
      }
      activeIdx = 0;
      renderMenu("", null);
    });
    menu.addEventListener("click", (event) => {
      const opt = event.target.closest("[data-mention-idx]");
      if (!opt) return;
      pickCandidate(menuItems[Number(opt.dataset.mentionIdx)]);
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const body = textarea.value.trim();
      if (!body || form.inert) return;
      form.inert = true;
      if (errorEl) errorEl.hidden = true;
      window.takaLoading?.setButtonBusy(submitBtn, true);
      try {
        const res = await liveBoard.api(task.id + "/memos", "POST", {
          body,
          mentionUserIds: [...selectedIds],
          mentionAll: selectedAll,
        });
        if (!memosPanel.isConnected) return;
        if (Array.isArray(res.members)) state.members = res.members;
        if (res.memo) state.memos.push(res.memo);
        textarea.value = "";
        selectedIds.clear();
        selectedAll = false;
        closeMenu();
        updateSubmit();
        renderList();
        syncBadge();
      } catch (failure) {
        if (errorEl) {
          errorEl.textContent = failure.message || "チームメモを投稿できませんでした。";
          errorEl.hidden = false;
        }
      } finally {
        form.inert = false;
        window.takaLoading?.setButtonBusy(submitBtn, false);
        updateSubmit();
      }
    });
  };

  void (async () => {
    try {
      const data = await liveBoard.api(task.id + "/memos");
      if (!memosPanel.isConnected || dialog.dataset.task !== task.id) return;
      state.loaded = true;
      state.canPost = Boolean(data.canPost);
      state.archived = Boolean(data.archived);
      state.unreadCount = Number(data.unreadCount || 0);
      state.unreadMentionCount = Number(data.unreadMentionCount || 0);
      state.members = Array.isArray(data.members) ? data.members : [];
      state.memos = Array.isArray(data.memos) ? data.memos : [];
      renderList();
      mountComposer();
      syncBadge();
      if (!memosPanel.hidden) markReadIfNeeded();
    } catch (failure) {
      if (!memosPanel.isConnected || dialog.dataset.task !== task.id) return;
      if (statusEl) statusEl.hidden = true;
      if (errorEl) {
        errorEl.textContent = failure.message || "チームメモを取得できませんでした。";
        errorEl.hidden = false;
      }
    }
  })();
}
