import { describe, expect, test } from "bun:test";

import type { BranchView, PrSummary } from "../api/types";
import { isDiverged, rankOf, sayStatus, ticketNext } from "./ticketStatus";

describe("rankOf", () => {
  // The engine's priority_rank reads the same names (tickets/mod.rs): a list sorted by it must not show other marks.
  test.each([
    ["Highest", 0], ["Blocker", 0], ["Urgent", 0], ["Très élevée", 0], ["Dringend", 0], ["Sehr hoch", 0], ["Crítica", 0], ["Más alta", 0], ["最高", 0], ["緊急", 0], ["紧急", 0],
    ["High", 1], ["Major", 1], ["Haute", 1], ["Hoch", 1], ["Alta", 1], ["高", 1],
    ["Medium", 2], ["Moyenne", 2], ["Mittel", 2], ["中", 2], ["Whatever", 2],
    ["Low", 3], ["Minor", 3], ["Basse", 3], ["Niedrig", 3], ["Baja", 3], ["低", 3],
    ["Lowest", 4], ["Trivial", 4], ["Très basse", 4], ["Niedrigste", 4], ["Muy baja", 4], ["最低", 4],
    ["", 5], ["  ", 5], ["None", 5], ["No priority", 5],
  ])("%p is %i", (name, rank) => expect(rankOf(name)).toBe(rank));

  test("reads P0 to P4 anywhere in a name, but not in a word", () => {
    expect([rankOf("P0"), rankOf("priority: p1"), rankOf("P3 - Later"), rankOf("P9")]).toEqual([0, 1, 3, 4]);
    expect(rankOf("mp3 export")).toBe(2);
  });
});

test("a tracker's own status names stay as it wrote them", () => {
  // Without a translation loaded, the engine's own words read as they are too: only the lookup is told apart.
  expect(sayStatus("jira", "Open")).toBe("Open");
  expect(sayStatus("asana", "Relecture")).toBe("Relecture");
  expect(sayStatus("github", "Completed")).toBe("Completed");
  expect(sayStatus("trello", "")).toBe("");
});

describe("ticketNext", () => {
  const view = (v: Partial<BranchView> = {}) => ({ name: "feat/a", parent: "main", ahead: 2, upstream: "origin/feat/a", upstreamAhead: 0, upstreamBehind: 0, merged: false, ...v }) as BranchView;
  const pr = (state: PrSummary["state"]) => ({ number: 7, state }) as PrSummary;
  const at = (x: Partial<Parameters<typeof ticketNext>[0]>) => ticketNext({ done: false, shipped: false, read: true, ...x });

  test("goes along the line: a branch, its commits, its pull request, then nothing", () => {
    expect(at({})).toBe("start");
    expect(at({ branch: "feat/a", view: view({ ahead: 0 }) })).toBe("branch");
    expect(at({ branch: "feat/a", view: view() })).toBe("open");
    expect(at({ branch: "feat/a", view: view(), pr: pr("draft") })).toBe("pr");
    expect(at({ branch: "feat/a", view: view(), pr: pr("merged") })).toBeUndefined();
  });

  test("never opens a second pull request, nor one it can't tell is missing", () => {
    expect(at({ branch: "feat/a", view: view(), read: false })).toBe("branch");
    // The branch is in another project: nothing is known of its commits.
    expect(at({ branch: "feat/a" })).toBe("branch");
    // Closed without merging: its work can go in a new one.
    expect(at({ branch: "feat/a", view: view(), pr: pr("closed") })).toBe("open");
  });

  test("a branch its origin would refuse, or with no parent, is gone to first", () => {
    const diverged = view({ upstreamAhead: 1, upstreamBehind: 3 });
    expect(isDiverged(diverged)).toBe(true);
    expect(isDiverged(view({ upstream: null, upstreamAhead: 1, upstreamBehind: 3 }))).toBe(false);
    expect(at({ branch: "feat/a", view: diverged })).toBe("branch");
    expect(at({ branch: "feat/a", view: view({ parent: null }) })).toBe("branch");
  });

  test("a done ticket asks for nothing more, unless work is left to merge", () => {
    expect(at({ done: true })).toBeUndefined();
    expect(at({ done: true, branch: "feat/a", view: view({ ahead: 0 }) })).toBeUndefined();
    expect(at({ done: true, branch: "feat/a", view: view({ merged: true }) })).toBeUndefined();
    expect(at({ done: true, branch: "feat/a", view: view() })).toBe("open");
    expect(at({ done: true, branch: "feat/a", view: view(), pr: pr("open") })).toBe("pr");
  });

  test("merged without a pull request, or shipped, it is over", () => {
    expect(at({ branch: "feat/a", view: view({ merged: true }) })).toBeUndefined();
    expect(at({ shipped: true })).toBeUndefined();
    expect(at({ shipped: true, branch: "feat/a", view: view() })).toBeUndefined();
  });
});
