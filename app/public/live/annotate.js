// Only the authenticated page can opt in. Stale clients are rejected on upload.
const MAX_IMAGE_BYTES = 12_000_000;
const SUPPORTED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

function isSupportedImageFile(file) {
  if (!file || typeof file !== "object") return false;
  if (!SUPPORTED_MIME_TYPES.includes(file.type)) return false;
  return (
    typeof file.size === "number" &&
    Number.isFinite(file.size) &&
    file.size > 0 &&
    file.size <= MAX_IMAGE_BYTES
  );
}

function shouldAutoOpenAnnotation(sourceKind) {
  return sourceKind === "camera";
}

if (typeof window !== "undefined") {
  window.takaCameraAnnotate = {
    MAX_IMAGE_BYTES,
    SUPPORTED_MIME_TYPES,
    isSupportedImageFile,
    shouldAutoOpenAnnotation,
  };
}

const attachmentSharing = (() => {
  const active = Boolean(
    typeof document !== "undefined" &&
      document.body?.hasAttribute?.("data-attachment-delete-only"),
  );
  const headers = { "X-Attachment-Share": "assigned" };
  if (active) headers["X-Attachment-Policy"] = "delete-only-v1";
  return {
    headers,
    notice: active ? "担当AI・引き継ぎ先と共有" : "",
  };
})();

