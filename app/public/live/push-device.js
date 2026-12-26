// Also used by the standalone account and consent pages, outside the board.
export async function disableDevicePush(current) {
  const subscription =
    current ??
    (await (await navigator.serviceWorker?.getRegistration("/"))?.pushManager.getSubscription());
  if (!subscription) return;
  const endpoint = subscription.endpoint;
  // Try both sides even if permissions changed or the network went away.
  const [local, remote] = await Promise.allSettled([
    subscription.unsubscribe(),
    fetch("/api/tasks/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint, enabled: false }),
    }),
  ]);
  if (local.status === "rejected" || remote.status === "rejected" || !remote.value.ok) {
    throw Error("解除を確認できません。接続を確認して再度お試しください。");
  }
}

export async function clearDeviceBadge() {
  try {
    if (typeof navigator !== "undefined") {
      if (typeof navigator.clearAppBadge === "function") await navigator.clearAppBadge();
      else if (typeof navigator.setAppBadge === "function") await navigator.setAppBadge(0);
    }
  } catch {
    /* Best-effort badge cleanup on sign-out. */
  }
}

export function clearDeviceOutboxes(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (typeof window !== "undefined" && window.takaOutbox?.clearAll) {
    window.takaOutbox.clearAll(storage);
    return;
  }
  if (!storage) return;
  try {
    const keys = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && key.startsWith("taka.outbox.v1:")) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    /* Best-effort offline outbox cleanup on sign-out. */
  }
}
