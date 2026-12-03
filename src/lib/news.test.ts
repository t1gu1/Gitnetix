// What the pull request and ticket tabs tell as news (dot and system notification).
// Run: bun test src/lib/news.test.ts
import { expect, test } from "bun:test";

import type { PrSummary, Ticket } from "../api/types";
import { step, type Seen } from "./news";

const none: Seen = { pr: null, ready: null, tickets: null, filter: "", unread: [] };
const pr = (number: number, more: Partial<PrSummary> = {}) => ({ number, title: `PR ${number}`, state: "open", mine: false, ...more }) as PrSummary;
const ticket = (key: string) => ({ key, title: `Ticket ${key}` }) as Ticket;
const f = "true/true";

test("first read is taken in without news", () => {
  const { seen, news } = step(none, { prs: [pr(4), pr(7)], ready: [pr(2, { mine: true })], tickets: [ticket("A-1")], filter: f });
  expect(news).toEqual([]);
  expect(seen).toEqual({ pr: 7, ready: [2], tickets: ["A-1"], filter: f, unread: [] });
});

test("a new pull request by someone else is news, the user's own and old ones are not", () => {
  const was = { ...none, pr: 7 };
  const { seen, news } = step(was, { prs: [pr(9), pr(8, { mine: true }), pr(7), pr(3, { state: "closed" })], filter: f });
  expect(news).toEqual([{ page: "prs", title: "New pull request #9: PR 9" }]);
  expect(seen.pr).toBe(9);
  expect(seen.unread).toEqual(["prs"]);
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

test("the page on screen gets no dot, and looking at a page clears its dot", () => {
  const was = { ...none, pr: 1, tickets: [], filter: f };
  const { seen } = step(was, { prs: [pr(2)], tickets: [ticket("A-1")], filter: f }, "prs");
  expect(seen.unread).toEqual(["tickets"]);
  expect(step(seen, { filter: f }, "tickets").seen.unread).toEqual([]);
});
