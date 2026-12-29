const liveBoard = window.takaBoard;
const $ = (selector) => document.querySelector(selector);
const icon = (d) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${d}"/></svg>`;
const actionIcons = {
  add: icon("M12 5v14M5 12h14"),
  edit: icon("M4 20l4-1L21 6l-3-3L5 16zM15 6l3 3"),
  back: icon("M15 18l-6-6 6-6"),
  close: icon("M6 6l12 12M18 6 6 18"),
  mic: icon("M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6"),
  stop: icon("M6 6h12v12H6z"),
};
const arrow = icon("M9 5l7 7-7 7");
const repeat = icon(
  "M4 11V9a4 4 0 0 1 4-4h12l-3-3m3 3-3 3M20 13v2a4 4 0 0 1-4 4H4l3 3m-3-3 3-3",
);
const avatar = (a) =>
  liveBoard
    ? liveBoard.avatar(a)
    : `<i class="agent" style="background:${colors[a]}" aria-hidden="true">${["–", "C", "✺", "✦"][a] || "AI"}</i>`;
const statusTag = (k) =>
  `<span class="tag" style="background:${states[k][1]};color:${states[k][2]}">${states[k][0]}</span>`;
const isTaskNumberQuery = (query) => /^#\d+$/.test(query);
const taskCode = (row) => Number.isSafeInteger(row.number) && row.number > 0
  ? "#" + row.number
  : "TK-" + (row.shortId ?? row.id);
const link = (r, page) => `#${page}/${r.id}`;
const tabs = (selector, labels, selected, choose) => {
  const el = $(selector);
  labels.forEach((label, i) => {
    const btn = el.children[i] ?? el.appendChild(document.createElement("button"));
    if (btn.innerHTML !== label) btn.innerHTML = label;
    btn.setAttribute("aria-pressed", String(selected === i));
    btn.onclick = () => {
      choose(i);
      el.children[i]?.focus({ preventScroll: true });
    };
  });
  while (el.children.length > labels.length) el.lastElementChild.remove();
};
const dialog = $("#w02");
let answered = false,
  stateFilter = 0,
  planFilter = 0,
  toastTimer;

function composer(r) {
  if (r.ownerTodo) {
    return `<form class="reply owner-complete-form" data-task="${r.id}" data-owner-todo="true"><textarea aria-label="${r.title}の完了メモ（任意）" placeholder="完了メモ（任意）" rows="1"></textarea><button type="submit" class="owner-complete-submit">${icon("M5 12l4 4L19 6")}<span>完了にする</span></button></form>`;
  }
  return `<form class="reply" data-task="${r.id}"><textarea aria-label="${r.title}への返信" placeholder="${names[r.a]} に返信…" rows="1" required></textarea><button type="submit" class="icon-button" aria-label="返信" title="返信" disabled>${icon("M21 3 3 10l8 3 3 8zM11 13 21 3")}</button></form>`;
}
function bindDrafts(container) {
  container.querySelectorAll(".reply").forEach((form) => {
    const task = findTask(
      liveBoard ? form.dataset.task : Number(form.dataset.task),
    );
    if (!task) return;
    const ownerTodo = form.dataset.ownerTodo === "true";
    const field = form.querySelector("textarea");
    field.value = task.draft || "";
    if (!ownerTodo) liveBoard?.bindReplyOptions(form, task, field);
    const canReply = () => {
      if (ownerTodo) return true;
      const decision = form.elements.namedItem("reviewDecision")?.value;
      return decision || (!form.querySelector("input[type=radio][required]") && field.value.trim());
    };
    const updateSubmitAndSize = (initial = false) => {
      task.draft = field.value;
      form.querySelector("button[type=submit]").disabled =
        !canReply();
      if (form.closest(".deck")) return;
      if (!field.value) {
        if (!initial && field.style.height) field.style.height = "";
        return;
      }
      field.style.height = "auto";
      field.style.height = Math.max(44, field.scrollHeight + 2) + "px";
    };
    field.oninput = () => updateSubmitAndSize(false);
    updateSubmitAndSize(true);
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (ownerTodo) {
        if (!task.raw?.assignedToOwner || task.raw?.assignedToMe === false || task.raw?.status !== "pending") return;
        const deck = form.closest(".deck");
        if (deck?.inert) return;
        if (liveBoard) await liveBoard.completeOwn(form, task, field.value.trim(), deck);
        return;
      }
      if (task.k !== 2 || !canReply()) return;
      const deck = form.closest(".deck");
      if (deck?.inert) return;
      if (liveBoard) {
        await liveBoard.send(form, task, field.value.trim(), deck);
        return;
      }
      // Simulate the assigned AI reading the answer and reporting its return.
      task.reply = field.value.trim();
      task.draft = "";
      task.k = 1;
      task.resumed = "返信を確認しました。作業を再開します。";
      if (deck) {
        await advanceCard(deck, "deliver");
        return;
      }
      answered = false;
      refresh();
      if (dialog.open) {
        showDetail(task);
        dialog.scrollTop = dialog.scrollHeight;
      } else {
        $("#sent").innerHTML =
          `返信しました <a href="#todo/${task.id}">履歴を見る</a>`;
        $("#sent").hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => ($("#sent").hidden = true), 4500);
      }
    };
  });
}
function todoEmptyCard(setup) {
  return `<article class="todo-empty-card" aria-labelledby="todo-empty-heading">
    <span class="todo-empty-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>
    </span>
    <div>
      <h2 id="todo-empty-heading">おつかれさま。</h2>
      <p>いま返信が必要なタスクはありません。</p>
      ${setup ? '<a class="setup-agent" href="#agents">AI エージェントを登録する →</a>' : '<a href="#tasks">タスク一覧を見る →</a>'}
    </div>
  </article>`;
}
function placeTodoDeckTools(aboveCards) {
  const tools = $(".deck-tools");
  const anchor = aboveCards ? $("#cards") : $("#todo-empty-status");
  if (aboveCards ? tools.nextElementSibling === anchor : tools.previousElementSibling === anchor)
    return;
  const focused = tools.contains(document.activeElement) ? document.activeElement : null;
  if (aboveCards) anchor.before(tools);
  else anchor.after(tools);
  focused?.focus({ preventScroll: true });
}

