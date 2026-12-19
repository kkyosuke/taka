// Local answers use the signed-in board. Only explicit confirmation sends a question to Gemini.
function hayateGroups({ tasks, today }) {
  const start = Date.parse(today + "T00:00:00+09:00");
  const hour = 3600000;
  const completed = (from, to) => tasks.filter(t => {
    const at = Date.parse(t.completedAt);
    return t.status === "completed" && at >= from && at < to;
  });
  const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  return {
    "昨日の完了": completed(start - 24 * hour, start),
    "明日の期限": tasks.filter(t => t.dueOn === tomorrow && !["cancelled", "completed"].includes(t.status)),
    "昨夜の完了": completed(start - 6 * hour, start + 6 * hour),
    "判断待ち": tasks.filter(t => t.pendingProposal || t.pendingFollowup ||
      (t.status === "waiting_for_input" && t.latestKind === "question")),
    "AIの停滞": tasks.filter(t => t.stalled || t.resumeOverdue),
    "今日の期限": tasks.filter(t => t.dueOn === today && !["cancelled", "completed"].includes(t.status)),
    "今日の完了": completed(start, start + 24 * hour),
    "AIの再開待ち": tasks.filter(awaitsAgentResume),
  };
}

function hayateSearch(data, input) {
  const q = input.normalize("NFKC").trim().toLowerCase();
  if (!q) return [];
  return data.tasks.filter(t => /^#\d+$/.test(q)
    ? "#" + t.number === q
    : [t.title, t.projectName, t.agentName, t.assignedAgentName].some(s => s?.normalize("NFKC").toLowerCase().includes(q)));
}

