// No fetch handler or page cache. Activate new notification formats immediately.
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

// Push messages carry no app data. Resolve reminders only on TAKA itself.
self.addEventListener("push", (event) => {
  event.waitUntil(showNotice());
});

function taskLink(id) {
  return typeof id === "string" && /^[a-z0-9-]{1,128}$/i.test(id) ? "#tasks/" + id : null;
}

function noticeOptions({ topic, taskId, eventTaskId, assignedToOwner, oneOff }) {
  // Older workers treat any taskId as an overdue reminder.
  if (taskId !== undefined) {
    if (topic !== undefined || eventTaskId !== undefined || !taskLink(taskId)) return null;
    if (oneOff === true) {
      const body = assignedToOwner === true
        ? "開始時刻から1時間以上、自分担当のタスクが未完了です。"
        : "開始時刻から1時間以上、タスクが引き受けられていません。";
      return { body, tag: "taka-schedule-" + taskId, data: { taskId } };
    }
    return {
      body: assignedToOwner === true
        ? "予定時刻から1時間以上、自分担当の定期タスクが未完了です。"
        : "予定時刻から1時間以上、定期タスクが引き受けられていません。",
      tag: "taka-schedule-" + taskId,
      data: { taskId },
    };
  }
  if (topic === "announcement" && eventTaskId === null) {
    return {
      body: "運営からのお知らせが届いています。",
      tag: "taka-announcement",
      data: { topic },
    };
  }
  if (!taskLink(eventTaskId)) return null;
  const data = { taskId: eventTaskId };
  if (topic === "completion")
    return { body: "タスクが完了しました。", tag: "taka-completion-" + eventTaskId, data };
  if (topic === "schedule_start")
    return { body: "定期タスクが始まりました。", tag: "taka-start-" + eventTaskId, data };
  if (topic === "mention")
    return {
      body: "共有プロジェクトのチームメモでメンションされました。",
      tag: "taka-mention-" + eventTaskId,
      data,
    };
  return null;
}

async function syncAppBadge(count) {
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) return;
  const nav = self.navigator;
  if (!nav) return;
  try {
    if (count > 0) await nav.setAppBadge?.(count);
    else await nav.clearAppBadge?.();
  } catch {
    /* Badging API failures must not prevent displaying the push notification. */
  }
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
      const payload = await response.json();
      await syncAppBadge(payload?.badgeCount);
      const notice = noticeOptions(payload);
      if (notice) return self.registration.showNotification("TAKA", { ...notice, icon });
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
  const hash = event.notification.data?.topic === "announcement"
    ? "#news"
    : taskLink(event.notification.data?.taskId) ?? "#todo";
  event.waitUntil(openNotice(hash));
});

async function openNotice(hash) {
  // Never navigate a tab with a draft away from the user's work.
  const news = hash === "#news";
  const targetPath = news ? "/" : "/app";
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const existing = windows.find((client) => {
    const url = new URL(client.url);
    return (
      url.origin === self.location.origin &&
      url.pathname === targetPath &&
      url.hash === hash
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
  // News is public on "/". Board notifications open "/app" so expired sessions route through login.
  await self.clients.openWindow(news ? "/#news" : "/app?launch=home" + hash);
}
