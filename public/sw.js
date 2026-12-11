self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  const msg = e.data ? e.data.json() : {};
  e.waitUntil(self.registration.showNotification(msg.title || "Budget", {
    body: msg.body || "",
    tag: msg.tag,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: { url: msg.url || "/" }
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of open) {
      if ("focus" in c) {
        await c.navigate(url).catch(() => {
        });
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
