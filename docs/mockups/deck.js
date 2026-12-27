// W04 on phones. Keep the active task and each draft when changing views.
const phone = matchMedia("(max-width: 800px)");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const courier = document.querySelector("#courier").content.firstElementChild.cloneNode(true);
// The orb and the courier need distinct SVG references even when hidden.
// The Todo orb and the card's Skip button share one touch tolerance.
function withinTodoHold(dx, dy) {
  return Math.hypot(dx, dy) <= 14;
}

function withinOrbHold(rect, x, y, dx, dy, elapsed) {
  const radius = Math.min(rect.width, rect.height) / 2;
  if (Math.hypot(x - rect.left - rect.width / 2, y - rect.top - rect.height / 2) > radius) return false;
  // Keep a deliberate, quick stroke distinct from drifting across the orb.
  return withinTodoHold(dx, dy) || elapsed > 160 || Math.max(dx, dy) < 32;
}

function setupTodoHawk(icon) {
  const companion = window.takaCompanion;
  if (companion) {
    const paint = () => {
      const next = companion.clone("courier");
      const previous = icon.querySelector(".bird");
      if (previous) previous.replaceWith(next);
      else icon.prepend(next);
      courier.querySelector(".bird").replaceWith(companion.clone("courier"));
    };
    paint();
    document.addEventListener("taka-companion-change", paint);
  } else {
    const bird = courier.querySelector(".bird").cloneNode(true);
    for (const part of bird.querySelectorAll("defs [id]")) {
      const id = part.id;
      part.id = "nav-" + id;
      for (const use of bird.querySelectorAll(`use[href="#${id}"]`))
        use.setAttribute("href", "#" + part.id);
    }
    icon.append(bird);
  }

  // Short, varied movements inside the orb. Routine board rerenders write
  // the same data-flight value; only a real change or an idle period animates.
  const link = icon.closest("a");
  const moves = {
    rest: ["bob", "look", "settle"],
    hover: ["orbit", "glide", "bob"],
    dash: ["bank", "swoop", "orbit"],
  };
  let previousMove, idleTimer, previousFlight, wasTodo;
  const isTodo = () => link.getAttribute("aria-current") === "page";
  const blocked = () =>
    !phone.matches || reducedMotion.matches || document.hidden ||
    (window.takaTodoFlight && isTodo()) ||
    document.body.classList.contains("todo-keyboard-open") ||
    document.activeElement?.matches("textarea, input, select, [contenteditable=true]") ||
    icon.classList.contains("steering");
  const stopFlight = () => icon.classList.remove("is-flying");
  const fly = () => {
    const pool = moves[icon.dataset.flight];
    if (blocked() || !pool || icon.classList.contains("is-flying") || icon.classList.contains("asking")) return;
    // A return trip can still own the visible bird after the tab changes.
    if (window.takaTodoFlight && (document.body.hasAttribute("data-settings-flight") ||
        getComputedStyle(icon.querySelector(".bird")).visibility !== "visible")) return;
    const choices = pool.filter((move) => move !== previousMove);
    previousMove = choices[Math.floor(Math.random() * choices.length)];
    icon.dataset.hawkMotion = previousMove;
    icon.classList.add("is-flying");
  };
  const reschedule = () => {
    clearTimeout(idleTimer);
    if (blocked()) {
      stopFlight();
      return;
    }
    // On the live board blocked() already excludes Todo, where the orb
    // is empty. Only the demo keeps its idle bird inside the active tab.
    if (!window.takaTodoFlight && !isTodo()) return;
    idleTimer = setTimeout(() => {
      fly();
      reschedule();
    }, 18000 + Math.floor(Math.random() * 7000));
  };
  icon.addEventListener("animationend", (event) => {
    if (event.target === icon.querySelector(".bird")) stopFlight();
  });
  for (const medium of [reducedMotion, phone]) medium.addEventListener("change", reschedule);
  document.addEventListener("visibilitychange", reschedule);
  for (const event of ["focusin", "focusout"]) {
    document.addEventListener(event, () => queueMicrotask(reschedule));
  }
  const stateChanged = new MutationObserver(() => {
    const next = icon.dataset.flight;
    const active = isTodo();
    if (next === previousFlight && active === wasTodo) return;
    if (next !== previousFlight || active) fly();
    previousFlight = next;
    wasTodo = active;
    reschedule();
  });
  stateChanged.observe(icon, { attributes: true, attributeFilter: ["data-flight"] });
  stateChanged.observe(link, { attributes: true, attributeFilter: ["aria-current"] });
  new MutationObserver(reschedule).observe(document.body, {
    attributes: true, attributeFilter: ["class"],
  });

  // Only the authenticated board has the question dialog. Share the
  // existing pointer capture so steering and asking are mutually exclusive.
  let startX, startY, lastX, lastY, started, dragged, hold;
  let activeTouchId = null;
  // The modal can replace the orb under a held finger before touchend.
  // Suppress only that touch's synthetic click, never the next real tap.
  let openedByHold = false;
  icon.addEventListener("touchstart", event => {
    if (event.touches.length === 1) {
      const touch = event.changedTouches[0] ?? event.touches[0];
      activeTouchId = touch ? touch.identifier : null;
      if (touch) {
        lastX = touch.clientX;
        lastY = touch.clientY;
      }
    } else {
      activeTouchId = null;
    }
  }, { passive: true });
  const clearActiveTouch = event => {
    if (activeTouchId === null) return;
    for (const touch of event.changedTouches) {
      if (touch.identifier === activeTouchId) {
        activeTouchId = null;
        cancelHold();
        break;
      }
    }
  };
  window.addEventListener("touchend", clearActiveTouch, { capture: true, passive: true });
  window.addEventListener("touchcancel", clearActiveTouch, { capture: true, passive: true });
  icon.addEventListener("touchend", event => {
    cancelHold();
    if (openedByHold && event.cancelable) event.preventDefault();
    openedByHold = false;
  }, { passive: false });
  function cancelHold() {
    clearTimeout(hold);
    icon.classList.remove("asking");
  }
  document.addEventListener("pointerdown", event => {
    if (event.pointerType === "touch" && !event.isPrimary && icon.classList.contains("asking")) {
      dragged = true;
      cancelHold();
    }
  }, true);
  icon.addEventListener("pointerup", cancelHold);
  icon.addEventListener("pointercancel", cancelHold);
  icon.addEventListener("contextmenu", event => {
    if (window.openHayate && phone.matches) event.preventDefault();
  });
  window.addEventListener("contextmenu", event => {
    if (window.openHayate && phone.matches && icon.classList.contains("asking")) {
      event.preventDefault();
    }
  }, { capture: true });
  window.addEventListener("hashchange", cancelHold);
  document.addEventListener("visibilitychange", cancelHold);
  link.draggable = false;
  icon.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    openedByHold = false;
    icon.setPointerCapture(event.pointerId);
    startX = lastX = event.clientX;
    startY = lastY = event.clientY;
    started = event.timeStamp;
    dragged = false;
    if (!window.openHayate || !phone.matches) return;
    // A hold opens a modal before touchend. Do not let compatibility mouse
    // events from that original touch focus whatever is now under the finger.
    if (event.pointerType === "touch") event.preventDefault();
    stopFlight();
    icon.classList.add("asking");
    hold = setTimeout(() => {
      cancelHold();
      if (!icon.hasPointerCapture(event.pointerId) ||
          (event.pointerType === "touch" && activeTouchId === null) ||
          !phone.matches ||
          document.hidden || document.querySelector("dialog[open]")) return;
      dragged = true; // Suppress the link click after a long press.
      window.takaPulse?.("hold");
      openedByHold = event.pointerType === "touch";
      window.openHayate(icon, null, {
        holdPointer: {
          id: event.pointerId,
          pointerType: event.pointerType,
          button: event.button,
          isPrimary: event.isPrimary,
          x: lastX,
          y: lastY,
          ...(event.pointerType === "touch" && activeTouchId !== null ? { touchId: activeTouchId } : {}),
        },
      });
    }, 460);
  };
  icon.onpointermove = (event) => {
    if (!icon.hasPointerCapture(event.pointerId)) return;
    lastX = event.clientX;
    lastY = event.clientY;
    const dx = Math.abs(event.clientX - startX);
    const dy = Math.abs(event.clientY - startY);
    if (event.pointerType === "touch") {
      if (icon.classList.contains("asking")
        ? withinOrbHold(icon.getBoundingClientRect(), event.clientX, event.clientY, dx, dy, event.timeStamp - started)
        : withinTodoHold(dx, dy)) return;
      if (dy > dx) {
        dragged = true;
        cancelHold();
        return;
      }
    } else {
      if (dy > 12) cancelHold();
      if (!dragged && dx < 6) return;
    }
    cancelHold();
    dragged = true;
    if (reducedMotion.matches) return;
    stopFlight();
    const rect = icon.getBoundingClientRect();
    const offset = event.clientX - rect.left - rect.width / 2;
    icon.style.setProperty(
      "--steer",
      Math.max(-13, Math.min(13, offset)) + "px",
    );
    icon.classList.add("steering");
  };
  icon.onlostpointercapture = () => {
    cancelHold();
    icon.classList.remove("steering");
    icon.style.removeProperty("--steer");
    reschedule();
  };
  icon.onclick = (event) => {
    if (dragged && event.detail) {
      event.preventDefault();
      event.stopPropagation();
    } else {
      fly();
      reschedule();
    }
  };
}
setupTodoHawk(document.querySelector(".home-icon"));

