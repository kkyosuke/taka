// No fetch handler or app data cache. Every push uses a generic local notice.
self.addEventListener("push", event => {
  event.waitUntil(self.registration.showNotification("TAKA", {
    body:"AIから確認のお願いが届きました。",
    icon:"/brand/icon.svg", tag:"taka-question",
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow("/#todo"));
});
