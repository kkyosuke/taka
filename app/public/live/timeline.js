function timelineEntries(runs) {
  return [...runs].sort((a,b) => Date.parse(a.raw.scheduledAt)-Date.parse(b.raw.scheduledAt) || a.number-b.number);
}

// Group by the displayed minute even when timestamps use different UTC offsets.
function timelineGroups(runs) {
  const groups = new Map();
  for (const run of timelineEntries(runs)) {
    const minute = Math.floor(Date.parse(run.raw.scheduledAt) / 60_000);
    if (!groups.has(minute)) groups.set(minute, []);
    groups.get(minute).push(run);
  }
  return [...groups.values()];
}

function formatStepStart(start) {
  if (!start || !Number.isInteger(start.day_offset)) return "";
  const day = start.day_offset === 0 ? "当日" : start.day_offset === 1 ? "翌日" : start.day_offset + "日後";
  const pad = (n) => String(n).padStart(2, "0");
  return `${day} ${pad(start.hour ?? 0)}:${pad(start.minute ?? 0)}〜`;
}

function workflowStagesOf(flow) {
  if (!flow) return [];
  if (typeof window !== "undefined" && typeof window.takaScheduleValidation?.normalizeWorkflowStages === "function") {
    return window.takaScheduleValidation.normalizeWorkflowStages(flow);
  }
  if (Array.isArray(flow.stages) && flow.stages.length) return flow.stages;
  return (flow.steps ?? []).map((title, i) => ({
    lanes: [{
      title,
      ...(flow.step_agent_ids?.[i] ? { agent_id: flow.step_agent_ids[i] } : {}),
      ...(flow.step_starts?.[i] ? { start: flow.step_starts[i] } : {}),
    }],
    merge: "all",
  }));
}

// Resolve against the board snapshot. A later schedule edit cannot rename
// ungenerated steps of a run that has already started.
function attachRunSteps(rows) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const children = new Map();
  const childrenByStageLane = new Map();
  for (const child of rows) {
    const {parentId, flowStep, flowStage, flowLane} = child.raw;
    if (!parentId || !Number.isInteger(flowStep)) continue;
    if (!children.has(parentId)) children.set(parentId, new Map());
    children.get(parentId).set(flowStep, child);
    if (Number.isInteger(flowStage) && Number.isInteger(flowLane)) {
      if (!childrenByStageLane.has(parentId)) childrenByStageLane.set(parentId, new Map());
      childrenByStageLane.get(parentId).set(`${flowStage}:${flowLane}`, child);
    }
  }
  for (const row of rows) {
    const flow = row.raw.runWorkflow;
    if (!flow) continue;
    const required = new Set(flow.depends_on ?? []);
    row.stops = [...new Set([...required, ...row.raw.blockedBy])].map(id => ({
      label: required.has(id) ? "先行" : "前回待ち",
      task: byId.get(id),
      fallback: "参照できません",
    }));
    const stages = workflowStagesOf(flow);
    const hasParallel = stages.some(s => s.lanes.length > 1);
    let chainStopped = row.k === 4 || row.raw?.status === "cancelled";
    let flatIndex = 0;
    stages.forEach((stage, stageIndex) => {
      let stageCancelled = false;
      stage.lanes.forEach((lane, laneIndex) => {
        const index = flatIndex++;
        const task = childrenByStageLane.get(row.id)?.get(`${stageIndex}:${laneIndex}`) ?? children.get(row.id)?.get(index);
        if (task && (task.k === 4 || task.raw?.status === "cancelled")) stageCancelled = true;
        const startLabel = task?.raw.stepStartAt && typeof formatTime === "function"
          ? formatTime(task.raw.stepStartAt) + "〜"
          : formatStepStart(lane.start);
        const waitingBadge = task?.raw && typeof waitingReason === "function"
          ? (waitingReason(task.raw)?.[0] || "")
          : "";
        const label = hasParallel && stage.lanes.length > 1
          ? `工程 ${stageIndex + 1}-${laneIndex + 1}`
          : `工程 ${hasParallel ? stageIndex + 1 : index + 1}`;
        row.stops.push({
          label,
          task,
          ...(startLabel && { startLabel }),
          ...(waitingBadge && { waitingBadge }),
          fallback: lane.title + (startLabel ? " · " + startLabel : "") + (chainStopped ? " · 中止" : " · 未生成"),
        });
      });
      if (stageCancelled) chainStopped = true;
    });
  }
}

