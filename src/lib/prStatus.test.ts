// Checks where a pull request stands (its step, group and words), which one is a branch's, and which lines of a Full diff
// a host takes comments on: those its 3-line diff shows.
// Run: bun test src/lib/prStatus.test.ts
import { expect, test } from "bun:test";

import type { DiffLine, PrDetail, PrHint, PrSummary, PrThread } from "../api/types";
import { hostShows, keepHints, mergeNext, openPrOf, prGroup, prOfBranch, prStep, prTone, prWords, rereadIn } from "./prStatus";

const pr = (more: Partial<PrSummary> = {}) => ({ number: 1, title: "T", state: "open", head: "feat/x", base: "main", fork: false, mine: true, ...more }) as PrSummary;
const listed = (hint: PrHint, more: Partial<PrSummary> = {}) => pr({ hint, ...more });
const CLEAR: PrHint = { checks: "pass", review: "approve", conflict: false, unresolved: false, blocked: null };
const talk = (resolved: boolean, resolvable = true) => ({ resolved, resolvable }) as PrThread;
const check = (status: PrDetail["checks"][number]["status"]) => ({ name: status, status });
/** An approved one with a passed check, and what `more` changes. */
const read = (more: Partial<PrDetail> = {}) => ({ ...pr(), conflict: false, mergeable: true, checks: [check("pass")], reviewers: [{ login: "ana", vote: "approve" }], threads: [], ...more }) as PrDetail;

test("the list alone says what a pull request waits for, what its author must fix first", () => {
  const worst: PrHint = { checks: "fail", review: "changes", conflict: true, unresolved: true };
  expect(prStep(listed(worst))).toBe("conflict");
  expect(prStep(listed({ ...worst, conflict: false }))).toBe("checks");
  expect(prStep(listed({ ...worst, conflict: false, checks: "run" }))).toBe("changes");
  expect(prStep(listed({ ...CLEAR, unresolved: true, checks: "run" }))).toBe("threads");
  expect(prStep(listed({ ...CLEAR, checks: "run" }))).toBe("running");
  expect(prStep(listed({ ...CLEAR, review: "none" }))).toBe("review");
  expect(prStep(listed(CLEAR))).toBe("ready");
  expect(prStep(listed({ ...CLEAR, checks: "none" }))).toBe("ready");
});

test("a host that leaves something out is not taken for one that says it is fine", () => {
  // Azure DevOps' list has no checks and no conversations, Gitea's no votes either, and some say nothing.
  expect(prStep(listed({ review: "approve", conflict: false }))).toBe("approved");
  // Its conflicts are still being worked out.
  expect(prStep(listed({ ...CLEAR, conflict: undefined }))).toBe("approved");
  expect(prStep(listed({ conflict: false }))).toBe("open");
  expect(prStep(pr())).toBe("open");
  expect(prStep(pr({ hint: null }))).toBe("open");
  expect(prTone(listed({ review: "approve", conflict: false }))).toBe("pending");
});

test("one the host said nothing of this time keeps what it said last, once", () => {
  const at = (more: Partial<PrSummary>) => pr({ updatedAt: "2026-12-01", ...more });
  const said = [at({ hint: CLEAR })];
  const [kept] = keepHints(said, [at({})]);
  expect(prStep(kept)).toBe("ready");
  // Still nothing: the list says what it knows.
  expect(keepHints([kept], [at({})])[0].hint).toBeUndefined();
  // Told again, it is taken as told, and can be kept again.
  const [told] = keepHints([kept], [at({ hint: { ...CLEAR, conflict: true } })]);
  expect(prStep(told)).toBe("conflict");
  expect(prStep(keepHints([told], [at({})])[0])).toBe("conflict");
  // It changed since, or the list starts here.
  expect(keepHints(said, [at({ updatedAt: "2026-12-02" })])[0].hint).toBeUndefined();
  expect(keepHints(said, [at({ state: "merged" })])[0].hint).toBeUndefined();
  expect(keepHints(undefined, [at({})])[0].hint).toBeUndefined();
});

test("details win over the list, which may be older", () => {
  expect(prStep(listed({ ...CLEAR, conflict: true }), read())).toBe("ready");
  expect(prStep(listed(CLEAR), read({ checks: [check("pass"), check("fail"), check("run")] }))).toBe("checks");
  expect(prStep(pr(), read({ checks: [check("wait")] }))).toBe("running");
  expect(prStep(pr(), read({ checks: [] }))).toBe("ready");
  expect(prStep(pr(), read({ reviewers: [{ login: "ana", vote: "approve" }, { login: "bo", vote: "changes" }] }))).toBe("changes");
  expect(prStep(pr(), read({ reviewers: [{ login: "ana", vote: "comment" }] }))).toBe("review");
  // Only conversations that can be resolved hold it back.
  expect(prStep(pr(), read({ threads: [talk(true), talk(false, false)] }))).toBe("ready");
  expect(prStep(pr(), read({ threads: [talk(true), talk(false)] }))).toBe("threads");
});

test("checks that could not be read don't make it ready", () => {
  expect(prStep(pr(), read({ checks: [], checksUnread: true }))).toBe("approved");
  expect(prStep(pr(), read({ checksUnread: true }))).toBe("approved");
  expect(prStep(pr(), read({ checks: [check("fail")], checksUnread: true }))).toBe("checks");
});

test("one whose host still works out its conflicts is not ready yet", () => {
  expect(prStep(pr(), read({ mergeable: null }))).toBe("approved");
  expect(prStep(pr(), read({ mergeable: null, conflict: true }))).toBe("conflict");
  expect(prStep(pr(), read({ mergeable: null, reviewers: [] }))).toBe("review");
});

