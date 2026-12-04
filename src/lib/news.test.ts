// What the pull request and ticket tabs tell as news (red dots and system notification).
// Run: bun test src/lib/news.test.ts
import { expect, test } from "bun:test";

import type { PrSummary, Ticket } from "../api/types";
import { NONE as none, NOTIFY, opened, parseSeen, step, stringifySeen } from "./news";

const pr = (number: number, more: Partial<PrSummary> = {}) => ({ number, title: `PR ${number}`, state: "open", mine: false, ...more }) as PrSummary;
const ticket = (key: string) => ({ key, title: `Ticket ${key}` }) as Ticket;
const f = "true/true";

test("first read is taken in without news", () => {
  const { seen, news } = step(none, { prs: [pr(4), pr(7)], ready: [pr(2, { mine: true })], tickets: [ticket("A-1")], filter: f });
  expect(news).toEqual([]);
  expect(seen).toEqual({ pr: 7, ready: [2], tickets: ["A-1"], filter: f, unread: { prs: [], tickets: [] } });
});

test("a new pull request by someone else is news, the user's own and old ones are not", () => {
  const was = { ...none, pr: 7 };
  const { seen, news } = step(was, { prs: [pr(9), pr(8, { mine: true }), pr(7), pr(3, { state: "closed" })], filter: f });
  expect(news).toEqual([{ page: "prs", title: "New pull request #9: PR 9" }]);
  expect(seen.pr).toBe(9);
  expect(seen.unread.prs).toEqual([9]);
  // Read again: told once.
  expect(step(seen, { prs: [pr(9), pr(8, { mine: true })], filter: f }).news).toEqual([]);
});

test("several at once make one line", () => {
  const { news } = step({ ...none, pr: 1 }, { prs: [pr(2), pr(3)], filter: f });
  expect(news).toEqual([{ page: "prs", title: "2 new pull requests" }]);
});

test("a pull request of the user's turning ready to merge is told once", () => {
  const was = { ...none, ready: [] };
  const first = step(was, { ready: [pr(5, { mine: true })], filter: f });
  expect(first.news).toEqual([{ page: "prs", title: "#5 PR 5 is ready to merge" }]);
  expect(step(first.seen, { ready: [pr(5, { mine: true })], filter: f }).news).toEqual([]);
});

test("a new ticket is news; one back in the list or read with other filters is not", () => {
  const was = { ...none, tickets: ["A-1", "A-2"], filter: f };
  const { seen, news } = step(was, { tickets: [ticket("A-3"), ticket("A-1")], filter: f });
  expect(news).toEqual([{ page: "tickets", title: "New ticket A-3: Ticket A-3" }]);
  // A-2 left the list: still known, so its return is not news.
  expect(step(seen, { tickets: [ticket("A-2")], filter: f }).news).toEqual([]);
  // Everyone instead of Mine: a whole other list, taken in quietly.
  const other = step(seen, { tickets: [ticket("B-1"), ticket("B-2")], filter: "false/true" });
  expect(other.news).toEqual([]);
  expect(other.seen.tickets).toContain("B-1");
});

test("news keeps its dot until opened, or until it leaves the list", () => {
  const was = { ...none, pr: 1, ready: [], tickets: [], filter: f };
  const { seen } = step(was, { prs: [pr(2), pr(3), pr(1, { mine: true })], ready: [pr(1, { mine: true })], tickets: [ticket("A-1")], filter: f });
  expect(seen.unread).toEqual({ prs: [2, 3, 1], tickets: ["A-1"] });
  // Looking at the page is not opening them; opening one takes its dot only.
  const after = step(opened(seen, "prs", 2), { prs: [pr(2), pr(3, { state: "merged" }), pr(1, { mine: true })], tickets: [], filter: f });
  // 3 merged and A-1 left the list: no dot left to find for them.
  expect(after.seen.unread).toEqual({ prs: [1], tickets: [] });
  expect(after.news).toEqual([]);
  expect(opened(after.seen, "tickets", "A-1").unread).toEqual({ prs: [1], tickets: [] });
});

test("mark all as seen clears one page only", () => {
  expect(opened({ ...none, unread: { prs: [4, 5], tickets: ["A-1"] } }, "prs").unread).toEqual({ prs: [], tickets: ["A-1"] });
});

test("a kind turned off in Settings tells nothing and loses its dots", () => {
  const was = { ...none, pr: 2, ready: [1], tickets: ["A-1"], filter: f, unread: { prs: [1, 2], tickets: ["A-1"] } };
  const now = { prs: [pr(1, { mine: true }), pr(2), pr(3)], ready: [pr(1, { mine: true })], tickets: [ticket("A-1"), ticket("A-2")], filter: f };
  const off = step(was, now, { ...NOTIFY, prs: false, tickets: false });
  expect(off.news).toEqual([]);
  expect(off.seen.unread).toEqual({ prs: [1], tickets: [] });
  // Back on, what came meanwhile stays quiet: it was read.
  expect(step(off.seen, now).news).toEqual([]);
});

test("a list not read yet keeps its dots", () => {
  const was = { ...none, unread: { prs: [4], tickets: ["A-1"] } };
  expect(step(was, { filter: f }).seen.unread).toEqual({ prs: [4], tickets: ["A-1"] });
});

test("pages saved before each item had a dot start with none", () => {
  expect(parseSeen(JSON.stringify({ pr: 3, unread: ["prs"] })).unread).toEqual({ prs: [], tickets: [] });
});

test("saved news reads back, and Gitnetix 0.42.0 finds its list of pages in it", () => {
  const was = { ...none, pr: 4, unread: { prs: [4], tickets: [] } };
  expect(parseSeen(stringifySeen(was))).toEqual(was);
  // 0.42.0 calls unread.includes(page) while drawing the tabs.
  expect(JSON.parse(stringifySeen(was)).unread).toEqual(["prs"]);
});
