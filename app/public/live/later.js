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
    window.alert(error.message);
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

function showLater(open) {
  const delayed = new Map(liveBoard.snoozed().map(t => [t.questionId, t.until]));
  const later = open.filter(t => delayed.has(todoQueueKey(t)));
  const visible = !answered && later.length > 0;
  const featured = visible && phone.matches && later.length === open.length;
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
    if (panel) panel.replaceWith(next);
    else $("#cards").before(next);
    panel = next;
  }
  panel.hidden = false;
  if (!featured && later.length === open.length) panel.open = true;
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

function laterDialog(task, trigger) {
  const dialog = document.createElement("dialog");
  dialog.className = "hayate-panel later-popup";
  dialog.setAttribute("aria-label", "あとで確認");
  dialog.innerHTML = `<div class="hayate-top"><h2>あとで確認</h2><button aria-label="閉じる">×</button></div>
    <p>返信待ちに戻す時刻（日本時間）</p>
    <div class="hayate-choices"></div>`;
  dialog.querySelector("button").onclick = () => dialog.close();
  const now = Date.now();
  const day = Date.parse(new Date(now + 9 * 3600000).toISOString().slice(0,10) + "T00:00:00+09:00");
  for (const [label, until] of [["30分後", now + 1800000], ["お昼 12時", day + 12 * 3600000],
    ["今夜 20時", day + 20 * 3600000], ["明日 9時", day + 33 * 3600000]]) {
    if (until <= now) continue;
    const option = document.createElement("button");
    option.textContent = label;
    option.onclick = () => setLater(task, until, option, dialog);
    dialog.querySelector(".hayate-choices").append(option);
  }
  document.body.append(dialog);
  function position() {
    const rect = trigger.getBoundingClientRect();
    const {offsetWidth:w, offsetHeight:h} = dialog;
    const left = rect.left + (rect.width - w) / 2;
    const top = rect.top >= h + 20 ? rect.top - h - 10 : rect.bottom + 10;
    dialog.style.left = Math.max(10, Math.min(left, innerWidth - w - 10)) + "px";
    dialog.style.top = Math.max(10, Math.min(top, innerHeight - h - 10)) + "px";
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
  dialog.showModal();
  position();
  window.addEventListener("resize", position);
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
    skip.title = "長押しであとで確認";
    let timer, held;
    const clear = () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", interrupt, true);
      skip.onpointermove = null;
    };
    function interrupt() {
      held = true; // Also suppress the click from an interrupted touch.
      clear();
    }
    skip.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      held = false;
      clear();
      if (event.pointerType === "touch") {
        document.addEventListener("pointerdown", interrupt, true);
        skip.onpointermove = move => {
          if (!withinTodoHold(move.clientX - event.clientX, move.clientY - event.clientY)) interrupt();
        };
      }
      timer = setTimeout(() => {
        clear();
        if (!skip.isConnected || skip.closest("[inert]")) return;
        held = true;
        window.takaPulse?.("hold");
        laterDialog(task, skip);
      }, 500);
    };
    skip.onpointerleave = skip.onpointercancel = skip.onpointerup = clear;
    skip.oncontextmenu = event => event.preventDefault();
    skip.addEventListener("click", event => {
      if (held) { held = false; event.stopImmediatePropagation(); }
    }, true);
  }
}
