import type { PrDetail, PrSummary, Ticket } from "../api/types";
import { t, tn } from "../i18n";
import { prStep } from "./prStatus";

/** The pages whose tab shows a dot for news. */
export type NewsPage = "prs" | "tickets";

/** What was told as news and not opened yet: each one has a red dot, and so does every tab and filter leading to it. */
export interface Unread {
  /** Pull request numbers: someone else's new ones, and the user's own turned ready to merge or commented by someone else. */
  prs: number[];
  /** Keys of new tickets and of tickets someone else commented. */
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
  /** When someone else last commented each ticket read ("" never), by key: a later comment is news. Null until read. */
  ticketComments: Record<string, string> | null;
  /** The same for the user's own pull requests, by number. */
  prComments: Record<number, string> | null;
  /** Where the pull requests were read: another repository numbers its own, taken in without news. */
  repo?: string;
  unread: Unread;
}

export const NONE: Seen = { pr: null, ready: null, tickets: null, filter: "", ticketComments: null, prComments: null, unread: { prs: [], tickets: [] } };
/** Ticket keys kept over the ones listed: enough for a list that leaves and comes back (a sprint, a filter) not to read as news. */
const KEEP = 500;

export const newsKey = (projectId: string) => `gnx.news.${projectId}`;

/** What Settings > Notifications turns on; all on until changed. */
export interface Notify {
  /** Someone else's new pull requests. */
  prs: boolean;
  /** The user's own pull requests turned ready to merge. */
  ready: boolean;
  /** New tickets in the Tickets list, but the user's own. */
  tickets: boolean;
  /** Someone else commenting a ticket of the Tickets list or one of the user's pull requests. */
  comments: boolean;
  /** An agent done, failed or waiting for the user. */
  agents: boolean;
  /** A newer Gitnetix: its dots and the prompt at launch. */
  update: boolean;
  /** Red dots on project and page tabs; off, they show only inside Pull requests and Tickets. */
  tabs: boolean;
  /** System notifications on the desktop, a buzz and a toast on the phone page. */
  os: boolean;
}
export const NOTIFY: Notify = { prs: true, ready: true, tickets: true, comments: true, agents: true, update: true, tabs: true, os: true };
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

/** Keys of `there` (another project's tickets) naming a ticket of `gone` in `here`: same key, same tracker connection. */
export const sameTickets = (gone: string[], here: Ticket[], there: Ticket[]) =>
  there.filter((t) => gone.includes(t.key) && here.some((h) => h.key === t.key && h.conn === t.conn)).map((t) => t.key);

/** When someone other than its author last commented pull request `d`, in UTC; "" when nobody has. */
export const prOthersCommentAt = (d: PrDetail) => {
  const t = Math.max(0, ...d.threads.flatMap((th) => th.comments).filter((c) => c.author !== d.author).map((c) => Date.parse(c.createdAt) || 0));
  return t ? new Date(t).toISOString() : "";
};

/** The user's own pull requests ready to merge, for {@link step}. One whose details couldn't be read, or whose host is
 * still working out part of the answer, stays as it was last told: it would be told again once the answer is back. */
export const readyNow = (was: Seen, own: { pr: PrSummary; d?: PrDetail }[]) =>
  own
    .filter(({ pr, d }) => {
      const at = d && prStep(pr, d);
      return at === "ready" || ((!at || at === "approved") && !!was.ready?.includes(pr.number));
    })
    .map((x) => x.pr);

export interface News {
  page: NewsPage;
  /** One line: "New pull request #12: Fix login". */
  title: string;
}

/** What is new since `was`, from the lists read so far (undefined: not read yet), and what to keep. A list's first read
 * is taken in without news. News stays unread until opened, or until it leaves the list: a pull request closed or
 * merged, a ticket gone. A kind turned off in `on` is read but tells nothing, and its dots go. `talk`: the user's own
 * pull requests, each with when someone else last commented it ({@link prOthersCommentAt}). `repo`: the repository they are
 * on. `partial`: a tracker didn't answer, so a ticket missing from `tickets` may still be there. */
