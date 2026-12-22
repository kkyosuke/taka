// Only the authenticated page can opt in. Stale clients are rejected on upload.
const attachmentSharing = (() => {
  const active = document.body.hasAttribute("data-attachment-delete-only");
  const headers = { "X-Attachment-Share":"assigned" };
  if (active) headers["X-Attachment-Policy"] = "delete-only-v1";
  return {
    headers,
    notice: active ? "保存すると担当AIと共有します。未割当時は担当決定後、交代後は後任が取得できます。共有の停止には削除が必要です。取得済みの内容は回収できません。" : "",
  };
})();

function attachDrawing(form) {
  const panel = document.createElement("details");
  panel.className = "drawing";
  panel.innerHTML = `<summary>${icon("M3 4h18v16H3zM3 16l5-5 4 4 4-4 5 5M15 8h.01")}スクショを添付${arrow}</summary>
    <input type="file" hidden aria-label="スクリーンショット" accept="image/png,image/jpeg,image/webp">
    <div hidden>
      <button type="button" class="drawing-edit" aria-label="画像を編集">
        <canvas></canvas>
        <span><b></b><span>${actionIcons.edit}画像を編集</span></span>
      </button>
      <output></output>
      <details class="mark-details" hidden><summary>座標の詳細</summary><span></span></details>
    </div>
    <div class="drawing-actions">
      <button type="button" data-choose>${actionIcons.add}<span>画像を選ぶ</span></button>
      <button type="button" hidden>画像を外す</button>
    </div>
    <p role="status"></p>`;
  form.querySelector("[data-detailed-fields]").append(panel);
  const notice = document.createElement("p");
  if (attachmentSharing.notice) {
    notice.className = "attachment-policy";
    notice.textContent = attachmentSharing.notice;
    panel.after(notice);
    notice.hidden = true;
  }
  const input = panel.querySelector("input");
  const canvas = panel.querySelector("canvas");
  const view = panel.querySelector("div");
  const [edit, choose, remove] = panel.querySelectorAll("button");
  const status = panel.querySelector("[role=status]");
  const details = panel.querySelector(".mark-details");
  const description = form.elements.description;
  const notes = imageEditor.notes();
  let source, history, marks, generation = 0;
  choose.onclick = () => input.click();
  function showPreview(visible) {
    view.hidden = remove.hidden = !visible;
    notice.hidden = !visible;
    choose.querySelector("span").textContent = visible ? "画像を変更" : "画像を選ぶ";
  }
  function reset() {
    generation++;
    notes.update(description, []);
    source?.close();
    source = null;
    history = marks = null;
    details.open = false;
    showPreview(false);
    status.textContent = "";
  }
  function draw() {
    imageEditor.render(canvas, source, marks, null, true);
    details.hidden = !marks.circles.length;
    details.querySelector("span").textContent = marks.circles
      .map((c,i) => `${i+1}番 (${c.x}, ${c.y}) 半径${c.radius}`).join(" / ");
    panel.querySelector("output").textContent = [`${source.width} × ${source.height} px`, imageEditor.summary(marks)]
      .filter(Boolean).join(" · ");
  }
  edit.onclick = () => {
    const ticket = generation;
    notes.read(description);
    imageEditor.open({
      source, name:input.files[0].name, history,
      apply(result) {
        if (ticket !== generation || !panel.isConnected) return false;
        notes.update(description, [result.history]);
        history = result.history;
        marks = result.marks;
        draw();
      },
    });
  };
  input.onchange = async () => {
    reset();
    const file = input.files[0], ticket = generation;
    if (!file) return;
    try {
      if (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size > 12000000) throw Error();
      const image = await createImageBitmap(file);
      if (ticket !== generation) return image.close();
      if (Math.max(image.width,image.height)>32768) { image.close(); throw Error(); }
      source = image;
      marks = { width:source.width, height:source.height, circles:[] };
      const ratio = Math.min(1, 1600 / Math.max(source.width,source.height), Math.sqrt(850000/(source.width*source.height)));
      canvas.width = Math.max(1,Math.floor(source.width*ratio));
      canvas.height = Math.max(1,Math.floor(source.height*ratio));
      edit.querySelector("b").textContent = file.name;
      showPreview(true);
      draw();
      panel.scrollIntoView({ block:"nearest" });
    } catch {
      if (ticket === generation) {
        status.textContent = "12MB以下のPNG、JPEG、WebPを選んでください。";
        input.value = "";
      }
    }
  };
  remove.onclick = () => { reset(); input.value = ""; choose.focus(); };
  return {
    async prepare() {
      if (!input.files.length) return;
      if (!source) throw Error("画像の読み込みをお待ちください。");
      const metadata = JSON.stringify({ width:source.width, height:source.height, circles:marks.circles });
      const blob = await new Promise(resolve => canvas.toBlob(resolve,"image/jpeg",.78));
      if (!blob || blob.size > attachmentLimits.bytes) throw Error("画像が大きすぎます。必要な部分だけに切り取ってください。");
      return async id => {
        const base = `/api/tasks/${id}/attachments`;
        const response = await fetch(base, {method:"POST", headers:{
          "Content-Type":"image/jpeg","X-Attachment-Name":"screenshot.jpg","X-Image-Marks":metadata,...attachmentSharing.headers,
        }, body:blob });
        if (!response.ok) throw Error();
      };
    }
  };
}
