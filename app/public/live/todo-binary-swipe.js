// Horizontal left/right swipe decision for mobile binary Todo cards
// (review, permission, 2-option choice, or an actionable proposal).
(() => {
  const BINARY_SWIPE_THRESHOLD = 84;
  const MAX_COMPACT_LABEL = 14;

  function compactLabel(text) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (clean.length <= MAX_COMPACT_LABEL) return clean;
    return clean.slice(0, MAX_COMPACT_LABEL) + "…";
  }

  function binarySwipeSpec(questionType, replyOptions, ownerTodo = false, paused = false) {
    if (ownerTodo || paused) return null;
    if (questionType === "review") {
      return {
        mode: "review",
        left: { kind: "decision", value: "request_changes", label: "修正依頼", tone: "warn" },
        right: { kind: "decision", value: "approve", approval: true, label: "承認", tone: "positive" },
      };
    }
    if (questionType === "permission") {
      return {
        mode: "permission",
        left: { kind: "decision", value: "deny", label: "拒否", tone: "danger" },
        right: { kind: "decision", value: "allow", label: "許可", tone: "positive" },
      };
    }
    if (questionType === "choice" && Array.isArray(replyOptions) && replyOptions.length === 2) {
      const rightText = String(replyOptions[0] || "").trim();
      const leftText = String(replyOptions[1] || "").trim();
      if (!rightText || !leftText) return null;
      return {
        mode: "choice",
        left: { kind: "option", value: replyOptions[1], label: compactLabel(leftText), tone: "alt" },
        right: { kind: "option", value: replyOptions[0], label: compactLabel(rightText), tone: "positive" },
      };
    }
    return null;
  }

  function classifyBinarySwipe(dx, dy) {
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    if (absX < 10 && absY < 10) return { state: "idle", side: null, progress: 0 };
    if (absX <= absY * 1.25) return { state: "cancel", side: null, progress: 0 };
    const side = dx > 0 ? "right" : "left";
    const progress = Math.min(1, absX / BINARY_SWIPE_THRESHOLD);
    const state = absX >= BINARY_SWIPE_THRESHOLD ? "armed" : "dragging";
    return { state, side, progress };
  }

  const cardSpecs = new WeakMap();
  const previews = new WeakMap();
  const flights = new WeakMap();

  function dragTransform(dx) {
    return `translate3d(${dx}px,0,0) rotate(${9 * Math.tanh(dx / 190)}deg)`;
  }

  // Continue the drag at its release speed. Even a very long pull must never
  // turn around to reach the exit point.
  function exitMotion(dx, velocity, width) {
    const side = Math.sign(dx);
    const speed = Math.max(0, Math.min(3, velocity * side));
    const distance = Math.max(80, width * 1.2 - Math.abs(dx));
    const duration = Math.round(Math.min(320, Math.max(160, distance / (1.05 + .48 * speed))));
    const slope = Math.min(.85, .28 * speed * duration / distance);
    return {
      from: dragTransform(dx),
      to: `translate3d(${dx + distance * side}px,-26px,0) rotate(${side * 17}deg)`,
      duration,
      easing: `cubic-bezier(.28,${slope},.64,1)`,
    };
  }

  function clearDrag(deck, card) {
    delete deck.dataset.binarySwipeState;
    delete deck.dataset.binarySwipeSide;
    card.style.removeProperty("transform");
    const stamp = card.querySelector(".todo-swipe-stamp");
    stamp.style.removeProperty("--binary-swipe-progress");
    stamp.textContent = "";
  }

  function flyOut(deck, card, release) {
    const cards = deck.parentElement;
    const side = deck.dataset.binaryPending;
    const scroll = window.scrollY;
    const hawk = deck.querySelector(".hawk");
    const motion = exitMotion(release.dx, release.velocity, innerWidth);
    const next = previews.get(deck);
    deck.style.setProperty("--card-top", (deck.offsetTop - scroll) + "px");
    deck.classList.add("outgoing");
    // Keep the original form and draft alive for both Undo and the real submit.
    if (next) {
      next();
      cards.firstElementChild.inert = true;
    } else {
      const wait = document.createElement("div");
      wait.className = "todo-swipe-wait";
      wait.dataset.side = side;
      wait.innerHTML = `<img src="${window.takaCompanion.current.front}" alt="" width="54" height="54">`;
      cards.replaceChildren(wait);
    }
    cards.append(deck);
    window.scrollTo({ top: 0, behavior: "instant" });
    const animation = reducedMotion.matches ? null : card.animate([
      { transform: motion.from }, { transform: motion.to },
    ], { duration: motion.duration, easing: motion.easing, fill: "both" });
    const flight = {
      finished: Promise.resolve(animation?.finished).then(() => {
        if (!deck.isConnected || !deck.dataset.binaryPending) return;
        deck.hidden = true;
        if (next) window.takaTodoFlight?.afterCard(true, side);
        else window.takaTodoFlight?.update();
      }, () => {}),
      restore() {
        if (!deck.isConnected) return;
        const from = deck.hidden ? motion.to : getComputedStyle(card).transform;
        window.takaTodoFlight?.takeOver();
        animation?.cancel();
        flights.delete(deck);
        flight.status?.remove();
        delete deck.dataset.binaryPending;
        deck.classList.remove("outgoing");
        deck.style.removeProperty("--card-top");
        deck.hidden = card.inert = false;
        clearDrag(deck, card);
        cards.replaceChildren(deck);
        if (hawk) deck.querySelector(".parcel").prepend(hawk);
        if (next) bindTodoQuestions(cards);
        if (!document.getElementById("page-todo").hidden) {
          window.scrollTo({ top: scroll, behavior: "instant" });
          if (!reducedMotion.matches) card.animate([
            { transform: from }, { transform: "none" },
          ], { duration: 290, easing: "cubic-bezier(.16,.82,.26,1.04)" });
        }
        window.takaTodoFlight?.update();
      },
    };
    flights.set(deck, flight);
    return flight;
  }

  function saving(deck) {
    const flight = flights.get(deck);
    if (!flight) return;
    flight.saving = true;
    const status = document.createElement("div");
    status.className = "todo-swipe-saving";
    status.setAttribute("role", "status");
    status.textContent = "送信中…";
    document.getElementById("position").append(status);
    flight.status = status;
    return flight;
  }

  function bindDeck(deck, spec) {
    deck.dataset.binarySwipe = spec.mode;
    cardSpecs.set(deck, spec);
    const stamp = document.createElement("div");
    stamp.className = "todo-swipe-stamp";
    stamp.setAttribute("aria-hidden", "true");
    deck.querySelector("article.card").prepend(stamp);
  }

  function bindProposal(deck, action) {
    bindDeck(deck, {
      mode: "proposal",
      left: { value: "reject", label: "却下", tone: "danger" },
      right: { value: "approve", approval: true, label: action, tone: "positive" },
    });
  }

  function bindTodoBinarySwipe(cards, visible, previewNext) {
    if (!cards || typeof phone === "undefined" || !phone.matches) return;
    const articles = cards.querySelectorAll("article.card");
    articles.forEach((article, index) => {
      const row = visible[index];
      const deck = article.closest(".deck");
      if (!deck) return;
      if (previewNext) previews.set(deck, previewNext);
      article.querySelector(".todo-binary-cue")?.remove();
      article.querySelector(".todo-swipe-stamp")?.remove();
      delete deck.dataset.binarySwipe;
      const spec = row
        ? binarySwipeSpec(row.raw?.questionType, row.raw?.replyOptions, row.ownerTodo, row.raw?.paused)
        : null;
      if (spec) bindDeck(deck, spec);
    });
  }

  function installTodoBinarySwipe() {
    if (typeof document === "undefined") return;
    const cards = document.getElementById("cards");
    if (!cards) return;
    let drag = null;

    function reset() {
      if (!drag) return;
      const { deck, card, frame } = drag;
      if (frame) cancelAnimationFrame(frame);
      drag = null;
      if (!deck.dataset.binaryPending) clearDrag(deck, card);
    }

    function deferChoice(deck, side, choice, commit, undo, release) {
      if (!window.takaUndo) return commit();
      const card = deck.querySelector("article.card") || deck;
      card.inert = true;
      deck.dataset.binaryPending = side;
      const flight = release && flyOut(deck, card, release);
      const finish = (callback) => {
        card.inert = false;
        try {
          if (deck.isConnected) callback?.();
        } finally {
          // Restore on undo and if form validation prevented submission.
          if (!flight) delete deck.dataset.binaryPending;
          else if (!flight.saving) flight.restore();
        }
      };
      window.takaUndo.show({
        message: `「${choice.label}」で送信します…`,
        approval: choice.approval,
        duration: 3000,
        onUndo: () => finish(undo),
        onCommit: () => finish(commit),
      });
    }

    function applyChoice(deck, spec, side, release) {
      const choice = spec[side];
      if (spec.mode === "proposal") {
        const button = deck.querySelector(`[data-vote="${choice.value}"]`);
        if (!button || button.disabled || button.closest("[inert]")) return;
        return deferChoice(deck, side, choice, () => button.click(), null, release);
      }
      const form = deck.querySelector("form.reply");
      const field = form?.querySelector("textarea");
      const submitBtn = form?.querySelector('button[type="submit"]');
      if (!form || !field || !submitBtn || form.closest("[inert]")) return;

      const prevText = field.value;
      const prevRadio = form.querySelector('input[name="reviewDecision"]:checked')?.value ?? "";

      if (choice.kind === "decision") {
        const radio = form.querySelector(`input[name="reviewDecision"][value="${choice.value}"]`);
        if (!radio) return;
        radio.checked = true;
        radio.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        field.value = choice.value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }

      deferChoice(deck, side, choice, () => {
        if (form.isConnected && !submitBtn.disabled) form.requestSubmit(submitBtn);
      }, () => {
        if (choice.kind === "decision") {
          for (const r of form.querySelectorAll('input[name="reviewDecision"]')) {
            r.checked = r.value === prevRadio;
          }
          const restored = form.querySelector(`input[name="reviewDecision"][value="${prevRadio}"]`);
          if (restored) {
            restored.dispatchEvent(new Event("change", { bubbles: true }));
          } else {
            const sendLabel = form.querySelector("[data-send-label]");
            if (sendLabel) {
              sendLabel.dataset.action = "";
              sendLabel.textContent = "送信";
            }
            (form.querySelector(".review-decision") || form).dispatchEvent(
              new CustomEvent("taka-clear-review-decision", { bubbles: true }),
            );
            field.dispatchEvent(new Event("input", { bubbles: true }));
          }
        } else {
          field.value = prevText;
          field.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }, release);
    }

    document.addEventListener("pointerdown", event => {
      if (drag && event.pointerId !== drag.id) reset();
    }, true);

    cards.addEventListener("pointerdown", (event) => {
      reset();
      if (typeof phone === "undefined" || !phone.matches) return;
      if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
      if (document.hidden || document.querySelector("dialog[open], #cards .voice-active") ||
          document.documentElement.hasAttribute("data-tab-swipe") ||
          (window.visualViewport?.scale ?? 1) > 1.02 || getSelection()?.isCollapsed === false) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("a, button, textarea, input, select, label, details, [contenteditable], .jiku-fence, .reply-options")) return;
      const deck = target.closest("#cards .deck[data-binary-swipe]");
      if (!deck || deck.closest("[inert], .outgoing") || deck.dataset.sendSwipe || deck.dataset.binaryPending) return;
      const spec = cardSpecs.get(deck);
      if (!spec) return;
      const card = target.closest("article.card");
      if (!card || card.querySelector("textarea:read-only")) return;
      drag = {
        id: event.pointerId,
        deck,
        card,
        stamp: card.querySelector(".todo-swipe-stamp"),
        spec,
        x: event.clientX,
        y: event.clientY,
        dx: 0,
        time: event.timeStamp,
        velocity: 0,
        armedSide: null,
        frame: 0,
      };
    });

    // Coalesce pointer samples into one paint. Keep the card under the finger
    // and ease only its tilt, so long drags never hit a hard stop.
    function paint() {
      const { card, deck, dx, stamp, result } = drag;
      drag.frame = 0;
      if (deck.dataset.binarySwipeState !== result.state)
        deck.dataset.binarySwipeState = result.state;
      if (!result.side) {
        delete deck.dataset.binarySwipeSide;
        stamp.textContent = "";
      } else if (deck.dataset.binarySwipeSide !== result.side) {
        deck.dataset.binarySwipeSide = result.side;
        const choice = drag.spec[result.side];
        stamp.textContent = choice.label;
        stamp.dataset.tone = choice.tone;
      }
      if (!reducedMotion.matches) card.style.transform = dragTransform(dx);
      stamp.style.setProperty("--binary-swipe-progress", result.progress);
    }

    document.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      if (!drag.deck.isConnected || drag.deck.dataset.sendSwipe || drag.deck.dataset.binaryPending) return reset();
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      const result = classifyBinarySwipe(dx, dy);
      if (result.state === "cancel") return reset();
      if (result.state === "idle" && !drag.result) return;
      const elapsed = Math.max(1, event.timeStamp - drag.time);
      drag.velocity = .35 * drag.velocity + .65 * (dx - drag.dx) / elapsed;
      drag.time = event.timeStamp;
      drag.dx = dx;
      drag.result = result;
      if (!drag.frame) drag.frame = requestAnimationFrame(paint);
      if (result.state === "armed" && drag.armedSide !== result.side) {
        drag.armedSide = result.side;
        window.takaPulse?.("hold");
      } else if (result.state !== "armed") {
        drag.armedSide = null;
      }
    });

    document.addEventListener("pointerup", (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const { deck, spec, x, y } = drag;
      const dx = event.clientX - x;
      const result = classifyBinarySwipe(dx, event.clientY - y);
      if (result.state === "armed" && result.side && deck.isConnected &&
          !deck.inert && !deck.dataset.sendSwipe && !deck.dataset.binaryPending &&
          !document.querySelector("dialog[open]") && getSelection()?.isCollapsed !== false) {
        window.takaPulse?.("sent");
        const velocity = drag.velocity * Math.max(0, 1 - (event.timeStamp - drag.time) / 100);
        applyChoice(deck, spec, result.side, { dx, velocity });
      }
      reset();
    });

    document.addEventListener("pointercancel", reset);
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("hashchange", reset);
    window.addEventListener("resize", reset);
  }

  const api = {
    BINARY_SWIPE_THRESHOLD,
    compactLabel,
    binarySwipeSpec,
    classifyBinarySwipe,
    exitMotion,
    saving,
    bind: bindTodoBinarySwipe,
    bindProposal,
    install: installTodoBinarySwipe,
  };
  if (typeof window !== "undefined") {
    window.takaTodoBinarySwipe = api;
    installTodoBinarySwipe();
  }
})();
