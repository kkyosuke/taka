function attachDrawing(form) {
  const panel = document.createElement("details");
  panel.className = "drawing";
  panel.innerHTML = `<summary>${icon("M3 4h18v16H3zM3 16l5-5 4 4 4-4 5 5M15 8h.01")}スクショを添付${arrow}</summary>
    <input type="file" aria-label="スクリーンショット" accept="image/png,image/jpeg,image/webp">
    <div hidden>
      <p>タップで丸印、中心からドラッグで大きさを調整</p>
      <canvas aria-label="丸印をつける画像"></canvas>
      <output></output>
      <button type="button">1つ戻す</button><button type="button">画像を外す</button>
      <p>登録時に画像と座標を担当 AI と引き継ぎ先に共有します。</p>
    </div><p role="status"></p>`;
  form.querySelector("[data-detailed-fields]").append(panel);
  const input = panel.querySelector("input");
  const canvas = panel.querySelector("canvas");
  const view = panel.querySelector("div");
  const ctx = canvas.getContext("2d");
  const [undo, remove] = panel.querySelectorAll("button");
  const status = panel.querySelector("[role=status]");
  let source, generation = 0;
  const circles = [];
  function reset() {
    generation++;
    source?.close();
    source = null;
    circles.length = 0;
    view.hidden = true;
    status.textContent = "";
  }
  function draw() {
    ctx.fillStyle = "white";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(source,0,0,canvas.width,canvas.height);
    const ratio = canvas.width/source.width;
    ctx.lineWidth = Math.max(2,canvas.width / 100);
    ctx.font = `bold ${Math.max(14,canvas.width/24)}px sans-serif`;
    circles.forEach(({x,y,radius},i) => {
      ctx.beginPath();
      ctx.arc(x*ratio,y*ratio,radius*ratio,0,2*Math.PI);
      ctx.strokeStyle = ctx.fillStyle = "#ed2947";
      ctx.stroke();
      ctx.fillText(String(i+1),x*ratio+radius*ratio,y*ratio);
    });
    panel.querySelector("output").textContent = `${source.width}×${source.height}px　` +
      circles.map((c,i) => `${i+1}番 (${c.x}, ${c.y}) 半径${c.radius}`).join(" / ");
    undo.disabled = !circles.length;
  }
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
      const ratio = Math.min(1, 1600 / Math.max(source.width,source.height), Math.sqrt(850000/(source.width*source.height)));
      canvas.width = Math.max(1,Math.floor(source.width*ratio));
      canvas.height = Math.max(1,Math.floor(source.height*ratio));
      view.hidden = false;
      draw();
    } catch {
      if (ticket === generation) {
        status.textContent = "12MB以下のPNG、JPEG、WebPを選んでください。";
        input.value = "";
      }
    }
  };
  bindCircleDrawing(canvas, () => source, circles, draw, () => Math.max(1, Math.round(source.width * .08)));
  undo.onclick = () => { circles.pop(); draw(); };
  remove.onclick = () => { reset(); input.value = ""; };
  return {
    async prepare() {
      if (!input.files.length) return;
      if (!source) throw Error("画像の読み込みをお待ちください。");
      const marks = JSON.stringify({width:source.width,height:source.height,circles});
      const blob = await new Promise(resolve => canvas.toBlob(resolve,"image/jpeg",.78));
      if (!blob || blob.size > 524288) throw Error("画像が大きすぎます。必要な部分だけに切り取ってください。");
      return async id => {
        const base = `/api/tasks/${id}/attachments`;
        const response = await fetch(base, {method:"POST", headers:{
          "Content-Type":"image/jpeg","X-Attachment-Name":"screenshot.jpg","X-Image-Marks":marks,"X-Attachment-Share":"assigned",
        }, body:blob });
        if (!response.ok) throw Error();
      };
    }
  };
}

// Store circles in source pixels, independent of the displayed or encoded size.
function bindCircleDrawing(canvas, dimensions, circles, draw, tapRadius) {
  let pending;
  const point = e => {
    const rect = canvas.getBoundingClientRect();
    const { width, height } = dimensions();
    return {
      x: Math.min(width - 1, Math.max(0, Math.floor((e.clientX - rect.left) * width / rect.width))),
      y: Math.min(height - 1, Math.max(0, Math.floor((e.clientY - rect.top) * height / rect.height))),
    };
  };
  canvas.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0 || circles.length >= 20) return;
    canvas.setPointerCapture(e.pointerId);
    pending = { ...point(e), radius: tapRadius() };
    circles.push(pending);
    draw();
  };
  canvas.onpointermove = e => {
    if (!pending || !canvas.hasPointerCapture(e.pointerId)) return;
    const p = point(e);
    const { width, height } = dimensions();
    const radius = Math.round(Math.hypot(p.x - pending.x, p.y - pending.y));
    // A small finger movement should still place a visible tap-sized circle.
    if (radius * canvas.getBoundingClientRect().width / width < 3) return;
    pending.radius = Math.min(Math.max(width, height), radius);
    draw();
  };
  canvas.onpointercancel = e => {
    if (e.isPrimary && pending && circles.at(-1) === pending) {
      circles.pop();
      draw();
    }
  };
  canvas.onlostpointercapture = e => { if (e.isPrimary) pending = null; };
}
