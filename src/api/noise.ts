// The browser's side of crates/relay/src/lib.rs: Noise_XXpsk3_25519_ChaChaPoly_BLAKE2s, the 64 KB pieces a message
// crosses the relay in, the frames, flow control and pacing. The computer runs `snow`; noise.test.ts checks this
// against the published test vectors.

import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { blake2s } from "@noble/hashes/blake2.js";
import { hmac } from "@noble/hashes/hmac.js";
import { concatBytes } from "@noble/hashes/utils.js";

const PATTERN = "Noise_XXpsk3_25519_ChaChaPoly_BLAKE2s";
const TAG = 16;
/** Noise's limit on one message; a piece of ours carries a byte saying whether more follow. */
const MAX = 65535;
const CHUNK = MAX - TAG - 1;
/** A message being put back together stops at the companion API's own body limit. */
const LARGEST = 48 << 20;

export interface Keys {
  secret: Uint8Array;
  public: Uint8Array;
}

export const keys = (secret: Uint8Array = x25519.utils.randomSecretKey()): Keys => ({ secret, public: x25519.getPublicKey(secret) });

class Cipher {
  n = 0;
  constructor(readonly k: Uint8Array) {}

  private nonce() {
    const out = new Uint8Array(12);
    new DataView(out.buffer).setBigUint64(4, BigInt(this.n++), true);
    return out;
  }

  seal(ad: Uint8Array, plain: Uint8Array) {
    return chacha20poly1305(this.k, this.nonce(), ad).encrypt(plain);
  }

  open(ad: Uint8Array, sealed: Uint8Array) {
    return chacha20poly1305(this.k, this.nonce(), ad).decrypt(sealed);
  }
}

const hkdf = (ck: Uint8Array, ikm: Uint8Array, n: 2 | 3) => {
  const t = hmac(blake2s, ck, ikm);
  const out = [hmac(blake2s, t, Uint8Array.of(1))];
  for (let i = 1; i < n; i++) out.push(hmac(blake2s, t, concatBytes(out[i - 1], Uint8Array.of(i + 1))));
  return out;
};

const EMPTY = new Uint8Array(0);
const MESSAGES = [["e"], ["e", "ee", "s", "es"], ["s", "se", "psk"]];

/** One side of the handshake. The phone starts it; `e` and `prologue` are for the test vectors. */
export class Handshake {
  h: Uint8Array;
  private ck: Uint8Array;
  private c?: Cipher;
  private e?: Keys;
  private re?: Uint8Array;
  remote?: Uint8Array;
  private step = 0;

  constructor(
    private initiator: boolean,
    private s: Keys,
    private psk: Uint8Array,
    private fixedE?: Uint8Array,
    prologue = EMPTY,
  ) {
    this.h = blake2s(new TextEncoder().encode(PATTERN));
    this.ck = this.h;
    this.mixHash(prologue);
  }

  get done() {
    return this.step === MESSAGES.length;
  }

  private mixHash(data: Uint8Array) {
    this.h = blake2s(concatBytes(this.h, data));
  }

  private mixKey(ikm: Uint8Array) {
    const [ck, k] = hkdf(this.ck, ikm, 2);
    this.ck = ck;
    this.c = new Cipher(k);
  }

  private encryptAndHash(plain: Uint8Array) {
    const out = this.c ? this.c.seal(this.h, plain) : plain;
    this.mixHash(out);
    return out;
  }

  private decryptAndHash(sealed: Uint8Array) {
    const out = this.c ? this.c.open(this.h, sealed) : sealed;
    this.mixHash(sealed);
    return out;
  }

  private dh(token: string) {
    const [mine, theirs] = token === "ee" ? [this.e, this.re] : (token === "es") === this.initiator ? [this.e, this.remote] : [this.s, this.re];
    this.mixKey(x25519.getSharedSecret(mine!.secret, theirs!));
  }

