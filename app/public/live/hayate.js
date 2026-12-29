const ORB_VOICE_HOLD_MS = 420;
const ORB_VOICE_DRIFT_PX = 28;

function shouldArmOrbVoiceHold(holdPointer) {
  if (!holdPointer || typeof holdPointer !== "object") return false;
  if (!holdPointer.isPrimary) return false;
  if (holdPointer.pointerType === "mouse" && holdPointer.button !== 0) return false;
  return Number.isFinite(holdPointer.x) && Number.isFinite(holdPointer.y);
}

function classifyOrbVoiceHoldMove(dx, dy) {
  return Math.hypot(dx, dy) > ORB_VOICE_DRIFT_PX ? "cancel" : "charging";
}

function canStartOrbVoiceHold(orbHoldAction, hasLive, hasSpeechRecognition) {
  if (orbHoldAction === "live") return Boolean(hasLive);
  return Boolean(hasSpeechRecognition);
}

function shouldCancelOrbVoiceHoldOnPointerCancel(holdPointer, hasActiveTouch) {
  if (holdPointer?.pointerType === "touch" && hasActiveTouch) return false;
  return true;
}

if (typeof window !== "undefined") {
  window.takaOrbVoiceHold = {
    ORB_VOICE_HOLD_MS,
    ORB_VOICE_DRIFT_PX,
    shouldArmOrbVoiceHold,
    classifyOrbVoiceHoldMove,
    canStartOrbVoiceHold,
    shouldCancelOrbVoiceHoldOnPointerCancel,
  };
}

function hayateFlickReady(dx, dy, selected) {
  return (selected ? -dx : dx) >= 84 && Math.abs(dx) > Math.abs(dy) * 1.25;
}

