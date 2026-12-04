// The Usage stats screen's errors: grouped by message, sorted, found, and each figure against the period before.
// Run: bun test src/lib/usageStats.test.ts
import { describe, expect, test } from "bun:test";
import { change, type ErrorGroup, findGroups, type ServerStats, sortGroups, withGroups } from "./usageStats";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const local = (at: string) => new Date(at).toLocaleDateString("en-CA");

describe("withGroups", () => {
  test("an older server's latest errors are grouped by message, most frequent first", () => {
    const push = "git.push failed after 900ms: rejected …";
    const at = (h: number) => new Date(Date.UTC(2026, 11, 4, h)).toISOString();
    const old: ServerStats = {
      days: [at(0), at(23)].map((d) => ({ day: local(d), users: 2, newUsers: 0, opens: 3 })).filter((d, i, a) => a.findIndex((x) => x.day === d.day) === i),
      totals: { allTime: 2, today: 2, week: 2, window: 2, newUsers: 0, returning: 2 },
      os: [],
      views: [],
      actions: [],
      recent: [],
      // Newest first, as the server sends them.
      errors: [
        { id: A, os: "linux", at: at(12), view: "workspace", error: push },
        { id: B, os: "macos", at: at(11), view: "tickets", error: null },
        { id: B, os: "macos", at: at(10), view: "workspace / Push", error: push },
      ],
    };
    const s = withGroups(old);
    expect(s.errorGroups.map((g) => [g.error, g.events, g.users])).toEqual([
      [push, 2, 2],
      [null, 1, 1],
    ]);
    expect(s.errorGroups[0]).toMatchObject({ first: at(10), last: at(12), firstEver: "", versions: [] });
    expect(s.errorGroups[0].os).toEqual([{ name: "linux", n: 1 }, { name: "macos", n: 1 }]);
    expect(s.errorGroups[0].days.reduce((a, n) => a + n, 0)).toBe(2);
    expect(s.days.reduce((a, d) => a + d.errors, 0)).toBe(3);
    expect(s.totals).toMatchObject({ errors: 3, opens: s.days.length * 3 });
    expect(s.errorTotals).toEqual({ kinds: 2, users: 2, new: 0 });
    expect(s.errorViews.map((v) => v.name).sort()).toEqual(["tickets", "workspace", "workspace / Push"]);
    // A server with groups is left as it is.
    expect(withGroups(s as ServerStats)).toBe(s);
  });
});

const group = (error: string, events: number, users: number, last: string, views: string[] = []): ErrorGroup => ({
  error,
  events,
  users,
  first: last,
  last,
  firstEver: last,
  os: [],
  views: views.map((name) => ({ name, n: 1 })),
  versions: [],
  days: [],
  latest: [],
});

describe("sortGroups and findGroups", () => {
  const gs = [group("a", 2, 2, "2026-12-01"), group("b", 5, 1, "2026-11-01", ["tickets / New ticket"]), group("c", 2, 1, "2026-12-03")];
  test("sorts by count, installs or latest, ties to the most frequent then the latest", () => {
    expect(sortGroups(gs, "events").map((g) => g.error)).toEqual(["b", "c", "a"]);
    expect(sortGroups(gs, "users").map((g) => g.error)).toEqual(["a", "b", "c"]);
    expect(sortGroups(gs, "last").map((g) => g.error)).toEqual(["c", "a", "b"]);
  });
  test("finds a message or a screen, any case", () => {
    expect(findGroups(gs, " NEW Ticket ").map((g) => g.error)).toEqual(["b"]);
    expect(findGroups(gs, "c").map((g) => g.error)).toEqual(["b", "c"]);
    expect(findGroups(gs, "")).toBe(gs);
  });
});

describe("change", () => {
  test("says how a figure moved since the period before, and whether that is good", () => {
    expect(change(15, 12, 30)).toEqual({ sub: "+25\u00a0% vs previous 30\u00a0d", good: true });
    expect(change(6, 12, 7)).toEqual({ sub: "−50\u00a0% vs previous 7\u00a0d", good: false });
    expect(change(3, 0, 365, false)).toEqual({ sub: "+3 vs none the previous year", good: false });
    expect(change(4, 4, 30)).toEqual({ sub: "Same as the previous 30\u00a0d" });
  });
});
