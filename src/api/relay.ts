// The phone's end of the relay in a browser, at the phone address (app.gitnetix.app): what crates/relay/src/phone.rs
// does in the native app, answering the same commands (src-tauri/src/remote.rs) so the page treats both alike.
// Pairing signs in to the account once, swaps the computer's single-use code for this phone's own device token, and
// signs out. From then on each call reaches the computer through the relay, encrypted end to end (noise.ts). A phone
// pairs with each computer that way, with a device of its own for each, and calls reach the one it switched to.

import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";

import { t } from "../i18n";
import { toast } from "../lib/toast";
import { ACK, b64, BYE, Channel, DATA, Flow, frame, Handshake, HELLO1, HELLO2, HELLO3, hex, key, keys, type Link, Pace, parseLink, RESET, split, unb64, unhex } from "./noise";

/** This phone's device on the account, and the computer it reaches, with that computer's key from the QR code. The
 * same fields as the native app's relay.json, and `push`. */
interface Pairing {
  api: string;
  device: string;
  /** Opens the relay and nothing else. */
  token: string;
  host: string;
  name: string;
  key: string;
  psk: string;
  /** This phone's own Noise key. */
  secret: string;
  /** This computer sends this browser's notifications. Unset in a pairing from before phones kept several computers,
   * which had them on while the browser held a subscription. */
  push?: boolean;
}

interface RelayError {
  code: string;
  message: string;
  [k: string]: unknown;
}

/** This origin is the phone address alone, so no other page shares this storage. */
const STORE = "gitnetix.relayPairing";
/** How long the relay and the computer have for each step of a connection. */
const STEP = 15_000;
/** A text ping this often; a socket silent past `SILENT` counts as dead (a network that went away). */
const PING = 10_000;
const SILENT = 25_000;
/** How long the relay has to answer once the page is back on screen (`Client.wake`). */
const AWAKE = 3_000;

const error = (code: string, message: string): RelayError => ({ code, message });
const lost = () => error("unreachable", t("The connection to your computer was lost. Try again"));
const unpaired = () => error("not_paired", t("Your computer no longer knows this phone. Pair it again"));
/** Not "unreachable", so this phone doesn't connect back by itself and push the other device off, again and again. */
const replaced = () => error("replaced", t("Another device connected with this phone's pairing, so this one stepped back. Pair this phone again to use both"));
/** `offline`: the computer isn't on the relay, so nothing reached it. */
const offline = (name: string): RelayError => ({ ...error("unreachable", name ? t("{name} is offline. Open Gitnetix on it", { name }) : t("Your computer is offline. Open Gitnetix on it")), offline: true });

const listeners = new Set<(ev: unknown) => void>();

/** The computer's events, as its own window gets them. Returns the way to stop. */
export function onEvent(f: (ev: unknown) => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}

const emit = (ev: unknown) => listeners.forEach((f) => f(ev));

