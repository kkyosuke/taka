async function setLater(task, until, button, dialog, options) {
  button.disabled = true;
  try {
    await liveBoard.api("snooze", "POST", { questionId: todoQueueKey(task), until });
    dialog?.close();
    skippedTodoQuestions.delete(todoQueueKey(task));
    pausedId = null;
    currentId = until ? null : task.id;
    await liveBoard.sync(true);
    if (until && !options?.fromUndo) {
      window.takaUndo?.show({
        message: "「あとで確認」に移動しました",
        onUndo: () => {
          void setLater(task, null, { disabled: false }, null, { fromUndo: true });
        },
      });
    }
  } catch (error) {
    button.disabled = false;
    window.takaToast?.error(
      error?.message || "操作を完了できませんでした。",
      { source: "todo-later" },
    );
  }
}

const laterDateFmt = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" });
const laterDayFmt = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric" });
const laterTimeFmt = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function laterReturnTime(value) {
  const until = new Date(value);
  const now = new Date();
  const untilDay = laterDayFmt.format(until);
  const label = untilDay === laterDayFmt.format(now) ? "今日"
    : untilDay === laterDayFmt.format(new Date(+now + 86400000)) ? "明日" : laterDateFmt.format(until);
  return { iso: until.toISOString(), label: label + " " + laterTimeFmt.format(until) };
}

function showLater(open, hasProposals = false) {
  const delayed = new Map(liveBoard.snoozed().map(t => [t.questionId, t.until]));
  const later = open.filter(t => delayed.has(todoQueueKey(t)));
  const visible = !answered && later.length > 0;
  const featured = visible && phone.matches && !hasProposals && later.length === open.length;
  const page = $("#page-todo");
  page.toggleAttribute("data-todo-later-featured", featured);
  let panel = $("#todo-later");
  if (!visible) {
    if (panel) panel.hidden = true;
    return open.filter(t => !delayed.has(todoQueueKey(t)));
  }
  const focused = panel?.contains(document.activeElement) ? document.activeElement : null;
  if (!panel || panel.hasAttribute("data-featured") !== featured) {
    const next = document.createElement(featured ? "section" : "details");
    next.id = "todo-later";
    next.toggleAttribute("data-featured", featured);
    if (panel) panel.remove();
    if (featured) $("#cards").before(next);
    else ($("#deck-status") || $("#cards")).after(next);
    panel = next;
  }
  panel.hidden = false;
  if (!featured && !hasProposals && later.length === open.length) panel.open = true;
  const key = JSON.stringify(later.map(t => [todoQueueKey(t), t.title, delayed.get(todoQueueKey(t))]));
  if (panel.dataset.snapshot !== key) {
    panel.dataset.snapshot = key;
    const buttonIcon = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 5v5h5M5 10l2-2a7 7 0 1 1-1 8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    panel.innerHTML = featured
      ? `<div class="later-note-hero">
          <div class="later-note-bubble">
            <small id="todo-later-label">あとで確認　${later.length}件</small>
            <h2>預かっておくね。</h2>
          </div>
          <div class="later-note-companion"><img data-companion-image="front" alt=""></div>
        </div><ul class="later-notes"></ul>`
      : `<summary>あとで確認　${later.length}件</summary>`;
    if (featured) {
      panel.setAttribute("aria-labelledby", "todo-later-label");
      panel.querySelector("img").src = window.takaCompanion.current.front;
    }
    const entries = featured ? [...later].sort((a, b) =>
      +new Date(delayed.get(todoQueueKey(a))) - +new Date(delayed.get(todoQueueKey(b)))) : later;
    for (const task of entries) {
      const question = todoQueueKey(task);
      const when = delayed.get(question);
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.laterQuestion = question;
      button.onclick = () => setLater(task, null, button);
      if (!featured) {
        button.innerHTML = `<span>${task.title}<small>${formatTime(when)}（日本時間）</small></span>今すぐ戻す`;
        panel.append(button);
        continue;
      }
      const item = document.createElement("li");
      item.className = "later-note";
      const stamp = laterReturnTime(when);
      const url = link(task, "todo");
      item.innerHTML = `<div class="later-note-time">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2" stroke-linecap="round"/></svg>
        <time datetime="${stamp.iso}">${stamp.label}</time> にTodoへ戻る<span class="later-note-star" aria-hidden="true">✦</span></div>
        <a class="later-note-title" href="${escapeHtml(url)}" data-later-question="${escapeHtml(question)}">${task.title}</a>`;
      button.className = "later-note-return";
      button.innerHTML = buttonIcon + "今すぐ戻す";
      item.append(button);
      panel.querySelector(".later-notes").append(item);
    }
    if (focused?.dataset.laterQuestion) {
      [...panel.querySelectorAll("[data-later-question]")].find(node =>
        node.tagName === focused.tagName && node.dataset.laterQuestion === focused.dataset.laterQuestion
      )?.focus({ preventScroll: true });
    }
  }
  return open.filter(t => !delayed.has(todoQueueKey(t)));
}

