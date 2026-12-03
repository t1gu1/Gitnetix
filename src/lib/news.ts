import type { PrSummary, Ticket } from "../api/types";
import { plural } from "./format";

/** The pages whose tab shows a dot for news. */
export type NewsPage = "prs" | "tickets";

/** What the news poller last read of a project, kept in the view state so news is told once, across restarts too. */
export interface Seen {
  /** Highest pull request number read, null until the first read: a higher one is a new pull request. */
  pr: number | null;
  /** The user's own pull requests already told as ready to merge. */
  ready: number[] | null;
  /** Ticket keys read, newest list first. */
  tickets: string[] | null;
  /** The Tickets filters they were read with: a list read with other filters is taken in without news. */
  filter: string;
  /** Pages with news not looked at yet: their tab shows a dot. */
  unread: NewsPage[];
}

export const NONE: Seen = { pr: null, ready: null, tickets: null, filter: "", unread: [] };
/** Ticket keys kept: enough for a list that leaves and comes back (a sprint, a filter) not to read as news. */
const KEEP = 500;

export const newsKey = (projectId: string) => `gnx.news.${projectId}`;

export const parseSeen = (s: string): Seen => ({ ...NONE, ...JSON.parse(s) });
export const readSeen = (s: string | undefined) => {
  try {
    return s === undefined ? NONE : parseSeen(s);
  } catch {
    return NONE;
  }
};

export interface News {
  page: NewsPage;
  /** One line: "New pull request #12: Fix login". */
  title: string;
}

/** What is new since `was`, from the lists read so far (undefined: not read yet), and what to keep. `here`: the page
 * on screen, whose dot goes. A list's first read is taken in without news. */
export function step(
  was: Seen,
  now: { prs?: PrSummary[]; ready?: PrSummary[]; tickets?: Ticket[]; filter: string },
  here?: NewsPage,
): { seen: Seen; news: News[] } {
  const seen = { ...was };
  const news: News[] = [];
  const tell = (page: NewsPage, titles: string[], many: string) => {
    if (titles.length) news.push({ page, title: titles.length === 1 ? titles[0] : many });
  };
  if (now.prs) {
    const fresh = was.pr === null ? [] : now.prs.filter((p) => p.number > was.pr! && !p.mine && (p.state === "open" || p.state === "draft"));
    tell("prs", fresh.map((p) => `New pull request #${p.number}: ${p.title}`), plural(fresh.length, "new pull request"));
    seen.pr = Math.max(was.pr ?? 0, ...now.prs.map((p) => p.number));
  }
  if (now.ready) {
    const fresh = was.ready === null ? [] : now.ready.filter((p) => !was.ready!.includes(p.number));
    tell("prs", fresh.map((p) => `#${p.number} ${p.title} is ready to merge`), `${plural(fresh.length, "pull request")} ready to merge`);
    seen.ready = now.ready.map((p) => p.number);
  }
  if (now.tickets) {
    const fresh = was.tickets === null || was.filter !== now.filter ? [] : now.tickets.filter((t) => !was.tickets!.includes(t.key));
    tell("tickets", fresh.map((t) => `New ticket ${t.key}: ${t.title}`), plural(fresh.length, "new ticket"));
    seen.tickets = [...new Set([...now.tickets.map((t) => t.key), ...(was.tickets ?? [])])].slice(0, KEEP);
    seen.filter = now.filter;
  }
  seen.unread = [...new Set([...was.unread, ...news.map((n) => n.page)])].filter((p) => p !== here);
  return { seen, news };
}
