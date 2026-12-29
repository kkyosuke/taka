// PR metadata lives only in this open chat. History sent to Gemini contains a count.
function showGithubReviews({ result, previous, dialog, answer, board, quick, field, project, remember }) {
  const state = result.position && previous ? previous : { items:result.items ?? [], next:result.next };
  const panel = document.createElement("div");
  panel.className = "review-inbox";
  answer.append(panel);
  const active = () => dialog.open && answer.contains(panel) && liveBoard.boardId() === board;
  function add(parent, tag, text, cls) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (tag === "button") node.type = "button";
    node.textContent = text;
    parent.append(node);
    return node;
  }
  const heading = add(panel, "div", "レビュー待ちのPR", "review-heading");
  heading.prepend(messageLinkIcon(new URL("https://github.com")));
  const list = add(panel, "div", "", "review-items");
  const status = add(panel, "div", "", "review-note");
  status.setAttribute("role", "status");
  const more = add(panel, "button", "続きを見る", "review-more");
  function error(text, reconnect) {
    if (reconnect) {
      status.textContent = text;
      state.items = [];
      state.next = null;
      list.replaceChildren();
      more.hidden = true;
      remember(0);
      add(status, "a", "外部連携を開く").href = "#integrations";
      status.scrollIntoView({ block:"nearest" });
      return;
    }
    window.takaToast?.error(text, { source: "hayate-reviews" });
  }
  function rows() {
    list.replaceChildren();
    status.textContent = "";
    more.hidden = !state.next;
    remember(state.items.length);
    if (!state.items.length && !state.next) {
      status.textContent = "自分宛てのレビュー依頼はありません。";
      return;
    }
    for (const [index, item] of state.items.entries()) {
      const row = add(list, "div", "", "review-item");
      const open = add(row, "a", "", "review-pr");
      open.href = item.url;
      open.target = "_blank";
      open.rel = "noopener noreferrer";
      add(open, "small", (index + 1) + ". " + item.label);
      add(open, "strong", item.title);
      open.insertAdjacentHTML("beforeend", icon("M14 4h6v6M20 4L10 14M10 5H5v14h14v-5"));
      if (item.stale) {
        add(row, "small", "変更あり");
        continue;
      }
      if (item.taskId) {
        const task = add(row, "a", "作成済み", "review-task");
        task.href = link({id:item.taskId}, "tasks");
        task.setAttribute("aria-label", item.label + " の作成済みタスクを見る");
        continue;
      }
      const pick = add(row, "button", "タスク化", "review-pick");
      pick.setAttribute("aria-label", item.label + " をタスク化");
      pick.setAttribute("aria-haspopup", "dialog");
      pick.onclick = () => {
        if (!active() || !list.contains(pick) || dialog.querySelector(".hayate-task-confirm")) return;
        if (field.value.trim()) {
          window.takaToast?.info("入力中のメッセージを送信するか、消してから選んでください。", {
            source: "hayate-reviews",
          });
          return;
        }
        quick.propose({ title:item.taskTitle, description:item.description }, null, project, {
          item,
          invalid(cause) {
            if (!active()) return;
            if (cause.status === 409) {
              item.stale = true;
              rows();
            }
            error(cause.message, cause.status === 403);
          },
          saved(saved) {
            if (!active()) return;
            item.taskId = saved.id;
            rows();
            list.children[index].querySelector(".review-task").focus();
          },
        });
      };
    }
  }
  more.onclick = async () => {
    if (!active() || !state.next || more.disabled) return;
    more.disabled = true;
    more.textContent = "読み込み中…";
    try {
      const page = await liveBoard.api("github-reviews", "POST", { boardId:board, after:state.next });
      if (!active()) return;
      const last = state.items.length;
      const seen = new Set(state.items.map(item => item.id));
      state.items.push(...page.items.filter(item => !seen.has(item.id)));
      state.next = page.next;
      rows();
      list.children[last]?.querySelector("a").focus();
    } catch (cause) {
      if (active()) error(cause.status === 403 ? cause.message : "続きの取得に失敗しました。", cause.status === 403);
    } finally {
      more.disabled = false;
      more.textContent = "続きを見る";
    }
  };
  rows();
  if (result.error) error(result.error, result.reconnect);
  else if (result.position) {
    const row = list.children[result.position - 1];
    if (!row) window.takaToast?.info("一覧の番号を指定してください。", { source: "hayate-reviews" });
    else if (row.querySelector("button")) row.querySelector("button").click();
    else window.takaToast?.info(
      state.items[result.position - 1].stale
        ? "レビュー依頼が変わりました。もう一度一覧を取得してください。"
        : result.position + "番目のPRはタスクを作成済みです。",
      { source: "hayate-reviews" },
    );
  }
  return state;
}