function bindHayateFlick(dialog, toggle) {
  const mobile = matchMedia("(max-width: 800px)");
  let drag, suppress = false;
  function reset() {
    if (drag) delete drag.card.dataset.flick;
    drag = null;
  }
  dialog.addEventListener("pointerdown", event => {
    reset();
    if (!event.isPrimary) { suppress = true; return; }
    suppress = false;
    const card = event.target.closest("a.hayate-result");
    if (!card || !card.nextElementSibling?.matches(".hayate-pick") || !mobile.matches ||
        event.pointerType !== "touch" || event.clientX < 28 || event.clientX > innerWidth - 28 ||
        !getSelection().isCollapsed) return;
    // Touch has implicit capture. Leave taps, selection and native scrolling alone.
    drag = { card, id:event.pointerId, x:event.clientX, y:event.clientY, selected:card.hasAttribute("aria-current") };
  }, true);
  function track(event) {
    if (!drag || drag.id !== event.pointerId) return;
    const { card, x, y, selected } = drag;
    const dx = event.clientX - x, dy = event.clientY - y;
    if (Math.hypot(dx, dy) < 10) { delete card.dataset.flick; return; }
    suppress = true;
    if (!mobile.matches || !getSelection().isCollapsed || Math.abs(dx) <= Math.abs(dy) * 1.25 ||
        selected !== card.hasAttribute("aria-current")) return reset();
    if (hayateFlickReady(dx, dy, selected)) {
      card.dataset.flick = selected ? "remove" : "add";
      return card;
    }
    delete card.dataset.flick;
  }
  dialog.addEventListener("pointermove", track);
  dialog.addEventListener("pointerup", event => {
    const card = track(event);
    reset();
    if (card && card.isConnected && !card.closest("[hidden],[inert]")) toggle(card);
  });
  for (const type of ["pointercancel", "lostpointercapture", "close", "contextmenu"]) {
    dialog.addEventListener(type, reset);
  }
  dialog.addEventListener("click", event => {
    if (suppress && event.detail && event.target.closest(".hayate-pick-row")) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}

function hayateLinks(items) {
  const now = Date.now();
  return items.map(t => {
    const startRef = t.status === "pending"
      ? Math.max(
          t.scheduledAt ? Date.parse(t.scheduledAt) : -Infinity,
          t.stepStartAt ? Date.parse(t.stepStartAt) : -Infinity,
          t.startAt ? Date.parse(t.startAt) : -Infinity,
        )
      : -Infinity;
    const timing = startRef > now
      ? formatTime(new Date(startRef).toISOString()) + " 開始予定"
      : formatTime(t.updatedAt) + " 更新";
    return `<div class="hayate-pick-row"><a class="hayate-result" href="${escapeHtml(link(t, "tasks"))}"
    data-task="${escapeHtml(t.id)}" data-number="${t.number}" data-status="${escapeHtml(t.status)}">
    <small>#${t.number} · ${escapeHtml(hayateTaskStatus(t))}</small>
    <strong>${escapeHtml(t.title)}</strong>${t.artifactCount ? `<em>成果物 ${t.artifactCount}件</em>` : ""}
    <small>${escapeHtml(t.agent || "担当未定")} · ${escapeHtml(timing)}</small>
    </a>
    <button type="button" class="hayate-pick" aria-label="タスク #${t.number} をチャットに追加" title="チャットに追加" aria-pressed="false">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path class="pick-add" d="M5 12h14M12 5v14"/>
        <path class="pick-check" d="m5 12 4 4 10-10"/>
      </svg>
    </button></div>`;
  }).join("");
}

// The orb path is reversible while the full-size pose is still on screen.
function animateHayate(dialog, orb, returning = false, originRect = null) {
  const bird = dialog.querySelector(".ask-bird");
  if (!bird || reducedMotion.matches || !phone.matches) return [];
  const home = originRect ?? orb.getBoundingClientRect();
  const end = bird.getBoundingClientRect();
  if (!home.width || !end.height) return [];
  // The hover uses the independent CSS translate property. Hold it still
  // during the transfer so it cannot shift either measured endpoint.
  bird.style.animationPlayState = "paused";
  const x = home.left + home.width / 2;
  const y = home.top + home.height / 2;
  const dx = x - end.left - end.width / 2;
  const dy = y - end.top - end.height / 2;
  const scale = (originRect?.height ?? orb.querySelector(".bird").clientHeight) / end.height;
  const speed = returning ? .55 : 1;
  const total = 1020;
  const animations = [];
  function play(target, frames, start, duration) {
    animations.push(target.animate(frames, {
      duration: duration * speed,
      delay: (returning ? total - start - duration : start) * speed,
      direction: returning ? "reverse" : "normal",
      easing: "ease-in-out",
      fill: "both",
    }));
  }
  const lift = (target, delay, distance) => play(target, [
    { opacity: 0, transform: `translateY(${distance}px) scale(.95)` },
    { opacity: 1, transform: "none" },
  ], delay, 320);
  const pose = (offset, progress, bend, zoom, angle) => ({
    offset,
    transform: `translate(${dx * progress + bend}px, ${dy * progress}px) rotate(${angle}deg) scale(${zoom})`,
  });
  play(bird, [
    pose(0, 1, 0, scale, 0),
    pose(.28, .43, 22, .36, 10),
    pose(.63, -.045, -6, .84, -5),
    pose(.83, -.04, -2, 1.03, -2),
    pose(1, 0, 0, 1, 0),
  ], 0, 760);
  animations[0].id = "hayate-ask-flight";
  for (const wing of bird.querySelectorAll("use")) {
    play(wing, [0, 46, 29, 15, 6].map(angle => ({transform: `rotate(${angle}deg)`})), 0, 760);
  }
  const sky = dialog.querySelector(".ask-weather");
  const bounds = sky.getBoundingClientRect();
  const origin = `at ${x - bounds.left}px ${y - bounds.top}px`;
  play(sky, [
    { clipPath: `circle(0px ${origin})` },
    { clipPath: `circle(${Math.hypot(bounds.width, bounds.height)}px ${origin})` },
  ], 0, 540);
  lift(dialog.querySelector("header"), 365, -14);
  lift(dialog.querySelector(".ask-sparks"), 340, 38);
  lift(dialog.querySelector("form"), 520, 36);
  lift(dialog.querySelector(".voice-button"), 610, 14);
  lift(dialog.querySelector("[type=submit]"), 700, 14);
  if (returning) lift(dialog.querySelector("section"), 700, 14);
  else play(dialog.querySelector(".ask-trail"), [
    { opacity: 0, transform: "translateY(60%) scale(.3)" },
    { opacity: .94, transform: "translateY(10%) scale(.75)" },
    { opacity: 0, transform: "translateY(-45%) scale(1)" },
  ], 25, 500);
  return animations;
}

// Measure the rendered boundary, including a bird still landing on Todo.
function todoHayateOrigin(dialog = null) {
  const landed = document.querySelector("#page-settings:not([hidden]) [data-settings-companion-anchor]");
  if (landed && phone.matches) return landed.getBoundingClientRect();
  const todo = document.querySelector("#page-todo:not([hidden])");
  if (!todo || !phone.matches || detailIsOpen()) return null;
  // Our dialog hides the background bird for the entire trip. Remove only
  // that override during this synchronous layout read; no second bird paints.
  if (dialog) dialog.dataset.geometryProbe = "";
  try {
    const viewport = window.visualViewport;
    const top = Math.max(
      viewport?.offsetTop ?? 0,
      document.querySelector("body > header").getBoundingClientRect().bottom,
    );
    const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight);
    const left = viewport?.offsetLeft ?? 0;
    const right = left + (viewport?.width ?? innerWidth);
    for (const selector of [
      ".todo-flight-bird", ".deck:not(.outgoing) .todo-perched-bird",
      "#todo-greeting-replay .hayate-lift svg", "#cards .paused img",
    ]) {
      const bird = todo.querySelector(selector);
      if (!bird || getComputedStyle(bird).visibility !== "visible") continue;
      const bounds = bird.getBoundingClientRect();
      if (bounds.width && bounds.height && bounds.top >= top - 1 &&
          bounds.bottom <= bottom && bounds.left >= left && bounds.right <= right)
        return bounds;
    }
    // Focusing the dialog removes the orbit. Its fallback is the 54px
    // pseudo-element in todo-flight.css, so it has no DOM rect of its own.
    if (todo.hasAttribute("data-todo-loading") && !todo.querySelector(".todo-flight-stage"))
      return new DOMRect(innerWidth / 2 - 27, innerHeight / 2 - 27, 54, 54);
    return null;
  } finally {
    if (dialog) delete dialog.dataset.geometryProbe;
  }
}

function returnHayate(dialog, flight, home) {
  const bird = dialog.querySelector(".ask-bird");
  const current = getComputedStyle(bird).transform;
  const accents = [...dialog.querySelectorAll("header, form, section:not([hidden]), .hayate-context-dock:not([hidden]), .ask-weather, .ask-sparks")].map(node => {
    const style = getComputedStyle(node);
    return [node, { opacity: style.opacity, transform: style.transform, clipPath: style.clipPath }];
  });
  const wings = [...bird.querySelectorAll("use")].map(node => [node, getComputedStyle(node).transform]);
  flight.forEach(animation => animation.cancel());
  const base = bird.getBoundingClientRect();
  const travel = home && base.height > 0;
  // Closing the keyboard can resize the dialog during the flight. Anchor this
  // composited bird to its measured viewport box rather than the sky layout.
  if (base.height > 0) Object.assign(bird.style, {
    position: "fixed", left: base.left + "px", top: base.top + "px",
    width: base.width + "px", height: base.height + "px", maxHeight: "none",
  });
  const options = { duration: travel ? 460 : 160, easing: "ease-in-out", fill: "both" };
  const frames = [{ transform: current, opacity: 1 }];
  if (travel) {
    const x = home.left + home.width / 2 - base.left - base.width / 2;
    const y = home.top + home.height / 2 - base.top - base.height / 2;
    frames.push({ transform: `translate(${x}px, ${y}px) scale(${home.height / base.height})`, opacity: 1 });
  } else {
    frames.push({ transform: current, opacity: 0 });
  }
  const animation = bird.animate(frames, options);
  animation.id = "hayate-ask-return";
  return [animation, ...accents.map(([node, style]) =>
    node.animate([style, { ...style, opacity: 0 }], options)),
    ...wings.map(([node, transform]) => node.animate([{ transform }, { transform: "rotate(0deg)" }], options))];
}

// Cross the scroll boundary only for the opening and return flights.
function floatHayate(dialog, sky, target) {
  const frame = dialog.getBoundingClientRect();
  dialog.append(sky);
  sky.style.left = target.left - frame.left + "px";
  sky.style.top = target.top - frame.top + "px";
}

function enterHayateChat(dialog, section, sky, current) {
  const bird = sky.querySelector("img, .ask-bird");
  const form = dialog.querySelector("form");
  const from = bird.getBoundingClientRect();
  const inputTop = form.getBoundingClientRect().top;
  dialog.dataset.conversation = "";
  dialog.classList.add("has-answer");
  section.hidden = false;
  section.scrollTop = section.scrollHeight;
  if (reducedMotion.matches) return [];
  floatHayate(dialog, sky, current.getBoundingClientRect());
  const to = bird.getBoundingClientRect();
  if (!from.width || !from.height || !to.width || !to.height) return [];
  const x = from.left + from.width / 2 - to.left - to.width / 2;
  const y = from.top + from.height / 2 - to.top - to.height / 2;
  const scale = Math.min(from.width / to.width, from.height / to.height);
  const pose = (dx, dy, size, tilt) =>
    `translate(${dx}px, ${dy}px) scale(${size}) rotate(${tilt}deg)`;
  const shift = bird.animate([
    { transform:pose(x, y, scale, 0), easing:"ease-in-out" },
    { transform:pose(x, y - 10, scale, -2), offset:.18, easing:"cubic-bezier(.42,0,.62,1)" },
    { transform:pose(x * .44, y * .28, 1 + (scale - 1) * .36, -8), offset:.62, easing:"ease-out" },
    { transform:pose(0, -3, .96, 2), offset:.88, easing:"ease-in-out" },
    { transform:"none" },
  ], { id:"hayate-chat-shift", duration:920 });
  const reveal = section.animate([
    { opacity:0, transform:"translateY(24px)" },
    { opacity:1, transform:"none" },
  ], { id:"hayate-chat-reveal", delay:320, duration:540, easing:"cubic-bezier(.3,0,.18,1)", fill:"backwards" });
  const composer = form.animate([
    { transform:`translateY(${inputTop - form.getBoundingClientRect().top}px)` },
    { transform:"none" },
  ], { id:"hayate-chat-composer", duration:760, easing:"cubic-bezier(.4,0,.2,1)" });
  return [shift, reveal, composer];
}

// Coordinates relative to the new reply. Stay in the gutter until the
// previous bubble has cleared, then bank into space beside the question.
function hayateReplyPath(distance, space) {
  if (distance <= 0) return [];
  const bend = Math.min(44, Math.max(0, space));
  return [
    { offset:0, x:0, y:-distance, angle:0, star:0 },
    { offset:.12, x:0, y:-distance - 4, angle:14, star:1 },
    { offset:.43, x:0, y:-Math.min(78, distance * .7), angle:42, star:.9 },
    { offset:.61, x:bend, y:-Math.min(51, distance * .46), angle:8, star:.64 },
    { offset:.78, x:0, y:-Math.min(35, distance * .32), angle:-5, star:0 },
    { offset:.91, x:0, y:2, angle:0, star:0 },
    { offset:1, x:0, y:0, angle:0, star:0 },
  ];
}

function flyToHayateReply(section, sky, previous, prompt) {
  if (!previous || reducedMotion.matches) return [];
  const to = sky.getBoundingClientRect();
  const distance = Math.min(to.top - previous.getBoundingClientRect().top, section.clientHeight);
  const path = hayateReplyPath(distance, prompt.getBoundingClientRect().left - to.right - 8);
  if (!path.length) return [];
  const duration = 960;
  const frames = path.map(({offset,x,y}) => ({
    offset, transform:"translate(" + x + "px," + y + "px)", easing:"ease-in-out",
  }));
  const front = sky.querySelector("img, .ask-bird");
  const profile = sky.querySelector(".ask-profile");
  const turn = (rest, flying) => path.map(({offset}) => ({
    offset, opacity:offset >= .12 && offset < .78 ? flying : rest, easing:"steps(1,end)",
  }));
  const animations = [
    sky.animate(frames, {id:"hayate-reply-flight", duration}),
    front.animate(turn(1,0), duration),
    profile.animate(turn(0,1), duration),
    profile.animate(path.map(({offset,angle}) => ({offset,transform:"rotate("+angle+"deg)"})), duration),
  ];
  const trail = frames.map((frame,n) => ({ ...frame, opacity:path[n].star }));
  for (const [i,star] of sky.parentElement.querySelectorAll(".reply-stars i").entries()) {
    animations.push(star.animate(trail, {duration,delay:55+i*52}));
  }
  return animations;
}

function showHayateThinking(answer, companion, action) {
  const status = document.createElement("div");
  status.className = "hayate-thinking";
  status.innerHTML = '<b></b><i class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></i>';
  if (action) {
    status.insertAdjacentHTML("afterbegin", '<img alt="" width="34" height="34">');
    status.querySelector("img").src = companion.front;
  } else {
    status.classList.add("pondering");
  }
  status.querySelector("b").textContent = companion.name + "が" + (action ?? "考えています");
  answer.replaceChildren(status);
}

// Keep the complete transcript on screen. Only the current card is interactive.
function hayateChat(dialog, section, answer, companion, openContextModal) {
  const past = section.querySelector(".hayate-chat-history");
  const decisions = document.createElement("div");
  decisions.setAttribute("aria-live", "polite");
  section.append(decisions);
  const prompt = section.querySelector(".hayate-chat-prompt");
  const contextStore = new Map();
  const photos = document.createElement("div");
  photos.className = "hayate-chat-images";
  prompt.after(photos);
  section.addEventListener("click", event => {
    const chip = event.target.closest("button.hayate-ctx-history[data-ctx-uid]");
    if (!chip || !dialog.open) return;
    const item = contextStore.get(chip.dataset.ctxUid);
    if (item) openContextModal?.(item, chip);
  });
  function showImages(urls) {
    for (const [i, url] of urls.entries()) {
      const image = document.createElement("img");
      image.src = url;
      image.alt = "送信した画像 " + (i + 1);
      image.onload = () => { if (follow) bottom(); };
      photos.append(image);
    }
  }
  const sky = dialog.querySelector(".ask-sky");
  const current = section.querySelector(".hayate-current");
  const profile = document.createElement("span");
  profile.className = "ask-profile";
  profile.style.backgroundImage = "url(" + companion.profile + ")";
  sky.append(profile);
  // Keep just one moving companion, outside the copied answer and its live region.
  let transition = [];
  function settle() {
    for (const animation of transition) animation.cancel();
    transition = [];
    if (dialog.open && !section.inert && !current.contains(sky)) {
      sky.style.left = sky.style.top = "";
      current.prepend(sky);
    }
  }
  function play(animations) {
    transition = animations;
    if (!animations.length) return settle();
    Promise.allSettled(animations.map(a => a.finished)).then(() => {
      if (transition === animations) settle();
    });
  }
  function lift() {
    if (!current.contains(sky)) return;
    const rect = sky.getBoundingClientRect();
    settle();
    floatHayate(dialog, sky, rect);
  }
  let prior = false;
  let follow = true;
  const bottom = () => { section.scrollTop = section.scrollHeight; };
  section.addEventListener("scroll", () => {
    follow = section.scrollHeight - section.clientHeight - section.scrollTop < 36;
  }, { passive: true });
  const changes = new MutationObserver(() => { if (follow) bottom(); });
  changes.observe(answer, { childList: true, subtree: true, characterData: true });
  const stopMotion = () => { if (transition.length) settle(); };
  reducedMotion.addEventListener("change", stopMotion);
  dialog.addEventListener("close", () => {
    changes.disconnect();
    reducedMotion.removeEventListener("change", stopMotion);
    contextStore.clear();
    stopMotion();
  }, { once: true });

  let failedUpload = false;
  function discardPreview() {
    failedUpload = true;
    if (!photos.childElementCount && !prompt.childElementCount && !prompt.textContent) return;
    photos.replaceChildren();
    prompt.replaceChildren();
  }

  function start(text, retry, urls, sentContexts = []) {
    // An unsent turn never belongs in history, even if the draft has changed.
    retry ||= failedUpload;
    failedUpload = false;
    stopMotion();
    let previous;
    if (prior && !retry) {
      const turn = document.createElement("div");
      turn.className = "hayate-chat-turn";
      if (prompt.textContent || prompt.querySelector(".hayate-ctx-history")) turn.append(prompt.cloneNode(true));
      if (photos.childElementCount) turn.append(photos.cloneNode(true));
      const reply = answer.cloneNode(true);
      reply.className = "hayate-chat-reply";
      reply.removeAttribute("aria-live");
      for (const proposal of reply.querySelectorAll("button.hayate-task-row"))
        proposal.replaceWith(proposal.querySelector("strong").textContent);
      // History keeps readable text/links, not stale approval or retry actions.
      reply.querySelectorAll(".hayate-calendar, .hayate-suggestions, button, input, textarea, select, dialog, [hidden], [id]").forEach(node => {
        if (node.matches("[id]:not(button,input,textarea,select,[hidden])")) node.removeAttribute("id");
        else node.remove();
      });
      for (const node of reply.querySelectorAll(".hayate-answer, [role=status]")) {
        node.classList.remove("hayate-answer");
        if (node.getAttribute("role") === "status") node.removeAttribute("role");
      }
      if (reply.textContent.trim()) {
        turn.append(reply);
        previous = reply;
      }
      past.append(turn);
    }
    // Keep saved results even when the current answer is replaced by a retry or a Live turn.
    past.append(...decisions.children);
    answer.replaceChildren();
    photos.replaceChildren();
    prompt.replaceChildren();
    if (sentContexts.length) {
      const inline = document.createElement("span");
      inline.className = "hayate-prompt-inline";
      for (const ctx of sentContexts) {
        const uid = crypto.randomUUID();
        contextStore.set(uid, ctx);
        inline.append(createHayateContextChip(ctx, { history: true, uid }));
      }
      if (text) {
        const span = document.createElement("span");
        span.className = "hayate-prompt-text";
        setChatText(span, text);
        inline.append(span);
      }
      prompt.append(inline);
    } else {
      setChatText(prompt, text);
    }
    showImages(urls);
    delete section.dataset.editing;
    follow = true;
    if (!prior) play(enterHayateChat(dialog, section, sky, current));
    else if (!retry) {
      const replyFlight = flyToHayateReply(section, sky, previous, prompt);
      if (sentContexts.length && !reducedMotion.matches) {
        prompt.animate([
          { opacity: 0, transform: "translateY(16px) scale(.96)" },
          { opacity: 1, transform: "none" },
        ], { duration: 260, easing: "cubic-bezier(.22,1,.36,1)" });
      }
      play(replyFlight);
    }
    prior = true;
    bottom();
    return prompt;
  }
  function decision(task, outcome) {
    if (!prior) start("", false, []);
    const receipt = document.createElement("button");
    receipt.type = "button";
    receipt.className = "hayate-decision";
    receipt.dataset.dialog = "";
    receipt.setAttribute("aria-haspopup", "dialog");
    receipt.onclick = () => openContextModal(hayateContextFromTask(task), receipt);
    receipt.dataset.positive = String(outcome.positive);
    const label = document.createElement("strong");
    label.textContent = outcome.message;
    const title = document.createElement("small");
    title.textContent = "#" + task.number + " " + task.title;
    receipt.append(label, title);
    receipt.insertAdjacentHTML("beforeend", hayateContextIcons.chevron);
    decisions.append(receipt);
    follow = true;
    bottom();
  }
  return { start, decision, discardPreview, lift, stopMotion };
}

// Exists only inside this dialog. Never send the question, response or a task ID.
function hayateFeedback(dialog, board) {
  const root=document.createElement("div");
  root.className="answer-feedback";
  root.hidden=true;
  dialog.querySelector(".hayate-answer").after(root);
  let enabled=false;
  let current;
  function emit(kind,outcome) {
    if ((!enabled && kind!=="feedback") || !current || !dialog.open || liveBoard.boardId()!==board) return;
    const {route,nonce}=current;
    const device=kind==="intent"?current.device:undefined;
    return liveBoard.api("signal","POST",{consent:true,nonce,route,outcome,kind,device}).catch(()=>null);
  }
  // Voting is per answer. Only the separate, unchecked opt-in enables other signals.
  const hand = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10H3v11h4zM7 10c3.4-2.5 4.5-5 5-8 2.5 0 3.8 1.7 3.2 4.3L14.5 9H19a2 2 0 0 1 2 2.4l-1.6 7.4A2.8 2.8 0 0 1 16.7 21H7"/></svg>`;
  function render() {
    const item=current;
    root.innerHTML=`<div class="hayate-votes" role="group" aria-label="回答の評価">
      <button type="button" data-vote="positive" aria-label="いいね" title="いいね">${hand}</button>
      <button type="button" data-vote="negative" aria-label="よくないね" title="よくないね">${hand}</button>
      <small class="intent-rating" aria-live="polite"></small>
      ${enabled ? '<button type="button" data-stop>統計を停止</button>' : ""}
    </div><div class="hayate-vote-panel" hidden></div>`;
    const stop=root.querySelector("[data-stop]");
    if (stop) stop.onclick=()=>{ enabled=false; render(); };
    const panel=root.querySelector(".hayate-vote-panel");
    const notice=root.querySelector(".intent-rating");
    const buttons=root.querySelectorAll("[data-vote]");
    const choose=vote=>{
      for (const button of buttons) button.setAttribute("aria-pressed",String(button.dataset.vote===vote));
    };
    choose(item.rated);
    if (item.rated) notice.textContent="送信済み";
    for (const button of buttons) {
      button.disabled=!!item.rated || !!item.sending;
      button.onclick=()=>{
        if (current!==item || item.rated) return;
        const vote=button.dataset.vote;
        if (button.getAttribute("aria-pressed")==="true") return render();
        choose(vote);
        panel.hidden=false;
        panel.innerHTML=`${vote==="negative" ? `<select name="intent" aria-label="本来の目的">
          <option value="negative">本来の目的（任意）</option>
          <option value="greeting">挨拶・お礼</option><option value="help">使い方</option>
          <option value="summary">集計</option><option value="search">検索</option>
          <option value="create">作成</option><option value="ask">相談</option>
        </select>` : ""}
        <small>評価と回答の種類を送ります。会話の本文は含みません。</small>
        ${enabled ? "" : `<details><summary>改善用の統計（任意）</summary>
          <small>この画面を閉じるまで、表示中と以降の判定、検索件数の区分、作成操作、画面幅の区分、音声利用の有無を送り、90日間集計します。</small>
          <label><input type="checkbox" data-enable>統計も送る</label>
        </details>`}
        <div><button type="button" data-rate>評価を送る</button>
        <button type="button" data-dismiss>やめる</button></div>`;
        mountBoardChoices(panel);
        panel.querySelector("[data-dismiss]").onclick=render;
        panel.querySelector("[data-rate]").onclick=async()=>{
          if (current!==item || item.sending || item.rated || !panel.isConnected) return;
          if (panel.querySelector("[data-enable]")?.checked) {
            enabled=true;
            count();
          }
          item.sending=true;
          const outcome=panel.querySelector("select")?.value ?? vote;
          panel.hidden=true;
          buttons.forEach(b=>{ b.disabled=true; });
          notice.textContent="送信中…";
          const result=await emit("feedback",outcome);
          if (current!==item) return;
          item.sending=false;
          if (result?.counted) item.rated=vote;
          render();
          if (!item.rated) root.querySelector(".intent-rating").textContent="送信できませんでした";
        };
        panel.scrollIntoView({block:"nearest"});
      };
    }
  }
  function count() {
    if (!enabled || current.sent) return;
    current.sent=true;
    void emit("intent",current.outcome);
  }
  return {
    creation(action) {
      if (!enabled || !current || !["create","ai_create"].includes(current.route)) return;
      void emit("create",action);
    },
    clear(){ root.hidden=true; current=undefined; },
    show(route,items){
      const field=dialog.querySelector("form textarea");
      const device=(innerWidth<768?"small":"large")+"_"+(field.dataset.dictated?"voice":"text");
      delete field.dataset.dictated;
      current={route,device,nonce:crypto.randomUUID(),outcome:items ? (items.length?"some":"zero") : "shown"};
      count();
      render();
      root.hidden=false;
    },
  };
}


function hayateImageDimensions(bytes, media) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (media === "image/png") {
    if (bytes.length < 33 || data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a ||
        data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452) throw new Error();
    return [data.getUint32(16), data.getUint32(20)];
  }
  if (bytes.length < 4 || data.getUint16(0) !== 0xffd8) throw new Error();
  // Read the header before decoding so a tiny file cannot allocate an enormous bitmap.
  for (let index = 2; index + 3 < bytes.length;) {
    if (bytes[index++] !== 0xff) break;
    while (bytes[index] === 0xff) index++;
    const marker = bytes[index++];
    if (marker === 0xda || marker === 0xd9 || index + 1 >= bytes.length) break;
    const length = data.getUint16(index);
    if (length < 2 || index + length > bytes.length) break;
    if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker) && length >= 7)
      return [data.getUint16(index + 5), data.getUint16(index + 3)];
    index += length;
  }
  throw new Error();
}