  private token(t: string, writing: boolean, out: Uint8Array[], msg: { at: number; bytes: Uint8Array }) {
    if (t === "e") {
      let pub: Uint8Array;
      if (writing) {
        this.e = keys(this.fixedE);
        pub = this.e.public;
        out.push(pub);
      } else {
        pub = this.re = msg.bytes.slice(msg.at, (msg.at += 32));
      }
      this.mixHash(pub);
      // PSK handshakes mix each ephemeral key into the key as well.
      this.mixKey(pub);
    } else if (t === "s") {
      if (writing) out.push(this.encryptAndHash(this.s.public));
      else {
        const len = 32 + (this.c ? TAG : 0);
        this.remote = this.decryptAndHash(msg.bytes.slice(msg.at, (msg.at += len)));
      }
    } else if (t === "psk") {
      const [ck, th, k] = hkdf(this.ck, this.psk, 3);
      this.ck = ck;
      this.mixHash(th);
      this.c = new Cipher(k);
    } else this.dh(t);
  }

  /** The next handshake message this side sends. */
  write(payload = EMPTY) {
    const out: Uint8Array[] = [];
    for (const t of MESSAGES[this.step++]) this.token(t, true, out, { at: 0, bytes: EMPTY });
    out.push(this.encryptAndHash(payload));
    return concatBytes(...out);
  }

  /** Takes in the other side's handshake message, and returns its payload. Throws when it doesn't verify. */
  read(bytes: Uint8Array) {
    const msg = { at: 0, bytes };
    for (const t of MESSAGES[this.step++]) this.token(t, false, [], msg);
    return this.decryptAndHash(bytes.slice(msg.at));
  }

  /** The two transport ciphers, once the handshake is done: this side's sending one first. */
  split(): [Cipher, Cipher] {
    const [a, b] = hkdf(this.ck, EMPTY, 2).map((k) => new Cipher(k));
    return this.initiator ? [a, b] : [b, a];
  }
}

/** One end of an open channel. A message of any size goes as Noise messages of at most 64 KB, in order. */
export class Channel {
  private send: Cipher;
  private recv: Cipher;
  private inbox: Uint8Array[] = [];
  private size = 0;

  constructor(hs: Handshake) {
    [this.send, this.recv] = hs.split();
  }

  seal(msg: Uint8Array) {
    const pieces: Uint8Array[] = [];
    for (let at = 0; at < msg.length || pieces.length === 0; at += CHUNK) {
      const piece = msg.subarray(at, at + CHUNK);
      pieces.push(this.send.seal(EMPTY, concatBytes(Uint8Array.of(at + CHUNK >= msg.length ? 1 : 0), piece)));
    }
    return pieces;
  }

  /** One Noise message from the other end; the whole message once its last piece came. Throws when one was lost. */
  open(sealed: Uint8Array) {
    const plain = this.recv.open(EMPTY, sealed);
    if (!plain.length) throw new Error("An empty piece of a message");
    this.size += plain.length - 1;
    if (this.size > LARGEST) throw new Error("A message over 48 MB");
    this.inbox.push(plain.subarray(1));
    if (plain[0] !== 1) return null;
    const whole = concatBytes(...this.inbox);
    this.inbox = [];
    this.size = 0;
    return whole;
  }
}

/** Frame kinds after the 12-byte device id: the handshake (the phone starts), a piece, the computer turning the phone
 * away (`RESET`: start again, `BYE`: not paired here), and how much of the other side's pieces came in. */
export const HELLO1 = 1, HELLO2 = 2, HELLO3 = 3, DATA = 4, RESET = 5, BYE = 6, ACK = 7;

export const frame = (to: Uint8Array, kind: number, data: Uint8Array) => concatBytes(to, Uint8Array.of(kind), data);

export const split = (f: Uint8Array) => (f.length < 13 ? null : { from: f.subarray(0, 12), kind: f[12], data: f.subarray(13) });

