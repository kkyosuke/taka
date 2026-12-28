// Inline context blocks (AI instructions & tasks), picker popover, flight animation, and fullscreen viewer.
const hayateContextMax = 5;

const hayateContextIcons = {
  instruction: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z"/><path d="M5 19h14"/></svg>`,
  task: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 12l2 2 4-4"/></svg>`,
  image: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 15l-5-5L5 19"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  at: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>`,
  chevron: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>`,
  external: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14L21 3"/></svg>`,
  back: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>`,
};

function hayateContextKey(item) {
  if (!item) return "";
  if (item.kind === "task") return "task:" + item.taskId;
  if (item.kind === "instruction_overview") return "instruction_overview:" + (item.projectId || "");
  return "instruction:" + item.hook + ":" + (item.projectId || "");
}

function hayateContextRef(item) {
  if (item.kind === "task") return { kind: "task", taskId: item.taskId };
  if (item.kind === "instruction_overview") {
    return item.projectId ? { kind: "instruction_overview", projectId: item.projectId } : { kind: "instruction_overview" };
  }
  return item.projectId
    ? { kind: "instruction", hook: item.hook, projectId: item.projectId }
    : { kind: "instruction", hook: item.hook };
}

function hayateTaskStatus(task, now = Date.now()) {
  if (!task) return "";
  if (task.status === "in_progress" && task.paused) return "一時停止中";
  if (typeof waitingReason === "function") {
    const normalized = Array.isArray(task.blockedBy) ? task : { ...task, blockedBy: [] };
    const reason = waitingReason(normalized, now);
    if (
      reason?.[0] &&
      (reason[0] === "開始時刻待ち" ||
        reason[0].startsWith("先行タスク待ち") ||
        reason[0] === "再開が遅れています" ||
        reason[0] === "報告遅れ")
    ) {
      return reason[0];
    }
  } else if (task.status === "pending") {
    if (task.blockedBy?.length) return `先行タスク待ち ${task.blockedBy.length}件`;
    const waitUntil = Math.max(
      task.scheduledAt ? Date.parse(task.scheduledAt) : -Infinity,
      task.stepStartAt ? Date.parse(task.stepStartAt) : -Infinity,
      task.startAt ? Date.parse(task.startAt) : -Infinity,
    );
    if (waitUntil > now) return "開始時刻待ち";
  }
  if (task.status === "pending" && task.hasPrivateBlocker) return "先行タスク待ち";
  if (typeof awaitsAgentResume === "function" && awaitsAgentResume(task)) return "AIの再開待ち";
  return statusLabels[task.status];
}

function hayateContextChipMeta(item) {
  if (item.kind === "task") {
    const label = hayateTaskStatus(item) || "";
    return label || (item.number ? "#" + item.number : "タスク");
  }
  if (item.version != null) return "v" + item.version;
  return item.kind === "instruction_overview" ? "全体" : "指示";
}

function hayateContextChipTitle(item) {
  if (item.kind === "task") return "#" + item.number + " " + item.title;
  if (item.kind === "instruction_overview") return item.scopeName && item.scopeName !== "ボード全体"
    ? "AIへの指示（" + item.scopeName + "）"
    : "AIへの指示";
  return item.label || item.hook;
}

function hayateContextSummaryLine(item) {
  if (item.kind === "task") return `タスク #${item.number}「${item.title}」`;
  const scope = item.scopeName || "ボード全体";
  const ver = item.version != null ? `・v${item.version}` : "";
  if (item.kind === "instruction_overview") return `AIへの指示（${scope}${ver}・全体）`;
  return `AIへの指示「${item.label || item.hook}」（${scope}${ver}）`;
}

function hayateContextFromTask(task) {
  const assignee = task.assignedToOwner
    ? (task.assignedToMe ? "自分" : (task.assignedUserName || (task.sharedProject ? "所有者" : "自分")))
    : (task.agentName || task.assignedAgentName || "担当未定");
  return {
    kind: "task",
    taskId: task.id,
    number: task.number,
    title: task.title,
    status: task.status,
    latestKind: task.latestKind,
    controlKind: task.controlKind,
    paused: task.paused,
    stalled: task.stalled,
    resumeOverdue: task.resumeOverdue,
    scheduledAt: task.scheduledAt || null,
    stepStartAt: task.stepStartAt || null,
    startAt: task.startAt || null,
    scheduleId: task.scheduleId || null,
    blockedBy: Array.isArray(task.blockedBy) ? task.blockedBy : [],
    ...(task.hasPrivateBlocker ? { hasPrivateBlocker: true } : {}),
    assignedToOwner: Boolean(task.assignedToOwner),
    priority: task.priority,
    dueOn: task.dueOn || null,
    projectId: task.projectId || "",
    projectName: task.projectName || "",
    assigneeName: assignee,
    description: task.description || "",
  };
}

function createHayateContextChip(item, { removable = false, history = false, onOpen, onRemove, uid } = {}) {
  const kindAttr = item.kind === "task" ? "task" : "instruction";
  const title = hayateContextChipTitle(item);
  const meta = hayateContextChipMeta(item);
  const iconSvg = hayateContextIcons[kindAttr];

  if (history) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hayate-ctx-chip hayate-ctx-history";
    button.dataset.kind = kindAttr;
    button.dataset.ctxKey = hayateContextKey(item);
    if (uid) button.dataset.ctxUid = uid;
    button.setAttribute("aria-label", `${hayateContextSummaryLine(item)} の詳細を全画面で表示`);
    button.title = hayateContextSummaryLine(item);

    const iconWrap = document.createElement("span");
    iconWrap.className = "hayate-ctx-icon";
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.innerHTML = iconSvg;

    const labelEl = document.createElement("span");
    labelEl.className = "hayate-ctx-label";
    labelEl.textContent = title;

    const metaEl = document.createElement("span");
    metaEl.className = "hayate-ctx-meta";
    metaEl.textContent = meta;

    const arrow = document.createElement("span");
    arrow.className = "hayate-ctx-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.innerHTML = hayateContextIcons.chevron;

    button.append(iconWrap, labelEl, metaEl, arrow);
    if (onOpen) button.onclick = () => onOpen(item, button);
    return button;
  }

  const chip = document.createElement("span");
  chip.className = "hayate-ctx-chip";
  chip.setAttribute("role", "listitem");
  chip.dataset.kind = kindAttr;
  chip.dataset.ctxKey = hayateContextKey(item);

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "hayate-ctx-open";
  openBtn.setAttribute("aria-label", `${hayateContextSummaryLine(item)} の詳細を全画面で表示`);
  openBtn.title = hayateContextSummaryLine(item);

  const iconWrap = document.createElement("span");
  iconWrap.className = "hayate-ctx-icon";
  iconWrap.setAttribute("aria-hidden", "true");
  iconWrap.innerHTML = iconSvg;

  const labelEl = document.createElement("span");
  labelEl.className = "hayate-ctx-label";
  labelEl.textContent = title;

  const metaEl = document.createElement("span");
  metaEl.className = "hayate-ctx-meta";
  metaEl.textContent = meta;

  openBtn.append(iconWrap, labelEl, metaEl);
  openBtn.onclick = () => onOpen?.(item, chip);
  chip.append(openBtn);

  if (removable) {
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "hayate-ctx-remove";
    removeBtn.setAttribute("aria-label", `${title} をコンテキストから外す`);
    removeBtn.title = "外す";
    removeBtn.innerHTML = hayateContextIcons.close;
    removeBtn.onclick = event => {
      event.stopPropagation();
      onRemove?.(item, chip);
    };
    chip.append(removeBtn);
  }
  return chip;
}

