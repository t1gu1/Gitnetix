import { describe, expect, test } from "bun:test";

import { nextPick, type Pick } from "./pick";

/** The list `ids` under filters `key`, of a page holding `all`. */
const list = (key: string, ids: string[], all = ids) => ({ key, first: ids[0], listed: (id: string) => ids.includes(id), there: (id: string) => all.includes(id) });
const at = (id: string | undefined, picked: boolean, key = "mine"): Pick => ({ key, id, picked });

describe("nextPick", () => {
  test("shows the first row until one is picked", () => {
    expect(nextPick(at(undefined, false), list("mine", ["3", "2"]))).toEqual(at("3", false));
    expect(nextPick(at(undefined, false), list("mine", []))).toEqual(at(undefined, false));
  });

  test("a refresh putting another row first doesn't swap the one being read", () => {
    expect(nextPick(at("3", false), list("mine", ["4", "3"]))).toEqual(at("3", false));
    // Merged from its page: out of the list, still in what the page holds.
    expect(nextPick(at("3", false), list("mine", ["2"], ["3", "2"]))).toEqual(at("3", false));
    // Gone for good: the first one again.
    expect(nextPick(at("3", false), list("mine", ["2"]))).toEqual(at("2", false));
  });

  test("a picked row stays, listed or not, until the filters change", () => {
    expect(nextPick(at("9", true), list("mine", ["3"]))).toEqual(at("9", true));
    expect(nextPick(at("3", true), list("all", ["5", "3"]))).toEqual(at("3", true, "all"));
    expect(nextPick(at("3", true), list("review", ["5"], ["3", "5"]))).toEqual(at("5", false, "review"));
    // Nothing left to show.
    expect(nextPick(at("3", true), list("review", [], ["3"]))).toEqual(at(undefined, false, "review"));
  });

  test("settles: the same list gives back the same object", () => {
    for (const [was, now] of [
      [at("3", true), list("all", ["5"])],
      [at(undefined, false), list("mine", ["3"])],
      [at("3", false), list("mine", [])],
    ] as const) {
      const once = nextPick(was, now);
      expect(nextPick(once, now)).toBe(once);
    }
  });
});
