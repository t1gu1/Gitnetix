// The page uses a new version of this file at once, and the first one without a reload.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// An agent's video, streamed (src/api/agentFile.ts): the player asks for the range it needs, and the page reads it from the
// computer a piece at a time, over its encrypted channel.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin === self.location.origin && url.pathname === "/agent-file") e.respondWith(stream(e, url.searchParams));
});

const PIECE = 384 << 10;
const TYPES = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm" };

async function stream(e, q) {
  const page = (e.clientId && (await self.clients.get(e.clientId))) || (await self.clients.matchAll({ type: "window" }))[0];
  if (!page) return Response.error();
  const [id, path] = [q.get("id"), q.get("path")];
  const range = /^bytes=(\d+)-(\d*)$/.exec(e.request.headers.get("range") ?? "");
  const from = range ? Number(range[1]) : 0;
  let end = range?.[2] ? Number(range[2]) + 1 : Infinity;
  const read = (at) =>
    new Promise((ok, no) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => (data.error ? no(new Error(data.error)) : ok(data));
      page.postMessage({ agentFile: { id, path, at, len: Math.min(PIECE, end - at) } }, [port2]);
    });
  let next = read(from);
  let size;
  try {
    ({ size } = await next);
  } catch {
    return Response.error();
  }
  if (from >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  end = Math.min(end, size);
  let at = from;
  // Asks for the piece after the one at `at`, on its way while that one is sent on.
  const ahead = () => {
    at += PIECE;
    next = at < end ? read(at) : null;
    // Told to the player when it gets there.
    next?.catch(() => {});
  };
  const body = new ReadableStream({
    async pull(c) {
      const now = next;
      ahead();
      const { data } = await now;
      c.enqueue(data);
      if (!next) c.close();
    },
  });
  const headers = { "content-type": TYPES[path.split(".").pop().toLowerCase()] ?? "application/octet-stream", "content-length": String(end - from), "accept-ranges": "bytes", "cache-control": "no-store" };
  if (range) headers["content-range"] = `bytes ${from}-${end - 1}/${size}`;
  return new Response(body, { status: range ? 206 : 200, headers });
}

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
