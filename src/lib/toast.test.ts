// Which toasts stay on screen when one more comes, or when what they are about moves on.
// Run: bun test src/lib/toast.test.ts
import { expect, test } from "bun:test";

import type { Toast } from "./toast";

// Its module reads the page's address as it loads (transport.ts).
const had = Object.getOwnPropertyDescriptor(globalThis, "location");
Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("http://localhost/") });
const { forget, makeRoom, progress, shown, toast } = await import("./toast");
if (had) Object.defineProperty(globalThis, "location", had);
else delete (globalThis as { location?: unknown }).location;

const list = (...texts: string[]): Toast[] => texts.map((x, id) => ({ id, text: x.slice(1), kind: x[0] === "!" ? "error" : x[0] === "." ? "busy" : "ok" }));
const texts = (l: Toast[]) => l.map((t) => t.text);

test("an error that comes again replaces itself", () => {
  expect(texts(makeRoom(list("!a", "!b", " c"), "a"))).toEqual(["b", "c"]);
  // Work under way, or done, may say the same words.
  expect(texts(makeRoom(list(".a", " a", "!a"), "a"))).toEqual(["a", "a"]);
});

test("four errors at most: the oldest goes, never what is not an error", () => {
  expect(texts(makeRoom(list(".x", "!a", "!b", " y", "!c", "!d"), "e"))).toEqual(["x", "b", "y", "c", "d"]);
  expect(texts(makeRoom(list("!a", "!b", "!c", "!d"), "c"))).toEqual(["a", "b", "d"]);
  expect(texts(makeRoom([], "a"))).toEqual([]);
});

const staying = () => texts(shown().filter((t) => !t.leaving));

test("what was said of an operation goes once it moves on, never the work under way", () => {
  toast("stopped", "info", Infinity, { of: "op" });
  toast("a is resolved", "ok", Infinity, { of: "op" });
  toast("failed", "error", Infinity, { of: "op" });
  toast("elsewhere", "error", Infinity, { of: "other" });
  const run = progress("op");
  forget("op");
  expect(staying()).toEqual(["elsewhere", "op"]);
  run.end();
  expect(staying()).toEqual(["elsewhere"]);
});

test("the same work again: its error goes, what it did stays, with its Undo", () => {
  progress("deleting").end("deleted", "ok", { label: "Undo", run: () => {} });
  progress("deleting").end("refused", "error");
  expect(staying()).toEqual(["elsewhere", "deleted", "refused"]);
  progress("deleting");
  expect(staying()).toEqual(["elsewhere", "deleted", "deleting"]);
});