function setTodoReplyHistory(visible) {
  const button = $("#reply-history");
  button.hidden = !visible || (Boolean(liveBoard) && phone.matches);
  button.textContent = answered ? "← Todo に戻る" : "返信履歴";
  button.onclick = () => {
    answered = !answered;
    renderTodo();
    scrollTo(0, 0);
  };
}

function renderTodo() {
  const mobileTodo = Boolean(liveBoard) && phone.matches;
  if (mobileTodo) answered = false;
  $("#inbox").hidden = mobileTodo;
  window.takaTodoFlight?.update();
  if (liveBoard?.showTodoLoading()) {
    $("#page-todo").removeAttribute("data-todo-later-featured");
    if ($("#todo-later")) $("#todo-later").hidden = true;
    placeTodoDeckTools(false);
    setTodoReplyHistory(false);
    $("#badge").hidden = true;
    $("#attention").hidden = true;
    $("#prompt").innerHTML =
      "<strong>返信待ちのタスク</strong><small>AI からの質問にここで返信できます。</small>";
    tabs("#inbox", ["返信待ち <b>–</b>", "返信済み <b>–</b>"], Number(answered), (i) => {
      answered = !!i;
      renderTodo();
    });
    return;
  }
  const openQuestions = questions.filter((r) => (r.k === 2 && !r.reply) || r.ownerTodo);
  const pending = liveBoard ? pendingTodoWork() : [];
  const decisions = pending.length;
  const waiting = liveBoard ? showLater(openQuestions, mobileTodo && decisions > 0) : openQuestions;
  const n = waiting.length;
  const ownerCount = waiting.filter((r) => r.ownerTodo).length;
  const questionCount = n - ownerCount;
  const emptyState = liveBoard && !answered && !openQuestions.length && !decisions ? liveBoard.todoEmptyStatus() : "";
  const compact = phone.matches && ["ready", "setup"].includes(emptyState);
  if (liveBoard) {
    $("#page-todo").toggleAttribute("data-todo-compact", compact);
    $("#todo-compact-help").textContent = compact && emptyState === "setup"
      ? "AI と仕事を始めましょう。新しい質問がここに届きます。"
      : "新しい質問がここに届きます。";
    if (compact && emptyState === "ready") {
      const [mood, message] = typeof hayateReaction === "function"
        ? hayateReaction(liveBoard.overview())
        : ["rest", "新しい質問がここに届きます。"];
      $("#todo-compact-status").dataset.mood = mood;
      $("#todo-compact-help").textContent = message;
    } else delete $("#todo-compact-status").dataset.mood;
    $("#todo-compact-setup").hidden = !compact || emptyState !== "setup";
  }
  const announcement = ["ready", "setup"].includes(emptyState) ? "いま返信が必要なタスクはありません。" : "";
  const emptyStatus = $("#todo-empty-status");
  if (emptyStatus.textContent !== announcement) emptyStatus.textContent = announcement;
  $(".home-icon").dataset.flight = n === 0 ? "rest" : n < 3 ? "hover" : "dash";
  if (liveBoard) renderWorkInbox(n, mobileTodo ? [] : pending);
  const badgeTotal = n + decisions;
  $("#badge").textContent = badgeTotal;
  $("#badge").hidden = !badgeTotal;
  if (liveBoard) {
    void window.takaAppBadge?.sync(badgeTotal);
    window.takaDeskMonitor?.refresh?.();
  }
  $("#attention").hidden = !n;
  $("#attention").innerHTML = ownerCount === 0
    ? `返信待ち ${n} 件 ${arrow}`
    : questionCount === 0
      ? `自分のタスク ${n} 件 ${arrow}`
      : `対応待ち ${n} 件 ${arrow}`;
  $("#prompt").innerHTML = n
    ? ownerCount === 0
      ? `<strong>返信待ちのタスクが <b>${n}</b> 件あります</strong><small>カードから担当 AI に直接返信できます。</small>`
      : questionCount === 0
        ? `<strong>自分のタスクが <b>${n}</b> 件あります</strong><small>作業が終わったらカードから完了を記録できます。</small>`
        : `<strong>対応待ちのタスクが <b>${n}</b> 件あります</strong><small>AI への返信や自分担当タスクの完了をここから行えます。</small>`
    : decisions ? `<strong>判断が必要な提案が <b>${decisions}</b> 件あります</strong>`
    : openQuestions.length ? "<strong>あとで確認する質問があります</strong>"
    : emptyState === "stale"
      ? "<strong>返信待ちを確認できませんでした</strong>"
      : liveBoard
        ? "<strong>返信待ちはありません</strong><small>新しい質問が届くとここに表示されます。</small>"
        : "<strong>返信待ちはありません</strong><small>すべての質問に返信しました。</small>";
  tabs(
    "#inbox",
    [`${ownerCount > 0 ? "対応待ち" : "返信待ち"} <b>${n}</b>`, `返信済み <b>${questions.length - openQuestions.length}</b>`],
    Number(answered),
    (i) => {
      answered = !!i;
      renderTodo();
    },
  );
  setTodoReplyHistory((phone.matches && answered) || compact || questions.length !== openQuestions.length);
  $("#position").textContent = "";
  $("#position").removeAttribute("aria-label");
  const cards = $("#cards");
  rememberTodoContext(cards);
  const restoreContextFocus = liveBoard ? captureTodoContextFocus(cards) : () => {};
  const restoreFocus = liveBoard ? captureTodoQuestionFocus(cards) : () => {};
  rememberTodoDownstream(cards);
  const restoreDownstreamFocus = captureTodoDownstreamFocus(cards);
  const finishCards = (visible, previewNext) => {
    bindDrafts(cards);
    if (!liveBoard) return;
    if (!answered && !phone.matches) {
      cards.querySelectorAll(":scope > .card").forEach((card, index) => {
        const ctx = todoContext(visible[index]);
        if (ctx) card.insertAdjacentHTML("beforeend", `<div class="todo-context-slot">${ctx}</div>`);
      });
    }
    if (!answered) bindLater(cards, visible);
    if (!answered) window.takaTodoBinarySwipe?.bind(cards, visible, previewNext);
    const remeasure = bindTodoQuestions(cards);
    restoreFocus();
    restoreContextFocus();
    restoreDownstreamFocus();
    void hydrateTodoTaskMessages(cards, visible).then(remeasure);
  };
  const mobile = phone.matches && !answered && badgeTotal > 0;
  $("#page-todo").classList.toggle("single-todo", mobile);
  placeTodoDeckTools(phone.matches && (mobile || answered));
  if (mobile) {
    const deck = mobileTodo && decisions ? waiting.concat(todoWorkCards(pending)) : waiting;
    // Build the next card with the same controls and content, without advancing
    // the queue or badge until the current decision is actually saved.
    const showDeck = (queue, preview = false) => {
      const entry = renderDeck(queue, preview);
      const next = !preview && entry && queue.length > 1
        ? () => showDeck(queue.filter(row => row !== entry), true) : null;
      finishCards(entry && !entry.source ? [entry] : [], next);
    };
    showDeck(orderTodoWaiting(deck));
    return;
  }
  const visible = answered ? questions.filter((r) => r.reply) : orderTodoWaiting(waiting);
  $("#cards").innerHTML =
    visible
      .map(
        (r) => `
  <article class="card${r.ownerTodo ? " card-owner-todo" : ""}">
  <a href="${link(r, "todo")}" class="cardtitle"><strong>${r.title}</strong><span>詳細 ${arrow}</span></a>
  <div class="author"><span class="task-number">${taskCode(r)}</span>${avatar(r.a)}${names[r.a]}${r.ownerTodo && r.due ? `<span class="due">${!r.raw || r.raw.scheduleId ? `${repeat}${r.due} 予定` : `開始 ${r.due}`}</span>` : ""}<time>${r.time}</time></div>
  ${liveBoard ? `<div class="question">${todoQuestionText(r)}</div>` : `<p class="question">${r.text}</p>`}
  ${liveBoard && !answered ? artifactButton(r.raw) : ""}
  ${answered ? `<div class="mine"><b>あなたの返信${liveBoard ? reviewDecisionBadge(r.reviewDecision ?? r.permissionDecision) : ""}</b>${liveBoard ? '<div class="task-message" data-todo-reply></div>' : "<p></p>"}</div>` : `${todoDownstream(r)}<div class="card-response">${composer(r)}</div>`}</article>`,
      )
      .join("") ||
    (compact ? "" : ["ready", "setup"].includes(emptyState) ? todoEmptyCard(emptyState === "setup")
      : !answered && (openQuestions.length || decisions) ? ""
    : emptyState === "stale" ? '<div class="todo-empty-unavailable"></div>'
      : `<div class="empty">${answered ? "まだ返信したタスクはありません" : '<a href="#tasks">タスク一覧を見る →</a>'}</div>`);
  cards
    .querySelectorAll("[data-todo-reply], .mine p")
    .forEach((p, i) => (p.textContent = visible[i].reply));
  if (liveBoard && !compact && !answered && !badgeTotal) liveBoard.emptyInbox();
  finishCards(visible);
}
const aiResumeWait = "ai-resume";
const aiResumePresentation = ["AIの再開待ち", "#eee7ff", "#5a3696"];
const boardPresentation = (stage) => stage === aiResumeWait ? aiResumePresentation : states[stage];
// Same event distinction as the authenticated inbox: a reply leaves the
// native task waiting_for_input until the assigned AI actually resumes it.
const boardStage = (row) =>
  row.k === 2 && row.raw?.latestKind === "reply" ? aiResumeWait : row.k;