let currentId, pausedId;
const expandedTodoQuestions = new Set();
// Match the current question, not the task: a later question starts unskipped.
const skippedTodoQuestions = new Set();
const todoQueueKey = (task) => (task.ownerTodo ? "owner-" + task.id : task.raw?.latestEventId ?? task.id);

function orderTodoWaiting(waiting) {
  if (!skippedTodoQuestions.size) return waiting;
  const pending = [];
  const skipped = new Map();
  for (const task of waiting) {
    const key = todoQueueKey(task);
    if (skippedTodoQuestions.has(key)) skipped.set(key, task);
    else pending.push(task);
  }
  return pending.concat(
    [...skippedTodoQuestions].map((key) => skipped.get(key)).filter(Boolean),
  );
}
const expandedTodoDownstream = new Set();

function rememberTodoDownstream(cards) {
  for (const details of cards.querySelectorAll(".todo-downstream")) {
    const key = details.dataset.downstreamQuestion;
    if (details.open) expandedTodoDownstream.add(key);
    else expandedTodoDownstream.delete(key);
  }
}

function captureTodoDownstreamFocus(cards, active = document.activeElement) {
  const details = active?.closest(".todo-downstream");
  if (!details || !cards.contains(details)) return () => {};
  const key = details.dataset.downstreamQuestion;
  const href = active.getAttribute("href");
  return () => {
    const question = [...cards.querySelectorAll("[data-question-key]")]
      .find((panel) => panel.dataset.questionKey === key);
    const card = question?.closest(".card");
    const downstream = card?.querySelector(".todo-downstream");
    const matching = downstream?.open && [...downstream.querySelectorAll("a")]
      .find((link) => href && link.getAttribute("href") === href);
    (matching || downstream?.querySelector("summary") || card?.querySelector(".cardtitle"))
      ?.focus({ preventScroll: true });
  };
}

