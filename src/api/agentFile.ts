// Files agents were sent or share, read from the computer in pieces: whole in one answer, a big one held up every other
// call on the phone's connection, and past 48 MB it broke the connection (crates/relay, LARGEST).

import { isLocal, rpc, type RpcError } from "./transport";

/** Bytes asked for at a time. A multiple of 3, so the pieces' base64 joins into the file's. */
export const PIECE = 384 << 10;

/** `len` bytes of file `path` of agent `id` from byte `at`, base64, and the whole file's size. An engine from before pieces answers with the whole file. */
const piece = (id: string, path: string, at: number, len: number) => rpc<{ size: number; data: string } | string>("agents.file", { id, path, at, len });

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** The whole file as its pieces, base64, in order. Two are asked for at once, so the next is on its way while one arrives. */
async function pieces(id: string, path: string, signal?: AbortSignal) {
  const first = await piece(id, path, 0, PIECE);
  if (typeof first === "string") return [first];
  const out = [first.data];
  const n = Math.ceil(first.size / PIECE);
  let next = 1;
  const read = async () => {
    while (next < n) {
      signal?.throwIfAborted();
      const i = next++;
      out[i] = ((await piece(id, path, i * PIECE, PIECE)) as { data: string }).data;
    }
  };
  await Promise.all([read(), read()]);
  return out;
}

/** The whole file, base64. */
export const agentFile = async (id: string, path: string, signal?: AbortSignal) => (await pieces(id, path, signal)).join("");

/** The whole file, to save. */
export const agentBlob = async (id: string, path: string) => new Blob((await pieces(id, path)).map(bytes));

/** Video `path` of an attachments folder, read from disk by the Linux app's player: GStreamer's splitfile source, which
 * src-tauri/src/lib.rs allows. WebKit refuses a data: URL over 64 MiB (a 50 MB video), and the AppImage's GStreamer 1.20
 * shows broken frames or freezes after a seek in a blob: or http: one. None with * or ? in the name: that source reads them as a pattern. */
export const diskUrl = (path: string) =>
  /^\/(.*\/)?gitnetix-attachments\/[^*?]+$/.test(path) ? `splitfile://${path.split("/").map(encodeURIComponent).join("/")}` : undefined;

/** Where the player streams video `path` of agent `id` from: the disk in the Linux app, or on the phone page the service
 * worker (public/sw.js), once it runs. The fragment makes iOS show the first frame before the first play. */
export const streamUrl = (id: string, path: string) => {
  if (isLocal) return "gtk" in document.documentElement.dataset ? diskUrl(path) : undefined;
  return globalThis.navigator?.serviceWorker?.controller ? `/agent-file?${new URLSearchParams({ id, path })}#t=0.001` : undefined;
};

/** Starts the service worker, and reads from the computer the parts of a video it asks this page for: only the page holds the encrypted channel. */
export function serveStreams() {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  sw.addEventListener("message", async (e) => {
    const q = e.data?.agentFile;
    if (!q) return;
    const ask = () => piece(q.id, q.path, q.at, q.len);
    try {
      // Once more after a drop: the call connects again, and the video plays on.
      const p = await ask().catch((why: RpcError) => (why.code === "unreachable" ? ask() : Promise.reject(why)));
      if (typeof p === "string") throw new Error("This computer's Gitnetix can't stream");
      const data = bytes(p.data);
      e.ports[0].postMessage({ size: p.size, data }, [data.buffer]);
    } catch (why) {
      e.ports[0].postMessage({ error: String(why) });
    }
  });
  sw.startMessages();
  // Without it (a private window), a video loads whole before it plays.
  sw.register("/sw.js").catch(() => {});
}
