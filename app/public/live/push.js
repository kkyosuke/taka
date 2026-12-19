async function setupPush(panel) {
  const section = document.createElement("section");
  section.innerHTML = `<h3>端末への通知</h3>
    <p class="s-lead">AIから質問が届いたら、この端末でお知らせします。質問の内容は表示しません。</p>
    <button class="s-primary" type="button" disabled>通知をオンにする</button>
    <p role="status" class="s-note"></p>`;
  panel.prepend(section);
  const button=section.querySelector("button"), note=section.querySelector("[role=status]");
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) {
    note.textContent="対応ブラウザをお使いください。iPhoneではホーム画面に追加してから開いてください。";
    return;
  }
  try {
    const {publicKey}=await liveBoard.api("push");
    if (!publicKey) {
      note.textContent="この環境ではまだ利用できません。";
      return;
    }
    let subscription=await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
    function render() {
      button.disabled=false;
      button.textContent=subscription?"通知をオフにする":"通知をオンにする";
    }
    render();
    button.onclick=async () => {
      button.disabled=true;
      try {
        if (subscription) {
          await disablePush(subscription);
          subscription=null;
          note.textContent="この端末の通知を解除しました。";
        } else {
          if (await Notification.requestPermission()!=="granted") {
            note.textContent="ブラウザの設定で通知を許可してください。";
            return;
          }
          await navigator.serviceWorker.register("/push-sw.js");
          const worker=await navigator.serviceWorker.ready;
          const fresh=await worker.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:publicKey});
          try { await liveBoard.api("push","POST",{endpoint:fresh.endpoint,enabled:true}); }
          catch (error) { await fresh.unsubscribe(); throw error; }
          subscription=fresh;
          note.textContent="この端末に返信待ちを通知します。";
        }
      } catch { note.textContent="変更できませんでした。通知権限と接続を確認してください。"; }
      finally { render(); }
    };
  } catch { note.textContent="端末の通知設定を取得できませんでした。"; }
}

async function disablePush(current) {
  const subscription=current ?? await (await navigator.serviceWorker?.getRegistration("/"))?.pushManager.getSubscription();
  if (!subscription) return;
  await subscription.unsubscribe();
  await liveBoard.api("push","POST",{endpoint:subscription.endpoint,enabled:false});
}