function hayateRoute(data, input, name = "ハヤテ") {
  const q = input.normalize("NFKC").trim().replace(/[。.!?、〜~\s]+$/u, "");
  const addressed = q.startsWith(name) ? q.slice(name.length).replace(/^[、,\s]*/, "") : q;
  if (/^(こんにちは|こんばんは|やあ|はじめまして|お疲れさま(?:です)?|お疲れ様(?:です)?|hello|hi)$/i.test(addressed))
    return { intent:"greeting", reply: (q.includes("こんばんは") ? "こんばんは" : "こんにちは") + "！" + name + "です。今日は何をお手伝いしましょうか？「今日の期限」や「判断待ち」もすぐに確認できますよ。" };
  if (/^(?:どうも)?(?:ありがとう(?:ございます|ございました)?|助かった|助かりました|サンキュー|thanks)$/i.test(addressed))
    return { intent:"greeting", reply: "どういたしまして！また気軽に声をかけてくださいね。" };
  const help = addressed === q ? q : addressed.replace(/^(?:に|は|の|って)[、,\s]*/, "");
  if (/^(?:何ができ|何が出来|なにができ|使い方|どう使|ヘルプ|help)|タスク.*(?:どうやって|作成方法|作り方|登録方法|追加方法|検索方法|探し方|作成するには|作るには|追加するには|検索するには)/i.test(help))
    return { intent:"help", reply: "「今日の期限」「判断待ち」「朝のレポート」で状況を確認できます。\n「資料を探して」や「#12」でタスクを検索できます。\n「資料を作成して」と頼んで、内容を確認してから「タスクを作成」を押すと登録できます。" };
  if (!data) return { kind: "loading" };
  if (hayateTopic(addressed) === "morning") return { kind: "morning" };
  const search = q.match(/^(?:検索|探す)[:\s]+(.+)$/) ||
    q.match(/^(.+?)(?:のタスク)?(?:を|で)?(?:探して|検索して|検索)(?:ください)?$/);
  if (search || /^#\d+$/.test(q)) return { label: "検索結果", items: hayateSearch(data, (search?.[1] ?? q).replace(/^「(.+)」$/, "$1")) };

  const topic = q.replace(/^(?:こんにちは|こんばんは|おはよう(?:ございます)?)[!\s、,]*/, "")
    .replace(/(?:タスク|仕事|一覧|は|を|って|が|ある|ありますか|何件|どれ|どうだった|見せて|教えて|ください|した|している|もの|の|\s)+$/, "");
  const intents = [
    [/^(昨夜|ゆうべ|昨日の夜|夜間)(の?完了|に?終わった)?$/, "昨夜の完了"],
    [/^(今日の?)?(判断|確認|返信|質問|承認)(待ち|が必要な)?$/, "判断待ち"],
    [/^(AIの?)?(止まっている|止まってる|停滞|滞っている|動いていない)$/i, "AIの停滞"],
    [/^(今日の?)?(期限|締切|締め切り)$/, "今日の期限"],
    [/^明日の?(期限|締切|締め切り)$/, "明日の期限"],
    [/^(今日の?)?(完了|終わった)$/, "今日の完了"],
    [/^昨日の?(完了|終わった)$/, "昨日の完了"],
    [/^(AIの?)?再開(待ち)?$/i, "AIの再開待ち"],
  ];
  const match = intents.find(([pattern]) => pattern.test(topic));
  if (match) return { label: match[1], items: hayateGroups(data)[match[1]] };
  const items = hayateSearch(data, input);
  return items.length ? { kind: "keyword", label: "検索結果", items } : { kind: "ask" };
}

function hayateLinks(items) {
  return items.map(t => `<a href="${link(t, "tasks")}"><span>#${t.number}</span>
    <strong>${escapeHtml(t.title)}</strong><span>›</span></a>`).join("");
}

function hayateTopic(text) {
  const q = text.normalize("NFKC").trim();
  if (/^おはよう(?:ございます)?[！!。 ]*$|^(朝の(レポート|まとめ|報告)|モーニングレポート)(?:を?(?:見せて|教えて|お願い|表示して)(?:ください)?)?[。!?]*$/.test(q)) return "morning";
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

// The rendered conversation is local to this dialog. Provider history uses
// the existing separate capped text buffer, never these UI nodes.
function hayateChat(dialog, section, answer) {
  const past = section.querySelector(".hayate-chat-history");
  const prompt = section.querySelector(".hayate-chat-prompt");
  const bird = dialog.querySelector(".ask-sky :is(img, .ask-bird)");
  let prior = "";
  let follow = true;
  const bottom = () => { section.scrollTop = section.scrollHeight; };
  section.addEventListener("scroll", () => {
    follow = section.scrollHeight - section.clientHeight - section.scrollTop < 36;
  }, { passive: true });
  const changes = new MutationObserver(() => { if (follow) bottom(); });
  changes.observe(answer, { childList: true, subtree: true, characterData: true });
  dialog.addEventListener("close", () => changes.disconnect(), { once: true });

  function start(text, retry) {
    if (!dialog.hasAttribute("data-conversation")) {
      const from = bird.getBoundingClientRect();
      dialog.dataset.conversation = "";
      section.hidden = false;
      const to = bird.getBoundingClientRect();
      if (!reducedMotion.matches && from.width && to.width) {
        const x = from.x + from.width / 2 - (to.x + to.width / 2);
        const y = from.y + from.height / 2 - (to.y + to.height / 2);
        const shift = bird.animate([
          { transform: `translate(${x}px,${y}px) scale(${from.width / to.width})` },
          { transform: "none" },
        ], { duration: 340, easing: "cubic-bezier(.2,.78,.26,1)" });
        shift.id = "hayate-chat-shift";
      }
    }
    if (prior && !retry && (prior !== text || !answer.querySelector(".hayate-task-confirm"))) {
      const turn = document.createElement("div");
      turn.className = "hayate-chat-turn";
      turn.append(prompt.cloneNode(true));
      const reply = answer.cloneNode(true);
      reply.className = "hayate-chat-reply";
      reply.removeAttribute("aria-live");
      // History keeps readable text/links, not stale approval or retry actions.
      reply.querySelectorAll("button, input, textarea, select, [hidden], [id]").forEach(node => {
        if (node.matches("[id]:not(button,input,textarea,select,[hidden])")) node.removeAttribute("id");
        else node.remove();
      });
      for (const node of reply.querySelectorAll(".hayate-answer, .hayate-task-confirm, .hayate-task-snapshot, [role=status]")) {
        node.classList.remove("hayate-answer", "hayate-task-confirm", "hayate-task-snapshot");
        if (node.getAttribute("role") === "status") node.removeAttribute("role");
      }
      if (reply.textContent.trim()) turn.append(reply);
      past.append(turn);
    }
    answer.replaceChildren();
    prompt.textContent = text;
    prior = text;
    delete section.dataset.editing;
    follow = true;
    bottom();
  }
  return { start };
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
    if (!enabled || !current || !dialog.open || liveBoard.boardId()!==board) return;
    const {route,nonce}=current;
    const device=kind==="intent"?current.device:undefined;
    return liveBoard.api("signal","POST",{consent:true,nonce,route,outcome,kind,device}).catch(()=>null);
  }
  function render() {
    root.innerHTML=enabled ? `<button type="button" data-stop>改善用の送信を停止</button>
      <div class="intent-rating"></div>` : `<small>この画面を閉じるまで、表示中と以降の判定・検索件数の区分・作成操作・画面幅区分・音声入力の有無・任意の評価を送ります。本文は含まず、90日間集計します。</small>
      <button type="button" data-enable>応答の改善に協力する（任意）</button>`;
    if (!enabled) {
      root.querySelector("button").onclick=()=>{ enabled=true; count(); render(); };
      return;
    }
    root.querySelector("[data-stop]").onclick=()=>{ enabled=false; render(); };
    const rating=root.querySelector(".intent-rating");
    if (current.rated) { rating.textContent="回答済み"; return; }
    rating.innerHTML='<button type="button" data-right>意図どおり</button><button type="button" data-wrong>意図と違う</button>';
    const rate=async outcome=>{
      const item=current;
      rating.textContent="送信中…";
      const result=await emit("feedback",outcome);
      if (current!==item) return;
      item.rated=!!result?.counted;
      rating.textContent=item.rated?"ご協力ありがとうございます":"評価を送信できませんでした。";
    };
    rating.querySelector("[data-right]").onclick=()=>rate(current.route==="keyword"?"search":current.route.replace(/^ai_/,""));
    rating.querySelector("[data-wrong]").onclick=()=>{
      rating.innerHTML="<small>本来の目的を選んでください（任意）</small>";
      for(const [intent,name] of Object.entries({greeting:"挨拶・お礼",help:"使い方",summary:"集計",search:"検索",create:"作成",ask:"相談"})){
        const button=document.createElement("button");
        button.type="button"; button.textContent=name;
        button.onclick=()=>rate(intent);
        rating.append(button);
      }
    };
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
      const field=dialog.querySelector("form input");
      const device=(innerWidth<768?"small":"large")+"_"+(field.dataset.dictated?"voice":"text");
      delete field.dataset.dictated;
      current={route,device,nonce:crypto.randomUUID(),outcome:items ? (items.length?"some":"zero") : "shown"};
      count();
      render();
      root.hidden=false;
    },
  };
}

