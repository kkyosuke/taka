// Local answers use the signed-in board. Only explicit confirmation sends a question to Gemini.
function hayateGroups({ tasks, today }) {
  const start = Date.parse(today + "T00:00:00+09:00");
  const hour = 3600000;
  const completed = (from, to) => tasks.filter(t => {
    const at = Date.parse(t.completedAt);
    return t.status === "completed" && at >= from && at < to;
  });
  return {
    "昨夜の完了": completed(start - 6 * hour, start + 6 * hour),
    "判断待ち": tasks.filter(t => t.pendingProposal || t.pendingFollowup ||
      (t.status === "waiting_for_input" && t.latestKind === "question")),
    "AIの停滞": tasks.filter(t => t.stalled || t.resumeOverdue),
    "今日の期限": tasks.filter(t => t.dueOn === today && !["cancelled", "completed"].includes(t.status)),
    "今日の完了": completed(start, start + 24 * hour),
    "AIの再開待ち": tasks.filter(t => t.latestKind === "reply" && t.status === "waiting_for_input"),
  };
}

function hayateQuery(data, input) {
  const q = input.normalize("NFKC").trim().toLowerCase();
  const groups = hayateGroups(data);
  const intents = [
    [/昨夜|ゆうべ|昨日の夜|夜間/, "昨夜の完了"],
    [/判断|確認|返信|質問|承認/, "判断待ち"],
    [/止ま|停滞|滞っ|動いていない/, "AIの停滞"],
    [/期限|締切|締め切り/, "今日の期限"],
    [/完了|終わ/, "今日の完了"],
    [/再開/, "AIの再開待ち"],
  ];
  const match = intents.find(([pattern]) => pattern.test(q));
  if (match) return [match[1], groups[match[1]]];
  const items = data.tasks.filter(t => /^#\d+$/.test(q)
    ? "#" + t.number === q
    : [t.title, t.projectName, t.agentName, t.assignedAgentName].some(s => s?.normalize("NFKC").toLowerCase().includes(q)));
  return ["検索結果", q ? items : []];
}

function hayateLinks(items) {
  return items.map(t => `<a href="${link(t, "tasks")}"><span>#${t.number}</span>
    <strong>${escapeHtml(t.title)}</strong><span>›</span></a>`).join("");
}

function hayateTopic(text) {
  const q = text.normalize("NFKC").trim();
  if (/朝の(レポート|まとめ|報告)|モーニングレポート|おはよう/.test(q)) return "morning";
  return "tasks";
}

// The ordinary orb path stays reversible. Todo supplies the currently
// rendered scene position and measures again for its separate return path.
function animateHayate(dialog, orb, returning = false, originRect = null) {
  const bird = dialog.querySelector(".ask-bird");
  if (!bird || reducedMotion.matches || !phone.matches) return [];
  const home = originRect ?? orb.getBoundingClientRect();
  const end = bird.getBoundingClientRect();
  if (!home.width || !end.height) return [];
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
    return null;
  } finally {
    if (dialog) delete dialog.dataset.geometryProbe;
  }
}

