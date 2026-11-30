// Checks what the ticket update's Changes view marks as added and removed.
// Run: bun test src/lib/lineDiff.test.ts
import { expect, test } from "bun:test";

import { lineDiff } from "./lineDiff";

test("added lines by their index, a replaced one's old text on the line that took its place", () => {
  const d = lineDiff("# Ticket\n\n- a\n- b\n\nEnd", "# Ticket\n\n- a\n- c\n- d\n\nEnd");
  expect([...d.added]).toEqual([3, 4]);
  expect(d.removed).toEqual([{ at: 3, text: "- b" }]);
});

test("removed blank lines get no mark, and text removed at the end sits past the last line", () => {
  const d = lineDiff("a\n\nb\nc", "a\nb");
  expect([...d.added]).toEqual([]);
  expect(d.removed).toEqual([{ at: 2, text: "c" }]);
});

test("the same text has no change, and an empty one is all new", () => {
  expect(lineDiff("a\nb", "a\r\nb")).toEqual({ added: new Set(), removed: [] });
  expect([...lineDiff("", "a\nb").added]).toEqual([0, 1]);
});
