// Human decisions stay separate from ordinary replies and result approvals.
function pendingTodoWork() {
  return rows.filter(
    (r) => r.raw?.canEdit !== false && liveBoard.inTodoScope(r) && (r.raw?.pendingProposal || r.raw?.pendingFollowup),
  );
}

// The app badge counts source tasks. Each decision gets a separate card and
// skip key, even when the same task also has an unanswered question.
function todoWorkCards(pending) {
  return pending.flatMap(source => [
    ...(source.raw.pendingProposal ? [{ id: "work-" + source.id, source, kind: "proposals" }] : []),
    ...(source.raw.pendingFollowup ? [{ id: "followup-" + source.id, source, kind: "followups" }] : []),
  ]);
}

function renderWorkInbox(waiting, pending) {
  const box = $("#work-inbox");
  const queued = rows.filter((r) => r.raw?.canReply !== false && liveBoard.inTodoScope(r) && awaitsAgentResume(r.raw));
  const queue = $("#work-queue");
  queue.hidden = !queued.length;
  const delayed = (r) => r.raw.resumeOverdue || r.raw.stalled;
  const overdue = queued.filter(delayed).length;
  const content =
    `<summary>AI の再開待ち　${queued.length}件${overdue ? ` <span>1時間以上 ${overdue}件</span>` : ""}</summary>` +
    queued
      .map(
        (r) =>
          `<a href="${link(r, "todo")}">${r.title}<small>${names[r.a]} · ${r.time}${delayed(r) ? " <span>応答なし</span>" : ""}</small></a>`,
      )
      .join("");
  if (queue.dataset.key !== content) {
    queue.innerHTML = content;
    queue.dataset.key = content;
  }
  box.hidden = !pending.length;
  if (!pending.length) {
    box.replaceChildren();
    box.open = false;
    delete box.dataset.key;
    return;
  }
  if (!box.dataset.key) box.open = !waiting;
  const html =
    `<summary>判断が必要な提案 <b>${pending.length}</b></summary>` +
    pending
      .map(
        (r) => `<div>
      <a href="${link(r, "todo")}">${taskCode(r)}　${r.title}</a>
      ${r.raw.pendingProposal ? `<button type="button" class="detail-utility-action" data-view-work="${escapeHtml(r.id)}">提案を見る</button>` : ""}
      ${r.raw.pendingFollowup ? `<button type="button" class="detail-utility-action" data-view-work="${escapeHtml(r.id)}" data-followup>次の依頼案</button>` : ""}
    </div>`,
      )
      .join("");
  if (box.dataset.key !== html) {
    box.innerHTML = html;
    box.dataset.key = html;
  }
}

const artifactButtonIcons = {
  gallery:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-7 7"/></svg>',
  chevron:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  html:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 9l-3 3 3 3M16 9l3 3-3 3M13.5 6l-3 12"/></svg>',
  doc:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v5h4M9 13h6M9 17h4"/></svg>',
};

function attachmentFormatBadge(media) {
  if (window.takaAttachmentTypes?.extensionLabel) {
    return window.takaAttachmentTypes.extensionLabel(media);
  }
  switch (media) {
    case "image/png": return "PNG";
    case "image/jpeg": return "JPEG";
    case "text/html": return "HTML";
    case "text/markdown": return "MD";
    case "text/csv": return "CSV";
    case "text/plain": return "TXT";
    case "application/pdf": return "PDF";
    default: return "FILE";
  }
}

function isImageAttachment(media) {
  if (window.takaAttachmentTypes?.isImage) {
    return window.takaAttachmentTypes.isImage(media);
  }
  return media === "image/png" || media === "image/jpeg";
}

function parseCsvRows(source) {
  const input = String(source || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") {
    rows.pop();
  }
  return rows;
}

async function copyAttachmentText(button, text, statusEl) {
  const original = button.dataset.idleLabel || button.textContent;
  button.dataset.idleLabel = original;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    button.textContent = "コピー済み";
    if (statusEl) statusEl.textContent = "内容をコピーしました。";
    setTimeout(() => {
      if (button.isConnected) button.textContent = original;
    }, 1800);
  } catch {
    if (statusEl) statusEl.textContent = "コピーできませんでした。";
  }
}

function artifactButton(task) {
  const count = Number(task?.artifactCount) || 0;
  if (!count) return "";
  const sub = count >= 2 ? "プレビュー確認・比較・赤入れ" : "プレビュー確認・赤入れ";
  return (
    `<button type="button" class="artifact-open" data-artifacts="${escapeHtml(task.id)}">` +
    `<span class="artifact-open-icon" aria-hidden="true">${artifactButtonIcons.gallery}</span>` +
    `<span class="artifact-open-title">成果物を見る</span> ` +
    `<span class="artifact-open-count">${count}件</span> ` +
    `<span class="artifact-open-sub">${sub}</span>` +
    `<span class="artifact-open-chevron" aria-hidden="true">${artifactButtonIcons.chevron}</span>` +
    `</button>`
  );
}