function planPreview(flow, agents = []) {
  if (!flow) return "";
  // These conditions gate the parent run. Stages execute top-to-bottom; lanes within a stage run in parallel with AND merge.
  const conditions = [
    flow.depends_on?.length && `先行タスク${flow.depends_on.length}件の完了を待つ`,
    flow.overlap === "serial" && "前回の完了を待つ",
  ].filter(Boolean);
  const start = conditions.length
    ? `<p class="plan-start"><b>開始条件</b> ${conditions.join("、")}</p>` : "";
  const stages = workflowStagesOf(flow);
  if (!stages.length) return start;
  const hasParallel = stages.some(s => s.lanes.length > 1);
  function laneAgent(id) {
    if (!id) return "";
    return `<small class="step-agent">担当 · ${escapeHtml(agents.find(a => a.id === id)?.name ?? "削除済みのAI")}</small>`;
  }
  function laneStart(startSpec) {
    const label = formatStepStart(startSpec);
    if (!label) return "";
    return `<small class="step-start-meta">開始 · ${escapeHtml(label)}</small>`;
  }
  if (!hasParallel) {
    return `${start}<section class="plan-flow" aria-labelledby="plan-flow-title">
      <div class="plan-flow-heading"><h2 id="plan-flow-title">実行フロー</h2>
        ${stages.length > 1 ? "<span>順番に実行</span>" : ""}
      </div>
      <ol role="list">${stages.map((stage, index) => {
        const lane = stage.lanes[0];
        const startMeta = laneStart(lane.start);
        return `<li><span aria-hidden="true">${String(index + 1).padStart(2, "0")}</span><div class="step-item"><div class="step-row"><strong>${escapeHtml(lane.title)}</strong>${laneAgent(lane.agent_id)}</div>${startMeta}</div></li>`;
      }).join("")}</ol>
    </section>`;
  }
  return `${start}<section class="plan-flow is-parallel-plan" aria-labelledby="plan-flow-title">
    <div class="plan-flow-heading"><h2 id="plan-flow-title">実行フロー</h2>
      <span>並列分岐・すべて完了で次へ</span>
    </div>
    <ol role="list">${stages.map((stage, stageIdx) => {
      const parallel = stage.lanes.length > 1;
      const laneHtml = stage.lanes.map((lane) => {
        const startMeta = laneStart(lane.start);
        return `<div class="plan-flow-lane"><div class="step-row"><strong>${escapeHtml(lane.title)}</strong>${laneAgent(lane.agent_id)}</div>${startMeta}</div>`;
      }).join("");
      return `<li${parallel ? ' class="is-parallel-stage"' : ""}><span aria-hidden="true">${String(stageIdx + 1).padStart(2, "0")}</span><div class="step-item">${parallel ? `<small class="plan-stage-parallel">${stage.lanes.length}件並列 · すべて完了で次へ</small>` : ""}${laneHtml}</div></li>`;
    }).join("")}</ol>
  </section>`;
}

function runStops(row) {
  if (!row.stops?.length) return "";
  return `<ol class="run-stops">${row.stops.map(({task, label, startLabel, waitingBadge, fallback}) =>
    `<li>${task
      ? `<a href="${link(task,"schedules")}"><small>${label}</small><span class="stop-title">${task.title}${startLabel ? `<small class="stop-start">${escapeHtml(startLabel)}</small>` : ""}${waitingBadge ? `<small class="stop-wait">${escapeHtml(waitingBadge)}</small>` : ""}</span>${statusTag(task.k)}</a>`
      : `<div><small>${label}</small><span>${escapeHtml(fallback)}</span></div>`}</li>`
  ).join("")}</ol>`;
}
function timelineJstDate(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
}
function timelineSlot(group, index, today = "") {
  const iso = group[0].raw.scheduledAt;
  const formatted = formatTime(iso);
  const crossDay = Boolean(today && timelineJstDate(iso) && timelineJstDate(iso) !== today);
  const time = crossDay ? formatted : formatted.slice(-5);
  const label = "timeline-time-" + index;
  return `<section class="timeline-slot" aria-labelledby="${label}">
    <time id="${label}" datetime="${escapeHtml(iso)}">${escapeHtml(time)}</time>
    <div>${group.map(run => `<div class="track-stop">
      <a href="${link(run,"schedules")}" aria-describedby="${label}">
        <strong>${run.title}</strong>${statusTag(run.k)}
      </a>${runStops(run)}
    </div>`).join("")}</div>
  </section>`;
}

let dayTimelinePanel;
function scheduleTimeline(runs, today = "") {
  const host = $("#plans");
  if (!host) return;
  let panel = $("#day-timeline") || dayTimelinePanel;
  if (!panel) {
    panel = document.createElement("details");
    panel.id = "day-timeline";
  }
  dayTimelinePanel = panel;
  if (panel.parentElement !== host) host.prepend(panel);
  panel.hidden = !runs.length;
  const markup = `<summary>${icon("M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2")}
    今日のタイムライン <span>${runs.length}件</span>${arrow}</summary>
    <div class="timeline-list">${timelineGroups(runs).map((group, index) => timelineSlot(group, index, today)).join("")}</div>`;
  if (panel.dataset.last !== markup) {
    const prevList = panel.querySelector(".timeline-list");
    const prevScroll = prevList ? prevList.scrollTop : 0;
    const activeEl = typeof document !== "undefined" && panel.contains(document.activeElement)
      ? document.activeElement
      : null;
    const focusHref = activeEl?.matches("a[href]") ? activeEl.getAttribute("href") : null;
    const focusSummary = activeEl?.matches("summary");
    panel.dataset.last = markup;
    panel.innerHTML = markup;
    const nextList = panel.querySelector(".timeline-list");
    if (nextList && prevScroll > 0) nextList.scrollTop = prevScroll;
    if (focusSummary) panel.querySelector("summary")?.focus({ preventScroll: true });
    else if (focusHref) {
      const target = [...panel.querySelectorAll("a[href]")].find(a => a.getAttribute("href") === focusHref);
      target?.focus({ preventScroll: true });
    }
  }
}