function todoDownstream(task) {
  const items = liveBoard?.downstreamTasks(task.id);
  if (!items?.length || task.reply) return "";
  const key = todoQueueKey(task);
  const links = items.map((next) =>
    `<li><a href="${escapeHtml(link(next, "todo"))}">${next.title}</a></li>`,
  ).join("");
  return `<details class="todo-downstream" data-downstream-question="${escapeHtml(key)}"${expandedTodoDownstream.has(key) ? " open" : ""}>
    <summary>後続タスク <strong>${items.length}件</strong></summary>
    <ul>${links}</ul>
  </details>`;
}

let todoQuestionObserver;

function todoQuestionText(task) {
  const key = task.questionKey ?? task.raw.latestEventId;
  return `<div class="todo-question-preview" data-question-key="${key}">
    <div class="todo-question-excerpt" hidden></div>
    <div class="todo-question-links" hidden></div>
    <div class="task-message" id="todo-question-${key}" data-todo-question tabindex="-1">${task.text}</div>
    <button type="button" class="todo-question-toggle" aria-controls="todo-question-${key}" aria-expanded="false" hidden>全文を表示</button>
  </div>`;
}

const expandedTodoContext = new Set();
const questionSegmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

function cutQuestionText(text, maximum) {
  let result = "", count = 0;
  const parts = questionSegmenter ? questionSegmenter.segment(text) : text;
  for (const part of parts) {
    if (count++ === maximum) return { result: result.trimEnd() + "…", shortened: true };
    result += typeof part === "string" ? part : part.segment;
  }
  return { result, shortened: false };
}