function markdownPreviewElement(file, path) {
  const wrap = document.createElement("div");
  wrap.className = "attachment-doc attachment-doc-md";
  wrap.dataset.attachmentFormat = "md";

  const bar = document.createElement("div");
  bar.className = "attachment-doc-bar";

  const tabs = document.createElement("div");
  tabs.className = "attachment-doc-tabs";
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "表示切替");

  const viewBtn = document.createElement("button");
  viewBtn.type = "button";
  viewBtn.className = "attachment-doc-tab";
  viewBtn.setAttribute("aria-pressed", "true");
  viewBtn.textContent = "プレビュー";

  const rawBtn = document.createElement("button");
  rawBtn.type = "button";
  rawBtn.className = "attachment-doc-tab";
  rawBtn.setAttribute("aria-pressed", "false");
  rawBtn.textContent = "原文";
  tabs.append(viewBtn, rawBtn);

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "detail-utility-quiet attachment-doc-action";
  copyBtn.textContent = "コピー";

  bar.append(tabs, copyBtn);

  const status = document.createElement("p");
  status.className = "attachment-doc-status";
  status.setAttribute("role", "status");

  const iframe = document.createElement("iframe");
  iframe.className = "attachment-doc-frame";
  iframe.title = file.name + " のプレビュー";
  iframe.setAttribute("sandbox", "");
  iframe.referrerPolicy = "no-referrer";
  iframe.src = path + "?render=html";

  const pre = document.createElement("pre");
  pre.className = "attachment-doc-pre";
  pre.tabIndex = 0;
  pre.hidden = true;

  let rawText = null;
  let loading = null;
  async function loadRaw() {
    if (rawText !== null) return rawText;
    if (!loading) {
      loading = fetch(path).then(async (res) => {
        if (!res.ok) throw new Error("Markdown の原文を取得できませんでした。");
        rawText = await res.text();
        return rawText;
      });
    }
    return loading;
  }

  viewBtn.onclick = () => {
    viewBtn.setAttribute("aria-pressed", "true");
    rawBtn.setAttribute("aria-pressed", "false");
    iframe.hidden = false;
    pre.hidden = true;
  };
  rawBtn.onclick = async () => {
    viewBtn.setAttribute("aria-pressed", "false");
    rawBtn.setAttribute("aria-pressed", "true");
    iframe.hidden = true;
    pre.hidden = false;
    if (rawText === null) {
      pre.textContent = "読み込み中…";
      try {
        pre.textContent = await loadRaw();
      } catch (err) {
        pre.textContent = err.message;
      }
    }
  };
  copyBtn.onclick = async () => {
    try {
      const content = await loadRaw();
      await copyAttachmentText(copyBtn, content, status);
    } catch (err) {
      status.textContent = err.message;
    }
  };

  wrap.append(bar, iframe, pre, status);
  return wrap;
}