const order = liveBoard ? [-1, 2, aiResumeWait, 1, 0, 3, 4] : [-1, 2, 1, 0, 3];
const taskFilterBar = createTaskFilterBar(
  $(".task-filter-bar"),
  order.slice(1).map((stage) => [stage, boardPresentation(stage)[0]]),
  () => order[stateFilter],
  (value) => { stateFilter = Math.max(0, order.findIndex((stage) => String(stage) === value)); },
  renderBoard,
);
const boardFeed = createBoardFeed();
let showHistory = false;
let expandedStartBoard = null;
function assignmentCard(row, html) {
  if (!liveBoard || row.raw.status !== "pending") return html;
  return `<div class="assignment-wrap">${html}<div class="assignment-footer">${liveBoard.assignmentButton(row)}</div></div>`;
}

const openMobileMessages = new Set();

function compactMobileTaskMessages(list) {
  const candidates = [];
  // Phase 1: measure every eligible row before mutating the DOM so layout is calculated once.
  for (const node of list.querySelectorAll(".task-list-message")) {
    if ((liveBoard && !node.hasAttribute("data-mobile-message-ready")) || !node.getClientRects().length ||
        node.closest("details") || node.contains(document.activeElement)) continue;
    const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
    const completed = Boolean(node.closest('[data-board-stage="3"]'));
    if (node.getBoundingClientRect().height <= lineHeight * (completed ? 1 : 3) + 1) continue;
    const id = node.closest("[data-mobile-task]").dataset.mobileTask;
    // The first line is the report summary. Keep checks, URLs and details in the disclosure.
    const text = node.innerText.trim();
    const pulls = [...new Map(Array.from(node.querySelectorAll("a.github-pr"), a => [a.href, a])).values()];
    candidates.push({ node, completed, id, text, pulls });
  }
  // Phase 2: apply all DOM insertions without interleaving layout reads.
  for (const { node, completed, id, text, pulls } of candidates) {
    const excerpt = document.createElement("div");
    excerpt.className = "mobile-task-excerpt";
    excerpt.textContent = cutQuestionText(completed ? text.split("\n", 1)[0] : text, 180).result;
    const disclosure = document.createElement("details");
    disclosure.className = "mobile-task-message";
    disclosure.innerHTML = '<summary><span class="mobile-task-message__show">本文を表示</span><span class="mobile-task-message__hide">本文を閉じる</span></summary>';
    disclosure.open = openMobileMessages.has(id);
    disclosure.addEventListener("toggle", () => {
      if (!disclosure.isConnected) return;
      if (disclosure.open) openMobileMessages.add(id);
      else openMobileMessages.delete(id);
    });
    if (pulls.length) {
      const links = document.createElement("div");
      links.className = "mobile-pull-requests";
      links.append(...pulls.slice(0, 2).map(a => a.cloneNode(true)));
      node.before(excerpt, links);
    } else node.before(excerpt);
    node.before(disclosure);
    disclosure.append(node);
  }
}

