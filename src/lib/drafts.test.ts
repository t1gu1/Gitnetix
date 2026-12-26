// What a box being written in keeps when what was sent, or asked of AI, comes back later.
// Run: bun test src/lib/drafts.test.ts
import { expect, test } from "bun:test";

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