export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export const unhex = (s: string) => (/^[0-9a-f]{24}$/.test(s) ? Uint8Array.from(s.match(/../g)!, (x) => parseInt(x, 16)) : null);

export const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Bytes written by `b64`. */
export const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** A 32-byte key written by `b64`. */
export function key(s: string) {
  try {
    const b = unb64(s);
    return b.length === 32 ? b : null;
  } catch {
    return null;
  }
}

/** The pairing QR code (gitnetix-relay's `Link`): the computer's server, the computer there, its single-use code, its
 * Noise key, and the secret that keeps the relay out of the handshake. */
export interface Link {
  api: string;
  host: string;
  name: string;
  code: string;
  key: Uint8Array;
  psk: Uint8Array;
}

export const LINK = "gitnetix://pair#";

/** The QR code: the phone page's address with the link after `#pair&` (Link in crates/relay), or the older `LINK` form. */
export function parseLink(s: string): Link | null {
  const t = s.trim();
  const at = t.indexOf("#pair&");
  if (!t.startsWith(LINK) && at < 0) return null;
  const q = new URLSearchParams(t.startsWith(LINK) ? t.slice(LINK.length) : t.slice(at + "#pair&".length));
  const [api, host, code] = [q.get("api") ?? "", q.get("host") ?? "", q.get("code") ?? ""];
  const [k, psk] = [key(q.get("key") ?? ""), key(q.get("psk") ?? "")];
  if (!/^https?:\/\//.test(api) || !unhex(host) || !code || !k || !psk) return null;
  return { api, host, name: q.get("name") ?? "", code, key: k, psk };
}

/** The most bytes of pieces sent and not acknowledged yet: the relay closes a socket whose reader falls 8 MB behind. */
const WINDOW = 2 << 20;
/** A receiver acknowledges each time this much more came in. */
const ACK_EVERY = 256 << 10;

/** Flow control with the computer, the way `Flow` counts it there. */
export class Flow {
  private sent = 0;
  private acked = 0;
  private got = 0;
  private said = 0;
  private ended = false;
  private waiting: (() => void)[] = [];

  /** Waits until a piece of `n` bytes fits in the window, and counts it; false once the channel ended. */
  async room(n: number) {
    for (;;) {
      if (this.ended) return false;
      if (this.sent <= this.acked || this.sent + n - this.acked <= WINDOW) {
        this.sent += n;
        return true;
      }
      await new Promise<void>((r) => this.waiting.push(r));
    }
  }

  /** Takes the computer's `ACK`: the bytes of pieces it opened so far. */
  ackedBy(data: Uint8Array) {
    if (data.length !== 8) return;
    this.acked = Math.max(this.acked, Number(new DataView(data.buffer, data.byteOffset, 8).getBigUint64(0)));
    this.wake();
  }

  /** Counts a piece of `n` bytes opened, and returns the `ACK` to send back when one is due. */
  opened(n: number) {
    this.got += n;
    if (this.got - this.said < ACK_EVERY) return null;
    this.said = this.got;
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, BigInt(this.got));
    return out;
  }

  end() {
    this.ended = true;
    this.wake();
  }

  private wake() {
    for (const w of this.waiting.splice(0)) w();
  }
}

/** Keeps the sender under the relay's limit for each device (4 MiB a second, 16 MiB of burst), with room to spare. */
export class Pace {
  private static RATE = 3 * 1024 * 1024;
  private static BURST = 4 * 1024 * 1024;
  private budget = Pace.BURST;
  private at = performance.now();

  async wait(n: number) {
    const now = performance.now();
    this.budget = Math.min(Pace.BURST, this.budget + ((now - this.at) / 1000) * Pace.RATE);
    this.at = now;
    if (this.budget < n) {
      await new Promise((r) => setTimeout(r, ((n - this.budget) / Pace.RATE) * 1000));
      this.budget = n;
      this.at = performance.now();
    }
    this.budget -= n;
  }
}