function csvPreviewElement(file, path) {
  const wrap = document.createElement("div");
  wrap.className = "attachment-doc attachment-doc-csv";
  wrap.dataset.attachmentFormat = "csv";

  const bar = document.createElement("div");
  bar.className = "attachment-doc-bar";

  const search = document.createElement("input");
  search.type = "search";
  search.className = "attachment-csv-filter";
  search.placeholder = "表内を検索…";
  search.setAttribute("aria-label", file.name + " の表内を検索");

  const meta = document.createElement("span");
  meta.className = "attachment-doc-meta";
  meta.textContent = "読み込み中…";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "detail-utility-quiet attachment-doc-action";
  copyBtn.textContent = "コピー";
  copyBtn.disabled = true;

  bar.append(search, meta, copyBtn);

  const status = document.createElement("p");
  status.className = "attachment-doc-status";
  status.setAttribute("role", "status");

  const scroll = document.createElement("div");
  scroll.className = "attachment-csv-scroll";

  wrap.append(bar, scroll, status);

  const MAX_RENDERED_ROWS = 500;
  let headers = [];
  let dataRows = [];
  let sortCol = -1;
  let sortDir = 1;
  let rawText = "";

  function compareCells(a, b) {
    const av = (a ?? "").trim();
    const bv = (b ?? "").trim();
    const an = Number(av.replaceAll(",", ""));
    const bn = Number(bv.replaceAll(",", ""));
    if (av !== "" && bv !== "" && Number.isFinite(an) && Number.isFinite(bn)) {
      return an - bn;
    }
    return av.localeCompare(bv, "ja", { numeric: true, sensitivity: "base" });
  }

  function renderTable() {
    const query = search.value.trim().toLocaleLowerCase();
    let filtered = query
      ? dataRows.filter((row) => row.some((cell) => cell.toLocaleLowerCase().includes(query)))
      : [...dataRows];
    if (sortCol >= 0) {
      filtered.sort((a, b) => compareCells(a[sortCol], b[sortCol]) * sortDir);
    }
    const truncated = filtered.length > MAX_RENDERED_ROWS;
    const shown = truncated ? filtered.slice(0, MAX_RENDERED_ROWS) : filtered;
    meta.textContent = query
      ? `${filtered.length} / ${dataRows.length}行`
      : `${dataRows.length}行 · ${headers.length}列`;

    const table = document.createElement("table");
    table.className = "attachment-csv-table";

    const thead = document.createElement("thead");
    const trHead = document.createElement("tr");
    headers.forEach((col, idx) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.setAttribute(
        "aria-sort",
        sortCol === idx ? (sortDir === 1 ? "ascending" : "descending") : "none",
      );
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "attachment-csv-sort";
      const label = document.createElement("span");
      label.textContent = col || `列 ${idx + 1}`;
      const indicator = document.createElement("span");
      indicator.className = "attachment-csv-sort-icon";
      indicator.setAttribute("aria-hidden", "true");
      indicator.textContent = sortCol === idx ? (sortDir === 1 ? "▲" : "▼") : "⇅";
      btn.append(label, indicator);
      btn.onclick = () => {
        if (sortCol === idx) sortDir = -sortDir;
        else {
          sortCol = idx;
          sortDir = 1;
        }
        renderTable();
      };
      th.append(btn);
      trHead.append(th);
    });
    thead.append(trHead);
    table.append(thead);

    const tbody = document.createElement("tbody");
    if (!shown.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = Math.max(1, headers.length);
      td.className = "attachment-csv-empty";
      td.textContent = query ? "一致する行がありません。" : "データ行はありません。";
      tr.append(td);
      tbody.append(tr);
    } else {
      for (const row of shown) {
        const tr = document.createElement("tr");
        for (let i = 0; i < headers.length; i++) {
          const td = document.createElement("td");
          td.textContent = row[i] ?? "";
          tr.append(td);
        }
        tbody.append(tr);
      }
    }
    table.append(tbody);
    scroll.replaceChildren(table);
    status.textContent = truncated ? `先頭 ${MAX_RENDERED_ROWS} 行を表示しています（全 ${filtered.length} 行）。` : "";
  }

  search.oninput = () => renderTable();
  copyBtn.onclick = () => void copyAttachmentText(copyBtn, rawText, status);

  fetch(path)
    .then(async (res) => {
      if (!res.ok) throw new Error("CSV を取得できませんでした。");
      rawText = await res.text();
      if (!wrap.isConnected) return;
      const parsed = parseCsvRows(rawText);
      if (!parsed.length) {
        meta.textContent = "0行";
        const empty = document.createElement("p");
        empty.className = "attachment-csv-empty";
        empty.textContent = "空の CSV ファイルです。";
        scroll.replaceChildren(empty);
        copyBtn.disabled = false;
        return;
      }
      const width = parsed.reduce((m, r) => Math.max(m, r.length), 1);
      headers = Array.from({ length: width }, (_, i) => parsed[0][i] ?? "");
      dataRows = parsed.slice(1).map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
      copyBtn.disabled = false;
      renderTable();
    })
    .catch((err) => {
      if (!wrap.isConnected) return;
      meta.textContent = "";
      status.textContent = err.message;
    });

  return wrap;
}

function textPreviewElement(file, path) {
  const wrap = document.createElement("div");
  wrap.className = "attachment-doc attachment-doc-txt";
  wrap.dataset.attachmentFormat = "txt";

  const bar = document.createElement("div");
  bar.className = "attachment-doc-bar";

  const wrapBtn = document.createElement("button");
  wrapBtn.type = "button";
  wrapBtn.className = "attachment-doc-tab";
  wrapBtn.setAttribute("aria-pressed", "true");
  wrapBtn.textContent = "折り返し";

  const meta = document.createElement("span");
  meta.className = "attachment-doc-meta";
  meta.textContent = "読み込み中…";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "detail-utility-quiet attachment-doc-action";
  copyBtn.textContent = "コピー";
  copyBtn.disabled = true;

  bar.append(wrapBtn, meta, copyBtn);

  const pre = document.createElement("pre");
  pre.className = "attachment-doc-pre";
  pre.tabIndex = 0;
  pre.textContent = "読み込み中…";

  const status = document.createElement("p");
  status.className = "attachment-doc-status";
  status.setAttribute("role", "status");

  let rawText = "";
  wrapBtn.onclick = () => {
    const next = wrapBtn.getAttribute("aria-pressed") !== "true";
    wrapBtn.setAttribute("aria-pressed", String(next));
    pre.classList.toggle("is-nowrap", !next);
  };
  copyBtn.onclick = () => void copyAttachmentText(copyBtn, rawText, status);

  wrap.append(bar, pre, status);

  fetch(path)
    .then(async (res) => {
      if (!res.ok) throw new Error("テキストファイルを取得できませんでした。");
      rawText = await res.text();
      if (!wrap.isConnected) return;
      pre.textContent = rawText;
      const lines = rawText ? rawText.split("\n").length : 0;
      meta.textContent = `${lines}行 · ${rawText.length}文字`;
      copyBtn.disabled = false;
    })
    .catch((err) => {
      if (!wrap.isConnected) return;
      pre.textContent = err.message;
      meta.textContent = "";
    });

  return wrap;
}