async function prepareHayateImage(file, media, name) {
  const [width, height] = hayateImageDimensions(new Uint8Array(await file.arrayBuffer()), media);
  if (!width || !height || width > 8192 || height > 8192 || width * height > 16000000) throw new Error();
  // Match the existing task attachment API. Resize locally so a typical phone
  // screenshot fits without relaxing server limits or sending the original.
  const maxBytes = attachmentLimits.bytes;
  const scale = previewScale(width, height);
  const decoded = await createImageBitmap(file);
  try {
    if (file.size <= maxBytes && scale === 1) return { file, media, name };
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha:false });
    if (!context) throw new Error();
    for (let ratio = scale, attempt = 0; attempt < 6; attempt++, ratio *= .78) {
      canvas.width = Math.max(1, Math.floor(decoded.width * ratio));
      canvas.height = Math.max(1, Math.floor(decoded.height * ratio));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(decoded, 0, 0, canvas.width, canvas.height);
      const encoded = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .86));
      if (!encoded || encoded.type !== "image/jpeg") throw new Error();
      if (encoded.size <= maxBytes) {
        const safeName = name.replace(/\.[^.]+$/, "").slice(0, 150) + ".jpg";
        return { file:new File([encoded], safeName, { type:encoded.type }), media:encoded.type, name:safeName };
      }
    }
    throw new Error();
  } finally {
    decoded.close();
  }
}

function hayatePreviewUrl({ file, media }) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve("data:" + media + ";base64," + reader.result.split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// New images go with one user message. Keep the same prepared files locally
// for the separate, explicitly confirmed task upload and its retry path.
function hayateAttachmentDraft(form) {
  const select = form.querySelector(".hayate-attach-input");
  const pick = form.querySelector(".hayate-attach-button");
  const list = form.querySelector(".hayate-attach-list");
  const field = form.querySelector("textarea");
  const items = [];
  let locked = false, closed = false, editor, duplicate;
  function fail(message = "") {
    if (message) window.takaToast?.error(message, { source: "hayate-attach" });
    else window.takaToast?.hide("hayate-attach");
  }
  // A sent image stays available for the proposal, but is never sent to chat twice.
  const limit = 3;
  const visible = () => items.filter(item => !item.row.hidden);
  const counter = document.createElement("span");
  counter.className = "hayate-attach-count";
  counter.hidden = true;
  pick.append(counter);
  function position() {
    const drafts = visible();
    counter.hidden = drafts.length < 2;
    if (counter.hidden) return;
    const right = list.getBoundingClientRect().right;
    const index = drafts.findLastIndex(item => item.row.getBoundingClientRect().right <= right+1);
    counter.textContent = Math.max(1,index+1) + "/" + drafts.length;
  }
  list.addEventListener("scroll",position,{passive:true});
  function revealLast() {
    list.scrollLeft = list.scrollWidth;
    position();
  }
  function confirmDuplicate(item) {
    const dialog = document.createElement("dialog");
    duplicate = dialog;
    dialog.className = "hayate-duplicate";
    dialog.setAttribute("aria-label","同じ画像があります");
    dialog.innerHTML = `<h3>同じ画像があります</h3><figure></figure>
      <div class="hayate-task-choices"><button type="button" autofocus>追加しない</button>
      <button type="button">追加する</button></div>`;
    const sample = item.edit.querySelector("img").cloneNode();
    sample.alt = item.name.textContent;
    dialog.querySelector("figure").append(sample);
    const [skip,add] = dialog.querySelectorAll("button");
    skip.onclick = () => dialog.close();
    addDialogDismiss(dialog, () => skip.click(), dialog.querySelector("h3"));
    add.onclick = () => dialog.close("add");
    dialog.oncancel = event => event.stopPropagation();
    form.closest("dialog").append(dialog);
    return new Promise(resolve => {
      dialog.onclose = () => {
        duplicate = null;
        dialog.remove();
        resolve(dialog.returnValue === "add");
      };
      dialog.showModal();
    });
  }
  function candidates() {
    const drafts = visible();
    const slots = limit - drafts.length;
    const previous = slots ? items.filter(item => item.row.hidden).slice(-slots) : [];
    return [...previous, ...drafts];
  }
  const attached = () => candidates().filter(item => item.included);
  const pending = () => attached().filter(item => !item.sent && !item.attempted);
  // Keep memos on their images. Number only the images in this message.
  function messageText(histories = pending().map(item => item.history)) {
    const lines = imageEditor.memoEntries(histories).map(({prefix, step}) => prefix + step.memo.trim());
    return [field.value, ...lines].filter(Boolean).join("\n").trim();
  }
  function warning(histories) {
    const excess = messageText(histories).length - field.maxLength;
    return excess > 0 ? `画像メモを含む本文の上限を${excess}文字超えています。` : "";
  }
  function syncList() {
    list.hidden = items.every(item => item.row.hidden);
    revealLast();
    changed();
  }
  const changed = () => form.dispatchEvent(new Event("hayate:attachments"));
  function setIncluded(item, included) {
    item.included = included;
    item.row.toggleAttribute("data-draft", !included);
    const action = included ? "この案から外す" : "この案に追加";
    item.toggle.setAttribute("aria-label", item.name.textContent + " を" + action);
    item.toggle.title = item.name.textContent;
    item.toggle.toggleAttribute("data-draft", !included);
    item.caption.innerHTML = (included ? actionIcons.close : actionIcons.add) + (included ? "外す" : "追加");
  }
  // Selecting, removing or failing to decode a new image must not evict one
  // already sent. Only commit the three choices when the user takes action.
  function keepCandidates() {
    const retained = candidates();
    for (const item of items.filter(entry => !retained.includes(entry))) remove(item);
  }
  function deferAll() {
    keepCandidates();
    for (const item of items) {
      setIncluded(item, false);
      item.row.hidden = false;
    }
    syncList();
  }
  function remove(item) {
    items.splice(items.indexOf(item), 1);
    item.row.remove();
    syncList();
  }
  function lock(flag) {
    locked = pick.disabled = flag;
    list.hidden = flag || !visible().length;
    if (flag) editor?.close();
    for (const item of items) {
      item.button.disabled = item.toggle.disabled = flag;
      item.edit.disabled = flag || !item.loaded || item.attempted;
    }
  }
  // Queue selections so a second paste cannot bypass the duplicate or three-image checks.
  let additions = Promise.resolve(), preparing = 0;
  function add(files) {
    if (!files.length || locked || closed) return;
    preparing++;
    changed();
    additions = additions.then(() => prepareFiles(files)).catch(() => {
      if (!closed) fail("画像を読み込めませんでした。");
    }).finally(() => { preparing--; changed(); });
  }
  async function prepareFiles(files) {
    if (closed || locked) return;
    fail();
    for (const file of files) {
      if (visible().length >= limit) {
        fail("一度に添付できる画像は3枚までです。");
        break;
      }
      const pickedName = file.name.trim();
      const media = /\.png$/i.test(pickedName) ? "image/png" : /\.jpe?g$/i.test(pickedName) ? "image/jpeg" : "";
      if (!media || (file.type && file.type !== media) || !pickedName.isWellFormed() ||
          pickedName.length > 160 || /[/\\\x00-\x1f\x7f]/.test(pickedName) ||
          !file.size || file.size > 10 * 1024 * 1024) {
        fail("1枚10 MiB以下のPNGまたはJPEGを選んでください。");
        continue;
      }
      // Compare original file bytes locally, even if names differ or a preview has marks.
      const digest = await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
      if (closed || locked) return;
      const fingerprint = new Uint8Array(digest).join("-");
      const match = visible().find(item=>item.fingerprint === fingerprint);
      if (match && await match.ready && items.includes(match)) {
        if (closed || locked) return;
        if (!await confirmDuplicate(match)) continue;
        if (closed || locked) return;
      }
      const row = document.createElement("li");
      const image = document.createElement("img");
      image.alt = "";
      const name = document.createElement("span");
      name.textContent = pickedName;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "hayate-remove-image";
      button.innerHTML = actionIcons.close;
      button.setAttribute("aria-label", pickedName + " を添付から外す");
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "hayate-mark-button";
      edit.disabled = true;
      edit.append(image, name);
      edit.insertAdjacentHTML("beforeend", actionIcons.edit);
      edit.insertAdjacentHTML("beforeend", `<svg class="hayate-memo" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
        <path d="M4 3h16v14l-6 5H4zM14 22v-6h6M8 8h8M8 12h6"/>
      </svg>`);
      const toggle = document.createElement("button");
      toggle.type = "button";
      const thumbnail = image.cloneNode();
      const caption = document.createElement("span");
      const filename = document.createElement("small");
      filename.textContent = pickedName;
      toggle.append(thumbnail, filename, caption);
      const item = { id:crypto.randomUUID(), fingerprint, row, button, edit, name, toggle, caption,
        ready:null, loaded:false, attempted:false };
      setIncluded(item, true);
      toggle.onclick = () => {
        if (closed || locked) return;
        setIncluded(item, !item.included);
        changed();
        toggle.focus({ preventScroll:true });
      };
      // Reopen against the first prepared image to avoid baking edits into later edits.
      let original;
      function preview(prepared, url) {
        item.url = url;
        item.sent = false;
        name.textContent = filename.textContent = prepared.name;
        const hasMemo = imageEditor.memoEntries([item.history]).length > 0;
        edit.title = prepared.name + (hasMemo ? "（メモあり）" : "");
        if (hasMemo) edit.setAttribute("aria-description", "メモあり。画像を開いて番号から編集できます。");
        else edit.removeAttribute("aria-description");
        thumbnail.src = url;
        setIncluded(item, item.included);
        edit.setAttribute("aria-label", prepared.name + " に書き込む");
        button.setAttribute("aria-label", prepared.name + " を添付から外す");
        item.loaded = false;
        edit.disabled = true;
        image.onload = () => {
          item.loaded = true;
          edit.disabled = locked || item.attempted;
          if (!closed) changed();
        };
        image.src = url;
      }
      edit.onclick = () => {
        edit.focus({ preventScroll:true });
        const dialog = imageEditor.open({
          name:original.prepared.name, source:original.url, history:item.history, initialTool:"pen",
          async apply({ canvas, history:updated }) {
            let { prepared, url } = original;
            if (updated.steps.length) {
              const blob = await new Promise(resolve => canvas.toBlob(resolve, prepared.media, .92));
              if (!blob || blob.type !== prepared.media) throw new Error();
              const file = new File([blob], prepared.name, { type:blob.type });
              prepared = await prepareHayateImage(file, file.type, file.name);
              url = await hayatePreviewUrl(prepared);
            }
            if (!dialog.open || closed || locked || item.attempted || !row.isConnected) return false;
            const active = candidates().filter(entry => entry === item || (entry.included && !entry.sent && !entry.attempted));
            const issue = warning(active.map(entry => entry === item ? updated : entry.history));
            if (issue) throw new RangeError(issue);
            item.history = updated;
            item.ready = Promise.resolve(prepared);
            setIncluded(item, true);
            preview(prepared, url);
            changed();
          },
        });
        editor = dialog;
        dialog.addEventListener("close", () => { if (editor === dialog) editor = null; }, { once:true });
      };
      button.onclick = () => {
        if (locked) return;
        remove(item);
        pick.focus({ preventScroll:true });
        fail();
      };
      items.push(item);
      row.append(edit, button);
      list.append(row);
      list.hidden = false;
      revealLast();
      preparing++;
      item.ready = prepareHayateImage(file, media, pickedName).then(async prepared => {
        const url = await hayatePreviewUrl(prepared);
        if (closed || !row.isConnected) return null;
        original = { prepared, url };
        preview(prepared, url);
        return prepared;
      }).catch(() => {
        if (!closed && row.isConnected) {
          fail("画像を読み込めませんでした。別のPNGまたはJPEGを選んでください。");
          if (!locked) remove(item);
        }
        return null;
      }).finally(() => {
        preparing--;
        changed();
      });
    }
    changed();
  }
  pick.onclick = () => select.click();
  select.onchange = () => {
    add([...select.files]);
    select.value = "";
  };
  field.addEventListener("paste", event => {
    if (locked) return;
    const data = event.clipboardData;
    if (!data) return;
    const files = [...data.files].filter(file => file.type.startsWith("image/"));
    if (!files.length) for (const item of data.items ?? []) {
      if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (!files.length) return; // Browser inserts ordinary pasted text.
    if (!data.getData("text/plain")) event.preventDefault();
    add(files.map((file, index) => {
      const ext = file.type === "image/png" ? ".png" : file.type === "image/jpeg" ? ".jpg" : "";
      return ext ? new File([file], "貼り付け画像-" + (index + 1) + ext, { type:file.type }) : file;
    }));
  });
  return {
    busy: () => preparing > 0,
    hasDraft: () => preparing > 0 || visible().length > 0,
    pending, messageText, warning,
    async message(selected) {
      return Promise.all(selected.map(async item => {
        const prepared = await item.ready;
        if (!prepared || !items.includes(item) || !item.included || closed) throw new Error();
        return { mimeType:prepared.media, data:item.url.split(",")[1] };
      }));
    },
    sent(selected, tool) {
      if (selected.length) keepCandidates();
      for (const item of selected) {
        item.sent = true;
        item.row.hidden = true;
      }
      // Images from a separate conversation topic need explicit selection on a later task.
      if (tool !== "propose_task" && tool !== "ask_user") {
        for (const item of items) if (item.row.hidden) setIncluded(item, false);
      }
      syncList();
    },
    count: () => attached().length,
    choices: () => candidates().map(item => item.toggle),
    contextItems: () => candidates().map(item => ({
      id: item.id,
      name: item.name.textContent,
      url: item.url || "",
      sent: Boolean(item.sent),
      included: Boolean(item.included),
      hiddenInComposer: Boolean(item.row.hidden),
      loaded: Boolean(item.loaded),
      attempted: Boolean(item.attempted),
      hasMemo: Boolean(item.history && imageEditor.memoEntries([item.history]).length > 0),
      openEdit: () => {
        if (!locked && item.loaded && !item.attempted) item.edit.click();
      },
      remove: () => {
        if (locked) return;
        remove(item);
        fail();
      },
    })),
    openPicker() {
      if (!locked) select.click();
    },
    clearAll() {
      if (locked) return;
      for (const item of [...items]) remove(item);
      fail();
    },
    deferAll,
    lock,
    close() { closed = true; editor?.close(); duplicate?.close(); },
    async save(taskId, current) {
      keepCandidates();
      for (const item of attached()) {
        if (!current()) return;
        const prepared = await item.ready;
        if (!current()) return;
        if (!prepared) throw new Error("画像を読み込めませんでした。添付を外すか選び直してください。");
        // A lost response may already have saved these bytes under this retry ID.
        item.attempted = true;
        try {
          const response = await fetch("/api/tasks/" + encodeURIComponent(taskId) + "/attachments", {
            method:"POST",
            headers:{
              "Content-Type":prepared.media,
              "X-Attachment-Name":encodeURIComponent(prepared.name),
              "X-Attachment-Retry-Id":item.id, ...attachmentSharing.headers,
            },
            body:prepared.file,
          });
          const payload = await response.json().catch(() => null);
          if (!response.ok || !payload?.id) throw new Error(payload?.error || "画像を保存できませんでした。");
          if (current()) remove(item);
        } catch (error) {
          // A retry should expose the failed draft, without flashing it on success.
          if (current()) {
            item.row.hidden = false;
            syncList();
          }
          throw error;
        }
      }
    },
  };
}

function crossesAskPull(distance, height) {
  return distance >= Math.min(120, height * .16);
}

// Only the non-interactive part of the phone header owns this gesture.
function bindAskPull(dialog, available, release, header = dialog.querySelector("header")) {
  const screen = matchMedia("(max-width:600px)");
  const events = new AbortController();
  let drag, motion;
  function settle(close = false) {
    const distance = drag?.distance;
    drag = null;
    dialog.style.removeProperty("translate");
    if (!distance) return;
    const target = close ? window.innerHeight : 0;
    if (reducedMotion.matches) {
      if (close) dialog.close();
      return;
    }
    motion = dialog.animate([{ translate:"0 " + distance + "px" }, { translate:"0 " + target + "px" }],
      { duration:close ? 210 : 170, fill:close ? "forwards" : "none", easing:"cubic-bezier(.2,.7,.25,1)" });
    motion.onfinish = () => {
      if (close) dialog.close();
      else motion = null;
    };
  }
  document.addEventListener("pointerdown", event => {
    if (drag) settle();
    if (event.pointerType !== "touch" || !event.isPrimary || !screen.matches ||
        !header.contains(event.target) || event.target.closest("button, details, a") ||
        event.clientX < 28 || event.clientX > innerWidth - 28 || !available()) return;
    // Pick up a returning sheet at its painted offset. Only the new stroke
    // counts toward dismissal, so tapping a moving handle cannot close it.
    let offset = 0;
    if (motion) {
      offset = Math.max(0, dialog.getBoundingClientRect().top - dialog.offsetTop);
      motion.onfinish = null;
      motion.cancel();
      motion = null;
      dialog.style.translate = "0 " + offset + "px";
    }
    header.setPointerCapture(event.pointerId);
    drag = { id:event.pointerId, x:event.clientX, y:event.clientY, offset, distance:offset, moving:false };
  }, { capture:true, signal:events.signal });
  header.onpointermove = event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = Math.abs(event.clientX - drag.x);
    const dy = event.clientY - drag.y;
    if (!drag.moving && Math.hypot(dx, dy) < 6) return;
    if (!available() || (!drag.moving && dy <= dx)) return settle();
    drag.moving = true;
    drag.distance = Math.max(0, drag.offset + dy);
    dialog.style.translate = "0 " + drag.distance + "px";
  };
  header.onpointerup = event => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!screen.matches || !available() || !crossesAskPull(drag.distance - drag.offset, innerHeight)) return settle();
    release(settle);
  };
  header.onpointercancel = header.onlostpointercapture = event => {
    if (event.pointerId === drag?.id) settle();
  };
  dialog.addEventListener("close", event => {
    if (event.target !== dialog) return;
    events.abort();
    motion?.cancel();
  });
}

