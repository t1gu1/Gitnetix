// What the search finds, in which order, and what it shows as matched.
// Run: bun test src/lib/search.test.ts
import { expect, test } from "bun:test";

import { fold, pieces, rank, search, wordsOf } from "./search";

const found = (names: string[], query: string) => search(names.map((n) => ({ raw: n, name: fold(n) })), wordsOf(query)).map((x) => x.raw);
const shown = (s: string, query: string) => pieces(s, wordsOf(query)).map((p) => (p.hit ? `[${p.text}]` : p.text)).join("");

test("case and accents don't count, in the query or in the name", () => {
  expect(found(["Paramètres", "Tickets"], "parametres")).toEqual(["Paramètres"]);
  expect(found(["Parametres"], "PARAMÈTRES")).toEqual(["Parametres"]);
  expect(found(["feat/Größe"], "grosse")).toEqual([]);
  expect(found(["feat/Größe"], "größe")).toEqual(["feat/Größe"]);
  // A file name written the way macOS does, its accent apart.
  expect(found(["re\u0301sume\u0301.md"], "résumé")).toEqual(["re\u0301sume\u0301.md"]);
});

test("a folded text is as long as the text, whatever the script", () => {
  for (const s of ["Été", "re\u0301sume\u0301", "한국어", "が か", "İstanbul", "ﬁn", "👩‍💻 dev", "\ud83d", "\u0301"]) expect(fold(s).length).toBe(s.normalize().length);
  // Korean syllables only match themselves, not those that start alike.
  expect(found(["한국어", "하늘"], "한")).toEqual(["한국어"]);
});

test("every word has to be there, in any order", () => {
  expect(found(["feat/gift-cards", "feat/cards", "fix/gift"], "cards gift")).toEqual(["feat/gift-cards"]);
  expect(found(["feat/gift-cards"], "gift  basket")).toEqual([]);
  expect(found(["b", "a"], "   ")).toEqual(["b", "a"]);
});

test("the whole name first, then its start, a word's start, inside a word, and what else finds it", () => {
  const items = [
    { raw: "elsewhere", name: "elsewhere", rest: "gift@shop.dev" },
    { raw: "regift", name: "regift" },
    { raw: "feat/gift", name: "feat/gift" },
    { raw: "gift-cards", name: "gift-cards" },
    { raw: "gift", name: "gift" },
  ];
  expect(search(items, ["gift"]).map((x) => x.raw)).toEqual(["gift", "gift-cards", "feat/gift", "regift", "elsewhere"]);
  // Inside a word first, but a word of its own further on.
  expect(rank(["gift"], "regift/gift")).toBe(rank(["gift"], "feat/gift"));
  // As good as each other: the order given.
  expect(found(["fix/gift", "feat/gift"], "gift")).toEqual(["fix/gift", "feat/gift"]);
});

test("a path typed with its slashes, and characters that mean something in a pattern", () => {
  const items = ["src/lib/gift.ts", "src/gift.ts"].map((p) => ({ raw: p, name: fold(p.slice(p.lastIndexOf("/") + 1)), rest: fold(p) }));
  expect(search(items, wordsOf("lib/gift")).map((x) => x.raw)).toEqual(["src/lib/gift.ts"]);
  expect(found(["a+b(c)[d].ts", "abcd.ts"], "+b(c)[")).toEqual(["a+b(c)[d].ts"]);
  expect(found(["abc", "a.c"], "a.c")).toEqual(["a.c"]);
});

test("shows what matched, on the text as written", () => {
  expect(shown("feat/gift-cards", "gift")).toBe("feat/[gift]-cards");
  expect(shown("Paramètres", "metre")).toBe("Para[mètre]s");
  expect(shown("banana", "ana")).toBe("b[anana]");
  expect(shown("gift gift", "gift")).toBe("[gift] [gift]");
  expect(shown("👩‍💻 Été", "ete")).toBe("👩‍💻 [Été]");
  expect(shown("feat/gift", "")).toBe("feat/gift");
  expect(pieces("", ["a"])).toEqual([]);
});
