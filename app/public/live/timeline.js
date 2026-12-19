function timelineEntries(runs) {
  return [...runs].sort((a,b) => Date.parse(a.raw.scheduledAt)-Date.parse(b.raw.scheduledAt) || a.number-b.number);
}

// Resolve against the board snapshot. A later schedule edit cannot rename
// ungenerated steps of a run that has already started.
function attachRunSteps(rows) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const children = new Map();
  for (const child of rows) {
    const {parentId, flowStep} = child.raw;
    if (!parentId || !Number.isInteger(flowStep)) continue;
    if (!children.has(parentId)) children.set(parentId, new Map());
    children.get(parentId).set(flowStep, child);
  }
  for (const row of rows) {
    const flow = row.raw.runWorkflow;
    if (!flow) continue;
    const required = new Set(flow.depends_on);
    row.stops = [...new Set([...required, ...row.raw.blockedBy])].map(id => ({
      label: required.has(id) ? "先行" : "前回待ち",
      task: byId.get(id),
      fallback: "参照できません",
    }));
    flow.steps.forEach((name, index) => row.stops.push({
      label: "工程 " + (index + 1),
      task: children.get(row.id)?.get(index),
      fallback: name + (row.k === 4 ? " · 中止" : " · 未生成"),
    }));
  }
}

function planPreview(flow) {
  if (!flow) return "";
  return `<div class="plan-flow">
    <b>実行順</b> · ${flow.overlap === "serial" ? "前回の完了を待つ" : "並行実行可"}
    ${flow.depends_on.length ? " · 先行 " + flow.depends_on.length + "件" : ""}
    ${flow.steps.length ? `<ol>${flow.steps.map(name => `<li>${escapeHtml(name)}</li>`).join("")}</ol>` : ""}
  </div>`;
}

function runStops(row) {
  if (!row.stops?.length) return "";
  return `<ol class="run-stops">${row.stops.map(({task, label, fallback}) =>
    `<li>${task
      ? `<a href="${link(task,"schedules")}"><small>${label}</small><span>${task.title}</span>${statusTag(task.k)}</a>`
      : `<div><small>${label}</small><span>${escapeHtml(fallback)}</span></div>`}</li>`
  ).join("")}</ol>`;
}
function scheduleTimeline(runs) {
  let panel = $("#day-timeline");
  if (!panel) {
    panel = document.createElement("details");
    panel.id = "day-timeline";
    $("#overview").after(panel);
  }
  panel.hidden = !runs.length;
  const markup = `<summary>今日のタイムライン　${runs.length}件</summary>
    <div>${timelineEntries(runs).map(r => `<section class="track-stop" data-stage="${r.k}">
      <a href="${link(r,"schedules")}"><time>${formatTime(r.raw.scheduledAt).slice(-5)}</time>
      <strong>${r.title}</strong>${statusTag(r.k)}</a>${runStops(r)}</section>`).join("")}</div>`;
  if (panel.dataset.last !== markup) {
    panel.dataset.last = markup;
    panel.innerHTML = markup;
  }
}
