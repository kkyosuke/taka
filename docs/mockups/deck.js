// W04 on phones. Keep the active task and each draft when changing views.
const phone = matchMedia("(max-width: 800px)");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let currentId, pausedId;

function renderDeck(waiting) {
  const cards = $("#cards");
  const index = Math.max(
    0,
    waiting.findIndex((r) => r.id === currentId),
  );
  const task = waiting[index];
  currentId = task.id;
  if (waiting.length === 1 && pausedId === task.id) {
    cards.innerHTML = `<div class="paused card"><img width="86" src="../../assets/brand/mascot.svg" alt=""><strong>最後の1件をスキップしました</strong><p>返信待ちに残っています。</p><button>もう一度表示</button></div>`;
    cards.querySelector("button").onclick = () => {
      pausedId = null;
      renderTodo();
    };
    return;
  }
  const dots = waiting
    .map((r, i) => `<i class="${i === index ? "selected" : ""}"></i>`)
    .join("");
  cards.innerHTML = `
  <div class="deck ${waiting.length > 1 ? "stacked" : ""}">
   <svg class="sky" viewBox="0 0 350 100" aria-hidden="true">
    <path fill="#e3edff" d="M13 65a12 12 0 0 1 13-13 20 20 0 0 1 39 0 13 13 0 0 1 14 13z M275 46a9 9 0 0 1 9-8 16 16 0 0 1 31 0 9 9 0 0 1 12 8z"/>
    <path stroke="#c6dcff" stroke-width="3" d="M48 74h21m9 0h6m183-18h7m8 0h19"/>
    <path fill="#ffbf00" d="M103 20q1 9 8 10-7 1-8 10-1-9-8-10 7-1 8-10M248 62q1 10 9 11-8 1-9 11-1-10-9-11 8-1 9-11"/>
    <circle fill="#92baff" cx="110" cy="83" r="3"/><circle fill="#92baff" cx="232" cy="23" r="2.5"/>
   </svg>
   <div class="parcel">
    <article class="card">
      <a href="${link(task, "todo")}" class="cardtitle"><strong>${task.title}</strong><span>詳細 ${arrow}</span></a>
      <div class="author">${avatar(task.a)}${names[task.a]}<time>${task.time}</time></div>
      <p class="question">${task.text}</p>
      <form class="reply" data-task="${task.id}">
       <textarea required rows="3" aria-label="${task.title}への返信" placeholder="${names[task.a]} に返信を入力…"></textarea>
       <button class="skip" type="button">${icon("M5 5l10 7-10 7zM19 5v14")}スキップ</button>
       <button type="submit" disabled>${icon("M21 3 3 10l8 3 3 8zM11 13 21 3")}送信</button>
      </form>
    </article>
   </div>
   <div class="position" aria-label="${waiting.length}件中${index + 1}件目">${waiting.length > 1 ? dots : ""}</div>
  </div>`;
  cards.querySelector(".parcel").prepend($("#courier").content.cloneNode(true));
  cards.querySelector(".skip").onclick = () => {
    if (waiting.length === 1) pausedId = task.id;
    else currentId = waiting[(index + 1) % waiting.length].id;
    advanceCard(cards.querySelector(".deck"), "skip-card");
  };
}

async function advanceCard(deck, action) {
  if (deck.inert) return;
  deck.inert = true;
  deck.classList.remove("arrived", "skipped");
  const sending = action === "deliver";
  // Return the grip point to view when the soft keyboard has scrolled the page.
  window.scrollTo(0, 0);
  if (!reducedMotion.matches) {
    deck.classList.add(action);
    const target = deck.querySelector(sending ? ".parcel" : "article");
    await Promise.allSettled(target.getAnimations().map((a) => a.finished));
  }
  // A tab change can replace the deck while the outgoing card is in flight.
  if (sending) {
    renderBoard();
    renderPlans();
  }
  if (!deck.isConnected) return;
  renderTodo();
  const next = $("#cards .deck");
  if (next && currentPage === "todo") {
    next.classList.add(sending ? "arrived" : "skipped");
    next.querySelector(".cardtitle").focus({ preventScroll: true });
  }
  $("#deck-status").textContent =
    (sending ? "送信しました。" : "スキップしました。") +
    ($("#cards strong")?.textContent || "返信待ちはありません。");
}