function todoLinkLabel(link, url) {
  const label = link.textContent.trim();
  if (label && !/^https?:\/\//i.test(label) && !cutQuestionText(label, 32).shortened)
    return label;
  const pr = url.hostname === "github.com" && /^\/[^/]+\/[^/]+\/pull\/(\d+)\/?$/.exec(url.pathname);
  return pr ? "GitHub PR #" + pr[1] : url.hostname;
}

function todoQuestionSummary(message) {
  const copy = message.cloneNode(true);
  const safe = new Map();
  let compacted = false;
  for (const link of copy.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href");
    const url = URL.parse(href);
    if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password)
      continue;
    const label = todoLinkLabel(link, url);
    if (!safe.has(href)) safe.set(href, {label, pr:link.dataset.prNumber});
    compacted ||= link.textContent.trim() !== label;
    link.textContent = label;
  }
  const text = copy.textContent.replace(/\s+/gu, " ").trim();
  return { ...cutQuestionText(text, 120), compacted, safe };
}

function todoContext(task) {
  if (task?.ownerTodo) return "";
  const prior = liveBoard && task.previousReview;
  const description = taskProgress(task);
  const reports = (task.reports || []).slice(-2);
  if (!prior && !description && !reports.length) return "";
  const key = todoQueueKey(task);
  return `<details class="todo-context" data-todo-context="${liveBoard ? escapeHtml(key) : key}"${expandedTodoContext.has(String(key)) ? " open" : ""}>
    <summary>${prior ? "前回の確認・経緯" : "作業内容・経緯"}</summary>
    <div class="todo-context-content">
      ${prior ? `<section><strong>前回の確認</strong><div class="task-message" data-todo-previous-question>${escapeHtml(prior.question)}</div>
      <strong>あなたの返信${reviewDecisionBadge(prior.reviewDecision ?? prior.permissionDecision)}</strong><div class="task-message" data-todo-previous-response>${escapeHtml(prior.body)}</div></section>` : ""}
      ${description ? `<section><strong>作業内容</strong>${description}</section>` : ""}
      ${reports.length ? `<section><strong>直近の進捗</strong><ol class="reports">${reports.map(([at, text], index) =>
        `<li><time>${at}</time><div class="task-message" data-todo-report="${index}">${text}</div></li>`).join("")}</ol></section>` : ""}
    </div>
  </details>`;
}

function rememberTodoContext(cards) {
  for (const details of cards.querySelectorAll("[data-todo-context]")) {
    if (details.open) expandedTodoContext.add(details.dataset.todoContext);
    else expandedTodoContext.delete(details.dataset.todoContext);
  }
}

function captureTodoContextFocus(cards) {
  const active = document.activeElement;
  if (!active?.matches(".todo-context summary") || !cards.contains(active)) return () => {};
  const key = active.parentElement.dataset.todoContext;
  return () => {
    [...cards.querySelectorAll("[data-todo-context]")]
      .find((details) => details.dataset.todoContext === key)
      ?.querySelector("summary")?.focus({ preventScroll: true });
  };
}

