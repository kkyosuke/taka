// User settings only. Connections are never part of board or task data.
function mountIntegrations(host, pending) {
  const endpoint = "/api/account/github";
  const reviewUrl = "https://github.com/pulls?q=is%3Aopen+is%3Apr+user-review-requested%3A%40me";
  const messages = {
    cancelled: "連携をキャンセルしました。",
    different: "別のアカウントです。変更するには、先に連携を解除してください。",
    invalid: "認証の有効期限が切れました。もう一度お試しください。",
    failed: "GitHubの認証に失敗しました。もう一度お試しください。",
  };
  const labels = {
    unconfigured: "準備中", available: "未連携", connected: "連携済み",
    reconnect: "再認証が必要", unavailable: "確認できません",
  };
  const result = location.hash.split("/")[1];
  if (result) history.replaceState(history.state, "", "#integrations");
  const active = () => host.isConnected && location.hash === "#integrations";
  const external = icon("M14 4h6v6M20 4L10 14M10 5H5v14h14v-5");
  const plus = icon("M12 5v14M5 12h14");
  const backIcon = icon("M15 18l-6-6 6-6");
  const mark = () => messageLinkIcon(new URL("https://github.com"));
  let busy = false, github, detailOpen = false;

  function add(parent, tag, text, style) {
    const el = document.createElement(tag);
    if (style) el.className = style;
    el.textContent = text;
    parent.append(el);
    return el;
  }
  function action(parent, label, handler, style) {
    const button = add(parent, "button", label, style);
    button.type = "button";
    button.onclick = handler;
    return button;
  }
  function link(parent, label, href, style) {
    const anchor = add(parent, "a", label, style);
    anchor.href = href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.insertAdjacentHTML("beforeend", external);
  }

  const initialNodes = [...host.childNodes];
  const view = document.createElement("div");
  view.className = "integration-root";
  const stage = document.createElement("div");
  stage.className = "integration-views";
  stage.setAttribute("data-subview-stage", "");
  const listView = document.createElement("div");
  listView.className = "integration-list-view";
  listView.dataset.view = "list";
  const detailView = document.createElement("div");
  detailView.className = "integration-detail-view";
  detailView.dataset.view = "detail";
  detailView.hidden = true;

  let dialog = null;
  for (const node of initialNodes) {
    if (node.nodeType === 1 && node.matches?.("dialog")) dialog = node;
    else listView.append(node);
  }
  stage.append(listView, detailView);
  view.append(stage);
  if (dialog) view.append(dialog);
  host.innerHTML = pending;

  const count = listView.querySelector("h2 small");
  const create = listView.querySelector(".s-primary");
  create.onclick = picker;
  const notice = listView.querySelector(".s-note");

  const pickerHeader = dialog.querySelector(".s-top");
  const close = pickerHeader.querySelector("button");
  const empty = dialog.querySelector("#integration-empty");
  const pickerFeedback = add(dialog, "p", "", "integration-feedback");
  pickerFeedback.setAttribute("role", "status");
  const pickerCard = add(dialog, "div", "", "integration-details");

  const row = action(listView, "", () => openDetail(), "integration-row");
  row.append(mark());
  add(row, "strong", "GitHub");
  const badge = add(row, "span", "", "integration-state");
  row.insertAdjacentHTML("beforeend", arrow);

  const detailNav = add(detailView, "div", "", "integration-detail-nav");
  const backButton = action(detailNav, "", () => closeDetail({ focusTarget: "row" }), "integration-back");
  backButton.setAttribute("aria-label", "外部連携一覧に戻る");
  backButton.title = "外部連携一覧に戻る";
  backButton.insertAdjacentHTML("afterbegin", backIcon + "<span>サービス一覧</span>");
  const detailHead = add(detailView, "div", "", "integration-detail-head");
  const detailFeedback = add(detailView, "p", "", "integration-feedback");
  detailFeedback.setAttribute("role", "status");
  const detailCard = add(detailView, "div", "", "integration-details");

  host._integrationsCleanup?.();
  const onKeyDown = (event) => {
    if (host.isConnected === false) {
      cleanup();
      return;
    }
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      active() &&
      detailOpen &&
      !dialog.open &&
      !document.querySelector("dialog[open]")
    ) {
      event.preventDefault();
      closeDetail({ focusTarget: "row" });
    }
  };
  const cleanup = () => document.removeEventListener?.("keydown", onKeyDown);
  host._integrationsCleanup = cleanup;
  document.addEventListener("keydown", onKeyDown);

  function picker() {
    const noServices = github.status === "unconfigured";
    empty.hidden = !noServices;
    if (noServices) dialog.setAttribute("aria-describedby", empty.id);
    else dialog.removeAttribute("aria-describedby");
    pickerHeader.replaceChildren();
    const name = add(pickerHeader, "div", "", "integration-title");
    add(name, "h2", "サービスを追加").id = "integration-title";
    pickerHeader.append(close);
    pickerFeedback.textContent = "";
    pickerCard.replaceChildren();
    if (!noServices) {
      const select = action(pickerCard, "", () => change("PUT", select), "integration-row");
      select.append(mark());
      add(select, "strong", "GitHub");
      if (github.added) {
        select.disabled = true;
        add(select, "span", "追加済み", "integration-state");
      } else {
        select.insertAdjacentHTML("beforeend", plus);
      }
    }
    if (!dialog.open) dialog.showModal();
    close.focus({ preventScroll: true });
    dialog.scrollTop = 0;
  }

  function render(data, message) {
    github = data;
    if (view.parentNode !== host) host.replaceChildren(view);
    count.textContent = data.added ? "1" : "0";
    row.hidden = !data.added;
    badge.dataset.status = data.status;
    badge.textContent = labels[data.status];
    notice.hidden = !message && data.added;
    notice.textContent = message || (data.added ? "" : "追加したサービスはありません。");
  }

  function closeDetail({ focusTarget = "row", immediate = false } = {}) {
    detailOpen = false;
    const focusAfter = () => {
      if (!active()) return;
      if (focusTarget === "create" || row.hidden) create.focus({ preventScroll: true });
      else row.focus({ preventScroll: true });
    };
    if (immediate || detailView.hidden || !window.takaSettings?.slideSubview) {
      detailView.hidden = true;
      listView.hidden = false;
      focusAfter();
      return;
    }
    window.takaSettings.slideSubview({
      stage,
      listEl: listView,
      detailEl: detailView,
      direction: "pop",
      onDone: focusAfter,
    });
  }

  async function load(after = "initial", message = "") {
    if (busy) return;
    busy = true;
    host.setAttribute("aria-busy", "true");
    try {
      const res = await fetch(endpoint, { cache: "no-store" });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (!active()) return;
      const callback = after === "initial" && (result === "connected" || Object.hasOwn(messages, result));
      const outcome = callback && Object.hasOwn(messages, result) ? messages[result] : "";
      render(data, message || (!data.added && outcome));
      if (!data.added) {
        if (dialog.open) dialog.close();
        if (detailOpen) {
          closeDetail({ focusTarget: "create", immediate: after === "initial" });
        } else if (after !== "initial") {
          create.focus();
        }
      } else if (callback) {
        openDetail(outcome, { immediate: true });
      } else if (after === "added") {
        if (dialog.open) dialog.close();
        openDetail(outcome, { immediate: false });
      } else if (detailOpen && after !== "initial") {
        openDetail(outcome, { immediate: true });
      }
    } catch {
      if (!active()) return;
      if (dialog.open) dialog.close();
      detailOpen = false;
      host.innerHTML = '<div class="settings-fetch-error"><p role="alert">連携状況を取得できませんでした。</p></div>';
      action(host.firstElementChild, "再読み込み", () => load(), "s-primary");
    } finally {
      busy = false;
      host.removeAttribute("aria-busy");
    }
  }

  async function change(method, button) {
    if (busy) return;
    busy = true;
    button.disabled = true;
    pickerFeedback.textContent = "";
    detailFeedback.textContent = "";
    const unlist = method === "DELETE" && !github.login;
    try {
      const res = await fetch(endpoint + (unlist ? "?unlinked=1" : ""), { method, cache: "no-store" });
      if (!active()) return;
      if (res.status === 409) {
        busy = false;
        await load("refresh");
        return;
      }
      if (!res.ok) throw Error();
      if (method === "POST") {
        const { url } = await res.json();
        if (active() && detailOpen && button.isConnected) location.assign(url);
        return;
      }
      busy = false;
      const afterKind = method === "PUT" ? "added" : "change";
      await load(afterKind, method === "DELETE" ? (unlist ? "一覧から削除しました。" : "連携を解除しました。") : "");
    } catch {
      const target = dialog.open ? pickerFeedback : detailOpen ? detailFeedback : notice;
      target.hidden = false;
      target.textContent = "変更できませんでした。もう一度お試しください。";
    } finally {
      busy = false;
      button.disabled = false;
    }
  }

  function renderDetailBody(message = "") {
    const { status, login, accounts, installUrl, more } = github;
    detailHead.replaceChildren();
    detailHead.append(mark());
    const name = add(detailHead, "div", "", "integration-title");
    add(name, "h2", "GitHub");
    if (login) add(name, "small", "@" + login);
    detailHead.append(badge.cloneNode(true));
    detailFeedback.textContent = message;
    detailCard.replaceChildren();

    if (status === "connected") {
      const list = add(detailCard, "div", "", "integration-accounts");
      const listHead = add(list, "div", "", "integration-list-heading");
      add(listHead, "strong", "インストール先");
      const refresh = action(listHead, "更新", () => load("refresh"), "integration-refresh");
      refresh.insertAdjacentHTML("afterbegin", icon("M20 6v5h-5M20 11a8 8 0 1 0-2 7"));
      if (!accounts.length) add(list, "p", "GitHubで対象のリポジトリを選んでください。");
      for (const account of accounts) {
        const item = add(list, "div", "", "integration-account");
        item.insertAdjacentHTML("afterbegin", icon(account.organization
          ? "M4 21V4h11v17M15 10h5v11M2 21h20M8 8h3M8 12h3M8 16h3"
          : "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a8 6 0 0 1 16 0v2"));
        add(item, "b", account.name);
        add(item, "span", !account.readable ? "権限を確認" : account.selected ? "選択したリポジトリ" : "すべてのリポジトリ");
      }
      if (more) add(list, "p", "最初の100件を表示しています。");
      link(detailCard, accounts.length ? "インストール先を追加" : "GitHub Appをインストール",
        installUrl, accounts.length ? "integration-link" : "integration-connect");
    } else if (status === "available" || status === "reconnect") {
      const button = action(detailCard, status === "available" ? "GitHubと連携" : "GitHubで再認証",
        () => change("POST", button), "integration-connect");
      button.insertAdjacentHTML("beforeend", icon("M5 12h14m-6-6 6 6-6 6"));
    } else if (status === "unavailable") {
      action(detailCard, "再読み込み", () => load("refresh"), "integration-link");
    }
    if (status !== "unconfigured") {
      const access = add(detailCard, "div", "", "integration-permission");
      access.insertAdjacentHTML("afterbegin", icon("M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4M12 15v2"));
      add(access, "span", "プルリクエストは読み取りのみ");
    }
    link(detailCard, "自分宛てのレビュー依頼", reviewUrl, "integration-review");
    const controls = add(detailCard, "div", "", "integration-actions");
    if (!login) {
      const remove = action(controls, "一覧から削除", () => change("DELETE", remove), "integration-remove");
      return;
    }
    link(controls, "GitHubで管理", "https://github.com/settings/apps/authorizations", "integration-link");
    const disconnect = action(controls, "連携を解除", () => {
      controls.hidden = true;
      confirm.hidden = false;
      cancel.focus();
    }, "integration-remove");
    const confirm = add(detailCard, "div", "", "integration-confirm");
    confirm.hidden = true;
    add(confirm, "p", "TAKAとの連携を解除しますか？ GitHub Appのインストールは維持されます。");
    const cancel = action(confirm, "キャンセル", () => {
      controls.hidden = false;
      confirm.hidden = true;
      disconnect.focus();
    }, "integration-link");
    const remove = action(confirm, "解除する", () => change("DELETE", remove), "integration-remove");
  }

  function openDetail(message = "", { immediate = false } = {}) {
    const alreadyOpen = detailOpen && !detailView.hidden;
    detailOpen = true;
    renderDetailBody(message);
    const focusBack = () => {
      if (active() && detailOpen) backButton.focus({ preventScroll: true });
    };
    if (immediate || alreadyOpen || !window.takaSettings?.slideSubview) {
      listView.hidden = true;
      detailView.hidden = false;
      if (!alreadyOpen) focusBack();
      return;
    }
    window.takaSettings.slideSubview({
      stage,
      listEl: listView,
      detailEl: detailView,
      direction: "push",
      onDone: focusBack,
    });
  }

  load();
}
