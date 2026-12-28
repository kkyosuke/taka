(() => {
  const MAX_BULK_SELECTION = 50;
  const PRESS_VISUAL_DELAY = 90;
  const LONG_PRESS_DELAY = 420;
  const LONG_PRESS_MOVE_LIMIT = 10;
  const PRIORITY_CONFIRM_THRESHOLD = 5;

  const selected = new Set();
  let active = false;
  let bar = null;
  let observer = null;
  let lastNotice = null;
  let noticeTimer = 0;
  let openAction = null;
  let popoverOpener = null;
  let lastToggledId = null;
  let pressState = null;
  let suppressClickUntil = 0;
  let suppressContextMenuUntil = 0;

  const ICONS = {
    check: '<path d="M5 13l4 4L19 7"/>',
    user: '<path d="M20 21a8 8 0 0 0-16 0"/><circle cx="12" cy="8" r="4"/>',
    flag: '<path d="M5 21V4"/><path d="M5 4h12l-2.5 5L17 14H5"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    tag: '<path d="M20.6 13.4 12 22l-9-9V4h9l8.6 8.6a1.1 1.1 0 0 1 0 1.6Z"/><circle cx="7.5" cy="8.5" r="1.2"/>',
    ban: '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
  };

  const PRIORITY_CHOICES = [
    { value: "urgent", label: "緊急", tone: "urgent" },
    { value: "high", label: "高", tone: "high" },
    { value: "normal", label: "中", tone: "normal" },
    { value: "low", label: "低", tone: "low" },
  ];

  function iconSvg(path) {
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  }

  function pageTasks() {
    return document.getElementById("page-tasks");
  }

  function toggleButton() {
    return document.getElementById("bulk-select-toggle");
  }

  function visibleCards() {
    const page = pageTasks();
    if (!page) return [];
    const surface = phone?.matches ? document.getElementById("list") : document.getElementById("board");
    if (!surface) return [];
    return [...surface.querySelectorAll(".task-list-card[data-task-id]")];
  }

  function selectedRows() {
    if (typeof rows === "undefined") return [];
    return rows.filter((r) => selected.has(r.id));
  }

  function cardTitle(card, fallback) {
    return card?.querySelector(".task-list-detail strong")?.textContent?.trim() || fallback;
  }

  function ensureBar() {
    if (bar && bar.isConnected) return bar;
    bar = document.createElement("aside");
    bar.id = "bulk-action-bar";
    bar.className = "bulk-action-bar";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "タスクの一括操作");
    bar.hidden = true;
    bar.innerHTML = `
      <div class="bulk-bar-feedback" role="status" aria-live="polite" hidden></div>
      <div id="bulk-popover" class="bulk-popover" role="dialog" aria-modal="false" aria-labelledby="bulk-popover-title" hidden></div>
      <div class="bulk-bar-main">
        <div class="bulk-bar-summary">
          <span class="bulk-bar-badge" aria-hidden="true">0</span>
          <strong class="bulk-bar-count">0件選択</strong>
          <button type="button" class="bulk-bar-link" data-bulk-select-all>全選択</button>
          <button type="button" class="bulk-bar-exit bulk-bar-exit-mobile" data-bulk-exit aria-label="複数選択を終了">完了</button>
        </div>
        <div class="bulk-bar-actions" role="group" aria-label="一括変更メニュー">
          <button type="button" class="bulk-bar-btn" data-bulk-action="assign" aria-expanded="false" aria-controls="bulk-popover" disabled>${iconSvg(ICONS.user)}<span>担当</span></button>
          <button type="button" class="bulk-bar-btn" data-bulk-action="priority" aria-expanded="false" aria-controls="bulk-popover" disabled>${iconSvg(ICONS.flag)}<span>優先度</span></button>
          <button type="button" class="bulk-bar-btn" data-bulk-action="project" aria-expanded="false" aria-controls="bulk-popover" disabled>${iconSvg(ICONS.folder)}<span class="bulk-label-full">プロジェクト</span><span class="bulk-label-short">移動</span></button>
          <button type="button" class="bulk-bar-btn" data-bulk-action="tags" aria-expanded="false" aria-controls="bulk-popover" disabled>${iconSvg(ICONS.tag)}<span>タグ</span></button>
          <button type="button" class="bulk-bar-btn is-danger" data-bulk-action="cancel" aria-expanded="false" aria-controls="bulk-popover" disabled>${iconSvg(ICONS.ban)}<span>中止</span></button>
        </div>
        <button type="button" class="bulk-bar-exit bulk-bar-exit-desktop" data-bulk-exit aria-label="複数選択を終了" title="複数選択を終了">${iconSvg(ICONS.close)}</button>
      </div>`;
    document.body.append(bar);
    bar.addEventListener("click", (event) => {
      const btn = event.target.closest("button");
      if (!btn || btn.disabled) return;
      if (btn.closest("#bulk-popover")) return;
      if (btn.hasAttribute("data-bulk-exit")) {
        exit();
        toggleButton()?.focus({ preventScroll: true });
        return;
      }
      if (btn.hasAttribute("data-bulk-select-all")) {
        toggleSelectAll();
        return;
      }
      const action = btn.dataset.bulkAction;
      if (action) {
        if (openAction === action) {
          closePopover(false);
        } else {
          openActionPopover(action, btn);
        }
      }
    });
    return bar;
  }

  function ensureLiveAnnouncement() {
    let el = document.getElementById("bulk-action-live");
    if (!el) {
      el = document.createElement("div");
      el.id = "bulk-action-live";
      el.className = "sr-only";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      document.body.append(el);
    }
    return el;
  }

  function announce(text) {
    ensureLiveAnnouncement().textContent = text;
  }

  function showNotice(summary, details = [], isWarning = false) {
    lastNotice = { summary, details, isWarning };
    renderNotice();
    announce(summary);
    clearTimeout(noticeTimer);
    if (!isWarning) {
      noticeTimer = setTimeout(() => {
        lastNotice = null;
        renderNotice();
      }, 6000);
    }
  }

  function renderNotice() {
    const el = bar?.querySelector(".bulk-bar-feedback");
    if (!el) return;
    if (!lastNotice) {
      el.hidden = true;
      el.replaceChildren();
      el.classList.remove("is-warning");
      return;
    }
    el.hidden = false;
    el.classList.toggle("is-warning", Boolean(lastNotice.isWarning));
    el.replaceChildren();
    const head = document.createElement("div");
    head.className = "bulk-feedback-head";
    const span = document.createElement("span");
    span.textContent = lastNotice.summary;
    head.append(span);
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "bulk-feedback-close";
    dismiss.setAttribute("aria-label", "通知を閉じる");
    dismiss.textContent = "×";
    dismiss.onclick = () => {
      lastNotice = null;
      renderNotice();
    };
    head.append(dismiss);
    el.append(head);
    if (lastNotice.details?.length) {
      const list = document.createElement("ul");
      list.className = "bulk-feedback-list";
      const shown = lastNotice.details.slice(0, 3);
      for (const line of shown) {
        const li = document.createElement("li");
        li.textContent = line;
        list.append(li);
      }
      if (lastNotice.details.length > 3) {
        const li = document.createElement("li");
        li.textContent = `ほか ${lastNotice.details.length - 3} 件`;
        list.append(li);
      }
      el.append(list);
    }
  }

  function syncPopoverButtons() {
    if (!bar) return;
    for (const actionBtn of bar.querySelectorAll("[data-bulk-action]")) {
      const isOpen = Boolean(openAction && actionBtn.dataset.bulkAction === openAction);
      actionBtn.classList.toggle("is-active", isOpen);
      actionBtn.setAttribute("aria-expanded", String(isOpen));
    }
  }

  function closePopover(restoreFocus = false) {
    const opener = popoverOpener;
    openAction = null;
    popoverOpener = null;
    const pop = bar?.querySelector("#bulk-popover");
    if (pop) {
      pop.hidden = true;
      pop.inert = false;
      pop.replaceChildren();
    }
    syncPopoverButtons();
    if (restoreFocus && opener?.isConnected && !opener.disabled) {
      opener.focus({ preventScroll: true });
    }
  }

  function syncBar() {
    const btn = toggleButton();
    if (btn) {
      btn.setAttribute("aria-pressed", String(active));
      btn.classList.toggle("is-active", active);
      const label = btn.querySelector(".bulk-toggle-label");
      if (label) label.textContent = active ? "選択中" : "選択";
      btn.setAttribute("aria-label", active ? "複数選択を終了" : "タスクを複数選択");
    }
    const page = pageTasks();
    if (page) page.classList.toggle("is-bulk-selecting", active);
    document.body.classList.toggle("bulk-selecting", active);
    if (!active && !lastNotice) {
      closePopover(false);
      if (bar) bar.hidden = true;
      return;
    }
    const b = ensureBar();
    b.hidden = !active;
    if (!active) {
      closePopover(false);
      return;
    }
    const count = selected.size;
    const badgeEl = b.querySelector(".bulk-bar-badge");
    if (badgeEl) badgeEl.textContent = String(count);
    const countEl = b.querySelector(".bulk-bar-count");
    if (countEl) {
      countEl.textContent = count >= MAX_BULK_SELECTION
        ? `${count}件選択（上限）`
        : `${count}件選択`;
    }
    const cards = visibleCards();
    const visibleIds = cards.map((c) => c.dataset.taskId).filter(Boolean);
    const selectableVisible = visibleIds.slice(0, MAX_BULK_SELECTION);
    const allSelected = selectableVisible.length > 0 && selectableVisible.every((id) => selected.has(id));
    const selectAllBtn = b.querySelector("[data-bulk-select-all]");
    if (selectAllBtn) {
      selectAllBtn.textContent = allSelected ? "解除" : "全選択";
      selectAllBtn.disabled = selectableVisible.length === 0;
    }
    for (const actionBtn of b.querySelectorAll("[data-bulk-action]")) {
      actionBtn.disabled = count === 0;
    }
    if (count === 0 && openAction) {
      closePopover(false);
    } else if (openAction) {
      refreshOpenPopoverCount();
    }
    syncPopoverButtons();
    renderNotice();
  }

  function decorateCard(card) {
    const taskId = card.dataset.taskId;
    if (!taskId) return;
    let badge = card.querySelector(":scope > .bulk-selected-badge");
    if (!active) {
      if (badge) badge.remove();
      delete card.dataset.bulkSelected;
      card.removeAttribute("aria-selected");
      card.classList.remove("is-bulk-pressing", "is-bulk-just-selected");
      return;
    }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "bulk-selected-badge";
      badge.setAttribute("aria-hidden", "true");
      badge.innerHTML = iconSvg(ICONS.check);
      card.append(badge);
    }
    const checked = selected.has(taskId);
    card.dataset.bulkSelected = checked ? "true" : "false";
    card.setAttribute("aria-selected", String(checked));
  }

  function decorate(container) {
    if (typeof rows !== "undefined") {
      const existing = new Set(rows.map((r) => r.id));
      for (const id of [...selected]) {
        if (!existing.has(id)) selected.delete(id);
      }
    }
    const target = container || pageTasks();
    if (target) {
      for (const card of target.querySelectorAll(".task-list-card[data-task-id]")) {
        decorateCard(card);
      }
    }
    syncBar();
  }

  function setSelected(taskId, on, card) {
    if (on) {
      if (!selected.has(taskId) && selected.size >= MAX_BULK_SELECTION) {
        showNotice(`一度に選択できるのは最大 ${MAX_BULK_SELECTION} 件までです。`, [], true);
        decorate();
        return;
      }
      selected.add(taskId);
      lastToggledId = taskId;
    } else {
      selected.delete(taskId);
      if (lastToggledId === taskId) lastToggledId = null;
    }
    decorate();
    if (card) {
      const title = cardTitle(card, taskId);
      announce(on ? `「${title}」を選択しました（${selected.size}件選択中）` : `「${title}」の選択を解除しました（${selected.size}件選択中）`);
    }
  }

  function selectRange(fromId, toId) {
    const cards = visibleCards();
    const ids = cards.map((c) => c.dataset.taskId).filter(Boolean);
    const a = ids.indexOf(fromId);
    const b = ids.indexOf(toId);
    if (a < 0 || b < 0) {
      setSelected(toId, !selected.has(toId));
      return;
    }
    const [start, end] = a < b ? [a, b] : [b, a];
    let hitLimit = false;
    for (let i = start; i <= end; i++) {
      if (!selected.has(ids[i])) {
        if (selected.size >= MAX_BULK_SELECTION) {
          hitLimit = true;
          break;
        }
        selected.add(ids[i]);
      }
    }
    lastToggledId = toId;
    if (hitLimit) {
      showNotice(`一度に選択できるのは最大 ${MAX_BULK_SELECTION} 件までです。`, [], true);
    }
    decorate();
    announce(`${selected.size}件を選択しました。`);
  }

  function toggleSelectAll() {
    const visibleIds = visibleCards().map((c) => c.dataset.taskId).filter(Boolean);
    const targetIds = visibleIds.slice(0, MAX_BULK_SELECTION);
    const allSelected = targetIds.length > 0 && targetIds.every((id) => selected.has(id));
    if (allSelected) {
      selected.clear();
      lastToggledId = null;
    } else {
      selected.clear();
      for (const id of targetIds) selected.add(id);
      lastToggledId = targetIds[targetIds.length - 1] ?? null;
    }
    decorate();
    announce(allSelected ? "選択を解除しました。" : `${selected.size}件を選択しました。`);
  }

  function startObserver() {
    stopObserver();
    const targets = [document.getElementById("board"), document.getElementById("list")].filter(Boolean);
    if (!targets.length || typeof MutationObserver === "undefined") return;
    observer = new MutationObserver(() => {
      if (!active) return;
      for (const el of targets) {
        for (const card of el.querySelectorAll(".task-list-card[data-task-id]")) {
          if (!card.querySelector(":scope > .bulk-selected-badge")) decorateCard(card);
        }
      }
    });
    for (const el of targets) observer.observe(el, { childList: true, subtree: true });
  }

  function stopObserver() {
    observer?.disconnect();
    observer = null;
  }

  function enter(initialTaskId = null) {
    if (typeof liveBoard === "undefined" || !liveBoard?.overview?.()) return;
    active = true;
    lastNotice = null;
    const toast = document.getElementById("bulk-success-toast");
    if (toast) toast.hidden = true;
    if (initialTaskId) {
      selected.add(initialTaskId);
      lastToggledId = initialTaskId;
    }
    startObserver();
    decorate();
    if (!initialTaskId) {
      announce("複数選択モードを開始しました。");
    }
  }

  function exit() {
    cancelPress();
    closePopover(false);
    if (!active && !selected.size) return;
    active = false;
    selected.clear();
    lastToggledId = null;
    lastNotice = null;
    stopObserver();
    decorate();
  }

  function toggle() {
    if (active) exit();
    else enter();
  }

  function cancelPress() {
    if (!pressState) return;
    clearTimeout(pressState.visualTimer);
    clearTimeout(pressState.triggerTimer);
    pressState.card?.classList.remove("is-bulk-pressing");
    pressState = null;
  }

  function onPointerDown(event) {
    cancelPress();
    if (active) return;
    if (!event.isPrimary) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (typeof liveBoard === "undefined" || !liveBoard?.overview?.()) return;
    if (document.querySelector("dialog[open]") || document.documentElement.hasAttribute("data-tab-swipe")) return;
    const page = pageTasks();
    if (!page || page.hidden || !page.contains(event.target)) return;
    if (event.target.closest("button, input, textarea, select, [role='button'], .assignment-button, .mobile-task-message")) {
      return;
    }
    const card = event.target.closest(".task-list-card[data-task-id]");
    if (!card) return;
    const taskId = card.dataset.taskId;
    if (!taskId) return;

    const state = {
      card,
      taskId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      visualTimer: 0,
      triggerTimer: 0,
    };
    state.visualTimer = setTimeout(() => {
      if (pressState !== state || !card.isConnected) return;
      if (document.documentElement.hasAttribute("data-tab-swipe")) {
        cancelPress();
        return;
      }
      card.classList.add("is-bulk-pressing");
    }, PRESS_VISUAL_DELAY);

    state.triggerTimer = setTimeout(() => {
      if (pressState !== state || !card.isConnected) return;
      if (document.querySelector("dialog[open]") || document.documentElement.hasAttribute("data-tab-swipe")) {
        cancelPress();
        return;
      }
      pressState = null;
      card.classList.remove("is-bulk-pressing");
      card.classList.add("is-bulk-just-selected");
      setTimeout(() => card.classList.remove("is-bulk-just-selected"), 260);
      try {
        navigator.vibrate?.(12);
      } catch {
        /* ignore unsupported haptics */
      }
      const now = Date.now();
      suppressClickUntil = now + 650;
      suppressContextMenuUntil = now + 800;
      enter(taskId);
      const title = cardTitle(card, taskId);
      announce(`「${title}」を選択して複数選択モードを開始しました（1件選択中）`);
    }, LONG_PRESS_DELAY);

    pressState = state;
  }

  function onPointerMove(event) {
    if (!pressState || event.pointerId !== pressState.pointerId) return;
    if (Math.hypot(event.clientX - pressState.startX, event.clientY - pressState.startY) > LONG_PRESS_MOVE_LIMIT) {
      cancelPress();
    }
  }

  function findTaskCard(target) {
    const direct = target?.closest?.(".task-list-card[data-task-id]");
    if (direct) return direct;
    if (active) {
      return target?.closest?.(".assignment-wrap")?.querySelector(":scope > .task-list-card[data-task-id]") || null;
    }
    return null;
  }

  function handleCardClick(event) {
    if (Date.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    const page = pageTasks();
    if (!page || !page.contains(event.target)) return false;
    const card = findTaskCard(event.target);
    if (!card) return false;
    if (!active) {
      if (event.shiftKey && event.button === 0 && !event.target.closest("button, input, textarea, select, .assignment-button")) {
        event.preventDefault();
        enter(card.dataset.taskId);
        return true;
      }
      return false;
    }
    event.preventDefault();
    const taskId = card.dataset.taskId;
    if (event.shiftKey && lastToggledId) {
      selectRange(lastToggledId, taskId);
    } else {
      setSelected(taskId, !selected.has(taskId), card);
    }
    return true;
  }

  async function executeBulk(payload, submitBtn, container, alertEl, verbLabel) {
    container.inert = true;
    if (alertEl) alertEl.hidden = true;
    window.takaLoading?.setButtonBusy(submitBtn, true);
    try {
      const res = await liveBoard.api("bulk", "POST", payload);
      closePopover(false);
      await liveBoard.sync(true);
      if (res.failed === 0) {
        selected.clear();
        lastToggledId = null;
        active = false;
        stopObserver();
        decorate();
        showResultToast(`${res.succeeded}件のタスクを${verbLabel}しました。`);
      } else {
        const failedIds = new Set(res.results.filter((r) => !r.ok).map((r) => r.id));
        const rowTitle = new Map((typeof rows !== "undefined" ? rows : []).map((r) => [r.id, r.raw?.title || r.id]));
        const details = res.results
          .filter((r) => !r.ok)
          .map((r) => `${rowTitle.get(r.id) || r.id}：${r.error || "変更できませんでした"}`);
        selected.clear();
        for (const id of failedIds) selected.add(id);
        lastToggledId = null;
        decorate();
        showNotice(
          `${res.succeeded}件を${verbLabel}、${res.failed}件はスキップされました（失敗分のみ選択を維持しています）。`,
          details,
          true,
        );
      }
    } catch (error) {
      if (alertEl) {
        alertEl.textContent = error.message || "一括操作に失敗しました。";
        alertEl.hidden = false;
      }
      container.inert = false;
      window.takaLoading?.setButtonBusy(submitBtn, false);
    }
  }

  function showResultToast(message) {
    announce(message);
    let toast = document.getElementById("bulk-success-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "bulk-success-toast";
      toast.className = "bulk-success-toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.body.append(toast);
    }
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      toast.hidden = true;
    }, 4500);
  }

  function refreshOpenPopoverCount() {
    const pop = bar?.querySelector("#bulk-popover");
    if (!pop || pop.hidden || !openAction) return;
    for (const el of pop.querySelectorAll("[data-bulk-selected-count]")) {
      el.textContent = `${selected.size}件`;
    }
    if (openAction === "tags") {
      const nextKey = selectedProjectSignature();
      if (pop.dataset.projectSignature !== nextKey) {
        openActionPopover("tags", popoverOpener);
      }
    }
  }

  function selectedProjectSignature() {
    return [...new Set(selectedRows().map((r) => r.raw?.projectId || ""))].sort().join(",");
  }

  function popoverHeader(title) {
    return `<div class="bulk-popover-head">
      <strong id="bulk-popover-title" class="bulk-popover-title">${title}</strong>
      <button type="button" class="bulk-popover-close" data-bulk-popover-close aria-label="閉じる">${iconSvg(ICONS.close)}</button>
    </div>`;
  }

  function openActionPopover(action, opener) {
    const overview = liveBoard?.overview?.();
    if (!overview || !selected.size) return;
    const b = ensureBar();
    const pop = b.querySelector("#bulk-popover");
    if (!pop) return;

    openAction = action;
    popoverOpener = opener || b.querySelector(`[data-bulk-action="${action}"]`);
    const items = selectedRows();
    const count = selected.size;
    const projects = (overview.projects || []).filter((p) => p.canEditTasks !== false);

    pop.hidden = false;
    pop.inert = false;
    pop.dataset.bulkPopoverAction = action;
    pop.dataset.projectSignature = selectedProjectSignature();
    syncPopoverButtons();

    if (action === "priority") {
      const renderChips = () => {
        pop.innerHTML = `${popoverHeader("優先度を一括変更")}
          <p class="bulk-popover-lead">選択中の <strong data-bulk-selected-count>${count}件</strong> の優先度を選びます（完了・中止済みはスキップ）。</p>
          <div class="bulk-priority-chips" role="group" aria-label="優先度の選択">
            ${PRIORITY_CHOICES.map((p) => `<button type="button" class="bulk-priority-chip is-${p.tone}" data-priority-value="${p.value}">${p.label}</button>`).join("")}
          </div>
          <p class="bulk-popover-alert" role="alert" hidden></p>`;
        const alertEl = pop.querySelector('[role="alert"]');
        pop.querySelector("[data-bulk-popover-close]").onclick = () => closePopover(true);
        for (const chip of pop.querySelectorAll("[data-priority-value]")) {
          chip.onclick = () => {
            const val = chip.dataset.priorityValue;
            const info = PRIORITY_CHOICES.find((x) => x.value === val);
            const taskIds = [...selected];
            if (taskIds.length >= PRIORITY_CONFIRM_THRESHOLD) {
              pop.innerHTML = `${popoverHeader("優先度を一括変更")}
                <p class="bulk-popover-lead">選択中の <strong data-bulk-selected-count>${taskIds.length}件</strong> の優先度を「<strong>${info?.label || val}</strong>」に変更しますか？</p>
                <p class="bulk-popover-alert" role="alert" hidden></p>
                <div class="bulk-popover-actions">
                  <button type="button" class="bulk-popover-quiet" data-bulk-back>戻る</button>
                  <button type="button" class="s-primary" data-bulk-confirm-priority>優先度を変更</button>
                </div>`;
              const confirmAlert = pop.querySelector('[role="alert"]');
              const confirmBtn = pop.querySelector("[data-bulk-confirm-priority]");
              pop.querySelector("[data-bulk-popover-close]").onclick = () => closePopover(true);
              pop.querySelector("[data-bulk-back]").onclick = () => renderChips();
              confirmBtn.onclick = () => {
                void executeBulk(
                  { action: "priority", taskIds: [...selected], priority: val },
                  confirmBtn,
                  pop,
                  confirmAlert,
                  "更新",
                );
              };
              confirmBtn.focus({ preventScroll: true });
              return;
            }
            void executeBulk(
              { action: "priority", taskIds, priority: val },
              chip,
              pop,
              alertEl,
              "更新",
            );
          };
        }
        pop.querySelector("[data-priority-value]")?.focus({ preventScroll: true });
      };
      renderChips();
      return;
    }

    if (action === "assign") {
      const projectIds = new Set(items.map((r) => r.raw?.projectId || ""));
      const singleProjectId = projectIds.size === 1 ? [...projectIds][0] || null : null;
      const singleProject = singleProjectId ? liveBoard.project?.(singleProjectId) : null;
      const candidateAgents = singleProjectId && typeof liveBoard.availableAgents === "function"
        ? liveBoard.availableAgents(singleProjectId)
        : (overview.agents || []).filter((a) => !a.disabled);
      const sharedMembers = singleProject?.shared && typeof liveBoard.availableMembers === "function"
        ? liveBoard.availableMembers(singleProjectId)
        : [];
      const currentUid = liveBoard.currentUserId?.();

      pop.innerHTML = `${popoverHeader("担当を一括変更")}
        <form class="bulk-dialog-form">
          <p class="bulk-popover-lead">選択中の <strong data-bulk-selected-count>${count}件</strong> の担当を変更します（未着手以外はスキップ）。</p>
          <label for="bulk-assign-select">変更先の担当</label>
          <select id="bulk-assign-select" name="agentId"></select>
          <p class="bulk-popover-alert" role="alert" hidden></p>
          <div class="bulk-popover-actions">
            <button type="button" class="bulk-popover-quiet" data-bulk-cancel>キャンセル</button>
            <button type="submit" class="s-primary">担当を変更</button>
          </div>
        </form>`;
      const form = pop.querySelector("form");
      const select = form.elements.agentId;
      select.append(new Option("担当未定", ""));
      for (const a of candidateAgents) {
        if (a.disabled) continue;
        select.append(new Option(a.name, "agent:" + a.id));
      }
      select.append(new Option("自分", "__owner__"));
      for (const m of sharedMembers) {
        if (!m.userId || m.userId === currentUid) continue;
        select.append(new Option(m.name || "メンバー", "member:" + m.userId));
      }
      const alertEl = form.querySelector('[role="alert"]');
      const submitBtn = form.querySelector('[type="submit"]');
      pop.querySelector("[data-bulk-popover-close]").onclick = () => closePopover(true);
      form.querySelector("[data-bulk-cancel]").onclick = () => closePopover(true);
      mountBoardChoices(pop, projects);
      form.onsubmit = (e) => {
        e.preventDefault();
        const val = select.value;
        const payload = { action: "assign", taskIds: [...selected] };
        if (!val) {
          payload.agentId = null;
        } else if (val === "__owner__") {
          payload.assignedToOwner = true;
        } else if (val.startsWith("member:")) {
          payload.assignedUserId = val.slice("member:".length);
        } else if (val.startsWith("agent:")) {
          payload.agentId = val.slice("agent:".length);
        }
        void executeBulk(payload, submitBtn, pop, alertEl, "更新");
      };
      pop.querySelector('[role="combobox"]')?.focus({ preventScroll: true });
      return;
    }

    if (action === "project") {
      pop.innerHTML = `${popoverHeader("プロジェクトを一括移動")}
        <form class="bulk-dialog-form">
          <p class="bulk-popover-lead">選択中の <strong data-bulk-selected-count>${count}件</strong> のプロジェクトを変更します（未着手以外はスキップ）。</p>
          <label for="bulk-project-select">移動先プロジェクト</label>
          <select id="bulk-project-select" name="projectId"></select>
          <p class="bulk-popover-alert" role="alert" hidden></p>
          <div class="bulk-popover-actions">
            <button type="button" class="bulk-popover-quiet" data-bulk-cancel>キャンセル</button>
            <button type="submit" class="s-primary">プロジェクトを変更</button>
          </div>
        </form>`;
      const form = pop.querySelector("form");
      const select = form.elements.projectId;
      select.append(new Option("プロジェクトなし", ""));
      for (const p of projects) {
        select.append(new Option(p.shared ? `共有・${p.name}` : p.name, p.id));
      }
      const alertEl = form.querySelector('[role="alert"]');
      const submitBtn = form.querySelector('[type="submit"]');
      pop.querySelector("[data-bulk-popover-close]").onclick = () => closePopover(true);
      form.querySelector("[data-bulk-cancel]").onclick = () => closePopover(true);
      mountBoardChoices(pop, projects);
      form.onsubmit = (e) => {
        e.preventDefault();
        void executeBulk(
          { action: "project", taskIds: [...selected], projectId: select.value || null },
          submitBtn,
          pop,
          alertEl,
          "更新",
        );
      };
      pop.querySelector('[role="combobox"]')?.focus({ preventScroll: true });
      return;
    }

    if (action === "tags") {
      const projectIds = [...new Set(items.map((r) => r.raw?.projectId).filter(Boolean))];
      const commonProject = projectIds.length === 1 ? liveBoard.project?.(projectIds[0]) : null;
      const availableTags = commonProject?.tags || [];

      if (!commonProject || items.some((r) => !r.raw?.projectId)) {
        pop.innerHTML = `${popoverHeader("タグを一括編集")}
          <p class="bulk-popover-lead">同じプロジェクトに属するタスクのみ選択すると、タグを一括で追加・削除・置換できます。</p>
          <div class="bulk-popover-actions">
            <button type="button" class="s-primary" data-bulk-cancel>閉じる</button>
          </div>`;
        pop.querySelector("[data-bulk-popover-close]").onclick = () => closePopover(true);
        pop.querySelector("[data-bulk-cancel]").onclick = () => closePopover(true);
        pop.querySelector("[data-bulk-cancel]").focus({ preventScroll: true });
        return;
      }

      if (!availableTags.length) {
        pop.innerHTML = `${popoverHeader("タグを一括編集")}
          <p class="bulk-popover-lead">プロジェクト「${escapeHtml(commonProject.name)}」にはまだタグが登録されていません。</p>
          <div class="bulk-popover-actions">
            <button type="button" class="s-primary" data-bulk-cancel>閉じる</button>
          </div>`;
        pop.querySelector("[data-bulk-popover-close]").onclick = () => closePopover(true);
        pop.querySelector("[data-bulk-cancel]").onclick = () => closePopover(true);
        pop.querySelector("[data-bulk-cancel]").focus({ preventScroll: true });
        return;
      }

      pop.innerHTML = `${popoverHeader("タグを一括編集")}
        <form class="bulk-dialog-form">
          <p class="bulk-popover-lead">「<strong>${escapeHtml(commonProject.name)}</strong>」の選択中 <strong data-bulk-selected-count>${count}件</strong> に反映します。</p>
          <label for="bulk-tag-mode">操作方法</label>
          <select id="bulk-tag-mode" name="tagMode">
            <option value="add">選択したタグを追加</option>
            <option value="remove">選択したタグを外す</option>
            <option value="replace">選択したタグに置き換え</option>
          </select>
          <fieldset class="bulk-tag-fieldset">
            <legend>対象タグ</legend>
            <div class="tag-choices">
              ${availableTags.map((tag) => `<label><input type="checkbox" name="tagIds" value="${escapeHtml(tag.id)}">${typeof taskTagBadge === "function" ? taskTagBadge(tag) : escapeHtml(tag.name)}</label>`).join("")}
            </div>
          </fieldset>
          <p class="bulk-popover-alert" role="alert" hidden></p>
          <div class="bulk-popover-actions">
            <button type="button" class="bulk-popover-quiet" data-bulk-cancel>キャンセル</button>
            <button type="submit" class="s-primary">タグを反映</button>
          </div>
        </form>`;
      const form = pop.querySelector("form");
      const alertEl = form.querySelector('[role="alert"]');
      const submitBtn = form.querySelector('[type="submit"]');
      pop.querySelector("[data-bulk-popover-close]").onclick = () => closePopover(true);
      form.querySelector("[data-bulk-cancel]").onclick = () => closePopover(true);
      mountBoardChoices(pop);
      form.onsubmit = (e) => {
        e.preventDefault();
        const tagMode = form.elements.tagMode.value;
        const checkedTags = [...form.querySelectorAll('input[name="tagIds"]:checked')].map((el) => el.value);
        if (tagMode !== "replace" && !checkedTags.length) {
          alertEl.textContent = "対象タグを 1 件以上選択してください。";
          alertEl.hidden = false;
          return;
        }
        void executeBulk(
          { action: "tags", taskIds: [...selected], tagMode, tagIds: checkedTags },
          submitBtn,
          pop,
          alertEl,
          "更新",
        );
      };
      pop.querySelector('[role="combobox"]')?.focus({ preventScroll: true });
      return;
    }

    if (action === "cancel") {
      pop.innerHTML = `${popoverHeader("タスクを一括中止")}
        <form class="bulk-dialog-form">
          <p class="bulk-popover-lead">選択中の <strong data-bulk-selected-count>${count}件</strong> を中止します。完了済みや未完了サブタスクがある親タスクは自動スキップされます。</p>
          <p class="bulk-popover-alert" role="alert" hidden></p>
          <div class="bulk-popover-actions">
            <button type="button" class="bulk-popover-quiet" data-bulk-cancel>キャンセル</button>
            <button type="submit" class="bulk-danger-submit">中止を実行</button>
          </div>
        </form>`;
      const form = pop.querySelector("form");
      const alertEl = form.querySelector('[role="alert"]');
      const submitBtn = form.querySelector('[type="submit"]');
      pop.querySelector("[data-bulk-popover-close]").onclick = () => closePopover(true);
      form.querySelector("[data-bulk-cancel]").onclick = () => closePopover(true);
      form.onsubmit = (e) => {
        e.preventDefault();
        void executeBulk({ action: "cancel", taskIds: [...selected] }, submitBtn, pop, alertEl, "中止");
      };
      submitBtn.focus({ preventScroll: true });
    }
  }

  document.addEventListener("pointerdown", onPointerDown, { passive: true });
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  document.addEventListener("pointerup", cancelPress, { passive: true });
  document.addEventListener("pointercancel", cancelPress, { passive: true });
  document.addEventListener("scroll", cancelPress, { passive: true, capture: true });
  document.addEventListener("wheel", cancelPress, { passive: true });
  window.addEventListener("blur", cancelPress);
  document.addEventListener("visibilitychange", cancelPress);

  document.addEventListener("contextmenu", (event) => {
    if ((pressState || Date.now() < suppressContextMenuUntil) && event.target?.closest?.(".task-list-card[data-task-id]")) {
      event.preventDefault();
    }
  });

  document.addEventListener("click", (event) => {
    const btn = event.target.closest("#bulk-select-toggle");
    if (btn) {
      toggle();
      return;
    }
    if (
      openAction &&
      bar &&
      !bar.contains(event.target) &&
      !event.target.closest(".task-list-card[data-task-id], .ask-project-list, [role='listbox']")
    ) {
      closePopover(false);
    }
  });

  document.addEventListener("keydown", (event) => {
    cancelPress();
    if (event.key === "Escape") {
      if (openAction) {
        closePopover(true);
        return;
      }
      if (active && !document.querySelector("dialog[open]")) {
        exit();
        toggleButton()?.focus({ preventScroll: true });
      }
      return;
    }
    if (active && event.key === " ") {
      const card = event.target?.closest?.(".task-list-card[data-task-id]");
      if (card && !event.target.closest("input, textarea, select, button")) {
        event.preventDefault();
        setSelected(card.dataset.taskId, !selected.has(card.dataset.taskId), card);
      }
    }
  });

  window.takaBulkActions = {
    active: () => active,
    count: () => selected.size,
    enter,
    exit,
    toggle,
    decorate,
    handleCardClick,
    onRouteChange(page) {
      if (page !== "tasks") exit();
    },
  };
})();