// Shared-element flight from the consultation trigger into the composer's inline context slot.
function animateHayateContextFlight(dialog, chip, sourceRect) {
  if (!chip || !sourceRect || reducedMotion.matches) return [];
  const targetRect = chip.getBoundingClientRect();
  if (!targetRect.width || !targetRect.height || !sourceRect.width) return [];

  const ghost = chip.cloneNode(true);
  ghost.classList.add("hayate-ctx-ghost");
  ghost.setAttribute("aria-hidden", "true");
  ghost.querySelectorAll("button").forEach(btn => { btn.tabIndex = -1; });
  Object.assign(ghost.style, {
    position: "fixed",
    left: targetRect.left + "px",
    top: targetRect.top + "px",
    maxWidth: targetRect.width + 8 + "px",
    zIndex: "10",
    pointerEvents: "none",
    margin: "0",
  });
  chip.style.visibility = "hidden";
  dialog.append(ghost);

  const startX = sourceRect.left + Math.min(20, sourceRect.width * 0.12);
  const startY = sourceRect.top + Math.min(14, sourceRect.height * 0.25);
  const dx = startX - targetRect.left;
  const dy = startY - targetRect.top;
  const arcX = dx * 0.45 + (dx >= 0 ? 18 : -18);
  const arcY = Math.min(dy * 0.45, dy * 0.5 - 32);

  const animations = [];
  const sky = dialog.querySelector(".ask-weather");
  if (sky) {
    const openAnim = sky.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 340, easing: "ease-out", fill: "both",
    });
    openAnim.id = "hayate-context-open";
    animations.push(openAnim);
  }
  const mascot = dialog.querySelector(".ask-sky");
  if (mascot) {
    animations.push(mascot.animate([
      { opacity: 0, transform: "translateY(-20px) scale(.88)" },
      { opacity: 1, transform: "none" },
    ], { duration: 440, easing: "cubic-bezier(.22,1,.36,1)", fill: "both" }));
  }
  const form = dialog.querySelector("form");
  if (form) {
    animations.push(form.animate([
      { opacity: 0, transform: "translateY(22px)" },
      { opacity: 1, transform: "none" },
    ], { duration: 360, delay: 60, easing: "cubic-bezier(.22,1,.36,1)", fill: "both" }));
  }

  const flight = ghost.animate([
    { offset: 0, transform: `translate(${dx}px, ${dy}px) scale(1.12) rotate(-2deg)`, opacity: 0.92 },
    { offset: 0.36, transform: `translate(${arcX}px, ${arcY}px) scale(1.07) rotate(2.5deg)`, opacity: 1 },
    { offset: 0.82, transform: "translate(0px, -4px) scale(1.04) rotate(-.8deg)", opacity: 1 },
    { offset: 1, transform: "translate(0px, 0px) scale(1) rotate(0deg)", opacity: 1 },
  ], { duration: 520, easing: "cubic-bezier(.22,1,.36,1)", fill: "both" });
  flight.id = "hayate-context-flight";
  animations.push(flight);

  let cleaned = false;
  const finish = (landed) => {
    if (cleaned) return;
    cleaned = true;
    ghost.remove();
    chip.style.visibility = "";
    if (landed && chip.isConnected && !reducedMotion.matches) {
      chip.classList.remove("is-landed");
      void chip.offsetWidth;
      chip.classList.add("is-landed");
      chip.addEventListener("animationend", () => chip.classList.remove("is-landed"), { once: true });
    }
  };
  Promise.allSettled(animations.map(a => a.finished)).then(() => {
    finish(dialog.open);
    for (const a of animations) a.cancel();
  });
  dialog.addEventListener("close", () => {
    for (const a of animations) a.cancel();
    finish(false);
  }, { once: true });
  return animations;
}