function returnTodoHayate(dialog, flight) {
  const bird = dialog.querySelector(".ask-bird");
  const current = getComputedStyle(bird).transform;
  const accents = [...dialog.querySelectorAll("header, form, section:not([hidden]), .ask-weather, .ask-sparks")].map(node => {
    const style = getComputedStyle(node);
    return [node, { opacity: style.opacity, transform: style.transform, clipPath: style.clipPath }];
  });
  const wings = [...bird.querySelectorAll("use")].map(node => [node, getComputedStyle(node).transform]);
  flight.forEach(animation => animation.cancel());
  const home = todoHayateOrigin(dialog);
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

function openHayate(orb = null) {
  const companion = window.takaCompanion.current;
  const fromScene = !!orb && !detailIsOpen() &&
    !!document.querySelector("#page-todo:not([hidden]), #page-settings:not([hidden]) [data-settings-companion-anchor]");
  const origin = fromScene ? todoHayateOrigin() : null;
  const dialog = document.createElement("dialog");
  dialog.className = "hayate-ask";
  dialog.setAttribute("aria-labelledby", "hayate-heading");
  dialog.innerHTML = `<header>
      <h2 id="hayate-heading">${companion.name}に聞く</h2>
      <button type="button" aria-label="閉じる" autofocus>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>
      </button>
    </header>
    <div class="ask-sky" aria-hidden="true">
      <i></i><i></i><i></i><i></i>
      <img src="${companion.front}" alt="">
    </div>
    <section hidden>
      <div class="hayate-answer" aria-live="polite"></div>
      ${liveBoard.hayateUsesGemini() ? `<details>
        <summary>Gemini に聞く</summary>
        <p>この質問と、更新順に最大20件のタスクの基本情報・説明・各タスクの直近3件の会話を Cloudflare AI Gateway 経由で Google に送ります。添付ファイルは含みません。</p>
        <button type="button" data-gemini>同意して質問を送る</button>
      </details>` : ""}
    </section>
    <form>
      <label>
        <input required maxlength="10000" aria-label="${companion.name}へのメッセージ" enterkeyhint="send" autocomplete="off">
      </label>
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
    dialog.insertAdjacentHTML("afterbegin", '<div aria-hidden="true" class="ask-weather"><div class="ask-trail"></div></div>');
  }
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const field = form.querySelector("input");
  const submit = form.querySelector("button");
  const section = dialog.querySelector("section");
  const answer = section.querySelector(".hayate-answer");
  const consent = section.querySelector("details");
  const send = section.querySelector("[data-gemini]");
  if (orb) {
    submit.removeAttribute("aria-label");
    submit.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 10 22 2l-8 20-3-9ZM11 13 22 2"/></svg>送信`;
  }
  const close = () => dialog.close();
  let flight = [];
  let returning = false;
  function dismiss() {
    if (returning) return;
    if (!orb || reducedMotion.matches) return close();
    returning = true;
    generation++;
    form.inert = section.inert = true;
    if (fromScene) {
      field.blur();
      flight = returnTodoHayate(dialog, flight);
    } else if (flight.length) {
      for (const animation of flight) animation.reverse();
    } else {
      flight = animateHayate(dialog, orb, true);
    }
    Promise.allSettled(flight.map(a => a.finished)).then(close);
  }
  dialog.querySelector("header button").onclick = dismiss;
  dialog.oncancel = event => {
    event.preventDefault();
    dismiss();
  };
  enableVoice(field, form);
  submit.before(form.querySelector(".voice-button"));
  // Do not consume the native Enter key while the IME confirms a candidate.
  let composing = false;
  function syncSubmit() {
    submit.disabled = field.readOnly || composing || !field.value.trim();
  }
  field.addEventListener("compositionstart", () => {
    composing = true;
    syncSubmit();
  });
  field.addEventListener("compositionend", () => {
    composing = false;
    syncSubmit();
  });
  let generation = 0;
  let question = "";
  const quick = installHayateQuick({ dialog, form, field, section, answer, consent, submit });
  syncSubmit();
  field.oninput = () => {
    generation++;
    question = "";
    quick.edited();
    syncSubmit();
    if (consent) consent.open = false;
    section.hidden = true;
    dialog.classList.remove("has-answer");
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (composing || form.inert || field.readOnly) return;
    question = field.value.trim();
    if (!question) return field.focus();
    generation++;
    if (quick.offer(question)) { question = ""; return; }
    field.blur();
    section.hidden = false;
    section.scrollTop = 0;
    dialog.classList.add("has-answer");
    const data = liveBoard.overview();
    if (consent) {
      consent.open = false;
      consent.hidden = !data || question.length > 500;
    }
    if (!data) {
      answer.textContent = "ボードを取得できません。時間をおいてもう一度お試しください。";
      return;
    }
    const topic = hayateTopic(question);
    if (topic === "morning") {
      answer.innerHTML = morningText(data);
      return;
    }
    const [label, items] = hayateQuery(data, question);
    if (label === "検索結果" && !items.length && consent && !consent.hidden) {
      answer.replaceChildren();
      consent.open = true;
      return;
    }
    answer.innerHTML = `<h3>${label}　${items.length}件</h3>` +
      (label === "昨夜の完了" ? "<small>昨日18時〜今日6時（日本時間）</small>" : "") +
      (items.length ? hayateLinks(items) : "<p>該当するタスクはありません。タスク名や #番号でも探せます。</p>");
  };
  if (send) send.onclick = async () => {
    if (!question || question.length > 500 || question !== field.value.trim() || send.disabled) return;
    const ticket = ++generation;
    send.disabled = true;
    consent.hidden = true;
    section.scrollTop = 0;
    answer.textContent = `${companion.name}が確認しています…`;
    try {
      const result = await liveBoard.api("ask", "POST", { question, consent: true });
      if (ticket === generation) answer.textContent = result.answer;
    } catch {
      if (ticket === generation) {
        answer.textContent = "回答を取得できませんでした。もう一度お試しください。";
        consent.hidden = false;
      }
    } finally { send.disabled = false; }
  };
  dialog.addEventListener("click", e => { if (e.target.closest("a")) close(); });
  // Keep the composer above the virtual keyboard on browsers that only resize the visual viewport.
  function fitViewport() {
    dialog.style.setProperty("--ask-height", window.visualViewport.height+"px");
    dialog.style.setProperty("--ask-top", window.visualViewport.offsetTop+"px");
  }
  if (window.visualViewport) {
    fitViewport();
    window.visualViewport.addEventListener("resize", fitViewport);
    window.visualViewport.addEventListener("scroll", fitViewport);
  }
  window.addEventListener("hashchange", close);
  dialog.onclose = () => {
    generation++;
    window.visualViewport?.removeEventListener("resize", fitViewport);
    window.visualViewport?.removeEventListener("scroll", fitViewport);
    window.removeEventListener("hashchange", close);
    flight.forEach(animation => animation.cancel());
    dialog.remove();
  };
  dialog.showModal();
  if (orb) {
    flight = animateHayate(dialog, orb, false, origin);
    if (flight.length) {
      form.inert = true;
      Promise.allSettled(flight.map(a => a.finished)).then(() => {
        if (returning) return;
        for (const animation of flight) animation.cancel();
        flight = [];
        form.inert = false;
      });
    }
  }
}

