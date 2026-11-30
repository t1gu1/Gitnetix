// Checks the words a branch's box and card show about the others working on it.
// Run: bun test src/lib/team.test.ts
import { expect, test } from "bun:test";

import type { BranchView, TeamMate } from "../api/types";
import { teamLine } from "./team";

const min = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const branch = (more: Partial<BranchView> = {}) => ({ name: "feat/x", role: "branch", local: false, remote: true, author: "Jules Laurent", email: "jules@acme.com", date: min(30), ...more }) as BranchView;
const mate = (login: string, more: Partial<TeamMate> = {}): TeamMate => ({ branch: "feat/x", userId: login, login, name: null, avatarUrl: null, agent: null, commitAt: null, ...more });

test("teammates whose agent works on the branch come first, by first name", () => {
  const one = teamLine(branch(), [mate("riya", { name: "Riya Kapoor", agent: "Claude Code CLI · Opus", commitAt: min(1) })], "me@acme.com");
  expect(one).toMatchObject({ text: "Riya is working on this now", working: true, name: "Riya Kapoor" });
  expect(one?.tip).toBe("Riya Kapoor (@riya): Claude Code CLI · Opus is working on feat/x now\nWhat you push to it now may clash with their work.");
  expect(teamLine(branch(), [mate("riya", { name: "Riya Kapoor", agent: "a" }), mate("sam", { agent: "b" })], "")?.text).toBe("Riya and sam are working on this now");
  expect(teamLine(branch(), [mate("a", { agent: "x" }), mate("b", { agent: "x" }), mate("c", { agent: "x" })], "")?.text).toBe("a and 2 others are working on this now");
  expect(teamLine(branch(), [mate("riya", { branch: "feat/other", agent: "x" })], "")?.text).toBe("Jules committed 30m ago");
});

test("else the latest commit: a teammate's, pushed or not, or the tip of a branch only on origin", () => {
  expect(teamLine(branch(), [mate("riya", { name: "Riya Kapoor", commitAt: min(10) })], "")?.text).toBe("Riya committed 10m ago");
  expect(teamLine(branch(), [mate("riya", { commitAt: min(90) })], "")).toMatchObject({ text: "Jules committed 30m ago", email: "jules@acme.com", working: false });
  expect(teamLine(branch({ email: "Me@Acme.com" }), [], "me@acme.com")?.text).toBe("you committed 30m ago");
  // A local branch, or a release, says nothing of its own tip: the box shows its date already.
  expect(teamLine(branch({ local: true }), [], "")).toBeUndefined();
  expect(teamLine(branch({ role: "release" }), undefined, "")).toBeUndefined();
  expect(teamLine(branch({ local: true }), [mate("sam", { commitAt: min(60 * 24 * 40) })], "")?.text).toMatch(/^sam committed on \d/);
});