async function prepareBoardMessages(surface, restoreFocus) {
  const pending = liveBoard && surface.id === "list"
    ? [...surface.querySelectorAll("[data-board-message]:not([data-rendering])")]
    : [];
  if (liveBoard) await hydrateBoardTaskMessages(surface);
  if (surface.id !== "list") return;
  pending.forEach((node) => node.setAttribute("data-mobile-message-ready", ""));
  compactMobileTaskMessages(surface);
  if (restoreFocus && document.activeElement === document.body) {
    const row = [...surface.querySelectorAll("[data-mobile-task]")]
      .find((item) => item.dataset.mobileTask === restoreFocus.id);
    const original = restoreFocus.href && [...(row?.querySelectorAll(".task-list-message a") ?? [])]
      .find((link) => link.getAttribute("href") === restoreFocus.href);
    (original || row?.querySelector(".mobile-task-message summary") || row?.querySelector(".task-list-detail"))
      ?.focus({ preventScroll: true });
  }
}

const dirty = { tasks: false, schedules: false, dependencies: false };

function renderBoard({ historyOnly = false } = {}) {
  dirty.tasks = false;
  const board = $("#board");
  const list = $("#list");
  const mobile = phone.matches;
  const focusedMobileMessage = mobile ? document.activeElement?.closest("#list .mobile-task-message") : null;
  const restoreFocus = focusedMobileMessage ? {
    id: focusedMobileMessage.closest("[data-mobile-task]").dataset.mobileTask,
    href: document.activeElement.getAttribute("href"),
  } : undefined;
  const pending = liveBoard && !liveBoard.isReady();
  const { query: q, agent } = taskFilterBar.read();
  const exactNumber = isTaskNumberQuery(q);
  const historyIds = liveBoard?.searchConversation(exactNumber ? "" : q);
  const matchesAssignee = (r) => {
    if (!agent) return true;
    if (!liveBoard) return names[r.a] === agent;
    if (r.raw.assignedToOwner) {
      if (agent === "owner") return r.raw.assignedToMe !== false;
      if (agent.startsWith("user:")) {
        const uid = agent.slice(5);
        if (r.raw.assignedToMe) return false;
        return (
          r.raw.assignedUserId === uid ||
          (!r.raw.assignedUserId && liveBoard.projectOwnerId?.(r.raw.projectId) === uid)
        );
      }
      return false;
    }
    return (
      (r.raw.agentId || r.raw.assignedAgentId || (r.raw.hayate === "classifying" ? "hayate" : "none")) ===
      agent
    );
  };
  const matches = rows.filter(
    (r) =>
      matchesAssignee(r) &&
      (!liveBoard || liveBoard.matches(r)) &&
      (exactNumber ? taskCode(r) === q : historyIds?.has(r.id) || [
        taskCode(r),
        `TK-${r.id}`,
        r.raw?.title ?? r.title,
        r.raw?.description,
        r.raw?.message ?? r.text,
        r.raw?.projectName,
        ...(r.raw?.tags ?? []).map(tag => tag.name),
        r.resumed,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q)),
  );
  const k = order[stateFilter];
  // A number lookup can reveal an older completion. Cancelled tasks still
  // require an explicit history or status selection.
  const current = [], historyRows = [];
  for (const row of matches) {
    const historical = k === -1 && liveBoard && (row.k === 4 ||
      (row.k === 3 && !exactNumber && !liveBoard.completedToday(row)));
    (historical ? historyRows : current).push(row);
  }
  const { visible, periods } = boardHistoryView(current, historyRows, showHistory);
  const byStage = new Map();
  for (const row of visible) {
    const stage = boardStage(row);
    let bucket = byStage.get(stage);
    if (!bucket) byStage.set(stage, (bucket = []));
    bucket.push(row);
  }
  const group = (stage) => (stage === -1 ? visible : byStage.get(stage) || []);
  boardFeed.begin(JSON.stringify([q, agent, $("#project-filter")?.value, k, mobile]));
  tabs(
    "#filters",
    order.map(
      (stage) => {
        const label = stage === -1 ? "すべて" : boardPresentation(stage)[0];
        if (stage !== 2 && stage !== aiResumeWait) return label;
        const kind = stage === 2 ? "human" : "ai";
        return `${label} <b class="review-wait-count--${kind}">${pending ? "–" : group(stage).length}</b>`;
      },
    ),
    stateFilter,
    (i) => {
      stateFilter = i;
      renderBoard();
    },
  );
  board.classList.toggle("single", k !== -1);
  if (pending) {
    const loading = liveBoard.initialPanel(mobile ? "list" : "board");
    if (mobile) {
      list.innerHTML = loading;
      board.replaceChildren();
    } else {
      board.innerHTML = loading;
      list.replaceChildren();
    }
    return;
  }
  const latest = (r) => r.resumed || r.text;
  const stallTag = '<span class="tag stalled-marker" title="担当 AI の最終報告と通信状況を確認してください">停滞中<span class="stall-reason"> · 報告遅れ</span></span>';
  const due = (r) =>
    r.due && (!r.raw || r.raw.scheduleId || r.raw.stepStartAt) ? `<span class="due">${repeat}${r.due} 予定</span>` : "";
  const time = (r) => (!liveBoard && r.reply ? "10:30" : r.time);
  const empty = '<div class="empty">該当するタスクはありません</div>';
  const heading = (stage, count, id = "") => {
    const [label, pale, dark] = boardPresentation(stage);
    return `<h2${id ? ` id="${id}"` : ""} style="--pale:${pale};--dark:${dark}"><i></i>${label}<b>${count}</b></h2>`;
  };
  const boardStatusTag = (row) => {
    const stage = boardStage(row);
    if (stage !== aiResumeWait) return statusTag(stage);
    const [label, pale, dark] = boardPresentation(stage);
    return `<span class="tag" style="background:${pale};color:${dark}">${label}</span>`;
  };
  const historyButton = historyRows.length
    ? `<button type="button" data-board-history aria-expanded="${showHistory}">${showHistory ? "本日分のみ表示" : "過去分を表示"}</button>`
    : "";
  const historyHeading = (count) =>
    `<div class="board-history">${heading(3, count)}${historyButton}</div>`;
  const taskTitle = (r) => {
    const title = `<a class="task-list-detail" href="${link(r, "tasks")}"><strong>${r.title}</strong></a>`;
    return r.childProgress ? `<div class="task-list-heading">${title}${r.childProgress}</div>` : title;
  };
  const taskAvatar = (r) => r.raw?.hayate === "classifying"
    ? '<img class="agent" src="/brand/mascot.svg" alt="ハヤテ" width="32" height="32">'
    : avatar(r.a);
  const taskSnippet = (r) =>
    `<div class="task-list-message task-message${boardStage(r) === 2 ? " question" : ""}"${liveBoard ? ` data-board-message="${escapeHtml(r.id)}"` : ""}>${latest(r)}</div>`;
  const period = (r) => periods.has(r) ? `<div class="board-period">${periods.get(r)}</div>` : "";
  const boardCard = (r) =>
    period(r) + assignmentCard(r, `<article class="card task-list-card" data-task-id="${liveBoard ? escapeHtml(r.id) : r.id}">${r.raw?.stalled ? stallTag : ""}<div class="meta"><span class="task-number">${taskCode(r)}</span>${r.tag ?? ""}${r.labels ?? ""}${historyIds?.has(r.id) ? '<span class="plan-label">会話に一致</span>' : ""}${due(r)}</div>${taskTitle(r)}${taskSnippet(r)}<div class="author">${taskAvatar(r)}${r.raw?.status === "pending" ? "" : names[r.a]}<time>${time(r) || "報告なし"}</time></div></article>`);
  const mobileCard = (r) => {
    const assign = liveBoard && r.raw.status === "pending";
    return `${period(r)}<article class="row task-list-card" data-task-id="${liveBoard ? escapeHtml(r.id) : r.id}" data-mobile-task="${liveBoard ? escapeHtml(r.id) : r.id}">
      ${taskAvatar(r)}<div>
        <div class="author">${taskTitle(r)}</div>
        ${taskSnippet(r)}
        <div class="meta"><span class="task-number">${taskCode(r)}</span>
          ${r.raw?.stalled ? stallTag : boardStatusTag(r)}
          ${assign ? "" : names[r.a]}${r.tag ?? ""}${r.labels ?? ""}${historyIds?.has(r.id) ? '<span class="plan-label">会話に一致</span>' : ""}
          <span class="task-times">${due(r)}<time>${time(r)}</time></span>
        </div>
        ${assign ? liveBoard.assignmentButton(r) : ""}
      </div>
    </article>`;
  };
  const boardId = liveBoard?.boardId();
  const expanded = Boolean(boardId && expandedStartBoard === boardId);
  if (!expanded) expandedStartBoard = null;
  const restoreStartFocus = document.activeElement?.matches("[data-start-wait]");
  function stageFeed(stage, feed, items, card) {
    if (stage !== 0 || !boardId) return boardFeed.render(feed, items, card, empty);
    const { regular, waiting } = splitStartWait(items);
    if (!waiting.length) return boardFeed.render(feed, items, card, empty);
    return boardFeed.render(feed, regular, card, "") +
      `<button type="button" data-start-wait aria-expanded="${expanded}">
        開始時刻待ち <b>${waiting.length}件</b>
      </button>` +
      (expanded ? boardFeed.render(feed + "-timed", waiting, card, "") : "");
  }
  function renderGroups(container, stages, markup) {
    // Re-register every feed, but keep formatted messages above the toggle
    // in place. Replacing them flashes raw text and shifts the tapped button.
    const sections = new Map(stages.map((stage) => [stage, markup(stage)]));
    if (!historyOnly) {
      container.innerHTML = [...sections.values()].join("") || empty;
      return;
    }
    for (const stage of [3, 4]) {
      const previous = container.querySelector(`[data-board-stage="${stage}"]`);
      const html = sections.get(stage) || "";
      if (previous) previous.outerHTML = html;
      else if (html) container.insertAdjacentHTML("beforeend", html);
    }
  }
  const activeSurface = mobile ? list : board;
  if (mobile) {
    if (!historyOnly) board.replaceChildren();
    // Anchor the toggle to the first visible history group, even when there
    // are only cancellations. A collapsed history gets the same header geometry.
    const historyStage = group(3).length ? 3 : 4;
    const mobileStages = k === -1 ? order.slice(1) : [k];
    renderGroups(list, mobileStages, (stage) => {
      const items = group(stage);
      if (stage === 3 && historyButton && !group(historyStage).length) {
        return `<div class="mobile-task-group" data-board-stage="3">
          <div class="board-history mobile-task-group-header"><strong>履歴</strong>${historyButton}</div>
        </div>`;
      }
      if (!items.length) return "";
      const id = "mobile-stage-" + stage;
      const history = stage === historyStage ? historyButton : "";
      const feed = "mobile-" + stage + (history ? "-" + showHistory : "");
      return `<section class="mobile-task-group" data-board-stage="${stage}" aria-labelledby="${id}">
        <div class="board-history mobile-task-group-header">${heading(stage, items.length, id)}${history}</div>
        ${stageFeed(stage, feed, items, mobileCard)}
      </section>`;
    });
    boardFeed.activate(prepareBoardMessages);
    void prepareBoardMessages(list, restoreFocus);
  } else {
    if (!historyOnly) list.replaceChildren();
    const activeColumns = k === -1 ? [0, 1, 2, 3] : [k];
    if (k === -1 && liveBoard) {
      if (group(aiResumeWait).length) activeColumns.push(aiResumeWait);
      if (group(4).length) activeColumns.push(4);
    }
    renderGroups(board, activeColumns, (i) => {
      const items = group(i);
      const title = i === 3 && k === -1 && liveBoard
        ? historyHeading(items.length)
        : heading(i, items.length);
      return `<div class="column" data-board-stage="${i}">${title}<div class="stack">${stageFeed(i, `lane-${i}${i === 3 && k === -1 ? "-" + showHistory : ""}`, items, boardCard)}</div></div>`;
    });
    boardFeed.activate(prepareBoardMessages);
    if (liveBoard) void prepareBoardMessages(board);
  }

  const startToggle = activeSurface.querySelector("[data-start-wait]");
  if (startToggle && !historyOnly) {
    startToggle.onclick = () => {
      expandedStartBoard = expanded ? null : boardId;
      renderBoard();
    };
    if (restoreStartFocus) startToggle.focus({ preventScroll: true });
  }
  for (const button of activeSurface.querySelectorAll("[data-board-history]")) {
    button.addEventListener("click", () => {
      const container = button.closest("#list, #board");
      showHistory = !showHistory;
      renderBoard({ historyOnly: true });
      container.querySelector("[data-board-history]")?.focus({ preventScroll: true });
    });
  }
  window.takaBulkActions?.decorate(activeSurface);
}
function renderPlans() {
  dirty.schedules = false;
  if (liveBoard) return liveBoard.renderRuns();
  $("#overview").innerHTML =
    `<img src="../../assets/brand/mascot.svg" alt=""><div><strong>今日の実行状況　<b>${count(3)}</b> / ${allRuns.length} 件完了</strong><small>進行中 ${count(1)}　確認待ち ${count(2)}　未着手 ${count(0)}</small></div>`;
  const filter = (p, i) => i === 0 || !!p.paused === (i === 2);
  tabs(
    "#active",
    ["すべて", "有効", "停止中"].map(
      (label, i) =>
        `${label} <b>${plans.filter((p) => filter(p, i)).length}</b>`,
    ),
    planFilter,
    (i) => {
      planFilter = i;
      renderPlans();
    },
  );
  const opened = new Map(
    Array.from(document.querySelectorAll(".plan[open]"), (el) => [
      el.id,
      el.lastElementChild.scrollTop,
    ]),
  );
  $("#plans").innerHTML = plans
    .map((plan, i) => {
      const { when, next, runs, paused } = plan;
      const r = runs[0],
        many = runs.length > 1;
      const bar = many
        ? `<div class="slots" aria-hidden="true">${runs.map((run) => `<i class="${run.k === 3 ? "finished" : ""}"></i>`).join("")}</div><div class="hours"><span>0時</span><span>6時</span><span>12時</span><span>18時</span><span>24時</span></div>`
        : "";
      return `<details class="card plan" id="plan${i}" ${filter(plan, planFilter) ? "" : "hidden"}><summary><span class="plan-title"><strong>${r.title}</strong>${icon("M5 9l7 7 7-7")}</span><span class="hint">${repeat}${when}</span>${bar}
  <div class="meta">${many ? `<b>${completed(runs)} / ${runs.length} 件完了</b>` : statusTag(r.k) + names[r.a]}<span>${paused ? "停止中" : "次回 " + next}</span></div></summary>
  <div class="runs">${runs.map((run) => `<a href="${link(run, "schedules")}"><time>${run.due}</time>${statusTag(run.k)} ${names[run.a]}<small>TK-${run.id}</small>${arrow}</a>`).join("")}</div></details>`;
    })
    .join("");
  document.querySelectorAll(".plan").forEach((el) => {
    const panel = el.lastElementChild;
    el.ontoggle = () => {
      if (el.open && panel.children.length > 1 && !panel.scrollTop)
        panel.scrollTop = panel.firstElementChild.offsetHeight * 9;
    };
    if (opened.has(el.id)) {
      el.open = true;
      panel.scrollTop = opened.get(el.id);
    }
  });
}
const dependencyView = createDependencyView($("#page-dependencies"));
function renderDependencies() {
  dirty.dependencies = false;
  const loading = liveBoard && !liveBoard.isReady() ? liveBoard.initialPanel("dependencies") : "";
  dependencyView(rows, Boolean(liveBoard), loading, liveBoard?.readyPrerequisites());
}
function isPageVisible(page) {
  return currentPage === page || Boolean($("#page-" + page)?.hasAttribute("data-tab-swipe-neighbor"));
}
function flushDirty(page) {
  if (page === "tasks" && dirty.tasks) renderBoard();
  else if (page === "schedules" && dirty.schedules) renderPlans();
  else if (page === "dependencies" && dirty.dependencies) renderDependencies();
}
function refresh() {
  if (currentPage === "create") liveBoard?.renderCreate();
  else if ($("#page-create")?.hasAttribute("data-tab-swipe-neighbor"))
    liveBoard?.renderCreate({ preview: true });
  renderTodo();
  if (isPageVisible("tasks")) renderBoard();
  else dirty.tasks = true;
  if (isPageVisible("schedules")) renderPlans();
  else dirty.schedules = true;
  if (isPageVisible("dependencies")) renderDependencies();
  else dirty.dependencies = true;
}