function pdfPreviewElement(file, path) {
  const wrap = document.createElement("div");
  wrap.className = "attachment-doc attachment-doc-pdf";
  wrap.dataset.attachmentFormat = "pdf";

  const bar = document.createElement("div");
  bar.className = "attachment-doc-bar";

  const label = document.createElement("span");
  label.className = "attachment-doc-meta";
  label.textContent = "PDF ドキュメント";

  const openLink = document.createElement("a");
  openLink.className = "detail-utility-action attachment-pdf-open";
  openLink.href = path;
  openLink.target = "_blank";
  openLink.rel = "noopener noreferrer";
  openLink.textContent = "新しいタブで開く ↗";

  bar.append(label, openLink);

  const frame = document.createElement("iframe");
  frame.className = "attachment-pdf-frame";
  frame.title = file.name + " のプレビュー";
  frame.referrerPolicy = "no-referrer";
  frame.src = path;

  wrap.append(bar, frame);
  return wrap;
}

function previewElement(file, path) {
  if (file.media === "text/markdown") return markdownPreviewElement(file, path);
  if (file.media === "text/csv") return csvPreviewElement(file, path);
  if (file.media === "text/plain") return textPreviewElement(file, path);
  if (file.media === "application/pdf") return pdfPreviewElement(file, path);
  const html = file.media === "text/html";
  const element = document.createElement(html ? "iframe" : "img");
  if (html) {
    element.title = file.name + " のプレビュー";
    element.setAttribute("sandbox", "");
  } else element.alt = file.name;
  element.referrerPolicy = "no-referrer";
  element.src = path;
  return element;
}

function workDialog(title) {
  const box = document.createElement("dialog");
  box.className = "work-dialog";
  box.setAttribute("aria-label", title);
  const loading = window.takaLoading
    ? window.takaLoading.dialogBody("読み込み中…", title === "成果物" ? "artifacts" : "default")
    : '<span role="status">読み込み中…</span>';
  box.innerHTML = `<header><h2>${escapeHtml(title)}</h2><button class="detail-utility-quiet icon-button" type="button" aria-label="閉じる" title="閉じる">${actionIcons.close}</button></header>
    <div class="work-body">${loading}</div>`;
  box.querySelector("button").onclick = () => box.close();
  box.onclose = () => box.remove();
  document.body.append(box);
  box.showModal();
  return box;
}

