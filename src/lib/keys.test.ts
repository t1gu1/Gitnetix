// Which keys each shortcut has, once some are changed.
// Run: bun test src/lib/keys.test.ts
import { expect, test } from "bun:test";

// keys.ts brings in modules that read the page and its window when they load; gone after, for the other tests.
const page = { matchMedia: () => ({ matches: false }), window: globalThis };
const had = Object.fromEntries(Object.keys(page).map((k) => [k, (globalThis as Record<string, unknown>)[k]]));
Object.assign(globalThis, page, { location: new URL("http://localhost/") });
const { DEFAULTS, keysIn, keyTip, SHORTCUTS } = await import("./keys");
Object.assign(globalThis, had);

test("the defaults never clash", () => {
  expect(new Set(Object.values(DEFAULTS)).size).toBe(SHORTCUTS.length);
  expect(keysIn(undefined)).toEqual(DEFAULTS);
});

test("keys changed are the ones used", () => {
  expect(keysIn({ "gnx.keys.find": "Ctrl+KeyG" })).toEqual({ ...DEFAULTS, find: "Ctrl+KeyG" });
});

test("a new shortcut's default already given to another stays with it", () => {
  // Dictation set to Ctrl+K before the search came with it.
  const keys = keysIn({ "gnx.dictation.keys": DEFAULTS.search });
  expect(keys.dictation).toBe(DEFAULTS.search);
  expect(keys.search).toBe("");
  // Both changed since: each its own.
  expect(keysIn({ "gnx.dictation.keys": DEFAULTS.search, "gnx.keys.search": "Ctrl+KeyP" })).toMatchObject({ dictation: DEFAULTS.search, search: "Ctrl+KeyP" });
});

test("a tip leaves out the brackets of a shortcut without keys, in any language", () => {
  expect(keyTip("Settings (⌘,)")).toBe("Settings (⌘,)");
  expect(keyTip("Settings ()")).toBe("Settings");
  expect(keyTip("設定（）。Gitnetix 1.0 が利用できます")).toBe("設定。Gitnetix 1.0 が利用できます");
});
