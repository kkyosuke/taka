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
    unconfigured:"準備中", available:"未連携", connected:"連携済み",
    reconnect:"再認証が必要", unavailable:"確認できません",
  };
  const result = location.hash.split("/")[1];
  if (result) history.replaceState(history.state, "", "#integrations");
  const active = () => host.isConnected && location.hash === "#integrations";
  const external = icon("M14 4h6v6M20 4L10 14M10 5H5v14h14v-5");
  const plus = icon("M12 5v14M5 12h14");
  const mark = () => messageLinkIcon(new URL("https://github.com"));
  let busy = false, github;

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
  const view = document.createElement("div");
  view.append(...host.childNodes);
  host.innerHTML = pending;
  const count = view.querySelector("h2 small");
  const create = view.querySelector(".s-primary");
  create.onclick = picker;
  const notice = view.querySelector(".s-note");
  const dialog = view.querySelector("dialog");
  const header = dialog.querySelector(".s-top");
  const close = header.querySelector("button");
  const empty = dialog.querySelector("#integration-empty");
  const feedback = add(dialog, "p", "", "integration-feedback");
  feedback.setAttribute("role", "status");
  const card = add(dialog, "div", "", "integration-details");

  const row = action(view, "", () => detail(), "integration-row");
  row.setAttribute("aria-haspopup", "dialog");
  row.append(mark());
  add(row, "strong", "GitHub");
  const badge = add(row, "span", "", "integration-state");
  row.insertAdjacentHTML("beforeend", arrow);
  view.insertBefore(row, dialog);

  function show(title, asService = false, message = "") {
    const noServices = !asService && github.status === "unconfigured";
    empty.hidden = !noServices;
    if (noServices) dialog.setAttribute("aria-describedby", empty.id);
    else dialog.removeAttribute("aria-describedby");
    dialog.toggleAttribute("data-service", asService);
    header.replaceChildren();
    if (asService) header.append(mark());
    const name = add(header, "div", "", "integration-title");
    add(name, "h2", title).id = "integration-title";
    if (asService) {
      if (github.login) add(name, "small", "@" + github.login);
      header.append(badge.cloneNode(true));
    }
    header.append(close);
    feedback.textContent = message;
    card.replaceChildren();
    if (!dialog.open) dialog.showModal();
    close.focus({ preventScroll:true });
    dialog.scrollTop = 0;
  }

  function picker() {
    show("サービスを追加");
    if (!empty.hidden) return;
    const select = action(card, "", () => change("PUT", select), "integration-row");
    select.append(mark());
    add(select, "strong", "GitHub");
    if (github.added) {
      select.disabled = true;
      add(select, "span", "追加済み", "integration-state");
    } else {
      select.insertAdjacentHTML("beforeend", plus);
    }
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

  async function load(after = "initial", message = "") {
    if (busy) return;
    busy = true;
    host.setAttribute("aria-busy", "true");
    try {
      const res = await fetch(endpoint, { cache:"no-store" });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (!active()) return;
      const callback = after === "initial" && (result === "connected" || Object.hasOwn(messages, result));
      const outcome = callback && Object.hasOwn(messages, result) ? messages[result] : "";
      render(data, message || (!data.added && outcome));
      if (!data.added) {
        if (dialog.open) dialog.close();
        if (after !== "initial") create.focus();
      } else if (callback || (dialog.open && after !== "initial")) {
        detail(outcome);
      }
    } catch {
      if (!active()) return;
      if (dialog.open) dialog.close();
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
    feedback.textContent = "";
    const unlist = method === "DELETE" && !github.login;
    try {
      const res = await fetch(endpoint + (unlist ? "?unlinked=1" : ""), { method, cache:"no-store" });
      if (!active()) return;
      if (res.status === 409) {
        busy = false;
        await load("refresh");
        return;
      }
      if (!res.ok) throw Error();
      if (method === "POST") {
        const { url } = await res.json();
        if (active() && dialog.open && button.isConnected) location.assign(url);
        return;
      }
      busy = false;
      await load("change", method === "DELETE" ? (unlist ? "一覧から削除しました。" : "連携を解除しました。") : "");
    } catch {
      const target = dialog.open ? feedback : notice;
      target.hidden = false;
      target.textContent = "変更できませんでした。もう一度お試しください。";
    } finally {
      busy = false;
      button.disabled = false;
    }
  }

  function detail(message = "") {
    const { status, login, accounts, installUrl, more } = github;
    show("GitHub", true, message);
    if (status === "connected") {
      const list = add(card, "div", "", "integration-accounts");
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
      link(card, accounts.length ? "インストール先を追加" : "GitHub Appをインストール",
        installUrl, accounts.length ? "integration-link" : "integration-connect");
    } else if (status === "available" || status === "reconnect") {
      const button = action(card, status === "available" ? "GitHubと連携" : "GitHubで再認証",
        () => change("POST", button), "integration-connect");
      button.insertAdjacentHTML("beforeend", icon("M5 12h14m-6-6 6 6-6 6"));
    } else if (status === "unavailable") {
      action(card, "再読み込み", () => load("refresh"), "integration-link");
    }
    if (status !== "unconfigured") {
      const access = add(card, "div", "", "integration-permission");
      access.insertAdjacentHTML("afterbegin", icon("M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4M12 15v2"));
      add(access, "span", "プルリクエストは読み取りのみ");
    }
    link(card, "自分宛てのレビュー依頼", reviewUrl, "integration-review");
    const controls = add(card, "div", "", "integration-actions");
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
    const confirm = add(card, "div", "", "integration-confirm");
    confirm.hidden = true;
    add(confirm, "p", "TAKAとの連携を解除しますか？ GitHub Appのインストールは維持されます。");
    const cancel = action(confirm, "キャンセル", () => {
      controls.hidden = false;
      confirm.hidden = true;
      disconnect.focus();
    }, "integration-link");
    const remove = action(confirm, "解除する", () => change("DELETE", remove), "integration-remove");
  }
  load();
}