function bindTodoQuestions(cards) {
  todoQuestionObserver?.disconnect();
  const measure = (message) => {
    if (!message.offsetWidth || message.closest(".outgoing")) return null;
    const panel = message.parentElement;
    const lineHeight = parseFloat(getComputedStyle(message).lineHeight);
    const summary = todoQuestionSummary(message);
    const long = summary.shortened || summary.compacted || summary.safe.size > 2 ||
      message.offsetHeight > 4 * lineHeight + 1;
    return { message, panel, summary, long };
  };
  const apply = ({ panel, summary, long }) => {
    const excerpt = panel.querySelector(".todo-question-excerpt");
    const toggle = panel.querySelector(".todo-question-toggle");
    const key = panel.dataset.questionKey;
    const open = long && expandedTodoQuestions.has(key);
    const clipped = long && !open;
    excerpt.textContent = clipped ? summary.result : "";
    excerpt.hidden = !clipped;
    const links = panel.querySelector(".todo-question-links");
    const primary = [...summary.safe].slice(0, 2);
    const extra = summary.safe.size - primary.length;
    const signature = JSON.stringify(primary.concat(extra));
    if (links.dataset.signature !== signature) {
      links.dataset.signature = signature;
      links.replaceChildren(...primary.map(([href, {label, pr}]) => {
        const a = document.createElement("a");
        a.setAttribute("href", href);
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = label;
        a.title = href;
        if (liveBoard) decorateMessageLink(a);
        // Keep the destination and visible repository name, and announce
        // the kind of link even when the pull request icon is not seen.
        if (pr) a.setAttribute("aria-label", "GitHub PR #" + pr + " · " + label);
        return a;
      }));
    }
    links.hidden = !clipped || !primary.length;
    panel.classList.toggle("is-clipped", clipped);
    toggle.hidden = !long;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "閉じる" : extra ? `全文を表示（ほか${extra}リンク）` : "全文を表示";
  };
  const refresh = (message) => {
    const measured = measure(message);
    if (measured) apply(measured);
  };
  const refreshMany = (messages) => {
    const measured = [];
    for (const message of messages) {
      const entry = measure(message);
      if (entry) measured.push(entry);
    }
    for (const entry of measured) apply(entry);
  };
  if ("ResizeObserver" in window) {
    todoQuestionObserver = new ResizeObserver((entries) => {
      refreshMany(entries.map(({ target }) => target));
    });
  }
  const initialMessages = [];
  for (const panel of cards.querySelectorAll(".todo-question-preview")) {
    const message = panel.querySelector("[data-todo-question]");
    const toggle = panel.querySelector(".todo-question-toggle");
    toggle.onclick = () => {
      const key = panel.dataset.questionKey;
      if (expandedTodoQuestions.delete(key)) {
        refresh(message);
        toggle.focus({ preventScroll: true });
        panel.scrollIntoView({ block: "nearest", behavior: "instant" });
      } else {
        expandedTodoQuestions.add(key);
        refresh(message);
        // The disclosure is now below the full text. Start reading at the
        // message rather than leaving focus and scroll at the card footer.
        message.focus({ preventScroll: true });
        message.scrollIntoView({ block: "start", behavior: "instant" });
      }
    };
    todoQuestionObserver?.observe(message);
    initialMessages.push(message);
  }
  refreshMany(initialMessages);
  return () => {
    refreshMany(
      Array.from(cards.querySelectorAll(".todo-question-preview [data-todo-question]")),
    );
  };
}

