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
  const label = value === "approve" ? "承認" : value === "request_changes" ? "修正依頼" : "";
  return label ? ` <span class="review-badge">${label}</span>` : "";
}
function eventRow(event, row, renderMessage) {
  const time = formatTime(event.occurredAt);
  const body = renderMessage(event.body);
  if (event.kind === "reply")
    return `<div class="mine"><b>あなた　${time}${reviewDecisionBadge(event.reviewDecision)}</b><div class="task-message">${body}</div></div>`;
  return `<div class="w-row">${avatar(row.a)}<div>
  <div class="w-author">${names[row.a]} <time>${time}</time></div>
  <div class="w-message ${event.kind === "question" ? "w-ask" : ""}"><strong>${eventLabels[event.kind]}</strong><div class="task-message">${body}</div></div></div></div>`;
}
let detailRequest = 0;
document.querySelector("#w02").addEventListener("click", (event) => {
  if (event.target.closest(".w-return")) goBack();
});
async function openTask(row, origin) {
  const request = ++detailRequest;
  const hash = location.hash;
  const same = detailIsOpen() && dialog.dataset.task === row.id;
  let preserveBackFocus = false;
  const back =
    `<div class="w-context"><button type="button" class="w-return" aria-label="${origin}に戻る">← ${origin}に戻る</button><span class="w-task-code task-number">${taskCode(row)}</span></div>`;
  dialog.dataset.task = row.id;
  if (!same) {
    dialog.innerHTML = `<div class="w-max w-inner">
      ${back}<div class="w-titlebar"><h1 id="w-title" tabindex="-1">${row.title}</h1></div>
      <p class="empty" role="status">履歴を読み込んでいます…</p></div>`;
    dialog.hidden = false;
    scrollTo(0, 0);
  }
  try {
    const task = await liveBoard.api(row.id);
    if (request !== detailRequest || hash !== location.hash || !detailIsOpen())
      return;
    if (
      task.version !== row.raw.version ||
      task.status !== row.raw.status ||
      task.assignmentVersion !== row.raw.assignmentVersion ||
      task.requestUpdatedAt !== row.raw.requestUpdatedAt
    ) {
      if (!(await liveBoard.sync(true))) throw Error();
      return;
    }
    const renderMessage = await loadTaskMessageRenderer([
      task.description,
      task.message,
      ...task.events.map((event) => event.body),
    ]);
    if (request !== detailRequest || hash !== location.hash || !detailIsOpen())
      return;
    document.title = "taka | " + task.title;
    const cancelled = task.status === "cancelled";
    const completed = task.status === "completed";
    const url = task.artifactUrl && URL.parse(task.artifactUrl);
    const result = completed
      ? `<div class="w-caption">結果の要約</div><div class="w-text task-message">${renderMessage(task.message)}</div>
      ${url?.protocol === "https:" ? `<a class="artifact" href="${escapeHtml(url.href)}" rel="noopener noreferrer" target="_blank">成果物を開く ↗</a>` : ""}`
      : "";
    const waiting = task.requestUpdatedAt && task.status === "pending";
    const empty =
      task.blockedBy.length && !cancelled
        ? "先行タスクの完了を待っています。"
        : waiting && task.intake && !task.assignedAgentId
          ? "受付中です。担当 AI の振り分けを待っています。"
          : waiting
          ? 'AI の引き受けを待っています。<br><a class="artifact" href="#agents">AI エージェントの接続を確認 →</a>'
          : "まだ報告はありません";
    preserveBackFocus = document.activeElement?.matches("#w02 .w-return");
    dialog.innerHTML = `<div class="w-max w-inner">
      ${back}
      <div class="w-titlebar"><h1 id="w-title" tabindex="-1">${escapeHtml(task.title)}</h1>${statusTag(row.k)}</div>
      <div class="w-grid"><div class="w-info">
        <div class="w-summary">
          <div class="detail-labels">${planLabels(task, true)}</div>
          ${task.stalled ? '<p class="stall-note">1時間以上、AI からの進捗報告がありません。</p>' : ""}
          ${result}
          <div class="w-caption">作業内容${waiting ? '<button id="edit-request">依頼を編集</button>' : ""}</div>
          <div class="w-text task-message">${renderMessage(task.description) || "説明なし"}</div>
        </div>
        <dl><div><dt>担当 AI</dt><dd>${task.status === "pending" ? liveBoard.assignmentButton(row) : avatar(row.a) + names[row.a]}</dd></div>
        ${task.intake ? "<div><dt>受付方法</dt><dd>ざっくり依頼</dd></div>" : ""}
        ${task.intakeRoutingReason ? `<div><dt>振り分け理由</dt><dd>${escapeHtml(task.intakeRoutingReason)}</dd></div>` : ""}
        ${task.requestUpdatedAt ? "<div><dt>依頼者</dt><dd>あなた</dd></div>" : ""}
        ${task.projectName ? `<div><dt>プロジェクト</dt><dd>${escapeHtml(task.projectName)}</dd></div>` : ""}
        ${row.due ? `<div><dt>実行予定</dt><dd>${row.due}</dd></div>` : ""}
        <div><dt>最終更新</dt><dd>${row.time}</dd></div>
        <div><dt>タスク ID</dt><dd>${escapeHtml(task.id)}</dd></div></dl>
        ${taskLinks(task)}
      </div>
      <div class="w-feed"><div class="w-heading"><strong>報告履歴</strong><small>日本時間</small></div>
      ${task.events.map((event) => eventRow(event, row, renderMessage)).join("") || `<div class="w-empty">${empty}</div>`}
      ${cancelled ? "" : task.latestKind === "question" ? composer(row) : task.latestKind === "reply" ? '<p class="awaiting">返信済み · AI の再開を待っています</p>' : ""}
      </div></div>
      ${followupSection(task)}
      ${duplicateSection(task.duplicateGroup)}
      ${attachmentSection()}
    </div>`;
    const edit = dialog.querySelector("#edit-request");
    if (edit) edit.onclick = () => liveBoard.edit(task);
    bindDuplicateActions(task, row, origin);
    bindTaskActions(task);
    bindAttachments(task);
    bindFollowups(task);
    bindDrafts(dialog);
  } catch {
    if (request !== detailRequest || hash !== location.hash) return;
    preserveBackFocus = document.activeElement?.matches("#w02 .w-return");
    dialog.innerHTML = `<div class="w-max w-inner">${back}
      <div class="w-titlebar"><h1 id="w-title" tabindex="-1">${row.title}</h1></div>
      <p class="empty" role="alert">履歴を取得できませんでした。</p></div>`;
  }
  if (document.activeElement === document.body && (preserveBackFocus || !same))
    dialog.querySelector(preserveBackFocus ? ".w-return" : "#w-title")?.focus({ preventScroll: true });
}