function attachDrawing(form) {
  const cameraBar = document.createElement("div");
  cameraBar.className = "camera-annotate-bar";
  cameraBar.innerHTML = `<button type="button" class="camera-annotate-trigger">
      ${icon("M4 7h4l2-2h4l2 2h4v12H4zM12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z")}
      <span>撮って丸をつけて依頼</span>
    </button>
    <input type="file" hidden aria-label="カメラで撮影して丸をつける" accept="image/png,image/jpeg,image/webp" capture="environment" data-camera-capture>`;

  const panel = document.createElement("section");
  panel.className = "drawing";
  panel.setAttribute("aria-label", "ファイルを添付");
  panel.innerHTML = `<div class="drawing-head">${icon("M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48")}<span>ファイルを添付</span><button type="button" class="drawing-add" data-choose aria-label="ファイルを添付" title="ファイルを添付">${actionIcons.add}</button></div>
    <input type="file" hidden aria-label="ファイルを添付" accept="image/png,image/jpeg,image/webp">
    <div class="drawing-preview" hidden>
      <button type="button" class="drawing-edit" aria-label="画像を編集">
        <canvas></canvas>
        <span><b></b><span>${actionIcons.edit}画像を編集</span></span>
      </button>
      <output></output>
      <details class="mark-details" hidden><summary>座標の詳細</summary><span></span></details>
      <div class="drawing-actions">
        <button type="button" data-clear hidden>画像を外す</button>
      </div>
    </div>
    <p role="status"></p>`;
  const fieldsHost = form.querySelector("[data-detailed-fields]");
  const descAnchor =
    form.elements.description?.closest?.(".voice-field") ||
    form.elements.description?.closest?.("label");
  if (descAnchor && fieldsHost.contains(descAnchor)) {
    descAnchor.after(cameraBar);
  } else {
    fieldsHost.prepend(cameraBar);
  }
  fieldsHost.append(panel);
  const notice = document.createElement("p");
  if (attachmentSharing.notice) {
    notice.className = "attachment-policy";
    notice.textContent = attachmentSharing.notice;
    panel.after(notice);
    notice.hidden = true;
  }
  const cameraBtn = cameraBar.querySelector(".camera-annotate-trigger");
  const cameraInput = cameraBar.querySelector("[data-camera-capture]");
  const input = panel.querySelector("input");
  const canvas = panel.querySelector("canvas");
  const view = panel.querySelector(".drawing-preview");
  const choose = panel.querySelector("[data-choose]");
  const edit = panel.querySelector(".drawing-edit");
  const remove = panel.querySelector("[data-clear]");
  const status = panel.querySelector("[role=status]");
  const details = panel.querySelector(".mark-details");
  const description = form.elements.description;
  const notes = imageEditor.notes();
  let source, history, marks, selectedFile = null, generation = 0;
  choose.onclick = () => input.click();
  cameraBtn.onclick = () => cameraInput.click();
  function showPreview(visible) {
    view.hidden = remove.hidden = !visible;
    notice.hidden = !visible;
    const label = visible ? "画像を変更" : "ファイルを添付";
    choose.setAttribute("aria-label", label);
    choose.title = label;
  }
  function reset() {
    generation++;
    notes.update(description, []);
    source?.close();
    source = null;
    selectedFile = null;
    history = marks = null;
    details.open = false;
    showPreview(false);
    status.textContent = "";
  }
  function draw() {
    imageEditor.render(canvas, source, marks, null, true);
    details.hidden = !marks.circles.length;
    details.querySelector("span").textContent = marks.circles
      .map((c, i) => `${i + 1}番 (${c.x}, ${c.y}) 半径${c.radius}`)
      .join(" / ");
    panel.querySelector("output").textContent = [
      `${source.width} × ${source.height} px`,
      imageEditor.summary(marks),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  function openEditor() {
    if (!source || !selectedFile) return;
    const ticket = generation;
    notes.read(description);
    imageEditor.open({
      source,
      name: selectedFile.name,
      history,
      apply(result) {
        if (ticket !== generation || !panel.isConnected) return false;
        notes.update(description, [result.history]);
        history = result.history;
        marks = result.marks;
        draw();
      },
    });
  }
  edit.onclick = openEditor;

  async function handleFileSelection(file, sourceKind, activeInput) {
    reset();
    const ticket = generation;
    if (!file) return;
    try {
      if (!isSupportedImageFile(file)) throw Error();
      const image = await createImageBitmap(file);
      if (ticket !== generation || !panel.isConnected) return image.close();
      if (Math.max(image.width, image.height) > 32768) {
        image.close();
        throw Error();
      }
      source = image;
      selectedFile = file;
      marks = { width: source.width, height: source.height, circles: [] };
      const ratio = Math.min(
        1,
        1600 / Math.max(source.width, source.height),
        Math.sqrt(850000 / (source.width * source.height)),
      );
      canvas.width = Math.max(1, Math.floor(source.width * ratio));
      canvas.height = Math.max(1, Math.floor(source.height * ratio));
      edit.querySelector("b").textContent = file.name;
      showPreview(true);
      draw();
      if (shouldAutoOpenAnnotation(sourceKind)) {
        openEditor();
      } else {
        panel.scrollIntoView({ block: "nearest" });
      }
    } catch {
      if (ticket === generation) {
        status.textContent = "12MB以下のPNG、JPEG、WebPを選んでください。";
        activeInput.value = "";
        panel.scrollIntoView({ block: "nearest" });
      }
    }
  }

  input.onchange = () => {
    cameraInput.value = "";
    void handleFileSelection(input.files[0], "picker", input);
  };
  cameraInput.onchange = () => {
    input.value = "";
    void handleFileSelection(cameraInput.files[0], "camera", cameraInput);
  };
  remove.onclick = () => {
    reset();
    input.value = "";
    cameraInput.value = "";
    choose.focus();
  };
  return {
    dispose: reset,
    async prepare() {
      if (!selectedFile) return;
      if (!source) throw Error("画像の読み込みをお待ちください。");
      const metadata = JSON.stringify({
        width: source.width,
        height: source.height,
        circles: marks.circles,
      });
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.78));
      if (!blob || blob.size > attachmentLimits.bytes)
        throw Error("画像が大きすぎます。必要な部分だけに切り取ってください。");
      return async (id) => {
        const base = `/api/tasks/${id}/attachments`;
        const response = await fetch(base, {
          method: "POST",
          headers: {
            "Content-Type": "image/jpeg",
            "X-Attachment-Name": "screenshot.jpg",
            "X-Image-Marks": metadata,
            ...attachmentSharing.headers,
          },
          body: blob,
        });
        if (!response.ok) throw Error();
      };
    },
  };
}
