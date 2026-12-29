async function disablePush(subscription) {
  const { disableDevicePush } = await import("/live/push-device.js");
  return disableDevicePush(subscription);
}

// These user-facing messages identify the operation, never the push endpoint
// or the browser/provider's raw error (which may contain device identifiers).
const pushFailure = {
  remove: "端末の通知登録を解除できませんでした。接続を確認して、通知設定を開き直してください。",
  permission: "ブラウザの通知許可を確認できませんでした。サイトの通知設定を確認してください。",
  replace: "古い通知登録を解除できませんでした。接続を確認して、通知設定を開き直してください。",
  worker: "ブラウザで通知を準備できませんでした。このページを開き直してお試しください。",
  subscribe: "ブラウザでプッシュ通知を登録できませんでした。通信を確認して、もう一度お試しください。",
  save: "ブラウザでの登録はできましたが、TAKAにこの端末を保存できませんでした。もう一度お試しください。",
};

async function preparePushWorker() {
  let timeout;
  try {
    return await Promise.race([
      navigator.serviceWorker
        .register("/push-sw.js", { updateViaCache: "none" })
        .then(() => navigator.serviceWorker.ready),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error("Push worker preparation timed out")), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function setupPush(panel, title) {
  const section = document.createElement("section");
  section.className = "device-push channel-group";
  section.innerHTML = `<button type="button" class="channel-master" role="switch"
      aria-label="この端末のプッシュ通知" aria-checked="false" aria-controls="push-topics" disabled>
      ${title}<span class="device-switch" aria-hidden="true"></span>
    </button>
    <h3 tabindex="-1">この端末のプッシュ通知 <small></small></h3>
    <div id="push-topics" class="topic-list"></div>
    <p class="s-lead">オンにすると、選んだ通知がこの端末に届きます。タスク名や本文は表示しません。</p>
    <div class="push-actions">
      <button class="s-primary" type="button" disabled>通知をオンにする</button>
      <button class="s-primary" type="button" data-push-test hidden disabled>
        <span class="push-test-full">テスト通知を送る</span>
        <span class="push-test-short">テスト送信</span>
      </button>
    </div>
    <p role="status" class="s-note"></p>`;
  (panel.querySelector("#channel-preferences") ?? panel).append(section);
  const shortcut = document.createElement("button");
  shortcut.type = "button";
  shortcut.className = "device-shortcut";
  shortcut.onclick = () => {
    section.querySelector("h3").focus({ preventScroll: true });
    section.scrollIntoView({ block: "nearest" });
  };
  panel.querySelector(".channel-heading")?.append(shortcut);
  const [master, toggle, test] = section.querySelectorAll("button");
  const note = section.querySelector("[role=status]");
  const badge = section.querySelector("h3 small");
  function showState(label) {
    badge.textContent = label;
    const detail = master.querySelector("small");
    if (detail) detail.textContent = ["オン", "オフ"].includes(label) ? "この端末で受け取る" : label;
    shortcut.textContent = "プッシュ " + label;
    shortcut.setAttribute("aria-label", "この端末のプッシュ通知は" + label + "。端末の設定へ");
  }
  showState("確認中");
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed =
    navigator.standalone ||
    matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches;
  function explain(label, message) {
    showState(label);
    toggle.hidden = true;
    note.textContent = message;
  }
  if (ios && !installed) {
    explain(
      "追加が必要",
      "Safariの共有から「ホーム画面に追加」を選び、追加したTAKAを開いてください。iOS・iPadOS 16.4以降に対応しています。",
    );
    return;
  }
  if (
    !isSecureContext ||
    !("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)
  ) {
    explain("非対応", "プッシュ通知に対応したブラウザで開いてください。");
    return;
  }
  try {
    const { publicKey } = await liveBoard.api("push");
    const registration = await navigator.serviceWorker.getRegistration("/");
    let subscription = await registration?.pushManager.getSubscription();
    // Existing subscriptions also need the worker that understands the new topics.
    if (subscription && registration.update) void registration.update().catch(() => {});
    if (!publicKey && !subscription) {
      explain("準備中", "この環境ではまだ利用できません。");
      return;
    }
    const key =
      publicKey &&
      Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    function matchesKey(device) {
      const current = device?.options?.applicationServerKey;
      return key && (!current ||
        (current.byteLength === key.length &&
          new Uint8Array(current).every((byte, i) => byte === key[i])));
    }
    const checkSaved = async (device) =>
      (await liveBoard.api("push", "POST", { endpoint: device.endpoint, check: true })).enabled === true;
    // Permission belongs to the browser. Only the signed-in owner's registered
    // endpoint can be shown as enabled. Checking never opts a new owner in.
    let enabled = !!(
      subscription &&
      matchesKey(subscription) &&
      Notification.permission === "granted" &&
      (await checkSaved(subscription))
    );
    function render(removing = false) {
      const blocked = Notification.permission === "denied";
      if (blocked) enabled = false;
      const remove = enabled || (subscription && (!key || blocked));
      showState(enabled ? "オン" : blocked ? "許可が必要" : "オフ");
      section.dataset.enabled = String(enabled);
      master.setAttribute("aria-checked", String(enabled));
      master.disabled = blocked || !key;
      // Keep the removal action reachable when permission or the key was revoked.
      section.toggleAttribute("data-cleanup", !!remove && !enabled);
      toggle.disabled = false;
      toggle.hidden = !remove && (blocked || !key);
      toggle.textContent = remove ? "通知をオフにする" : "通知をオンにする";
      test.hidden = blocked || !key;
      test.disabled = !enabled;
      if (blocked && !removing)
        note.textContent = "端末またはブラウザの設定でTAKAの通知を許可し、画面を開き直してください。";
    }
    render();
    master.onclick = toggle.onclick = async () => {
      const focused = document.activeElement === master;
      master.disabled = toggle.disabled = test.disabled = true;
      master.setAttribute("aria-busy", "true");
      let stage = "permission";
      try {
        if (enabled || (subscription && (!key || Notification.permission === "denied"))) {
          stage = "remove";
          await disablePush(subscription);
          subscription = null;
          enabled = false;
          note.textContent = "";
          window.takaToast?.success("この端末の通知を解除しました。", { source: "push-device" });
          return;
        }
        if (
          Notification.permission !== "granted" &&
          (await Notification.requestPermission()) !== "granted"
        ) {
          window.takaToast?.info("通知を許可すると、この端末で受け取れます。", { source: "push-device" });
          return;
        }
        if (subscription && !matchesKey(subscription)) {
          stage = "replace";
          await disablePush(subscription);
          subscription = null;
        }
        if (!subscription) {
          stage = "worker";
          const worker = await preparePushWorker();
          stage = "subscribe";
          subscription = await worker.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: key,
          });
        }
        stage = "save";
        try {
          const saved = await liveBoard.api("push", "POST", { endpoint: subscription.endpoint, enabled: true });
          if (saved.enabled !== true) throw Error("Push save not confirmed");
        } catch (error) {
          // The write may have succeeded before its response was lost. Don't
          // unsubscribe or mint another endpoint while the outcome is unknown.
          if (!(await checkSaved(subscription).catch(() => false))) throw error;
        }
        enabled = true;
        note.textContent = "";
        window.takaToast?.success("この端末でプッシュ通知をオンにしました。", { source: "push-device" });
      } catch (error) {
        let errMessage;
        if (stage !== "save") {
          errMessage = pushFailure[stage];
        } else {
          const messages = {
            PUSH_DEVICE_LIMIT: "通知は5台までです。ほかの端末の通知をオフにしてください。",
            PUSH_DEVICE_IN_USE: "この端末は別のアカウントで登録済みです。そのアカウントで通知をオフにしてください。",
            PUSH_ENDPOINT_UNSUPPORTED: "このブラウザの通知サービスには対応していません。",
            PUSH_SAVE_UNAVAILABLE: "TAKAの端末保存が一時的に利用できません。時間をおいてお試しください。",
          };
          const message = typeof error?.code === "string" && Object.hasOwn(messages, error.code)
            ? messages[error.code]
            : pushFailure.save;
          const receipt = error?.receipt;
          errMessage = typeof receipt === "string" &&
            /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receipt)
            ? message + " 診断ID: " + receipt
            : message;
        }
        window.takaToast?.error(errMessage, { source: "push-device" });
      } finally {
        master.removeAttribute("aria-busy");
        render(stage === "remove");
        if (focused && document.activeElement === document.body && master.isConnected)
          master.focus({ preventScroll: true });
      }
    };
    test.onclick = async () => {
      master.disabled = toggle.disabled = true;
      window.takaLoading?.setButtonBusy?.(test, true, "テスト通知を送信中…");
      try {
        const result = await liveBoard.api("push/test", "POST", { endpoint: subscription.endpoint });
        if (!result.enabled) {
          enabled = false;
          await subscription?.unsubscribe?.().catch(() => {});
          subscription = null;
          window.takaToast?.error("登録が失効しました。もう一度通知をオンにしてください。", { source: "push-test" });
        } else {
          window.takaToast?.success("配信サービスが受け付けました。この端末の通知を確認してください。", { source: "push-test" });
        }
      } catch (error) {
        const errMessage = error.message?.startsWith("1分")
          ? error.message
          : "通知を送れませんでした。接続を確認して再度お試しください。";
        window.takaToast?.error(errMessage, { source: "push-test" });
      } finally {
        window.takaLoading?.setButtonBusy?.(test, false, "テスト通知を送信中…");
        render();
      }
    };
  } catch {
    explain("取得失敗", "端末の通知設定を取得できませんでした。画面を開き直してください。");
  }
}