const duplicateStatus = {
  pending: "未着手",
  in_progress: "進行中",
  waiting_for_input: "確認待ち",
  completed: "完了",
  cancelled: "中止",
};

function duplicateSection(group) {
  if (!group) return "";
  const relatedLink = (t) =>
    `<a href="${link(t, currentPage)}"><span>${escapeHtml(t.title)}</span> <small>${duplicateStatus[t.status]}</small></a>`;
  return `<section class="task-duplicates" aria-labelledby="duplicate-heading">
    <h2 id="duplicate-heading">同じ作業のまとめ</h2>
    ${group.representative ? `<p><b>代表タスク</b> ${relatedLink(group.representative)}</p>` :
      group.representativeId ? '<p>代表タスクは表示できません。</p>' : ""}
    ${group.members.length ? `<p><b>まとまっているタスク</b></p><ul>${group.members.map((member) =>
      `<li>${relatedLink(member)} <button type="button" data-duplicate-detach="${escapeHtml(member.id)}" aria-label="${escapeHtml(member.title)}のまとめを解除">解除</button></li>`
    ).join("")}</ul>` : ""}
    <div class="duplicate-actions">
      ${!group.members.length ? `<button type="button" data-duplicate-select>${group.representativeId ? "代表タスクを変更" : "同じ作業のタスクをまとめる"}</button>` : ""}
      ${group.representativeId ? '<button type="button" data-duplicate-detach>まとめを解除</button>' : ""}
    </div><p role="alert" hidden></p>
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
    const isOpen = typeof detailIsOpen === "function" ? detailIsOpen() : dialog.open;
    if (!isOpen || dialog.dataset.task !== row.id) return;
    void openTask(row, origin);
  };
  section.addEventListener("click", async (event) => {
    const select = event.target.closest("[data-duplicate-select]");
    const detach = event.target.closest("[data-duplicate-detach]");
    if (select) {
      openDuplicatePicker(task, async (id) => {
        await save(row.id, id, group.version);
        reload();
      }, select);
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
  picker.innerHTML = `<form><h2 id="duplicate-picker-title">代表タスクを選ぶ</h2>
    <p>まとめても、元のタスクや担当、状態、履歴は変わりません。</p>
    <label for="duplicate-query">タスク名・番号で検索</label><input id="duplicate-query" type="search" placeholder="タスク名の一部、または #123" autofocus>
    <label for="duplicate-target">代表タスク</label><select id="duplicate-target" required></select>
    <p role="alert" hidden></p><div class="duplicate-actions">
    <button type="button" data-duplicate-cancel>キャンセル</button><button type="submit">まとめる</button></div></form>`;
  const input = picker.querySelector("input");
  const target = picker.querySelector("select");
  const cancel = picker.querySelector("[data-duplicate-cancel]");
  const submit = picker.querySelector('[type="submit"]');
  const alert = picker.querySelector('[role="alert"]');
  const candidates = rows.filter((r) => r.id !== task.id);
  const selectCandidates = () => {
    const query = input.value.trim().toLocaleLowerCase();
    const prev = target.value;
    const exactNumber = isTaskNumberQuery(query);
    target.replaceChildren(new Option("代表タスクを選択", ""), ...candidates
      .filter((r) => exactNumber ? taskCode(r) === query : r.raw.title.toLocaleLowerCase().includes(query))
      .map((r) => new Option(`${r.raw.title} · ${taskCode(r)} · ${duplicateStatus[r.raw.status]}`, r.id)));
    if ([...target.options].some((o) => o.value === prev)) target.value = prev;
    submit.disabled = !target.value;
  };
  input.oninput = selectCandidates;
  target.onchange = () => { submit.disabled = !target.value; };
  cancel.onclick = () => picker.close();
  picker.addEventListener("close", () => {
    picker.remove();
    if (opener.isConnected) opener.focus();
  }, { once: true });
  picker.querySelector("form").onsubmit = async (event) => {
    event.preventDefault();
    if (!target.value || submit.disabled) return;
    alert.hidden = true;
    submit.disabled = target.disabled = input.disabled = cancel.disabled = true;
    try {
      await save(target.value);
      picker.close();
    } catch (error) {
      alert.textContent = error.message;
      alert.hidden = false;
      submit.disabled = target.disabled = input.disabled = cancel.disabled = false;
      target.focus();
    }
  };
  selectCandidates();
  document.body.append(picker);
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

function followupCard(proposal) {
  const status = proposal.decision === "approve" ? "作成済み" :
    proposal.decision === "reject" ? "却下済み" : "未承認";
  return `<article class="followup-card" data-followup-id="${escapeHtml(proposal.id)}">
    <p class="followup-meta">${escapeHtml(proposal.agentName)} の提案 · <span tabindex="-1">${status}</span></p>
    <h3>${escapeHtml(proposal.title)}</h3>
    <dl><div><dt>作業内容</dt><dd>${escapeHtml(proposal.description)}</dd></div>
    <div><dt>提案理由</dt><dd>${escapeHtml(proposal.reason)}</dd></div></dl>
    ${proposal.createdTaskId ? `<a href="${escapeHtml(link({ id: proposal.createdTaskId }, "tasks"))}">作成したタスクを開く →</a>` : ""}
    ${proposal.decision ? "" : `<p class="followup-meta">${proposal.canApprove ? "承認すると、未着手・担当なしで作成します。" : "元タスクが中止されたか、提案した AI が無効なため作成できません。"}</p>
    <div class="task-buttons">
      ${proposal.canApprove ? '<button type="button" data-followup-decision="approve">承認して作成</button>' : ""}
      <button type="button" data-followup-decision="reject">却下</button>
    </div><p role="alert" hidden></p>`}
  </article>`;
}

function bindFollowups(task) {
  const section = dialog.querySelector(".followup-section");
  if (!section) return;
  section.onclick = async (event) => {
    const button = event.target.closest("button[data-followup-decision]");
    const card = button?.closest("[data-followup-id]");
    if (!card || card.dataset.sending) return;
    const proposal = task.followupProposals.find(({ id }) => id === card.dataset.followupId);
    if (!proposal || proposal.decision) return;
    card.dataset.sending = "true";
    const buttons = card.querySelectorAll("button");
    buttons.forEach((element) => { element.disabled = true; });
    const errorText = card.querySelector('[role="alert"]');
    errorText.hidden = true;
    try {
      const response = await liveBoard.api(
        task.id + "/followups/" + proposal.id + "/decision",
        "POST", { decision: button.dataset.followupDecision },
      );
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
      if (proposal.createdTaskId) await liveBoard.sync();
    } catch (error) {
      if (!card.isConnected) return;
      errorText.textContent = error.message;
      errorText.hidden = false;
      buttons.forEach((element) => { element.disabled = false; });
      delete card.dataset.sending;
      if (document.activeElement === document.body) button.focus({ preventScroll: true });
    }
  };
}

function taskLinks(task) {
  const items = new Map(rows.map((r) => [r.id, r]));
  function section(title, ids) {
    if (!ids.length) return "";
    return `<div class="related"><b>${title}</b>${ids
      .map((id) => {
        const row = items.get(id);
        return row
          ? `<a href="${link(row, currentPage)}"><span>${row.title}</span>${statusTag(row.k)} ›</a>`
          : "";
      })
      .join("")}</div>`;
  }
  const closed = ["completed", "cancelled"].includes(task.status);
  return `<section class="task-actions">
    ${section("親タスク", task.parentId ? [task.parentId] : [])}
    ${section("先行タスク", task.dependencyIds)}
    ${section("サブタスク", task.childIds)}
    ${section("再実行元", task.retryOf ? [task.retryOf] : [])}
    ${section("再実行先", task.retryId ? [task.retryId] : [])}
    ${task.cancelledAt ? `<p>中止日時　${formatTime(task.cancelledAt)}（日本時間）</p>` : ""}
    <div class="task-buttons">
    ${
      closed
        ? task.retryId
          ? ""
          : '<button data-command="retry">再実行する</button>'
        : `${task.scheduleId && task.status === "pending" ? "" : '<button data-command="child">＋ サブタスクを追加</button>'}
    <button data-command="cancel">中止する</button>`
    }
    </div><p role="alert" hidden></p></section>`;
}

function bindTaskActions(task) {
  const actions = dialog.querySelector(".task-actions");
  actions.onclick = async (event) => {
    const command = event.target.closest("button")?.dataset.command;
    if (!command || actions.inert) return;
    if (command === "child") return liveBoard.edit(null, task.id);
    const warning =
      command === "cancel"
        ? "タスクを中止しますか？ TAKA は以後の報告を拒否します。外部 AI で実行中の処理は直接停止できません。"
        : "同じ内容を新しい単発タスクとして依頼しますか？ 元の履歴は残ります。外部で作業が停止していることを確認してください。";
    if (!window.confirm(warning)) return;
    actions.inert = true;
    try {
      const saved = await liveBoard.api(task.id + "/" + command, "POST", {
        version: task.version,
      });
      const loaded = await liveBoard.sync(true);
      if (dialog.dataset.task !== task.id || !detailIsOpen()) return;
      if (command === "retry") {
        history.pushState({}, "", link(saved, "tasks"));
        if (loaded) route();
      }
      if (!loaded) location.reload();
    } catch (error) {
      actions.inert = false;
      const message = actions.querySelector('[role="alert"]');
      message.hidden = false;
      message.textContent = error.message;
    }
  };
}

function attachmentSection() {
  return `<section class="task-attachments" aria-labelledby="task-attachments-heading">
    <h2 id="task-attachments-heading">添付ファイル</h2>
    <form><label>ファイルを選ぶ <input type="file" required accept=".png,.jpg,.jpeg,.html,.htm"></label>
      <button type="submit">添付する</button></form>
    <p class="attachment-hint">PNG・JPEG・静的 HTML（最大 512 KiB）</p>
    <p class="attachment-status" role="status">添付ファイルを読み込んでいます…</p>
    <p class="attachment-error" role="alert" hidden></p>
    <ul></ul><button type="button" data-attachments-more hidden>添付ファイルをもっと表示</button>
    <div class="attachment-preview"></div>
  </section>`;
}

function bindAttachments(task) {
  const section = dialog.querySelector(".task-attachments");
  if (!section) return;
  const base = "/api/tasks/" + encodeURIComponent(task.id) + "/attachments";
  const list = section.querySelector("ul");
  const form = section.querySelector("form");
  const input = section.querySelector("input");
  const submit = form.querySelector("button");
  const more = section.querySelector("[data-attachments-more]");
  const preview = section.querySelector(".attachment-preview");
  const status = section.querySelector(".attachment-status");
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
    open.textContent = file.name;
    open.setAttribute("aria-label", file.name + " をプレビュー");
    open.onclick = () => {
      const element = document.createElement(file.media === "text/html" ? "iframe" : "img");
      if (element instanceof HTMLIFrameElement) {
        element.title = file.name + " のプレビュー";
        element.setAttribute("sandbox", "");
      } else {
        element.alt = file.name;
      }
      element.referrerPolicy = "no-referrer";
      element.src = path;
      const close = document.createElement("button");
      close.type = "button";
      close.textContent = "プレビューを閉じる";
      close.onclick = () => {
        preview.replaceChildren();
        open.focus();
      };
      preview.dataset.file = file.id;
      preview.replaceChildren(close, element);
      close.focus({ preventScroll: true });
      preview.scrollIntoView({ block: "nearest" });
    };
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "削除";
    remove.setAttribute("aria-label", file.name + " を削除");
    remove.onclick = async () => {
      if (!confirm(file.name + " を削除しますか？")) return;
      remove.disabled = true;
      alert.hidden = true;
      try {
        await api(path, { method: "DELETE" });
        if (!section.isConnected) return;
        if (preview.dataset.file === file.id) preview.replaceChildren();
        row.remove();
        status.textContent = "添付ファイルを削除しました。";
        input.focus();
      } catch (error) {
        fail(error);
        remove.disabled = false;
      }
    };
    row.dataset.file = file.id;
    row.append(open, remove);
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
      more.hidden = !next;
      status.textContent = list.childElementCount ? "" : "添付ファイルはありません。";
    } catch (error) {
      status.textContent = "";
      fail(error);
    } finally {
      if (current === operation) more.disabled = false;
    }
  }
  more.onclick = () => void load(cursor);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const file = input.files?.[0];
    if (!file || submit.disabled) return;
    alert.hidden = true;
    const extension = file.name.toLowerCase().split(".").at(-1);
    const media = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", html: "text/html", htm: "text/html" }[extension];
    if (!media || !file.size || file.size > 512 * 1024) {
      fail(new Error("512 KiB 以下の PNG・JPEG・HTML を選んでください。"));
      return;
    }
    submit.disabled = true;
    input.disabled = true;
    try {
      const stored = await api(base, {
        method: "POST",
        headers: { "Content-Type": file.type || media, "X-Attachment-Name": encodeURIComponent(file.name) },
        body: file,
      });
      if (!section.isConnected) return;
      if (![...list.children].some((row) => row.dataset.file === stored.id))
        list.prepend(item(stored));
      form.reset();
      status.textContent = "ファイルを添付しました。";
    } catch (error) {
      fail(error);
    } finally {
      submit.disabled = false;
      input.disabled = false;
    }
  };
  void load();
}