const FLICK_OPEN_UP_PX = 20;

function shouldOpenSkipFlick(dx, dy) {
  return Boolean(-dy >= FLICK_OPEN_UP_PX && -dy > Math.abs(dx) * 1.1);
}

function anchorPopupBox(triggerRect, popupSize, viewport) {
  const pad = 10;
  const triggerCenterX = triggerRect.left + triggerRect.width / 2;
  const alignRight = triggerCenterX > viewport.width / 2;
  const rawLeft = alignRight ? triggerRect.right - popupSize.width : triggerRect.left;
  const rawTop =
    triggerRect.top >= popupSize.height + 16
      ? triggerRect.top - popupSize.height - 10
      : triggerRect.bottom + 10;
  return {
    left: Math.max(pad, Math.min(rawLeft, viewport.width - popupSize.width - pad)),
    top: Math.max(pad, Math.min(rawTop, viewport.height - popupSize.height - pad)),
    align: alignRight ? "right" : "left",
  };
}

function pickFlickOptionIndex(rects, x, y, padX = 24) {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (x >= r.left - padX && x <= r.right + padX && y >= r.top && y <= r.bottom) return i;
  }
  return -1;
}

if (typeof window !== "undefined") {
  window.takaLaterFlick = {
    FLICK_OPEN_UP_PX,
    shouldOpenSkipFlick,
    anchorPopupBox,
    pickFlickOptionIndex,
  };
}

function laterDialog(task, trigger, opts = {}) {
  const dialog = document.createElement("dialog");
  dialog.className = "hayate-panel later-popup";
  dialog.setAttribute("aria-label", "あとで確認");
  if (opts.flick) dialog.dataset.laterFlick = "true";
  const laterIcons = {
    header: '<svg class="later-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    soon: '<svg class="later-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9 2h6"/></svg>',
    noon: '<svg class="later-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>',
    evening: '<svg class="later-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z"/></svg>',
    morning: '<svg class="later-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v3m-6.4 3.6 2.1 2.1M18.4 9.6l-2.1 2.1M3 18h18M7 18a5 5 0 0 1 10 0"/></svg>',
  };
  dialog.innerHTML = `<div class="hayate-top"><h2>${laterIcons.header}あとで確認</h2><button aria-label="閉じる">×</button></div>
    <p>${opts.flick ? "指を滑らせて離すと確定（日本時間）" : "返信待ちに戻す時刻（日本時間）"}</p>
    <div class="hayate-choices"></div>`;
  dialog.querySelector("button").onclick = () => dialog.close();
  const now = Date.now();
  const day = Date.parse(new Date(now + 9 * 3600000).toISOString().slice(0,10) + "T00:00:00+09:00");
  const options = [];
  for (const [label, until, kind] of [
    ["30分後", now + 1800000, "soon"],
    ["お昼 12時", day + 12 * 3600000, "noon"],
    ["今夜 20時", day + 20 * 3600000, "evening"],
    ["明日 9時", day + 33 * 3600000, "morning"],
  ]) {
    if (until <= now) continue;
    const option = document.createElement("button");
    option.type = "button";
    option.dataset.laterOption = kind;
    option.innerHTML = `${laterIcons[kind]}<span>${label}</span>`;
    option.onclick = () => setLater(task, until, option, dialog);
    dialog.querySelector(".hayate-choices").append(option);
    options.push({ option, until });
  }
  document.body.append(dialog);
  function position() {
    const rect = trigger.getBoundingClientRect();
    const box = anchorPopupBox(
      rect,
      { width: dialog.offsetWidth, height: dialog.offsetHeight },
      { width: innerWidth, height: innerHeight },
    );
    dialog.dataset.laterAlign = box.align;
    dialog.style.left = box.left + "px";
    dialog.style.top = box.top + "px";
  }
  dialog.onclose = () => {
    window.removeEventListener("resize", position);
    dialog.remove();
  };
  dialog.onpointerdown = event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  };
  trigger.focus({ preventScroll: true });
  dialog.showModal();
  position();
  window.addEventListener("resize", position);
  return { dialog, options };
}