if (typeof document !== "undefined") {
  const ask = document.createElement("button");
  ask.id = "ask-hayate";
  ask.type = "button";
  ask.className = "header-shortcut";
  ask.setAttribute("aria-haspopup", "dialog");
  ask.dataset.companionLabel = "{name}に聞く";
  ask.dataset.companionTitle = "{name}に聞く";
  const questionLabel = `${window.takaCompanion.current.name}に聞く`;
  ask.setAttribute("aria-label", questionLabel);
  ask.title = questionLabel;
  ask.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="9"/>
    <path d="M9.4 9a2.6 2.6 0 1 1 4.35 1.92c-1.03.9-1.75 1.1-1.75 2.58M12 16.75h.01"/>
  </svg>`;
  ask.onclick = () => openHayate();
  const orb = document.querySelector("nav .home-icon");
  orb.dataset.companionTitle = "長押しで{name}に聞く";
  orb.title = `長押しで${questionLabel}`;
  orb.insertAdjacentHTML("beforeend", `<svg class="ask-ring" viewBox="0 0 76 76">
    <circle cx="38" cy="38" r="36" pathLength="1" stroke-dasharray="1"/>
  </svg>`);
  document.querySelector(".header-actions .mcp-link").before(ask);
}

function hayateReaction(data) {
  const groups = hayateGroups(data);
  const due = groups["今日の期限"].length;
  const done = groups["今日の完了"].length;
  if (due) return ["watch",`今日が期限の仕事が${due}件あります。`];
  if (done) return ["celebrate",`今日はもう${done}件、完了しました！`];
  return ["rest","新しい質問がここに届きます。"];
}
