import { expect, test } from "bun:test";

import { blockKeys, retyped, settled } from "./conflicts";

const a = { current: ["one"], incoming: ["two"] };
const b = { current: ["three"], incoming: [] };

test("conflicts holding the same lines are told apart, the others keep their key wherever they are", () => {
  const [first, other, second] = blockKeys([a, b, a]);
  expect(new Set([first, other, second]).size).toBe(3);
  expect(blockKeys([b])).toEqual([other]);
});

test("what is typed changes one conflict's text at a time, and is nothing once empty", () => {
  const [first, other] = blockKeys([a, b]);
  const both = retyped(retyped(undefined, first, "x"), other, "");
  expect(both).toEqual({ [first]: "x", [other]: "" });
  expect(retyped(both, first)).toEqual({ [other]: "" });
  expect(retyped(retyped(both, first), other)).toBeUndefined();
});

test("a conflict settled takes its own text away and leaves each of the others with its conflict", () => {
  const before = [a, a, b, a];
  const keys = blockKeys(before);
  const typed = { [keys[0]]: "first", [keys[1]]: "second", [keys[2]]: "other", [keys[3]]: "third" };
  for (let gone = 0; gone < before.length; gone++) {
    const left = blockKeys(before.filter((_, i) => i !== gone));
    const texts = Object.values(typed).filter((_, i) => i !== gone);
    expect(settled(typed, keys[gone])).toEqual(Object.fromEntries(left.map((k, i) => [k, texts[i]])));
  }
  // One with nothing typed in it counts too.
  expect(settled({ [keys[3]]: "third" }, keys[1])).toEqual({ [keys[1]]: "third" });
  expect(settled({ [keys[0]]: "first" }, keys[0])).toBeUndefined();
  expect(settled(undefined, keys[0])).toBeUndefined();
});
