import { expect, test } from "bun:test";

import { resumeAt, setupSteps } from "./setup";

test("the setup only asks what it doesn't know", () => {
  expect(setupSteps(false, true)).toEqual(["language", "theme", "agent", "project"]);
  expect(setupSteps(false, false)).toEqual(["language", "theme", "agent", "identity", "project"]);
  expect(setupSteps(true, false)).toEqual(["theme", "agent", "project"]);
});

test("a setup left midway opens where it was left", () => {
  expect(resumeAt(0, false, false)).toBe("language");
  expect(resumeAt(0, true, false)).toBe("theme");
  expect(resumeAt("agent", false, false)).toBe("agent");
  expect(resumeAt("project", false, true)).toBe("project");
  expect(resumeAt("identity", false, true)).toBe("identity");
  expect(resumeAt("gone", false, true)).toBe("language");
});

test("a setup left in an older version goes on at the same place", () => {
  expect(resumeAt(1, false, false)).toBe("theme");
  // Its profile, Git provider, tickets and extras steps.
  for (const n of [3, 4, 5, 6]) expect(resumeAt(n, false, true)).toBe("project");
  expect(resumeAt(1, true, false)).toBe("agent");
  expect(resumeAt(4, true, true)).toBe("project");
});

test("the agent step is never jumped over without an answer", () => {
  expect(resumeAt("project", false, false)).toBe("agent");
  expect(resumeAt(6, false, false)).toBe("agent");
});
