// Push messages carry no app data. Resolve reminders only on TAKA itself.
self.addEventListener("push", (event) => {
  event.waitUntil(showNotice());
});

function taskLink(id) {
  return typeof id === "string" && /^[a-z0-9-]{1,128}$/i.test(id) ? "#tasks/" + id : null;
}

async function showNotice() {
  const icon = "/brand/icon-192.png";
  let unavailable = false;
  try {
    const device = await self.registration.pushManager?.getSubscription();
    if (device) {
      const response = await fetch("/api/tasks/push/notice", {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: device.endpoint }),
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) throw Error();
      const { taskId } = await response.json();
      if (taskLink(taskId)) {
        return self.registration.showNotification("TAKA", {
          body: "予定時刻から1時間以上、定期タスクが引き受けられていません。",
          icon,
          tag: "taka-schedule-" + taskId,
          data: { taskId },
        });
      }
    }
  } catch {
    // The browser still requires a visible notification if offline or signed out.
    unavailable = true;
  }
  return self.registration.showNotification("TAKA", {
    body: unavailable ? "TAKAにお知らせがあります。Todoと定期タスクをご確認ください。"
      : "ハヤテからのお知らせです。タップしてTodoを確認できます。",
    icon,
    tag: "taka-question",
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openNotice(taskLink(event.notification.data?.taskId) ?? "#todo"));
});

async function openNotice(hash) {
  // Never navigate a tab with a draft away from the user's work.
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const existing = windows.find((client) => {
    const url = new URL(client.url);
    return (
      url.origin === self.location.origin &&
      url.pathname === "/" &&
      url.hash === hash &&
      url.searchParams.get("view") !== "plugins"
    );
  });
  if (existing) {
    try {
      await existing.focus();
      return;
    } catch {
      /* The tab closed while the notification was being opened. */
    }
  }
  // This entry point also routes expired sessions through login.
  await self.clients.openWindow("/?launch=home" + hash);
}