function captureTodoQuestionFocus(cards) {
  const active = document.activeElement;
  const card = active?.closest(".card");
  if (!card || !cards.contains(card)) return () => {};
  const key = card.querySelector("[data-question-key]")?.dataset.questionKey;
  const selector = active.matches(".todo-question-toggle")
    ? ".todo-question-toggle"
    : active.matches("[data-todo-question]") ? "[data-todo-question]"
      : active.closest("form.reply") ? "form.reply :is(button, input, textarea)" : "";
  if (!key || !selector) return () => {};
  const index = Array.from(card.querySelectorAll(selector)).indexOf(active);
  const selection = active.matches("textarea")
    ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
  return () => {
    const panel = Array.from(cards.querySelectorAll("[data-question-key]"))
      .find((node) => node.dataset.questionKey === key);
    const target = panel?.closest(".card").querySelectorAll(selector)[index];
    if (!target || target.hidden) return;
    target.focus({ preventScroll: true });
    if (selection) target.setSelectionRange(...selection);
  };
}

function renderDeck(waiting, preview = false) {
  const cards = $("#cards");
  const index = Math.max(
    0,
    waiting.findIndex((r) =>
      r.id === currentId && (waiting.length === 1 || todoQueueKey(r) !== pausedId),
    ),
  );
  const entry = waiting[index];
  const task = entry.source ?? entry;
  const questionId = todoQueueKey(entry);
  if (!preview) {
    currentId = entry.id;
    const position = $("#position");
    position.textContent = `${index + 1} / ${waiting.length}`;
    const group = waiting.some(row => row.source || row.ownerTodo) ? "対応待ち" : "返信待ち";
    position.setAttribute("aria-label", `${group} ${waiting.length}件中 ${index + 1}件目`);
  }
  if (waiting.length === 1 && pausedId === questionId) {
    cards.innerHTML = `<div class="paused card"><img width="86" src="${window.takaCompanion?.current.front ?? "../../assets/brand/mascot.svg"}" data-companion-image="front" alt=""><strong>最後の1件をスキップしました</strong><p>${entry.source || task.ownerTodo ? "Todo に残っています。" : "返信待ちに残っています。"}</p><button>もう一度表示</button></div>`;
    cards.querySelector("button").onclick = () => {
      pausedId = null;
      renderTodo();
    };
    return;
  }
  const plan = plans.find(({ runs }) => runs.includes(task));
  const skip = `<button class="skip" type="button">${icon("M5 5l10 7-10 7zM19 5v14")}スキップ</button>`;
  const previousProposal = entry.source && cards.querySelector(".deck:not(.outgoing) .todo-proposal");
  cards.innerHTML = `
  <div class="deck">
   <div class="parcel">
    <article class="card${task.ownerTodo ? " card-owner-todo" : ""}">
      ${liveBoard ? `<img class="todo-perched-bird" src="${window.takaCompanion.current.front}" data-companion-image="front" width="54" height="54" alt="" draggable="false"><button type="button" class="todo-perched-react" data-companion-label="{name}に声をかける" aria-label="${window.takaCompanion.current.name}に声をかける"></button>` : ""}
      <a href="${link(task, "todo")}" class="cardtitle">
        <div class="ticket"><span class="task-number">${taskCode(task)}</span>${task.tag ?? ""}</div><span>詳細を見る ${arrow}</span>
      </a>
      <h1>${task.title}</h1>
      ${entry.source ? `<div class="author">${avatar(task.a)}${names[task.a]}${skip}</div>
        <div class="todo-proposal"></div>` : `
      <div class="author">${avatar(task.a)}${names[task.a]}
        ${plan ? `<span class="due">${repeat}${plan.when}</span>` : ""}
      </div>
      <div class="question">
        ${task.ownerTodo
          ? `<div class="ask-label owner-todo-label">${icon("M5 12l4 4L19 6")}自分のタスク<time>${task.due ? task.due + " 予定" : task.time}</time></div>`
          : `<div class="ask-label">${icon("M20 15a3 3 0 0 1-3 3H9l-5 3v-5a3 3 0 0 1-1-2V6a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3zM9 9a2.5 2.5 0 1 1 4 2l-1.5 1M11.5 15h.01")}確認したいこと<time>${task.time}</time></div>`}
        ${liveBoard ? todoQuestionText(task) : `<p>${task.text}</p>`}
      </div>
      ${liveBoard ? artifactButton(task.raw) : ""}
      ${todoDownstream(task)}
      ${task.ownerTodo ? `<form class="reply owner-complete-form" data-task="${task.id}" data-owner-todo="true">
       <textarea rows="1" aria-label="${task.title}の完了メモ（任意）" placeholder="完了メモ（任意）"></textarea>
       ${skip}
       <button type="submit" class="owner-complete-submit">${icon("M5 12l4 4L19 6")}<span data-send-label data-action="完了">完了にする</span></button>
      </form>` : `<form class="reply" data-task="${task.id}">
       <textarea required rows="1" aria-label="${task.title}への返信" placeholder="${names[task.a]} に返信を入力…"></textarea>
       ${skip}
       <button type="submit" disabled>${icon("M21 3 3 10l8 3 3 8zM11 13 21 3")}<span data-send-label>送信</span></button>
      </form>`}
      ${todoContext(task)}`}
    </article>
   </div>
  </div>`;
  cards.querySelector(".parcel").prepend(courier);
  if (entry.source) void loadTodoProposal(cards.querySelector(".deck"), entry, previousProposal);
  cards.querySelector(".skip").onclick = () => {
    const prevSkipped = [...skippedTodoQuestions];
    const prevPaused = pausedId;
    const prevCurrent = currentId;
    // Repeated skips rotate to the end of the deferred group as well.
    skippedTodoQuestions.delete(questionId);
    skippedTodoQuestions.add(questionId);
    if (waiting.length === 1) pausedId = questionId;
    else currentId = orderTodoWaiting(waiting)[0].id;
    advanceCard(cards.querySelector(".deck"), "skip-card");
    window.takaUndo?.show({
      message: "スキップしました",
      onUndo: () => {
        skippedTodoQuestions.clear();
        for (const key of prevSkipped) skippedTodoQuestions.add(key);
        pausedId = prevPaused;
        currentId = prevCurrent;
        renderTodo();
      },
    });
  };
  return entry;
}

