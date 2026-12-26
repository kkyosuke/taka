// Adapter for the hosted PC console. The offline demo only loads docs/admin/data.js.
const adminLive = (() => {
  const roleNames = { admin: "管理者", editor: "編集者", viewer: "閲覧者" };
  const categories = {
    maintenance: "メンテナンス",
    feature: "新機能",
    news: "お知らせ",
  };
  const kindsByCode = {
    api_error: "APIエラー",
    auth_error: "認証エラー",
    audit: "監査ログ",
  };
  const states = {
    published: "公開中",
    draft: "下書き",
    ended: "公開終了",
    scheduled: "公開予約",
  };
  const filters = {
    support: ["", "open", "replied"],
    users: ["", "active", "suspended", "withdrawn"],
    operators: ["", ...Object.keys(roleNames)],
    announcements: ["", ...Object.keys(states)],
    logs: ["", ...Object.keys(kindsByCode)],
  };
  const date = (v, time = false) =>
    v != null
      ? new Date(+new Date(v) + 32400000)
          .toISOString()
          .slice(0, time ? 16 : 10)
          .replaceAll("-", "/")
          .replace("T", " ")
      : "未アクセス";
  const labels = {
    "support.reply": "お問い合わせに返信",
    "diagnostic.read": "障害の詳細を閲覧",
    "user.create": "ユーザーアカウントを作成",
    "user.suspend": "ユーザーの利用を停止",
    "user.restore": "ユーザーの利用を再開",
    "operator.bootstrap": "初期管理者を登録",
    "operator.remove": "運営権限を解除",
    "notice.published": "お知らせを公開",
    "notice.draft": "お知らせを下書き保存",
    "notice.ended": "お知らせの公開終了",
    "notice.update": "お知らせを更新",
  };
  function log(l) {
    const [source, action, role] = l.code.split(".");
    const name =
      labels[l.code] ||
      (source === "operator"
        ? (action === "add" ? "運営者を追加" : "運営者の権限を変更") +
          "（" +
          roleNames[role] +
          "）"
        : l.code);
    return {
      ...l,
      name,
      kind: kindsByCode[l.kind],
      time: date(l.at, true),
      by: l.actorId || "システム",
      detail: l.targetId ? l.targetType + " / " + l.targetId : l.code,
    };
  }
  const convert = {
    support: (r) => ({ ...r, date: date(r.receivedAt, true), status: r.replied ? "返信済み" : "未返信" }),
    users: (u) => ({
      ...u,
      name: u.name || "名前未設定",
      date: date(u.date),
      history:u.history.map(item=>({...item,date:date(item.acceptedAt,true)})),
      status:
        u.kind === "withdrawn" ? "退会済み" : u.kind ? "利用停止" : "利用中",
    }),
    operators: (o) => ({
      ...o,
      name: o.name || "名前未設定",
      role: roleNames[o.role],
      last: date(o.last, true),
    }),
    announcements: (a) => ({
      ...a,
      author: a.author || "運営者",
      version: Date.parse(a.date),
      date: date(a.date),
      status: states[a.status],
      kind: categories[a.category],
    }),
    logs: log,
  };
  let sequence = 0;
  async function request(url, payload, signal) {
    const response = await fetch(url, {
      cache: "no-store", signal,
      ...(payload
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }
        : {}),
    });
    if (response.status === 401) {
      location.replace("/login");
      return new Promise(() => {});
    }
    if (response.status === 403) {
      location.reload();
      return new Promise(() => {});
    }
    const json = await response.json().catch(() => null);
    if (!response.ok || !json || typeof json !== "object")
      throw Error(json?.error || "管理情報を取得できませんでした。");
    return json;
  }
  const state = {
    support: [],
    formatDate: (value) => date(value, true),
    async supportDetail(sender, id) {
      const params = new URLSearchParams({ section: "support-detail", sender, id });
      return (await request("/api/admin?" + params)).data;
    },
    supportReply: (payload) => request("/api/admin", payload),
    diagnose: id => request("/api/admin", { action:"diagnose", id }),
    users: [],
    operators: [],
    logs: [],
    notices: [],
    total: 0,
    dashboardStatus: "loading",
    roleNames,
    categories,
    date: (days) => date((state.today - days) * 86400000),
    async load(tableOnly = false) {
      const ticket = ++sequence;
      const target = page;
      const params = new URLSearchParams({
        section: page,
        period: String(period),
        page: String(pageNo),
        q: query,
        filter: filters[page]?.[filter] || "",
      });
      if (target === "dashboard") {
        state.dashboardStatus = "loading";
        if (tableOnly && $(".period-range")) refreshDashboard();
        else dashboard();
      } else {
        // Render the fixed controls immediately, then refresh only the results.
        if (!tableOnly || !$("#results")) render();
        listStatus();
      }
      try {
        const { actor, data } = await request("/api/admin?" + params);
        if (ticket !== sequence) return;
        const roleChanged = currentRole() !== actor.role;
        state.actor = actor;
        $(".profile .avatar").textContent = Array.from(actor.name)[0];
        $(".profile div").innerHTML =
          esc(actor.name) + "<small>" + roleNames[actor.role] + "</small>";
        if (target === "dashboard") {
          state.performance = data.performance;
          state.metrics = data.metrics;
          state.health = data.health && {...data.health, jobs:data.health.jobs.map(j=>({
            ...j, last:j.success===null ? "記録なし" : date(j.success,true),
          }))};
          state.today = data.today;
          state.series = data.series;
          state.portions = data.portions;
          state.logs.splice(0, state.logs.length, ...data.logs.map(log));
          state.dashboardStatus = "ready";
          refreshDashboard();
          void refreshAlerts();
        } else {
          state.total = data[0]?.total ?? 0;
          const rows = config[target].items;
          rows.splice(0, rows.length, ...data.map(convert[target]));
          if (roleChanged) syncListAction();
          updateTable();
        }
      } catch {
        if (ticket !== sequence) return;
        if (target === "dashboard") {
          state.dashboardStatus = "error";
          refreshDashboard();
        } else listStatus(true);
      }
    },
    async save(payload, message, reset = false) {
      const form = modal.querySelector("form");
      if (form.inert) return;
      form.inert = true;
      try {
        await request("/api/admin", payload);
        if (!form.isConnected) return;
        modal.close();
        if (reset) {
          filter = 0;
          query = "";
          pageNo = 1;
        }
        await state.load(true);
        showToast(message);
      } catch (error) {
        form.inert = false;
        let warning = form.querySelector('[role="alert"]');
        if (!warning) {
          warning = document.createElement("p");
          warning.setAttribute("role", "alert");
          form.querySelector(".modal-body").append(warning);
        }
        warning.textContent = error.message;
      }
    },
  };
  let observing=false, previous=new Map();
  async function refreshAlerts() {
    if (document.hidden || observing || page!=="dashboard" || state.dashboardStatus!=="ready") return;
    observing=true;
    const panel=$(".service-alerts");
    try {
      const {data}=await request("/api/admin?section=alerts",undefined,AbortSignal.timeout(12000));
      if (panel!==$(".service-alerts") || state.dashboardStatus!=="ready") return;
      const incidents=data.incidents.map(i=>({...i,time:date(i.recovered??i.opened,true)}));
      const changed=incidents.filter(i=>previous.get(i.operation)!==(i.recovered??i.opened));
      previous=new Map(incidents.map(i=>[i.operation,i.recovered??i.opened]));
      renderAlerts({time:date(data.at,true),incidents});
      if (changed.length) showToast(changed.some(i=>!i.recovered)?"監視で異常を検知しました":"復旧を確認しました");
      if (data.jobs && state.health && $(".operations")) {
        const jobs=data.jobs.map(j=>({...j,last:j.success===null?"記録なし":date(j.success,true)}));
        if (JSON.stringify(jobs)!==JSON.stringify(state.health.jobs)) {
          state.health.jobs=jobs;
          const template=document.createElement("template");
          template.innerHTML=jobPanel(state.health);
          $(".operations .job-list").replaceChildren(...template.content.querySelector(".job-list").children);
        }
      }
    } catch {
      if (panel===$(".service-alerts")) renderAlerts(null);
    } finally { observing=false; }
  }
  setInterval(refreshAlerts,60000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden) void refreshAlerts();});
  return state;
})();
