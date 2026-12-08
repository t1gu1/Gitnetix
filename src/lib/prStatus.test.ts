// Checks which lines of a Full diff a host takes comments on: those its 3-line diff shows.
// Run: bun test src/lib/prStatus.test.ts
import { expect, test } from "bun:test";

import type { DiffLine } from "../api/types";
import { hostShows } from "./prStatus";

/** A file's lines as a Full diff: " " unchanged, "+" added, "-" removed, one character per line. */
const full = (kinds: string): DiffLine[] => [...kinds].map((k, i) => ({ kind: k as DiffLine["kind"], text: `line ${i}` }));

test("lines up to 3 away from a change are shown, the 4th is not", () => {
  const lines = full("    -+    ");
  expect(hostShows(lines, 1, 1)).toBe(true);
  expect(hostShows(lines, 0, 0)).toBe(false);
  expect(hostShows(lines, 8, 8)).toBe(true);
  expect(hostShows(lines, 9, 9)).toBe(false);
});

test("a range across the gap between two of the host's hunks is refused", () => {
  // 7 unchanged lines between the changes: the host draws two hunks, the middle line in neither.
  const lines = full("-       +");
  expect(hostShows(lines, 0, 3)).toBe(true);
  expect(hostShows(lines, 0, 8)).toBe(false);
  // 6 between: one hunk, every line shown.
  expect(hostShows(full("-      +"), 0, 7)).toBe(true);
});

test("a line past the end is refused", () => {
  expect(hostShows(full("+"), 0, 1)).toBe(false);
});