// Native close events run later. Do not reopen over a different account or route.
function canRestartHayate(restart, boardId, userId, url) {
  return !!restart && restart.boardId === boardId && restart.userId === userId && restart.url === url;
}

// Only an explicitly submitted, unchanged follow-up may use the completed turn.
function hayateFollowUpReady(next, draft, keys, hasImages) {
  return !!next && next.draft === draft && !hasImages &&
    next.keys.length === keys.length && next.keys.every((key, i) => key === keys[i]);
}

// Keep the topic and the final recommendation within the existing wire
// limits. Never split a UTF-16 surrogate pair or imply the excerpts are adjacent.
function hayateExcerpt(text, limit) {
  if (text.length <= limit) return text;
  const gap = "\n（中略）\n";
  const head = Math.floor((limit - gap.length) / 2);
  return text.slice(0, head).replace(/[\uD800-\uDBFF]$/, "") + gap +
    text.slice(head + gap.length - limit).replace(/^[\uDC00-\uDFFF]/, "");
}

function openHayate(orb = null, consultation = null, options = null) {
  if (document.querySelector(".hayate-ask[open]")) return;
  const companion = window.takaCompanion.current;
  const screen = detailIsOpen() ? "タスク詳細" : currentPage === "settings" ? "設定" : pages[currentPage];
  const fromScene = !!orb && !detailIsOpen() &&
    !!document.querySelector("#page-todo:not([hidden]), #page-settings:not([hidden]) [data-settings-companion-anchor]");
  const origin = fromScene ? todoHayateOrigin() : null;
  const dialog = document.createElement("dialog");
  dialog.className = "hayate-ask";
  dialog.setAttribute("aria-labelledby", "hayate-heading");
  dialog.innerHTML = `<div aria-hidden="true" class="ask-weather">
      <div class="precipitation"></div>
      ${orb ? '<div class="ask-trail"></div>' : ""}
    </div>
    <header>
      <details class="ask-data-info">
        <summary aria-label="送信データについて" title="送信データについて">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.4M12 16.5h.01"/></svg>
        </summary>
        <div class="ask-data-info-panel">
          <strong>送信データについて</strong>
          <p>送信すると、入力内容、今回の添付画像（書き込みを含む）、コンテキスト（タスクやAIへの指示）、画面名、会話や要約、必要なタスク情報を相棒 AI での回答生成のために送信します。リアルタイム音声会話ではマイク音声・文字送信とコンテキストのタスク・AIへの指示を同様に送信します（画像はテキスト送信時のみ送ります）。コンテキストは外すまで質問のたびに最新の内容を参照します。ファイル名や過去の画像は送りません。</p>
        </div>
      </details>
      <button type="button" class="ask-new-chat" aria-label="新しい会話を始める" title="新しい会話を始める">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11v4a4 4 0 0 1-4 4H9l-5 3V8a4 4 0 0 1 4-4h5M18 2v6m-3-3h6"/></svg>
      </button>
      <div class="ask-heading">
        <h2 id="hayate-heading" aria-label="${companion.name}に聞く">${companion.name}<span>に聞く</span></h2>
        <span class="ask-project-context" hidden></span>
      </div>
      <button type="button" aria-label="閉じる" autofocus>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>
      </button>
      <button type="button" class="hayate-live-trigger" aria-label="${companion.name}と音声会話" title="${companion.name}と音声会話" aria-pressed="false" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>
      </button>
    </header>
    <div class="ask-sky" aria-hidden="true">
      <i></i><i></i><i></i><i></i>
      <img src="${companion.front}" alt="">
    </div>
    <div class="hayate-starters" aria-label="質問の例" role="group">
      <button type="button" data-draft="今日の定期予定のカレンダーを見せて">予定表</button>
      <button type="button" data-draft="成果物のあるタスクを見せて">成果物</button>
      <button type="button" data-draft="朝のレポート">朝のレポート</button>
    </div>
    <span class="taka-sr-only hayate-pick-feedback" role="status"></span>
    <section hidden tabindex="0" aria-label="会話の履歴">
      <div class="hayate-chat-history"></div>
      <div class="hayate-chat-prompt"></div>
      <div class="hayate-current">
        <div class="reply-stars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
        <div class="hayate-answer" aria-live="polite"></div>
      </div>
    </section>
    <div class="hayate-next" hidden>
      <span aria-live="polite"></span><button type="button">送信を取り消す</button>
    </div>
    <div class="hayate-context-dock" role="region" aria-label="この会話のコンテキスト" hidden>
      <button type="button" class="hayate-dock-add" aria-label="コンテキストを追加" aria-haspopup="dialog" aria-expanded="false" title="タスク・画像・AIへの指示を管理・追加">
        ${hayateContextIcons.plus}<span class="hayate-dock-count">追加</span>
      </button>
      <span class="hayate-dock-empty" hidden>参照中のコンテキストなし</span>
      <div class="hayate-context-track">
        <div class="hayate-context-inline" role="list" aria-label="添付したコンテキスト" hidden></div>
        <div class="hayate-dock-images" role="list" aria-label="会話の画像コンテキスト" hidden></div>
      </div>
    </div>
    <form>
      <ul class="hayate-attach-list" aria-label="添付する画像" hidden></ul>
      <input class="hayate-attach-input" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" multiple hidden>
      <button type="button" class="hayate-attach-button" aria-label="ファイルを添付" title="ファイルを添付（PNG・JPEG）">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
      </button>
      <button type="button" class="hayate-context-button" aria-label="コンテキストを追加" aria-haspopup="dialog" aria-expanded="false" title="タスクやAIへの指示をコンテキストに追加（@）">
        ${hayateContextIcons.at}
      </button>
      <div class="ask-message">
        <textarea rows="2" maxlength="10000" aria-label="${companion.name}へのメッセージ"
          enterkeyhint="enter" autocomplete="off" placeholder="メッセージ"></textarea>
      </div>
      ${projectChoiceMarkup("hayate")}
      <button type="submit" aria-label="質問する" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>
      </button>
    </form>`;
  if (orb) {
    dialog.classList.add("from-orb");
    if (fromScene) dialog.dataset.todoOrigin = "";
    const sky = dialog.querySelector(".ask-sky");
    // All surface-specific SVG clones get unique definition IDs.
    const bird = window.takaCompanion.clone();
    bird.classList.add("ask-bird");
    sky.innerHTML = `<div class="ask-sparks"><i></i><i></i><i></i><i></i><i></i><i></i></div>`;
    sky.append(bird);
  }
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const field = form.querySelector("textarea");
  const projectPicker = mountProjectChoice(form.querySelector("[data-project-choice]"));
  form.addEventListener("focusin", () => { dialog.querySelector(".ask-data-info").open = false; });
  const projectContext = dialog.querySelector(".ask-project-context");
  let selectedProject;
  const submit = form.querySelector("button[type=submit]");
  const attachments = hayateAttachmentDraft(form);
  const section = dialog.querySelector("section");
  const answer = section.querySelector(".hayate-answer");
  const close = () => dialog.close();
  let flight = [];
  let returning = false;
  let board = liveBoard.boardId();
  let user = liveBoard.currentUserId();
  function sameSession() {
    return (!board || board === liveBoard.boardId()) && (!user || user === liveBoard.currentUserId());
  }
  // Keep the live conversation (including unsent files) in its original dialog.
  // The routed detail remains the sole owner of task actions and permissions.
  let returningToChat;
  function openChatDetail(hash, source) {
    const match = /^#(?:tasks|todo)\/([^/]+)$/.exec(hash);
    if (!match) return false;
    if (!dialog.open || !board || board !== liveBoard.boardId() || document.querySelector(".hayate-task-detail")) return true;
    const home = location.href;
    let openedHash = hash;
    let nextPage;
    const top = section.scrollTop;
    const detail = $("#w02");
    const modal = document.createElement("dialog");
    modal.className = "hayate-task-detail";
    modal.setAttribute("aria-label", "タスク詳細");
    const events = new AbortController();
    const { signal } = events;
    function restore(event) {
      if (signal.aborted) return;
      events.abort();
      const fromPopstate = event?.type === "popstate";
      detail.hidden = true;
      detail.replaceChildren();
      modal.before(detail);
      modal.close();
      modal.remove();
      if (!fromPopstate && !nextPage && location.href !== home) {
        window.history.replaceState(window.history.state, "", home);
      }
      if (!dialog.open || board !== liveBoard.boardId() || location.href !== home) return;
      if (fromPopstate && location.href === home && location.hash !== openedHash) {
        returningToChat = home;
        setTimeout(() => {
          if (returningToChat === home) returningToChat = undefined;
        }, 0);
      }
      if (nextPage) navigateFromContext(nextPage);
      const target = source?.isConnected ? source : dialog.querySelector('header button[aria-label="閉じる"]');
      target?.focus({ preventScroll: true });
      section.scrollTop = top;
    }
    async function render(id) {
      if (!findTask(id)) {
        detail.hidden = false;
        detail.innerHTML = '<button type="button" class="w-return">チャットに戻る</button><p role="status">読み込み中…</p>';
        await liveBoard.sync(true).catch(() => false);
      }
      if (signal.aborted || !dialog.open || liveBoard.boardId() !== board || location.hash.split("/")[1] !== id) return;
      const row = findTask(id);
      if (!row) {
        detail.querySelector("[role=status]").textContent = "このタスクを表示できません。";
        return;
      }
      await openTask(row, "チャット");
    }
    modal.openTaskDetail = id => {
      if (signal.aborted || !dialog.open || board !== liveBoard.boardId()) return;
      openedHash = link({ id }, "tasks");
      window.history.replaceState(window.history.state, "", openedHash);
      modal.scrollTop = 0;
      void render(id);
    };
    window.history.pushState({ from: currentPage }, "", hash);
    window.addEventListener("popstate", restore, { capture: true, signal });
    dialog.addEventListener("close", restore, { signal });
    modal.oncancel = event => {
      event.preventDefault();
      window.history.back();
    };
    modal.addEventListener("click", event => {
      const anchor = event.target.closest("a[href^='#']");
      if (!anchor || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      const id = anchor.hash.split("/")[1];
      if (/^#(?:tasks|todo)\/[^/]+$/.test(anchor.hash)) return modal.openTaskDetail(id);
      nextPage = anchor.hash;
      window.history.back();
    });
    source?.focus({ preventScroll: true });
    detail.before(modal);
    modal.append(detail);
    addDialogDismiss(modal, () => window.history.back());
    void render(match[1]);
    modal.showModal();
    return true;
  }
  function navigateFromContext(hash, source) {
    if (openChatDetail(hash, source)) return;
    if (!hash || !dialog.open) return;
    if (!hasDraft()) {
      close();
      location.hash = hash;
      return;
    }
    requestDismiss(() => {
      close();
      location.hash = hash;
    });
  }
  const openContextModal = (item, originEl) => openHayateContextModal(dialog, item, {
    boardId: board || liveBoard.boardId(),
    originEl,
    onNavigate: navigateFromContext,
    onDecision: (task, outcome) => decisionHandler(live?.resultNotifier())(task, outcome),
  });
  let live = null;
  const dock = dialog.querySelector(".hayate-context-dock");
  const recentTaskIds = new Set();
  const contexts = hayateContextDraft({
    dialog,
    form,
    field,
    dock,
    getBoardId: () => board || liveBoard.boardId(),
    getProjectId: () => selectedProject?.id ?? projectPicker.value()?.id ?? "",
    getProjectName: () => selectedProject?.name ?? projectPicker.value()?.name ?? "",
    getImages: () => attachments.contextItems(),
    openImagePicker: () => attachments.openPicker(),
    clearImages: () => attachments.clearAll(),
    getRecentTaskIds: () => recentTaskIds,
    isLiveActive: () => Boolean(live?.isActive()),
    isLiveConnected: () => Boolean(live?.isConnected()),
    onOpenModal: openContextModal,
  });
  const liveTrigger = dialog.querySelector(".hayate-live-trigger");
  function showProjects(data) {
    if (!dialog.open) return;
    if (data?.boardId && (!board || board === data.boardId)) dialog.dataset.boardId = data.boardId;
    if (!selectedProject && (!board || data?.boardId === board)) {
      projectPicker.update(data?.projects?.filter(project => !project.archivedAt));
    }
    if (liveTrigger) liveTrigger.hidden = !data?.hayateUsesLiveVoice;
    contexts.refreshBoard();
  }
  const chat = hayateChat(dialog, section, answer, companion, openContextModal);
  if (orb) submit.setAttribute("aria-label", "送信");
  submit.title = "送信（Ctrl / ⌘ + Enter）";
  submit.setAttribute("aria-keyshortcuts", "Control+Enter Meta+Enter");
  let orbVoiceCleanup = null;
  function dismiss() {
    if (returning) return;
    orbVoiceCleanup?.(true);
    live?.stop({ silent: true });
    if (!orb || reducedMotion.matches) return close();
    returning = true;
    generation++;
    form.inert = section.inert = true;
    if (fromScene || dialog.hasAttribute("data-conversation")) {
      // Leave the scroll container before returning to the orb.
      field.blur();
      chat.lift();
      const home = fromScene ? todoHayateOrigin(dialog) : orb.querySelector(".bird").getBoundingClientRect();
      const shift = dialog.getAnimations({ subtree: true }).filter(a => a.id.startsWith("hayate-chat-"));
      flight = returnHayate(dialog, [...flight, ...shift], home);
    } else if (flight.length) {
      for (const animation of flight) animation.reverse();
    } else {
      flight = animateHayate(dialog, orb, true);
    }
    Promise.allSettled(flight.map(a => a.finished)).then(close);
  }
  // One waiting turn per dialog. Editing the queued text withdraws its send intent.
  let queued, deferred = "", restoredDraft = false;
  const nextBar = dialog.querySelector(".hayate-next");
  const nextAction = nextBar.querySelector("button");
  function displayNext() {
    nextBar.hidden = !queued && !deferred;
    nextBar.querySelector("span").textContent = queued ? "回答後に送信" : deferred ? "次の下書き：" + deferred : "";
    nextAction.textContent = queued ? "送信を取り消す" : "入力に戻す";
    nextAction.hidden = !queued && !!field.value;
  }
  nextAction.onclick = () => {
    if (queued) queued = undefined;
    else if (!field.value && deferred) {
      field.value = deferred;
      deferred = "";
      field.dispatchEvent(new Event("input", { bubbles:true }));
    }
    displayNext();
    syncSubmit();
  };
  const hasDraft = () => !!deferred || !!field.value.trim() || attachments.hasDraft() || contexts.hasDraft();
  function requestDismiss(proceed = dismiss) {
    if (!dialog.open || returning || dialog.querySelector(".draft-discard[open]")) return;
    if (!hasDraft()) return proceed();
    confirmDraftDiscard(dialog, "下書きを破棄しますか？", proceed);
  }
  dialog.querySelector('header button[aria-label="閉じる"]').onclick = () => requestDismiss();
  dialog.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || contexts.isPickerOpen()) return;
    const panel = dialog.querySelector(".hayate-workspace[open]:not(:modal)");
    if (!panel || dialog.querySelector("dialog:modal")) return;
    event.preventDefault();
    panel.close();
  });
  dialog.oncancel = event => {
    event.preventDefault();
    const workspace = dialog.querySelector(".hayate-workspace[open]");
    if (workspace) return workspace.close();
    if (contexts.isPickerOpen()) {
      contexts.closePicker(true);
      return;
    }
    requestDismiss();
  };
  const voice = enableVoice(field, form);
  submit.before(form.querySelector(".voice-button"));
  // Do not consume the native Enter key while the IME confirms a candidate.
  let composing = false;
  let sending = false;
  bindAskPull(dialog, () => dialog.open && !returning && !sending && !composing && !contexts.isPickerOpen() &&
    !live?.isActive() && !field.readOnly && !form.inert &&
    !dialog.querySelector("details[open], .voice-active, .ask-voice-hold, [aria-expanded=true]") &&
    !document.querySelector("dialog[open]:not(.hayate-ask)"), settle => {
      if (hasDraft()) {
        settle();
        requestDismiss();
        return;
      }
      returning = true;
      generation++;
      form.inert = section.inert = true;
      settle(true);
    });
  // Leave one line of breathing room. CSS caps the height on short viewports.
  let fieldMetrics = null;
  function fitMessage() {
    if (!field.value) {
      field.style.removeProperty("height");
      return;
    }
    const scroll = field.scrollTop;
    field.style.height = "0px";
    if (!fieldMetrics) {
      const css = getComputedStyle(field);
      fieldMetrics = {
        paddingY: parseFloat(css.paddingTop) + parseFloat(css.paddingBottom),
        lineHeight: parseFloat(css.lineHeight),
      };
    }
    const content = field.scrollHeight - fieldMetrics.paddingY;
    const lines = Math.max(1, Math.round(content / fieldMetrics.lineHeight));
    field.style.height = lines === 1 ? "" : "calc(" + field.scrollHeight + "px + 1lh)";
    field.scrollTop = scroll;
  }
  let fieldWidth = 0;
  const measure = new ResizeObserver(() => {
    if (fieldWidth === field.clientWidth) return;
    fieldWidth = field.clientWidth;
    fieldMetrics = null;
    fitMessage();
  });
  measure.observe(field);
  dialog.addEventListener("close", () => measure.disconnect(), { once:true });
  function draftPrompt(prompt) {
    if (live?.isActive()) return live.suggest(prompt);
    if (field.value || sending || field.readOnly) return field.focus();
    field.value = prompt;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
  }
  for (const button of dialog.querySelectorAll(".hayate-starters button"))
    button.onclick = () => draftPrompt(button.dataset.draft);
  function canQueue() {
    return !queued && !restoredDraft && !!field.value.trim();
  }
  function syncSubmit() {
    for (const button of dialog.querySelectorAll(".hayate-starters button"))
      button.disabled = Boolean(field.value || sending || field.readOnly);
    const suggestions = answer.querySelector(".hayate-suggestions");
    if (suggestions) suggestions.hidden = Boolean(field.value);
    fitMessage();
    field.setCustomValidity(attachments.warning());
    submit.disabled = (sending && !canQueue()) || attachments.busy() || field.readOnly || composing ||
      (!field.value.trim() && !attachments.pending().length && !contexts.hasDraft());
  }
  form.addEventListener("hayate:attachments", () => {
    contexts.syncDock();
    syncSubmit();
  });
  dialog.addEventListener("hayate:updated", e => contexts.update(e.detail));
  function highlightSelection() {
    const selected = new Set(contexts.pending().filter(item => item.kind === "task").map(item => item.taskId));
    for (const result of dialog.querySelectorAll(".hayate-result")) {
      const checked = selected.has(result.dataset.task);
      const pick = result.parentElement.querySelector(".hayate-pick");
      if (pick && pick.getAttribute("aria-pressed") !== String(checked)) {
        pick.setAttribute("aria-pressed", String(checked));
        pick.title = checked ? "チャットから解除" : "チャットに追加";
        pick.setAttribute("aria-label", "タスク #" + result.dataset.number +
          (checked ? " は追加済み、チャットから解除" : " をチャットに追加"));
      }
      if (checked) result.setAttribute("aria-current", "true");
      else result.removeAttribute("aria-current");
    }
  }
  form.addEventListener("hayate:contexts", () => {
    highlightSelection();
    live?.syncSelection();
    syncSubmit();
  });
  field.addEventListener("keydown", event => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.shiftKey ||
        event.isComposing || composing || event.keyCode === 229) return;
    event.preventDefault();
    if (!submit.disabled && !form.inert) form.requestSubmit();
  });
  field.addEventListener("compositionstart", () => {
    composing = true;
    syncSubmit();
  });
  field.addEventListener("compositionend", () => {
    composing = false;
    syncSubmit();
  });
  let generation = 0;
  let question;
  let summary, focus;
  const history = [];
  function decisionHandler(notify) {
    const source = board || liveBoard.boardId();
    return (task, outcome) => {
      if (!outcome || !dialog.open || returning || !source || liveBoard.boardId() !== source) return;
      const answer = "#" + task.number + " " + outcome.message + "。";
      chat.decision(task, outcome);
      history.push({ question: "（画面での判断）", answer });
      notify?.("画面での操作結果：" + answer);
    };
  }
  const conversationId = crypto.randomUUID();
  let quick, feedback, reviews;
  // A dialog may open while the first board read is still pending.
  function bindBoard(data) {
    board ??= data.boardId;
    dialog.dataset.boardId = board;
    showProjects(data);
    user ??= data.currentUserId;
    feedback = hayateFeedback(dialog, board);
    quick = installHayateQuick({
      companion, dialog, form, field, section, answer, submit, board, feedback, syncSubmit, attachments,
      onTaskCreated(createdCtx) {
        if (!dialog.open || returning || liveBoard.boardId() !== board) return;
        recentTaskIds.add(createdCtx.taskId);
        contexts.rememberCreated(createdCtx);
      },
    });
  }
  function showResult(result, turn, sentContexts = []) {
    renderResult(answer, result, turn, sentContexts);
  }
  // An answer without a tool result can only offer manual edits of tasks
  // already in this conversation and still present on the active board.
  function selectedTaskView(sentContexts) {
    const tasks = liveBoard.overview()?.tasks ?? [];
    const items = sentContexts.filter(c => c.kind === "task").flatMap(c => {
      const task = tasks.find(t => t.id === c.taskId);
      if (!task || (selectedProject?.id && task.projectId !== selectedProject.id)) return [];
      return [{ ...task, agent: hayateContextFromTask(task).assigneeName,
        canEditRequest: hayateAvailableActions(task).includes("edit") }];
    });
    if (items.length) return { tool:"search_tasks", label: "相談中", filter: {}, counts: [], items, total: items.length };
  }
  function renderResult(answer, result, turn, sentContexts) {
    answer.replaceChildren();
    if (result.tool === "list_github_reviews") {
      quick.clear();
      reviews = showGithubReviews({
        result, previous:reviews, dialog, answer, board, quick, field, project:selectedProject,
        remember(count) {
          focus = JSON.stringify({ source:"github_reviews", count });
          turn.answer = result.error || ("GitHubのレビュー待ちのPRを" + count + "件表示しました。");
        },
      });
      return;
    }
    if (reviews) {
      focus = undefined;
      reviews = undefined;
    }
    if (result.tool === "propose_task") {
      quick.propose(result, turn, selectedProject, undefined, answer);
      feedback.show("ai_create");
      return;
    }
    quick.clear();
    if (result.tool === "show_task") {
      const item = result.item;
      focus = undefined;
      if (!item) {
        turn.answer = answer.textContent = "指定のタスクは見つかりません。番号とプロジェクトを確認してください。";
      } else {
        if (item.id) recentTaskIds.add(item.id);
        turn.answer = "タスク詳細 #" + item.number + " " + item.title;
        answer.innerHTML = hayateLinks([item]);
        const card = answer.querySelector(".hayate-result");
        card.dataset.dialog = "";
        card.setAttribute("aria-haspopup", "dialog");
        // Leave any open confirmation and its draft intact. The card can be reopened later.
        if (!document.querySelector("dialog:modal:not(.hayate-ask)")) openResult(card);
      }
      feedback.show("ask");
      return;
    }
    if (result.tool === "show_calendar") {
      focus = undefined;
      const title = document.createElement("p");
      turn.answer = title.textContent = "定期予定のカレンダー";
      answer.append(title);
      hayateCalendar(dialog, answer, result.date, selectedProject?.id, item => {
        contexts.pin(item);
        openContextModal(item, title);
      }, day => {
        turn.answer = day + " の定期予定を表示しました。";
        focus = JSON.stringify({ calendarDate: day });
      });
      feedback.show("ask");
      return;
    }
    if (result.tool === "propose_bulk") {
      const targets = sentContexts.filter(c => c.kind === "task");
      if (targets.length < 2) throw Error();
      const label = document.createElement("p");
      const action = hayateActions[result.action];
      turn.answer = label.textContent = targets.map(t => "#" + t.number).join("、") + " の操作案（未確定）";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "hayate-action-proposal";
      button.textContent = targets.length + "件の操作を確認（" + action + "）";
      button.onclick = () => openHayateBulk(dialog, targets, result, saved => {
        turn.answer = label.textContent = action + "・" + saved + "/" + targets.length + "件を保存";
        turn.notify?.("画面での操作結果：" + turn.answer);
        button.remove();
      });
      answer.append(label, button);
      feedback.show("ask");
      return;
    }
    if (result.tool === "propose_action") {
      hayateProposal(dialog, answer, turn, result, sentContexts, decisionHandler(turn.notify));
      feedback.show("ask");
      return;
    }
    // A question choice only sends a reply. It cannot confirm a task update.
    const asking = result.tool === "ask_user";
    const message = asking ? result.question : result.answer;
    const unsupported = (message && hayateRequestsConfirmation(message)) ||
      (asking && result.options?.some(option => /^(?:変更を)?確定(?:する)?$/u.test(option)));
    if (asking && !unsupported) {
      const prompt = document.createElement("p");
      setChatText(prompt, result.question);
      answer.append(prompt);
      turn.answer = [result.question, ...(result.options ?? [])].join("\n");
      const choices = document.createElement("div");
      choices.className = "hayate-task-choices hayate-options";
      for (const option of result.options ?? []) {
        const pick = document.createElement("button");
        pick.type = "button";
        pick.textContent = option;
        pick.onclick = () => {
          if (!dialog.open || !answer.contains(pick) || liveBoard.boardId() !== board) return;
          if (live?.isActive()) {
            if (live.sendText(option)) for (const button of choices.querySelectorAll("button")) button.disabled = true;
            return;
          }
          if (field.value) return;
          field.value = option;
          field.dispatchEvent(new Event("input"));
          form.requestSubmit();
        };
        choices.append(pick);
      }
      answer.append(choices);
      feedback.show("ask");
      return;
    }
    const view = result.view || (unsupported && selectedTaskView(sentContexts));
    if (message) {
      const text = document.createElement("div");
      text.className = "hayate-text";
      if (unsupported) text.classList.add("hayate-no-proposal");
      turn.answer = unsupported ? hayateNoProposal(view?.items.some(item => item.canEditRequest)) : message;
      setChatText(text, turn.answer);
      answer.append(text);
    }
    if (!view) {
      if (!message) throw Error();
      feedback.show("ask");
      return;
    }
    const heading = document.createElement("h3");
    heading.textContent = view.label + "　" + view.total + "件";
    if (!message && view.filter.by === "morning") answer.append("おはようございます！");
    const compact = message && view.tool === "search_tasks" && !view.filter.explain && !view.offset;
    if (!compact) answer.append(heading);
    const lines = compact ? [] : [heading.textContent];
    const labels = view.filter.by === "status" ? statusLabels : view.filter.by === "priority" ? priorityLabels : null;
    const preview = 4;
    const report = hayateReport(answer, view, labels, lines, preview);
    if (view.label === "昨夜の完了" || view.filter.by === "morning")
      answer.append("昨夜は前日18時〜今日6時（日本時間）");
    if (!view.total && !message) answer.append("該当するタスクはありません。");
    if (view.moreGroups) answer.append("内訳は先頭50組を表示しています。");
    if ((view.more || view.offset) && (view.items.length || !message)) {
      const range = document.createElement("p");
      range.textContent = view.items.length
        ? `${view.offset+1}〜${view.offset+view.items.length}件目を表示` + (view.more ? "。「続き」で次の一覧を確認できます。" : "")
        : "続きはありません。";
      answer.append(range);
    }
    const list = document.createElement("div");
    list.innerHTML = hayateLinks(view.items.slice(0, preview));
    if (view.items.length > preview) {
      const more = document.createElement("details");
      more.className = "hayate-search-more";
      more.innerHTML = `<summary>ほか${view.items.length - preview}件</summary>` +
        hayateLinks(view.items.slice(preview));
      list.append(more);
    }
    list.querySelectorAll(".hayate-result").forEach((card, index) => {
      const item = view.items[index];
      const dates = document.createElement("span");
      dates.className = "hayate-result-dates";
      dates.textContent = hayateTaskDates(item);
      card.append(dates);
      if (item.canEditRequest) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "hayate-edit-lookup";
        edit.dataset.task = item.id;
        edit.textContent = (view.items.length > 1 ? "#" + item.number + " " : "") + "日付・依頼を編集";
        edit.setAttribute("aria-haspopup", "dialog");
        edit.onclick = () => openHayateAction(dialog, item, { action: "edit", fromLookup: true }, edit,
          decisionHandler(turn.notify), () => {
            turn.answer = "#" + item.number + " の変更を保存しました";
            turn.notify?.("画面での操作結果：" + turn.answer);
          });
        card.closest(".hayate-pick-row").append(edit);
      }
    });
    answer.append(list);
    const next = document.createElement("div");
    next.className = "hayate-suggestions";
    function suggest(indices, group) {
      const items = indices ? indices.map(i => view.items[i]) : view.items;
      const more = group ? group.count > items.length : view.more;
      focus = JSON.stringify({ filter: view.filter, segment: group?.label, numbers: items.map(t => t.number), more });
      next.replaceChildren();
      for (const [label, prompt] of hayateSuggestions({ total: group?.count ?? view.total, items, more })) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.onclick = () => draftPrompt(prompt);
        next.append(button);
      }
    }
    report?.(list, draftPrompt, suggest);
    suggest();
    answer.append(next);
    highlightSelection();
    for (const item of view.items) {
      if (item?.id) recentTaskIds.add(item.id);
      lines.push("#" + item.number + " " + item.title);
    }
    turn.answer = [turn.answer, ...lines].filter(Boolean).join("\n");
    if (view.tool === "search_tasks") feedback.show("ai_search",view.items);
    else feedback.show("ai_summary");
  }
  syncSubmit();
  let waitingBoard = false;
  field.oninput = () => {
    restoredDraft = false;
    if (!sending) {
      generation++;
      question = undefined;
    }
    if (queued || deferred) {
      queued = undefined;
      displayNext();
    }
    if (waitingBoard) {
      waitingBoard = false;
      chat.discardPreview();
    }
    if (!field.value) delete field.dataset.dictated;
    if (answer.querySelector(".hayate-thinking")) {
      chat.stopMotion();
      answer.replaceChildren();
    }
    const preview = answer.querySelector("button.hayate-task-row");
    if (preview) {
      preview.disabled = !!field.value.trim();
      feedback?.creation("edit");
    }
    feedback?.clear();
    syncSubmit();
    if (dialog.hasAttribute("data-conversation")) section.toggleAttribute("data-editing", !!field.value.trim());
    else {
      section.hidden = true;
      dialog.classList.remove("has-answer");
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (attachments.busy() || composing || form.inert || field.readOnly || returning) return;
    const draft = field.value;
    if (sending) {
      if (!canQueue() || !dialog.open || liveBoard.boardId() !== board) return;
      queued = { draft, keys: contexts.pending().map(hayateContextKey) };
      field.blur();
      if (!answer.hasChildNodes()) showHayateThinking(answer, companion);
      displayNext();
      syncSubmit();
      return;
    }
    const text = attachments.messageText();
    const selected = attachments.pending();
    const selectedContexts = contexts.pending();
    if (!text && !selected.length && !contexts.hasDraft()) return field.focus();
    const turnKey = JSON.stringify([text, selectedContexts.map(hayateContextKey)]);
    const retry = turnKey === question;
    question = turnKey;
    const ticket = ++generation;
    field.blur();
    contexts.closePicker(false);
    if (waitingBoard) {
      waitingBoard = false;
      chat.discardPreview();
    }
    chat.start(text, retry, selected.map(item => item.url), selectedContexts);
    if (!board && !liveBoard.boardId()) {
      answer.textContent = "ボードの読み込み後に送信できます。";
      waitingBoard = true;
      try {
        await liveBoard.initialRead();
      } finally {
        if (ticket === generation) waitingBoard = false;
      }
      if (ticket !== generation || !dialog.open) return;
    }
    const data = liveBoard.overview();
    if (!data) {
      chat.discardPreview();
      answer.textContent = "ボードを取得できません。読み込み後にもう一度送信してください。";
      return;
    }
    if (!sameSession()) return close();
    if (!quick) bindBoard(data);
    feedback.clear();
    answer.replaceChildren();
    if (!data.hayateUsesGemini) {
      chat.discardPreview();
      answer.textContent = "今は相棒 AI に接続できません。入力を残しています。しばらくしてからもう一度お試しください。";
      return;
    }
    lockProjectForSession();
    // The existing Send action is the only trigger; the server checks the current legal versions.
    sending = true;
    // Retrying the failed turn restores the next text without resending it.
    restoredDraft = !!deferred;
    field.value = deferred;
    deferred = "";
    displayNext();
    const sentContexts = contexts.take();
    syncSubmit();
    showHayateThinking(answer, companion);
    attachments.lock(true);
    contexts.lock(true);
    let preparing = true, completed = false;
    try {
      const images = await attachments.message(selected);
      if (ticket !== generation || !dialog.open) return;
      if (!sameSession()) return close();
      preparing = false;
      const result = await liveBoard.api("ask", "POST", {
        ...(images.length ? { images } : {}),
        ...(sentContexts.length ? { contexts: sentContexts.map(hayateContextRef) } : {}),
        question: text, consent: true, workspace: true, boardId: board, conversationId, companion: companion.id, summary, focus, screen,
        ...(selectedProject?.id ? { projectId: selectedProject.id } : {}),
        ...(history.length ? { history: history.map(t => ({
          question: hayateExcerpt(t.question, 10000), answer: hayateExcerpt(t.answer, 5000),
        })) } : {}),
      });
      if (!dialog.open) return;
      if (!sameSession()) return close();
      attachments.sent(selected, ticket === generation ? result.tool : undefined);
      if (ticket !== generation) return;
      const contextPrefix = sentContexts.length
        ? `[参照コンテキスト: ${sentContexts.map(hayateContextSummaryLine).join(" / ")}]`
        : "";
      const historyQuestion = [contextPrefix, text].filter(Boolean).join("\n") || "（画像のみ）";
      const turn = { question: historyQuestion, answer: "" };
      // A returned task dialog can now select the result, just like a tap on a card.
      contexts.lock(false);
      showResult(result, turn, sentContexts);
      if (result.memory) {
        summary = result.memory.summary;
        history.splice(0, result.memory.consumed);
      }
      history.push(turn);
      completed = true;
      question = undefined;
      if (field.value.trim()) {
        section.dataset.editing = "";
        const proposal = answer.querySelector("button.hayate-task-row");
        if (proposal) proposal.disabled = true;
      }
    } catch (error) {
      chat.discardPreview();
      if (!sameSession()) return close();
      if (ticket === generation && dialog.open) {
        deferred = field.value;
        field.value = draft;
        contexts.restore(sentContexts);
        syncSubmit();
        answer.textContent = preparing
          ? "画像を読み込めませんでした。選び直してください。"
          : error?.status === 429 && error.message
            ? error.message
            : "回答を取得できませんでした。もう一度お試しください。";
        if (!preparing && error?.status === 429 && error.code !== "AI_USER_RATE_LIMITED") {
          const link = document.createElement("a");
          link.href = "#plan";
          link.className = "hayate-plan-link";
          link.textContent = "プランを確認する";
          link.onclick = event => {
            event.preventDefault();
            navigateFromContext("#plan");
          };
          answer.append(" ", link);
        }
        if (error?.receipt) {
          const code = document.createElement("small");
          code.textContent = "お問い合わせ番号　" + error.receipt;
          const copy = document.createElement("button");
          copy.type = "button";
          copy.textContent = "番号をコピー";
          copy.onclick = async () => {
            try {
              await navigator.clipboard.writeText(error.receipt);
              window.takaToast?.success("お問い合わせ番号をコピーしました。", {
                source: "hayate-receipt",
              });
            } catch {
              window.takaToast?.error("コピーできませんでした。上の番号を選択してください。", {
                source: "hayate-receipt",
              });
            }
          };
          answer.append(code, copy);
        }
      }
    } finally {
      attachments.lock(false);
      contexts.lock(false);
      sending = false;
      const next = queued;
      queued = undefined;
      displayNext();
      syncSubmit();
      if (next && completed && ticket === generation && dialog.open && !returning &&
          liveBoard.boardId() === board && !submit.disabled && !form.inert &&
          !live?.isActive() && !dialog.querySelector("dialog[open]") &&
          hayateFollowUpReady(next, field.value, contexts.pending().map(hayateContextKey), attachments.pending().length)) {
        form.requestSubmit();
      }
    }
  };
  bindHayateFlick(dialog, link => openResult(link, true));
  function openResult(link, toggle = false) {
    if (board !== liveBoard.boardId() || !dialog.open) return;
    const item = {
      kind: "task", taskId: link.dataset.task, number: Number(link.dataset.number),
      title: link.querySelector("strong").textContent, status: link.dataset.status,
    };
    if (toggle) {
      const existing = contexts.pending().find(entry => entry.kind === "task" && entry.taskId === item.taskId);
      if (existing && !existing.pinned) {
        contexts.removeByKey(hayateContextKey(item));
        dialog.querySelector(".hayate-pick-feedback").textContent = "タスク #" + item.number + " をチャットから解除しました";
        return;
      }
    }
    if (contexts.pin(item, toggle) && toggle) {
      dialog.querySelector(".hayate-pick-feedback").textContent = "タスク #" + item.number +
        (link.hasAttribute("aria-current") ? " をチャットに追加しました" : " をチャットから解除しました");
    }
    if (!toggle) openContextModal(item, link);
  }
  dialog.addEventListener("click", event => {
    const pick = event.target.closest(".hayate-pick");
    const link = pick?.previousElementSibling || event.target.closest("a");
    if (!link || link.target === "_blank" || !dialog.open || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (link.matches(".hayate-result")) {
      event.preventDefault();
      openResult(link, Boolean(pick));
      return;
    }
    if (link.origin === location.origin && link.pathname === location.pathname && openChatDetail(link.hash, link)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!hasDraft()) return close();
    event.preventDefault();
    event.stopPropagation();
    const href = link.getAttribute("href");
    requestDismiss(() => {
      close();
      if (!href) return;
      if (href.startsWith("#")) location.hash = href;
      else location.assign(href);
    });
  });
  // Keep the composer above the virtual keyboard on browsers that only resize the visual viewport.
  let normalHeight = 0, lastWidth = 0, restGap, viewportFrame = 0;
  function fitViewport() {
    const {height, width, offsetTop, scale} = window.visualViewport;
    const layoutHeight = document.documentElement.clientHeight;
    dialog.style.setProperty("--ask-height", height+"px");
    dialog.style.setProperty("--ask-top", offsetTop+"px");
    if (scale > 1.02) return;
    if (Math.abs(width - lastWidth) > 60) {
      normalHeight = 0;
      restGap = undefined;
      dialog.removeAttribute("data-fitting");
    }
    lastWidth = width;
    normalHeight = Math.max(normalHeight, height, layoutHeight);
    const loss = normalHeight - height;
    const active = document.activeElement;
    const editing = phone.matches && (active === field ||
      Boolean(active?.matches?.("[data-live-text-input], .hayate-ctx-picker-search")) ||
      dialog.hasAttribute("data-fitting") || dialog.hasAttribute("data-keyboard"));
    dialog.toggleAttribute("data-keyboard", editing && loss > Math.max(96, normalHeight * .15));
    if (!editing || !loss) {
      dialog.removeAttribute("data-fitting");
      if (document.activeElement !== field || !phone.matches) restGap = undefined;
      return;
    }
    // Follow the viewport in both directions. Reclaim less than one pixel of
    // whitespace per pixel lost so the field never moves against the keyboard.
    if (restGap != null && !dialog.hasAttribute("data-conversation")) {
      dialog.style.setProperty("--ask-gap-bottom", Math.max(10, restGap - loss * .8)+"px");
      dialog.toggleAttribute("data-fitting", true);
    }
  }
  function scheduleFitViewport() {
    if (viewportFrame) return;
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = 0;
      if (dialog.open) fitViewport();
    });
  }
  if (window.visualViewport) {
    field.addEventListener("focus", () => {
      // Read once before the keyboard can change dvh and the height breakpoints.
      if (phone.matches && !dialog.hasAttribute("data-fitting")) {
        restGap = parseFloat(getComputedStyle(dialog).paddingBottom) + parseFloat(getComputedStyle(form).marginBottom);
      }
      fitViewport();
    });
    fitViewport();
    window.visualViewport.addEventListener("resize", scheduleFitViewport);
    window.visualViewport.addEventListener("scroll", scheduleFitViewport);
  }
  function lockProjectForSession() {
    if (selectedProject) return;
    projectPicker.close();
    selectedProject = projectPicker.value();
    if (selectedProject.id) {
      projectContext.replaceChildren(selectedProject.makeIcon(), selectedProject.name);
      projectContext.title = selectedProject.name;
      dialog.querySelector(".ask-data-info-panel").insertAdjacentHTML("beforeend",
        "<p>プロジェクトを変えるには、この相談を閉じて新しく始めてください。</p>");
      projectContext.hidden = false;
    }
  }
  // Share all conversation contexts (tasks and AI instructions) with the Live voice session.
  // Images stay visible in the dock as text-only references and are never uploaded over Live audio.
  const voiceContexts = () => contexts.pending();
  live = window.takaHayateLive?.createHayateLiveController({
    dialog,
    companion,
    screen,
    async getBoard() {
      if (!liveBoard.overview()) await liveBoard.initialRead();
      if (!sameSession()) return close();
      return liveBoard.overview();
    },
    getProjectId: () => selectedProject?.id ?? projectPicker.value()?.id ?? "",
    getSelection: voiceContexts,
    onOpenContextPicker: origin => contexts.openPicker({ byAt: false, tab: "task", manage: true, origin }),
    onSyncContext: () => contexts.syncDock(),
    onResult(result, captions, group) {
      if (!dialog.open) return;
      const data = liveBoard.overview();
      if (!data) return;
      if (!sameSession()) return close();
      if (!quick) bindBoard(data);
      lockProjectForSession();
      const currentContexts = voiceContexts();
      const targets = currentContexts.filter(item => item.kind === "task");
      if (result.tool === "propose_action" || result.tool === "propose_bulk") {
        if (!Array.isArray(result.taskIds) || result.taskIds.length !== targets.length ||
          targets.some((t, i) => t.taskId !== result.taskIds[i]) ||
          (result.tool === "propose_action" ? !hayateActionTarget(targets, result) : targets.length < 2)) {
          result = { answer: "選択が変わりました。対象を確認してもう一度お話しください。" };
        }
      }
      // A single spoken turn can trigger several calls, followed by a late transcript.
      // Keep every card and record the question and spoken explanation only once.
      if (!group.parts) {
        const parts = group.parts = [];
        let transcript;
        const turn = {
          question: captions.userText || "（音声会話）",
          get answer() {
            return [transcript, ...parts.map(part => part.answer)].filter(Boolean).join("\n");
          },
        };
        const prompt = chat.start(turn.question, false, [], currentContexts);
        history.push(turn);
        group.hasProposal = () => Boolean(answer.querySelector("button.hayate-task-row,.hayate-action-proposal:not([data-manual-edit])"));
        group.finish = (question, spoken) => {
          turn.question = hayateExcerpt(question, 10000);
          const text = prompt.querySelector(".hayate-prompt-text") || prompt;
          setChatText(text, turn.question);
          if (!spoken || parts.some(part => part.answer === spoken)) return;
          const unsupported = !group.hasProposal() && hayateRequestsConfirmation(spoken);
          if (unsupported) {
            if (answer.querySelector(".hayate-no-proposal")) return;
            spoken = hayateNoProposal(answer.querySelector(".hayate-edit-lookup,[data-manual-edit]"));
          }
          transcript = spoken;
          const summary = document.createElement("div");
          summary.className = "hayate-text hayate-live-summary";
          if (unsupported) summary.classList.add("hayate-no-proposal");
          setChatText(summary, spoken);
          answer.prepend(summary);
        };
      }
      const part = { answer: "" };
      group.parts.push(part);
      if (result.tool?.startsWith("propose_") || result.view) part.notify = captions.notify;
      const output = document.createElement("div");
      output.className = "hayate-live-result";
      answer.append(output);
      renderResult(output, result, part, currentContexts);
    },
    onTurn({ question: spokenQ, answer: spokenA }) {
      if (!dialog.open) return;
      const data = liveBoard.overview();
      if (!data) return;
      if (!sameSession()) return close();
      if (!quick) bindBoard(data);
      lockProjectForSession();
      chat.start(spokenQ, false, [], []);
      const turn = { question: spokenQ, answer: "" };
      showResult({ answer: spokenA }, turn, voiceContexts());
      history.push(turn);
    },
    onFallbackPtt() {
      field.focus();
    },
    onStateChange(next) {
      if (liveTrigger) liveTrigger.setAttribute("aria-pressed", String(next !== "idle"));
      if (next === "idle" || next === "confirm" || next === "connecting") contexts.closePicker(false);
      contexts.syncDock();
    },
    onNavigate: navigateFromContext,
  }) ?? null;
  if (liveTrigger) {
    liveTrigger.onclick = () => {
      if (!live) return;
      if (live.isActive()) live.stop();
      else live.open();
    };
  }
  const onNavigate = event => {
    if (event.newURL === returningToChat) {
      returningToChat = undefined;
      return;
    }
    requestDismiss(close);
  };
  window.addEventListener("hashchange", onNavigate);
  // Keep confirmation synchronous so queued sends cannot advance behind it.
  // Recreate the dialog only after its media, listeners and history are released.
  let restart;
  dialog.querySelector(".ask-new-chat").onclick = () => {
    if (!dialog.open || returning || composing || dialog.querySelector("dialog[open]")) return;
    const note = ["新しい会話を始めますか？", "今の会話は閉じ、未確定の案は引き継ぎません。保存済みのタスクや添付は残ります。"];
    if (hasDraft() || queued) note.push("未送信の下書きや添付の選択は失われます。");
    if (sending || waitingBoard) note.push("回答待ちと次の送信を終了します。送信済みの質問は取り消せません。");
    if (live?.isActive() || dialog.querySelector(".voice-active, .ask-voice-hold")) note.push("音声を停止します。");
    if (!window.confirm(note.join("\n"))) return;
    restart = { boardId: board, userId: liveBoard.currentUserId(), url: location.href };
    returning = true;
    close();
  };
  dialog.onclose = () => {
    orbVoiceCleanup?.(true);
    live?.stop({ silent: true });
    generation++;
    attachments.close();
    history.length = 0;
    summary = focus = undefined;
    cancelAnimationFrame(viewportFrame);
    viewportFrame = 0;
    window.visualViewport?.removeEventListener("resize", scheduleFitViewport);
    window.visualViewport?.removeEventListener("scroll", scheduleFitViewport);
    window.removeEventListener("hashchange", onNavigate);
    flight.forEach(animation => animation.cancel());
    dialog.remove();
    if (canRestartHayate(restart, liveBoard.boardId(), liveBoard.currentUserId(), location.href)) openHayate();
    else window.takaTodoFlight?.resumeLoading();
  };
  // Native dialog focus restoration needs a focusable origin even on touch.
  if (orb) orb.closest("a")?.focus({ preventScroll:true });
  dialog.showModal();
  const snapshot = liveBoard.overview();
  if (snapshot) showProjects(snapshot);
  else void Promise.resolve(liveBoard.initialRead()).then(() => showProjects(liveBoard.overview())).catch(() => {});
  if (consultation) {
    projectPicker.setValue(consultation.projectId || "");
    if (consultation.lockProject !== false) {
      form.querySelector("[data-project-choice] [role=combobox]").disabled = true;
    }
    let firstChip = null;
    for (const ctx of consultation.contexts || []) {
      const chipEl = contexts.add(ctx, { silent: true });
      if (!firstChip) firstChip = chipEl;
    }
    if (consultation.draft) field.value = consultation.draft;
    syncSubmit();
    if (!orb && firstChip && consultation.sourceRect) {
      flight = animateHayateContextFlight(dialog, firstChip, consultation.sourceRect);
    }
  }
  if (orb) {
    flight = animateHayate(dialog, orb, false, origin);
    if (flight.length) {
      form.inert = true;
      Promise.allSettled(flight.map(a => a.finished)).then(() => {
        if (returning) return;
        for (const animation of flight) animation.cancel();
        flight = [];
        dialog.querySelector(".ask-bird").style.removeProperty("animation-play-state");
        form.inert = false;
      });
    }
    if (shouldArmOrbVoiceHold(options?.holdPointer)) {
      const hold = options.holdPointer;
      const orbHoldAction = window.takaHayateLive?.resolveOrbHoldAction({
        liveAvailable: Boolean(liveBoard.overview()?.hayateUsesLiveVoice),
      }) ?? "ptt";
      const hasSpeechRecognition = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
      if (canStartOrbVoiceHold(orbHoldAction, Boolean(live), hasSpeechRecognition)) {
        const badge = document.createElement("aside");
        badge.className = "ask-voice-hold";
        badge.setAttribute("role", "status");
        badge.setAttribute("aria-live", "polite");
        badge.dataset.orbVoiceStage = "charging";
        badge.dataset.orbVoiceMode = orbHoldAction;
        badge.innerHTML = `<div class="ask-voice-hold__badge" aria-hidden="true">
            <svg class="ask-voice-hold__ring" viewBox="0 0 44 44">
              <circle cx="22" cy="22" r="20" pathLength="1" stroke-dasharray="1" stroke-dashoffset="0"/>
            </svg>
            <svg class="ask-voice-hold__mic" viewBox="0 0 24 24">
              <rect x="9" y="3" width="6" height="11" rx="3"/>
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3M8.5 21h7"/>
            </svg>
          </div>
          <div class="ask-voice-hold__copy">
            <strong>${orbHoldAction === "live" ? `押し続けて${escapeHtml(companion.name)}と音声会話` : "押し続けて音声入力"}</strong>
            <small>指を離すとそのまま文字入力できます</small>
          </div>`;
        dialog.dataset.orbVoiceHold = "active";
        dialog.append(badge);
        const events = new AbortController();
        let stage = "charging";
        let currentX = hold.x;
        let currentY = hold.y;
        const trackedTouchId =
          hold.pointerType === "touch" && Number.isInteger(hold.touchId) ? hold.touchId : null;
        let hasActiveTouch = trackedTouchId !== null;
        let timer = null;
        const cleanup = (abortActivePtt = false) => {
          if (stage === "done") return;
          const wasPtt = stage === "ptt";
          stage = "done";
          hasActiveTouch = false;
          clearTimeout(timer);
          timer = null;
          delete dialog.dataset.orbVoiceHold;
          badge.remove();
          events.abort();
          if (orbVoiceCleanup === cleanup) orbVoiceCleanup = null;
          if (abortActivePtt && wasPtt) voice?.abortPtt();
        };
        orbVoiceCleanup = cleanup;
        const abortCurrent = () => {
          if (stage === "ptt") voice?.endPtt(hold.id, true);
          else cleanup();
        };
        const handleMove = (x, y) => {
          currentX = x;
          currentY = y;
          if (stage === "charging") {
            if (classifyOrbVoiceHoldMove(currentX - hold.x, currentY - hold.y) === "cancel") cleanup();
          } else if (stage === "ptt") {
            voice?.movePtt(hold.id, currentX, currentY);
          }
        };
        const handleRelease = () => {
          if (stage === "ptt") voice?.endPtt(hold.id, false);
          else cleanup();
        };
        const findTrackedTouch = (list) => {
          if (trackedTouchId === null || !list) return null;
          for (const touch of list) {
            if (touch.identifier === trackedTouchId) return touch;
          }
          return null;
        };
        window.addEventListener("contextmenu", event => {
          event.preventDefault();
        }, { capture: true, signal: events.signal });
        window.addEventListener("touchstart", event => {
          if (event.touches.length > 1) {
            hasActiveTouch = false;
            abortCurrent();
          }
        }, { capture: true, passive: true, signal: events.signal });
        window.addEventListener("touchmove", event => {
          if (event.cancelable) event.preventDefault();
          const touch = findTrackedTouch(event.touches);
          if (touch) handleMove(touch.clientX, touch.clientY);
        }, { capture: true, passive: false, signal: events.signal });
        window.addEventListener("touchend", event => {
          if (trackedTouchId === null) return;
          if (findTrackedTouch(event.changedTouches) || event.touches.length === 0) {
            hasActiveTouch = false;
            handleRelease();
          }
        }, { capture: true, passive: true, signal: events.signal });
        window.addEventListener("touchcancel", event => {
          if (trackedTouchId === null) return;
          if (findTrackedTouch(event.changedTouches) || event.touches.length === 0) {
            hasActiveTouch = false;
            abortCurrent();
          }
        }, { capture: true, passive: true, signal: events.signal });
        window.addEventListener("pointerdown", event => {
          if (event.pointerType === "touch" && !event.isPrimary) {
            hasActiveTouch = false;
            abortCurrent();
          }
        }, { capture: true, signal: events.signal });
        window.addEventListener("pointermove", event => {
          if (event.pointerId !== hold.id) return;
          handleMove(event.clientX, event.clientY);
        }, { capture: true, signal: events.signal });
        window.addEventListener("pointerup", event => {
          if (event.pointerId !== hold.id) return;
          hasActiveTouch = false;
          handleRelease();
        }, { capture: true, signal: events.signal });
        window.addEventListener("pointercancel", event => {
          if (event.pointerId !== hold.id) return;
          if (!shouldCancelOrbVoiceHoldOnPointerCancel(hold, hasActiveTouch)) return;
          abortCurrent();
        }, { capture: true, signal: events.signal });
        document.addEventListener("visibilitychange", () => {
          if (document.hidden) abortCurrent();
        }, { signal: events.signal });
        window.addEventListener("blur", abortCurrent, { signal: events.signal });
        timer = setTimeout(() => {
          timer = null;
          if (stage !== "charging" || !dialog.open || returning || document.hidden) return cleanup();
          badge.remove();
          if (orbHoldAction === "live" && live) {
            form.inert = false;
            cleanup();
            window.takaPulse?.("hold");
            live.open();
            return;
          }
          const wasInert = form.inert;
          form.inert = false;
          const started = voice?.startPtt(hold.id, currentX, currentY, { onEnd: () => cleanup() });
          if (started) stage = "ptt";
          else {
            if (wasInert && flight.length && !returning) form.inert = true;
            cleanup();
          }
        }, ORB_VOICE_HOLD_MS);
      }
    }
  }
}