// Fullscreen inspection modal when clicking any context block (in composer or chat history).
function openHayateContextModal(hostDialog, item, { boardId, originEl, onNavigate, onDecision } = {}) {
  if (!hostDialog.open) return;
  hostDialog.querySelector(".hayate-workspace[open]")?.close();
  if (hostDialog.querySelector(".hayate-context-modal[open]")) return;
  const workspace = item.kind === "task";
  const alongside = originEl?.matches(".hayate-result:not([data-dialog]), [data-pinned]");
  const wide = matchMedia("(min-width:960px)");
  const modal = document.createElement("dialog");
  modal.className = "hayate-context-modal";
  if (workspace) {
    modal.classList.add("hayate-workspace");
    if (originEl?.hasAttribute("data-dialog")) modal.classList.add("hayate-task-dialog");
    modal.dataset.task = item.taskId;
  }
  modal.setAttribute("aria-labelledby", "hayate-ctx-modal-title");
  const hooks = window.instructionHooks || [];
  const hookById = new Map(hooks.map(h => [h.id, h]));

  modal.innerHTML = `<div class="hayate-ctx-modal-head">
      <div class="hayate-ctx-modal-ident">
        <span class="hayate-ctx-modal-icon" aria-hidden="true"></span>
        <span class="hayate-ctx-modal-kind"></span>
        <span class="hayate-ctx-modal-pill"></span>
      </div>
      <button type="button" class="hayate-ctx-modal-close" aria-label="閉じる">${hayateContextIcons.close}</button>
    </div>
    <div class="hayate-ctx-modal-scroll">
      <div class="hayate-ctx-modal-inner">
        <div class="hayate-ctx-modal-body"></div>
      </div>
    </div>
    <div class="hayate-ctx-modal-foot">
      <button type="button" class="hayate-ctx-modal-jump" hidden>${hayateContextIcons.external}<span></span></button>
      <button type="button" class="hayate-ctx-modal-done">チャットに戻る</button>
    </div>`;

  const iconBox = modal.querySelector(".hayate-ctx-modal-icon");
  const kindLabel = modal.querySelector(".hayate-ctx-modal-kind");
  const pillLabel = modal.querySelector(".hayate-ctx-modal-pill");
  const body = modal.querySelector(".hayate-ctx-modal-body");
  const jumpBtn = modal.querySelector(".hayate-ctx-modal-jump");
  const closeBtn = modal.querySelector(".hayate-ctx-modal-close");
  const doneBtn = modal.querySelector(".hayate-ctx-modal-done");

  let originStr = "50% 50%";
  if (originEl && typeof originEl.getBoundingClientRect === "function") {
    const r = originEl.getBoundingClientRect();
    if (r.width && r.height && innerWidth && innerHeight) {
      const cx = Math.max(0, Math.min(100, ((r.left + r.width / 2) / innerWidth) * 100));
      const cy = Math.max(0, Math.min(100, ((r.top + r.height / 2) / innerHeight) * 100));
      originStr = `${cx.toFixed(1)}% ${cy.toFixed(1)}%`;
    }
  }
  modal.style.transformOrigin = originStr;

  let closing = false;
  let loadSeq = 0;
  function closeModal(immediate = false) {
    if (closing || !modal.open) return;
    closing = true;
    loadSeq++;
    const finalize = () => {
      if (modal.open) modal.close();
      modal.remove();
      if (!immediate && originEl?.isConnected && hostDialog.open) {
        const focusTarget = originEl.matches("button,a") ? originEl : originEl.querySelector("button");
        focusTarget?.focus({ preventScroll: true });
      }
    };
    if (immediate || reducedMotion.matches) return finalize();
    const anim = modal.animate([
      { opacity: 1, transform: "scale(1)", borderRadius: "0px" },
      { opacity: 0, transform: "scale(.9)", borderRadius: "20px" },
    ], { duration: 180, easing: "ease-in", fill: "forwards" });
    anim.onfinish = anim.oncancel = finalize;
  }

  closeBtn.onclick = doneBtn.onclick = () => closeModal();
  modal.oncancel = event => {
    event.preventDefault();
    event.stopPropagation();
    closeModal();
  };

  function setHeader(kind, kindText, pillText) {
    const isTask = kind === "task";
    iconBox.dataset.kind = isTask ? "task" : "instruction";
    iconBox.innerHTML = hayateContextIcons[isTask ? "task" : "instruction"];
    kindLabel.textContent = kindText;
    pillLabel.textContent = pillText;
    pillLabel.hidden = !pillText;
  }

  function setJump(label, hash) {
    if (!hash || !onNavigate) {
      jumpBtn.hidden = true;
      return;
    }
    jumpBtn.hidden = false;
    jumpBtn.querySelector("span").textContent = label;
    jumpBtn.onclick = () => {
      closeModal(true);
      onNavigate(hash, originEl);
    };
  }

  async function renderInstructionDetail(target, backToOverview = null) {
    const ticket = ++loadSeq;
    const meta = hookById.get(target.hook);
    const scopeName = target.scopeName || (target.projectId ? "プロジェクト" : "ボード全体");
    const verText = target.version != null ? `${scopeName} · v${target.version}` : scopeName;
    setHeader("instruction", "AIへの指示", verText);
    setJump("AIへの指示を開く", "#instructions");

    body.replaceChildren();
    if (backToOverview) {
      const back = document.createElement("button");
      back.type = "button";
      back.className = "hayate-ctx-modal-back";
      back.innerHTML = hayateContextIcons.back + "<span>タイミング一覧に戻る</span>";
      back.onclick = () => void renderInstructionOverview(backToOverview);
      body.append(back);
    }

    const heading = document.createElement("h2");
    heading.id = "hayate-ctx-modal-title";
    heading.textContent = meta?.label || target.label || target.hook;
    body.append(heading);

    const ruleCard = document.createElement("div");
    ruleCard.className = "hayate-ctx-card";
    const ruleLabel = document.createElement("h3");
    ruleLabel.textContent = target.projectId && meta?.projectSupported !== false
      ? "プロジェクトのルール"
      : "作業・報告のルール";
    const ruleBody = document.createElement("p");
    ruleBody.className = "hayate-ctx-pre";
    ruleBody.textContent = target.instructions !== undefined
      ? (target.instructions || "このタイミングに指示はありません。")
      : "指示を読み込んでいます…";
    ruleCard.append(ruleLabel, ruleBody);
    body.append(ruleCard);

    let inheritedCard;
    const isSharedProjectTarget = Boolean(
      target.projectId &&
      liveBoard.overview()?.projects?.find((p) => p.id === target.projectId)?.shared,
    );
    if (target.projectId && meta?.projectSupported !== false && !isSharedProjectTarget) {
      inheritedCard = document.createElement("div");
      inheritedCard.className = "hayate-ctx-card";
      const inhLabel = document.createElement("h3");
      inhLabel.textContent = "一緒に送信されるボード全体のルール";
      const inhBody = document.createElement("p");
      inhBody.className = "hayate-ctx-pre";
      inhBody.textContent = target.boardInstructions !== undefined
        ? (target.boardInstructions || "（ボード全体の指示はありません）")
        : "読み込み中…";
      inheritedCard.append(inhLabel, inhBody);
      body.append(inheritedCard);
    }

    if (meta) {
      const triggerCard = document.createElement("div");
      triggerCard.className = "hayate-ctx-card";
      const trigLabel = document.createElement("h3");
      trigLabel.textContent = "自動送信されるタイミング";
      const whenP = document.createElement("p");
      whenP.className = "hayate-ctx-muted";
      whenP.textContent = meta.when;
      const toolsDiv = document.createElement("div");
      toolsDiv.className = "hayate-ctx-tools";
      for (const toolName of meta.tools) {
        const code = document.createElement("code");
        code.textContent = toolName;
        toolsDiv.append(code);
      }
      triggerCard.append(trigLabel, whenP, toolsDiv);
      body.append(triggerCard);
    }

    try {
      const effectiveProject = target.projectId && meta?.projectSupported !== false ? target.projectId : "";
      const params = effectiveProject ? { project_id: effectiveProject, hook: target.hook } : { hook: target.hook };
      const result = await liveBoard.api("instructions?" + new URLSearchParams(params));
      if (ticket !== loadSeq || !modal.open) return;
      if (boardId && result.boardId && result.boardId !== boardId) throw Error("ボードが一致しません");
      pillLabel.textContent = `${scopeName} · v${result.version}`;
      ruleBody.textContent = result.instructions || "このタイミングに指示はありません。";
      if (inheritedCard) {
        inheritedCard.querySelector("p").textContent = result.board_instructions || "（ボード全体の指示はありません）";
      }
    } catch {
      if (ticket !== loadSeq || !modal.open) return;
      if (target.instructions === undefined) {
        ruleBody.textContent = "指示を取得できませんでした。";
      }
    }
  }

  async function renderInstructionOverview(target) {
    const ticket = ++loadSeq;
    const scopeName = target.scopeName || (target.projectId ? "プロジェクト" : "ボード全体");
    const verText = target.version != null ? `${scopeName} · v${target.version}` : scopeName;
    setHeader("instruction", "AIへの指示", verText);
    setJump("AIへの指示を開く", "#instructions");

    body.replaceChildren();
    const heading = document.createElement("h2");
    heading.id = "hayate-ctx-modal-title";
    heading.textContent = "AIへの指示（タイミング一覧）";
    const status = document.createElement("p");
    status.className = "hayate-ctx-muted";
    status.textContent = "設定状況を読み込んでいます…";
    const listWrap = document.createElement("div");
    listWrap.className = "hayate-ctx-hook-list";
    body.append(heading, status, listWrap);

    try {
      const query = target.projectId ? "?" + new URLSearchParams({ project_id: target.projectId }) : "";
      const summary = await liveBoard.api("instructions/summary" + query);
      if (ticket !== loadSeq || !modal.open) return;
      if (boardId && summary.boardId && summary.boardId !== boardId) throw Error("ボードが一致しません");
      pillLabel.textContent = `${scopeName} · v${summary.version}`;
      status.textContent = "項目を選ぶと、そのタイミングの指示全文を確認できます。";
      const byHook = new Map(summary.hooks.map(row => [row.hook, row]));
      const isProject = Boolean(target.projectId);
      const isShared = Boolean(
        target.projectId &&
        liveBoard.overview()?.projects?.find((p) => p.id === target.projectId)?.shared,
      );
      for (const meta of hooks) {
        if (isShared && !meta.projectSupported) continue;
        const row = byHook.get(meta.id) || { board_configured: false, project_configured: false, project_supported: meta.projectSupported };
        const stateText = isProject && !row.project_supported
          ? (row.board_configured ? "全体のみ" : "未設定")
          : isProject
            ? (row.project_configured && row.board_configured ? "設定あり" : row.project_configured ? "個別あり" : row.board_configured ? "全体適用" : "未設定")
            : (row.board_configured ? "設定あり" : "未設定");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "hayate-ctx-hook-item";
        const nameEl = document.createElement("span");
        nameEl.className = "hayate-ctx-hook-name";
        nameEl.textContent = meta.label;
        const badge = document.createElement("span");
        badge.className = "hayate-ctx-hook-state";
        badge.dataset.configured = String(stateText !== "未設定");
        badge.textContent = stateText;
        const arrow = document.createElement("span");
        arrow.className = "hayate-ctx-arrow";
        arrow.setAttribute("aria-hidden", "true");
        arrow.innerHTML = hayateContextIcons.chevron;
        btn.append(nameEl, badge, arrow);
        btn.onclick = () => void renderInstructionDetail({
          kind: "instruction",
          hook: meta.id,
          label: meta.label,
          projectId: meta.projectSupported ? (target.projectId || "") : "",
          scopeName: meta.projectSupported ? scopeName : "ボード全体",
          version: summary.version,
        }, target);
        listWrap.append(btn);
      }
    } catch {
      if (ticket !== loadSeq || !modal.open) return;
      status.textContent = "指示の一覧を取得できませんでした。";
    }
  }

  function decided(task, outcome) {
    onDecision(task, outcome);
    if (modal.matches(":modal") && !alongside) closeModal(true);
  }

  function showProposals(task, before) {
    if (task.canEdit === false) return;
    const proposals = task.proposals?.filter(p => !p.decision) || [];
    const followups = task.followupProposals?.filter(p => !p.decision) || [];
    if (!proposals.length && !followups.length) return;
    const cards = document.createElement("div");
    cards.className = "hayate-proposals";
    cards.innerHTML = proposals.map(p => proposalCard(task, p)).join("") +
      followupSection({ followupProposals: followups });
    before.before(cards);
    const finish = (value, label) => {
      decided(task, hayateDecision(value, label));
      refreshHayateTask(hostDialog, task.id, boardId);
    };
    bindWork(cards, task, null, (id, value) => {
      const proposal = proposals.find(p => p.id === id);
      finish(value, proposal.targetId ? "引き継ぎ案" : "タスク分解案");
    });
    bindFollowups(task, cards, value => finish(value, "追加タスクの提案"));
  }

  async function renderTaskDetail(target) {
    const ticket = ++loadSeq;
    const initialStatus = hayateTaskStatus(target) || "";
    setHeader("task", "タスク #" + target.number, initialStatus);
    setJump("タスク詳細を開く", link({ id: target.taskId }, "tasks"));

    body.replaceChildren();
    const heading = document.createElement("h2");
    heading.id = "hayate-ctx-modal-title";
    heading.textContent = target.title;

    const metaBar = document.createElement("div");
    metaBar.className = "hayate-ctx-meta-bar";
    const fillMeta = (data) => {
      metaBar.replaceChildren();
      const parts = [];
      if (data.projectName) parts.push("プロジェクト: " + data.projectName);
      if (data.assigneeName) parts.push("担当: " + data.assigneeName);
      if (data.priority && priorityLabels?.[data.priority]) parts.push("優先度: " + priorityLabels[data.priority]);
      if (data.dueOn) parts.push("期限: " + data.dueOn.replaceAll("-", "/"));
      const startAt = Math.max(
        data.scheduledAt ? Date.parse(data.scheduledAt) : -Infinity,
        data.stepStartAt ? Date.parse(data.stepStartAt) : -Infinity,
        data.startAt ? Date.parse(data.startAt) : -Infinity,
      );
      if (Number.isFinite(startAt)) {
        const prefix = data.scheduledAt || data.stepStartAt ? "実行予定: " : "開始予定: ";
        parts.push(prefix + formatTime(new Date(startAt).toISOString()) + "（日本時間）");
      }
      if (data.paused) parts.push("一時停止中");
      else if (data.stalled) parts.push("報告遅れ");
      else if (data.resumeOverdue) parts.push("再開遅れ");
      for (const text of parts) {
        const tag = document.createElement("span");
        tag.textContent = text;
        metaBar.append(tag);
      }
    };
    fillMeta(target);

    const descCard = document.createElement("div");
    descCard.className = "hayate-ctx-card";
    const descTitle = document.createElement("h3");
    descTitle.textContent = "作業内容";
    const descContent = document.createElement("div");
    descContent.className = "hayate-ctx-pre";
    descContent.textContent = target.description || "説明なし";
    descCard.append(descTitle, descContent);

    const feedCard = document.createElement("div");
    feedCard.className = "hayate-ctx-card";
    const feedTitle = document.createElement("h3");
    feedTitle.textContent = "最新の経過";
    const feedList = document.createElement("div");
    feedList.className = "hayate-ctx-events";
    feedList.textContent = "履歴を読み込んでいます…";
    feedCard.append(feedTitle, feedList);

    body.innerHTML = window.takaLoading.dialogBody("タスクを確認中");
    body.prepend(heading);

    try {
      const detail = await liveBoard.api(encodeURIComponent(target.taskId));
      if (ticket !== loadSeq || !modal.open) return;
      if ((boardId && liveBoard.boardId() !== boardId) || detail.id !== target.taskId) throw Error();
      body.replaceChildren(heading, metaBar, descCard, feedCard);
      // The detail endpoint is keyed by ID. The scoped result carries the board number.
      const task = { ...detail, number: target.number };
      const actions = hayateActionControls(hostDialog, task, decided);
      if (actions.childElementCount) metaBar.after(actions);
      showProposals(task, descCard);
      heading.textContent = detail.title;
      pillLabel.textContent = hayateTaskStatus(detail) || initialStatus;
      const assignee = detail.assignedToOwner
        ? (detail.assignedToMe ? "自分" : (detail.assignedUserName || (detail.sharedProject ? "所有者" : "自分")))
        : (detail.agentName || detail.assignedAgentName || "担当未定");
      fillMeta({
        projectName: detail.projectName || "",
        assigneeName: assignee,
        priority: detail.priority,
        dueOn: detail.dueOn || null,
        scheduledAt: detail.scheduledAt || null,
        stepStartAt: detail.stepStartAt || null,
        startAt: detail.startAt || null,
        paused: Boolean(detail.paused),
        stalled: Boolean(detail.stalled),
        resumeOverdue: Boolean(detail.resumeOverdue),
      });

      if (detail.structuredBrief) {
        descContent.replaceChildren();
        for (const [k, v] of [["目的", detail.structuredBrief.goal], ["作業", detail.structuredBrief.work], ["完了条件", detail.structuredBrief.done]]) {
          if (!v) continue;
          const block = document.createElement("div");
          block.className = "hayate-ctx-brief-row";
          const strong = document.createElement("strong");
          strong.textContent = k;
          const p = document.createElement("p");
          p.textContent = v;
          block.append(strong, p);
          descContent.append(block);
        }
      } else {
        descContent.textContent = detail.description || "説明なし";
      }

      feedList.replaceChildren();
      const timeline = [
        ...(detail.events || []).map(ev => ({ ...ev, _entryType: "event" })),
        ...(detail.controls || []).map(ev => ({ ...ev, _entryType: "control" })),
      ]
        .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || Date.parse(a.occurredAt || 0) - Date.parse(b.occurredAt || 0))
        .slice(-6);
      if (!timeline.length) {
        const empty = document.createElement("p");
        empty.className = "hayate-ctx-muted";
        if (detail.ownerCompletedAt) {
          empty.textContent = "完了済み（" + formatTime(detail.ownerCompletedAt) + "）" +
            (detail.ownerCompletionNote ? " — " + detail.ownerCompletionNote : "");
        } else if (detail.status === "pending") {
          const waitUntil = Math.max(
            detail.scheduledAt ? Date.parse(detail.scheduledAt) : -Infinity,
            detail.stepStartAt ? Date.parse(detail.stepStartAt) : -Infinity,
            detail.startAt ? Date.parse(detail.startAt) : -Infinity,
          );
          if (waitUntil > Date.now()) {
            empty.textContent = formatTime(new Date(waitUntil).toISOString()) + "（日本時間）になると着手できます。";
          } else if (detail.blockedBy?.length || detail.hasPrivateBlocker) {
            empty.textContent = "先行タスクの完了を待っています。";
          } else {
            empty.textContent = "まだ報告はありません。";
          }
        } else {
          empty.textContent = "まだ報告はありません。";
        }
        feedList.append(empty);
      } else {
        for (const ev of timeline) {
          const row = document.createElement("div");
          row.className = "hayate-ctx-event";
          const head = document.createElement("div");
          head.className = "hayate-ctx-event-head";
          const label = document.createElement("strong");
          const text = document.createElement("p");
          if (ev._entryType === "control") {
            label.textContent = ev.kind === "handoff"
              ? "担当の引き継ぎ"
              : ev.kind === "pause"
                ? "一時停止"
                : "作業を再開";
            const summary = ev.kind === "handoff"
              ? `${liveBoard.agentLabel?.(ev.fromId) || "旧担当"} → ${liveBoard.agentLabel?.(ev.agentId) || "新担当"} に引き継ぎ`
              : ev.kind === "pause"
                ? "TAKAへの報告を一時停止しました。"
                : "一時停止を解除しました。";
            text.textContent = ev.note ? `${summary}\n${ev.note}` : summary;
          } else {
            label.textContent = ev.kind === "reply"
              ? (ev.actedByName ? ev.actedByName + "（返信）" : "あなた（返信）")
              : (eventLabels?.[ev.kind] || ev.kind);
            if (ev.kind === "reply")
              label.insertAdjacentHTML("beforeend", reviewDecisionBadge(ev.reviewDecision ?? ev.permissionDecision));
            text.textContent = ev.structuredReport?.summary || ev.body || "";
          }
          const time = document.createElement("time");
          time.textContent = formatTime(ev.occurredAt);
          head.append(label, time);
          row.append(head);
          if (text.textContent) row.append(text);
          feedList.append(row);
        }
      }
    } catch {
      if (ticket !== loadSeq || !modal.open) return;
      feedList.textContent = "詳細を取得できませんでした。";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "hayate-ctx-modal-jump";
      retry.textContent = "再読み込み";
      retry.onclick = () => void renderTaskDetail(target);
      feedList.append(retry);
      body.replaceChildren(heading, feedCard);
    }
  }

  hostDialog.append(modal);
  if (workspace) {
    modal.reloadTask = () => renderTaskDetail(item);
    const dispose = () => closeModal(true);
    wide.addEventListener("change", dispose);
    hostDialog.addEventListener("close", dispose);
    modal.addEventListener("close", () => {
      wide.removeEventListener("change", dispose);
      hostDialog.removeEventListener("close", dispose);
      modal.remove();
    }, { once: true });
    bindAskPull(modal, () => modal.open && !closing, settle => settle(true),
      modal.querySelector(".hayate-ctx-modal-head"));
  }
  // Keep the composer interactive next to the inspector on desktop.
  if (workspace && alongside && wide.matches) modal.show();
  else modal.showModal();
  if (!reducedMotion.matches) {
    modal.animate([
      { opacity: 0, transform: "scale(.88)", borderRadius: "24px" },
      { opacity: 1, transform: "scale(1)", borderRadius: "0px" },
    ], { duration: 260, easing: "cubic-bezier(.22,1,.36,1)" });
  }
  closeBtn.focus({ preventScroll: true });

  if (item.kind === "task") void renderTaskDetail(item);
  else if (item.kind === "instruction_overview") void renderInstructionOverview(item);
  else void renderInstructionDetail(item);
}

