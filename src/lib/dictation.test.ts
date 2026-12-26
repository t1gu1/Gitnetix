// Which boxes have a mic: the large text boxes, all of them and nothing else.
// Run: bun test src/lib/dictation.test.ts
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const src = join(import.meta.dir, "..");
/** How many `<tag` each file of the app holds, those with none left out. */
const uses = (tag: string) =>
  Object.fromEntries(
    readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".tsx"))
      .map((f) => [f.replaceAll("\\", "/"), readFileSync(join(src, f), "utf8").match(new RegExp(`<${tag}\\s`, "g"))?.length ?? 0] as const)
      .filter(([, n]) => n),
  );

test("every large text box has a mic, and a one-line box has none", () => {
  const boxes = { "components/WriteBox.tsx": 2, "components/AgentLog.tsx": 2 };
  // Any other large text box is a TextArea or a WriteBox, which bring their mic. The conflict editor has none: it holds code.
  expect(uses("textarea")).toEqual({ ...boxes, "screens/Conflicts.tsx": 1 });
  expect(uses("Mic")).toEqual(boxes);
});
