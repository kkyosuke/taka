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

async function setupPush(panel) {
  const section = document.createElement("section");
  section.className = "device-push";
  section.innerHTML = `<h3>プッシュ通知 <small>確認中</small></h3>
    <p class="s-lead">AIからの質問と、予定から1時間たっても未着手の定期タスクを通知します。タスク名や本文は表示しません。</p>
    <div class="push-actions">
      <button class="s-primary" type="button" disabled>通知をオンにする</button>
      <button class="s-primary" type="button" data-push-test hidden disabled>
        <span class="push-test-full">テスト通知を送る</span>
        <span class="push-test-short">テスト送信</span>
      </button>
    </div>
    <p role="status" class="s-note"></p>`;
  panel.prepend(section);
  const [toggle, test] = section.querySelectorAll("button");
  const note = section.querySelector("[role=status]");
  const badge = section.querySelector("small");
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed =
    navigator.standalone ||
    matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches;
  function explain(label, message) {
    badge.textContent = label;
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
    let subscription = await (
      await navigator.serviceWorker.getRegistration("/")
    )?.pushManager.getSubscription();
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
    function render() {
      const blocked = Notification.permission === "denied";
      const remove = enabled || (subscription && (!key || blocked));
      badge.textContent = enabled ? "オン" : blocked ? "許可が必要" : "オフ";
      section.dataset.enabled = String(enabled);
      toggle.disabled = false;
      toggle.hidden = !remove && (blocked || !key);
      toggle.textContent = remove ? "通知をオフにする" : "通知をオンにする";
      test.hidden = blocked || !key;
      test.disabled = !enabled;
      if (blocked)
        note.textContent = "端末またはブラウザの設定でTAKAの通知を許可し、画面を開き直してください。";
    }
    render();
    toggle.onclick = async () => {
      toggle.disabled = test.disabled = true;
      note.textContent = "";
      let stage = "permission";
      try {
        if (enabled || (subscription && (!key || Notification.permission === "denied"))) {
          stage = "remove";
          await disablePush(subscription);
          subscription = null;
          enabled = false;
          note.textContent = "この端末の通知を解除しました。";
          return;
        }
        if (
          Notification.permission !== "granted" &&
          (await Notification.requestPermission()) !== "granted"
        ) {
          note.textContent = "通知を許可すると、この端末で受け取れます。";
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
        note.textContent = "この端末に返信待ちと定期タスクの未着手を通知します。";
      } catch (error) {
        if (stage !== "save") {
          note.textContent = pushFailure[stage];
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
          note.textContent = typeof receipt === "string" &&
            /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receipt)
            ? message + " 診断ID: " + receipt
            : message;
        }
      } finally {
        render();
      }
    };
    test.onclick = async () => {
      toggle.disabled = test.disabled = true;
      note.textContent = "テスト通知を送信中…";
      try {
        const result = await liveBoard.api("push/test", "POST", { endpoint: subscription.endpoint });
        if (!result.enabled) {
          enabled = false;
          note.textContent = "登録が失効しました。もう一度通知をオンにしてください。";
        } else {
          note.textContent = "配信サービスが受け付けました。この端末の通知を確認してください。";
        }
      } catch (error) {
        note.textContent = error.message?.startsWith("1分")
          ? error.message
          : "通知を送れませんでした。接続を確認して再度お試しください。";
      } finally {
        render();
      }
    };
  } catch {
    explain("取得失敗", "端末の通知設定を取得できませんでした。画面を開き直してください。");
  }
}
