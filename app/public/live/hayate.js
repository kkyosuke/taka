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

function todayHighlights(data) {
  const start = Date.parse(data.today + "T00:00:00+09:00");
  const changed = data.tasks.filter(t => Date.parse(t.updatedAt) >= start &&
    Date.parse(t.updatedAt) < start + 86400000).sort((a,b) => Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
  const projects = new Map();
  for (const task of changed) {
    const key = task.projectId || "";
    if (!projects.has(key)) projects.set(key, []);
    projects.get(key).push(task);
  }
  return projects;
}

function highlightsView(data) {
  const groups = todayHighlights(data);
  if (!groups.size) return "<p>今日更新されたタスクはありません。</p>";
  return "<h3>今日のハイライト</h3>" + [...groups.values()].map(tasks => {
    const done = tasks.filter(t => t.status === "completed").length;
    return `<h4>${escapeHtml(tasks[0].projectName || "タグなし")}　更新${tasks.length}件・完了${done}件</h4>` +
      tasks.map(t => `<a href="${link(t,"tasks")}"><span>${formatTime(t.updatedAt).slice(-5)}</span>
      <strong>${escapeHtml(t.title)}</strong><span>${escapeHtml(t.latestKind === "reply" ? "再開待ち" : states[findTask(t.id).k][0])}</span></a>`).join("");
  }).join("");
}

function hayateTopic(text) {
  const q = text.normalize("NFKC").trim();
  if (/ハイライト|はいらいと|今日の更新|今日のまとめ/.test(q)) return "highlights";
  if (/朝の(レポート|まとめ|報告)|モーニングレポート|おはよう/.test(q)) return "morning";
  return "tasks";
}

function openHayate() {
  const dialog = document.createElement("dialog");
  dialog.className = "hayate-ask";
  dialog.setAttribute("aria-labelledby", "hayate-heading");
  dialog.innerHTML = `<header>
      <h2 id="hayate-heading">ハヤテに聞く</h2>
      <button type="button" aria-label="閉じる" autofocus>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>
      </button>
    </header>
    <div class="ask-sky" aria-hidden="true">
      <i></i><i></i><i></i><i></i>
      <img src="/brand/mascot.svg" alt="">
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
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12Z"/></svg>
        <input required maxlength="500" aria-label="ハヤテへの質問" enterkeyhint="send" autocomplete="off">
      </label>
      <button type="submit" aria-label="質問する" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>
      </button>
    </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const field = form.querySelector("input");
  const submit = form.querySelector("button");
  const section = dialog.querySelector("section");
  const answer = section.querySelector(".hayate-answer");
  const consent = section.querySelector("details");
  const send = section.querySelector("[data-gemini]");
  const close = () => dialog.close();
  dialog.querySelector("header button").onclick = close;
  enableVoice(field, form);
  let generation = 0;
  let question = "";
  field.oninput = () => {
    generation++;
    question = "";
    submit.hidden = !field.value.trim();
    if (consent) consent.open = false;
    section.hidden = true;
    dialog.classList.remove("has-answer");
  };
  form.onsubmit = event => {
    event.preventDefault();
    question = field.value.trim();
    if (!question) return field.focus();
    generation++;
    field.blur();
    section.hidden = false;
    section.scrollTop = 0;
    dialog.classList.add("has-answer");
    const data = liveBoard.overview();
    if (consent) {
      consent.open = false;
      consent.hidden = !data;
    }
    if (!data) {
      answer.textContent = "ボードを取得できません。時間をおいてもう一度お試しください。";
      return;
    }
    const topic = hayateTopic(question);
    if (topic !== "tasks") {
      answer.innerHTML = topic === "morning" ? morningText(data) : highlightsView(data);
      return;
    }
    const [label, items] = hayateQuery(data, question);
    if (label === "検索結果" && !items.length && consent) {
      answer.replaceChildren();
      consent.open = true;
      return;
    }
    answer.innerHTML = `<h3>${label}　${items.length}件</h3>` +
      (label === "昨夜の完了" ? "<small>昨日18時〜今日6時（日本時間）</small>" : "") +
      (items.length ? hayateLinks(items) : "<p>該当するタスクはありません。タスク名や #番号でも探せます。</p>");
  };
  if (send) send.onclick = async () => {
    if (!question || question !== field.value.trim() || send.disabled) return;
    const ticket = ++generation;
    send.disabled = true;
    consent.hidden = true;
    section.scrollTop = 0;
    answer.textContent = "ハヤテが確認しています…";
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
    dialog.remove();
  };
  dialog.showModal();
}

if (typeof document !== "undefined") {
  const ask = document.createElement("button");
  ask.id = "ask-hayate";
  ask.setAttribute("aria-label", "ハヤテに聞く");
  ask.title = "ハヤテに聞く";
  ask.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 19H4l1-4A9 8 0 1 1 8 19Z"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2L12 12v1m0 2v1"/></svg>`;
  ask.onclick = openHayate;
  document.querySelector(".header-actions .mcp-link").before(ask);
}

function hayateReaction(data) {
  const groups = hayateGroups(data);
  const stalled = groups["AIの停滞"].length;
  const due = groups["今日の期限"].length;
  const done = groups["今日の完了"].length;
  if (stalled) return ["watch",`進み具合が気になる仕事が${stalled}件あります。`];
  if (due) return ["watch",`今日が期限の仕事が${due}件あります。`];
  if (done) return ["celebrate",`今日はもう${done}件、完了しました！`];
  return ["rest","新しい質問がここに届きます。"];
}