/** A route of the Gitnetix server, its refusals as the app's errors. */
async function call(method: string, api: string, path: string, token?: string, body?: unknown) {
  let res: Response;
  try {
    res = await fetch(`${api}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      // On a network that just went away, a request waits for minutes, and the connection behind it.
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw error("unreachable", t("Can't reach {api}. Check this phone's connection", { api }));
  }
  const v = await res.json().catch(() => null);
  if (res.ok) return v;
  const code = res.status === 401 ? "unauthorized" : res.status === 402 ? "upgrade" : (v?.code ?? "http");
  throw error(code, v?.message ?? t("The Gitnetix server refused the request"));
}

/** While pairing: the server the scanned code is for, and the account session there once signed in. Saved, since a
 * phone's browser may reload this page while GitHub is in front, and the sign-in must go on after it. */
const SIGNING = "gitnetix.relaySigning";
let signing: { api: string; access?: string } | null = (() => {
  try {
    return JSON.parse(localStorage.getItem(SIGNING) ?? "null");
  } catch {
    return null;
  }
})();
let client: Client | null = null;

// A phone's browser drops the socket of a page behind the lock screen or another app, often without a word: calls then
// waited up to 25 s on a dead one.
globalThis.document?.addEventListener("visibilitychange", () => document.visibilityState === "visible" && client?.wake());
globalThis.window?.addEventListener?.("online", () => client?.wake());

function setSigning(s: typeof signing) {
  signing = s;
  try {
    if (s) localStorage.setItem(SIGNING, JSON.stringify(s));
    else localStorage.removeItem(SIGNING);
  } catch {
    /* storage unavailable: the sign-in lasts while this page does */
  }
}

/** Every computer paired here, the one calls reach first. A page from before phones kept several saved one. */
function load(): Pairing[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(v) ? v : v ? [v] : [];
  } catch {
    return [];
  }
}

const save = (all: Pairing[]) => localStorage.setItem(STORE, JSON.stringify(all));
const computers = () => load().map(({ host, name }) => ({ host, name }));

/** The native app's commands (src-tauri/src/remote.rs), with the same arguments and answers. */
export async function invoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const text = (k: string) => String(args[k] ?? "");
  switch (cmd) {
    case "relay_pair":
      return pair(text("link"), text("name"), args.remove ? text("remove") : undefined);
    case "relay_sign_in_poll":
      return signInPoll(text("deviceCode"));
    case "relay_rpc": {
      const p = client ? null : load()[0];
      if (p) client = new Client(p);
      if (!client) throw error("not_paired", t("Not connected to a Gitnetix desktop"));
      // A message for an agent while the computer is away waits on the server for it, unless it carries files.
      if (text("method") === "agents.message" && !(args.params as { files?: unknown[] } | undefined)?.files?.length) {
        const away = await client.reach().then(
          () => false,
          (e: RelayError) => {
            if (e.offline) return true;
            throw e;
          },
        );
        if (away) return leave(client.p, "agents.message", args.params);
      }
      return client.call(text("method"), args.params ?? {});
    }
    case "relay_push_state":
      return pushState();
    case "relay_push":
      return setPush(args.on === true);
    case "relay_list":
      return computers();
    case "relay_switch": {
      const all = load();
      const i = all.findIndex((p) => p.host === text("host"));
      if (i < 0) throw error("not_paired", t("This phone isn't paired with that computer. Scan its QR code"));
      save([all[i], ...all.filter((_, j) => j !== i)]);
      client?.close();
      client = new Client(all[i]);
      return { name: all[i].name };
    }
    case "relay_forget":
      setSigning(null);
      save(load().slice(1));
      client?.close();
      client = null;
      return computers();
  }
  throw error("invalid", `Unknown command ${cmd}`);
}

async function signIn(api: string) {
  const v = await call("POST", api, "/v1/auth/github/device");
  setSigning({ api });
  return { signIn: v };
}

/** Asks the server whether the person entered the code on GitHub. Signs in without an install key, so the phone never
 * waits for approval among the account's installs. */
async function signInPoll(deviceCode: string) {
  if (!signing) throw error("invalid", t("Scan the pairing code first"));
  // Signed in before a reload: GitHub's code is used up, and the session is here.
  if (signing.access) return { status: "done" };
  const v = await call("POST", signing.api, "/v1/auth/github/token", undefined, { deviceCode });
  if (v?.status === "ok") {
    if (!v.accessToken) throw error("http", t("The Gitnetix server sent no session"));
    setSigning({ ...signing, access: v.accessToken });
    return { status: "done" };
  }
  return v?.status === "slow_down" ? { status: "slowDown", interval: v.interval } : { status: "pending" };
}

/** Pairs with the computer whose QR code is `link`: `{signIn}` first without an account session, then `{name}`. When
 * the computer has its 5 phones, `{full: {name, phones}}`: then again with `remove`, the phone picked to make room. */
async function pair(link: string, name: string, remove?: string) {
  const l = parseLink(link);
  if (!l) throw error("invalid", t("This pairing code is incomplete or not a Gitnetix one"));
  const access = signing?.api === l.api ? signing.access : undefined;
  if (!access) return signIn(l.api);
  const mine = keys();
  let v;
  try {
    // Room made for this phone: the one picked goes first, with this sign-in. Gone already is as good.
    if (remove && !unhex(remove)) throw error("invalid", t("Not a phone of this computer"));
    if (remove) await call("DELETE", l.api, `/v1/devices/${remove}`, access).catch((e: RelayError) => { if (e.code !== "not_found") throw e; });
    v = await call("POST", l.api, "/v1/pairing/redeem", access, { code: l.code, name, platform: "web", publicKey: b64(mine.public) });
  } catch (e) {
    // The session ran out after 15 minutes, so sign in again.
    if ((e as RelayError).code === "unauthorized") return signIn(l.api);
    if ((e as RelayError).code === "too_many_devices") return full(l, access);
    // The server doesn't say which. The account has this computer: its 2-minute code ran out while the phone signed in
    // to GitHub, so the sign-in stays and a fresh code pairs right away. Otherwise the next code signs in again.
    if ((e as RelayError).code === "invalid_code") {
      if (await owns(l, access)) throw error("invalid_code", t("This pairing code expired while you signed in. On your computer, copy or scan a new one. You're signed in now, so it pairs right away"));
      setSigning(null);
      throw error("invalid_code", t("This code expired, or your computer uses another GitHub account. Scan or paste the code again, and sign in with the account your computer uses"));
    }
    throw e;
  }
  const pairing: Pairing = { api: l.api, device: v.device.id, token: v.token, host: l.host, name: l.name, key: b64(l.key), psk: b64(l.psk), secret: b64(mine.secret), push: false };
  const fresh = new Client(pairing);
  // The server names the computer that made the code, and it must be the QR code's. Then connect now, so a refused
  // handshake shows on the pairing screen. A phone that couldn't pair leaves the account again.
  try {
    if (v.host?.id !== l.host) throw error("invalid", t("This code was made by another computer"));
    await fresh.call("app.info", {});
  } catch (e) {
    fresh.close();
    await call("DELETE", l.api, `/v1/devices/${pairing.device}`, access).catch(() => {});
    throw e;
  }
  await call("POST", l.api, "/v1/auth/logout", access).catch(() => {});
  setSigning(null);
  // In place of the same computer paired before: by its id, or by its key once it joined the relay anew.
  save([pairing, ...load().filter((o) => o.host !== pairing.host && o.key !== pairing.key)]);
  // The browser may clear a page's storage when space runs low: the pairing must stay until the person forgets it.
  void navigator.storage?.persist?.().catch(() => {});
  client?.close();
  client = fresh;
  return { name: pairing.name };
}

/** Whether `l`'s computer is on the account signed in with `access`. */
const owns = (l: Link, access: string) => call("GET", l.api, "/v1/me/computers", access).then((cs: unknown) => Array.isArray(cs) && cs.some((c: { id?: string }) => c.id === l.host), () => false);

/** The phones of `l`'s computer when it has as many as the server takes, for the person to pick the one to remove. The
 * code stays good meanwhile: the server checks before it uses it up. */
async function full(l: Link, access: string) {
  const pc = ((await call("GET", l.api, "/v1/me/computers", access)) as { id: string; name: string; phones?: unknown[] }[] | null)?.find((c) => c.id === l.host);
  if (!Array.isArray(pc?.phones)) throw error("too_many_devices", t("Your computer has as many phones as it can take. Remove one in its Settings, under Gitnetix account"));
  return { full: { name: pc.name || l.name, phones: pc.phones } };
}

/** A message for the computer while it is away, left on the server for it. A key made from the pairing secret, which
 * only this phone and the computer hold, encrypts it (the back-end README's "Messages for a computer that is away"). */
async function leave(p: Pairing, method: string, params: unknown) {
  const secret = hkdf(sha256, key(p.psk)!, undefined, utf8ToBytes("gitnetix inbox"), 32);
  const nonce = randomBytes(24);
  const sealed = xchacha20poly1305(secret, nonce).encrypt(utf8ToBytes(JSON.stringify({ id: hex(randomBytes(16)), at: Date.now(), method, params })));
  await call("POST", p.api, "/v1/relay/inbox", p.token, { data: b64(concatBytes(nonce, sealed)) });
  toast(p.name ? t("{name} is offline. Your message waits for it, encrypted, and reaches the agent when it is back", { name: p.name }) : t("Your computer is offline. Your message waits for it, encrypted, and reaches the agent when it is back"), "info", 8000);
  return { ok: true, queued: true };
}

/** Notifications on this phone: whether its browser takes them, and whether the computer in use sends them. `ask`: they
 * start on, and nobody turned them on or off for this computer yet, so the page turns them on at launch (`PushAsk`). */
async function pushState() {
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const sub = supported ? await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null;
  const push = load()[0]?.push;
  return { supported, on: !!sub && Notification.permission === "granted" && (push ?? true), ask: supported && push === undefined && Notification.permission !== "denied" };
}

/** Notifications from the computer in use on or off. On, the browser subscribes, its keys go to the computer over the
 * channel, and only the endpoint goes to the server, which can't read or make one without the keys (the back-end
 * README's "Notifications"). Every computer paired here sends with that one subscription. */
async function setPush(on: boolean) {
  const [p, ...others] = load();
  if (!p) throw error("not_paired", t("Not connected to a Gitnetix desktop"));
  client ??= new Client(p);
  const subscription = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (!on) {
    await call("DELETE", p.api, "/v1/relay/push", p.token).catch(() => {});
    await client.call("phones.setPush", {}).catch(() => {});
    save([{ ...p, push: false }, ...others]);
    if (!others.some((o) => o.push ?? true)) await (await subscription())?.unsubscribe();
    return pushState();
  }
  const me = await call("GET", p.api, "/v1/relay/me", p.token);
  if (!me?.push) throw error("push_off", t("This Gitnetix server sends no notifications"));
  if ((await Notification.requestPermission()) !== "granted") throw error("denied", t("Notifications are blocked for this page. Allow them in this site's settings in the browser"));
  const sw = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const key = unb64(me.push);
  // The subscription the other computers send with stays. One made with the server's previous key no longer works, so
  // it goes, and their notifications with it.
  const old = await sw.pushManager.getSubscription();
  const made = old?.options.applicationServerKey;
  const kept = made && hex(new Uint8Array(made)) === hex(key) ? old : null;
  if (old && !kept) await old.unsubscribe();
  const sub = kept ?? (await sw.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  const keys = sub.toJSON().keys ?? {};
  // The computer first: it must be on to take the keys, and the server holds nothing until it has them.
  await client.call("phones.setPush", { p256dh: keys.p256dh, auth: keys.auth });
  await call("PUT", p.api, "/v1/relay/push", p.token, { endpoint: sub.endpoint });
  save([{ ...p, push: true }, ...others.map((o) => (kept ? o : { ...o, push: false }))]);
  return pushState();
}

interface Pending {
  ok: (v: unknown) => void;
  no: (e: RelayError) => void;
}

/** The connection to the paired computer, made on the first call and again after a drop. */
class Client {
  private conn: Conn | null = null;
  private connecting: Promise<Conn> | null = null;
  private closed = false;
  /** Set once connected, so the next connection tells the page it may have missed changes meanwhile. */
  private was = false;
  private reviving = false;

  constructor(readonly p: Pairing) {}

  close() {
    this.closed = true;
    this.conn?.end(lost());
  }

  /** Connected, or why not: an `offline` error when the computer is away, before anything was sent to it. */
  reach() {
    return this.ready();
  }

  async call(method: string, params: unknown) {
    const c = await this.ready();
    return new Promise((ok, no) => {
      const id = c.next++;
      c.calls.set(id, { ok, no });
      c.send({ id, method, params });
    });
  }

  /** Back on screen or on a network: a connection lost meanwhile is made again now, not after `revive`'s wait. */
  async wake() {
    const c = this.conn;
    if (!c) return;
    if (!(await c.alive())) c.end(lost());
    if (this.reviving) await this.ready().catch(() => {});
  }

  private ready(): Promise<Conn> {
    if (this.closed) return Promise.reject(unpaired());
    if (this.conn && !this.conn.dead) return Promise.resolve(this.conn);
    this.connecting ??= connect(this)
      .then((c) => {
        // The pairing was forgotten while this connected, so the connection ends here.
        if (this.closed) {
          c.end(unpaired());
          throw unpaired();
        }
        this.conn = c;
        if (this.was) emit({ type: "missed" });
        this.was = true;
        return c;
      })
      .finally(() => (this.connecting = null));
    return this.connecting;
  }

  /** After a drop, connects again in the background so the computer's events come back, waiting longer each time it
   * stays offline. */
  revive() {
    if (this.reviving) return;
    this.reviving = true;
    void (async () => {
      for (let wait = 2; !this.closed; wait = Math.min(wait * 2, 60)) {
        await new Promise((r) => setTimeout(r, wait * 1000));
        try {
          await this.ready();
          break;
        } catch (e) {
          if ((e as RelayError).code !== "unreachable") break;
        }
      }
      this.reviving = false;
    })();
  }
}

/** One socket with its channel open. */
class Conn {
  calls = new Map<number, Pending>();
  next = 1;
  dead = false;
  private flow = new Flow();
  private pace = new Pace();
  private queue = Promise.resolve();
  private heard = Date.now();
  private timer: ReturnType<typeof setInterval>;

  constructor(
    private ws: WebSocket,
    private host: Uint8Array,
    private channel: Channel,
    private client: Client,
  ) {
    ws.onmessage = (e) => this.message(e.data);
    ws.onclose = (e) => this.end(e.code === 4003 ? unpaired() : e.code === 4000 ? replaced() : lost());
    this.timer = setInterval(() => {
      if (Date.now() - this.heard > SILENT) this.end(lost());
      else ws.send("ping");
    }, PING);
  }

  /** Whether the relay still answers on this socket. */
  async alive() {
    if (this.dead) return false;
    const asked = Date.now();
    this.ws.send("ping");
    while (this.heard <= asked && Date.now() - asked < AWAKE) await new Promise((r) => setTimeout(r, 100));
    return this.heard > asked;
  }

  /** Seals one message and queues its pieces, in order, each once the computer has room for it. */
  send(v: unknown) {
    for (const piece of this.channel.seal(new TextEncoder().encode(JSON.stringify(v)))) {
      const f = frame(this.host, DATA, piece);
      this.queue = this.queue.then(async () => {
        if (this.dead || !(await this.flow.room(piece.length))) return;
        await this.pace.wait(f.length);
        if (!this.dead) this.ws.send(f);
      });
    }
  }

  message(data: unknown) {
    this.heard = Date.now();
    if (typeof data === "string") {
      if (gone(data, this.host)) this.end(offline(this.client.p.name));
      return;
    }
    const f = split(new Uint8Array(data as ArrayBuffer));
    if (!f || hex(f.from) !== hex(this.host)) return;
    if (f.kind === DATA) {
      let msg: Uint8Array | null;
      try {
        msg = this.channel.open(f.data);
      } catch {
        return this.end(error("relay", t("The encrypted channel failed. Try again")));
      }
      if (msg) this.deliver(msg);
      // Straight out, not behind the queue, since the computer may be waiting for it to send more.
      const ack = this.flow.opened(f.data.length);
      if (ack) this.ws.send(frame(this.host, ACK, ack));
    } else if (f.kind === ACK) this.flow.ackedBy(f.data);
    else if (f.kind === BYE) this.end(unpaired());
    else if (f.kind === RESET) this.end(lost());
  }

  private deliver(msg: Uint8Array) {
    let v;
    try {
      v = JSON.parse(new TextDecoder().decode(msg));
    } catch {
      return;
    }
    if (typeof v.id === "number") {
      const p = this.calls.get(v.id);
      this.calls.delete(v.id);
      if (v.error) p?.no(v.error);
      else p?.ok(v.result);
    } else if (v.event) emit(v.event);
  }

  /** Every call still waiting gets `why`. */
  end(why: RelayError) {
    if (this.dead) return;
    this.dead = true;
    clearInterval(this.timer);
    this.flow.end();
    this.ws.onclose = this.ws.onmessage = null;
    this.ws.close();
    for (const p of this.calls.values()) p.no(why);
    this.calls.clear();
    if (why.code === "unreachable") this.client.revive();
  }
}

/** A notice that the computer left the relay. */
function gone(text: string, host: Uint8Array) {
  try {
    const v = JSON.parse(text);
    return (v.type === "offline" || v.code === "peer_offline") && v.peer === hex(host);
  } catch {
    return false;
  }
}

/** The socket, the handshake, and the computer's welcome. */
async function connect(client: Client): Promise<Conn> {
  const p = client.p;
  const [host, secret, psk, pinned] = [unhex(p.host), key(p.secret), key(p.psk), key(p.key)];
  if (!host || !secret || !psk || !pinned) throw unpaired();
  const ws = new WebSocket(`${p.api.replace(/^http/, "ws")}/v1/relay`, ["gitnetix", p.token]);
  ws.binaryType = "arraybuffer";
  const inbox: unknown[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  ws.onmessage = (e) => {
    inbox.push(e.data);
    wake?.();
  };
  ws.onclose = () => {
    closed = true;
    wake?.();
  };
  /** The next message, or why none comes within a step. */
  const next = async (why: () => RelayError) => {
    const until = Date.now() + STEP;
    while (!inbox.length) {
      if (closed) throw lost();
      if (Date.now() > until) throw why();
      await new Promise<void>((r) => {
        wake = r;
        setTimeout(r, until - Date.now() + 1);
      });
    }
    return inbox.shift()!;
  };
  try {
    const opened = await new Promise<boolean>((r) => {
      ws.onopen = () => r(true);
      ws.onerror = () => r(false);
      setTimeout(() => r(false), STEP);
    });
    if (!opened) {
      // A browser can't read why the relay refused the socket, so the server says it here.
      const why = await call("GET", p.api, "/v1/relay/me", p.token).then(() => null, (e: RelayError) => e);
      if (why?.code === "unauthorized") throw error("not_paired", t("This phone was removed from your account. Pair it again"));
      if (why?.code === "upgrade") throw error("upgrade", t("Reaching your computer from anywhere needs the Pro plan"));
      throw error("unreachable", t("Can't reach the Gitnetix relay. Check this phone's connection"));
    }
    const relayed = () => error("unreachable", t("Can't reach the Gitnetix relay. Check this phone's connection"));
    let ready: { type?: string; peers?: { id: string }[] } = {};
    while (ready.type !== "ready") {
      const m = await next(relayed);
      if (typeof m === "string") ready = JSON.parse(m);
    }
    if (!ready.peers?.some((d) => d.id === p.host)) throw offline(p.name);
    const quiet = () => error("unreachable", t("Your computer didn't answer"));
    /** The computer's next handshake step of kind `want`, or why none comes. */
    const fromHost = async (want: number) => {
      for (;;) {
        const m = await next(quiet);
        if (typeof m === "string") {
          if (gone(m, host)) throw offline(p.name);
          continue;
        }
        const f = split(new Uint8Array(m as ArrayBuffer));
        if (!f || hex(f.from) !== p.host) continue;
        if (f.kind === want) return f.data;
        if (f.kind === BYE) throw unpaired();
        if (f.kind === RESET) throw lost();
      }
    };
    const hs = new Handshake(true, keys(secret), psk);
    ws.send(frame(host, HELLO1, hs.write()));
    hs.read(await fromHost(HELLO2));
    // The computer must hold the key its QR code showed, or the relay put itself in the middle.
    if (hex(hs.remote!) !== hex(pinned)) throw error("not_paired", t("{name} answered with another key than its QR code showed. Pair it again", { name: p.name }));
    ws.send(frame(host, HELLO3, hs.write()));
    const channel = new Channel(hs);
    if (!channel.open(await fromHost(DATA))) throw lost();
    const conn = new Conn(ws, host, channel, client);
    // What came in after the welcome, before the connection took over the socket.
    for (const m of inbox) conn.message(m);
    return conn;
  } catch (e) {
    ws.onclose = ws.onmessage = null;
    ws.close();
    throw (e as RelayError).code ? e : error("relay", t("The encrypted channel failed: {error}", { error: String(e) }));
  }
}