export function step(
  was: Seen,
  now: { prs?: PrSummary[]; ready?: PrSummary[]; talk?: { pr: PrSummary; at: string }[]; repo?: string; tickets?: Ticket[]; partial?: boolean; filter: string },
  on: Notify = NOTIFY,
): { seen: Seen; news: News[] } {
  // A fork's parent picked, or an origin that moved.
  if (now.repo && was.repo && now.repo !== was.repo) was = { ...was, pr: null, ready: null, prComments: null, unread: { ...was.unread, prs: [] } };
  const seen = { ...was, repo: now.repo ?? was.repo };
  const news: News[] = [];
  const prs = [...was.unread.prs];
  const tickets = [...was.unread.tickets];
  const tell = (page: NewsPage, titles: string[], many: string) => {
    if (titles.length) news.push({ page, title: titles.length === 1 ? titles[0] : many });
  };
  const isOpen = (p: PrSummary) => p.state === "open" || p.state === "draft";
  if (now.prs) {
    const fresh = was.pr === null || !on.prs ? [] : now.prs.filter((p) => p.number > was.pr! && !p.mine && isOpen(p));
    tell("prs", fresh.map((p) => t("New pull request #{number}: {title}", { number: p.number, title: p.title })), tn(fresh.length, "{n} new pull request", "{n} new pull requests"));
    prs.push(...fresh.map((p) => p.number));
    seen.pr = Math.max(was.pr ?? 0, ...now.prs.map((p) => p.number));
  }
  if (now.ready) {
    const fresh = was.ready === null || !on.ready ? [] : now.ready.filter((p) => !was.ready!.includes(p.number));
    tell("prs", fresh.map((p) => t("#{number} {title} is ready to merge", { number: p.number, title: p.title })), tn(fresh.length, "{n} pull request ready to merge", "{n} pull requests ready to merge"));
    prs.push(...fresh.map((p) => p.number));
    seen.ready = now.ready.map((p) => p.number);
  }
  if (now.talk) {
    const said = was.prComments;
    const fresh = said === null || !on.comments ? [] : now.talk.filter((x) => said[x.pr.number] !== undefined && x.at > said[x.pr.number]);
    tell("prs", fresh.map((x) => t("New comment on #{number}: {title}", { number: x.pr.number, title: x.pr.title })), tn(fresh.length, "New comments on {n} pull request", "New comments on {n} pull requests"));
    prs.push(...fresh.map((x) => x.pr.number));
    seen.prComments = Object.fromEntries(now.talk.map((x) => [x.pr.number, x.at]));
  }
  if (now.tickets) {
    const quiet = was.tickets === null || was.filter !== now.filter;
    // The user's own are not news: they just made them. Someone else's comment on them is.
    const fresh = quiet || !on.tickets ? [] : now.tickets.filter((t) => !was.tickets!.includes(t.key) && !t.byMe);
    tell("tickets", fresh.map((x) => t("New ticket {key}: {title}", { key: x.key, title: x.title })), tn(fresh.length, "{n} new ticket", "{n} new tickets"));
    const said = was.ticketComments;
    const talked = quiet || said === null || !on.comments ? [] : now.tickets.filter((t) => said[t.key] !== undefined && (t.othersCommentAt ?? "") > said[t.key]);
    tell("tickets", talked.map((x) => t("New comment on {key}: {title}", { key: x.key, title: x.title })), tn(talked.length, "New comments on {n} ticket", "New comments on {n} tickets"));
    tickets.push(...fresh.map((t) => t.key), ...talked.map((t) => t.key));
    seen.tickets = [...new Set([...now.tickets.map((t) => t.key), ...(was.tickets ?? [])])].slice(0, now.tickets.length + KEEP);
    seen.ticketComments = { ...(now.partial && !quiet && said), ...Object.fromEntries(now.tickets.map((t) => [t.key, t.othersCommentAt ?? ""])) };
    // The first list, or one with other filters, taken in without a tracker's tickets: quiet until they are there too, else
    // they would all come back as news.
    if (!quiet || !now.partial) seen.filter = now.filter;
  }
  // shortcut: a dot doesn't keep why it came, so it stays while either kind that brings it is on; keep the reason if
  // turning one kind off must take exactly its dots.
  seen.unread = {
    // The user's own unread ones are ready to merge or commented, the others new.
    prs: [...new Set(prs)].filter((n) => !now.prs || now.prs.some((p) => p.number === n && isOpen(p) && (p.mine ? on.ready || on.comments : on.prs))),
    tickets: [...new Set(tickets)].filter((k) => (on.tickets || on.comments) && (!now.tickets || now.partial || now.tickets.some((t) => t.key === k))),
  };
  return { seen, news };
}
