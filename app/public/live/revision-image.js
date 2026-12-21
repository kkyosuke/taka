// Keep edits local to the question, just like the reply text and decision.
// Only the normal reply form can send the draft.
const revisionImages = (() => {
  const drafts = new Map();
  const editors = new WeakMap();

  function bind(form, choices, field, questionId) {
    const decision = choices.querySelector('input[value="request_changes"]');
    const badge = document.createElement("div");
    badge.className = "revision-draft";
    const change = document.createElement("button");
    change.type = "button";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "外す";
    remove.setAttribute("aria-label", "修正の丸印を外す");
    badge.append(change, remove);
    function render() {
      const draft = drafts.get(questionId);
      if (!draft) return badge.remove();
      change.textContent = "丸印 " + draft.marks.circles.length + "件 · " + draft.name;
      change.title = "丸印を編集";
      choices.append(badge);
    }
    function edit(file, parent) {
      const previous = drafts.get(questionId);
      const replace = previous && previous.attachmentId !== file.id;
      open(form.dataset.task, file, replace ? null : previous?.marks, field.value, replace, (marks, message) => {
        if (!choices.isConnected || choices.disabled || field.readOnly) return false;
        drafts.set(questionId, { attachmentId: file.id, name: file.name, submittedAt: file.submittedAt, marks });
        field.value = message;
        decision.checked = true;
        decision.dispatchEvent(new Event("change", { bubbles: true }));
        render();
        parent?.close();
        change.focus();
        return true;
      });
    }
    change.onclick = () => {
      const draft = drafts.get(questionId);
      edit({ ...draft, id: draft.attachmentId });
    };
    remove.onclick = () => {
      drafts.delete(questionId);
      render();
      decision.focus();
    };
    editors.set(form, { edit, choices });
    render();
  }

  function open(taskId, file, saved, message, replace, apply) {
    const box = workDialog(apply ? "修正箇所に丸印を付ける" : "修正依頼の丸印");
    box.classList.add("revision-editor");
    const body = box.querySelector(".work-body");
    const image = new Image();
    image.onerror = () => {
      body.textContent = "画像を開けませんでした。成果物を確認してからもう一度お試しください。";
    };
    image.onload = () => {
      if (!box.open) return;
      const { naturalWidth: width, naturalHeight: height } = image;
      if (saved && (saved.width !== width || saved.height !== height)) return image.onerror();
      const circles = saved ? structuredClone(saved.circles) : [];
      const marks = { width, height, circles };
      body.removeAttribute("role");
      body.innerHTML = `<div class="revision-file"></div>
        <div class="revision-surface"><canvas></canvas></div>
        ${apply ? `<div class="revision-tools"><output></output>
          <button type="button" class="detail-utility-quiet" data-undo>1つ戻す</button></div>
          <small class="revision-help">タップで丸印、中心からドラッグで大きさを調整</small>
          <label>修正内容<textarea rows="2" maxlength="5000" placeholder="例）①の日付を太字にしてください"></textarea></label>
          <small>${replace ? "前の画像の丸印を置き換えます。" : ""}返信画面で確認してから送信できます。</small>
          <div class="revision-actions">
            <button type="button" class="detail-utility-quiet" data-cancel>キャンセル</button>
            <button type="button" class="revision-apply">修正依頼に反映</button>
          </div>` : '<p class="revision-comment"></p>'}`;
      body.querySelector(".revision-file").textContent = file.name + " · " + formatTime(file.submittedAt) + " 提出";
      const canvas = body.querySelector("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.setAttribute("aria-label", apply ? "修正箇所を指定する画像" : file.name + " の修正箇所");
      const ctx = canvas.getContext("2d");
      const undo = body.querySelector("[data-undo]");
      const save = body.querySelector(".revision-apply");
      const tapRadius = () => Math.max(1, Math.round(Math.min(width, height) * .08));
      let cursor;
      function draw() {
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(image, 0, 0);
        const scale = Math.max(width, height) / 360;
        circles.forEach(({ x, y, radius }, i) => {
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, 2 * Math.PI);
          ctx.strokeStyle = "white";
          ctx.lineWidth = scale * 4.5;
          ctx.stroke();
          ctx.strokeStyle = "#d91c38";
          ctx.lineWidth = scale * 2.8;
          ctx.stroke();
          const r = scale * 10;
          const cx = Math.max(r, Math.min(width - r, x + radius * .72));
          const cy = Math.max(r, Math.min(height - r, y - radius * .72));
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, 2 * Math.PI);
          ctx.fillStyle = "#d91c38";
          ctx.fill();
          ctx.fillStyle = "white";
          ctx.font = "bold " + scale * 12 + "px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(i + 1), cx, cy);
        });
        canvas.textContent = circles.map((c, i) => (i + 1) + "番 (" + c.x + ", " + c.y + ") 半径" + c.radius).join(" / ");
        if (!apply) return;
        if (cursor) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(cursor.x, cursor.y, cursor.radius, 0, 2 * Math.PI);
          ctx.strokeStyle = "white";
          ctx.lineWidth = scale * 3;
          ctx.stroke();
          ctx.strokeStyle = "#1954c7";
          ctx.setLineDash([scale * 5, scale * 3]);
          ctx.stroke();
          ctx.restore();
        }
        body.querySelector("output").textContent = "丸印 " + circles.length + " / 20";
        undo.disabled = save.disabled = !circles.length;
      }
      draw();
      if (!apply) {
        body.querySelector(".revision-comment").textContent = message;
        return;
      }
      const comment = body.querySelector("textarea");
      comment.value = message;
      bindCircleDrawing(canvas, () => marks, circles, draw, tapRadius);
      const hint = body.querySelector(".revision-help");
      const touchHint = hint.textContent;
      const keyboardHint = "矢印キーで移動、＋／－で大きさを調整、Enter で丸印";
      canvas.tabIndex = 0;
      canvas.setAttribute("aria-description", keyboardHint);
      canvas.onfocus = () => {
        if (canvas.matches(":focus-visible")) {
          cursor = { x: Math.floor(width / 2), y: Math.floor(height / 2), radius: tapRadius() };
          hint.textContent = keyboardHint;
          draw();
        }
      };
      canvas.onblur = () => {
        cursor = null;
        hint.textContent = touchHint;
        draw();
      };
      canvas.addEventListener("pointerdown", () => canvas.blur());
      canvas.onkeydown = e => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const step = e.shiftKey ? 1 : Math.max(1, Math.round(Math.min(width, height) / 50));
        cursor ??= { x: Math.floor(width / 2), y: Math.floor(height / 2), radius: tapRadius() };
        switch (e.key) {
          case "ArrowLeft": cursor.x = Math.max(0, cursor.x - step); break;
          case "ArrowRight": cursor.x = Math.min(width - 1, cursor.x + step); break;
          case "ArrowUp": cursor.y = Math.max(0, cursor.y - step); break;
          case "ArrowDown": cursor.y = Math.min(height - 1, cursor.y + step); break;
          case "+": case "=": cursor.radius = Math.min(Math.max(width, height), cursor.radius + step); break;
          case "-": cursor.radius = Math.max(1, cursor.radius - step); break;
          case "Enter": if (!e.repeat && circles.length < 20) circles.push({ ...cursor }); break;
          default: return;
        }
        e.preventDefault();
        draw();
      };
      undo.onclick = () => { circles.pop(); draw(); };
      body.querySelector("[data-cancel]").onclick = () => box.close();
      save.onclick = () => {
        box.close();
        if (!apply(marks, comment.value)) alert("返信先が更新されました。最新の質問を開き直してください。");
      };
    };
    image.src = "/api/tasks/" + encodeURIComponent(taskId) + "/attachments/" + encodeURIComponent(file.id);
  }

  return {
    bind,
    canEdit(form) {
      const choices = editors.get(form)?.choices;
      return choices?.isConnected && !choices.disabled;
    },
    edit: (form, file, parent) => editors.get(form).edit(file, parent),
    view: (taskId, image, message) => open(taskId, { ...image, id: image.attachmentId }, image.marks, message),
    payload(questionId) {
      const draft = drafts.get(questionId);
      return draft ? { revisionImage: { attachmentId: draft.attachmentId, marks: draft.marks } } : {};
    },
    clear: questionId => drafts.delete(questionId),
  };
})();
