// Which calls wait for a project's language, and the one question they share.
// Run: bun test src/lib/projectLanguage.test.ts
import { expect, test } from "bun:test";

import { askLanguage, asked, writes } from "./projectLanguage";

test("only the calls that have AI write in the project's language wait for it", () => {
  expect(writes("workspace.commitMessage", {})).toBe("commit");
  expect(writes("workspace.commit", { message: "" })).toBe("commit");
  expect(writes("workspace.commit", { message: "fix: typed by hand" })).toBeNull();
  expect(writes("branches.merge", { squash: true, squashAi: true })).toBe("commit");
  expect(writes("branches.merge", { squash: true })).toBeNull();
  expect(writes("prs.generate", {})).toBe("pr");
  expect(writes("prs.create", { branch: "feat/x" })).toBe("pr");
  expect(writes("prs.create", { title: "Typed by hand" })).toBeNull();
  expect(writes("tickets.draft", { request: "Export as CSV" })).toBe("ticket");
  expect(writes("tickets.study", { language: "fr" })).toBeNull();
  // An existing ticket is rewritten in its own language.
  expect(writes("tickets.draft", { title: "Exporter en CSV", description: "" })).toBeNull();
  expect(writes("notes.generate", {})).toBe("release");
  expect(writes("notes.generate", { language: "template" })).toBeNull();
  expect(writes("projects.list", {})).toBeNull();
});

test("a project's texts share one question, another project's waits its turn", async () => {
  const answers = [askLanguage("a", "fr"), askLanguage("a", "fr"), askLanguage("b", null)];
  expect(asked()).toMatchObject({ projectId: "a", suggested: "fr" });
  asked()!.end(true);
  expect(asked()).toMatchObject({ projectId: "b", suggested: null });
  asked()!.end(false);
  expect(asked()).toBeUndefined();
  expect(await Promise.all(answers)).toEqual([true, true, false]);
  // Closed, it is asked again for the next text.
  const again = askLanguage("b", null);
  expect(asked()?.projectId).toBe("b");
  asked()!.end(true);
  expect(await again).toBe(true);
});