function openHayate(orb = null) {
  const companion = window.takaCompanion.current;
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
      <h2 id="hayate-heading">${companion.name}に聞く</h2>
      <button type="button" aria-label="閉じる" autofocus>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>
      </button>
    </header>
    <div class="ask-sky" aria-hidden="true">
      <i></i><i></i><i></i><i></i>
      <img src="${companion.front}" alt="">
    </div>
    <section hidden tabindex="0" aria-label="会話の履歴">
      <div class="hayate-chat-history"></div>
      <p class="hayate-chat-prompt"></p>
      <div class="hayate-answer" aria-live="polite"></div>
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
  }
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const field = form.querySelector("input");
  const submit = form.querySelector("button");
  const section = dialog.querySelector("section");
  const answer = section.querySelector(".hayate-answer");
  const chat = hayateChat(dialog, section, answer);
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
      const shift = dialog.querySelector(".ask-bird").getAnimations().filter(a => a.id === "hayate-chat-shift");
      flight = returnTodoHayate(dialog, [...flight, ...shift]);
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
  const history = [];
  let board = liveBoard.boardId();
  let quick, consent, feedback;
  // A dialog may open while the first board read is still pending.
  function bindBoard(data) {
    board ??= data.boardId;
    if (data.hayateUsesGemini) {
      section.insertAdjacentHTML("beforeend", `<details hidden>
        <summary>Gemini に聞く</summary>
        <p>この質問、画面を開いてからの直近3往復（質問各500文字・回答各800文字まで）、更新順に最大20件のタスクの基本情報・説明・各タスクの直近3件の会話を Cloudflare AI Gateway 経由で Google に送ります。添付ファイルは含みません。</p>
        <button type="button" data-gemini>同意して質問を送る</button>
      </details>`);
      consent = section.querySelector("details");
      consent.querySelector("[data-gemini]").onclick = askGemini;
    }
    feedback = hayateFeedback(dialog, board);
    quick = installHayateQuick({ dialog, form, field, section, answer, consent, submit, board, feedback });
  }
  function remember() {
    const text = answer.innerText.trim();
    if (question && text) {
      history.push({ question: question.slice(0, 500), answer: text.slice(0, 800) });
      if (history.length > 3) history.shift();
    }
    field.value = question = "";
    syncSubmit();
  }
  function showTasks(label, items) {
    answer.innerHTML = `<h3>${escapeHtml(label)}　${items.length}件</h3>` +
      (label === "昨夜の完了" ? "<small>昨日18時〜今日6時（日本時間）</small>" : "") +
      (items.length ? hayateLinks(items) : "<p>該当するタスクはありません。タスク名や #番号でも探せます。</p>");
  }
  syncSubmit();
  field.oninput = () => {
    generation++;
    question = "";
    if (!field.value) delete field.dataset.dictated;
    quick?.edited();
    feedback?.clear();
    syncSubmit();
    if (consent) consent.open = false;
    if (dialog.hasAttribute("data-conversation")) section.dataset.editing = "";
    else {
      section.hidden = true;
      dialog.classList.remove("has-answer");
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (composing || form.inert || field.readOnly) return;
    const text = field.value.trim();
    if (!text) return field.focus();
    const retry = text === question;
    question = text;
    const ticket = ++generation;
    field.blur();
    chat.start(question, retry);
    dialog.classList.add("has-answer");
    if (consent) consent.hidden = true;
    const loading = !board && !liveBoard.boardId();
    if (loading) {
      const local = hayateRoute(null, question, companion.name);
      if (local.reply) {
        // Keep pre-board replies local. Don't attach them to a later account.
        answer.textContent = local.reply;
        delete field.dataset.dictated;
        field.value = question = "";
        syncSubmit();
        return;
      }
      answer.textContent = "ボードの読み込み後に回答します。";
      await liveBoard.initialRead();
      if (ticket !== generation || !dialog.open) return;
    }
    const data = liveBoard.overview();
    if (!data) {
      answer.textContent = "ボードを取得できません。読み込み後にもう一度送信してください。";
      return;
    }
    if (board && data.boardId !== board) {
      answer.textContent = "ボードが変わりました。画面を開き直してください。";
      return;
    }
    if (!quick) bindBoard(data);
    feedback.clear();
    const route = hayateRoute(data, question, companion.name);
    const followUp = history.length && consent && /^(?:それ|これ|その件|さっきの|先ほどの|今の話)/.test(question);
    if (route.reply) answer.textContent = route.reply;
    else if (route.kind === "morning") answer.innerHTML = morningText(data);
    else if ((route.kind === "ask" || route.kind === "keyword") && !followUp && quick.offer(question)) {
      feedback.show("create");
      question = "";
      return;
    } else if (route.items) showTasks(route.label, route.items);
    else if (question.length > 500) {
      answer.textContent = "自由質問は500文字以内でお願いします。";
      return;
    } else if (consent) {
      answer.replaceChildren();
      consent.hidden = false;
      consent.open = true;
      return;
    } else {
      answer.textContent = "今はGeminiに接続できません。「判断待ち」「今日の期限」や「資料を探して」のような質問にはここで答えられます。";
      return;
    }
    if (route.label==="検索結果") feedback.show(route.kind==="keyword"?"keyword":"search",route.items);
    else feedback.show(route.intent??"summary");
    // Keep a pending input editable. Never carry a pre-board question into Gemini history.
    if (!loading) remember();
  };
  async function askGemini(event) {
    const send = event.currentTarget;
    if (!question || question.length > 500 || question !== field.value.trim() || send.disabled ||
        consent.hidden || liveBoard.boardId() !== board) return;
    const ticket = ++generation;
    send.disabled = true;
    consent.hidden = true;
    section.scrollTop = 0;
    answer.textContent = `${companion.name}が確認しています…`;
    try {
      const result = await liveBoard.api("ask", "POST", { question, consent: true, ...(history.length ? { history } : {}) });
      if (ticket !== generation || !dialog.open || liveBoard.boardId() !== board) return;
      const data = liveBoard.overview();
      if (result.tool === "suggest_task") {
        if (!quick.offer(result.value, true)) throw new Error();
        feedback.show("ai_create");
        question = "";
        syncSubmit();
        return;
      }
      if (result.tool === "search_tasks") {
        const items=hayateSearch(data, result.value);
        showTasks("検索結果",items);
        feedback.show("ai_search",items);
      } else if (result.tool === "show_group") {
        showTasks(result.value, hayateGroups(data)[result.value]);
        feedback.show("ai_summary");
      } else if (result.answer) {
        answer.textContent = result.answer;
        feedback.show("ask");
      }
      else throw new Error();
      remember();
    } catch (error) {
      if (ticket === generation && dialog.open) {
        answer.textContent = "回答を取得できませんでした。もう一度お試しください。";
        if (error?.receipt) {
          const code = document.createElement("small");
          code.textContent = "お問い合わせ番号　" + error.receipt;
          const copy = document.createElement("button");
          copy.type = "button";
          copy.textContent = "番号をコピー";
          copy.onclick = async () => {
            try {
              await navigator.clipboard.writeText(error.receipt);
              copy.textContent = "コピーしました";
            } catch { copy.textContent = "上の番号を選択してください"; }
          };
          answer.append(code, copy);
        }
        consent.hidden = false;
      }
    } finally { send.disabled = false; }
  }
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
