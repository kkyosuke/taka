// One upward stroke, distinct from changing tabs and pulling to refresh.
function todoSwipeState(dx, up) {
  if (Math.abs(dx) < 8 && Math.abs(up) < 8) return "idle";
  if (up <= Math.abs(dx) * 1.5) return "cancel";
  return up >= 80 ? "armed" : "lifting";
}

function installTodoSendSwipe() {
  const cards = document.getElementById("cards");
  let swipe, composing;
  const decision = form => form.elements.namedItem("reviewDecision")?.value;
  function eligible(button) {
    return phone.matches && currentPage === "todo" && !document.hidden &&
      !composing?.isConnected && !detailIsOpen() && !document.querySelector("dialog[open], html[data-tab-swipe]") &&
      (window.visualViewport?.scale ?? 1) <= 1.02 && getSelection()?.isCollapsed !== false &&
      cards.contains(button) && !button.disabled && !button.closest("[inert], .outgoing") &&
      !button.form.querySelector(".voice-active") &&
      // A stroke that scrolls a longer card never also sends its reply.
      window.scrollY + document.documentElement.clientHeight >= document.scrollingElement.scrollHeight - 1;
  }
  function reset() {
    if (!swipe) return;
    delete swipe.deck.dataset.sendSwipe;
    swipe.deck.style.removeProperty("--reply-lift");
    swipe = null;
    document.removeEventListener("touchmove", move, true);
  }
  function move(event) {
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch.identifier !== swipe.id ||
        !event.cancelable || !swipe.deck.isConnected) return reset();
    const up = swipe.y - touch.clientY;
    const state = todoSwipeState(touch.clientX - swipe.x, up);
    if (state === "cancel" || (state === "idle" && swipe.deck.dataset.sendSwipe)) return reset();
    if (state === "idle") return;
    event.preventDefault();
    swipe.deck.dataset.sendSwipe = state;
    if (!reducedMotion.matches)
      swipe.deck.style.setProperty("--reply-lift", -Math.min(10, up * .12) + "px");
  }
  cards.addEventListener("compositionstart", event => { composing = event.target; reset(); });
  cards.addEventListener("compositionend", () => { composing = null; });
  document.addEventListener("touchstart", event => {
    reset();
    if (event.touches.length !== 1 || !(event.target instanceof Element)) return;
    const deck = event.target.closest("#cards .deck");
    if (!deck || event.target.closest("a, button, textarea, input, select, label, details, [contenteditable], .jiku-fence, .reply-options") ||
        deck.querySelector('.todo-question-toggle[aria-expanded="true"]')) return;
    const button = deck.querySelector('.reply button[type="submit"]');
    if (!button || !eligible(button)) return;
    const {clientX:x, clientY:y, identifier:id} = event.touches[0];
    swipe = {deck, button, x, y, id, text:button.form.querySelector("textarea").value, choice:decision(button.form)};
    document.addEventListener("touchmove", move, {capture:true, passive:false});
  }, {capture:true, passive:true});
  document.addEventListener("touchend", event => {
    if (!swipe) return;
    const {deck, button, x, y, id, text, choice} = swipe;
    const armed = deck.dataset.sendSwipe === "armed";
    reset();
    const touch = event.changedTouches[0];
    if (!armed || event.touches.length || touch?.identifier !== id ||
        todoSwipeState(touch.clientX - x, y - touch.clientY) !== "armed" || !eligible(button)) return;
    const form = button.form;
    if (form.querySelector("textarea").value === text && decision(form) === choice)
      form.requestSubmit(button);
  }, {capture:true, passive:true});
  document.addEventListener("touchcancel", reset, {capture:true, passive:true});
  document.addEventListener("visibilitychange", reset);
  window.addEventListener("hashchange", reset);
  window.addEventListener("resize", reset);
}
