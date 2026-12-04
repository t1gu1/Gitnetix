import type { PrSummary, Ticket } from "../api/types";
import { plural } from "./format";

/** The pages whose tab shows a dot for news. */
export type NewsPage = "prs" | "tickets";

/** What was told as news and not opened yet: each one has a red dot, and so does every tab and filter leading to it. */
export interface Unread {
  /** Pull request numbers: someone else's new ones, and the user's own turned ready to merge. */
  prs: number[];
  /** Keys of new tickets. */
  tickets: string[];
}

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
  unread: Unread;
}

export const NONE: Seen = { pr: null, ready: null, tickets: null, filter: "", unread: { prs: [], tickets: [] } };
/** Ticket keys kept: enough for a list that leaves and comes back (a sprint, a filter) not to read as news. */
const KEEP = 500;

export const newsKey = (projectId: string) => `gnx.news.${projectId}`;

/** What Settings > Notifications turns on; all on until changed. */
export interface Notify {
  /** Someone else's new pull requests. */
  prs: boolean;
  /** The user's own pull requests turned ready to merge. */
  ready: boolean;
  /** New tickets in the Tickets list. */
  tickets: boolean;
  /** An agent done, failed or waiting for the user. */
  agents: boolean;
  /** A newer Gitnetix: its dots and the prompt at launch. */
  update: boolean;
  /** Red dots on project and page tabs; off, they show only inside Pull requests and Tickets. */
  tabs: boolean;
  /** System notifications on the desktop, a buzz and a toast on the phone page. */
  os: boolean;
}
export const NOTIFY: Notify = { prs: true, ready: true, tickets: true, agents: true, update: true, tabs: true, os: true };
export const notifyKey = "gnx.notify";
export const parseNotify = (s: string): Notify => ({ ...NOTIFY, ...JSON.parse(s) });
/** The notification settings in view state `view`, for code outside React. */
export const readNotify = (view?: Record<string, string>): Notify => {
  try {
    return view?.[notifyKey] ? parseNotify(view[notifyKey]) : NOTIFY;
  } catch {
    return NOTIFY;
  }
};

/** Reads what {@link stringifySeen} saved. Saved before `dots`, `unread` listed pages only: which items they were is gone. */
export const parseSeen = (s: string): Seen => {
  const { dots, ...v } = { ...NONE, ...JSON.parse(s) };
  return { ...v, unread: dots ?? NONE.unread };
};
export const readSeen = (s: string | undefined) => {
  try {
    return s === undefined ? NONE : parseSeen(s);
  } catch {
    return NONE;
  }
};

/** The pages of `u` with something not opened yet. */
export const newsPages = (u: Unread): NewsPage[] => (["prs", "tickets"] as const).filter((p) => u[p].length);

/** `s` as saved: the items under `dots`, and under `unread` the pages with news, the list Gitnetix 0.42.0 and older read.
 * They call `unread.includes` while drawing: anything but a list there leaves their window blank. */
export const stringifySeen = (s: Seen) => JSON.stringify({ ...s, unread: newsPages(s.unread), dots: s.unread });

/** `was` once pull request or ticket `id` is opened: its dot goes. No `id`: all of the page's go (Mark all as seen). */
export const opened = (was: Seen, page: NewsPage, id?: number | string): Seen => ({
  ...was,
  unread: { ...was.unread, [page]: (was.unread[page] as (number | string)[]).filter((x) => id !== undefined && x !== id) },
});

export interface News {
  page: NewsPage;
  /** One line: "New pull request #12: Fix login". */
  title: string;
}

/** What is new since `was`, from the lists read so far (undefined: not read yet), and what to keep. A list's first read
 * is taken in without news. News stays unread until opened, or until it leaves the list: a pull request closed or
 * merged, a ticket gone. A kind turned off in `on` is read but tells nothing, and its dots go. */
export function step(was: Seen, now: { prs?: PrSummary[]; ready?: PrSummary[]; tickets?: Ticket[]; filter: string }, on: Notify = NOTIFY): { seen: Seen; news: News[] } {
  const seen = { ...was };
  const news: News[] = [];
  const prs = [...was.unread.prs];
  const tickets = [...was.unread.tickets];
  const tell = (page: NewsPage, titles: string[], many: string) => {
    if (titles.length) news.push({ page, title: titles.length === 1 ? titles[0] : many });
  };
  const isOpen = (p: PrSummary) => p.state === "open" || p.state === "draft";
  if (now.prs) {
    const fresh = was.pr === null || !on.prs ? [] : now.prs.filter((p) => p.number > was.pr! && !p.mine && isOpen(p));
    tell("prs", fresh.map((p) => `New pull request #${p.number}: ${p.title}`), plural(fresh.length, "new pull request"));
    prs.push(...fresh.map((p) => p.number));
    seen.pr = Math.max(was.pr ?? 0, ...now.prs.map((p) => p.number));
  }
  if (now.ready) {
    const fresh = was.ready === null || !on.ready ? [] : now.ready.filter((p) => !was.ready!.includes(p.number));
    tell("prs", fresh.map((p) => `#${p.number} ${p.title} is ready to merge`), `${plural(fresh.length, "pull request")} ready to merge`);
    prs.push(...fresh.map((p) => p.number));
    seen.ready = now.ready.map((p) => p.number);
  }
  if (now.tickets) {
    const fresh = was.tickets === null || was.filter !== now.filter || !on.tickets ? [] : now.tickets.filter((t) => !was.tickets!.includes(t.key));
    tell("tickets", fresh.map((t) => `New ticket ${t.key}: ${t.title}`), plural(fresh.length, "new ticket"));
    tickets.push(...fresh.map((t) => t.key));
    seen.tickets = [...new Set([...now.tickets.map((t) => t.key), ...(was.tickets ?? [])])].slice(0, KEEP);
    seen.filter = now.filter;
  }
  seen.unread = {
    // The user's own unread ones are ready to merge, the others new.
    prs: [...new Set(prs)].filter((n) => !now.prs || now.prs.some((p) => p.number === n && isOpen(p) && (p.mine ? on.ready : on.prs))),
    tickets: [...new Set(tickets)].filter((k) => on.tickets && (!now.tickets || now.tickets.some((t) => t.key === k))),
  };
  return { seen, news };
}
