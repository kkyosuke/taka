/* Shared loading skeleton and inline busy builders (SSOT).
   See docs/loading-ui.md. Never render interactive controls inside skeletons. */
(() => {
  function esc(value) {
    return String(value ?? "").replace(
      /[&<>"']/g,
      (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] || ch,
    );
  }

  function bar(width, height = 12, extra = "") {
    const cls = extra ? `taka-sk ${extra}` : "taka-sk";
    return `<span class="${cls}" style="inline-size:${width};block-size:${height}px"></span>`;
  }

  function wrapHost(announcement, body, extraClass = "board-load") {
    const cls = extraClass ? `${extraClass} taka-sk-host` : "taka-sk-host";
    return `<div class="${cls}" role="status" aria-busy="true"><span class="sr-only taka-sr-only">${esc(announcement)}</span>${body}</div>`;
  }

  function taskBoard(announcement = "タスクを読み込んでいます…") {
    const widths = [
      ["76%", "58%"],
      ["82%", "64%"],
      ["70%", "54%"],
      ["74%", "62%"],
    ];
    const cols = widths
      .map(
        ([w1, w2]) => `<div class="taka-sk-board-col">
        <div class="taka-sk-board-head">${bar("13px", 13, "taka-sk--circle")}${bar("48%", 14, "taka-sk--strong")}${bar("22px", 16)}</div>
        <div class="taka-sk-board-card">
          <div class="taka-sk-row-between">${bar("44px", 10)}${bar("54px", 16)}</div>
          ${bar(w1, 14, "taka-sk--strong")}
          ${bar(w2, 10)}
          <div class="taka-sk-row-flex">${bar("24px", 24, "taka-sk--circle")}${bar("38%", 10)}</div>
        </div>
        <div class="taka-sk-board-card">
          <div class="taka-sk-row-between">${bar("44px", 10)}${bar("48px", 16)}</div>
          ${bar(w2, 14, "taka-sk--strong")}
          ${bar("80%", 10)}
          <div class="taka-sk-row-flex">${bar("24px", 24, "taka-sk--circle")}${bar("34%", 10)}</div>
        </div>
      </div>`,
      )
      .join("");
    return wrapHost(announcement, `<div class="taka-sk-board" aria-hidden="true">${cols}</div>`);
  }

  function taskList(announcement = "タスクを読み込んでいます…", rows = 3) {
    const widths = ["78%", "66%", "84%", "72%"];
    const items = Array.from({ length: rows }, (_, i) => {
      const titleW = widths[i % widths.length];
      return `<div class="taka-sk-list-item">
        <div class="taka-sk-row-between">${bar("56px", 18)}${bar("46px", 10)}</div>
        ${bar(titleW, 15, "taka-sk--strong")}
        <div class="taka-sk-row-flex">${bar("24px", 24, "taka-sk--circle")}${bar("42%", 10)}</div>
      </div>`;
    }).join("");
    const body = `<div class="taka-sk-list" aria-hidden="true"><div class="taka-sk-list-group">
      <div class="taka-sk-list-head">${bar("92px", 13, "taka-sk--strong")}${bar("28px", 16)}</div>
      ${items}
    </div></div>`;
    return wrapHost(announcement, body);
  }

  function scheduleList(announcement = "タスクを読み込んでいます…", count = 3) {
    const widths = ["64%", "54%", "70%"];
    const cards = Array.from({ length: count }, (_, i) => `<div class="taka-sk-schedule-card">
      <div class="taka-sk-row-between">${bar(widths[i % widths.length], 16, "taka-sk--strong")}${bar("54px", 22)}</div>
      <div class="taka-sk-row-flex">${bar("84px", 12)}${bar("112px", 12)}</div>
      <div class="taka-sk-row-between">${bar("48%", 10)}${bar("64px", 10)}</div>
    </div>`).join("");
    return wrapHost(announcement, `<div class="taka-sk-schedules" aria-hidden="true">${cards}</div>`);
  }

  function dependencyView(announcement = "タスクを読み込んでいます…") {
    const body = `<div class="taka-sk-dependencies" aria-hidden="true">
      <div class="taka-sk-dep-list">
        ${bar("48%", 14, "taka-sk--strong")}
        ${bar("88%", 44, "taka-sk--rect")}
        ${bar("88%", 44, "taka-sk--rect")}
        ${bar("74%", 44, "taka-sk--rect")}
      </div>
      <div class="taka-sk-dep-canvas">
        <div class="taka-sk-row-between">${bar("42%", 16, "taka-sk--strong")}${bar("84px", 22)}</div>
        <div class="taka-sk-dep-nodes">
          <div class="taka-sk-dep-node">${bar("42px", 10)}${bar("82%", 14, "taka-sk--strong")}${bar("58%", 10)}</div>
          <div class="taka-sk-dep-node">${bar("42px", 10)}${bar("76%", 14, "taka-sk--strong")}${bar("52%", 10)}</div>
          <div class="taka-sk-dep-node">${bar("42px", 10)}${bar("88%", 14, "taka-sk--strong")}${bar("64%", 10)}</div>
          <div class="taka-sk-dep-node">${bar("42px", 10)}${bar("70%", 14, "taka-sk--strong")}${bar("48%", 10)}</div>
        </div>
      </div>
    </div>`;
    return wrapHost(announcement, body);
  }

  function createForm(announcement = "タスクを読み込んでいます…") {
    const body = `<div class="taka-sk-form" aria-hidden="true">
      <div class="taka-sk-form-field">${bar("72px", 12, "taka-sk--strong")}${bar("100%", 44, "taka-sk--rect")}</div>
      <div class="taka-sk-form-field">${bar("84px", 12, "taka-sk--strong")}${bar("100%", 116, "taka-sk--rect")}</div>
      <div class="taka-sk-row-between">${bar("46%", 44, "taka-sk--rect")}${bar("46%", 44, "taka-sk--rect")}</div>
      <div class="taka-sk-row-between">${bar("108px", 44, "taka-sk--rect")}${bar("120px", 44, "taka-sk--rect taka-sk--strong")}</div>
    </div>`;
    return wrapHost(announcement, body);
  }

  function detail(announcement = "履歴を読み込んでいます") {
    const body = `<div class="w-grid taka-sk-detail" aria-hidden="true">
      <div class="w-info">
        <div class="taka-sk-row-flex">${bar("74px", 22)}${bar("86px", 22)}</div>
        ${bar("38%", 13, "taka-sk--strong")}
        ${bar("94%", 12)}
        ${bar("86%", 12)}
        ${bar("62%", 12)}
        <div class="taka-sk-row-flex">${bar("28px", 28, "taka-sk--circle")}${bar("44%", 12)}</div>
        <div class="taka-sk-row-between">${bar("32%", 11)}${bar("48%", 11)}</div>
      </div>
      <div class="w-feed">
        <div class="taka-sk-row-between">${bar("34%", 15, "taka-sk--strong")}${bar("54px", 12)}</div>
        <div class="taka-sk-detail-event">
          <div class="taka-sk-row-flex">${bar("26px", 26, "taka-sk--circle")}${bar("36%", 12, "taka-sk--strong")}${bar("52px", 10)}</div>
          ${bar("92%", 11)}
          ${bar("74%", 11)}
        </div>
        <div class="taka-sk-detail-event">
          <div class="taka-sk-row-flex">${bar("26px", 26, "taka-sk--circle")}${bar("30%", 12, "taka-sk--strong")}${bar("52px", 10)}</div>
          ${bar("85%", 11)}
          ${bar("56%", 11)}
        </div>
      </div>
    </div>`;
    return `<div class="detail-loading taka-sk-host" role="status" aria-busy="true"><span class="sr-only taka-sr-only">${esc(announcement)}</span>${body}</div>`;
  }

  function instructionList(announcement = "指示を読み込んでいます") {
    const makeGroup = (count, headWidth) => `<div class="taka-sk-inst-group">
      ${bar(headWidth, 13, "taka-sk--strong")}
      <div class="taka-sk-inst-card">${Array.from({ length: count }, (_, i) => {
        const w = ["52%", "44%", "58%", "48%"][i % 4];
        return `<div class="taka-sk-inst-row">${bar("32px", 32, "taka-sk--rect")}${bar(w, 13, "taka-sk--strong")}<span style="margin-inline-start:auto"></span>${bar("60px", 22)}</div>`;
      }).join("")}</div>
    </div>`;
    const body = `<div class="taka-sk-instructions" aria-hidden="true">${makeGroup(4, "72px")}${makeGroup(2, "84px")}</div>`;
    return wrapHost(announcement, body, "rules-skeleton");
  }

  function dialogBody(announcement = "読み込み中…", variant = "default") {
    let inner = "";
    if (variant === "artifacts") {
      inner = `<div class="taka-sk-dialog taka-sk-dialog--artifacts" aria-hidden="true">
        <div class="taka-sk-row-flex">${bar("78px", 28, "taka-sk--rect")}${bar("78px", 28, "taka-sk--rect")}</div>
        ${bar("100%", 188, "taka-sk--rect")}
        <div class="taka-sk-row-between">${bar("44%", 12)}${bar("88px", 36, "taka-sk--rect")}</div>
      </div>`;
    } else if (variant === "image") {
      inner = `<div class="taka-sk-dialog taka-sk-dialog--image" aria-hidden="true">${bar("min(280px, 86%)", 180, "taka-sk--rect")}</div>`;
    } else if (variant === "learning") {
      inner = `<div class="taka-sk-dialog taka-sk-dialog--learning" aria-hidden="true">
        <div class="taka-sk-row-flex">${bar("84px", 24)}${bar("126px", 24)}</div>
        ${bar("64%", 12)}
        ${bar("94%", 12)}
        ${bar("80%", 12)}
        ${bar("100%", 108, "taka-sk--rect")}
        <div class="taka-sk-dialog-choices">${bar("100%", 44, "taka-sk--rect")}${bar("100%", 44, "taka-sk--rect")}</div>
        <div class="taka-sk-row-between">${bar("34%", 44, "taka-sk--rect")}${bar("56%", 44, "taka-sk--rect taka-sk--strong")}</div>
      </div>`;
    } else {
      inner = `<div class="taka-sk-dialog" aria-hidden="true">
        ${bar("56%", 16, "taka-sk--strong")}
        ${bar("96%", 12)}
        ${bar("88%", 12)}
        ${bar("100%", 84, "taka-sk--rect")}
        <div class="taka-sk-row-between">${bar("32%", 12)}${bar("96px", 36, "taka-sk--rect")}</div>
      </div>`;
    }
    return wrapHost(announcement, inner, "dialog-loading");
  }

  function pickerList(announcement = "ボードを読み込んでいます…", rows = 3) {
    const widths = ["64%", "52%", "70%"];
    const items = Array.from({ length: rows }, (_, i) => `<div class="taka-sk-picker-row">
      ${bar("24px", 24, "taka-sk--rect")}${bar(widths[i % widths.length], 13)}
    </div>`).join("");
    return wrapHost(announcement, `<div class="taka-sk-picker" aria-hidden="true">${items}</div>`, "picker-loading");
  }

  function adminTableRows(colCount, rowCount = 4) {
    const widths = ["62%", "48%", "74%", "56%", "42%", "68%", "50%"];
    return Array.from({ length: rowCount }, (_, r) => {
      const cells = Array.from({ length: colCount }, (_, c) => {
        const w = widths[(r + c) % widths.length];
        return `<td><div class="taka-sk-admin-table-cell" aria-hidden="true">${bar(w, 12)}</div></td>`;
      }).join("");
      return `<tr class="taka-sk-admin-row">${cells}</tr>`;
    }).join("");
  }

  function adminStat(label) {
    return `<div class="taka-sk-admin-stat" aria-hidden="true">
      ${label ? "" : bar("44%", 12)}
      ${bar("54%", 26, "taka-sk--strong")}
      ${bar("68%", 11)}
    </div>`;
  }

  function adminChart(announcement = "読み込んでいます…") {
    const heights = [48, 76, 62, 108, 92, 128, 114];
    const bars = heights.map((h) => bar("100%", h, "taka-sk--rect")).join("");
    const body = `<div class="taka-sk-admin-chart" aria-hidden="true">
      <div class="taka-sk-admin-bars">${bars}</div>
      <div class="taka-sk-row-between">${bar("42px", 10)}${bar("42px", 10)}${bar("42px", 10)}</div>
    </div>`;
    return wrapHost(announcement, body, "chart-status");
  }

  function adminMonitor(announcement = "監視情報を読み込んでいます…") {
    const panel = `<div class="taka-sk-admin-panel">
      ${bar("46%", 15, "taka-sk--strong")}
      ${bar("88%", 12)}
      ${bar("74%", 12)}
      <div class="taka-sk-row-between">${bar("38%", 24, "taka-sk--rect")}${bar("38%", 24, "taka-sk--rect")}</div>
    </div>`;
    return wrapHost(announcement, `<div class="taka-sk-admin-monitor" aria-hidden="true">${panel}${panel}${panel}</div>`, "monitor-loading");
  }

  function scheduleCalendarStage(
    zoom = "month",
    cellCount = 35,
    announcement = "カレンダーを読み込んでいます…",
  ) {
    let body = "";
    if (zoom === "week") {
      const weekdays = ["月", "火", "水", "木", "金", "土", "日"]
        .map((w, i) => `<span${i === 5 ? ' class="is-sat"' : i === 6 ? ' class="is-sun"' : ""}>${w}</span>`)
        .join("");
      const cols = Array.from({ length: 7 }, (_, i) => `<div class="taka-sk-cal-week-day">
        ${bar("18px", 13, "taka-sk--strong")}
        ${bar(i % 2 === 0 ? "18px" : "8px", 6)}
      </div>`).join("");
      body = `<div class="taka-sk-cal-week" aria-hidden="true">
        <div class="sched-cal-weekdays">${weekdays}</div>
        <div class="sched-cal-week-strip">${cols}</div>
      </div>`;
    } else if (zoom === "day") {
      const rows = Array.from({ length: 6 }, (_, i) => `<div class="sched-cal-tl-row">
        ${bar("36px", 11)}
        ${bar(i % 2 === 0 ? "78%" : "54%", i % 2 === 0 ? 28 : 10, i % 2 === 0 ? "taka-sk--rect" : "")}
      </div>`).join("");
      body = `<div class="sched-cal-timeline taka-sk-cal-day" aria-hidden="true">${rows}</div>`;
    } else {
      const total = Math.max(28, Math.min(42, Number(cellCount) || 35));
      const weekdays = ["月", "火", "水", "木", "金", "土", "日"]
        .map((w, i) => `<span${i === 5 ? ' class="is-sat"' : i === 6 ? ' class="is-sun"' : ""}>${w}</span>`)
        .join("");
      const cells = Array.from({ length: total }, (_, i) => `<div class="taka-sk-cal-cell">
        ${bar("18px", 13, "taka-sk--strong")}
        ${bar(i % 3 === 0 ? "18px" : "8px", 6)}
      </div>`).join("");
      body = `<div class="taka-sk-cal-month" aria-hidden="true">
        <div class="sched-cal-weekdays">${weekdays}</div>
        <div class="sched-cal-grid">${cells}</div>
      </div>`;
    }
    return wrapHost(announcement, body, "sched-cal-loading");
  }

  function scheduleCalendarAgenda(announcement = "予定を読み込んでいます…") {
    const widths = ["64%", "48%"];
    const events = widths
      .map(
        (w) => `<div class="taka-sk-cal-event">
        ${bar("8px", 8)}
        ${bar("38px", 12, "taka-sk--strong")}
        <div class="taka-sk-cal-event-main">${bar(w, 13, "taka-sk--strong")}${bar("44%", 11)}</div>
        ${bar("40px", 18)}
      </div>`,
      )
      .join("");
    const body = `<div class="taka-sk-cal-agenda" aria-hidden="true">
      <div class="taka-sk-cal-agenda-head">${bar("112px", 16, "taka-sk--strong")}${bar("126px", 36, "taka-sk--rect")}</div>
      <div class="sched-cal-event-list">${events}</div>
    </div>`;
    return wrapHost(announcement, body, "sched-cal-agenda-loading");
  }

  function setButtonBusy(button, busy, busyLabel) {
    if (!button) return;
    button.classList.add("taka-busy-btn");
    if (!button.querySelector(".taka-busy-label")) {
      const span = document.createElement("span");
      span.className = "taka-busy-label";
      span.append(...button.childNodes);
      button.append(span);
    }
    button.dataset.busy = busy ? "true" : "false";
    button.disabled = Boolean(busy);
    if (busy) {
      button.setAttribute("aria-busy", "true");
      if (busyLabel) {
        if (button.dataset.busyPrevAriaLabel === undefined) {
          const prev = button.getAttribute("aria-label");
          if (prev !== null && prev !== busyLabel) {
            button.dataset.busyPrevAriaLabel = prev;
          }
        }
        button.setAttribute("aria-label", busyLabel);
      }
    } else {
      button.removeAttribute("aria-busy");
      if (button.dataset.busyPrevAriaLabel !== undefined) {
        button.setAttribute("aria-label", button.dataset.busyPrevAriaLabel);
        delete button.dataset.busyPrevAriaLabel;
      } else if (busyLabel && button.getAttribute("aria-label") === busyLabel) {
        button.removeAttribute("aria-label");
      }
    }
  }

  window.takaLoading = Object.freeze({
    bar,
    taskBoard,
    taskList,
    scheduleList,
    scheduleCalendarStage,
    scheduleCalendarAgenda,
    dependencyView,
    createForm,
    detail,
    instructionList,
    dialogBody,
    pickerList,
    adminTableRows,
    adminStat,
    adminChart,
    adminMonitor,
    setButtonBusy,
  });
})();
