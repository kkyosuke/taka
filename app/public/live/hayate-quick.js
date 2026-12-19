// Local intent hint; this never creates a task or calls a provider.
function hayateTaskIntent(text) {
  const value = text.normalize("NFKC").trim().replace(/[。.!！]+$/, "");
  if (/\?|ですか$|ますか$|教えて(?:ください)?$|とは$|方法$|(?:作成|登録|追加)(?:しない|しなくて)/.test(value)) return false;
  return /(?:タスク|依頼).{0,12}(?:作成|登録|追加|起票|して|にする)/.test(value) ||
    /(?:修正|改善|実装|作成|追加|対応|調査|確認|レビュー|削除|変更|更新|整理|準備|見直し)(?:を)?(?:して(?:ほしい|ください)?|したい|する|お願い(?:します)?)$/.test(value) ||
    /(?:直して|作って|対応して|調べて|確認して)(?:ほしい|ください)?$/.test(value);
}

let savedHayateQuickDraft;

function installHayateQuick({ dialog, form, field, section, answer, consent, submit }) {
  const board = liveBoard.boardId();
  const draft = board && savedHayateQuickDraft?.board === board ?
    savedHayateQuickDraft : { board, text: "" };
  if (board) savedHayateQuickDraft = draft;
  field.value = draft.text;
  if (draft.text.trim()) { submit.disabled = false; submit.hidden = false; }
  let offer;
  let nextAsQuestion;
  function edited() {
    offer = nextAsQuestion = undefined;
    draft.text = field.value;
    if (draft.attempt?.source !== draft.text.trim()) draft.attempt = undefined;
  }
  function offerTask(text) {
    if (nextAsQuestion === text) {
      nextAsQuestion = undefined;
      return false;
    }
    if (!board || !hayateTaskIntent(text)) return false;
    field.blur();
    section.hidden = false;
    section.scrollTop = 0;
    if (consent) consent.hidden = true;
    dialog.classList.add("has-answer");
    const card = document.createElement("div");
    card.className = "hayate-task-confirm";
    card.innerHTML = `<h3>この内容でタスクを作成しますか？</h3>
      <p class="hayate-task-snapshot"></p>
      <div class="hayate-task-choices">
        <button type="button">タスクを作成</button>
        <button type="button">質問として続ける</button>
      </div><p role="status" hidden></p>`;
    card.querySelector(".hayate-task-snapshot").textContent = text;
    const [create, continueAsk] = card.querySelectorAll("button");
    const status = card.querySelector("[role=status]");
    answer.replaceChildren(card);
    const snapshot = offer = { text };
    const current = () => dialog.open && !form.inert && !section.inert && liveBoard.boardId() === board &&
      offer === snapshot && field.value.trim() === snapshot.text;
    continueAsk.onclick = () => {
      if (!current() || draft.pending) return;
      nextAsQuestion = text;
      form.requestSubmit();
    };
    create.onclick = async () => {
      if (!current() || draft.pending) return;
      const attempt = draft.attempt?.source === text ? draft.attempt : (draft.attempt = {
        source: text,
        payload: { quickText: text, requestId: crypto.randomUUID(),
          ...quickRoutingPreference() },
      });
      create.disabled = continueAsk.disabled = field.readOnly = submit.disabled = draft.pending = true;
      status.textContent = "タスクを登録しています…";
      status.hidden = false;
      try {
        const saved = await liveBoard.api("requests", "POST", attempt.payload);
        const stillCurrent = current();
        if (draft.attempt === attempt && draft.text.trim() === text) draft.text = "";
        if (stillCurrent) {
          draft.attempt = undefined;
          field.value = "";
        }
        if (!stillCurrent) return;
        offer = undefined;
        // Load the newly created task before exposing the in-board detail link.
        const loaded = await liveBoard.sync(true);
        if (!dialog.open || !card.isConnected) return;
        const heading = document.createElement("h3");
        heading.textContent = "タスクを作成しました";
        const detail = document.createElement("a");
        detail.href = loaded ? link(saved, currentPage === "todo" ? "todo" : "tasks")
          : "/" + link(saved, "tasks");
        detail.textContent = "作成したタスクを見る";
        const result = document.createElement("div");
        result.setAttribute("role", "status");
        result.append(heading, detail);
        answer.replaceChildren(result);
      } catch (cause) {
        if (current()) status.textContent = cause instanceof TypeError
          ? "通信に失敗しました。接続を確認してもう一度お試しください。" : cause.message;
      } finally {
        draft.pending = field.readOnly = create.disabled = continueAsk.disabled = false;
        submit.disabled = !field.value.trim();
      }
    };
    return true;
  }
  return { edited, offer: offerTask };
}