test("the list alone says when its host holds one back", () => {
  const held = (blocked: PrHint["blocked"]) => prStep(listed({ ...CLEAR, blocked }));
  expect((["behind", "rules", "checks", "threads", "review"] as const).map(held)).toEqual(["behind", "rules", "running", "threads", "review"]);
  // GitLab says it even when nothing else of its list could be read.
  expect(prStep(listed({ blocked: "review" }))).toBe("review");
});

test("one its host holds back is never ready", () => {
  const held = (blocked: PrDetail["blocked"]) => prStep(pr(), read({ blocked }));
  expect(held("behind")).toBe("behind");
  expect(held("rules")).toBe("rules");
  expect(held("checks")).toBe("running");
  expect(held("threads")).toBe("threads");
  // Approved once, and its host wants two.
  expect(held("review")).toBe("review");
  expect(held(null)).toBe("ready");
  expect(prTone(pr(), read({ blocked: "rules" }))).toBe("pending");
});

test("a draft stays a draft until what would stop it anyway", () => {
  const draft = pr({ state: "draft" });
  expect(prStep(draft, read({ state: "draft" }))).toBe("draft");
  expect(prStep({ ...draft, hint: { conflict: true } })).toBe("conflict");
  // With the drafts in the list whatever its checks say: nobody is waiting for it.
  expect(prGroup(draft, "conflict")).toBe("draft");
  expect(prTone(draft)).toBe("draft");
});

test("a merged or closed one waits for nothing, whatever its last checks said", () => {
  expect(prStep(pr({ state: "merged" }), read({ state: "merged", conflict: true, checks: [check("fail")] }))).toBe("merged");
  expect(prStep(listed({ conflict: true }, { state: "closed" }))).toBe("closed");
  expect([prGroup(pr({ state: "merged" }), "merged"), prGroup(pr({ state: "closed" }), "closed")]).toEqual(["merged", "closed"]);
});

test("groups split what the author fixes from what others owe it", () => {
  const group = (step: Parameters<typeof prGroup>[1]) => prGroup(pr(), step);
  expect(["conflict", "checks", "changes", "threads"].map((s) => group(s as "checks"))).toEqual(["work", "work", "work", "work"]);
  expect(["running", "behind", "rules", "review", "approved", "open"].map((s) => group(s as "review"))).toEqual(["wait", "wait", "wait", "wait", "wait", "wait"]);
  expect(group("ready")).toBe("ready");
});

test("merging comes next once approved, or when nobody was asked and nothing requires it", () => {
  const next = (more: Partial<PrDetail>) => {
    const d = read(more);
    return mergeNext(d, prStep(d, d));
  };
  expect(next({})).toBe(true);
  expect(next({ reviewers: [] })).toBe(true);
  expect(next({ reviewers: [], blocked: "review" })).toBe(false);
  expect(next({ reviewers: [{ login: "ana", vote: "pending" }] })).toBe(false);
  expect(next({ checks: [check("run")] })).toBe(false);
});

test("one on screen is read again sooner while its host is at work on it", () => {
  expect(rereadIn(read({ mergeable: null }))).toBe(15_000);
  expect(rereadIn(read({ mergeable: true, checks: [check("pass"), check("wait")] }))).toBe(30_000);
  expect(rereadIn(read({ mergeable: true }))).toBe(120_000);
  // Some hosts never say whether a closed one could merge.
  expect(rereadIn(read({ state: "merged", mergeable: null }))).toBe(false);
  expect(rereadIn(undefined)).toBe(false);
});

test("words count what they can", () => {
  const failing = read({ checks: [check("fail"), check("fail"), check("pass")] });
  expect(prWords(pr(), "checks", failing)).toBe("2 checks failing");
  expect(prWords(pr(), "checks")).toBe("Checks failing");
  expect(prWords(pr(), "running", read({ checks: [check("run"), check("wait")] }))).toBe("Checks running");
  // Nothing runs: they wait for a machine, for someone to let them, or for the first one to be sent.
  expect(prWords(pr(), "running", read({ checks: [check("pass"), check("wait")] }))).toBe("Checks waiting");
  expect(prWords(listed({ checks: "run" }), "running")).toBe("Checks running");
  expect(prWords(listed({ checks: "none", blocked: "checks" }), "running")).toBe("Checks waiting");
  expect(prWords(pr({ base: "release/2.4.0" }), "behind")).toBe("Behind release/2.4.0");
  expect(prWords(pr(), "review", read({ reviewers: [] }))).toBe("No review asked for");
  expect(prWords(pr(), "review", read({ reviewers: [], blocked: "review" }))).toBe("Not approved yet");
});

test("a branch's pull request is the open one, the user's own when it comes from a fork", () => {
  const items = [pr({ number: 9, fork: true, mine: false }), pr({ number: 8, state: "merged" }), pr({ number: 7, state: "draft" }), pr({ number: 6, state: "closed" })];
  expect(openPrOf(items, "feat/x")?.number).toBe(7);
  expect(prOfBranch(items, "feat/x")?.number).toBe(7);
  // None open: the latest, never one of somebody else's fork.
  expect(openPrOf(items.slice(0, 2), "feat/x")).toBeUndefined();
  expect(prOfBranch(items.slice(0, 2), "feat/x")?.number).toBe(8);
  expect(openPrOf([pr({ number: 5, fork: true })], "feat/x")?.number).toBe(5);
  expect(prOfBranch(items, null)).toBeUndefined();
  expect(prOfBranch(undefined, "feat/x")).toBeUndefined();
});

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
