// Put the newly revealed completions ahead of today's rows, before paging.
// Key each divider by its first row so it also appears at a page boundary.
function boardHistoryView(current, history, expanded) {
  const periods = new Map();
  if (!expanded || !history.length) return { visible: current, periods };
  const past = history.filter((row) => row.k === 3);
  const today = current.filter((row) => row.k === 3);
  if (past.length) {
    periods.set(past[0], `過去分 ${past.length}件`);
    if (today.length) periods.set(today[0], `本日分 ${today.length}件`);
  }
  return { visible: [...history, ...current], periods };
}

// Progressively reveal rows already in the board snapshot. Each lane and the
// mobile list keep their own limit; changing filters starts a new result set.
function createBoardFeed() {
  const batch = 12;
  const limits = new Map();
  const feeds = new Map();
  let view;
  let observer;
  return {
    begin(nextView) {
      observer?.disconnect();
      observer = null;
      feeds.clear();
      if (view !== nextView) limits.clear();
      view = nextView;
    },
    render(id, rows, rowHtml, empty) {
      const limit = Math.min(limits.get(id) ?? batch, rows.length);
      if (rows.length > limit) feeds.set(id, { rows, rowHtml, limit });
      return (rows.slice(0, limit).map(rowHtml).join("") || empty)
        + (rows.length > limit
          ? `<div class="board-more"><button type="button" data-board-more="${id}">もっと表示</button></div>`
          : "");
    },
    activate(onAppend) {
      function append(button, focus) {
        if (!button.isConnected) return;
        const feed = feeds.get(button.dataset.boardMore);
        if (!feed) return;
        const tail = button.parentElement;
        const surface = tail.closest("#board, #list");
        const next = Math.min(feed.limit + batch, feed.rows.length);
        const previous = tail.previousElementSibling;
        tail.insertAdjacentHTML(
          "beforebegin",
          feed.rows.slice(feed.limit, next).map(feed.rowHtml).join(""),
        );
        feed.limit = next;
        limits.set(button.dataset.boardMore, next);
        if (focus) {
          // Pending rows can include a sibling assignment action inside a wrapper.
          let item = previous?.nextElementSibling;
          if (item?.matches(".board-period")) item = item.nextElementSibling;
          const link = item?.matches("a[href]") ? item : item?.querySelector("a[href]");
          link?.focus({ preventScroll: true });
        }
        observer?.unobserve(button);
        if (next === feed.rows.length) tail.remove();
        else observer?.observe(button);
        onAppend?.(surface);
      }

      if (typeof IntersectionObserver === "function") {
        observer = new IntersectionObserver((entries) => {
          for (const entry of entries)
            if (entry.isIntersecting) append(entry.target, false);
        }, { rootMargin: "160px 0px" });
      }
      for (const button of document.querySelectorAll("#board [data-board-more], #list [data-board-more]")) {
        // History toggles keep the other groups and their buttons mounted.
        button.onclick = () => append(button, true);
        observer?.observe(button);
      }
    },
  };
}
