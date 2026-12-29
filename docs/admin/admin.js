const $ = (selector) => document.querySelector(selector);
const icons = {
  dashboard: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  users:
    "M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M3 20v-1a7 5 0 1 1 14 0v1M17 4q6 4 0 8m2 3q3 1 3 5",
  tasks: "M10 6h11M10 12h11M10 18h11M3 5l2 2 3-4M3 11l2 2 3-4M3 17l2 2 3-4",
  agents:
    "M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2M12 7V3m-1 0h2M8 12v2m8-2v2M10 17h4",
  logs: "M5 3h10l5 5v13H5zM14 3v6h6M9 13h7m-7 4h5",
  announcements: "M3 9h5l12-5v16L8 15H3zM5 15l2 6h4l-2-6M8 9v6",
  support: "M3 5h18v14H3zM3 6l9 7 9-7",
  operators: "M12 2l9 4v6q-1 7-9 10-8-3-9-10V6zM8 12l3 3 5-6",
  collapse: "M4 3h16q1 0 1 1v16q0 1-1 1H4q-1 0-1-1V4q0-1 1-1M9 3v18",
  next: "M9 6l6 6-6 6",
  prev: "M15 6l-6 6 6 6",
  plus: "M12 5v14M5 12h14",
  edit: "M4 20l4-1L21 6l-3-3L5 16zM15 6l3 3",
  view: "M2 12q10-16 20 0-10 16-20 0M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  close: "M6 6l12 12M18 6 6 18",
  search: "M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0M16 16l5 5",
};
const icon = (k) =>
  `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[k]}"/></svg>`;
const pages = {
  dashboard: "ダッシュボード",
  users: "ユーザー管理",
  logs: "システムログ",
  announcements: "お知らせ管理",
  support: "お問い合わせ管理",
  operators: "運営者管理",
};
const descriptions = {
  users: "ユーザーを検索して利用状況や退会状況を確認できます。",
  logs: "API・認証エラーと運営者の操作履歴を確認できます。",
  announcements: "メンテナンスや新機能の案内を作成・公開できます。",
  support: "お問い合わせを検索し、詳細の確認や返信ができます。",
  operators: "管理画面を利用するメンバーと権限を管理できます。",
};
const metrics = ["ユーザー数", "タスク数", "AI 接続数"];
const colors = ["#235fe8", "#009e91", "#815bec", "#f5b52b"];
const roles = {
  管理者: "すべての管理操作と運営者の権限設定",
  編集者: "ユーザーの利用停止・解除とお知らせの編集・公開",
  閲覧者: "各画面の閲覧のみ",
};
const kinds = ["メンテナンス", "新機能", "お知らせ"];
const main = $("main"),
  modal = $("dialog");
const hosted = document.body.hasAttribute("data-hosted");
const store = hosted ? adminLive : demo;
const currentRole = () => store.actor?.role ?? document.body.dataset.role;
const canEdit = () => !hosted || ["admin", "editor"].includes(currentRole());
const canManage = () => !hosted || currentRole() === "admin";
const url = (key) =>
  hosted ? "/_admin" + (key === "dashboard" ? "" : "/" + key) : "#" + key;
const number = (n) => n.toLocaleString("ja-JP");
const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const options = (values, chosen) =>
  values
    .map((v) => `<option ${v === chosen ? "selected" : ""}>${v}</option>`)
    .join("");
const tabs = (name, items, selected) =>
  `<div class="tabs">${items.map((v, i) => `<button data-${name}="${i}" aria-pressed="${i === selected}">${v}</button>`).join("")}</div>`;
const tags = {
  未返信: "amber",
  返信済み: "teal",
  利用中: "teal",
  利用停止: "rose",
  公開中: "teal",
  下書き: "amber",
  監査ログ: "indigo",
  APIエラー: "rose",
  認証エラー: "amber",
  管理者: "indigo",
  編集者: "violet",
  新機能: "indigo",
  メンテナンス: "amber",
};
const badge = (s, dot = false) =>
  `<span class="${dot ? "status" : "tag"} ${tags[s] || ""}">${s}</span>`;
const person = (p, i) =>
  `<div class="person"><span class="avatar ${["indigo", "violet", "teal", "amber"][i % 4]}">${esc(Array.from(p.name)[0])}</span><div><b>${esc(p.name)}</b><small>${esc(p.email)}</small></div></div>`;
const button = (key, label, i = "", style = "text") =>
  `<button class="${style}" data-action="${key}" data-id="${i}">${label}</button>`;
const rowAction = (key, name, label, i) =>
  `<button class="row-action" data-action="${key}" data-id="${i}" aria-label="${label}" title="${label}">${icon(name)}</button>`;
const messageRow = (head, message) =>
  `<tr><td class="empty" colspan="${head.length}"><div>${message}</div></td></tr>`;
const table = (head, rows) =>
  `<div class="table-scroll"><table><thead><tr>${head.map((t) => `<th scope="col">${t}</th>`).join("")}</tr></thead>
  <tbody>${rows.join("") || messageRow(head, "該当するデータがありません。" + button("clear", "絞り込みを解除"))}</tbody></table></div>`;
let page,
  metric = 0,
  period = 30,
  filter = 0,
  query = "",
  pageNo = 1;