if (typeof document !== "undefined") {
  const existingAsk = document.querySelector("#ask-hayate");
  const ask = existingAsk || document.createElement("button");
  if (!existingAsk) {
    ask.id = "ask-hayate";
    ask.type = "button";
    ask.className = "header-shortcut";
    ask.setAttribute("aria-haspopup", "dialog");
    ask.dataset.companionLabel = "{name}に聞く";
    ask.dataset.companionTitle = "{name}に聞く";
    ask.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="9"/>
    <path d="M9.4 9a2.6 2.6 0 1 1 4.35 1.92c-1.03.9-1.75 1.1-1.75 2.58M12 16.75h.01"/>
  </svg>`;
  }
  const questionLabel = `${window.takaCompanion.current.name}に聞く`;
  ask.setAttribute("aria-label", questionLabel);
  ask.title = questionLabel;
  ask.onclick = () => openHayate();
  const orb = document.querySelector("nav .home-icon");
  orb.dataset.companionTitle = "長押しで{name}に聞く（押し続けて音声入力）";
  orb.title = `長押しで${questionLabel}（押し続けて音声入力）`;
  orb.insertAdjacentHTML("beforeend", `<svg class="ask-ring" viewBox="0 0 76 76">
    <circle cx="38" cy="38" r="36" pathLength="1" stroke-dasharray="1"/>
  </svg>`);
  if (!existingAsk) {
    document.querySelector(".header-actions #profile").before(ask);
  }
  if (window.__takaPendingAskHayate) {
    delete window.__takaPendingAskHayate;
    openHayate();
  }
  if (typeof liveBoard !== "undefined" && liveBoard?.isReady() && typeof renderTodo === "function") {
    // The deferred greeting refresh would replace the masked card mid-flight.
    if (!document.querySelector(".todo-perched-bird.pwa-startup-target")) renderTodo();
  }
}

function hayateReaction(data) {
  const groups = hayateGroups(data);
  const due = groups["今日の期限"].length;
  const done = groups["今日の完了"].length;
  if (due) return ["watch",`今日が期限の仕事が${due}件あります。`];
  if (done) return ["celebrate",`今日はもう${done}件、完了しました！`];
  return ["rest","新しい質問がここに届きます。"];
}