const pages = {
  todo: "Todo",
  ...(liveBoard ? { notices: "お知らせ", create: "作成" } : {}),
  tasks: "タスク一覧",
  dependencies: "依存関係",
  schedules: "定期タスク",
};
let currentPage = "";
let detailReturnScroll = 0;
let createOrigin;
function leaveCreate() {
  if (history.state?.fromCreateEntry) history.back();
  else {
    history.replaceState({}, "", "#tasks");
    route();
  }
}
let restoreTodoDownstreamFocus;
let dependencyOrigin;
function detailIsOpen() {
  return liveBoard ? !dialog.hidden : dialog.open;
}
function showDetail(task) {
  if (liveBoard) {
    if (!detailIsOpen()) detailReturnScroll = window.scrollY;
    return openTask(task, pages[currentPage]);
  }
  openTask(task, pages[currentPage]);
  bindDrafts(dialog);
  document.title = "taka | " + task.title;
}
function goBack() {
  if (history.state?.from === currentPage) history.back();
  else location.replace("#" + currentPage);
}
function openBoardLink(hash) {
  history.pushState({ from: currentPage }, "", hash);
  route();
}
dialog.oncancel = (e) => {
  e.preventDefault();
  goBack();
};
document.addEventListener("click", (e) => {
  if (window.takaBulkActions?.handleCardClick(e)) return;
  let a = e.target.closest("a");
  if (!a && e.button === 0 && !e.target.closest("button, input, select, textarea, .mobile-task-message")) {
    const card = e.target.closest(".task-list-card");
    const selection = window.getSelection();
    if (card && (selection?.isCollapsed !== false || !card.contains(selection.anchorNode)))
      a = card.querySelector(".task-list-detail");
  }
  if (
    !a ||
    !a.getAttribute("href")?.startsWith("#") ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    e.altKey
  )
    return;
  if (window.takaSettings?.navigate(a, route)) {
    e.preventDefault();
    return;
  }
  if (a.hash === "#todo" && (currentPage !== "todo" || answered)) {
    answered = false;
    // The hidden form still owns the pending decision and its undo action.
    if (!$("#cards [data-binary-pending]")) renderTodo();
  }
  if (liveBoard && a.hash === "#create") {
    e.preventDefault();
    if (currentPage === "create") return $("#create-heading").focus({ preventScroll: true });
    createOrigin = { hash: location.hash || "#todo", y: window.scrollY };
    history.pushState({ fromCreateEntry: true }, "", "#create");
    route();
    return;
  }
  if ((liveBoard && (a.hash === "#notices" || boardTabSwipe.committing)) || a.hash.includes("/")) {
    if (a.hash === "#notices" && a.hash === location.hash) {
      e.preventDefault();
      $("#notice-heading").focus({ preventScroll: true });
      return;
    }
    if (a.closest(".todo-downstream"))
      restoreTodoDownstreamFocus = captureTodoDownstreamFocus($("#cards"), a);
    if (a.closest("#page-dependencies") && !a.matches(".df-item")) dependencyOrigin = a;
    e.preventDefault();
    openBoardLink(a.hash);
  }
});
function route() {
  // This also covers pushState navigation, which emits no popstate event.
  const swiped = boardTabSwipe?.committing;
  boardTabSwipe?.reset();
  liveBoard?.resetPullRefresh();
  window.takaTodoFlight?.update();
  let [target, id, planId] = location.hash.slice(1).split("/");
  if (liveBoard && target === "todo-notices") {
    target = "notices";
    history.replaceState(history.state, "", "#notices" + (id ? "/" + id : ""));
  }
  $(".mcp-link")?.setAttribute(
    "aria-current",
    ["agents", "mcp"].includes(target) ? "page" : "false",
  );
  const setting = preferences.title(target);
  const page = setting
    ? "settings"
    : Object.hasOwn(pages, target)
      ? target
      : "todo";
  const landing = window.takaSettings?.before(target, currentPage);
  window.takaMobileSky?.route(page);
  // #schedules/<taskId> still addresses a single run.
  const planRoute = liveBoard && page === "schedules" && id === "plan" && planId;
  const task = !planRoute && !setting && page !== "create" && findTask(liveBoard ? id : Number(id));
  preferences.route(target, id, currentPage, planId);
  $("#sent").hidden = true;
  if (detailIsOpen() && !task) {
    if (liveBoard) {
      dialog.hidden = true;
      dialog.replaceChildren();
      if (currentPage === page) scrollTo(0, detailReturnScroll);
    } else {
      dialog.close();
      document.body.style.overflow = "";
    }
    bindDrafts($("#cards"));
    if (page === "todo") restoreTodoDownstreamFocus?.();
    if (page === "dependencies" && dependencyOrigin?.isConnected)
      dependencyOrigin.focus({ preventScroll: true });
    dependencyOrigin = undefined;
    restoreTodoDownstreamFocus = undefined;
    if (page === "notices" && currentPage === page)
      $("#notice-heading").focus({ preventScroll: true });
  }
  document.title = "taka | " + (setting || pages[page]);
  if (page === "dependencies" && currentPage === page && !task) renderDependencies();
  if (currentPage !== page) {
    if (currentPage === "todo" && !landing) window.takaTodoFlight?.leave();
    const leftCreate = currentPage === "create";
    if (leftCreate) liveBoard?.unmountCreate();
    if (page !== "tasks") {
      taskFilterBar.close();
      window.takaBulkActions?.onRouteChange(page);
    }
    currentPage = page;
    document
      .querySelectorAll("main>section")
      .forEach((el) => (el.hidden = el.id !== "page-" + page));
    document
      .querySelectorAll("nav a")
      .forEach((a) =>
        a.setAttribute(
          "aria-current",
          a.hash === "#" + (page === "dependencies" ? "tasks" : page) ? "page" : "false",
        ),
      );
    liveBoard?.setNoticeDestination(page === "notices");
    if (page === "todo" && !$("#cards [data-binary-pending]")) bindDrafts($("#cards"));
    if (page === "dependencies") {
      renderDependencies();
      $("#dependency-heading").focus({ preventScroll: true });
    }
    const returnToOrigin = leftCreate && createOrigin?.hash === (location.hash || "#todo");
    scrollTo(0, returnToOrigin ? createOrigin.y : 0);
    if (returnToOrigin && !swiped && !task && $("#mobile-new-request").getClientRects().length)
      $("#mobile-new-request").focus({ preventScroll: true });
    if (page === "create") {
      liveBoard?.renderCreate();
      $("#create-heading").focus({ preventScroll: true });
    }
    if (page === "notices" && !task && !returnToOrigin) $("#notice-heading").focus({ preventScroll: true });
  }
  if (liveBoard && !task) {
    if (liveBoard.routePlan(planRoute || null)) dirty.schedules = false;
  }
  window.takaScheduleCalendar?.onRoute?.(page);
  flushDirty(page);
  // A snapshot hydrated on another tab had no visible rows to measure.
  if (page === "tasks" && !task && phone.matches) compactMobileTaskMessages($("#list"));
  if (task) showDetail(task);
  else if (liveBoard?.isReady() && target === "tasks" && id) {
    // A mail link can arrive in a tab whose last snapshot predates the task.
    const destination = location.hash;
    liveBoard.sync(true).then((loaded) => {
      const fresh = findTask(id);
      if (loaded && location.hash === destination && fresh) showDetail(fresh);
    });
  }
  landing?.();
}

