// W04 on phones. Keep the active task and each draft when changing views.
const phone = matchMedia("(max-width: 800px)");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const courier = document.querySelector("#courier").content.firstElementChild;
let currentId, pausedId;

function renderDeck(waiting) {
  const cards = $("#cards");
  const index = Math.max(
    0,
    waiting.findIndex((r) => r.id === currentId),
  );
  const task = waiting[index];
  currentId = task.id;
  const questionId = task.raw?.latestEventId ?? task.id;
  if (waiting.length === 1 && pausedId === questionId) {
    cards.innerHTML = `<div class="paused card"><img width="86" src="../../assets/brand/mascot.svg" alt=""><strong>最後の1件をスキップしました</strong><p>返信待ちに残っています。</p><button>もう一度表示</button></div>`;
    cards.querySelector("button").onclick = () => {
      pausedId = null;
      renderTodo();
    };
    return;
  }
  $("#position").textContent = `${index + 1} / ${waiting.length}`;
  const plan = plans.find(({ runs }) => runs.includes(task));
  const reports = (task.reports || [])
    .slice(-2)
    .map(([at, text]) => `<li><time>${at}</time><span>${text}</span></li>`)
    .join("");
  cards.innerHTML = `
  <div class="deck">
   <div class="parcel">
    <article class="card">
      <a href="${link(task, "todo")}" class="cardtitle">
        <div class="ticket">TK-${task.shortId ?? task.id}${task.tag ?? ""}</div><span>詳細を見る ${arrow}</span>
      </a>
      <h1>${task.title}</h1>
      <div class="author">${avatar(task.a)}${names[task.a]}
        ${plan ? `<span class="due">${repeat}${plan.when}</span>` : ""}
      </div>
      <div class="context">
        ${taskProgress(task)}
        ${reports ? `<ol class="reports">${reports}</ol>` : ""}
      </div>
      <div class="question">
        <div class="ask-label">${icon("M20 15a3 3 0 0 1-3 3H9l-5 3v-5a3 3 0 0 1-1-2V6a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3zM9 9a2.5 2.5 0 1 1 4 2l-1.5 1M11.5 15h.01")}確認したいこと<time>${task.time}</time></div>
        <p>${task.text}</p>
      </div>
      <form class="reply" data-task="${task.id}">
       <textarea required rows="1" aria-label="${task.title}への返信" placeholder="${names[task.a]} に返信を入力…"></textarea>
       <button class="skip" type="button">${icon("M5 5l10 7-10 7zM19 5v14")}スキップ</button>
       <button type="submit" disabled>${icon("M21 3 3 10l8 3 3 8zM11 13 21 3")}送信</button>
      </form>
    </article>
   </div>
  </div>`;
  cards.querySelector(".parcel").prepend(courier);
  cards.querySelector(".skip").onclick = () => {
    if (waiting.length === 1) pausedId = questionId;
    else currentId = waiting[(index + 1) % waiting.length].id;
    advanceCard(cards.querySelector(".deck"), "skip-card");
  };
}

async function advanceCard(deck, action) {
  if (deck.inert) return;
  const keyboard = deck.querySelector("button:focus-visible");
  deck.inert = true;
  const sending = action === "deliver";
  const cards = $("#cards");
  window.scrollTo(0, 0);
  // Keep the new card in place underneath the one being carried away.
  if (sending) {
    // Match the talons' position when the user pressed Send.
    deck.style.setProperty("--pickup", getComputedStyle(courier).translate);
    renderBoard();
    renderPlans();
  }
  renderTodo();
  const next = cards.querySelector(".deck");
  if (!reducedMotion.matches) {
    deck.classList.add(action, "outgoing");
    if (sending) deck.querySelector(".parcel").prepend(courier);
    cards.append(deck);
    if (next) next.inert = true;
    const target = deck.querySelector(sending ? ".parcel" : "article");
    await Promise.allSettled(target.getAnimations().map((a) => a.finished));
    deck.remove();
    if (next?.isConnected) {
      if (sending) next.querySelector(".parcel").prepend(courier);
      next.inert = false;
    }
  }
  if (currentPage !== "todo") return;
  if (keyboard && document.activeElement === document.body) {
    cards
      .querySelector(".cardtitle, .paused button, .empty a")
      ?.focus({ preventScroll: true });
  }
  $("#deck-status").textContent =
    (sending ? "送信しました。" : "スキップしました。") +
    ($("#cards h1, #cards strong")?.textContent || "返信待ちはありません。");
}
