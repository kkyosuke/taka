// One upward stroke, distinct from changing tabs and pulling to refresh.
function todoSwipeState(dx, up) {
  if (Math.abs(dx) < 8 && Math.abs(up) < 8) return "idle";
  if (up <= Math.abs(dx) * 1.5) return "cancel";
  return up >= 80 ? "armed" : "lifting";
}

// Use the same text node for the visible action and its accessible name.
function todoSendLabel(action, state) {
  if (action === "完了") {
    if (state === "armed") return "↑ 離して完了";
    if (state === "lifting") return "↑ 上にスワイプ";
    if (state === "sending") return "完了中…";
    return "完了にする";
  }
  if (state === "armed") return "↑ 離して" + (action || "送信");
  if (state === "lifting") return "↑ 上にスワイプ";
  if (state === "sending") return "送信中…";
  return action ? action + "する" : "送信";
}

function setSendSwipe(card, state) {
  if (state) card.dataset.sendSwipe = state;
  else delete card.dataset.sendSwipe;
  const label = card.querySelector("[data-send-label]");
  if (label) label.textContent = todoSendLabel(label.dataset.action, state);
}

function clearSendSwipe(card) {
  setSendSwipe(card);
  card.style.removeProperty("--reply-lift");
}

function installTodoSendSwipe() {
  const cards = document.getElementById("cards");
  let swipe, composing;
  const decision = form => form.elements.namedItem("reviewDecision")?.value;
  const atEnd = element => element.scrollTop + element.clientHeight >= element.scrollHeight - 1;
  function eligible(card, button, proposal) {
    if (!phone.matches || document.hidden || button.disabled || !card.contains(button) ||
        !card.isConnected || card.closest("[inert], .outgoing") || composing?.isConnected ||
        (window.visualViewport?.scale ?? 1) > 1.02 || getSelection()?.isCollapsed === false ||
        document.documentElement.hasAttribute("data-tab-swipe")) return false;
    // A stroke that scrolls a longer card never also submits it.
    if (proposal) return card.open && button.hasAttribute("data-swipe-create") &&
      atEnd(card) && atEnd(card.querySelector(".hayate-proposal-body"));
    return currentPage === "todo" && !detailIsOpen() && !document.querySelector("dialog[open]") &&
      cards.contains(button) && !button.form.querySelector(".voice-active") &&
      !card.querySelector('.todo-question-toggle[aria-expanded="true"]') && atEnd(document.scrollingElement);
  }
  function reset() {
    if (!swipe) return;
    clearSendSwipe(swipe.card);
    swipe = null;
    document.removeEventListener("touchmove", move, true);
  }
  function move(event) {
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch.identifier !== swipe.id ||
        !event.cancelable || !swipe.card.isConnected) return reset();
    const up = swipe.y - touch.clientY;
    const state = todoSwipeState(touch.clientX - swipe.x, up);
    if (state === "cancel" || (state === "idle" && swipe.card.dataset.sendSwipe)) return reset();
    if (state === "idle") return;
    event.preventDefault();
    if (swipe.card.dataset.sendSwipe !== state) setSendSwipe(swipe.card, state);
    if (!reducedMotion.matches) {
      const lift = swipe.proposal ? Math.min(50, up * .4, swipe.room) :
        Math.min(up, 80) + Math.min(70, Math.max(0, up - 80) * .6);
      swipe.card.style.setProperty("--reply-lift", -lift + "px");
    }
  }
  cards.addEventListener("compositionstart", event => { composing = event.target; reset(); });
  cards.addEventListener("compositionend", () => { composing = null; });
  document.addEventListener("touchstart", event => {
    reset();
    if (event.touches.length !== 1 || !(event.target instanceof Element)) return;
    const card = event.target.closest(".hayate-task-confirm[open], #cards .deck");
    if (!card || event.target.closest("a, button, textarea, input, select, label, details, [contenteditable], .jiku-fence, .reply-options")) return;
    const proposal = card.matches(".hayate-task-confirm");
    const button = card.querySelector(proposal ? "[data-swipe-create]" : '.reply button[type="submit"]');
    if (!button || !eligible(card, button, proposal)) return;
    const {clientX:x, clientY:y, identifier:id} = event.touches[0];
    const rect = card.getBoundingClientRect();
    // Native dialogs also receive touches aimed at their backdrop.
    if (proposal && (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom)) return;
    swipe = {card, button, proposal, x, y, id, room:Math.max(0, rect.top - 8)};
    if (!proposal) {
      swipe.text = button.form.querySelector("textarea").value;
      swipe.choice = decision(button.form);
    }
    document.addEventListener("touchmove", move, {capture:true, passive:false});
  }, {capture:true, passive:true});
  document.addEventListener("touchend", event => {
    if (!swipe) return;
    const {card, button, proposal, x, y, id, text, choice} = swipe;
    const touch = event.changedTouches[0];
    if (card.dataset.sendSwipe !== "armed" || event.touches.length || touch?.identifier !== id ||
        todoSwipeState(touch.clientX - x, y - touch.clientY) !== "armed" || !eligible(card, button, proposal)) return reset();
    if (proposal) {
      reset();
      button.click();
      return;
    }
    const form = button.form;
    if (form.querySelector("textarea").value !== text || decision(form) !== choice) return reset();
    // Retain the release position until the server accepts the reply.
    swipe = null;
    document.removeEventListener("touchmove", move, true);
    setSendSwipe(card, "sending");
    form.requestSubmit(button);
    if (!button.disabled) clearSendSwipe(card);
  }, {capture:true, passive:true});
  document.addEventListener("touchcancel", reset, {capture:true, passive:true});
  document.addEventListener("visibilitychange", reset);
  window.addEventListener("hashchange", reset);
  window.addEventListener("resize", reset);
}