const globalHeader = $("body > header");
const updateTaskBoardHeaderOffset = () => {
  $("#board").style.setProperty(
    "--task-board-header-offset",
    globalHeader.getBoundingClientRect().height + "px",
  );
};
updateTaskBoardHeaderOffset();
if (typeof ResizeObserver !== "undefined")
  new ResizeObserver(updateTaskBoardHeaderOffset).observe(globalHeader, { box: "border-box" });

phone.addEventListener("change", () => {
  renderTodo();
  if (isPageVisible("tasks")) renderBoard();
  else dirty.tasks = true;
});
let mobileCompactFrame = 0;
window.addEventListener("resize", () => {
  if (!phone.matches || currentPage !== "tasks" || mobileCompactFrame) return;
  mobileCompactFrame = requestAnimationFrame(() => {
    mobileCompactFrame = 0;
    compactMobileTaskMessages($("#list"));
  });
});
const boardTabSwipe = liveBoard && installBoardTabSwipe({
  activePage: () => currentPage,
  resetPull: () => liveBoard.resetPullRefresh({ animate: true }),
  prepare(destination) {
    if (destination === "create") liveBoard.renderCreate({ preview: true });
    if (destination === "schedules") window.takaScheduleCalendar?.mount?.({ load: false });
    if (destination === "notices" || destination === "todo")
      liveBoard.setNoticeDestination(destination === "notices");
    flushDirty(destination);
  },
  finish(destination) {
    if (destination === "create") liveBoard.unmountCreate();
    if (destination === "notices" || destination === "todo")
      liveBoard.setNoticeDestination(currentPage === "notices");
  },
});
preferences.init();
watchTodoKeyboard();
window.onpopstate = route;
if (liveBoard) liveBoard.start();
else {
  route();
  refresh();
}
