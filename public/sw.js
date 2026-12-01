// The phone page's notifications (src/api/relay.ts, setPush). The paired computer encrypts each one for this browser,
// and the browser opens it before it gets here: { title, body, tag }, one tag per agent.
self.addEventListener("push", (e) => {
  let n = {};
  try {
    n = e.data ? e.data.json() : {};
  } catch {
    /* not ours: the generic line below */
  }
  e.waitUntil(self.registration.showNotification(n.title || "Gitnetix", { body: n.body || "Something on your computer needs you", tag: n.tag, icon: "/icon-192.png", badge: "/icon-192.png" }));
});

// A tap brings the page back, or opens it.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((open) => {
      const page = open.find((c) => new URL(c.url).origin === self.location.origin);
      return page ? page.focus() : self.clients.openWindow("/");
    }),
  );
});
