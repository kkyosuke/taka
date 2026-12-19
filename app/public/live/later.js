async function setLater(task, until, button, dialog) {
  button.disabled = true;
  try {
    await liveBoard.api("snooze", "POST", { questionId: todoQueueKey(task), until });
    dialog?.close();
    skippedTodoQuestions.delete(todoQueueKey(task));
    pausedId = null;
    currentId = until ? null : task.id;
    await liveBoard.sync(true);
  } catch (error) {
    button.disabled = false;
    window.alert(error.message);
  }
}

function showLater(open) {
  let panel = $("#todo-later");
  if (!panel) {
    panel = document.createElement("details");
    panel.id = "todo-later";
    $("#cards").before(panel);
  }
  const delayed = new Map(liveBoard.snoozed().map(t => [t.questionId, t.until]));
  const later = open.filter(t => delayed.has(todoQueueKey(t)));
  panel.hidden = answered || !later.length;
  if (later.length === open.length) panel.open = true;
  panel.innerHTML = `<summary>あとで確認　${later.length}件</summary>`;
  for (const task of later) {
    const button = document.createElement("button");
    button.innerHTML = `<span>${task.title}<small>${formatTime(delayed.get(todoQueueKey(task)))}（日本時間）</small></span>今すぐ戻す`;
    button.onclick = () => setLater(task, null, button);
    panel.append(button);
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
    if (!task) continue;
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
    const clear = () => clearTimeout(timer);
    skip.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      held = false;
      clear();
      timer = setTimeout(() => {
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