function route() {
  const slug = hosted
    ? location.pathname.split("/")[2]
    : location.hash.slice(1);
  page = Object.hasOwn(pages, slug) ? slug : "dashboard";
  modal.close();
  pageNo = 1;
  filter = 0;
  query = "";
  document.title = pages[page] + " | taka Admin";
  $("#current").textContent = pages[page];
  document.querySelectorAll("[data-page]").forEach((a) => {
    a.href = url(a.dataset.page);
    if (a.dataset.page === page) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  const params = new URLSearchParams(location.search);
  if (page === "support") {
    pageNo = Math.min(500, Math.max(1, Number.parseInt(params.get("page"), 10) || 1));
    query = (params.get("q") || "").slice(0, 128);
    filter = ["", "open", "replied"].indexOf(params.get("filter") || "");
    if (filter < 0) filter = 0;
    if (params.has("sender") && params.has("id"))
      void supportDetail(params.get("sender"), params.get("id"));
  }
  if (hosted) store.load();
  else render();
  window.scrollTo(0, 0);
}
function listAction() {
  return (
    page === "announcements" && canEdit()
      ? button("write", icon("plus") + "お知らせを作成", "", "action")
      : page === "operators" && canManage()
        ? button("operator", icon("plus") + "運営者を追加", "", "action")
        : hosted && page === "users" && canManage()
          ? button("createUser", icon("plus") + "アカウントを作成", "", "action")
          : ""
  );
}
function render() {
  if (page === "dashboard") {
    dashboard();
    return;
  }
  main.innerHTML = `<div class="titlebar"><div><h1>${pages[page]}</h1><p>${descriptions[page]}</p></div><div class="page-action">${listAction()}</div></div>
 <section><div class="filters">
 <label class="search">${icon("search")}<input type="search" value="${esc(query)}" aria-label="検索" maxlength="128" placeholder="${config[page].search}"></label>
 ${tabs("filter", config[page].types, filter)}
 <div class="count" role="status"></div></div><div id="results"></div></section>`;
  if (!hosted) updateTable();
}
function syncTabs(name, selected) {
  main.querySelectorAll(`button[data-${name}]`).forEach((button) => {
    button.setAttribute("aria-pressed", Number(button.dataset[name]) === selected);
  });
}
function syncFilters() {
  const input = main.querySelector('input[type="search"]');
  if (input.value !== query) input.value = query;
  syncTabs("filter", filter);
}
function syncListAction() {
  $(".page-action").innerHTML = listAction();
}
function statusTable(head, failed = false, retry = true) {
  if (!failed && window.takaLoading) {
    return `<span class="taka-sr-only" role="status">読み込んでいます…</span>${table(head, [window.takaLoading.adminTableRows(head.length, 4)])}`;
  }
  const status = failed ? "管理情報を取得できませんでした。" : "読み込んでいます…";
  return table(head, [
    messageRow(head, `<span role="${failed ? "alert" : "status"}">${status}</span>${failed && retry ? button("retry", "再読み込み") : ""}`),
  ]);
}
function listStatus(failed = false) {
  syncFilters();
  $(".count").textContent = failed ? "取得失敗" : "取得中…";
  const results = $("#results");
  results.setAttribute("aria-busy", String(!failed));
  results.innerHTML = statusTable(config[page].head, failed);
}
function showToast(message, options = {}) {
  window.takaToast?.show(message, { source: "admin", ...options });
}

// The chart uses the same totals as the user list and simulates earlier snapshots.
function series(key) {
  if (hosted) return store.series[key].slice(-period);
  const total = store.users.reduce(
    (sum, u) => sum + [1, u.tasks, u.agents][key],
    0,
  );
  return Array.from({ length: period }, (_, i) => {
    const d = period - 1 - i;
    const wave =
      Math.sin(d * 1.2) + Math.sin(d * 0.58) + Math.sin(d * 2.4) * 0.4;
    if (key === 0)
      return total - store.registrations.slice(0, d).reduce((a, b) => a + b, 0);
    return Math.round(total * (1 - d * [0, 0.006, 0.004][key] + wave * 0.009));
  });
}
const pathFor = (points) =>
  points.map(([x, y], i) => (i ? `L${x},${y}` : `M${x},${y}`)).join("");
function gradient(id, c) {
  return `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop stop-color="${c}" stop-opacity=".19"/><stop offset="1" stop-color="${c}" stop-opacity=".01"/></linearGradient></defs>`;
}
function stat(title, k, ready = true) {
  const label = `<div class="stat-label"><span class="tile" style="--tint:${colors[k]}">${icon(["users", "tasks", "agents"][k])}</span>${title}</div>`;
  if (!ready) {
    if (window.takaLoading) {
      return `<div class="stat panel">${label}<strong aria-hidden="true">${window.takaLoading.bar("54%", 32, "taka-sk--strong")}</strong><div class="growth" aria-hidden="true">${window.takaLoading.bar("64%", 14)}</div></div>`;
    }
    return `<div class="stat panel">${label}<strong>—</strong><div class="growth">期間初日比 —</div></div>`;
  }
  const s = series(k),
    low = Math.min(...s),
    high = Math.max(...s);
  const points = s.map((v, j) => [
    (j * 114) / (s.length - 1),
    44 - ((v - low) / Math.max(1, high - low)) * 39,
  ]);
  const d = pathFor(points);
  const growth = s[0] ? (s.at(-1) / s[0] - 1) * 100 : null;
  const delta =
    growth === null
      ? "+" + number(s.at(-1))
      : (growth < 0 ? "↘ " : growth > 0 ? "↗ " : "") +
        growth.toFixed(1) +
        "%";
  return `<div class="stat panel">${label}
 <strong>${number(s.at(-1))}</strong><div class="growth"><b>${delta}</b>期間初日比</div>
 <svg class="spark" viewBox="0 0 116 52" aria-hidden="true" preserveAspectRatio="none">${gradient("g" + k, colors[k])}
 <path d="${d} V52H0Z" fill="url(#g${k})"/><path d="${d}" stroke="${colors[k]}" fill="none" stroke-linejoin="round" stroke-width="2.4"/></svg></div>`;
}
function distribution(ready = true) {
  const labels = ["Codex", "Claude Code", "Gemini CLI", "その他"];
  if (!ready)
    return `<div class="ring" style="background:#eaf0fa"><div><b>—</b><small>合計</small></div></div>
 ${labels.map((label, i) => `<div class="legend"><i class="dot" style="color:${colors[i]}"></i>${label}<b>—</b><small>—</small></div>`).join("")}`;
  const total = series(2).at(-1);
  const portions = hosted
    ? store.portions.map((n) => (total ? n / total : 0))
    : [0.42, 0.31, 0.19, 0.08];
  let start = 0,
    remain = total;
  const ring = portions.map((v, i) => {
    if (!v) return "";
    const stop = start + v * 100;
    const seg = `${colors[i]} ${start}% ${stop - Math.min(0.42, v * 50)}%,white ${stop - Math.min(0.42, v * 50)}% ${stop}%`;
    start = stop;
    return seg;
  });
  return `<div class="ring" style="background:conic-gradient(${total ? ring.filter(Boolean).join(",") : "#eaf0fa 0% 100%"})"><div><b>${number(total)}</b><small>合計</small></div></div>
 ${labels
   .map((label, i) => {
     const value = i === 3 ? remain : Math.round(total * portions[i]);
     remain -= value;
     return `<div class="legend"><i class="dot" style="color:${colors[i]}"></i>${label}<b>${number(value)}</b><small>${Math.round(portions[i] * 100)}%</small></div>`;
   })
   .join("")}`;
}
function drawChart() {
  const el = $(".plot");
  if (!el || (hosted && store.dashboardStatus !== "ready")) return;
  const s = series(metric),
    w = el.clientWidth - 65,
    h = 202,
    c = colors[metric],
    min = Math.min(...s),
    max = Math.max(...s);
  const unit = max - min > 1000 ? 500 : max - min > 40 ? 10 : 1;
  const step = Math.max(1, Math.ceil((max - min) / 4 / unit)) * unit;
  const base = Math.floor(min / step) * step;
  const count = Math.max(1, Math.ceil((max - base) / step));
  const points = s.map((v, i) => [
    (i * w) / (s.length - 1),
    h - ((v - base) * h) / (count * step),
  ]);
  const path = pathFor(points);
  const ticks = Array.from(
    { length: count + 1 },
    (_, i) =>
      `<g transform="translate(0 ${h - (h * i) / count})"><path stroke="#dfe6f1" stroke-dasharray="4 4" d="M0 0H${w}"/><text x="-12" y="4" text-anchor="end">${number(base + i * step)}</text></g>`,
  );
  const dates = Array.from({ length: 7 }, (_, i) =>
    Math.round(((s.length - 1) * i) / 6),
  );
  const date = (i) =>
    store
      .date(s.length - i - 1)
      .slice(5)
      .replace(/^0/, "");
  el.innerHTML = `<svg role="img" aria-label="${metrics[metric]}の推移、初日 ${s[0]}、最終日 ${s.at(-1)}" viewBox="0 0 ${w + 65} 245">
 ${gradient("area", c)}<g transform="translate(46 11)">${ticks.join("")}
 ${dates.map((i) => `<text text-anchor="middle" x="${points[i][0]}" y="228">${date(i)}</text>`).join("")}
 <path fill="url(#area)" d="${path}V${h}H0Z"/>
 <path d="${path}" stroke="${c}" stroke-width="3" stroke-linejoin="round" fill="none"/>
 ${points.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i === s.length - 1 ? 5 : period <= 7 ? 4 : 0}" fill="${c}" stroke="white" stroke-width="2"/>`).join("")}
 <g id="marker" opacity="0"><path stroke="${c}" stroke-dasharray="3 3" d="M0 0V${h}"/><circle r="5" fill="${c}" stroke="white" stroke-width="2"/></g></g></svg><div class="tooltip" hidden></div>`;
  const tip = el.querySelector(".tooltip"),
    marker = $("#marker");
  let rectLeft = el.getBoundingClientRect().left;
  el.onpointerenter = () => {
    rectLeft = el.getBoundingClientRect().left;
  };
  el.onpointermove = (e) => {
    const i = Math.max(
      0,
      Math.min(
        s.length - 1,
        Math.round(((e.clientX - rectLeft - 46) * (s.length - 1)) / w),
      ),
    );
    const [x, y] = points[i];
    marker.setAttribute("opacity", 1);
    marker.setAttribute("transform", "translate(" + x + " 0)");
    marker.querySelector("circle").setAttribute("cy", y);
    tip.textContent = date(i) + "　" + number(s[i]);
    tip.hidden = false;
    tip.style.left = Math.min(w + 16, Math.max(54, x + 46)) + "px";
    tip.style.top = y + "px";
  };
  el.onpointerleave = () => {
    tip.hidden = true;
    marker.setAttribute("opacity", 0);
  };
}
const periods = [7, 30, 90];
function nextCheck(reason) {
  switch (reason) {
    case "JOB_OVERDUE": return "定期実行の起動履歴と最終成功時刻を確認";
    case "JOB_FAILED": return "直近の失敗・再試行件数とジョブの設定を確認";
    case "AI_NOT_CONFIGURED": return "環境ごとのAI接続設定を確認";
    case "AI_USER_RATE_LIMITED": return "対象利用者の短時間アクセス集中を確認";
    case "AI_LIMIT_UNAVAILABLE": return "AI_LIMITバインディングと稼働状況を確認";
    case "AI_UPSTREAM_429": return "Gatewayと提供元の利用上限を確認";
    case "AI_DEADLINE_EXCEEDED":
    case "AI_TRANSPORT":
    case "AI_UPSTREAM_HTTP": return "AI通信の所要時間、上流の応答と稼働状況を確認";
    case "AI_TOOL_REJECTED": return "ツール定義とモデルの版、引数検証を確認";
    case "AI_INCOMPLETE":
    case "AI_INVALID_JSON":
    case "AI_RESPONSE_TOO_LARGE": return "応答の終了理由、サイズ制限と受信処理を確認";
    case "BOARD_READ_FAILED": return "D1の稼働状況と直近の移行を確認";
    case "VERSION_CONFLICT": return "再読み込み後の結果を確認";
    case "ACCESS_DENIED": return "認証と対象操作の権限を確認";
    default: return "同時刻のシステムログと直近のリリースを確認";
  }
}
function renderAlerts(data) {
  const el=$(".service-alerts");
  if (!el) return;
  if (!data) {
    el.innerHTML='<div role="alert" class="issue">監視情報を取得できません。次回の確認まで状態は不明です。</div>';
    return;
  }
  const names={notifications:"通知配信",attachments:"添付整理",schedules:"定期タスク生成",billing:"課金同期","tasks.ask":"相棒の質問",
    "tasks.requests":"タスク依頼","tasks.board":"ボード取得",tasks:"タスクAPI",auth:"認証",admin:"運営管理",mcp:"MCP"};
  el.innerHTML=`<div class="checked">監視の最終確認　${esc(data.time)}（日本時間）・1分ごとに確認</div>`+
    data.incidents.map(i=>`<div class="${i.recovered?"resolved":"issue"}">
      <strong>${i.recovered?"復旧":"要確認"}　${esc(names[i.operation]||i.operation)}</strong>
      <span>${esc(i.time)}　${esc(i.reason)}</span>
      ${i.total===null?"":`<div>検知時の直近5分　5xx ${i.errors} 件 ／ ${i.total} 件</div>`}
      ${i.recovered?"":`<div>${esc(nextCheck(i.reason))}</div>`}
    </div>`).join("");
}
function performancePanel(rows) {
  const names={ask:"Gemini 相談",intake:"Gemini 担当振り分け",mcp:"MCP ツール"};
  const latency=ms=>ms===60000?"12秒超":"≤ "+ms+" ms";
  return `<section class="panel pad quality measured"><h2>処理時間と概算費用</h2>
    <p>過去${period}日間の呼び出し。5件以上の区分で、中央値と95パーセンタイルの区間上限を表示します。</p>
    ${rows.length?rows.map((r,i)=>`<div class="breakdown"><div><strong>${esc(names[r.channel])}</strong>
      <small>${esc(r.version)}</small><div>中央値 ${latency(r.p50)}　p95 ${latency(r.p95)}</div>
      ${r.usage?`<div>入力 ${r.usage.input} ・出力 ${r.usage.output} トークン ／ 使用量不明 ${r.n-r.usage.measured}件</div>
      <output data-cost="${i}">単価未入力</output>`:r.channel==="mcp"?"":"<div>使用量不明または計測5件未満</div>"}</div>
      <b>${r.n} 件</b></div>`).join(""):"<p>表示できる集計はまだありません。</p>"}
    ${rows.some(r=>r.usage)?`<p>同一単価で計測できた分のみ試算します。割引・思考トークンなどを除いた参考値です。単価は保存しません。</p>
    <div class="unit-prices">${["入力","出力"].map((name,i)=>`<label>${name}単価（円／100万トークン）<input type="number" min="0" max="1000000000" step="any" data-price="${i}"></label>`).join("")}</div>`:""}
    </section>`;
}
function updateEstimate() {
  const [a,b]=Array.from(main.querySelectorAll("[data-price]"),field=>field.validity.valid?field.valueAsNumber:NaN);
  main.querySelectorAll("[data-cost]").forEach(out=>{
    const {input,output}=store.performance[+out.dataset.cost].usage;
    out.textContent=Number.isFinite(a+b)?"概算 "+((input*a+output*b)/1000000).toLocaleString("ja-JP",{maximumFractionDigits:6})+" 円":"単価を入力してください";
  });
}
function qualityPanel(rows) {
  const sources={intent:"端末の判定",feedback:"回答の評価",ask:"Gemini 相談",intake:"Gemini 担当振り分け",device:"画面幅・入力",create:"作成案の操作",mcp:"MCP ツール"};
  const names={greeting:"挨拶・お礼",help:"使い方",summary:"集計",create:"作成",ask:"相談",keyword:"自動検索",search:"検索",
    ai_create:"AI 作成",ai_search:"AI 検索",ai_summary:"AI 集計",shown:"表示",zero:"0件",some:"該当あり",text:"文章回答",
    ok:"成功",error:"失敗",edit:"編集",save:"登録成功",switch:"質問へ変更",cancel:"作成見送り",recommend:"推薦",abstain:"推薦なし",failed:"取得失敗",rate_limit:"利用上限",
    small_voice:"768px未満・音声あり",small_text:"768px未満・文字",large_voice:"768px以上・音声あり",large_text:"768px以上・文字",
    search_tasks:"検索ツール",show_group:"集計ツール",suggest_task:"作成ツール",
    positive:"いいね",negative:"よくないね",summarize:"会話の要約",get_task:"詳細取得",aggregate_tasks:"集計ツール",ask_user:"利用者に確認",propose_task:"作成提案"};
  const name=k=>esc(names[k]||k);
  return `<section class="panel pad quality"><h2>相棒の応答と評価</h2>
    <p>過去${period}日間。端末の判定と回答の評価は協力者のみ。5件未満の内訳は非表示です。</p>
    ${rows.length?rows.map(r=>{
      const [actual,outcome]=r.result.split("/");
      return `<div class="breakdown"><div><strong>${esc(sources[r.channel])}</strong> <small>${esc(r.version)}</small>
        <div>${name(actual)}${outcome?(r.channel==="feedback" && !["positive","negative"].includes(outcome)?" → 希望 ／ ":" ／ ")+name(outcome):""}</div></div><b>${r.n} 件</b></div>`;
    }).join(""):"<p>表示できる集計はまだありません。</p>"}</section>`;
}
function jobPanel(h) {
  const jobs = {notifications:"通知配信",attachments:"添付整理",schedules:"定期タスク生成"};
  const labels = {ok:"正常",failed:"失敗あり",delayed:"遅延",unknown:"記録なし",running:"実行中"};
  return `<section class="panel pad operations"><h2>処理状況</h2>
    <div class="job-list">${h.jobs.map(j=>`<div><div class="split"><strong>${esc(jobs[j.job])}</strong>
    <b class="job-${esc(j.status)}">${esc(labels[j.status])}</b></div>
    <p>最終成功　${esc(j.last)}</p>
    <p>${j.processed===null?"未計測":"直近の処理 "+j.processed+" 件 ／ 失敗・再試行 "+j.failures+" 件"}</p></div>`).join("")}</div>
    <div class="health-counts"><span>返信後1時間以上の再開待ち <strong>${h.waiting} 件</strong>${h.waiting?"（最長 "+Math.floor(h.longestMs/60000)+" 分）":""}</span>
    <span>進捗更新の遅れ <strong>${h.stalled} 件</strong></span>
    <span>配信予定から5分以上の滞留　メール <strong>${h.mail} 件</strong> ／ プッシュ <strong>${h.push} 件</strong></span></div></section>`;
}
function dashboard() {
  main.innerHTML = `<div class="titlebar"><div><h1>ダッシュボード</h1><p class="period-range"></p></div>
 ${tabs("period", periods.map((d) => "過去" + d + "日"), periods.indexOf(period))}</div>
 <div class="service-alerts" aria-live="polite"></div>
 <div class="stats"></div>
 <div class="graphs"><section class="panel pad"><div class="split"><h2>利用推移</h2>${tabs("metric", metrics, metric)}</div><div class="plot"></div></section><section class="panel pad"><h2>AI 接続の内訳</h2><div class="distribution"></div></section></div>
 <div class="monitor"></div>
 <section class="recent-logs"><div class="split"><h2>最近のシステムログ</h2><a class="text" href="${url("logs")}" data-page="logs">すべて見る ${icon("next")}</a></div><div class="recent-results"></div></section>`;
  refreshDashboard();
}
function refreshDashboard() {
  const ready = !hosted || store.dashboardStatus === "ready";
  const failed = hosted && store.dashboardStatus === "error";
  syncTabs("period", periods.indexOf(period));
  syncTabs("metric", metric);
  $(".period-range").textContent = ready ? store.date(period - 1) + " 〜 " + store.date(0) : "—";
  const alertsEl = $(".service-alerts");
  if (hosted && !ready && !failed && alertsEl && !alertsEl.children.length && window.takaLoading) {
    alertsEl.innerHTML = `<div class="checked" aria-hidden="true">${window.takaLoading.bar("240px", 12)}</div>`;
  }
  $(".stats").innerHTML = metrics.map((title, k) => stat(title, k, ready)).join("");
  $(".distribution").innerHTML = distribution(ready);
  const monitorEl = $(".monitor");
  if (ready && hosted && store.health) {
    monitorEl.removeAttribute("aria-busy");
    monitorEl.innerHTML =
      jobPanel(store.health) +
      performancePanel(store.performance || []) +
      qualityPanel(store.metrics || []);
  } else if (hosted && !ready && !failed) {
    if (monitorEl.querySelector(".operations")) {
      monitorEl.setAttribute("aria-busy", "true");
    } else {
      monitorEl.innerHTML = window.takaLoading
        ? window.takaLoading.adminMonitor("監視情報を読み込んでいます…")
        : "";
    }
  } else {
    monitorEl.removeAttribute("aria-busy");
    monitorEl.innerHTML = "";
  }
  $(".recent-results").innerHTML = ready
    ? table(config.logs.head, store.logs.slice(0, 3).map(config.logs.row))
    : statusTable(config.logs.head, failed, false);
  if (ready) drawChart();
  else {
    const plot = $(".plot");
    plot.onpointermove = plot.onpointerleave = null;
    plot.innerHTML = failed
      ? `<div class="chart-status"><span role="alert">管理情報を取得できませんでした。</span>${button("retry", "再読み込み")}</div>`
      : window.takaLoading
        ? window.takaLoading.adminChart("読み込んでいます…")
        : '<div class="chart-status" role="status">読み込んでいます…</div>';
  }
}
const supportListUrl = () => "/_admin/support?" + new URLSearchParams({
  page: pageNo, q: query, filter: ["", "open", "replied"][filter],
});
const supportUrl = (r) => supportListUrl() + "&" + new URLSearchParams({
  sender: r.userId, id: r.id,
});
const config = {
  support: {
    items: store.support ?? [],
    types: ["すべて", "未返信", "返信済み"],
    search: "件名・送信者名で検索",
    head: ["受付日時", "件名", "送信者", "対応状況"],
    row: (r) => `<tr><td class="nowrap dim">${esc(r.date)}</td><td><a class="support-subject" href="${esc(supportUrl(r))}">${esc(r.subject)}</a></td><td>${esc(r.name || "名前未設定")}</td><td>${badge(r.status, true)}</td></tr>`,
  },
  users: {
    items: store.users,
    types: ["すべて", "利用中", "利用停止", "退会済み"],
    search: "名前・メール・ID で検索",
    head: [
      "ユーザー",
      "ユーザーID",
      "登録日",
      "タスク数",
      "AI 接続数",
      "ステータス",
      "操作",
    ],
    row: (u, i) =>
      `<tr><td>${person(u, i)}</td><td class="dim">${esc(u.id)}</td><td>${u.date}</td><td>${u.tasks}</td><td>${u.agents}</td><td>${badge(u.status, true)}</td><td>${rowAction("user", "view", "詳細", i)}</td></tr>`,
  },
  logs: {
    items: store.logs,
    types: ["すべて", "APIエラー", "認証エラー", "監査ログ"],
    search: hosted
      ? "問い合わせ番号・コード・ID・日付で検索"
      : "内容・実行者・対象で検索",
    head: ["日時", "種別", "内容", "実行者", "詳細"],
    row: (l, i) =>
      `<tr><td class="nowrap dim">${l.time}</td><td>${badge(l.kind)}</td><td>${esc(l.name)}</td><td>${esc(l.by)}</td><td>${rowAction("log", "view", "詳細を見る", i)}</td></tr>`,
  },
  announcements: {
    items: store.notices,
    types: [
      "すべて",
      "公開中",
      "下書き",
      "公開終了",
      ...(hosted ? ["公開予約"] : []),
    ],
    search: "タイトル・本文で検索",
    head: ["タイトル", "カテゴリ", "公開状態", "更新者", "更新日", "操作"],
    row: (a, i) =>
      `<tr><td>${button("preview", esc(a.title), i, "headline")}<small class="excerpt">${esc(a.body)}</small></td><td>${badge(a.kind)}</td><td>${badge(a.status, true)}</td><td>${esc(a.author)}</td><td>${a.date}</td><td>${canEdit() ? rowAction("write", "edit", "編集", i) : "—"}</td></tr>`,
  },
  operators: {
    items: store.operators,
    types: ["すべて", ...Object.keys(roles)],
    search: "名前・メールで検索",
    head: ["運営者", "権限", "操作できる範囲", "最終アクセス", "操作"],
    row: (a, i) =>
      `<tr><td>${person(a, i)}</td><td>${badge(a.role)}</td><td class="scope">${roles[a.role]}</td><td>${a.last}</td><td>${(hosted ? a.id === store.actor.id : !i) ? '<span class="dim">自分</span>' : canManage() ? button("operator", "権限設定", i) : "—"}</td></tr>`,
  },
};
function updateTable() {
  const { items, types, head, row } = config[page];
  const matches = items
    .map((record, index) => ({ record, index }))
    .filter(({ record: r }) => {
      if (hosted) return true;
      const category = r.status || r.kind || r.role;
      return (
        (!filter || types[filter] === category) &&
        Object.values(r)
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase())
      );
    });
  const total = hosted ? store.total : matches.length,
    size = 8,
    pages = Math.ceil(total / size);
  pageNo = Math.min(pageNo, pages || 1);
  const start = (pageNo - 1) * size,
    first = Math.max(1, Math.min(pages - 4, pageNo - 2));
  $(".count").innerHTML = `全 <strong>${number(total)}</strong> 件`;
  const pager =
    pages > 1
      ? `<div class="pager">${number(start + 1)} 〜 ${number(Math.min(start + size, total))} 件を表示<div class="row">
 <button aria-label="前のページ" data-no="${pageNo - 1}" ${pageNo === 1 ? "disabled" : ""}>${icon("prev")}</button>
 ${Array.from({ length: Math.min(5, pages) }, (_, i) => `<button data-no="${first + i}" ${first + i === pageNo ? 'aria-current="page"' : ""}>${first + i}</button>`).join("")}
 ${first + 4 < pages ? `…<button data-no="${pages}">${pages}</button>` : ""}
 <button aria-label="次のページ" data-no="${pageNo + 1}" ${pageNo === pages ? "disabled" : ""}>${icon("next")}</button></div></div>`
      : "";
  $("#results").setAttribute("aria-busy", "false");
  $("#results").innerHTML =
    table(
      head,
      matches
        .slice(hosted ? 0 : start, hosted ? size : start + size)
        .map(({ record, index }) => row(record, index)),
    ) + pager;
}
function audit(name, detail) {
  store.logs.unshift({
    time: now(),
    kind: "監査ログ",
    name,
    by: "Kyosuke",
    detail,
  });
}
// Advance the demo clock by one minute for each management action.
function now() {
  return (
    store.date(0) +
    " " +
    new Date((897 + store.logs.length - 48) * 60000).toISOString().slice(11, 16)
  );
}
function done(message) {
  modal.close();
  render();
  showToast(message);
}
function details(fields) {
  return (
    "<dl>" +
    Object.entries(fields)
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
      .join("") +
    "</dl>"
  );
}
function openDialog(title, body, buttons = "", submit) {
  modal.innerHTML = `<form><div class="modal-head"><h2 id="title">${title}</h2><button type="button" data-dismiss aria-label="閉じる">${icon("close")}</button></div>
 <div class="modal-body">${body}</div>
 <div class="dialog-buttons"><button class="plain" type="button" data-dismiss>${buttons ? "キャンセル" : "閉じる"}</button>${buttons}</div></form>`;
  const form = modal.querySelector("form");
  mountBoardChoices(form, []);
  form.onsubmit = (e) => {
    e.preventDefault();
    for (const field of form.querySelectorAll(
      "input[required],textarea[required]",
    )) {
      if (!field.value.trim()) {
        field.setCustomValidity("空白以外の文字を入力してください。");
        field.reportValidity();
        return;
      }
    }
    submit?.(new FormData(form), e.submitter?.value);
  };
  form.oninput = (e) => e.target.setCustomValidity("");
  if (!modal.open) modal.showModal();
}
async function supportDetail(sender, id, { refresh = false } = {}) {
  if (!refresh) {
    openDialog(
      "お問い合わせ詳細",
      window.takaLoading
        ? window.takaLoading.dialogBody("読み込んでいます…")
        : '<p role="status">読み込んでいます…</p>',
    );
  }
  const loading = modal.querySelector("form");
  try {
    const inquiry = await store.supportDetail(sender, id);
    if (!loading?.isConnected || !modal.open || page !== "support") return;
    const replies = inquiry.replies
      .map((r) => `<article><small>${esc(store.formatDate(r.sentAt))}</small><p class="support-message">${esc(r.body)}</p></article>`)
      .join("");
    const replyId = crypto.randomUUID();
    openDialog(
      "お問い合わせ詳細",
      `<a href="${esc(supportListUrl())}">お問い合わせ一覧へ</a>
      <h3>${esc(inquiry.subject)}</h3>
      <p>送信者：${esc(inquiry.name || "名前未設定")}（${esc(inquiry.email)}）</p>
      <p class="support-message">${esc(inquiry.body)}</p>
      <div class="support-thread"><h3>返信履歴</h3>${replies || "<p>まだ返信はありません。</p>"}</div>
      <label class="support-reply">返信内容<textarea name="reply" maxlength="3000" rows="5" required></textarea></label>
      <small>この方のTAKAアカウントだけに表示されます。メールは送信されません。</small>`,
      confirmButton("返信を送信"),
      async (fields) => {
        const form = modal.querySelector("form");
        if (form.inert) return;
        form.inert = true;
        try {
          await store.supportReply({ action: "support.reply", userId: sender, inquiryId: id, id: replyId, body: fields.get("reply") });
          if (!form.isConnected || !modal.open || page !== "support") return;
          void store.load(true);
          showToast("返信を送信しました");
          await supportDetail(sender, id, { refresh: true });
        } catch (error) {
          form.inert = false;
          showToast(error.message || "返信を送信できませんでした。", { tone: "error" });
        }
      },
    );
  } catch (error) {
    if (loading?.isConnected && modal.open) {
      if (refresh) {
        showToast(error.message || "お問い合わせ詳細を更新できませんでした。", { tone: "error" });
      } else {
        openDialog("お問い合わせ詳細", `<p role="alert">${esc(error.message)}</p><a href="${esc(supportListUrl())}">お問い合わせ一覧へ</a>`);
      }
    }
  }
}
const confirmButton = (text, style = "action") =>
  `<button type="submit" class="${style}">${text}</button>`;
function createUser() {
  if (!hosted || !canManage()) return;
  openDialog(
    "アカウントを作成",
    `<div class="inset">一般ユーザーのアカウントを作成します。認証方式を選択してください。</div>
    <label>認証方式<select name="method"><option value="password">パスワード認証</option><option value="email">メール認証</option></select></label>
    <div data-account-fields></div>
    <label>表示名（任意）<input name="name" maxlength="64" placeholder="省略時はログインIDまたはメールアドレス"></label>`,
    confirmButton("ID・パスワードで作成"),
    (data) => {
      const payload = data.get("method") === "email"
        ? {action: "createEmailUser", email: data.get("email"), name: data.get("name")}
        : {action: "createPasswordUser", loginId: data.get("loginId"), name: data.get("name"), password: data.get("password")};
      store.save(payload, "アカウントを作成しました。", true);
    },
  );
  const form = modal.querySelector("form");
  const method = form.querySelector('[name="method"]');
  const fields = form.querySelector("[data-account-fields]");
  const submit = form.querySelector('button[type="submit"]');
  const update = () => {
    const email = method.value === "email";
    fields.innerHTML = email
      ? `<label>メールアドレス<input name="email" type="email" autocomplete="off" required maxlength="254" placeholder="you@example.com"></label>
         <p>ログイン時にメールで確認コードを送信します。作成時にはメールを送信しません。</p>`
      : `<label>ログインID<input name="loginId" autocomplete="off" required maxlength="238" placeholder="review-user または you@example.com"></label>
         <p>メールアドレス、または英数字で始まる3〜64文字（英数字・ - _）を使用できます。</p>
         <label>パスワード<input name="password" type="password" autocomplete="new-password" required minlength="15" maxlength="128"></label>
         <p>15〜128文字。作成後は表示できません。メール認証・パスキーは使用できません。</p>`;
    submit.textContent = email ? "メール認証で作成" : "ID・パスワードで作成";
    window.takaToast?.hide("admin-modal");
  };
  method.onchange = update;
  update();
  modal.addEventListener("close", () => form.reset(), { once: true });
}
function userDetail(i) {
  const u = store.users[i];
  const active = u.status === "利用中",
    removed = u.status === "退会済み";
  const data = {
    ユーザーID: u.id,
    ステータス: u.status,
    登録日: u.date,
    タスク数: u.tasks,
    "AI 接続数": u.agents,
  };
  if (u.reason) data["停止理由"] = u.reason;
  if (hosted) {
    data["最新版への同意"] = u.current ? "同意済み" : "未同意";
    for (const d of u.history) {
      data[(d.kind === "terms" ? "利用規約" : "プライバシーポリシー") + " 第" + d.version + "版"] = d.date + " 同意（日本時間）";
    }
  }
  openDialog(
    "ユーザー詳細",
    `<div class="split person-detail">${person(u, i)}${badge(u.status, true)}</div>${details(data)}`,
    removed || !canEdit() || (hosted && u.role)
      ? ""
      : confirmButton(
          active ? "利用を停止" : "停止を解除",
          active ? "action danger" : "action",
        ),
    () => {
      openDialog(
        active ? "利用を停止しますか？" : "利用停止を解除しますか？",
        `<p>${esc(u.name)}（${esc(u.id)}）さんの利用を${active ? "停止" : "再開"}します。この操作は監査ログに記録されます。</p>` +
          (hosted && active
            ? "<p>全端末からログアウトし、MCP キーを失効させます。解除後もキーの再発行が必要です。</p>"
            : "") +
          (active
            ? '<label class="reason">停止理由<textarea name="reason" placeholder="停止する理由を入力" required maxlength="200"></textarea></label>'
            : ""),
        confirmButton(
          active ? "停止する" : "解除する",
          active ? "action danger" : "action",
        ),
        (f) => {
          if (hosted)
            return store.save(
              active
                ? { action: "suspend", id: u.id, reason: f.get("reason") }
                : { action: "restore", id: u.id, version: Date.parse(u.since) },
              active ? "利用を停止しました" : "利用停止を解除しました",
            );
          u.status = active ? "利用停止" : "利用中";
          u.reason = String(f.get("reason") || "").trim();
          audit(
            active ? "ユーザーの利用を停止" : "ユーザーの利用を再開",
            u.id + (active ? "　" + u.reason : ""),
          );
          done(active ? "利用を停止しました" : "利用停止を解除しました");
        },
      );
    },
  );
}
function logDetail(i) {
  const l = store.logs[i];
  openDialog(
    "ログ詳細",
    details({
      ログID: l.id || "LOG-" + (8000 + store.logs.length - i),
      発生日時: l.time,
      種別: l.kind,
      内容: l.name,
      実行者: l.by,
      詳細: l.detail,
    }),
    hosted && canManage() && l.available ? confirmButton("障害の詳細を開く") : "",
    async () => {
      const form = modal.querySelector("form");
      if (form.inert) return;
      form.inert = true;
      try {
        const row = await store.diagnose(l.id);
        if (!form.isConnected || !modal.open) return;
        const ms = value => value == null ? "未計測" : value + " ms";
        openDialog("障害の詳細", details({
          問い合わせ番号: row.id, 発生日時: l.time, 環境と版: row.environment + " / " + row.release,
          操作: row.operation, 処理段階: row.stage, 理由: row.reason, 確認先: nextCheck(row.reason),
          応答: l.code, 上流の応答: row.upstream ?? "記録なし",
          全体: ms(row.elapsed), ボード取得: ms(row.boardMs), AI通信: ms(row.gatewayMs),
        }));
      } catch {
        form.inert = false;
        if (modal.open && form.isConnected) showToast("詳細を取得できません。保存期間は14日間です。");
      }
    },
  );
}
function preview(i) {
  const n = store.notices[i];
  openDialog(
    "お知らせのプレビュー",
    `<div class="split">${badge(n.kind)}${badge(n.status, true)}</div><h3>${esc(n.title)}</h3><p>${esc(n.body)}</p>`,
    canEdit() ? confirmButton("編集する") : "",
    () => write(i),
  );
}
function write(i) {
  const existing = store.notices[i],
    published = existing?.status === "公開中";
  const fields = `<label>タイトル<input name="title" autofocus required maxlength="80" placeholder="お知らせのタイトル" value="${esc(existing?.title || "")}"></label>
 <label>カテゴリ<select name="kind">${options(kinds, existing?.kind)}</select></label>
 <label>本文<textarea name="body" required rows="6" maxlength="2000" placeholder="お知らせの内容を入力">${esc(existing?.body || "")}</textarea></label><small>${hosted ? "公開するとWebサイトに掲載し、通知を希望するユーザーにメールを送ります。" : "デモ内の操作です。実際のユーザーには配信されません。"}</small>`;
  const actions = `<button type="submit" class="plain" value="secondary">${published ? "公開を終了" : "下書き保存"}</button><button class="action" value="publish">${published ? "更新する" : "公開する"}</button>`;
  openDialog(
    existing ? "お知らせを編集" : "お知らせを作成",
    fields,
    actions,
    (f, action) => {
      const status =
        action === "secondary" ? (published ? "公開終了" : "下書き") : "公開中";
      if (hosted) {
        const category = Object.keys(store.categories).find(
          (key) => store.categories[key] === f.get("kind"),
        );
        const state =
          status === "下書き"
            ? "draft"
            : status === "公開終了"
              ? "ended"
              : "published";
        if (
          state === "published" &&
          !published &&
          !confirm("お知らせを公開し、メール配信を予約しますか？")
        )
          return;
        return store.save(
          {
            action: "notice",
            ...(existing ? { id: existing.id, version: existing.version } : {}),
            title: f.get("title"),
            body: f.get("body"),
            category,
            status: state,
          },
          "お知らせを保存しました",
          true,
        );
      }
      const data = {
        title: f.get("title").trim(),
        kind: f.get("kind"),
        body: f.get("body").trim(),
        status,
        date: now().slice(0, 10),
        author: "Kyosuke",
      };
      if (existing) Object.assign(existing, data);
      else store.notices.unshift(data);
      const verb =
        status === "下書き"
          ? "下書き保存"
          : status === "公開終了"
            ? "公開終了"
            : published
              ? "更新"
              : "公開";
      audit("お知らせを" + verb, data.title);
      filter = 0;
      query = "";
      pageNo = 1;
      done("お知らせを" + verb + "しました");
    },
  );
}
function operator(i) {
  const existing = store.operators[i];
  if (hosted ? !canManage() || existing?.id === store.actor.id : i === 0)
    return;
  const selected = existing?.role || "閲覧者";
  const fields =
    (existing
      ? `<div class="person-detail">${person(existing, i)}</div>`
      : hosted
        ? '<label>登録済みのメールアドレス<input name="email" type="email" autofocus required maxlength="254" placeholder="name@example.com"></label>'
        : `<label>名前<input name="name" autofocus required maxlength="50" placeholder="運営者の名前"></label>
 <label>メールアドレス<input name="email" type="email" required maxlength="128" placeholder="name@example.com"></label>`) +
    `<label>権限<select name="role">${options(Object.keys(roles), selected)}</select></label><div class="inset" id="scope">${roles[selected]}</div>
 <p class="hint">${hosted ? "確認済みのアカウントに権限を付与します。変更はすぐに反映されます。" : "デモ用の権限です。実際のアカウントには反映されません。"}</p>`;
  openDialog(
    existing ? "権限設定" : "運営者を追加",
    fields,
    (hosted && existing
      ? '<button type="submit" class="plain" value="remove">権限を解除</button>'
      : "") + confirmButton(existing ? "変更を保存" : "追加する"),
    (f, action) => {
      const role = f.get("role");
      if (hosted) {
        const target = existing
          ? { id: existing.id, version: Date.parse(existing.version) }
          : { email: f.get("email") };
        if (action === "remove") {
          if (confirm("この運営者の管理画面へのアクセス権限を解除しますか？"))
            return store.save(
              { ...target, action: "remove" },
              "運営権限を解除しました",
              true,
            );
          return;
        }
        return store.save(
          {
            ...target,
            action: existing ? "role" : "add",
            role: Object.keys(store.roleNames).find(
              (k) => store.roleNames[k] === role,
            ),
          },
          existing ? "権限を変更しました" : "運営者を追加しました",
          true,
        );
      }
      if (existing) {
        if (existing.role === role) {
          modal.close();
          return;
        }
        audit(
          "運営者の権限を変更",
          existing.name + "　" + existing.role + " → " + role,
        );
        existing.role = role;
      } else {
        const email = f.get("email").trim().toLowerCase(),
          name = f.get("name").trim();
        if (store.operators.some((o) => o.email === email)) {
          const input = modal.querySelector('[name="email"]');
          input.setCustomValidity("このメールアドレスは登録済みです。");
          input.reportValidity();
          return;
        }
        store.operators.push({ name, email, role, last: "未アクセス" });
        audit("運営者を追加", name + "　" + role);
      }
      filter = 0;
      query = "";
      pageNo = Math.ceil((existing ? i + 1 : store.operators.length) / 8);
      done(existing ? "権限を変更しました" : "運営者を追加しました");
    },
  );
  modal.querySelector("select").onchange = (e) =>
    ($("#scope").textContent = roles[e.target.value]);
}

$("nav").innerHTML =
  "<small>メニュー</small>" +
  Object.entries(pages)
    .filter(([key]) => key !== "support" || (hosted && currentRole() === "admin"))
    .map(
      ([key, label]) =>
        `${key === "operators" ? "<hr><small>管理設定</small>" : ""}<a data-page="${key}" aria-label="${key === "support" ? "お問い合わせ" : label}" title="${label}">${icon(key)}<span>${label}</span></a>`,
    )
    .join("");
$("#divider").innerHTML = icon("next");
$("#collapse").innerHTML = icon("collapse");
$("#collapse").onclick = (e) => {
  const folded = document.body.classList.toggle("fold");
  e.currentTarget.setAttribute("aria-expanded", !folded);
  e.currentTarget.setAttribute(
    "aria-label",
    folded ? "サイドバーを展開" : "サイドバーを折りたたむ",
  );
  drawChart();
};
main.oninput = (e) => {
  if (e.target.hasAttribute("data-price")) updateEstimate();
  if (e.target.type === "search") {
    query = e.target.value;
    pageNo = 1;
    if (hosted) store.load(true);
    else updateTable();
  }
};
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-page]");
  if (hosted && a && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    history.pushState(null, "", a.href);
    route();
    return;
  }
  const b = e.target.closest("button");
  if (!b) return;
  const d = b.dataset;
  if (d.dismiss !== undefined) modal.close();
  if (d.period !== undefined) {
    period = periods[+d.period];
    if (hosted) store.load(true);
    else refreshDashboard();
  }
  if (d.metric !== undefined) {
    metric = +d.metric;
    refreshDashboard();
  }
  if (d.no !== undefined) {
    pageNo = +d.no;
    if (hosted) store.load(true);
    else updateTable();
  }
  if (d.filter !== undefined) {
    filter = +d.filter;
    pageNo = 1;
    if (hosted) store.load(true);
    else render();
  }
  if (!d.action) return;
  const handlers = {
    user: userDetail,
    createUser,
    operator,
    log: logDetail,
    write,
    preview,
    retry() {
      store.load(true);
    },
    clear() {
      query = "";
      filter = 0;
      pageNo = 1;
      if (hosted) store.load(true);
      else render();
    },
    reset() {
      openDialog(
        "デモをリセットしますか？",
        "<p>編集したすべてのサンプルデータを初期状態に戻します。</p>",
        confirmButton("リセット"),
        () => location.reload(),
      );
    },
  };
  handlers[d.action](d.id === "" ? null : Number(d.id));
});
window.addEventListener(hosted ? "popstate" : "hashchange", route);
let resizeRaf = 0;
window.addEventListener("resize", () => {
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    drawChart();
  });
});
route();
