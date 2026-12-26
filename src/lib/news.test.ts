// What the pull request and ticket tabs tell as news (red dots and system notification).
// Run: bun test src/lib/news.test.ts
import { expect, test } from "bun:test";

import type { PrDetail, PrSummary, Ticket } from "../api/types";
import { NONE as none, NOTIFY, opened, parseSeen, prOthersCommentAt, readyNow, sameTickets, step, stringifySeen } from "./news";

const pr = (number: number, more: Partial<PrSummary> = {}) => ({ number, title: `PR ${number}`, state: "open", mine: false, ...more }) as PrSummary;
const ticket = (key: string, more: Partial<Ticket> = {}) => ({ key, title: `Ticket ${key}`, ...more }) as Ticket;
const f = "true/true";

test("first read is taken in without news", () => {
  const { seen, news } = step(none, { prs: [pr(4), pr(7)], ready: [pr(2, { mine: true })], tickets: [ticket("A-1")], filter: f });
  expect(news).toEqual([]);
  expect(seen).toEqual({ pr: 7, ready: [2], tickets: ["A-1"], filter: f, ticketComments: { "A-1": "" }, prComments: null, unread: { prs: [], tickets: [] } });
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

test("another repository's pull requests are taken in without news", () => {
  // A fork, then its parent, thousands of numbers ahead.
  const was = { ...none, pr: 7, ready: [5], prComments: { 5: "" }, repo: "github:me/web", unread: { prs: [7], tickets: ["A-1"] } };
  const mine = pr(5, { mine: true });
  const { seen, news } = step(was, { prs: [pr(4200), pr(4100), mine], ready: [mine], talk: [{ pr: mine, at: "2026-12-07T09:00:00Z" }], repo: "github:acme/web", filter: f });
  expect(news).toEqual([]);
  expect(seen).toMatchObject({ pr: 4200, ready: [5], repo: "github:acme/web", unread: { prs: [], tickets: ["A-1"] } });
  // From then on, and one read before Gitnetix kept the repository, as usual.
  expect(step(seen, { prs: [pr(4201), pr(4200)], repo: "github:acme/web", filter: f }).news).toHaveLength(1);
  expect(step({ ...was, repo: undefined }, { prs: [pr(8)], repo: "github:me/web", filter: f }).news).toHaveLength(1);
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

test("one its host works out again, or that can't be read for a while, is not told as ready twice", () => {
  const own = pr(5, { mine: true });
  const d = (more: Partial<PrDetail> = {}) => ({ ...own, conflict: false, mergeable: true, checks: [], reviewers: [{ login: "ana", vote: "approve" }], threads: [], ...more }) as PrDetail;
  const numbers = (ready: number[] | null, d?: PrDetail) => readyNow({ ...none, ready }, [{ pr: own, d }]).map((p) => p.number);
  expect(numbers([], d())).toEqual([5]);
  // The base moved: GitHub works out its conflicts again, and says neither yes nor no meanwhile.
  expect(numbers([5], d({ mergeable: null }))).toEqual([5]);
  expect(numbers([5], d({ checksUnread: true }))).toEqual([5]);
  expect(numbers([5])).toEqual([5]);
  // Never told: it waits for the answer.
  expect(numbers([], d({ mergeable: null }))).toEqual([]);
  expect(numbers([])).toEqual([]);
  expect(numbers(null, d({ mergeable: null }))).toEqual([]);
  // Really not ready any more: told again the day it is.
  expect(numbers([5], d({ conflict: true, mergeable: false }))).toEqual([]);
  expect(numbers([5], d({ mergeable: null, reviewers: [] }))).toEqual([]);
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

test("a ticket opened in one project is the same ticket in another only from the same tracker connection", () => {
  const t = (key: string, conn: string) => ({ key, conn }) as Ticket;
  const here = [t("A-1", "jira-1"), t("A-2", "jira-1"), t("B-1", "linear-1")];
  const there = [t("A-1", "jira-1"), t("A-2", "jira-2"), t("B-1", "linear-1"), t("C-1", "jira-1")];
  expect(sameTickets(["A-1"], here, there)).toEqual(["A-1"]);
  // Mark all as seen: A-2 has the same key on another Jira site, a different ticket; C-1 was not opened.
  expect(sameTickets(["A-1", "A-2", "B-1"], here, there)).toEqual(["A-1", "B-1"]);
});

test("mark all as seen clears one page only", () => {
  expect(opened({ ...none, unread: { prs: [4, 5], tickets: ["A-1"] } }, "prs").unread).toEqual({ prs: [], tickets: ["A-1"] });
});

test("a kind turned off in Settings tells nothing and loses its dots", () => {
  const was = { ...none, pr: 2, ready: [1], tickets: ["A-1"], filter: f, unread: { prs: [1, 2], tickets: ["A-1"] } };
  const now = { prs: [pr(1, { mine: true }), pr(2), pr(3)], ready: [pr(1, { mine: true })], tickets: [ticket("A-1"), ticket("A-2")], filter: f };
  const off = step(was, now, { ...NOTIFY, prs: false, tickets: false, comments: false });
  expect(off.news).toEqual([]);
  expect(off.seen.unread).toEqual({ prs: [1], tickets: [] });
  // Back on, what came meanwhile stays quiet: it was read.
  expect(step(off.seen, now).news).toEqual([]);
});

test("a ticket the user created is not news, someone else's comment on it is", () => {
  const was = { ...none, tickets: ["A-1"], filter: f, ticketComments: { "A-1": "" } };
  const { seen, news } = step(was, { tickets: [ticket("A-2", { byMe: true }), ticket("A-1", { byMe: true })], filter: f });
  expect(news).toEqual([]);
  expect(seen.unread.tickets).toEqual([]);
  // Someone comments both; A-2 was read once without a comment, so its first one is news too.
  const later = step(seen, { tickets: [ticket("A-2", { byMe: true, othersCommentAt: "2026-12-07T10:00:00.000Z" }), ticket("A-1", { othersCommentAt: "2026-12-07T09:00:00.000Z" })], filter: f });
  expect(later.news).toEqual([{ page: "tickets", title: "New comments on 2 tickets" }]);
  expect(later.seen.unread.tickets).toEqual(["A-2", "A-1"]);
  // Read again, or an older comment by someone else once a newer one is deleted: told once.
  expect(step(later.seen, { tickets: [ticket("A-1", { othersCommentAt: "2026-12-07T08:00:00.000Z" })], filter: f }).news).toEqual([]);
});

test("comments are news from their second read on, with the same filters", () => {
  // Saved before comments were read: the first read takes them in quietly.
  const was = { ...none, tickets: ["A-1"], filter: f };
  const first = step(was, { tickets: [ticket("A-1", { othersCommentAt: "2026-12-07T09:00:00.000Z" })], filter: f });
  expect(first.news).toEqual([]);
  // A ticket new to the list with a comment already is news once, as a new ticket.
  const second = step(first.seen, { tickets: [ticket("A-3", { othersCommentAt: "2026-12-07T09:30:00.000Z" }), ticket("A-1", { othersCommentAt: "2026-12-07T09:00:00.000Z" })], filter: f });
  expect(second.news).toEqual([{ page: "tickets", title: "New ticket A-3: Ticket A-3" }]);
  // Other filters: a list taken in quietly.
  expect(step(second.seen, { tickets: [ticket("A-1", { othersCommentAt: "2026-12-07T11:00:00.000Z" })], filter: "false/true" }).news).toEqual([]);
});

test("someone else commenting one of the user's pull requests is news; its dot follows the comments setting", () => {
  const mine = pr(5, { mine: true });
  const first = step(none, { prs: [mine], talk: [{ pr: mine, at: "" }], filter: f });
  expect(first.news).toEqual([]);
  const { seen, news } = step(first.seen, { prs: [mine], talk: [{ pr: mine, at: "2026-12-07T09:00:00.000Z" }], filter: f });
  expect(news).toEqual([{ page: "prs", title: "New comment on #5: PR 5" }]);
  expect(seen.unread.prs).toEqual([5]);
  expect(step(seen, { prs: [mine], talk: [{ pr: mine, at: "2026-12-07T09:00:00.000Z" }], filter: f }).news).toEqual([]);
  // Ready to merge off, comments on: the dot stays.
  expect(step(seen, { prs: [mine], filter: f }, { ...NOTIFY, ready: false }).seen.unread.prs).toEqual([5]);
  expect(step(seen, { prs: [mine], filter: f }, { ...NOTIFY, ready: false, comments: false }).seen.unread.prs).toEqual([]);
});

test("a pull request's last comment by someone other than its author, in UTC", () => {
  const c = (author: string, createdAt: string) => ({ author, createdAt });
  const d = (comments: { author: string; createdAt: string }[]) => ({ author: "me", threads: [{ comments }] }) as unknown as PrDetail;
  expect(prOthersCommentAt(d([c("ana", "2026-12-07T10:00:00+01:00"), c("me", "2026-12-07T12:00:00Z"), c("bob", "2026-12-07T08:30:00Z")]))).toBe("2026-12-07T09:00:00.000Z");
  expect(prOthersCommentAt(d([c("me", "2026-12-07T12:00:00Z")]))).toBe("");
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

test("a tracker that doesn't answer takes no dot nor comment date with it", () => {
  const was = { ...none, tickets: ["A-1", "B-1"], filter: f, ticketComments: { "A-1": "", "B-1": "2026-01-01T00:00:00Z" }, unread: { prs: [], tickets: ["B-1"] } };
  // B's tracker failed: its ticket is not gone.
  const down = step(was, { tickets: [ticket("A-1"), ticket("A-2")], partial: true, filter: f });
  expect(down.news).toEqual([{ page: "tickets", title: "New ticket A-2: Ticket A-2" }]);
  expect(down.seen.unread.tickets).toEqual(["B-1", "A-2"]);
  // Back: a comment left meanwhile is news, the ticket itself isn't.
  const back = step(down.seen, { tickets: [ticket("A-1"), ticket("A-2"), ticket("B-1", { othersCommentAt: "2026-01-02T00:00:00Z" })], filter: f });
  expect(back.news).toEqual([{ page: "tickets", title: "New comment on B-1: Ticket B-1" }]);
  // Really gone this time.
  expect(step(back.seen, { tickets: [ticket("A-1")], filter: f }).seen.unread.tickets).toEqual([]);
});

test("a first list, or one with other filters, stays quiet until every tracker answered", () => {
  for (const was of [none, { ...none, tickets: ["A-1"], filter: "false/false" }]) {
    const part = step(was, { tickets: [ticket("A-1")], partial: true, filter: f });
    expect(part.news).toEqual([]);
    // B's tracker is back with tickets never read: they were there all along.
    const whole = step(part.seen, { tickets: [ticket("A-1"), ticket("B-1"), ticket("B-2")], filter: f });
    expect(whole.news).toEqual([]);
    expect(step(whole.seen, { tickets: [ticket("A-1"), ticket("B-1"), ticket("B-2"), ticket("B-3")], filter: f }).news).toHaveLength(1);
  }
});

test("a list longer than what is kept is not told as new each time", () => {
  const many = Array.from({ length: 800 }, (_, i) => ticket(`A-${i}`));
  const { seen } = step(none, { tickets: many, filter: f });
  expect(step(seen, { tickets: many, filter: f }).news).toEqual([]);
});
