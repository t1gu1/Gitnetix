// Checks noise.ts against the cacophony test vector `snow` (the computer's side) ships, then the pieces and the link.
// Run: bun test src/api/noise.test.ts
import { expect, test } from "bun:test";

import { Channel, Handshake, keys, parseLink } from "./noise";

const VECTOR = {"init_prologue": "4a6f686e2047616c74", "init_psks": ["54686973206973206d7920417573747269616e20706572737065637469766521"], "init_static": "e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1", "init_ephemeral": "893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a", "resp_static": "4a3acbfdb163dec651dfa3194dece676d437029c62a408b4c5ea9114246e4893", "resp_ephemeral": "bbdb4cdbd309f1a1f2e1456967fe288cadd6f712d65dc7b7793d5e63da6b375b", "handshake_hash": "fc0819f08aebc23de9a783653d8d7d6395b7d243d9deec12f5d6fe2f4c206673", "messages": [{"payload": "4c756477696720766f6e204d69736573", "ciphertext": "ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944325ea71699951ece20f284b6ad9604a029eb335bf84564c308b6ade90ae45078"}, {"payload": "4d757272617920526f746862617264", "ciphertext": "95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f1448088432645535233ffe1432564d66a85227b677ced6fc2730ae0998ff49aa1dc56b8186e31b16e416f5d9c03c71f6c34fd37ec013105020070a8b00c000ce7ed56629c119795f96463274bc05519d5c24dc1"}, {"payload": "462e20412e20486179656b", "ciphertext": "adf16c5375ec4172576783fd59f2bfa5c7a320d0a13b759592e1a2ddf5524cce59ccbb92ff5d321fced3bdb2840596df562c0e68aad41b090abd285f6d300130072e06964a6ba494e58d47"}, {"payload": "4361726c204d656e676572", "ciphertext": "dcdc045c8e9ec36c8ea4078552e5849f87cb9bdfbd2a4eee3baaf6"}, {"payload": "4a65616e2d426170746973746520536179", "ciphertext": "4d11ed1f242e199dbcbc9773495834a95e8a6109e2b555aeb50780e69b152821e4"}, {"payload": "457567656e2042f6686d20766f6e2042617765726b", "ciphertext": "4d1e6873ffcc88490be6914928590f63253c2db434f1f206f083f89ca559a3e60a8dcc4f12"}]};

const bytes = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

test("the handshake and transport match the Noise_XXpsk3_25519_ChaChaPoly_BLAKE2s test vector", () => {
  const v = VECTOR;
  const psk = bytes(v.init_psks[0]);
  const i = new Handshake(true, keys(bytes(v.init_static)), psk, bytes(v.init_ephemeral), bytes(v.init_prologue));
  const r = new Handshake(false, keys(bytes(v.resp_static)), psk, bytes(v.resp_ephemeral), bytes(v.init_prologue));
  v.messages.slice(0, 3).forEach((m, n) => {
    const [from, to] = n % 2 === 0 ? [i, r] : [r, i];
    const sent = from.write(bytes(m.payload));
    expect(hexOf(sent)).toBe(m.ciphertext);
    expect(hexOf(to.read(sent))).toBe(m.payload);
  });
  expect(i.done && r.done).toBe(true);
  expect(hexOf(i.h)).toBe(v.handshake_hash);
  expect(hexOf(i.remote!)).toBe(hexOf(keys(bytes(v.resp_static)).public));
  const [iSend, iRecv] = i.split();
  const [rSend, rRecv] = r.split();
  v.messages.slice(3).forEach((m, n) => {
    const [send, recv] = n % 2 === 0 ? [rSend, iRecv] : [iSend, rRecv];
    const sealed = send.seal(new Uint8Array(0), bytes(m.payload));
    expect(hexOf(sealed)).toBe(m.ciphertext);
    expect(hexOf(recv.open(new Uint8Array(0), sealed))).toBe(m.payload);
  });
});

function pair(phonePsk: Uint8Array, computerPsk: Uint8Array) {
  const i = new Handshake(true, keys(), phonePsk);
  const r = new Handshake(false, keys(), computerPsk);
  r.read(i.write());
  i.read(r.write());
  r.read(i.write());
  return [new Channel(i), new Channel(r)];
}

test("a message of any size crosses in pieces of at most 64 KB, and a lost piece breaks the channel", () => {
  const psk = crypto.getRandomValues(new Uint8Array(32));
  const [phone, computer] = pair(psk, psk);
  const CHUNK = 65535 - 16 - 1;
  for (const size of [0, 10, CHUNK, CHUNK + 1, 3 * CHUNK + 7]) {
    const msg = Uint8Array.from({ length: size }, (_, n) => n % 251);
    const pieces = phone.seal(msg);
    expect(pieces.length).toBe(Math.max(1, Math.ceil(size / CHUNK)));
    expect(pieces.every((p) => p.length <= 65535)).toBe(true);
    const got = pieces.map((p) => computer.open(p));
    expect(got.slice(0, -1).every((g) => g === null)).toBe(true);
    expect(hexOf(got.at(-1)!)).toBe(hexOf(msg));
  }
  phone.seal(new TextEncoder().encode("dropped"));
  expect(() => computer.open(phone.seal(new TextEncoder().encode("next"))[0])).toThrow();
  expect(() => pair(crypto.getRandomValues(new Uint8Array(32)), psk)).toThrow();
});

test("the link reads what the computer writes", () => {
  const k = "A".repeat(43);
  const link = `gitnetix://pair#api=https%3A%2F%2Fapi.gitnetix.app&host=0123456789abcdef01234567&name=Guy%27s+PC+%26+co&code=ABCD2345&key=${k}&psk=${k}`;
  expect(parseLink(link)).toMatchObject({ api: "https://api.gitnetix.app", host: "0123456789abcdef01234567", name: "Guy's PC & co", code: "ABCD2345" });
  expect(parseLink(link.replace("gitnetix://pair#", "https://app.gitnetix.app/#pair&"))).toEqual(parseLink(link));
  expect(parseLink(link.replace("host=0123", "host=zz23"))).toBeNull();
  expect(parseLink(link.replace("api=https", "api=file"))).toBeNull();
  expect(parseLink("https://192.168.1.2:7421/#token=abc")).toBeNull();
});
