// Mobile-first Schedule Calendar UI with smooth pinch-to-zoom (Month <-> Week <-> Day Timeline).
(() => {
  const VIEW_STORAGE_KEY = "taka.schedules.view.v1";
  const ZOOM_LEVELS = ["month", "week", "day"];
  const PINCH_ZOOM_IN_SCALE = 1.22;
  const PINCH_ZOOM_OUT_SCALE = 0.8;
  const WEEKDAY_LABELS = ["月", "火", "水", "木", "金", "土", "日"];

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function parseYmd(dateStr) {
    if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return { y, m, d, dt };
  }

  function formatYmd(dt) {
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  function addDaysYmd(dateStr, days) {
    const p = parseYmd(dateStr);
    if (!p) return dateStr;
    const next = new Date(p.dt.getTime() + days * 86400000);
    return formatYmd(next);
  }

  function isoWeekdayOf(dateStr) {
    const p = parseYmd(dateStr);
    if (!p) return 1;
    const day = p.dt.getUTCDay();
    return day === 0 ? 7 : day;
  }

  function nextZoomLevel(current, scale) {
    const idx = ZOOM_LEVELS.indexOf(current);
    if (idx < 0) return "month";
    if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) return current;
    if (scale >= PINCH_ZOOM_IN_SCALE && idx < ZOOM_LEVELS.length - 1) return ZOOM_LEVELS[idx + 1];
    if (scale <= PINCH_ZOOM_OUT_SCALE && idx > 0) return ZOOM_LEVELS[idx - 1];
    return current;
  }

  function smoothPinchVisualScale(ratio) {
    if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0) return 1;
    return Number((1 + Math.tanh((ratio - 1) * 1.45) * 0.22).toFixed(3));
  }

  function buildMonthGrid(monthStr) {
    if (typeof monthStr !== "string" || !/^\d{4}-\d{2}$/.test(monthStr)) return [];
    const [y, m] = monthStr.split("-").map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1));
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const firstIso = first.getUTCDay() === 0 ? 7 : first.getUTCDay();
    const leading = firstIso - 1;
    const totalCells = Math.ceil((leading + daysInMonth) / 7) * 7;
    const cells = [];
    for (let i = 0; i < totalCells; i++) {
      const dt = new Date(Date.UTC(y, m - 1, 1 - leading + i));
      const date = formatYmd(dt);
      const inMonth = dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1;
      const isoWeekday = dt.getUTCDay() === 0 ? 7 : dt.getUTCDay();
      cells.push({ date, day: dt.getUTCDate(), inMonth, isoWeekday });
    }
    return cells;
  }

  function buildWeekDays(anchorDateStr) {
    const p = parseYmd(anchorDateStr);
    if (!p) return [];
    const iso = p.dt.getUTCDay() === 0 ? 7 : p.dt.getUTCDay();
    const monday = new Date(p.dt.getTime() - (iso - 1) * 86400000);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const dt = new Date(monday.getTime() + i * 86400000);
      days.push({
        date: formatYmd(dt),
        day: dt.getUTCDate(),
        month: dt.getUTCMonth() + 1,
        isoWeekday: i + 1,
        weekdayLabel: WEEKDAY_LABELS[i],
      });
    }
    return days;
  }

  function groupDayEvents(items, collapseHourly = true) {
    const list = Array.isArray(items) ? items : [];
    const sorted = [...list].sort((a, b) => String(a.time || "").localeCompare(String(b.time || "")));
    if (!collapseHourly) {
      return { regular: sorted, hourlyGroups: [] };
    }
    const regular = [];
    const hourlyMap = new Map();
    for (const item of sorted) {
      if (item.frequency === "hourly") {
        // An hourly schedule can move to a different project during the day.
        const key = JSON.stringify([item.scheduleId || item.title, item.projectId]);
        let grp = hourlyMap.get(key);
        if (!grp) {
          grp = {
            scheduleId: item.scheduleId,
            projectId: item.projectId,
            title: item.title,
            sharedProject: Boolean(item.sharedProject),
            canEdit: item.canEdit !== false,
            count: 0,
            firstTime: item.time || "00:00",
            lastTime: item.time || "00:00",
            items: [],
          };
          hourlyMap.set(key, grp);
        }
        grp.count++;
        if (item.time && item.time > grp.lastTime) grp.lastTime = item.time;
        grp.items.push(item);
      } else {
        regular.push(item);
      }
    }
    return { regular, hourlyGroups: Array.from(hourlyMap.values()) };
  }

  function seedRuleForDate(dateStr) {
    const p = parseYmd(dateStr);
    if (!p) return { frequency: "daily", hour: 9, minute: 0 };
    return {
      frequency: "weekly",
      iso_weekday: isoWeekdayOf(dateStr),
      day_of_month: p.d,
      hour: 9,
      minute: 0,
    };
  }

  function shiftDateByZoom(dateStr, zoom, delta) {
    const p = parseYmd(dateStr);
    if (!p || !delta) return dateStr;
    if (zoom === "day") return addDaysYmd(dateStr, delta);
    if (zoom === "week") return addDaysYmd(dateStr, delta * 7);
    const targetMonth = new Date(Date.UTC(p.y, p.m - 1 + delta, 1));
    const maxDay = new Date(
      Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const clampedDay = Math.min(p.d, maxDay);
    return `${targetMonth.getUTCFullYear()}-${pad2(targetMonth.getUTCMonth() + 1)}-${pad2(clampedDay)}`;
  }

  function todayJst() {
    const now = new Date(Date.now() + 9 * 3600000);
    return now.toISOString().slice(0, 10);
  }

  let viewMode = "list";
  let zoom = "month";
  let lastWheelDir = 0;
  let wheelLockUntil = 0;
  let selectedDate = todayJst();
  let collapseHourly = true;
  let loadedMonth = "";
  let calendarData = null;
  let fetchError = false;
  let loading = false;
  let monthRead = null;
  let hostEl = null;
  let toggleEl = null;

  function readSavedView() {
    try {
      const saved = localStorage.getItem(VIEW_STORAGE_KEY);
      return saved === "calendar" ? "calendar" : "list";
    } catch {
      return "list";
    }
  }

  function saveView(next) {
    if (next !== viewMode) window.takaBoard?.resetPullRefresh({ animate: true });
    viewMode = next === "calendar" ? "calendar" : "list";
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, viewMode);
    } catch {
      /* ignore storage errors */
    }
  }

  function ensureMonthLoaded(monthStr, { force = false, manual = false } = {}) {
    if (typeof liveBoard === "undefined") return;
    if (!force && !manual && loadedMonth === monthStr && calendarData) return;
    // A pull can join the current read. A save must always fetch fresh data.
    if (manual && monthRead?.month === monthStr) {
      monthRead.manual = true;
      return monthRead.result;
    }
    const read = { month: monthStr, manual };
    monthRead = read;
    read.result = fetchMonth(read);
    return read.result;
  }

  async function fetchMonth(read) {
    const previous = read.month === loadedMonth ? calendarData : null;
    loading = true;
    fetchError = false;
    if (previous) hostEl?.setAttribute("aria-busy", "true");
    else renderCalendar();
    try {
      const res = await liveBoard.api("schedules/calendar?month=" + encodeURIComponent(read.month));
      if (read !== monthRead) return;
      loadedMonth = read.month;
      calendarData = res;
      fetchError = false;
      if (res?.today && !selectedDate) selectedDate = res.today;
      return true;
    } catch {
      if (read !== monthRead) return;
      // The pull indicator provides retry without replacing the visible month.
      if (!previous || !read.manual) {
        loadedMonth = "";
        calendarData = null;
        fetchError = true;
      }
      return false;
    } finally {
      if (read === monthRead) {
        monthRead = null;
        loading = false;
        if (previous && calendarData === previous) {
          hostEl?.removeAttribute("aria-busy");
        } else {
          const scroller = ".sched-cal-week-overview, .sched-cal-timeline";
          const top = previous && hostEl?.querySelector(scroller)?.scrollTop;
          renderCalendar();
          if (top) hostEl.querySelector(scroller)?.scrollTo(0, top);
        }
      }
    }
  }

  function applyZoom(nextZoom, direction = "") {
    if (!ZOOM_LEVELS.includes(nextZoom) || nextZoom === zoom) return;
    const prevIdx = ZOOM_LEVELS.indexOf(zoom);
    const nextIdx = ZOOM_LEVELS.indexOf(nextZoom);
    const dir = direction || (nextIdx > prevIdx ? "in" : "out");
    zoom = nextZoom;
    if (hostEl) {
      hostEl.dataset.zoomTransition = dir;
      setTimeout(() => {
        if (hostEl) delete hostEl.dataset.zoomTransition;
      }, 260);
    }
    window.takaPulse?.("skip");
    renderCalendar();
  }

  function selectDate(nextDate) {
    if (!parseYmd(nextDate)) return;
    const nextMonth = nextDate.slice(0, 7);
    if (nextMonth !== selectedDate.slice(0, 7)) {
      window.takaBoard?.resetPullRefresh({ animate: true });
      // Going back to the cached month starts no new read to supersede the old one.
      monthRead = null;
      loading = false;
    }
    selectedDate = nextDate;
    if (nextMonth !== loadedMonth) {
      void ensureMonthLoaded(nextMonth);
    } else {
      renderCalendar();
    }
  }

  function openItemAction(item) {
    if (item.taskId) {
      location.hash = "#tasks/" + item.taskId;
      return;
    }
    if (item.canEdit !== false && typeof editPlan === "function") {
      const plan = liveBoard.overview()?.schedules?.find((s) => s.id === item.scheduleId);
      if (plan) {
        editPlan(plan);
        return;
      }
    }
    if (item.scheduleId) {
      location.hash = "#schedules/plan/" + encodeURIComponent(item.scheduleId);
    }
  }

  function statusLabel(item) {
    const base = item.kind === "planned"
      ? "予定"
      : ({
          pending: "未着手",
          in_progress: "進行中",
          waiting_for_input: "確認待ち",
          completed: "完了",
          cancelled: "中止",
        }[item.status] || "予定");
    return item.sharedProject ? `共有・${base}` : base;
  }

  // The board and calendar load independently. Update only the labels when
  // the board arrives or a project is renamed, keeping the selected day and focus.
  let projectLabel = () => "";
  function setProjectLabel(render) {
    projectLabel = render;
    for (const slot of hostEl?.querySelectorAll("[data-cal-project]") ?? []) {
      slot.innerHTML = projectLabel(slot.dataset.calProject);
    }
  }

  function appendProject(container, projectId) {
    if (!projectId) return;
    const slot = document.createElement("span");
    slot.dataset.calProject = projectId;
    slot.innerHTML = projectLabel(projectId);
    container.append(slot);
  }

  function renderEventCard(item) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sched-cal-event";
    btn.dataset.kind = item.kind || "planned";
    btn.dataset.status = item.status || "planned";
    if (item.sharedProject) btn.dataset.shared = "true";
    btn.innerHTML = `<span class="sched-cal-event__dot" aria-hidden="true"></span>
      <span class="sched-cal-event__time"></span>
      <span class="sched-cal-event__main">
        <strong class="sched-cal-event__title"></strong>
        <small class="sched-cal-event__meta"><span class="sched-cal-event__assignee"></span></small>
      </span>
      <span class="sched-cal-event__badge"></span>`;
    btn.querySelector(".sched-cal-event__time").textContent = item.time || "--:--";
    btn.querySelector(".sched-cal-event__title").textContent = item.title || "定期タスク";
    const plan = typeof liveBoard !== "undefined"
      ? liveBoard.overview()?.schedules?.find((s) => s.id === item.scheduleId)
      : null;
    const stepCount = plan?.workflow?.steps?.length || 0;
    const workflowNote = stepCount
      ? `全${stepCount}工程${plan.workflow.step_starts?.some(Boolean) ? "・開始指定あり" : ""}`
      : "";
    const assigneeMeta = item.assignedToOwner
      ? (item.assignedToMe ? "自分担当" : `${item.assignedUserName || "所有者"}担当`)
      : item.agentName || "担当 AI";
    const metaParts = [
      item.sharedProject && item.canEdit === false ? "閲覧専用（共有）" : "",
      assigneeMeta,
      workflowNote,
    ].filter(Boolean);
    btn.querySelector(".sched-cal-event__assignee").textContent = metaParts.join(" · ");
    appendProject(btn.querySelector(".sched-cal-event__meta"), item.projectId);
    btn.querySelector(".sched-cal-event__badge").textContent = statusLabel(item);
    btn.onclick = () => openItemAction(item);
    return btn;
  }

  function renderHourlyStrip(container, groups, timeline = false) {
    if (!groups.length) return;
    const strip = document.createElement("div");
    strip.className = "sched-cal-hourly-strip";
    for (const grp of groups) {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "sched-cal-hourly-pill";
      const title = document.createElement("span");
      title.textContent = `${timeline ? "毎時まとめ" : "毎時"}：${grp.title}`;
      const range = timeline ? "" : `・${grp.firstTime}〜${grp.lastTime}`;
      pill.append(title, `（${grp.count}回${range}）`);
      appendProject(pill, grp.projectId);
      pill.onclick = () => openItemAction(grp.items[0]);
      strip.append(pill);
    }
    container.append(strip);
  }

  function renderAgenda(container, dayItems) {
    const { regular, hourlyGroups } = groupDayEvents(dayItems, collapseHourly);
    const p = parseYmd(selectedDate);
    const weekday = WEEKDAY_LABELS[isoWeekdayOf(selectedDate) - 1];
    const head = document.createElement("div");
    head.className = "sched-cal-agenda__head";
    const title = document.createElement("h2");
    title.textContent = p ? `${p.m}月${p.d}日（${weekday}）の予定` : "選択日の予定";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "sched-cal-add-day";
    addBtn.textContent = "＋ この日に予定を追加";
    addBtn.onclick = () => {
      if (typeof editPlan === "function") editPlan(null, seedRuleForDate(selectedDate));
    };
    head.append(title, addBtn);
    container.append(head);

    renderHourlyStrip(container, hourlyGroups);

    if (!regular.length && !hourlyGroups.length) {
      const empty = document.createElement("p");
      empty.className = "sched-cal-empty";
      empty.textContent = "この日に予定されている定期タスクはありません。";
      container.append(empty);
      return;
    }

    const list = document.createElement("div");
    list.className = "sched-cal-event-list";
    for (const item of regular) list.append(renderEventCard(item));
    container.append(list);
  }

  function renderDayTimeline(stage, dayItems) {
    const { regular, hourlyGroups } = groupDayEvents(dayItems, collapseHourly);
    const wrap = document.createElement("div");
    wrap.className = "sched-cal-timeline";

    renderHourlyStrip(wrap, hourlyGroups, true);

    const byHour = new Map();
    let minHour = 7;
    let maxHour = 21;
    for (const item of regular) {
      const h = Number(String(item.time || "09:00").slice(0, 2));
      if (Number.isFinite(h)) {
        minHour = Math.min(minHour, h);
        maxHour = Math.max(maxHour, h);
        const bucket = byHour.get(h) || [];
        bucket.push(item);
        byHour.set(h, bucket);
      }
    }

    const nowJst = new Date(Date.now() + 9 * 3600000);
    const nowHour = nowJst.getUTCHours();
    const isToday = selectedDate === (calendarData?.today || todayJst());

    for (let h = minHour; h <= maxHour; h++) {
      const row = document.createElement("div");
      row.className = "sched-cal-tl-row";
      if (isToday && h === nowHour) row.dataset.now = "true";
      const label = document.createElement("span");
      label.className = "sched-cal-tl-hour";
      label.textContent = `${pad2(h)}:00`;
      const slot = document.createElement("div");
      slot.className = "sched-cal-tl-slot";
      const items = byHour.get(h) || [];
      if (items.length) {
        for (const item of items) slot.append(renderEventCard(item));
      } else {
        const dash = document.createElement("span");
        dash.className = "sched-cal-tl-line";
        slot.append(dash);
      }
      row.append(label, slot);
      wrap.append(row);
    }

    const addBar = document.createElement("div");
    addBar.className = "sched-cal-timeline__foot";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "sched-cal-add-day";
    addBtn.textContent = "＋ この日に予定を追加";
    addBtn.onclick = () => {
      if (typeof editPlan === "function") editPlan(null, seedRuleForDate(selectedDate));
    };
    addBar.append(addBtn);
    stage.append(wrap, addBar);
  }

  function renderWeekOverview(stage, daysMap, today) {
    const overview = document.createElement("div");
    overview.className = "sched-cal-week-overview";
    overview.setAttribute("role", "list");
    overview.setAttribute("aria-label", "今週の予定一覧");
    const weekDays = buildWeekDays(selectedDate);
    for (const wd of weekDays) {
      const items = daysMap[wd.date] || [];
      const { regular, hourlyGroups } = groupDayEvents(items, collapseHourly);
      const total = regular.length + hourlyGroups.length;
      const row = document.createElement("button");
      row.type = "button";
      row.className = "sched-cal-week-row";
      row.dataset.weekRowDate = wd.date;
      if (wd.date === today) row.dataset.today = "true";
      if (wd.date === selectedDate) row.setAttribute("aria-current", "date");

      const dayEl = document.createElement("span");
      dayEl.className = "sched-cal-week-row__date";
      if (wd.isoWeekday === 6) dayEl.classList.add("is-sat");
      if (wd.isoWeekday === 7) dayEl.classList.add("is-sun");
      dayEl.textContent = `${wd.month}/${wd.day}（${wd.weekdayLabel}）`;

      const summaryEl = document.createElement("span");
      summaryEl.className = "sched-cal-week-row__summary";
      if (total === 0) {
        summaryEl.classList.add("is-empty");
        summaryEl.textContent = "予定なし";
      } else {
        const parts = [];
        if (regular.length) {
          parts.push(`${regular[0].time || "--:--"} ${regular[0].title || "定期タスク"}`);
        } else if (hourlyGroups.length) {
          parts.push(`毎時：${hourlyGroups[0].title || "定期タスク"}（${hourlyGroups[0].count}回）`);
        }
        if (total > 1) parts.push(`他${total - 1}件`);
        summaryEl.textContent = parts.join(" · ");
      }

      const countEl = document.createElement("span");
      countEl.className = "sched-cal-week-row__count";
      countEl.textContent = total ? `${total}件` : "—";

      row.append(dayEl, summaryEl, countEl);
      row.onclick = () => selectDate(wd.date);
      overview.append(row);
    }
    stage.append(overview);
  }

  function renderDaySummary(container, dayItems) {
    container.replaceChildren();
    const { regular, hourlyGroups } = groupDayEvents(dayItems, collapseHourly);
    const p = parseYmd(selectedDate);
    const weekday = WEEKDAY_LABELS[isoWeekdayOf(selectedDate) - 1];
    const head = document.createElement("div");
    head.className = "sched-cal-agenda__head";
    const title = document.createElement("h2");
    title.textContent = p ? `${p.m}月${p.d}日（${weekday}）の概要` : "選択日の概要";
    head.append(title);

    const completed = regular.filter((item) => item.status === "completed").length;
    const waiting = regular.filter((item) => item.status === "waiting_for_input").length;
    const stats = document.createElement("dl");
    stats.className = "sched-cal-day-stats";
    const pairs = [
      ["定期予定", `${regular.length}件`],
      ["毎時まとめ", `${hourlyGroups.length}件`],
      ["完了", `${completed}件`],
      ["確認待ち", `${waiting}件`],
    ];
    for (const [label, val] of pairs) {
      const box = document.createElement("div");
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = val;
      box.append(dt, dd);
      stats.append(box);
    }

    const note = document.createElement("p");
    note.className = "sched-cal-day-summary__note";
    note.textContent = "左のタイムラインをスクロールして各時刻の予定を確認できます。Ctrl+ホイールで週・月表示へ切り替えられます。";

    const nav = document.createElement("div");
    nav.className = "sched-cal-day-summary__nav";
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.textContent = "‹ 前の日";
    prevBtn.onclick = () => selectDate(shiftDateByZoom(selectedDate, "day", -1));
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.textContent = "次の日 ›";
    nextBtn.onclick = () => selectDate(shiftDateByZoom(selectedDate, "day", 1));
    nav.append(prevBtn, nextBtn);

    container.append(head, stats, note, nav);
  }

  function renderCalendar() {
    if (!hostEl) return;
    const page = document.getElementById("page-schedules");
    const isCal = viewMode === "calendar";
    if (page) page.dataset.scheduleView = viewMode;
    hostEl.hidden = !isCal;
    if (toggleEl) {
      for (const b of toggleEl.querySelectorAll("button[data-sched-view]")) {
        b.setAttribute("aria-pressed", String(b.dataset.schedView === viewMode));
      }
    }
    if (!isCal) return;

    const escapeAttr = (value) =>
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(String(value))
        : String(value).replace(/["\\]/g, "\\$&");
    const focusedEl = hostEl.contains(document.activeElement) ? document.activeElement : null;
    const focusSelector = focusedEl?.matches("[data-date]")
      ? `[data-date="${escapeAttr(focusedEl.dataset.date)}"]`
      : focusedEl?.matches("[data-cal-shift]")
        ? `[data-cal-shift="${escapeAttr(focusedEl.dataset.calShift)}"]`
        : focusedEl?.matches("[data-cal-zoom]")
          ? `[data-cal-zoom="${escapeAttr(focusedEl.dataset.calZoom)}"]`
          : focusedEl?.matches("[data-cal-today]")
            ? "[data-cal-today]"
            : focusedEl?.matches("[data-cal-hourly]")
              ? "[data-cal-hourly]"
              : focusedEl?.matches(".sched-cal-retry")
                ? ".sched-cal-retry"
                : null;
    const restoreFocus = () => {
      if (!focusSelector) return;
      hostEl.querySelector(focusSelector)?.focus({ preventScroll: true });
    };

    const today = calendarData?.today || todayJst();
    const daysMap = calendarData?.days || {};
    const p = parseYmd(selectedDate);
    const titleText =
      zoom === "day" && p
        ? `${p.y}年${p.m}月${p.d}日（${WEEKDAY_LABELS[isoWeekdayOf(selectedDate) - 1]}）`
        : zoom === "week" && p
          ? `${p.y}年${p.m}月（週表示）`
          : p
            ? `${p.y}年${p.m}月`
            : "";

    const scrollerSelector = ".sched-cal-week-overview, .sched-cal-timeline";
    const prevScroller = hostEl.querySelector(scrollerSelector);
    const prevScrollTop = prevScroller && hostEl.dataset.zoom === zoom ? prevScroller.scrollTop : 0;
    const restoreScroll = () => {
      if (prevScrollTop > 0) hostEl.querySelector(scrollerSelector)?.scrollTo(0, prevScrollTop);
    };

    hostEl.dataset.zoom = zoom;
    hostEl.innerHTML = `<div class="sched-cal-toolbar">
        <div class="sched-cal-nav">
          <button type="button" data-cal-shift="-1" aria-label="前へ">‹</button>
          <strong class="sched-cal-period"></strong>
          <button type="button" data-cal-shift="1" aria-label="次へ">›</button>
          <button type="button" data-cal-today class="sched-cal-today">今日</button>
        </div>
        <div class="sched-cal-zoom-bar">
          <div class="sched-cal-zoom-pills" role="group" aria-label="表示粒度（ピンチで切替）">
            <button type="button" data-cal-zoom="month" aria-pressed="${zoom === "month"}">月</button>
            <button type="button" data-cal-zoom="week" aria-pressed="${zoom === "week"}">週</button>
            <button type="button" data-cal-zoom="day" aria-pressed="${zoom === "day"}">日</button>
          </div>
          <label class="sched-cal-hourly-toggle">
            <input type="checkbox" data-cal-hourly ${collapseHourly ? "checked" : ""}>
            <span>毎時をまとめる</span>
          </label>
        </div>
      </div>
      <div class="sched-cal-layout">
        <div class="sched-cal-stage" data-calendar-stage>
          <div class="sched-cal-pinch-pill" aria-live="polite" hidden></div>
        </div>
        <section class="sched-cal-agenda" aria-label="選択日の定期予定"></section>
        <aside class="sched-cal-day-summary" aria-label="選択日の概要" hidden></aside>
      </div>
      <p class="sched-cal-hint">2本指ピンチ（PCは Ctrl+ホイール）で 月 ⇄ 週 ⇄ 日 を滑らかに切替</p>`;

    hostEl.querySelector(".sched-cal-period").textContent = titleText;
    for (const btn of hostEl.querySelectorAll("[data-cal-shift]")) {
      btn.onclick = () => selectDate(shiftDateByZoom(selectedDate, zoom, Number(btn.dataset.calShift)));
    }
    hostEl.querySelector("[data-cal-today]").onclick = () => selectDate(today);
    for (const btn of hostEl.querySelectorAll("[data-cal-zoom]")) {
      btn.onclick = () => applyZoom(btn.dataset.calZoom);
    }
    hostEl.querySelector("[data-cal-hourly]").onchange = (e) => {
      collapseHourly = Boolean(e.target.checked);
      renderCalendar();
    };

    const stage = hostEl.querySelector(".sched-cal-stage");
    const agenda = hostEl.querySelector(".sched-cal-agenda");
    const daySummary = hostEl.querySelector(".sched-cal-day-summary");
    bindPinchZoom(stage);

    if (loading && !calendarData) {
      hostEl.setAttribute("aria-busy", "true");
      const cellCount = buildMonthGrid(selectedDate.slice(0, 7)).length || 35;
      stage.insertAdjacentHTML(
        "beforeend",
        window.takaLoading
          ? window.takaLoading.scheduleCalendarStage(zoom, cellCount, "カレンダーを読み込んでいます…")
          : '<p class="sched-cal-empty">カレンダーを読み込んでいます…</p>',
      );
      if (zoom === "day") {
        agenda.hidden = true;
        daySummary.hidden = false;
        daySummary.innerHTML = window.takaLoading
          ? window.takaLoading.scheduleCalendarAgenda("選択日の概要を読み込んでいます…")
          : "";
      } else {
        agenda.hidden = false;
        daySummary.hidden = true;
        agenda.innerHTML = window.takaLoading
          ? window.takaLoading.scheduleCalendarAgenda("選択日の予定を読み込んでいます…")
          : "";
      }
      restoreFocus();
      return;
    }

    if (loading) hostEl.setAttribute("aria-busy", "true");
    else hostEl.removeAttribute("aria-busy");

    if (fetchError && !calendarData) {
      agenda.hidden = true;
      daySummary.hidden = true;
      const errBox = document.createElement("div");
      errBox.className = "sched-cal-error";
      errBox.setAttribute("role", "alert");
      const msg = document.createElement("p");
      msg.textContent = "カレンダーを読み込めませんでした。通信状態を確認して再試行してください。";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "sched-cal-retry";
      retry.textContent = "再読み込み";
      retry.onclick = () => void ensureMonthLoaded(selectedDate.slice(0, 7), { force: true });
      errBox.append(msg, retry);
      stage.append(errBox);
      restoreFocus();
      return;
    }

    const dayItems = daysMap[selectedDate] || [];

    const buildWeekdayHeader = () => {
      const head = document.createElement("div");
      head.className = "sched-cal-weekdays";
      for (const [i, wd] of WEEKDAY_LABELS.entries()) {
        const s = document.createElement("span");
        s.textContent = wd;
        if (i === 5) s.className = "is-sat";
        if (i === 6) s.className = "is-sun";
        head.append(s);
      }
      return head;
    };

    const buildDots = (total) => {
      const dots = document.createElement("span");
      dots.className = "sched-cal-cell__dots";
      const dotCount = Math.min(3, total);
      for (let i = 0; i < dotCount; i++) {
        dots.append(document.createElement("i"));
      }
      if (total > 3) {
        const more = document.createElement("em");
        more.textContent = `+${total - 3}`;
        dots.append(more);
      }
      return dots;
    };

    const buildWeekStrip = () => {
      const strip = document.createElement("div");
      strip.className = "sched-cal-week-strip";
      const weekDays = buildWeekDays(selectedDate);
      for (const wd of weekDays) {
        const items = daysMap[wd.date] || [];
        const { regular, hourlyGroups } = groupDayEvents(items, collapseHourly);
        const total = regular.length + hourlyGroups.length;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sched-cal-week-day";
        btn.dataset.date = wd.date;
        if (wd.date === today) btn.dataset.today = "true";
        if (wd.date === selectedDate) btn.setAttribute("aria-pressed", "true");
        btn.setAttribute("aria-label", `${wd.date}（${wd.weekdayLabel}） ${total}件`);
        const num = document.createElement("span");
        num.className = "sched-cal-week-day__num";
        num.textContent = String(wd.day);
        btn.append(num, buildDots(total));
        btn.onclick = () => selectDate(wd.date);
        strip.append(btn);
      }
      return strip;
    };

    if (zoom === "month") {
      agenda.hidden = false;
      daySummary.hidden = true;
      const head = buildWeekdayHeader();
      const grid = document.createElement("div");
      grid.className = "sched-cal-grid";
      const cells = buildMonthGrid(selectedDate.slice(0, 7));
      for (const cell of cells) {
        const items = daysMap[cell.date] || [];
        const { regular, hourlyGroups } = groupDayEvents(items, collapseHourly);
        const total = regular.length + hourlyGroups.length;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sched-cal-cell";
        btn.dataset.date = cell.date;
        if (!cell.inMonth) btn.dataset.outside = "true";
        if (cell.date === today) btn.dataset.today = "true";
        if (cell.date === selectedDate) btn.setAttribute("aria-pressed", "true");
        btn.setAttribute("aria-label", `${cell.date} ${total}件`);
        const num = document.createElement("span");
        num.className = "sched-cal-cell__num";
        num.textContent = String(cell.day);
        btn.append(num, buildDots(total));
        btn.onclick = () => selectDate(cell.date);
        grid.append(btn);
      }
      stage.append(head, grid);
      renderAgenda(agenda, dayItems);
    } else if (zoom === "week") {
      agenda.hidden = false;
      daySummary.hidden = true;
      const weekHead = document.createElement("div");
      weekHead.className = "sched-cal-week-head";
      weekHead.append(buildWeekdayHeader(), buildWeekStrip());
      stage.append(weekHead);
      renderWeekOverview(stage, daysMap, today);
      renderAgenda(agenda, dayItems);
    } else {
      agenda.hidden = true;
      daySummary.hidden = false;
      const dayStrip = document.createElement("div");
      dayStrip.className = "sched-cal-day-strip";
      dayStrip.append(buildWeekdayHeader(), buildWeekStrip());
      stage.append(dayStrip);
      renderDayTimeline(stage, dayItems);
      renderDaySummary(daySummary, dayItems);
    }
    restoreScroll();
    restoreFocus();
  }

  function bindPinchZoom(stage) {
    let pinchStartDist = 0;
    let lastScale = 1;
    let wheelAccum = 0;
    let wheelTimer = null;
    const pill = stage.querySelector(".sched-cal-pinch-pill");
    const zoomLabels = { month: "月表示", week: "週表示", day: "日タイムライン" };

    function touchDistance(t1, t2) {
      return Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
    }

    function setPinchOrigin(t1, t2) {
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const ox = Math.max(0, Math.min(100, (((t1.clientX + t2.clientX) / 2 - rect.left) / rect.width) * 100));
      const oy = Math.max(0, Math.min(100, (((t1.clientY + t2.clientY) / 2 - rect.top) / rect.height) * 100));
      stage.style.setProperty("--cal-pinch-ox", ox.toFixed(1) + "%");
      stage.style.setProperty("--cal-pinch-oy", oy.toFixed(1) + "%");
    }

    function startPinch(t1, t2) {
      pinchStartDist = Math.max(10, touchDistance(t1, t2));
      lastScale = 1;
      setPinchOrigin(t1, t2);
      stage.dataset.pinching = "true";
    }

    stage.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 2) startPinch(e.touches[0], e.touches[1]);
      },
      { passive: true },
    );

    stage.addEventListener(
      "touchmove",
      (e) => {
        if (e.touches.length !== 2) return;
        if (!pinchStartDist) startPinch(e.touches[0], e.touches[1]);
        e.preventDefault();
        const dist = touchDistance(e.touches[0], e.touches[1]);
        lastScale = Math.max(0.55, Math.min(1.8, dist / pinchStartDist));
        const visualScale = smoothPinchVisualScale(lastScale);
        stage.style.setProperty("--cal-pinch-scale", String(visualScale));
        if (pill) {
          const target = nextZoomLevel(zoom, lastScale);
          if (target !== zoom) {
            pill.textContent = `${zoomLabels[target]}へ切替`;
            pill.hidden = false;
          } else {
            pill.hidden = true;
          }
        }
      },
      { passive: false },
    );

    const endPinch = () => {
      if (!pinchStartDist) return;
      const committed = nextZoomLevel(zoom, lastScale);
      pinchStartDist = 0;
      lastScale = 1;
      delete stage.dataset.pinching;
      stage.style.removeProperty("--cal-pinch-scale");
      stage.style.removeProperty("--cal-pinch-ox");
      stage.style.removeProperty("--cal-pinch-oy");
      if (pill) pill.hidden = true;
      if (committed !== zoom) applyZoom(committed);
    };
    stage.addEventListener("touchend", endPinch);
    stage.addEventListener("touchcancel", endPinch);

    // Desktop trackpad pinch (ctrlKey + wheel)
    stage.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const dir = e.deltaY < 0 ? 1 : e.deltaY > 0 ? -1 : 0;
        if (!dir) return;
        const now = Date.now();
        if (dir === lastWheelDir && now < wheelLockUntil) return;
        wheelAccum += -e.deltaY;
        clearTimeout(wheelTimer);
        wheelTimer = setTimeout(() => {
          wheelAccum = 0;
        }, 240);
        if (wheelAccum >= 45) {
          wheelAccum = 0;
          lastWheelDir = 1;
          wheelLockUntil = now + 260;
          applyZoom(nextZoomLevel(zoom, PINCH_ZOOM_IN_SCALE + 0.1));
        } else if (wheelAccum <= -45) {
          wheelAccum = 0;
          lastWheelDir = -1;
          wheelLockUntil = now + 260;
          applyZoom(nextZoomLevel(zoom, PINCH_ZOOM_OUT_SCALE - 0.1));
        }
      },
      { passive: false },
    );
  }

  function mount(options) {
    if (typeof document === "undefined" || !document.body?.hasAttribute("data-authenticated")) return;
    const page = document.getElementById("page-schedules");
    const titleEl = page?.querySelector(":scope > .title");
    const activeEl = document.getElementById("active");
    const plansEl = document.getElementById("plans");
    if (!page || !plansEl) return;

    viewMode = readSavedView();
    if (!toggleEl) {
      toggleEl = document.createElement("div");
      toggleEl.className = "sched-view-toggle";
      toggleEl.setAttribute("role", "group");
      toggleEl.setAttribute("aria-label", "定期タスクの表示切替");
      const listIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>';
      const calIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z"/></svg>';
      toggleEl.innerHTML = `<button type="button" data-sched-view="list" aria-pressed="true" aria-label="リスト表示" title="リスト表示">${listIcon}<span class="sr-only">リスト</span></button>
        <button type="button" data-sched-view="calendar" aria-pressed="false" aria-label="カレンダー表示" title="カレンダー表示">${calIcon}<span class="sr-only">カレンダー</span></button>`;
      for (const b of toggleEl.querySelectorAll("button")) {
        b.onclick = () => {
          saveView(b.dataset.schedView);
          renderCalendar();
          if (viewMode === "calendar") void ensureMonthLoaded(selectedDate.slice(0, 7));
        };
      }
      if (titleEl) {
        const newPlanBtn = titleEl.querySelector("#new-plan");
        if (newPlanBtn) newPlanBtn.before(toggleEl);
        else titleEl.append(toggleEl);
      } else {
        (activeEl || plansEl).before(toggleEl);
      }
    }

    if (!hostEl) {
      hostEl = document.createElement("section");
      hostEl.id = "schedule-calendar";
      hostEl.className = "sched-calendar";
      hostEl.hidden = true;
      plansEl.after(hostEl);
    }

    renderCalendar();
    const shouldLoad =
      options?.load !== undefined
        ? Boolean(options.load)
        : typeof location === "undefined" ||
          location.hash === "#schedules" ||
          location.hash.startsWith("#schedules/");
    if (shouldLoad) activeOnSchedules = true;
    if (viewMode === "calendar" && shouldLoad) void ensureMonthLoaded(selectedDate.slice(0, 7));
  }

  let activeOnSchedules = false;
  function enterSchedules() {
    activeOnSchedules = true;
    mount({ load: false });
    if (viewMode === "calendar") void ensureMonthLoaded(selectedDate.slice(0, 7), { force: true });
  }
  function onRoute(page) {
    if (page === "schedules") {
      if (!activeOnSchedules) enterSchedules();
    } else {
      activeOnSchedules = false;
    }
  }

  const api = {
    ZOOM_LEVELS,
    PINCH_ZOOM_IN_SCALE,
    PINCH_ZOOM_OUT_SCALE,
    nextZoomLevel,
    smoothPinchVisualScale,
    buildMonthGrid,
    buildWeekDays,
    groupDayEvents,
    setProjectLabel,
    seedRuleForDate,
    shiftDateByZoom,
    statusLabel,
    mount,
    onRoute,
    refresh: ({ manual = false } = {}) => {
      if (viewMode === "calendar") return ensureMonthLoaded(selectedDate.slice(0, 7), { force: true, manual });
    },
    setZoom: applyZoom,
  };

  if (typeof window !== "undefined") {
    window.takaScheduleCalendar = api;
    if (typeof document !== "undefined") {
      mount();
      window.addEventListener("hashchange", () => {
        if (location.hash === "#schedules") {
          if (!activeOnSchedules) enterSchedules();
        } else {
          activeOnSchedules = false;
        }
      });
    }
  }
})();
