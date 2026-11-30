const staffNotifications = "/staff/notifications";

self.addEventListener("push", event => {
  let id;
  try { id = event.data?.json()?.id; }
  catch { return; }
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return;
  event.waitUntil(self.registration.showNotification("Walshken", {
    body: "You have a new update in your staff workspace.",
    tag: "walshken-staff-" + id,
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const path = new URL(staffNotifications, self.location.origin).href;
    const tabs = await self.clients.matchAll({type:"window",includeUncontrolled:true});
    const current = tabs.find(tab => new URL(tab.url).origin === self.location.origin && new URL(tab.url).pathname.startsWith("/staff"));
    if (current) {
      const tab = await current.navigate(path);
      if (tab) await tab.focus();
    } else {
      await self.clients.openWindow(path);
    }
  })());
});