async function showArtifacts(button) {
  const id = button.dataset.artifacts;
  const form = button.closest("article.card, .w-feed")?.querySelector("form.reply");
  const box = workDialog("成果物");
  box.classList.add("artifact-viewer");
  box.addEventListener("pointerdown", (event) => {
    if (event.target !== box) return;
    const rect = box.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      box.close();
    }
  });
  const handle = document.createElement("div");
  handle.className = "artifact-sheet-handle";
  handle.setAttribute("aria-hidden", "true");
  box.prepend(handle);
  const header = box.querySelector("header");
  const heading = document.createElement("div");
  heading.className = "artifact-viewer-heading";
  const titleRow = document.createElement("div");
  titleRow.className = "artifact-viewer-title-row";
  const titleHeading = header.querySelector("h2");
  const viewerCount = document.createElement("span");
  viewerCount.className = "artifact-viewer-count";
  viewerCount.hidden = true;
  titleRow.append(titleHeading, viewerCount);
  const viewerMeta = document.createElement("p");
  viewerMeta.className = "artifact-viewer-meta";
  viewerMeta.hidden = true;
  heading.append(titleRow, viewerMeta);
  header.prepend(heading);

  const body = box.querySelector(".work-body");
  const base = "/api/tasks/" + encodeURIComponent(id) + "/attachments";
  const pickers = document.createElement("div");
  pickers.className = "artifact-pickers";
  const list = document.createElement("select");
  list.setAttribute("aria-label", "成果物を選ぶ");
  const before = document.createElement("select");
  before.setAttribute("aria-label", "比較元の成果物");
  before.hidden = true;
  pickers.append(list, before);

  const preview = document.createElement("div");
  preview.className = "attachment-preview";
  const more = document.createElement("button");
  more.type = "button";
  more.className = "detail-utility-quiet";
  more.textContent = "さらに読み込む";
  const files = [];
  const filmstrip = document.createElement("div");
  filmstrip.className = "artifact-filmstrip";
  filmstrip.setAttribute("role", "group");
  filmstrip.setAttribute("aria-label", "成果物一覧");
  filmstrip.hidden = true;

  const compare = document.createElement("button");
  compare.type = "button";
  compare.className = "detail-utility-action";
  compare.textContent = "変更前と比較";
  compare.hidden = true;
  const annotate = document.createElement("button");
  annotate.type = "button";
  annotate.className = "detail-utility-action revision-start";
  const annotationLabel = actionIcons.edit + "修正箇所を書き込む";
  annotate.onclick = () => revisionImages.edit(form, files[list.selectedIndex], box);
  const actions = document.createElement("div");
  actions.className = "artifact-actions";
  actions.append(compare, annotate);

  const scrubber = document.createElement("div");
  scrubber.className = "comparison-slider";
  scrubber.innerHTML = `<button type="button" data-position="100">変更前</button>
    <input type="range" min="0" max="100" value="50" aria-label="変更前を表示する割合">
    <button type="button" data-position="0">変更後</button>`;
  const range = scrubber.querySelector("input");
  range.oninput = () => {
    preview.style.setProperty("--split", range.value + "%");
    range.setAttribute("aria-valuetext", `変更前 ${range.value}%、変更後 ${100 - range.value}%`);
  };
  for (const btn of scrubber.querySelectorAll("button")) {
    btn.onclick = () => {
      range.value = btn.dataset.position;
      range.oninput();
    };
  }

  function addThumb(file, index) {
    const thumb = document.createElement("button");
    thumb.type = "button";
    thumb.className = "artifact-thumb";
    thumb.dataset.artifactIndex = String(index);
    thumb.dataset.artifactId = file.id;
    thumb.setAttribute("aria-pressed", "false");
    thumb.title = file.name;
    const media = document.createElement("span");
    if (file.media === "text/html") {
      media.className = "artifact-thumb-media artifact-thumb-html";
      media.setAttribute("aria-hidden", "true");
      media.innerHTML = `${artifactButtonIcons.html}<span>HTML</span>`;
    } else if (!isImageAttachment(file.media)) {
      media.className = "artifact-thumb-media artifact-thumb-doc";
      media.setAttribute("aria-hidden", "true");
      media.innerHTML = `${artifactButtonIcons.doc}<span>${escapeHtml(attachmentFormatBadge(file.media))}</span>`;
    } else {
      media.className = "artifact-thumb-media";
      const img = document.createElement("img");
      img.src = base + "/" + encodeURIComponent(file.id);
      img.alt = "";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      media.append(img);
    }
    const caption = document.createElement("span");
    caption.className = "artifact-thumb-label";
    caption.textContent = file.name;
    thumb.append(media, caption);
    thumb.onclick = () => {
      if (list.selectedIndex === index) return;
      list.selectedIndex = index;
      list.syncChoice?.();
      list.onchange();
    };
    filmstrip.append(thumb);
  }

  filmstrip.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    if (files.length < 2) return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const next = (list.selectedIndex + delta + files.length) % files.length;
    list.selectedIndex = next;
    list.syncChoice?.();
    list.onchange();
    filmstrip.children[next]?.focus();
  });

  function syncViewerChrome(file) {
    viewerCount.textContent = `${list.selectedIndex + 1} / ${files.length}`;
    viewerCount.hidden = files.length === 0;
    viewerMeta.textContent = `${attachmentFormatBadge(file.media)} · ${file.name} · ${formatTime(file.submittedAt)}`;
    viewerMeta.hidden = false;
    filmstrip.hidden = files.length < 2 || !before.hidden;
    const thumbs = filmstrip.querySelectorAll(".artifact-thumb");
    thumbs.forEach((node, idx) => {
      const selected = idx === list.selectedIndex;
      node.setAttribute("aria-pressed", String(selected));
      if (selected && !filmstrip.hidden) {
        node.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
  }

  const frame = (file, label) => {
    const block = document.createElement("div");
    const caption = document.createElement("strong");
    caption.textContent = label + "　" + file.name;
    block.append(caption, previewElement(file, base + "/" + encodeURIComponent(file.id)));
    return block;
  };
  const sliderComparable = (f) => isImageAttachment(f.media) || f.media === "text/html";
  before.onchange = list.onchange = () => {
    const file = files[list.selectedIndex];
    if (!file) return;
    syncViewerChrome(file);
    annotate.hidden = !before.hidden || !revisionImages.canEdit(form) || !isImageAttachment(file.media);
    annotate.disabled = !file.shared;
    annotate.innerHTML = file.shared ? annotationLabel : "担当 AI に画像を共有すると書き込めます";
    if (before.hidden) {
      box.classList.remove("comparing-docs");
      preview.replaceChildren(previewElement(file, base + "/" + encodeURIComponent(file.id)));
      return;
    }
    if (before.value === list.value) before.selectedIndex = list.selectedIndex === 0 ? 1 : 0;
    for (const option of before.options) option.disabled = option.value === list.value;
    before.syncChoice?.();
    const prevFile = files[before.selectedIndex];
    const stackDocs = !(sliderComparable(prevFile) && sliderComparable(file));
    box.classList.toggle("comparing-docs", stackDocs);
    preview.replaceChildren(frame(prevFile, "変更前"), frame(file, "変更後"));
    range.value = "50";
    range.oninput();
  };
  compare.onclick = () => {
    before.hidden = !before.hidden;
    box.classList.toggle("comparing", !before.hidden);
    if (before.hidden) box.classList.remove("comparing-docs");
    compare.textContent = before.hidden ? "変更前と比較" : "比較を閉じる";
    if (!before.hidden) before.selectedIndex = Math.min(list.selectedIndex + 1, files.length - 1);
    list.onchange();
  };
  let cursor;
  async function load() {
    more.disabled = true;
    try {
      const response = await fetch(
        base + "?artifacts=1" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!box.open) return;
      for (const file of data.attachments) {
        const index = files.length;
        files.push(file);
        before.add(new Option(file.name + " · " + formatTime(file.submittedAt), file.id));
        list.add(new Option(file.name + " · " + formatTime(file.submittedAt), file.id));
        addThumb(file, index);
      }
      compare.hidden = files.length < 2;
      if (!files.length) {
        body.textContent = "成果物は削除されました。";
        return;
      }
      if (!cursor) {
        body.replaceChildren(pickers, more, preview, scrubber, filmstrip, actions);
        list.onchange();
        mountBoardChoices(body);
      } else {
        syncViewerChrome(files[list.selectedIndex]);
      }
      cursor = data.cursor;
      more.hidden = !cursor;
    } catch {
      body.textContent = "取得できませんでした。閉じてもう一度お試しください。";
    } finally {
      more.disabled = false;
    }
  }
  more.onclick = load;
  await load();
}

function workProposalInfo(task, p) {
  const target = liveBoard.agentName(p.targetId);
  const allowed =
    !task.paused &&
    task.agentId === p.agentId &&
    liveBoard.agentName(p.agentId) &&
    (p.targetId
      ? target && task.status === "in_progress"
      : ["in_progress", "waiting_for_input"].includes(task.status));
  const heading = p.targetId
    ? "引き継ぎ先　" + (target || "利用不可")
    : "タスク分解案　" + p.steps.length + "件";
  const effect = !allowed
    ? "現在は承認できません。"
    : p.targetId
      ? "承認後は新しい担当だけが更新できます。AI の起動は別途必要です。"
      : "承認すると未着手のサブタスクをまとめて作成します。成果の承認は別に行います。";
  const steps = p.targetId ? "" : `<ol>${p.steps.map((step) => `<li><strong>${escapeHtml(step.title)}</strong><p>${escapeHtml(step.description)}</p></li>`).join("")}</ol>`;
  return { allowed, heading, effect, steps, action: p.targetId ? "承認して引き継ぐ" : "承認して分解" };
}

function proposalCard(task, p) {
  const { allowed, heading, effect, steps, action } = workProposalInfo(task, p);
  return `<section class="work-card" data-proposal="${escapeHtml(p.id)}">
    <h3>${heading}</h3>
    <p>${liveBoard.agentName(p.agentId) || "旧担当"} の提案 · ${formatTime(p.createdAt)}</p>
    <p>${escapeHtml(p.reason)}</p>
    ${steps}
    ${
      p.decision
        ? `<strong>${p.decision === "approve" ? "承認済み" : "却下済み"} · ${formatTime(p.decidedAt)}</strong>`
        : `
      <p>${effect}</p>
      <div class="work-buttons">
        <button class="detail-utility-quiet" type="button" data-vote="reject">却下</button>
        ${allowed ? `<button class="detail-utility-action" type="button" data-vote="approve">${action}</button>` : ""}
      </div>`
    }
    <p role="alert" hidden></p></section>`;
}

function postProposalDecision(task, kind, id, decision) {
  const input = kind === "followups" ? { decision } : { version: task.version, decision };
  return liveBoard.api(`${task.id}/${kind}/${id}/decision`, "POST", input);
}

async function loadTodoProposal(deck, entry, previous) {
  const { source, kind } = entry;
  const followup = kind === "followups";
  const board = liveBoard.boardId();
  const current = () => board === liveBoard.boardId() && deck.isConnected &&
    (!deck.classList.contains("outgoing") || deck.dataset.binaryPending);
  const body = deck.querySelector(".todo-proposal");
  const { bar } = window.takaLoading;
  body.dataset.entry = board + "/" + entry.id;
  // Keep the preview readable while rechecking the version and permissions.
  // Do not transfer active handlers or enable decisions from the old snapshot.
  if (previous?.dataset.entry === body.dataset.entry && previous.querySelector("[data-vote]")) {
    body.replaceChildren(...previous.cloneNode(true).childNodes);
    body.inert = true;
    body.setAttribute("aria-busy", "true");
  } else {
    body.innerHTML = `<div role="status" class="taka-sk-host" aria-busy="true">
      <span class="sr-only">提案を読み込んでいます</span>
      ${bar("40%", 14)}${bar("92%", 18)}${bar("72%", 14)}
    </div>`;
  }
  let task;
  try {
    task = await liveBoard.api(source.id);
  } catch (error) {
    if (!current()) return;
    body.innerHTML = `<p role="alert">${escapeHtml(error.message)}</p>
      <button class="detail-utility-action" type="button">再読み込み</button>`;
    body.querySelector("button").onclick = () => loadTodoProposal(deck, entry);
    return;
  } finally {
    body.inert = false;
    body.removeAttribute("aria-busy");
  }
  if (!current()) return;
  const proposal = (followup ? task.followupProposals : task.proposals)?.find(p => !p.decision);
  if (!proposal || task.canEdit === false) {
    body.innerHTML = `<p role="status">この提案は現在判断できません。</p>
      <button class="detail-utility-action" type="button">Todo を更新</button>`;
    body.querySelector("button").onclick = () => liveBoard.sync(true);
    return;
  }
  const { allowed, heading, effect, steps, action } = followup
    ? followupInfo(proposal) : workProposalInfo(task, proposal);
  body.innerHTML = `<div class="question">
      <div class="ask-label">${icon("M4 5h16v12H9l-5 4zM8 9h8m-8 4h5")}${heading}</div>
      ${followup ? `<h2>${escapeHtml(proposal.title)}</h2><p>${escapeHtml(proposal.description)}</p>` : `<p>${escapeHtml(proposal.reason)}</p>`}
    </div>
    ${followup ? `<div class="proposal-reason"><strong>提案理由</strong><p>${escapeHtml(proposal.reason)}</p></div>` : steps}
    <p class="proposal-effect">${effect}</p>
    <p role="alert" hidden></p>
    <div class="proposal-actions">
      <button type="button" data-vote="reject">${actionIcons.close}却下</button>
      ${allowed ? `<button type="button" data-vote="approve">${icon("M5 12l4 4L19 6")}${action}</button>` : ""}
    </div>`;
  for (const button of body.querySelectorAll("[data-vote]")) {
    button.onclick = () => {
      if (!current() || button.closest("[inert]")) return;
      return liveBoard.decideTodoProposal(deck, button, entry, task, proposal);
    };
  }
  if (allowed && !task.paused) window.takaTodoBinarySwipe?.bindProposal(deck, action);
}

function workControls(task) {
  const resumeWait = task.status === "waiting_for_input" && task.latestKind === "reply";
  const toggleLabel = task.paused ? "作業を再開" : "一時停止";
  return task.status === "in_progress" || (resumeWait && task.handoffCandidates?.length)
      ? `<section class="work-card" data-work-controls>
    ${
      resumeWait
        ? "<strong>AI の再開待ち</strong>"
        : `<div class="work-buttons"><strong class="work-status"${task.paused ? " data-paused" : ""}>${task.paused ? "一時停止中" : "作業の管理"}</strong>
    <button class="detail-utility-action" type="button" data-work="${task.paused ? "restart" : "pause"}" aria-label="${toggleLabel}">${detailActionLabel(task.paused ? "play" : "pause", task.paused ? "再開" : "一時停止", toggleLabel)}</button></div>
    <p${task.paused ? "" : ' class="work-pause-hint"'}>${task.paused ? "TAKA への報告を停止しています。解除後、担当 AI が再開できます。" : "一時停止すると TAKA は報告を受け付けません。外部で実行中の処理は直接停止できません。"}</p>`
    }
    ${
      !task.paused && task.handoffCandidates?.length
        ? `<details><summary>担当を引き継ぐ</summary>
      <label>次の担当 AI<select name="handoffAgentId"><option value="">選択してください</option>${task.handoffCandidates
        .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`)
        .join("")}</select></label>
      <label>引き継ぎメモ<textarea maxlength="5000" placeholder="これまでの作業、残っていること"></textarea></label>
      <button class="detail-utility-action" type="button" data-work="handoff">引き継ぎを確定</button>
    </details>`
        : ""
    }
    <p role="alert" hidden></p></section>`
      : "";
}

function workProposals(task) {
  const proposals = task.proposals || [];
  const past = proposals.filter((p) => p.decision);
  return (
    proposals
      .filter((p) => !p.decision)
      .map((p) => proposalCard(task, p))
      .join("") +
    (past.length
      ? `<details class="work-card"><summary>判断の履歴　${past.length}件</summary>${past.map((p) => proposalCard(task, p)).join("")}</details>`
      : "")
  );
}

function bindWork(root, task, modal, onVote) {
  const board = liveBoard.boardId();
  for (const button of root.querySelectorAll("[data-work], [data-vote]"))
    button.onclick = async () => {
      const card = button.closest(".work-card");
      if (card.inert || board !== liveBoard.boardId() || !card.isConnected) return;
      const error = card.querySelector('[role="alert"]');
      const kind = button.dataset.work;
      const input = { version: task.version, kind, decision: button.dataset.vote };
      const mobileUndoPause =
        kind === "pause" && matchMedia("(max-width: 800px)").matches && Boolean(window.takaUndo);
      if (
        kind === "pause" &&
        !mobileUndoPause &&
        !confirm("一時停止しますか？ TAKA への報告を停止します。実行中の外部処理は直接停止できません。")
      )
        return;
      if (kind === "handoff") {
        input.targetId = card.querySelector("select").value;
        input.note = card.querySelector("textarea").value.trim();
        if (!input.targetId || !input.note) {
          error.textContent = "次の担当と引き継ぎメモを入力してください。";
          error.hidden = false;
          return;
        }
        if (
          !confirm(
            "担当を変更しますか？ 前の担当は更新できなくなり、未判断の分解・引き継ぎ案は却下されます。",
          )
        )
          return;
      }
      const restoreToggle = (kind === "pause" || kind === "restart") && root.id === "w02" &&
        button.matches(":focus-visible") && matchMedia("(max-width: 800px)").matches;
      if (restoreToggle) restoreWorkToggleFor = task.id;
      card.inert = true;
      try {
        if (kind) await liveBoard.api(task.id + "/work", "POST", input);
        else await postProposalDecision(task, "proposals", card.dataset.proposal, input.decision);
        modal?.close();
        await liveBoard.syncAfterSave();
        if (mobileUndoPause) {
          const pausedTaskId = task.id;
          window.takaUndo.show({
            message: "作業を一時停止しました",
            onUndo: async () => {
              const latest = liveBoard.overview()?.tasks.find((t) => t.id === pausedTaskId);
              if (!latest?.paused) return;
              try {
                await liveBoard.api(pausedTaskId + "/work", "POST", {
                  version: latest.version,
                  kind: "restart",
                });
                await liveBoard.syncAfterSave();
              } catch (err) {
                if (error.isConnected) {
                  error.textContent = err.message;
                  error.hidden = false;
                }
              }
            },
          });
        }
      } catch (e) {
        card.inert = false;
        if (restoreToggle && restoreWorkToggleFor === task.id) {
          restoreWorkToggleFor = undefined;
          if (document.activeElement === document.body && button.isConnected) button.focus({ preventScroll: true });
        }
        error.textContent = e.message;
        error.hidden = false;
        return;
      }
      if (input.decision) onVote?.(card.dataset.proposal, input.decision);
    };
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-artifacts], [data-view-work]");
  if (!button) return;
  if (button.dataset.artifacts) return showArtifacts(button);
  const box = workDialog("提案を確認");
  const body = box.querySelector(".work-body");
  const board = liveBoard.boardId();
  try {
    const task = await liveBoard.api(button.dataset.viewWork);
    if (!box.open || board !== liveBoard.boardId()) return;
    if (task.canEdit === false) {
      body.textContent = "この提案は現在判断できません。";
      return;
    }
    if (button.hasAttribute("data-followup")) {
      const pending = task.followupProposals.filter(p => !p.decision);
      body.innerHTML = pending.length
        ? `<h3>${escapeHtml(task.title)}</h3>${followupSection({ followupProposals: pending })}`
        : "この提案は判断済みです。";
      bindFollowups(task, body, () => box.close());
      return;
    }
    const pending = task.proposals.find((p) => !p.decision);
    body.innerHTML = pending
      ? `<h3>${escapeHtml(task.title)}</h3>${proposalCard(task, pending)}`
      : "この提案は判断済みです。";
    bindWork(body, task, box);
  } catch (e) {
    body.textContent = e.message;
  }
});

function confirmDraftDiscard(dialog, title, proceed) {
  const guard = document.createElement("dialog");
  guard.className = "draft-discard";
  guard.setAttribute("aria-label", title);
  guard.innerHTML = `<h3>${escapeHtml(title)}</h3>
    <div class="hayate-task-choices">
      <button type="button" autofocus>編集に戻る</button>
      <button type="button">破棄して閉じる</button>
    </div>`;
  dialog.append(guard);
  const [edit, discard] = guard.querySelectorAll("button");
  guard.oncancel = event => event.stopPropagation();
  guard.onclose = () => guard.remove();
  edit.onclick = () => guard.close();
  addDialogDismiss(guard, () => edit.click(), guard.querySelector("h3"));
  discard.onclick = () => {
    guard.close();
    proceed();
  };
  guard.showModal();
}