function bindLater(cards, visible) {
  for (const [i, card] of cards.querySelectorAll("article.card").entries()) {
    const task = visible[i];
    if (!task || task.ownerTodo) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "later-trigger";
    button.textContent = "あとで";
    button.onclick = () => laterDialog(task, button);
    card.querySelector(".author")?.append(button);
    const skip = card.querySelector(".skip");
    if (!skip) continue;
    skip.title = "タップでスキップ・上フリックまたは長押しであとで確認";
    skip.dataset.skipFlick = "true";
    let timer, held, activeFlick = null, activePointerId = null, startX = 0, startY = 0;

    function highlightFlick(x, y) {
      if (!activeFlick || !activeFlick.dialog.open) return -1;
      const idx = pickFlickOptionIndex(activeFlick.rects, x, y);
      if (idx !== activeFlick.hotIndex) {
        if (idx >= 0) window.takaPulse?.("skip");
        activeFlick.hotIndex = idx;
      }
      activeFlick.options.forEach((entry, n) => {
        entry.option.classList.toggle("is-flick-hot", n === idx);
      });
      return idx;
    }

    function detachWindow() {
      window.removeEventListener("pointermove", onWindowMove, true);
      window.removeEventListener("pointerup", onWindowUp, true);
      window.removeEventListener("pointercancel", onWindowCancel, true);
    }

    function openAnchored(asFlick) {
      clearTimeout(timer);
      timer = null;
      if (!skip.isConnected || skip.closest("[inert]")) return;
      held = true;
      window.takaPulse?.("hold");
      const opened = laterDialog(task, skip, { flick: asFlick });
      const rects = opened.options.map((entry) => entry.option.getBoundingClientRect());
      activeFlick = { ...opened, rects, asFlick: Boolean(asFlick), hotIndex: -1 };
    }

    function onWindowMove(move) {
      if (move.pointerId !== activePointerId) return;
      const dx = move.clientX - startX;
      const dy = move.clientY - startY;
      if (activeFlick) {
        highlightFlick(move.clientX, move.clientY);
        return;
      }
      if (shouldOpenSkipFlick(dx, dy)) {
        openAnchored(true);
        highlightFlick(move.clientX, move.clientY);
        return;
      }
      const movingUpward = dy < 0 && -dy > Math.abs(dx) * 1.1;
      if (move.pointerType === "touch" && !withinTodoHold(dx, dy) && !movingUpward) {
        interrupt();
      }
    }

    function onWindowUp(up) {
      if (up.pointerId !== activePointerId) return;
      const flick = activeFlick;
      activeFlick = null;
      activePointerId = null;
      clear();
      if (flick && flick.dialog.open) {
        const idx = pickFlickOptionIndex(flick.rects, up.clientX, up.clientY);
        flick.options.forEach((entry) => entry.option.classList.remove("is-flick-hot"));
        if (idx >= 0 && (flick.asFlick || flick.hotIndex >= 0)) {
          const picked = flick.options[idx];
          void setLater(task, picked.until, picked.option, flick.dialog);
        }
      }
    }

    function onWindowCancel(ev) {
      if (ev.pointerId !== activePointerId) return;
      interrupt();
    }

    const clear = () => {
      delete skip.dataset.skipHold;
      window.removeEventListener("blur", interrupt);
      clearTimeout(timer);
      timer = null;
      document.removeEventListener("pointerdown", interrupt, true);
      detachWindow();
    };
    function interrupt(ev) {
      if (ev && ev.pointerId === activePointerId) return;
      held = true; // Also suppress the click from an interrupted touch.
      activeFlick = null;
      activePointerId = null;
      clear();
    }
    skip.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      held = false;
      activeFlick = null;
      clear();
      skip.dataset.skipHold = "";
      window.addEventListener("blur", interrupt);
      activePointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      if (event.pointerType === "touch") {
        document.addEventListener("pointerdown", interrupt, true);
      }
      window.addEventListener("pointermove", onWindowMove, true);
      window.addEventListener("pointerup", onWindowUp, true);
      window.addEventListener("pointercancel", onWindowCancel, true);
      timer = setTimeout(() => {
        if (activePointerId !== event.pointerId) return;
        openAnchored(false);
      }, 500);
    };
    skip.oncontextmenu = event => event.preventDefault();
    skip.addEventListener("click", event => {
      // A touch release over the dialog may never deliver its click to Skip.
      if (held && event.detail !== 0) event.stopImmediatePropagation();
      held = false;
    }, true);
  }
}
