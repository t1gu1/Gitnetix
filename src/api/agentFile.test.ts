// A file comes from the computer in pieces that join into the whole, and a video's player gets the byte ranges it asks for
// (public/sw.js), which Safari refuses to play without.
// Run: bun test src/api/agentFile.test.ts
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

globalThis.location ??= new URL("http://localhost/") as unknown as Location;
const { saveRemote } = await import("./transport");
const { agentBlob, agentFile, diskUrl, PIECE } = await import("./agentFile");

const real = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = real;
});

/** An engine with `file`: `asked` gets where each piece starts. `old`: one from before pieces. */
function engine(file: Uint8Array, old = false) {
  const asked: number[] = [];
  saveRemote({ url: "http://engine", token: "t" });
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    const { at, len } = JSON.parse(String(init.body)).params;
    asked.push(at);
    const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
    // The first pieces answer last: they must still join in order.
    await Bun.sleep(at < 2 * PIECE ? 5 : 0);
    return Response.json(old ? b64(file) : { size: file.length, data: b64(file.subarray(at, at + len)) });
  }) as unknown as typeof fetch;
  return asked;
}

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + (i >> 8)) % 256);

test("a file's pieces join into the whole, whatever its size", async () => {
  for (const size of [0, 1, PIECE, PIECE + 1, 5 * PIECE + 2]) {
    const file = bytes(size);
    const asked = engine(file);
    expect(await agentFile("s", "/a.png")).toBe(Buffer.from(file).toString("base64"));
    expect(asked.toSorted((a, b) => a - b)).toEqual(Array.from({ length: Math.max(1, Math.ceil(size / PIECE)) }, (_, i) => i * PIECE));
    expect(new Uint8Array(await (await agentBlob("s", "/a.png")).arrayBuffer())).toEqual(file);
  }
});

test("an engine from before pieces still gives the whole file", async () => {
  const file = bytes(2 * PIECE);
  const asked = engine(file, true);
  expect(await agentFile("s", "/a.png")).toBe(Buffer.from(file).toString("base64"));
  expect(asked).toEqual([0]);
});

test("a preview closed halfway stops asking", async () => {
  const asked = engine(bytes(50 * PIECE));
  const stop = new AbortController();
  const read = agentFile("s", "/a.png", stop.signal);
  while (asked.length < 3) await Bun.sleep(1);
  stop.abort();
  await expect(read).rejects.toThrow();
  const n = asked.length;
  await Bun.sleep(20);
  expect(asked.length).toBeLessThan(50);
  expect(asked.length - n).toBeLessThanOrEqual(1);
});

test("the Linux app's player reads an attachments folder's videos from disk", () => {
  expect(diskUrl("/r/.git/gitnetix-attachments/shared/a.mp4")).toBe("splitfile:///r/.git/gitnetix-attachments/shared/a.mp4");
  expect(diskUrl("/my repo?/.git/gitnetix-attachments/été #1 100%.mp4")).toBe("splitfile:///my%20repo%3F/.git/gitnetix-attachments/%C3%A9t%C3%A9%20%231%20100%25.mp4");
  // Elsewhere on disk, or a name its source would read as a pattern: loaded whole.
  for (const p of ["/tmp/a.mp4", "shared/a.mp4", "/r/.git/gitnetix-attachments/a*.mp4", "/r/.git/gitnetix-attachments/a?.mp4"]) expect(diskUrl(p)).toBeUndefined();
});

test("the player gets the ranges it asks for, read a piece at a time", async () => {
  const file = bytes(3 * PIECE + 10);
  const on: Record<string, (e: unknown) => void> = {};
  const asked: { at: number; len: number }[] = [];
  let gone = false;
  // The page the worker asks: agentFile.ts's serveStreams, in a browser.
  const page = {
    postMessage: ({ agentFile: q }: { agentFile: { path: string; at: number; len: number } }, [port]: MessagePort[]) => {
      asked.push({ at: q.at, len: q.len });
      port.postMessage(gone ? { error: "lost" } : { size: file.length, data: file.slice(q.at, q.at + q.len) });
    },
  };
  const self = { location: new URL("http://phone/"), clients: { get: async () => page, matchAll: async () => [page] }, addEventListener: (k: string, f: (e: unknown) => void) => void (on[k] = f) };
  new Function("self", readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"))(self);
  const get = async (range?: string, url = "http://phone/agent-file?id=s&path=%2Fa.mp4") => {
    let res: Promise<Response> | undefined;
    on.fetch({ request: new Request(url, { headers: range ? { range } : {} }), clientId: "c", respondWith: (r: Promise<Response>) => (res = r) });
    return res;
  };

  // Safari's first question.
  let r = (await get("bytes=0-1"))!;
  expect([r.status, r.headers.get("content-range"), r.headers.get("content-length"), r.headers.get("content-type")]).toEqual([206, `bytes 0-1/${file.length}`, "2", "video/mp4"]);
  expect(new Uint8Array(await r.arrayBuffer())).toEqual(file.slice(0, 2));
  expect(asked.splice(0)).toEqual([{ at: 0, len: 2 }]);

  for (const [range, from, to] of [["bytes=0-", 0, file.length], [`bytes=${PIECE - 3}-${2 * PIECE + 4}`, PIECE - 3, 2 * PIECE + 5], [`bytes=${file.length - 4}-`, file.length - 4, file.length], ["bytes=5-99999999", 5, file.length]] as const) {
    r = (await get(range))!;
    expect([r.status, r.headers.get("content-range"), r.headers.get("content-length")]).toEqual([206, `bytes ${from}-${to - 1}/${file.length}`, String(to - from)]);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(file.slice(from, to));
  }
  expect(asked.every((q) => q.len <= PIECE)).toBe(true);

  r = (await get())!;
  expect(r.status).toBe(200);
  expect(new Uint8Array(await r.arrayBuffer())).toEqual(file);
  expect((await get(`bytes=${file.length}-`))!.status).toBe(416);
  // Every other request is the network's.
  expect(await get(undefined, "http://phone/index.html")).toBeUndefined();
  gone = true;
  expect((await get("bytes=0-"))!.type).toBe("error");
});
