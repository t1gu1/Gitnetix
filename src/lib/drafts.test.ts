// What a box being written in keeps when what was sent, or asked of AI, comes back later.
// Run: bun test src/lib/drafts.test.ts
import { expect, setSystemTime, test } from "bun:test";

import { draftBox, draftOf } from "./drafts";

let n = 0;
/** A new box with `text` typed in, and what it holds now. */
function typed(text: string) {
  const key = `test ${n++}`;
  const box = draftBox<{ vote: string }>(key);
  box.setText(text);
  return { box, now: () => draftOf(key)! };
}

test("sending takes out what was sent, with what goes with it", () => {
  const { box, now } = typed(" Looks good ");
  box.setForm({ vote: "approve" });
  box.setFiles(["a.png"]);
  box.sent("Looks good", 1);
  expect(now()).toMatchObject({ text: "", files: [], form: undefined });
});

test("what is typed or attached while it is being sent stays", () => {
  const { box, now } = typed("Looks good");
  box.setForm({ vote: "approve" });
  box.setText("Looks good, but");
  box.sent("Looks good");
  expect(now()).toMatchObject({ text: "Looks good, but", form: { vote: "approve" } });
  box.setFiles(["a.png", "b.png"]);
  box.sent("Looks good, but", 1);
  expect(now()).toMatchObject({ text: "", files: ["a.png", "b.png"] });
});

test("what AI wrote goes in, unless the box moved on meanwhile", () => {
  const { box, now } = typed("");
  box.later()("AI's reply");
  expect(now().text).toBe("AI's reply");
  // Typed in.
  const late = box.later();
  box.setText("Mine");
  late("AI's reply");
  expect(now().text).toBe("Mine");
  // Cancelled, even with nothing in it.
  box.setText("");
  const none = box.later();
  box.setText("");
  none("AI's reply");
  expect(now().text).toBe("");
  // A vote picked, or files attached, leave the text alone.
  const vote = box.later();
  box.setForm({ vote: "changes" });
  vote("AI's review");
  expect(now()).toMatchObject({ text: "AI's review", form: { vote: "changes" } });
});

test("undo brings back what a past message replaced, and redo the message", () => {
  const { box, now } = typed("");
  box.setText("Half a message\nand its end");
  box.setText("fix the tests");
  expect(box.undo()).toBe("Half a message\nand its end".length);
  expect(now().text).toBe("Half a message\nand its end");
  box.undo(true);
  expect(now().text).toBe("fix the tests");
  expect(box.undo(true)).toBeUndefined();
  // Typed after an undo: nothing forward any more.
  box.undo();
  box.setText("Something else");
  expect(box.undo(true)).toBeUndefined();
  expect(now().text).toBe("Something else");
});

test("undo brings back what was sent", () => {
  const { box, now } = typed("Looks good");
  box.sent("Looks good");
  box.undo();
  expect(now().text).toBe("Looks good");
});

test("letters typed in a row are one step, apart from a pause or erasing", () => {
  const { box, now } = typed("");
  let at = Date.now();
  const type = (texts: string[], ms = 100) => texts.forEach((x) => (setSystemTime((at += ms)), box.setText(x)));
  type(["a", "ab", "abc"]);
  type(["abcd"], 900);
  type(["abc", "ab", "a", ""]);
  setSystemTime();
  const back = [1, 2, 3].map(() => (box.undo(), now().text));
  expect(back).toEqual(["abcd", "abc", ""]);
  expect(box.undo(true)).toBe(3);
});

test("the caret goes where the text changed", () => {
  const { box } = typed("fix the test");
  box.setText("fix all the test");
  expect(box.undo()).toBe("fix ".length);
  expect(box.undo(true)).toBe("fix all ".length);
});

test("each box has its own undo", () => {
  const a = typed("On one branch");
  const b = typed("On another");
  b.box.undo();
  expect(b.box.undo()).toBeUndefined();
  expect(a.now().text).toBe("On one branch");
});
