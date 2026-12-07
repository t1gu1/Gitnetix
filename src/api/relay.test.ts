// The phone page keeps each computer it paired with (relay.ts), as the native app does (crates/relay/src/phone.rs).
// Run: bun test src/api/relay.test.ts
import { expect, test } from "bun:test";

const store = new Map<string, string>();
globalThis.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } as Storage;
// transport.ts reads the page's address as it loads.
globalThis.location = { hash: "" } as Location;
const { invoke } = await import("./relay");
const { b64 } = await import("./noise");

/** What a computer's QR code gave this phone, with a relay that isn't there. */
const pairing = (host: string, name: string) => ({ api: "http://127.0.0.1:9", device: "d", token: "t", host, name, key: host, psk: "p", secret: "s" });

test("a phone keeps each computer it paired with, switches between them and forgets the one in use", async () => {
  // A page from before phones kept several computers saved its one.
  store.set("gitnetix.relayPairing", JSON.stringify(pairing("a", "Office")));
  expect(await invoke("relay_list")).toEqual([{ host: "a", name: "Office" }]);
  store.set("gitnetix.relayPairing", JSON.stringify([pairing("b", "Home"), pairing("a", "Office")]));
  expect(await invoke("relay_switch", { host: "a" })).toEqual({ name: "Office" });
  expect(await invoke("relay_list")).toEqual([{ host: "a", name: "Office" }, { host: "b", name: "Home" }]);
  await expect(invoke("relay_switch", { host: "c" })).rejects.toMatchObject({ code: "not_paired" });
  expect(await invoke("relay_forget")).toEqual([{ host: "b", name: "Home" }]);
  expect(await invoke("relay_forget")).toEqual([]);
  await expect(invoke("relay_rpc", { method: "app.info" })).rejects.toMatchObject({ code: "not_paired" });
});

test("a full computer offers its phones, then pairs with the same code once the one picked is gone", async () => {
  const [host, picked, made] = ["0123456789abcdef01234567", "aaaaaaaaaaaaaaaaaaaaaaa1", "bbbbbbbbbbbbbbbbbbbbbbb2"];
  const seen: string[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const real = globalThis.fetch;
  // The server's answers: full until a phone is removed, then a computer other than the QR code's, so pairing stops before the relay.
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    seen.push(`${init?.method} ${path}`);
    if (path === "/v1/auth/github/device") return json(200, { deviceCode: "dc" });
    if (path === "/v1/auth/github/token") return json(200, { status: "ok", accessToken: "acc" });
    if (path === "/v1/pairing/redeem") return seen.some((r) => r.startsWith("DELETE")) ? json(200, { device: { id: made }, token: "t", host: { id: "other" } }) : json(409, { code: "too_many_devices", message: "full" });
    if (path === "/v1/me/computers") return json(200, [{ id: host, name: "Office PC", phones: [{ id: picked, name: "Old iPhone" }] }]);
    return json(200, { ok: true });
  }) as typeof fetch;
  const k = b64(new Uint8Array(32).fill(7));
  const link = `https://app.gitnetix.app/#pair&api=${encodeURIComponent("http://pc.test")}&host=${host}&name=PC&code=CODE2345&key=${k}&psk=${k}`;
  try {
    expect(await invoke("relay_pair", { link, name: "Pixel" })).toMatchObject({ signIn: { deviceCode: "dc" } });
    expect(await invoke("relay_sign_in_poll", { deviceCode: "dc" })).toEqual({ status: "done" });
    expect(await invoke("relay_pair", { link, name: "Pixel" })).toEqual({ full: { name: "Office PC", phones: [{ id: picked, name: "Old iPhone" }] } });
    await expect(invoke("relay_pair", { link, name: "Pixel", remove: "../me" })).rejects.toMatchObject({ code: "invalid" });
    await expect(invoke("relay_pair", { link, name: "Pixel", remove: picked })).rejects.toMatchObject({ code: "invalid" });
    // The one picked goes before the same code is redeemed again; the wrong computer then leaves again.
    expect(seen.filter((r) => !r.includes("/auth/"))).toEqual(["POST /v1/pairing/redeem", "GET /v1/me/computers", `DELETE /v1/devices/${picked}`, "POST /v1/pairing/redeem", `DELETE /v1/devices/${made}`]);
  } finally {
    globalThis.fetch = real;
  }
});

test("a code that ran out while the phone signed in to GitHub keeps the sign-in, so a fresh code pairs right away", async () => {
  const host = "0123456789abcdef01234567";
  const seen: string[] = [];
  let mine = true;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const real = globalThis.fetch;
  // The server's answers: the first code ran out, the next one pairs as a computer other than the link's, so pairing stops before the relay.
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    seen.push(`${init?.method} ${path}`);
    if (path === "/v1/auth/github/device") return json(200, { deviceCode: "dc" });
    if (path === "/v1/auth/github/token") return json(200, { status: "ok", accessToken: "acc" });
    if (path === "/v1/pairing/redeem") return JSON.parse(String(init?.body)).code === "OLD2345" ? json(400, { code: "invalid_code", message: "expired" }) : json(200, { device: { id: "bbbbbbbbbbbbbbbbbbbbbbb2" }, token: "t", host: { id: "other" } });
    if (path === "/v1/me/computers") return json(200, mine ? [{ id: host, name: "Office PC" }] : []);
    return json(200, { ok: true });
  }) as typeof fetch;
  const k = b64(new Uint8Array(32).fill(7));
  const link = (code: string) => `https://app.gitnetix.app/#pair&api=${encodeURIComponent("http://expired.test")}&host=${host}&name=PC&code=${code}&key=${k}&psk=${k}`;
  try {
    expect(await invoke("relay_pair", { link: link("OLD2345"), name: "iPad" })).toMatchObject({ signIn: { deviceCode: "dc" } });
    expect(await invoke("relay_sign_in_poll", { deviceCode: "dc" })).toEqual({ status: "done" });
    await expect(invoke("relay_pair", { link: link("OLD2345"), name: "iPad" })).rejects.toMatchObject({ code: "invalid_code", message: expect.stringContaining("expired while you signed in") });
    // The fresh code goes straight to the server, no GitHub again.
    await expect(invoke("relay_pair", { link: link("NEW2345"), name: "iPad" })).rejects.toMatchObject({ code: "invalid" });
    expect(seen.filter((r) => r.endsWith("/device"))).toHaveLength(1);
    // Another account: the next code signs in again.
    mine = false;
    await expect(invoke("relay_pair", { link: link("OLD2345"), name: "iPad" })).rejects.toMatchObject({ code: "invalid_code", message: expect.stringContaining("another GitHub account") });
    expect(await invoke("relay_pair", { link: link("NEW2345"), name: "iPad" })).toMatchObject({ signIn: { deviceCode: "dc" } });
  } finally {
    globalThis.fetch = real;
  }
});
