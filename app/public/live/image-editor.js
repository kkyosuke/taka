// The editor owns a working copy. The calling form decides how to store it on Apply.
// Replace a circle when its memo changes so Cancel preserves the previous draft.
const imageEditor = (() => {
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  const number = index => String.fromCodePoint(0x2460 + index);
  const circlesOf = (steps = []) => steps.filter(step => !step.points);

  function memoEntries(histories) {
    const next = [];
    histories.forEach((history, image) => {
      const label = histories.length > 1 ? `画像${image + 1} ` : "";
      circlesOf(history?.steps).forEach((step, i) => {
        if (step.memo?.trim()) next.push({ step, prefix:label + number(i) + " " });
      });
    });
    return next;
  }

  // A composer owns only the lines it inserted. Keep other text, including
  // manually numbered instructions, when switching images or removing a mark.
  function notes() {
    let linked = [], snapshot = "";
    function read(field) {
      if (!linked.length || field.value === snapshot) return;
      const rows = field.value.split("\n");
      const previous = snapshot.split("\n");
      for (const entry of linked) {
        const same = row => row.startsWith(entry.prefix);
        // A user may edit a generated line directly in the normal composer.
        // Adopt it only when the number unambiguously identifies that line.
        const old = previous[entry.index];
        let index = rows.lastIndexOf(old);
        // If two identical lines became one, leave the remaining line alone.
        const identical = row => row === old;
        if (index >= 0 && rows.filter(identical).length < previous.filter(identical).length) index = -1;
        if (index < 0 && previous.filter(same).length === 1 && rows.filter(same).length === 1)
          index = rows.findIndex(same);
        entry.index = index;
        entry.step.memo = index < 0 ? "" : rows[index].slice(entry.prefix.length).trim();
      }
      linked = linked.filter(entry => entry.index !== -1);
      snapshot = field.value;
    }
    function lengthWarning(field, value) {
      const limit = field.maxLength > 0 ? field.maxLength : 5000;
      return value.length > limit ? `本文の上限を${value.length - limit}文字超えています。` : "";
    }
    function checkLength({ target }) {
      const warning = lengthWarning(target, target.value);
      target.setCustomValidity(warning);
      if (!warning) target.removeEventListener("input", checkLength);
    }
    function update(field, histories, { restore = false } = {}) {
      read(field);
      const rows = field.value.split("\n");
      const next = memoEntries(histories);
      if (!linked.length && !next.length) return;
      const owned = new Set(linked.map(entry => entry.index));
      let at = linked.length ? Math.min(...owned) : rows.length;
      const body = rows.filter((_, i) => !owned.has(i));
      if (body.length === 1 && body[0] === "") { body.length = 0; at = 0; }
      const inserted = next.map((entry, i) => {
        entry.index = at + i;
        return entry.prefix + entry.step.memo.trim();
      });
      body.splice(at, 0, ...inserted);
      const value = body.join("\n");
      const warning = lengthWarning(field, value);
      if (warning && !restore && value.length > field.value.length) throw new RangeError(warning);
      linked = next;
      snapshot = value;
      if (field.value === value) return;
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles:true }));
      // Restoring a draft or adding image labels can increase the length outside
      // the editor. Show all the text and let the user shorten it before sending.
      if (warning) {
        field.setCustomValidity(warning);
        field.addEventListener("input", checkLength);
        field.reportValidity();
      }
    }
    return { read, update, forget() { linked = []; snapshot = ""; } };
  }

  function marksFor(width, height, steps) {
    const circles = [], strokes = [];
    for (const step of steps) {
      if (step.points) strokes.push(step.points);
      else circles.push({ x:step.x, y:step.y, radius:step.radius });
    }
    return { width, height, circles, ...(strokes.length ? { strokes } : {}) };
  }

  function summary({ circles, strokes }) {
    return [circles.length && `丸印 ${circles.length}件`, strokes?.length && `ペン ${strokes.length}本`]
      .filter(Boolean).join(" · ");
  }

  function drawOutline(ctx, unit) {
    ctx.strokeStyle = "white";
    ctx.lineWidth = 4.8 * unit;
    ctx.stroke();
    ctx.strokeStyle = "#e61940";
    ctx.lineWidth = 3 * unit;
    ctx.stroke();
  }

  function drawStroke(ctx, points, unit) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    if (points.length === 1) ctx.lineTo(points[0][0] + .01, points[0][1]);
    else for (const point of points) ctx.lineTo(...point);
    drawOutline(ctx, unit);
  }

  function drawCircle(ctx, { x, y, radius }, unit) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    drawOutline(ctx, unit);
  }

  function drawNumbers(ctx, width, height, circles, unit) {
    const red = "#e61940";
    circles.forEach(({ x, y, radius }, i) => {
      const r = unit * 10;
      const cx = clamp(x + radius * .72, r + unit, width - r - unit);
      const cy = clamp(y - radius * .72, r + unit, height - r - unit);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, 2 * Math.PI);
      ctx.strokeStyle = "white";
      ctx.lineWidth = 2 * unit;
      ctx.stroke();
      ctx.fillStyle = red;
      ctx.fill();
      ctx.fillStyle = "white";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "bold " + 12 * unit + "px sans-serif";
      ctx.fillText(String(i + 1), cx, cy);
    });
  }

  // Use source pixels for the draft, the composite and the revision viewer.
  // Paint numbers last so a pen stroke can't obscure a reference in the reply.
  function render(canvas, image, { width, height, circles, strokes = [] }, cursor, white = false, includeNumbers = true) {
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(canvas.width / width, canvas.height / height);
    ctx.clearRect(0, 0, width, height);
    if (white) {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(image, 0, 0, width, height);
    const unit = Math.max(width, height) / 380;
    ctx.lineJoin = ctx.lineCap = "round";
    for (const points of strokes) drawStroke(ctx, points, unit);
    for (const circle of circles) drawCircle(ctx, circle, unit);
    if (cursor) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cursor.x, cursor.y, cursor.radius, 0, 2 * Math.PI);
      ctx.lineWidth = 3 * unit;
      ctx.strokeStyle = "white";
      ctx.stroke();
      ctx.strokeStyle = "#1954c7";
      ctx.setLineDash([5 * unit, 3 * unit]);
      ctx.stroke();
      ctx.restore();
    }
    if (includeNumbers) drawNumbers(ctx, width, height, circles, unit);
    ctx.restore();
  }

  function open({ source, name, history, saved, initialTool = "circle", notice, apply }) {
    const editor = document.createElement("dialog");
    editor.className = "image-editor";
    editor.setAttribute("aria-label", apply ? "画像に書き込む" : "修正箇所を確認");
    editor.innerHTML = `<div class="image-bar">
        <button type="button" data-cancel aria-label="${apply ? "キャンセル" : "閉じる"}" autofocus>${actionIcons.close}</button>
        <div><strong></strong><small></small></div>
        ${apply ? `<button type="button" data-apply disabled>${icon("M4 12l5 5L20 6")}反映</button>` : ""}
      </div>
      <div class="image-stage">${window.takaLoading ? window.takaLoading.dialogBody("読み込み中…", "image") : '<span role="status">読み込み中…</span>'}<canvas hidden></canvas></div>
      <div class="image-controls">
        <div class="image-info">
          <button type="button" data-zoom disabled aria-label="2倍に拡大">
            ${icon("M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6M7 10h6M10 7v6")}2×
          </button>
          <output></output>
          ${apply ? '<div class="image-notes" role="group" aria-label="丸印にメモ" hidden></div>' : ""}
          <button type="button" data-pan hidden aria-pressed="false">
            ${icon("M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4")}移動
          </button>
          <button type="button" data-compare disabled aria-label="押している間だけ元画像を表示">
            ${icon("M12 3v18M9 5H4q-1 0-1 1v12q0 1 1 1h5M15 5h5q1 0 1 1v12q0 1-1 1h-5M3 15l4-4 2 2M15 15l2-2 4 4")}
            <span>長押しで比較</span>
          </button>
        </div>
        ${apply ? `<div class="image-tools" role="group" aria-label="描画ツール">
          <button type="button" data-pen>${actionIcons.edit}ペン</button>
          <button type="button" data-circle>${icon("M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M10 10l2-2v8M10 16h4")}丸印</button>
          <i></i>
          <button type="button" data-undo>${icon("M9 5l-6 6 6 6M4 11h10a6 6 0 0 1 6 6v2")}取り消す</button>
          <button type="button" data-redo>${icon("M15 5l6 6-6 6M20 11H10a6 6 0 0 0-6 6v2")}やり直す</button>
        </div>` : ""}
      </div>
      ${apply ? `<div class="image-memo" hidden>
        <div class="image-numbers" role="group" aria-label="メモの番号"></div>
        <div class="image-write">
          <label><b aria-hidden="true"></b><input type="text" enterkeyhint="done" autocomplete="off" placeholder="メモを入力"></label>
          <button type="button" data-done>完了</button>
        </div>
      </div>` : ""}`;
    const find = selector => editor.querySelector(selector);
    const canvas = find("canvas");
    const status = find("[role=status]");
    const compare = find("[data-compare]");
    const stage = find(".image-stage"), zoom = find("[data-zoom]"), pan = find("[data-pan]");
    const save = find("[data-apply]");
    const pen = find("[data-pen]"), circle = find("[data-circle]");
    const undo = find("[data-undo]"), redo = find("[data-redo]");
    find("strong").textContent = name;
    find("[data-cancel]").onclick = () => editor.close();
    if (apply) for (const button of editor.querySelectorAll(".image-tools button")) button.disabled = true;
    editor.onclose = () => editor.remove();
    document.body.append(editor);
    editor.showModal();

    function failed() {
      status.removeAttribute("aria-busy");
      status.textContent = "画像を開けませんでした。閉じてからもう一度お試しください。";
    }
    if (typeof source === "string") {
      const image = new Image();
      image.onerror = failed;
      image.onload = () => start(image);
      image.src = source;
    } else start(source);
    return editor;

    function start(image) {
      if (!editor.open) return;
      const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
      if (saved && (saved.width !== width || saved.height !== height)) return failed();
      const scale = previewScale(width, height);
      canvas.width = Math.max(1, Math.floor(width * scale));
      canvas.height = Math.max(1, Math.floor(height * scale));
      canvas.style.setProperty("--ratio", width / height);
      canvas.hidden = false;
      status.hidden = true;
      const baseCanvas = document.createElement("canvas");
      baseCanvas.width = canvas.width;
      baseCanvas.height = canvas.height;
      let baseDirty = true;
      let canvasRect = null;
      let drawFrame = 0;
      const original = history?.steps || [];
      const steps = saved ? [...saved.circles, ...(saved.strokes || []).map(points => ({ points }))] : [...original];
      const undone = [...(history?.undone || [])];
      let tool = history?.tool || initialTool;
      let pending, pointer, cursor, saving = false, comparing = false;
      let enlarged = false, moving = false, drag, offsetX = 0, offsetY = 0;
      const marks = () => marksFor(width, height, steps);
      const tapRadius = () => Math.max(1, Math.round(Math.min(width, height) * .08));
      const keyboardHint = "矢印で移動・＋－でサイズ調整・Enter で追加";
      const busy = () => !!pending || !!drag || saving || comparing;
      const freePoints = () => attachmentLimits.points - steps.reduce((n, step) => n + (step.points?.length || 0), 0);
      function canDraw() {
        const { circles, strokes } = marks();
        return tool === "circle" ? circles.length < attachmentLimits.circles : (strokes?.length || 0) < attachmentLimits.strokes && freePoints() >= 2;
      }
      // Number buttons are separate from the drawing gesture. A first tap on
      // the image never opens the keyboard, even when placing several marks.
      const strip = find(".image-notes");
      const pane = find(".image-memo");
      const tabs = find(".image-numbers");
      const input = pane?.querySelector("input");
      let selected, lastCount = 0;
      function updateNumbers() {
        const circles = circlesOf(steps);
        strip.hidden = !circles.length || comparing;
        find("output").hidden = !pan.hidden || !strip.hidden;
        while (strip.childElementCount > circles.length) {
          strip.lastElementChild.remove();
          tabs.lastElementChild.remove();
        }
        circles.forEach((step, i) => {
          const n = number(i);
          if (!strip.children[i]) {
            for (const row of [strip, tabs]) {
              const button = document.createElement("button");
              button.type = "button";
              button.onclick = () => openMemo(i);
              row.append(button);
            }
          }
          const chip = strip.children[i], tab = tabs.children[i];
          const text = step.memo?.trim();
          const label = text ? n + "のメモを編集" : n + "にメモ";
          chip.textContent = text ? n + " 編集" : label;
          chip.setAttribute("aria-label", label);
          chip.title = text || label;
          chip.disabled = busy();
          tab.textContent = n;
          tab.setAttribute("aria-label", n + "のメモ");
          tab.setAttribute("aria-pressed", String(step === selected));
          for (const button of [chip, tab]) button.toggleAttribute("data-filled", !!text);
        });
        if (circles.length !== lastCount) {
          strip.scrollLeft = strip.scrollWidth;
          lastCount = circles.length;
        }
      }
      function fitKeyboard() {
        if (!selected || !window.visualViewport) return;
        editor.style.setProperty("--memo-height", window.visualViewport.height + "px");
        editor.style.setProperty("--memo-top", window.visualViewport.offsetTop + "px");
      }
      function openMemo(i) {
        if (busy()) return;
        selected = circlesOf(steps)[i];
        moving = false;
        cursor = null;
        editor.classList.add("taking-note");
        pane.hidden = false;
        input.value = selected.memo || "";
        canvas.tabIndex = -1;
        input.setAttribute("aria-label", number(i) + "のメモ");
        pane.querySelector("b").textContent = number(i);
        fitKeyboard();
        window.visualViewport?.addEventListener("resize", fitKeyboard);
        window.visualViewport?.addEventListener("scroll", fitKeyboard);
        draw();
        tabs.children[i].scrollIntoView({ block:"nearest", inline:"nearest" });
        if (enlarged) {
          const rect = canvas.getBoundingClientRect();
          position((.5 - selected.x / width) * rect.width - offsetX,
            (.5 - selected.y / height) * rect.height - offsetY);
        }
        input.focus({ preventScroll:true });
      }
      function stopFitting() {
        window.visualViewport?.removeEventListener("resize", fitKeyboard);
        window.visualViewport?.removeEventListener("scroll", fitKeyboard);
      }
      function finishMemo() {
        if (!selected) return;
        const i = circlesOf(steps).indexOf(selected);
        selected = null;
        stopFitting();
        input.blur();
        canvas.tabIndex = 0;
        pane.hidden = true;
        editor.classList.remove("taking-note");
        draw();
        strip.children[i].focus({ preventScroll:true });
        strip.children[i].scrollIntoView({ block:"nearest", inline:"nearest" });
      }
      function hint() {
        if (selected) return number(circlesOf(steps).indexOf(selected)) + "のメモ";
        if (comparing) return "元画像を表示中";
        if (moving) return "ドラッグで画像を移動";
        if (!apply) return "修正依頼の書き込み";
        if (!canDraw()) return "上限です。取り消すかツールを変更";
        if (notice) return notice;
        if (cursor) return keyboardHint;
        return tool === "pen" ? "なぞって線を描く" : "タップで追加・ドラッグで調整";
      }
      function updateApply() {
        save.disabled = busy() || (steps.length === original.length && steps.every((step, i) => step === original[i]));
      }
      function drawPending(data) {
        if (baseDirty) {
          render(baseCanvas, image, data, null, false, false);
          baseDirty = false;
        }
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(baseCanvas, 0, 0);
        ctx.save();
        ctx.scale(canvas.width / width, canvas.height / height);
        const unit = Math.max(width, height) / 380;
        ctx.lineJoin = ctx.lineCap = "round";
        if (pending.points) drawStroke(ctx, pending.points, unit);
        else drawCircle(ctx, pending, unit);
        const allCircles = pending.points ? data.circles : [...data.circles, pending];
        drawNumbers(ctx, width, height, allCircles, unit);
        ctx.restore();
      }
      function draw() {
        const data = marks();
        if (pending && !comparing) {
          drawPending(data);
          return;
        }
        render(canvas, image, comparing ? marksFor(width, height, []) : data, comparing || saving ? null : selected || cursor);
        canvas.textContent = data.circles.map((c, i) => `${i+1}番 (${c.x}, ${c.y}) 半径${c.radius}`).join(" / ");
        find("output").textContent = comparing ? "元画像" : summary(data) || `${width} × ${height} px`;
        compare.disabled = saving || !steps.length;
        zoom.disabled = pan.disabled = busy();
        stage.classList.toggle("moving", moving);
        pan.hidden = !enlarged || !apply;
        pan.setAttribute("aria-pressed", String(moving));
        find("output").hidden = !pan.hidden;
        find("small").textContent = hint();
        if (!apply) return;
        updateNumbers();
        pen.setAttribute("aria-pressed", String(!moving && tool === "pen"));
        circle.setAttribute("aria-pressed", String(!moving && tool === "circle"));
        canvas.setAttribute("aria-label", moving ? "画像の表示位置を移動" : tool === "pen" ? "赤いペンで手描き" : "修正箇所に番号付きの丸印を追加");
        canvas.setAttribute("aria-description", moving ? "矢印キーで移動" : tool === "circle" ? keyboardHint : "指やマウスでなぞって描画");
        pen.disabled = circle.disabled = busy();
        undo.disabled = busy() || !steps.length;
        redo.disabled = busy() || !undone.length;
        updateApply();
      }
      // Zoom only changes the viewport. Pointer coordinates below still use the
      // transformed canvas rectangle, so exports and saved marks stay full-frame.
      function position(dx = 0, dy = 0) {
        const x = Math.max(0, canvas.offsetWidth - stage.clientWidth / 2);
        const y = Math.max(0, canvas.offsetHeight - stage.clientHeight / 2);
        offsetX = clamp(offsetX + dx, -x, x);
        offsetY = clamp(offsetY + dy, -y, y);
        canvas.style.transform = enlarged ? `translate(${offsetX}px, ${offsetY}px) scale(2)` : "";
      }
      const resize = new ResizeObserver(() => {
        canvasRect = null;
        if (enlarged) position();
      });
      resize.observe(stage);
      editor.addEventListener("close", () => {
        cancelAnimationFrame(drawFrame);
        drawFrame = 0;
        resize.disconnect();
      }, { once:true });
      const enlargeLabel = zoom.innerHTML;
      zoom.onclick = () => {
        canvasRect = null;
        enlarged = !enlarged;
        moving = enlarged && !apply;
        offsetX = offsetY = 0;
        zoom.innerHTML = enlarged ? icon("M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6") + "全体" : enlargeLabel;
        zoom.setAttribute("aria-label", enlarged ? "全体を表示" : "2倍に拡大");
        if (!apply) canvas.tabIndex = enlarged ? 0 : -1;
        position();
        draw();
      };
      pan.onclick = () => { moving = !moving; draw(); };
      stage.onpointerdown = e => {
        if (!moving || busy() || !e.isPrimary || e.button) return;
        e.preventDefault();
        stage.setPointerCapture(e.pointerId);
        drag = { id:e.pointerId, x:e.clientX, y:e.clientY };
        draw();
      };
      stage.onpointermove = e => {
        if (drag?.id !== e.pointerId) return;
        position(e.clientX - drag.x, e.clientY - drag.y);
        drag.x = e.clientX;
        drag.y = e.clientY;
      };
      stage.onpointerup = stage.onpointercancel = stage.onlostpointercapture = e => {
        if (drag?.id !== e.pointerId) return;
        drag = null;
        draw();
      };
      stage.onkeydown = e => {
        if (!moving || busy()) return;
        const shift = { ArrowUp:[0, 30], ArrowDown:[0, -30], ArrowRight:[-30, 0], ArrowLeft:[30, 0] }[e.key];
        if (!shift) return;
        e.preventDefault();
        position(...shift);
      };
      draw();
      function compareOriginal(show) {
        if (show === comparing || saving || pending || drag) return;
        comparing = show;
        compare.classList.toggle("active", show);
        draw();
      }
      compare.onpointerdown = e => {
        if (e.button || !e.isPrimary) return;
        compare.setPointerCapture(e.pointerId);
        compareOriginal(true);
      };
      compare.onpointerup = compare.onpointercancel = compare.onlostpointercapture = compare.onblur = () => compareOriginal(false);
      compare.onkeydown = compare.onkeyup = e => {
        if (e.key !== " " && e.key !== "Enter") return;
        e.preventDefault();
        compareOriginal(e.type === "keydown");
      };
      compare.oncontextmenu = e => e.preventDefault();
      if (!apply) {
        canvas.setAttribute("aria-label", name + " の修正箇所");
        return;
      }
      editor.addEventListener("close", stopFitting, { once:true });
      editor.oncancel = e => {
        if (selected) { e.preventDefault(); finishMemo(); }
      };
      input.oninput = () => {
        const index = steps.indexOf(selected);
        if (index < 0 || saving) return;
        selected = steps[index] = { ...selected, memo:input.value };
        updateApply();
        tabs.children[circlesOf(steps).indexOf(selected)].toggleAttribute("data-filled", !!input.value.trim());
      };
      input.onkeydown = e => {
        if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          finishMemo();
        }
      };
      pane.querySelector("[data-done]").onclick = finishMemo;

      function selectTool(next) {
        if (busy()) return;
        moving = false;
        tool = next;
        cursor = null;
        draw();
      }
      pen.onclick = () => selectTool("pen");
      circle.onclick = () => selectTool("circle");
      undo.onclick = () => { undone.push(steps.pop()); baseDirty = true; draw(); };
      redo.onclick = () => { steps.push(undone.pop()); baseDirty = true; draw(); };
      editor.onkeydown = e => {
        if (selected || e.altKey || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return;
        e.preventDefault();
        if (!busy()) (e.shiftKey ? redo : undo).click();
      };
      function commit(step) {
        steps.push(step);
        undone.length = 0;
        baseDirty = true;
        draw();
      }

      // Always measure the displayed image, including after rotation.
      function point(e) {
        const rect = canvasRect || canvas.getBoundingClientRect();
        return [
          clamp(Math.floor((e.clientX - rect.left) * width / rect.width), 0, width - 1),
          clamp(Math.floor((e.clientY - rect.top) * height / rect.height), 0, height - 1),
        ];
      }
      function schedulePendingDraw() {
        if (drawFrame) return;
        drawFrame = requestAnimationFrame(() => {
          drawFrame = 0;
          if (pending) draw();
        });
      }
      canvas.addEventListener("touchstart", e => e.preventDefault(), { passive:false });
      canvas.onpointerdown = e => {
        if (selected || moving || busy() || !canDraw() || !e.isPrimary || e.button) return;
        e.preventDefault();
        canvas.blur();
        pointer = e.pointerId;
        canvas.setPointerCapture(pointer);
        canvasRect = canvas.getBoundingClientRect();
        const [x, y] = point(e);
        pending = tool === "pen" ? { points:[[x, y]] } : { x, y, radius:tapRadius() };
        zoom.disabled = pan.disabled = save.disabled = undo.disabled = redo.disabled = compare.disabled = true;
        draw();
      };
      function move(e) {
        const [x, y] = point(e);
        if (pending.points) {
          const points = pending.points;
          if (points.at(-1)[0] === x && points.at(-1)[1] === y) return;
          // Thin long paths while retaining their start and the latest pointer position.
          if (points.length >= Math.min(512, freePoints()))
            pending.points = points.filter((_, i) => i % 2 === 0);
          pending.points.push([x, y]);
        } else {
          const radius = Math.round(Math.hypot(x - pending.x, y - pending.y));
          const rectWidth = (canvasRect || canvas.getBoundingClientRect()).width;
          if (radius * rectWidth / width >= 3)
            pending.radius = Math.min(Math.max(width, height), radius);
        }
      }
      canvas.onpointermove = e => {
        if (pointer !== e.pointerId) return;
        move(e);
        schedulePendingDraw();
      };
      canvas.onpointerup = e => {
        if (pointer !== e.pointerId) return;
        cancelAnimationFrame(drawFrame);
        drawFrame = 0;
        move(e);
        const step = pending;
        pending = pointer = canvasRect = null;
        commit(step);
      };
      canvas.onlostpointercapture = canvas.onpointercancel = e => {
        if (pointer !== e.pointerId) return;
        cancelAnimationFrame(drawFrame);
        drawFrame = 0;
        pending = pointer = canvasRect = null;
        draw();
      };

      const center = () => ({ x:Math.floor(width / 2), y:Math.floor(height / 2), radius:tapRadius() });
      canvas.tabIndex = 0;
      canvas.onfocus = () => {
        if (!selected && !moving && tool === "circle" && canvas.matches(":focus-visible")) { cursor = center(); draw(); }
      };
      canvas.onblur = () => { cursor = null; draw(); };
      canvas.onkeydown = e => {
        if (selected || moving || busy() || tool !== "circle" || e.altKey || e.ctrlKey || e.metaKey) return;
        const step = e.shiftKey ? 1 : Math.max(1, Math.round(Math.min(width, height) / 50));
        cursor ??= center();
        switch (e.key) {
          case "ArrowLeft": cursor.x = Math.max(0, cursor.x - step); break;
          case "ArrowRight": cursor.x = Math.min(width - 1, cursor.x + step); break;
          case "ArrowUp": cursor.y = Math.max(0, cursor.y - step); break;
          case "ArrowDown": cursor.y = Math.min(height - 1, cursor.y + step); break;
          case "+": case "=": cursor.radius = Math.min(Math.max(width, height), cursor.radius + step); break;
          case "-": cursor.radius = Math.max(1, cursor.radius - step); break;
          case "Enter": if (!e.repeat && canDraw()) { e.preventDefault(); return commit({ ...cursor }); } break;
          default: return;
        }
        e.preventDefault();
        draw();
      };
      save.onclick = async () => {
        if (busy()) return;
        saving = true;
        input.readOnly = true;
        cursor = null;
        draw();
        try {
          const result = await apply({ history:{ steps, undone, tool }, marks:marks(), canvas });
          if (result === false) throw Error();
          editor.close();
        } catch (error) {
          saving = false;
          input.readOnly = false;
          draw();
          window.takaToast?.error(
            error instanceof RangeError ? error.message : "反映できませんでした。もう一度お試しください。",
            { source: "image-editor" },
          );
        }
      };
    }
  }
  return { open, render, summary, notes, memoEntries };
})();