async function advanceCard(deck, action, swipe) {
  if (deck.inert) return;
  const keyboard = deck.querySelector("button:focus-visible");
  deck.inert = true;
  const sending = action === "deliver";
  const carryOnPhone = sending && !swipe && liveBoard && phone.matches && !reducedMotion.matches;
  if (swipe) await swipe.finished;
  // Take the paper from where it was just drawn, even when Send required scrolling.
  const launch = deck.dataset.sendSwipe === "sending" ? deck.querySelector(".parcel") : deck;
  const launchTop = carryOnPhone ? launch.getBoundingClientRect().top : null;
  if (!sending) window.takaPulse?.("skip");
  const cards = $("#cards");
  window.scrollTo(0, 0);
  // Preserve the launch edge even if the next view has no card toolbar.
  if (liveBoard && !swipe) deck.style.setProperty("--card-top", deck.offsetTop + "px");
  // Keep the new card in place underneath the one being carried away.
  if (sending) {
    // Match the talons' position when the user pressed Send.
    if (!swipe) deck.style.setProperty("--pickup", getComputedStyle(courier).translate);
    dirty.tasks = dirty.schedules = dirty.dependencies = true;
  }
  renderTodo();
  const next = cards.querySelector(".deck");
  if (!swipe && !reducedMotion.matches) {
    deck.classList.add(action, "outgoing");
    if (sending || liveBoard) deck.querySelector(".parcel").prepend(courier);
    cards.append(deck);
    if (launchTop !== null)
      deck.style.setProperty("--carry-start", (launchTop - deck.getBoundingClientRect().top) + "px");
    if (next) next.inert = true;
    const target = deck.querySelector(sending ? ".parcel" : "article");
    await Promise.allSettled(target.getAnimations().map((a) => a.finished));
    const finishedHere = deck.isConnected && currentPage === "todo";
    deck.remove();
    if (next?.isConnected) {
      if (sending || liveBoard) next.querySelector(".parcel").prepend(courier);
      next.inert = false;
    }
    if (finishedHere) window.takaTodoFlight?.afterCard(sending);
  }
  if (currentPage !== "todo") return;
  if (keyboard && document.activeElement === document.body) {
    const nextFocus = cards.querySelector(".cardtitle, .paused button, .empty a, .todo-empty-card a")
      ?? $("#page-todo[data-todo-compact] #todo-compact-actions a");
    nextFocus?.focus({ preventScroll: true });
  }
  const ownerDone = sending && Boolean(deck.querySelector(".card-owner-todo"));
  $("#deck-status").textContent =
    (ownerDone ? "完了にしました。" : sending ? "送信しました。" : "スキップしました。") +
    ($("#cards h1, #cards strong")?.textContent || (ownerDone ? "対応待ちはありません。" : "返信待ちはありません。"));
}

