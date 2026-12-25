// Horizontal left/right swipe decision for mobile binary Todo cards
// (review: request_changes/approve, permission: deny/allow, 2-option choice).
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
        right: { kind: "decision", value: "approve", label: "承認", tone: "positive" },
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

  function bindTodoBinarySwipe(cards, visible) {
    if (!cards || typeof phone === "undefined" || !phone.matches) return;
    const articles = cards.querySelectorAll("article.card");
    articles.forEach((article, index) => {
      const row = visible[index];
      const deck = article.closest(".deck");
      if (!deck) return;
      article.querySelector(".todo-binary-cue")?.remove();
      article.querySelector(".todo-swipe-stamp")?.remove();
      delete deck.dataset.binarySwipe;
      const spec = row
        ? binarySwipeSpec(row.raw?.questionType, row.raw?.replyOptions, row.ownerTodo, row.raw?.paused)
        : null;
      if (!spec) return;
      deck.dataset.binarySwipe = spec.mode;
      cardSpecs.set(deck, spec);

      const stamp = document.createElement("div");
      stamp.className = "todo-swipe-stamp";
      stamp.setAttribute("aria-hidden", "true");
      article.prepend(stamp);

      const cue = document.createElement("div");
      cue.className = "todo-binary-cue";
      cue.setAttribute("aria-hidden", "true");
      const leftCue = document.createElement("span");
      leftCue.className = `todo-binary-cue__side todo-binary-cue__left is-${spec.left.tone}`;
      leftCue.textContent = "← " + spec.left.label;
      const midCue = document.createElement("span");
      midCue.className = "todo-binary-cue__mid";
      midCue.textContent = "スワイプで判断";
      const rightCue = document.createElement("span");
      rightCue.className = `todo-binary-cue__side todo-binary-cue__right is-${spec.right.tone}`;
      rightCue.textContent = spec.right.label + " →";
      cue.append(leftCue, midCue, rightCue);

      const form = article.querySelector("form.reply");
      if (form) form.before(cue);
      else article.append(cue);
    });
  }

  function installTodoBinarySwipe() {
    if (typeof document === "undefined") return;
    const cards = document.getElementById("cards");
    if (!cards) return;
    let drag = null;

    function clearVisual(deck) {
      if (!deck) return;
      delete deck.dataset.binarySwipeState;
      delete deck.dataset.binarySwipeSide;
      deck.style.removeProperty("--binary-swipe-x");
      deck.style.removeProperty("--binary-swipe-rot");
      deck.style.removeProperty("--binary-swipe-progress");
      const stamp = deck.querySelector(".todo-swipe-stamp");
      if (stamp) {
        stamp.textContent = "";
        delete stamp.dataset.tone;
      }
    }

    function reset() {
      if (!drag) return;
      clearVisual(drag.deck);
      drag = null;
    }

    function applyChoice(deck, spec, side) {
      const choice = spec[side];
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

      const doSubmit = () => {
        if (!form.isConnected) return;
        form.inert = false;
        delete deck.dataset.binaryPending;
        if (!submitBtn.disabled) form.requestSubmit(submitBtn);
      };

      if (window.takaUndo) {
        form.inert = true;
        deck.dataset.binaryPending = side;
        window.takaUndo.show({
          message: `「${choice.label}」で送信します…`,
          duration: 3000,
          onUndo: () => {
            if (!form.isConnected) return;
            form.inert = false;
            delete deck.dataset.binaryPending;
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
                field.dispatchEvent(new Event("input", { bubbles: true }));
              }
            } else {
              field.value = prevText;
              field.dispatchEvent(new Event("input", { bubbles: true }));
            }
          },
          onCommit: doSubmit,
        });
      } else {
        doSubmit();
      }
    }

    cards.addEventListener("pointerdown", (event) => {
      reset();
      if (typeof phone === "undefined" || !phone.matches) return;
      if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
      if (document.hidden || document.querySelector("dialog[open]") || document.documentElement.hasAttribute("data-tab-swipe")) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("a, button, textarea, input, select, label, details, [contenteditable], .jiku-fence, .reply-options")) return;
      const deck = target.closest("#cards .deck[data-binary-swipe]");
      if (!deck || deck.closest("[inert], .outgoing") || deck.dataset.sendSwipe) return;
      const spec = cardSpecs.get(deck);
      if (!spec) return;
      drag = {
        id: event.pointerId,
        deck,
        spec,
        x: event.clientX,
        y: event.clientY,
        armedSide: null,
        state: "idle",
      };
    });

    document.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      if (!drag.deck.isConnected || drag.deck.dataset.sendSwipe) return reset();
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      const result = classifyBinarySwipe(dx, dy);
      if (result.state === "cancel") return reset();
      if (result.state === "idle") return;

      drag.state = result.state;
      drag.deck.dataset.binarySwipeState = result.state;
      drag.deck.dataset.binarySwipeSide = result.side;

      const reduced = typeof reducedMotion !== "undefined" && reducedMotion.matches;
      const clampedX = Math.max(-68, Math.min(68, dx * 0.65));
      drag.deck.style.setProperty("--binary-swipe-x", (reduced ? 0 : clampedX).toFixed(1) + "px");
      drag.deck.style.setProperty("--binary-swipe-rot", (reduced ? 0 : (clampedX / 68) * 5).toFixed(2) + "deg");
      drag.deck.style.setProperty("--binary-swipe-progress", result.progress.toFixed(3));

      const choice = drag.spec[result.side];
      const stamp = drag.deck.querySelector(".todo-swipe-stamp");
      if (stamp && choice) {
        stamp.textContent = choice.label;
        stamp.dataset.tone = choice.tone;
      }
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
      const result = classifyBinarySwipe(event.clientX - x, event.clientY - y);
      reset();
      if (result.state === "armed" && result.side) {
        window.takaPulse?.("sent");
        applyChoice(deck, spec, result.side);
      }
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
    bind: bindTodoBinarySwipe,
    install: installTodoBinarySwipe,
  };
  if (typeof window !== "undefined") {
    window.takaTodoBinarySwipe = api;
    installTodoBinarySwipe();
  }
})();