// Result selection lasts for this conversation. Explicit @ references also persist until removed.
function hayatePinTask(items, task, toggle = false) {
  const key = hayateContextKey(task);
  const selected = items.some(item => item.pinned && hayateContextKey(item) === key);
  if (selected) return toggle ? items.filter(item => hayateContextKey(item) !== key) : items;
  const keep = items.filter(item => (toggle || !item.pinned) && hayateContextKey(item) !== key);
  if (keep.length >= hayateContextMax) return null;
  return [{ ...task, pinned: true }, ...keep];
}

// Automatically remembers a task created in this conversation so follow-up edits work without manual re-attachment.
function hayateRememberCreatedTask(items, task) {
  if (!task || task.kind !== "task" || !task.taskId) return null;
  const key = hayateContextKey(task);
  const existing = items.find(item => hayateContextKey(item) === key);
  if (existing) {
    const rest = items.filter(item => hayateContextKey(item) !== key);
    return [{ ...existing, ...task, sent: true, autoCreated: true }, ...rest];
  }
  const entry = { ...task, sent: true, autoCreated: true };
  if (items.length < hayateContextMax) {
    return [entry, ...items];
  }
  const replaceIdx = items.findLastIndex(item => item.autoCreated);
  if (replaceIdx >= 0) {
    const next = items.filter((_, idx) => idx !== replaceIdx);
    return [entry, ...next];
  }
  return null;
}

