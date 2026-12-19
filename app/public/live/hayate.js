// A read-only view over the signed-in board. No prompts leave this page.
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

function openHayate() {
  const dialog = document.createElement("dialog");
  dialog.className = "hayate-panel";
  dialog.setAttribute("aria-labelledby", "hayate-heading");
  dialog.innerHTML = `<div class="hayate-top"><img src="/brand/icon.svg" alt="" width="36">
    <h2 id="hayate-heading">ハヤテに聞く</h2><button type="button" aria-label="閉じる" autofocus>×</button></div>
    <p>定番の質問はこの画面だけで集計します。</p>
    <div class="hayate-choices"><button type="button" data-highlights>今日のハイライト</button><button type="button" data-morning>朝のレポート</button></div>
    <form><input required maxlength="500" aria-label="ハヤテへの質問" placeholder="例　止まっている仕事は？"><button>検索</button></form>
    ${liveBoard.hayateUsesGemini() ? `<details><summary>Gemini に自由に質問する</summary>
      <p>上の質問と、更新順に最大20件のタスクの基本情報・説明・直近3件の会話を Cloudflare AI Gateway 経由で Google に送ります。機密情報にご注意ください。添付ファイルは含みません。</p>
      <button type="button" data-gemini>同意して質問を送る</button></details>` : ""}
    <div class="hayate-answer" aria-live="polite"></div>`;
  document.body.append(dialog);
  dialog.querySelector("button").onclick = () => dialog.close();
  const field = dialog.querySelector("input");
  const answer = dialog.querySelector(".hayate-answer");
  let generation = 0;
  dialog.querySelector("[data-morning]").onclick = () => {
    generation++;
    const snapshot = liveBoard.overview();
    if (snapshot) answer.innerHTML = morningText(snapshot);
    for (const b of dialog.querySelectorAll(".hayate-choices button"))
      b.setAttribute("aria-pressed", String(b.hasAttribute("data-morning")));
  };
  dialog.querySelector("[data-highlights]").onclick = () => {
    generation++;
    const data = liveBoard.overview();
    if (data) answer.innerHTML = highlightsView(data);
    for (const b of dialog.querySelectorAll(".hayate-choices button"))
      b.setAttribute("aria-pressed", String(b.hasAttribute("data-highlights")));
  };
  const send = dialog.querySelector("[data-gemini]");
  if (send) send.onclick = async () => {
    if (!field.value.trim()) return field.focus();
    const ticket = ++generation;
    send.disabled = true;
    answer.textContent = "ハヤテが確認しています…";
    try {
      const result = await liveBoard.api("ask", "POST", { question: field.value, consent: true });
      if (ticket === generation) answer.textContent = result.answer;
    } catch {
      if (ticket === generation) answer.textContent = "回答を取得できませんでした。定番の質問や検索をお試しください。";
    } finally { send.disabled = false; }
  };
  function ask(q) {
    generation++;
    const data = liveBoard.overview();
    if (!data) {
      answer.textContent = "ボードを取得できません。時間をおいてもう一度お試しください。";
      return;
    }
    const [label, items] = hayateQuery(data, q);
    answer.innerHTML = `<h3>${label}　${items.length}件</h3>` +
      (label === "昨夜の完了" ? "<small>昨日18時〜今日6時（日本時間）</small>" : "") +
      (items.length ? hayateLinks(items) : "<p>該当するタスクはありません。質問ボタンやタスク名、#番号でも探せます。</p>");
    for (const button of dialog.querySelectorAll(".hayate-choices button"))
      button.setAttribute("aria-pressed", String(button.textContent === label));
  }
  const data = liveBoard.overview();
  if (data) for (const key of Object.keys(hayateGroups(data))) {
    const button = document.createElement("button");
    button.textContent = key;
    button.onclick = () => { field.value = ""; ask(key); };
    dialog.querySelector(".hayate-choices").append(button);
  }
  dialog.querySelector("form").onsubmit = e => { e.preventDefault(); ask(field.value); };
  const close = () => dialog.close();
  dialog.addEventListener("click", e => { if (e.target.closest("a")) close(); });
  window.addEventListener("hashchange", close);
  dialog.onclose = () => { window.removeEventListener("hashchange", close); dialog.remove(); };
  ask("判断待ち");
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
