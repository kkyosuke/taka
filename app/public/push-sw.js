// No fetch handler or app data cache. Test and question pushes are both empty.
self.addEventListener("push", (event) => {
  event.waitUntil(
    self.registration.showNotification("TAKA", {
      body: "ハヤテからのお知らせです。タップしてTodoを確認できます。",
      icon: "/brand/icon-192.png",
      tag: "taka-question",
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openTodo());
});

async function openTodo() {
  // Never navigate a tab with a draft away from the user's work.
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const todo = windows.find((client) => {
    const url = new URL(client.url);
    return (
      url.origin === self.location.origin &&
      url.pathname === "/" &&
      url.hash === "#todo" &&
      url.searchParams.get("view") !== "plugins"
    );
  });
  if (todo) {
    try {
      await todo.focus();
      return;
    } catch {
      /* The tab closed while the notification was being opened. */
    }
  }
  // This entry point also routes expired sessions through login.
  await self.clients.openWindow("/?launch=home#todo");
}