// Manages shared context dock (tasks, AI instructions, images) + unified context sheet across Text & Live.
function hayateContextDraft({
  dialog,
  form,
  field,
  dock,
  getBoardId,
  getProjectId,
  getProjectName,
  getImages,
  openImagePicker,
  clearImages,
  getRecentTaskIds,
  isLiveActive,
  isLiveConnected,
  onOpenModal,
}) {
  const host = dock || form;
  const inlineList = host.querySelector(".hayate-context-inline");
  const dockImages = dock?.querySelector(".hayate-dock-images") || null;
  const dockAddBtn = dock?.querySelector(".hayate-dock-add") || null;
  const dockCountEl = dock?.querySelector(".hayate-dock-count") || null;
  const dockEmptyEl = dock?.querySelector(".hayate-dock-empty") || null;
  const triggerBtn = form.querySelector(".hayate-context-button");
  const errorEl = form.querySelector(".hayate-attach-error");
  const picker = document.createElement("div");
  picker.className = "hayate-context-picker";
  picker.setAttribute("role", "dialog");
  picker.setAttribute("aria-label", "コンテキストを管理・追加");
  picker.hidden = true;
  picker.innerHTML = `<div class="hayate-ctx-picker-head">
      <div class="hayate-ctx-picker-title-wrap">
        <strong class="hayate-ctx-picker-title">この会話のコンテキスト</strong>
        <small class="hayate-ctx-picker-counts"></small>
      </div>
      <button type="button" class="hayate-ctx-picker-close" aria-label="閉じる">${hayateContextIcons.close}</button>
    </div>
    <div class="hayate-ctx-active-section" hidden>
      <div class="hayate-ctx-active-head">
        <span>参照中（外すまで維持）</span>
        <button type="button" class="hayate-ctx-clear-all">すべて外す</button>
      </div>
      <div class="hayate-ctx-active-list" role="list" aria-label="参照中のコンテキスト"></div>
      <button type="button" class="hayate-ctx-active-bulk" hidden></button>
    </div>
    <div class="hayate-ctx-picker-tabs" role="tablist" aria-label="コンテキストの種類">
      <button type="button" role="tab" data-tab="task" aria-selected="true">${hayateContextIcons.task}<span>タスク</span></button>
      <button type="button" role="tab" data-tab="image" aria-selected="false">${hayateContextIcons.image}<span>画像</span></button>
      <button type="button" role="tab" data-tab="instruction" aria-selected="false">${hayateContextIcons.instruction}<span>AIへの指示</span></button>
    </div>
    <input type="search" class="hayate-ctx-picker-search" aria-label="コンテキストを検索" placeholder="番号やタイトルで絞り込む" autocomplete="off">
    <div class="hayate-ctx-picker-list" role="listbox" aria-label="追加できるコンテキスト"></div>`;
  dialog.append(picker);

  const countsEl = picker.querySelector(".hayate-ctx-picker-counts");
  const activeSection = picker.querySelector(".hayate-ctx-active-section");
  const activeList = picker.querySelector(".hayate-ctx-active-list");
  const clearAllBtn = picker.querySelector(".hayate-ctx-clear-all");
  const activeBulkBtn = picker.querySelector(".hayate-ctx-active-bulk");
  const searchInput = picker.querySelector(".hayate-ctx-picker-search");
  const listEl = picker.querySelector(".hayate-ctx-picker-list");
  const tabs = [...picker.querySelectorAll("[role=tab]")];
  const closePickerBtn = picker.querySelector(".hayate-ctx-picker-close");

  const items = [];
  const createdTaskIds = new Set();
  let locked = false;
  let activeTab = "task";
  let openedByAt = false;
  let manageMode = false;
  let returnFocusEl = null;
  let activeIndex = 0;

  const changed = () => form.dispatchEvent(new Event("hayate:contexts"));
  const showError = (msg = "") => {
    if (!errorEl) return;
    errorEl.textContent = msg;
    errorEl.hidden = !msg;
  };
  const announce = (msg) => {
    const feedback = dialog.querySelector(".hayate-pick-feedback");
    if (feedback) feedback.textContent = msg;
  };

  function imageStateLabel(img, liveMode) {
    if (liveMode) return "テキスト参照";
    return img.sent ? "共有済" : "次に送信";
  }

  function createImageChip(img, liveMode) {
    const chip = document.createElement("span");
    chip.className = "hayate-ctx-chip hayate-ctx-image-chip";
    chip.setAttribute("role", "listitem");
    chip.dataset.kind = "image";
    chip.dataset.imageId = img.id;

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "hayate-ctx-open";
    const stateLabel = imageStateLabel(img, liveMode);
    openBtn.setAttribute("aria-label", `${img.name}（${stateLabel}）を開く`);
    openBtn.title = `${img.name}（${stateLabel}）`;
    openBtn.disabled = locked || !img.loaded || img.attempted;

    const thumb = document.createElement("span");
    thumb.className = "hayate-ctx-thumb";
    thumb.setAttribute("aria-hidden", "true");
    if (img.url) {
      const pic = document.createElement("img");
      pic.src = img.url;
      pic.alt = "";
      thumb.append(pic);
    } else {
      thumb.innerHTML = hayateContextIcons.image;
    }

    const labelEl = document.createElement("span");
    labelEl.className = "hayate-ctx-label";
    labelEl.textContent = img.name;

    const metaEl = document.createElement("span");
    metaEl.className = "hayate-ctx-meta";
    metaEl.textContent = stateLabel;

    openBtn.append(thumb, labelEl, metaEl);
    openBtn.onclick = () => img.openEdit?.();

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "hayate-ctx-remove";
    removeBtn.setAttribute("aria-label", `${img.name} をコンテキストから外す`);
    removeBtn.title = "外す";
    removeBtn.disabled = locked;
    removeBtn.innerHTML = hayateContextIcons.close;
    removeBtn.onclick = event => {
      event.stopPropagation();
      img.remove?.();
    };

    chip.append(openBtn, removeBtn);
    return chip;
  }

  function updateTriggerState() {
    const count = items.length;
    const images = getImages?.() || [];
    const totalCount = count + images.length;
    triggerBtn.dataset.count = count ? String(count) : "";
    let badge = triggerBtn.querySelector(".hayate-context-count");
    if (count > 0) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "hayate-context-count";
        badge.setAttribute("aria-hidden", "true");
        triggerBtn.append(badge);
      }
      badge.textContent = String(count);
    } else {
      badge?.remove();
    }
    triggerBtn.setAttribute(
      "aria-label",
      count ? `コンテキストを追加（現在${count}件）` : "コンテキストを追加",
    );
    if (dockAddBtn) {
      dockAddBtn.disabled = locked;
      dockAddBtn.dataset.count = totalCount ? String(totalCount) : "";
      if (dockCountEl) dockCountEl.textContent = totalCount > 0 ? String(totalCount) : "追加";
      dockAddBtn.setAttribute(
        "aria-label",
        totalCount ? `コンテキストを管理・追加（現在${totalCount}件）` : "コンテキストを追加",
      );
    }
    const liveCtxBtn = dialog.querySelector("[data-live-context]");
    if (liveCtxBtn) {
      liveCtxBtn.setAttribute("aria-expanded", String(!picker.hidden));
      let liveBadge = liveCtxBtn.querySelector(".hayate-live-ctx-count");
      if (totalCount > 0) {
        if (!liveBadge) {
          liveBadge = document.createElement("span");
          liveBadge.className = "hayate-live-ctx-count";
          liveBadge.setAttribute("aria-hidden", "true");
          liveCtxBtn.append(liveBadge);
        }
        liveBadge.textContent = String(totalCount);
      } else {
        liveBadge?.remove();
      }
    }
  }

  function renderDockImages() {
    const images = getImages?.() || [];
    const liveActive = Boolean(isLiveActive?.());
    const liveConnected = Boolean(isLiveConnected?.());
    const visibleImages = liveActive ? images : images.filter(img => img.sent && img.hiddenInComposer);
    if (dockImages) {
      dockImages.replaceChildren();
      dockImages.hidden = !visibleImages.length;
      for (const img of visibleImages) {
        dockImages.append(createImageChip(img, liveActive));
      }
    }
    if (dock) {
      const hasAnyVisible = items.length > 0 || visibleImages.length > 0;
      const showDock = hasAnyVisible || liveConnected;
      dock.hidden = !showDock;
      dock.toggleAttribute("data-empty", !hasAnyVisible);
      dock.toggleAttribute("data-has-bulk", items.filter(item => item.kind === "task").length > 1);
      if (dockEmptyEl) dockEmptyEl.hidden = hasAnyVisible;
    }
    updateTriggerState();
  }

  function renderChips(addedKey = null) {
    inlineList.replaceChildren();
    inlineList.hidden = !items.length;
    const taskItems = items.filter(item => item.kind === "task");
    if (taskItems.length > 1) {
      const bulk = document.createElement("button");
      bulk.type = "button";
      bulk.className = "hayate-bulk";
      bulk.textContent = taskItems.length + "件をまとめて操作";
      bulk.disabled = locked;
      bulk.onclick = () => openHayateBulk(dialog, taskItems);
      inlineList.append(bulk);
    }
    for (const item of items) {
      const chip = createHayateContextChip(item, {
        removable: true,
        onOpen: (ctx, el) => onOpenModal(ctx, el),
        onRemove: (ctx, el) => removeByKey(hayateContextKey(ctx), el, true),
      });
      if (item.pinned) {
        chip.dataset.pinned = "";
        chip.querySelector(".hayate-ctx-meta").textContent = "相談中";
        chip.querySelector(".hayate-ctx-open").setAttribute("aria-label", "相談中のタスクを表示 " + hayateContextChipTitle(item));
      } else if (item.autoCreated) {
        chip.dataset.autoCreated = "";
        chip.querySelector(".hayate-ctx-meta").textContent = "作成済";
      }
      if (locked) {
        chip.querySelectorAll("button").forEach(btn => { btn.disabled = true; });
      }
      if (addedKey && hayateContextKey(item) === addedKey && !reducedMotion.matches) {
        chip.classList.add("is-entering");
        chip.addEventListener("animationend", () => chip.classList.remove("is-entering"), { once: true });
      }
      inlineList.append(chip);
    }
    renderDockImages();
    if (!picker.hidden) {
      renderActiveSection();
      renderPickerList();
    }
    changed();
  }

  function add(item, { silent = false, sent = false, autoCreated = false } = {}) {
    if (!item || locked) return null;
    const key = hayateContextKey(item);
    const existingIndex = items.findIndex(entry => hayateContextKey(entry) === key);
    if (existingIndex >= 0) {
      const existingEl = inlineList.querySelector(`[data-ctx-key="${CSS.escape(key)}"]`);
      if (existingEl && !reducedMotion.matches) {
        existingEl.classList.remove("is-landed");
        void existingEl.offsetWidth;
        existingEl.classList.add("is-landed");
        existingEl.addEventListener("animationend", () => existingEl.classList.remove("is-landed"), { once: true });
      }
      return existingEl;
    }
    if (items.length >= hayateContextMax) {
      showError(`コンテキストは一度に${hayateContextMax}件まで添付できます。`);
      return null;
    }
    showError("");
    items.push({ ...item, sent, ...(autoCreated ? { autoCreated: true } : {}) });
    renderChips(silent ? null : key);
    return inlineList.querySelector(`[data-ctx-key="${CSS.escape(key)}"]`);
  }

  function removeByKey(key, chipEl = null, focusBack = false) {
    if (locked) return;
    const index = items.findIndex(entry => hayateContextKey(entry) === key);
    if (index < 0) return;
    const removed = items[index];
    const finalize = () => {
      const currentIndex = items.indexOf(removed);
      if (currentIndex < 0 || locked) return;
      if (removed.pinned) {
        const panel = dialog.querySelector(".hayate-workspace[open]");
        if (panel?.dataset.task === removed.taskId) panel.close();
      }
      items.splice(currentIndex, 1);
      showError("");
      renderChips();
      if (focusBack) {
        if (!picker.hidden) {
          closePickerBtn.focus({ preventScroll: true });
        } else if (isLiveActive?.()) {
          (inlineList.querySelector(".hayate-ctx-remove") || dockAddBtn || dialog.querySelector("[data-live-context]"))?.focus({ preventScroll: true });
        } else {
          // Removing a pinned result must not activate the software keyboard.
          const next = removed.pinned ? inlineList.querySelector(".hayate-ctx-remove") : items.length && field;
          (next || triggerBtn).focus({ preventScroll: true });
        }
      }
    };
    if (!removed.pinned && chipEl && !reducedMotion.matches && picker.hidden) {
      chipEl.classList.add("is-leaving");
      setTimeout(finalize, 140);
    } else {
      finalize();
    }
  }

  function clearAll() {
    if (locked) return;
    const panel = dialog.querySelector(".hayate-workspace[open]");
    if (panel) panel.close();
    items.splice(0, items.length);
    clearImages?.();
    showError("");
    renderChips();
    announce("コンテキストをすべて外しました");
  }

  let cachedTasksSource = null;
  let cachedTaskEntries = [];
  const taskActiveRank = { waiting_for_input: 0, in_progress: 1, pending: 2, completed: 3, cancelled: 4 };

  function candidatesFor(tab, query) {
    const q = query.normalize("NFKC").trim().toLowerCase();
    if (tab === "task") {
      const snapshot = liveBoard.overview();
      if (!snapshot) return { loading: true, entries: [] };
      const tasks = snapshot.tasks || [];
      if (tasks !== cachedTasksSource) {
        cachedTasksSource = tasks;
        cachedTaskEntries = [...tasks]
          .sort((a, b) => (taskActiveRank[a.status] ?? 9) - (taskActiveRank[b.status] ?? 9) || b.number - a.number)
          .map(task => {
            const ctx = hayateContextFromTask(task);
            return {
              ctx,
              searchKey: ("#" + ctx.number + " " + ctx.title + " " + ctx.projectName).normalize("NFKC").toLowerCase(),
            };
          });
      }
      const recentSet = getRecentTaskIds?.() || new Set();
      const prioritized = [];
      const others = [];
      for (const entry of cachedTaskEntries) {
        if (q && !entry.searchKey.includes(q)) continue;
        const isCreated = createdTaskIds.has(entry.ctx.taskId);
        const isRecent = isCreated || recentSet.has(entry.ctx.taskId);
        if (isRecent) {
          prioritized.push({ ...entry.ctx, _badge: isCreated ? "作成済" : "この会話" });
        } else {
          others.push(entry.ctx);
        }
      }
      return { loading: false, entries: [...prioritized, ...others].slice(0, 30) };
    }
    const hooks = window.instructionHooks || [];
    const projId = getProjectId?.() || "";
    const projName = projId ? (getProjectName?.() || "プロジェクト") : "ボード全体";
    const isSharedProj = Boolean(
      projId && liveBoard.overview()?.projects?.find((p) => p.id === projId)?.shared,
    );
    const availableHooks = isSharedProj ? hooks.filter((meta) => meta.projectSupported) : hooks;
    const entries = [
      {
        kind: "instruction_overview",
        projectId: projId,
        label: "AIへの指示（全体）",
        scopeName: projName,
      },
      ...availableHooks.map(meta => ({
        kind: "instruction",
        hook: meta.id,
        label: meta.label,
        projectId: projId && meta.projectSupported ? projId : "",
        scopeName: projId && meta.projectSupported ? projName : "ボード全体",
      })),
    ].filter(entry => !q || (entry.label + " " + entry.scopeName).normalize("NFKC").toLowerCase().includes(q));
    return { loading: false, entries };
  }

  function pickEntry(entry) {
    const cleanEntry = { ...entry };
    delete cleanEntry._badge;
    const key = hayateContextKey(cleanEntry);
    const alreadyAttached = items.some(existing => hayateContextKey(existing) === key);
    if (openedByAt) {
      const pos = field.selectionStart ?? field.value.length;
      const before = field.value.slice(0, pos);
      const match = before.match(/(?:^|[\s\u3000])[@＠]$/);
      if (match) {
        const cut = pos - 1;
        field.value = field.value.slice(0, cut) + field.value.slice(pos);
        field.setSelectionRange(cut, cut);
      }
    }
    if (manageMode) {
      if (alreadyAttached) removeByKey(key, null, false);
      else add(cleanEntry, { sent: Boolean(isLiveActive?.()) });
      return;
    }
    add(cleanEntry, { sent: Boolean(isLiveActive?.()) });
    closePicker(true);
  }

  function renderActiveSection() {
    const images = getImages?.() || [];
    const liveActive = Boolean(isLiveActive?.());
    if (countsEl) {
      countsEl.textContent = `タスク・指示 ${items.length}/${hayateContextMax}件 ・ 画像 ${images.length}/3枚`;
    }
    const hasAny = manageMode && (items.length > 0 || images.length > 0);
    activeSection.hidden = !hasAny;
    if (!hasAny) {
      activeList.replaceChildren();
      activeBulkBtn.hidden = true;
      return;
    }
    activeList.replaceChildren();
    for (const item of items) {
      const chip = createHayateContextChip(item, {
        removable: true,
        onOpen: (ctx, el) => {
          closePicker(false);
          onOpenModal(ctx, el);
        },
        onRemove: (ctx) => removeByKey(hayateContextKey(ctx), null, false),
      });
      if (item.pinned) chip.querySelector(".hayate-ctx-meta").textContent = "相談中";
      else if (item.autoCreated) chip.querySelector(".hayate-ctx-meta").textContent = "作成済";
      activeList.append(chip);
    }
    for (const img of images) {
      activeList.append(createImageChip(img, liveActive));
    }
    const taskItems = items.filter(item => item.kind === "task");
    if (taskItems.length > 1) {
      activeBulkBtn.hidden = false;
      activeBulkBtn.disabled = locked;
      activeBulkBtn.textContent = `${taskItems.length}件のタスクをまとめて操作`;
      activeBulkBtn.onclick = () => {
        closePicker(false);
        openHayateBulk(dialog, taskItems);
      };
    } else {
      activeBulkBtn.hidden = true;
    }
  }

  function renderImagePickerTab() {
    listEl.replaceChildren();
    const images = getImages?.() || [];
    const liveActive = Boolean(isLiveActive?.());

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "hayate-ctx-image-pick-btn";
    addBtn.disabled = locked || images.filter(img => !img.hiddenInComposer).length >= 3;
    addBtn.innerHTML = `${hayateContextIcons.plus}<span>画像を選ぶ（PNG・JPEG・最大3枚）</span>`;
    addBtn.onclick = () => {
      if (locked) return;
      openImagePicker?.();
    };
    listEl.append(addBtn);

    if (liveActive) {
      const note = document.createElement("p");
      note.className = "hayate-ctx-picker-note";
      note.textContent = "音声会話中は画像は送信されず、テキスト入力に戻したときに送信・タスク添付できます。";
      listEl.append(note);
    }

    if (!images.length) {
      const p = document.createElement("p");
      p.className = "hayate-ctx-picker-empty";
      p.textContent = "この会話に添付された画像はありません。";
      listEl.append(p);
      return;
    }

    for (const img of images) {
      const row = document.createElement("div");
      row.className = "hayate-ctx-image-row";

      const thumb = document.createElement("span");
      thumb.className = "hayate-ctx-image-thumb";
      if (img.url) {
        const pic = document.createElement("img");
        pic.src = img.url;
        pic.alt = "";
        thumb.append(pic);
      } else {
        thumb.innerHTML = hayateContextIcons.image;
      }

      const info = document.createElement("span");
      info.className = "hayate-ctx-picker-text";
      const strong = document.createElement("strong");
      strong.textContent = img.name;
      const small = document.createElement("small");
      small.textContent = imageStateLabel(img, liveActive) + (img.hasMemo ? " · メモあり" : "");
      info.append(strong, small);

      const actions = document.createElement("span");
      actions.className = "hayate-ctx-image-actions";

      const markBtn = document.createElement("button");
      markBtn.type = "button";
      markBtn.className = "hayate-ctx-image-action";
      markBtn.textContent = "書き込む";
      markBtn.disabled = locked || !img.loaded || img.attempted;
      markBtn.onclick = () => {
        closePicker(false);
        img.openEdit?.();
      };

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "hayate-ctx-image-action hayate-ctx-image-action--danger";
      delBtn.textContent = "外す";
      delBtn.disabled = locked;
      delBtn.onclick = () => img.remove?.();

      actions.append(markBtn, delBtn);
      row.append(thumb, info, actions);
      listEl.append(row);
    }
  }

  function renderPickerList() {
    renderActiveSection();
    searchInput.hidden = activeTab === "image";
    if (activeTab === "image") {
      renderImagePickerTab();
      return;
    }
    searchInput.placeholder = activeTab === "task" ? "番号やタイトルで絞り込む" : "AIへの指示を絞り込む";
    listEl.replaceChildren();
    const { loading, entries } = candidatesFor(activeTab, searchInput.value);
    if (loading) {
      if (window.takaLoading) {
        listEl.innerHTML = window.takaLoading.pickerList("ボードを読み込んでいます…", 3);
      } else {
        const p = document.createElement("p");
        p.className = "hayate-ctx-picker-empty";
        p.textContent = "ボードを読み込んでいます…";
        listEl.append(p);
      }
      return;
    }
    if (!entries.length) {
      const p = document.createElement("p");
      p.className = "hayate-ctx-picker-empty";
      p.textContent = activeTab === "task" ? "該当するタスクがありません。" : "該当する指示がありません。";
      listEl.append(p);
      return;
    }
    activeIndex = Math.max(0, Math.min(activeIndex, entries.length - 1));
    entries.forEach((entry, idx) => {
      const key = hayateContextKey(entry);
      const attached = items.some(existing => hayateContextKey(existing) === key);
      const option = document.createElement("button");
      option.type = "button";
      option.className = "hayate-ctx-picker-item";
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(attached));
      option.dataset.active = String(idx === activeIndex);
      option.dataset.kind = entry.kind === "task" ? "task" : "instruction";

      const iconWrap = document.createElement("span");
      iconWrap.className = "hayate-ctx-icon";
      iconWrap.setAttribute("aria-hidden", "true");
      iconWrap.innerHTML = hayateContextIcons[entry.kind === "task" ? "task" : "instruction"];

      const textWrap = document.createElement("span");
      textWrap.className = "hayate-ctx-picker-text";
      const main = document.createElement("strong");
      main.textContent = entry.kind === "task" ? `#${entry.number} ${entry.title}` : entry.label;
      if (entry._badge) {
        const tag = document.createElement("em");
        tag.className = "hayate-ctx-recent-badge";
        tag.textContent = entry._badge;
        main.append(" ", tag);
      }
      const sub = document.createElement("small");
      sub.textContent = entry.kind === "task"
        ? [hayateTaskStatus(entry), entry.projectName, entry.assigneeName].filter(Boolean).join(" · ")
        : entry.scopeName;
      textWrap.append(main, sub);

      const badge = document.createElement("span");
      badge.className = "hayate-ctx-picker-state";
      badge.textContent = attached ? (manageMode ? "外す" : "追加済") : "追加";

      option.append(iconWrap, textWrap, badge);
      option.onclick = () => pickEntry(entry);
      listEl.append(option);
    });
  }

  function setTab(tab) {
    activeTab = tab;
    activeIndex = 0;
    for (const btn of tabs) btn.setAttribute("aria-selected", String(btn.dataset.tab === tab));
    renderPickerList();
  }

  function openPicker({ byAt = false, tab = activeTab, manage = false, origin = null } = {}) {
    if (locked) return;
    openedByAt = byAt;
    manageMode = manage;
    returnFocusEl = origin || (byAt ? field : triggerBtn);
    picker.hidden = false;
    picker.dataset.manage = String(manage);
    if (!manage && !isLiveActive?.()) {
      const dialogRect = dialog.getBoundingClientRect();
      const dockRect = dock && !dock.hidden ? dock.getBoundingClientRect() : null;
      const formRect = form.getBoundingClientRect();
      const preferredTop = dockRect ? dockRect.top : formRect.top;
      const roomAbovePreferred = preferredTop - dialogRect.top - 78;
      const anchorTop = roomAbovePreferred >= 240 ? preferredTop : formRect.top;
      if (dialogRect.height && anchorTop > dialogRect.top) {
        const bottomOffset = Math.max(12, Math.round(dialogRect.bottom - anchorTop + 8));
        const availableAbove = Math.max(220, Math.round(anchorTop - dialogRect.top - 78));
        picker.style.bottom = bottomOffset + "px";
        picker.style.maxHeight = availableAbove + "px";
      }
    } else {
      picker.style.bottom = "";
      picker.style.maxHeight = "";
    }
    triggerBtn.setAttribute("aria-expanded", "true");
    dockAddBtn?.setAttribute("aria-expanded", "true");
    dialog.querySelector("[data-live-context]")?.setAttribute("aria-expanded", "true");
    searchInput.value = "";
    setTab(tab);
    if (!reducedMotion.matches) {
      picker.animate([
        { opacity: 0, transform: "translateY(8px) scale(.98)" },
        { opacity: 1, transform: "none" },
      ], { duration: 180, easing: "cubic-bezier(.22,1,.36,1)" });
    }
    if (!byAt && tab !== "image") searchInput.focus({ preventScroll: true });
    else if (!byAt) closePickerBtn.focus({ preventScroll: true });
  }

  function closePicker(focusField = false) {
    if (picker.hidden) return;
    picker.hidden = true;
    picker.style.bottom = "";
    picker.style.maxHeight = "";
    activeList.replaceChildren();
    listEl.replaceChildren();
    triggerBtn.setAttribute("aria-expanded", "false");
    dockAddBtn?.setAttribute("aria-expanded", "false");
    dialog.querySelector("[data-live-context]")?.setAttribute("aria-expanded", "false");
    const wasAt = openedByAt;
    const prevOrigin = returnFocusEl;
    openedByAt = false;
    manageMode = false;
    returnFocusEl = null;
    if ((focusField || wasAt) && !isLiveActive?.()) field.focus({ preventScroll: true });
    else if (prevOrigin?.isConnected && prevOrigin.offsetParent !== null) prevOrigin.focus({ preventScroll: true });
  }

  tabs.forEach(btn => { btn.onclick = () => setTab(btn.dataset.tab); });
  clearAllBtn.onclick = () => clearAll();
  closePickerBtn.onclick = () => closePicker(false);
  searchInput.oninput = () => {
    activeIndex = 0;
    renderPickerList();
  };
  picker.addEventListener("keydown", event => {
    const options = [...listEl.querySelectorAll("[role=option]")];
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePicker(false);
    } else if (event.key === "ArrowDown" && options.length) {
      event.preventDefault();
      activeIndex = (activeIndex + 1) % options.length;
      options.forEach((opt, i) => { opt.dataset.active = String(i === activeIndex); });
      options[activeIndex].scrollIntoView({ block: "nearest" });
    } else if (event.key === "ArrowUp" && options.length) {
      event.preventDefault();
      activeIndex = (activeIndex - 1 + options.length) % options.length;
      options.forEach((opt, i) => { opt.dataset.active = String(i === activeIndex); });
      options[activeIndex].scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && options[activeIndex] && document.activeElement === searchInput) {
      event.preventDefault();
      options[activeIndex].click();
    }
  });

  triggerBtn.onclick = () => {
    if (picker.hidden) openPicker({ byAt: false, manage: false, origin: triggerBtn });
    else closePicker(false);
  };
  if (dockAddBtn) {
    dockAddBtn.onclick = () => {
      if (picker.hidden) openPicker({ byAt: false, tab: "task", manage: true, origin: dockAddBtn });
      else closePicker(false);
    };
  }

  // Backspace on empty textarea removes last inline context block; "@" opens context picker.
  field.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229 || locked) return;
    if (!picker.hidden) {
      const options = [...listEl.querySelectorAll("[role=option]")];
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePicker(true);
        return;
      }
      if (event.key === "ArrowDown" && options.length) {
        event.preventDefault();
        activeIndex = (activeIndex + 1) % options.length;
        options.forEach((opt, i) => { opt.dataset.active = String(i === activeIndex); });
        options[activeIndex].scrollIntoView({ block: "nearest" });
        return;
      }
      if (event.key === "ArrowUp" && options.length) {
        event.preventDefault();
        activeIndex = (activeIndex - 1 + options.length) % options.length;
        options.forEach((opt, i) => { opt.dataset.active = String(i === activeIndex); });
        options[activeIndex].scrollIntoView({ block: "nearest" });
        return;
      }
      if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey && options[activeIndex]) {
        event.preventDefault();
        options[activeIndex].click();
        return;
      }
    }
    if (event.key === "Backspace" && !field.value && items.length) {
      event.preventDefault();
      const last = items[items.length - 1];
      removeByKey(hayateContextKey(last), inlineList.lastElementChild, false);
    }
  });

  field.addEventListener("input", event => {
    if (event.isComposing || locked) return;
    const pos = field.selectionStart ?? field.value.length;
    const before = field.value.slice(0, pos);
    if (/(?:^|[\s\u3000])[@＠]$/.test(before)) {
      openPicker({ byAt: true, manage: false, origin: field });
    } else if (openedByAt && !picker.hidden) {
      closePicker(false);
    }
  });

  const onOutsideClick = event => {
    if (picker.hidden) return;
    const liveCtxBtn = dialog.querySelector("[data-live-context]");
    if (
      !picker.contains(event.target) &&
      !triggerBtn.contains(event.target) &&
      (!dockAddBtn || !dockAddBtn.contains(event.target)) &&
      (!liveCtxBtn || !liveCtxBtn.contains(event.target)) &&
      event.target !== field
    ) {
      closePicker(false);
    }
  };
  dialog.addEventListener("pointerdown", onOutsideClick);
  dialog.addEventListener("close", () => {
    dialog.removeEventListener("pointerdown", onOutsideClick);
  }, { once: true });

  return {
    add,
    removeByKey,
    update(task) {
      const item = items.find(entry => entry.kind === "task" && entry.taskId === task.taskId);
      if (item) {
        Object.assign(item, task);
        renderChips();
      }
    },
    pin(task, toggle = false) {
      if (locked) return false;
      const next = hayatePinTask(items, task, toggle);
      if (!next) {
        showError("選べるのは添付を含めて最大" + hayateContextMax + "件です。1件外してください。");
        return false;
      }
      showError("");
      items.splice(0, items.length, ...next);
      renderChips(hayateContextKey(task));
      return true;
    },
    rememberCreated(task) {
      if (!task || task.kind !== "task" || !task.taskId) return false;
      createdTaskIds.add(task.taskId);
      const next = hayateRememberCreatedTask(items, task);
      if (!next) {
        announce(`コンテキストが上限${hayateContextMax}件のため自動追加できませんでした`);
        if (!picker.hidden) renderPickerList();
        return false;
      }
      showError("");
      items.splice(0, items.length, ...next);
      renderChips(hayateContextKey(task));
      announce(`作成したタスク #${task.number} をコンテキストに追加しました`);
      return true;
    },
    pending: () => [...items],
    hasDraft: () => items.some(item => !item.pinned && !item.sent),
    take() {
      const taken = items.map(item => ({ ...item }));
      for (const item of items) item.sent = true;
      closePicker(false);
      renderChips();
      return taken;
    },
    restore(previous) {
      if (!previous?.length) return;
      for (const entry of previous) {
        const key = hayateContextKey(entry);
        const existing = items.find(item => hayateContextKey(item) === key);
        if (existing) {
          if (!entry.sent) existing.sent = false;
        } else if (items.length < hayateContextMax) {
          items.push({ ...entry });
        }
      }
      renderChips();
    },
    lock(flag) {
      locked = flag;
      triggerBtn.disabled = flag;
      if (dockAddBtn) dockAddBtn.disabled = flag;
      if (flag) closePicker(false);
      inlineList.querySelectorAll("button").forEach(btn => { btn.disabled = flag; });
      dockImages?.querySelectorAll("button").forEach(btn => { btn.disabled = flag; });
    },
    openPicker,
    closePicker,
    isPickerOpen: () => !picker.hidden,
    syncDock() {
      renderDockImages();
      if (!picker.hidden) {
        renderActiveSection();
        if (activeTab === "image") renderImagePickerTab();
      }
    },
    refreshBoard() {
      if (!picker.hidden) renderPickerList();
    },
  };
}