// Soft keyboards typically shrink only the visual viewport, but WebViews
// can resize the layout viewport too. Keep the normal height per width.
function watchTodoKeyboard() {
  const viewport = window.visualViewport;
  const touch = matchMedia("(any-pointer: coarse)");
  const todo = $("#page-todo");
  const heights = new Map();
  let open = false;
  let editor = null;
  let beforeFocus = 0;
  let resizeFrame = 0;
  const isReply = (field) =>
    !todo.hidden && field instanceof HTMLTextAreaElement && todo.contains(field) &&
    field.matches(".deck form.reply textarea:not(:read-only)");
  const rememberFocus = (field) => {
    if (editor === field) return;
    editor = field;
    beforeFocus = window.scrollY;
  };
  function fitReply(field) {
    if (!open || field !== document.activeElement || !isReply(field)) return;
    const send = field.form?.querySelector('button[type="submit"]');
    if (!send) return;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + (viewport?.height ?? document.documentElement.clientHeight);
    const margin = 8;
    const overlap = send.getBoundingClientRect().bottom + margin - bottom;
    // Move by the missing pixels only. Do not sacrifice the input or undo
    // scrolling the person had already done before entering the field.
    const shift = overlap > 0
      ? Math.min(overlap, Math.max(0, field.getBoundingClientRect().top - top - margin))
      : -Math.min(-overlap, Math.max(0, window.scrollY - beforeFocus));
    if (Math.abs(shift) >= 1) window.scrollBy({ top: shift, behavior: "instant" });
  }
  const update = (event) => {
    const { clientWidth: width, clientHeight: layoutHeight } =
      document.documentElement;
    const height = viewport?.height ?? layoutHeight;
    const atNormalScale = Math.abs((viewport?.scale ?? 1) - 1) < 0.02;
    if (!touch.matches || !phone.matches || !atNormalScale) {
      open = false;
      document.body.classList.remove("todo-keyboard-open");
      return;
    }

    const field = document.activeElement;
    const editing = isReply(field);
    if (editing) rememberFocus(field);
    else editor = null;
    const normal = Math.max(heights.get(width) ?? 0, layoutHeight);
    if (normal > (heights.get(width) ?? 0)) heights.set(width, normal);
    // Address-bar motion is much smaller than a docked software keyboard.
    const minimumDrop = Math.max(120, Math.min(180, normal * 0.22));
    const wasOpen = open;
    open = !todo.hidden && (editing || open) && normal - height >= minimumDrop;
    document.body.classList.toggle("todo-keyboard-open", open);
    if (wasOpen && !open && editing) beforeFocus = window.scrollY;
    if (open && editing && (!wasOpen || event?.type === "resize")) {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => fitReply(field));
    }
  };
  document.addEventListener("pointerdown", ({ target }) => {
    if (!open && isReply(target)) {
      editor = target;
      beforeFocus = window.scrollY;
    }
  });
  viewport?.addEventListener("resize", update);
  window.addEventListener("resize", update);
  window.addEventListener("hashchange", update);
  document.addEventListener("focusin", update);
  document.addEventListener("focusout", () => queueMicrotask(update));
  update();
}
