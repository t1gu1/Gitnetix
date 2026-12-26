import { useEffect } from "react";
import { type QueryClient, useQueries, useQueryClient } from "@tanstack/react-query";

import { announce, prQuery, prsQuery, ticketsQuery, useProjects } from "../api/hooks";
import type { Config, Ticket } from "../api/types";
import { newsKey, type NewsPage, NONE, NOTIFY, notifyKey, opened, parseNotify, parseSeen, prOthersCommentAt, readSeen, readyNow, sameTickets, type Seen, step, stringifySeen } from "./news";
import { saveView, useStored } from "./stored";

/** How often the lists are read again, the window behind or not. Own pull requests' details are read half as often. */
const POLL = 60_000;

/** What this window saved last, by key: a config read still on its way back must not bring old news back. */
const saved = new Map<string, string>();

/** The pull requests and tickets of project `projectId` told as news and not opened yet. */
export const useUnread = (projectId?: string) => useStored(newsKey(projectId ?? ""), NONE, parseSeen)[0].unread;

/** Settings > Notifications: which news is told, and where. */
export const useNotify = () => useStored(notifyKey, NOTIFY, parseNotify);

const read = (qc: QueryClient, pid: string) => readSeen(saved.get(newsKey(pid)) ?? qc.getQueryData<Config>(["config"])?.ui.view?.[newsKey(pid)]);
function save(qc: QueryClient, pid: string, seen: Seen) {
  const s = stringifySeen(seen);
  saved.set(newsKey(pid), s);
  void saveView(qc, newsKey(pid), s);
}

/** Ticket `key`, just created here: its arrival in any project's list is not news. Trello's lists don't say who made a card. */
export function markMade(qc: QueryClient, key: string) {
  const view = qc.getQueryData<Config>(["config"])?.ui.view ?? {};
  for (const k of Object.keys(view).filter((k) => k.startsWith(newsKey("")))) {
    const pid = k.slice(newsKey("").length);
    const was = read(qc, pid);
    if (was.tickets && !was.tickets.includes(key)) save(qc, pid, { ...was, tickets: [key, ...was.tickets] });
  }
}

/** Takes the red dot off pull request or ticket `id` of project `projectId`, opened; no `id`: off all of the page's.
 * A ticket's dot also goes in the other projects showing the same ticket from the same tracker connection. */
export function markOpened(qc: QueryClient, projectId: string, page: NewsPage, id?: number | string) {
  const was = read(qc, projectId);
  const gone = (was.unread[page] as (number | string)[]).filter((x) => id === undefined || x === id);
  if (!gone.length) return;
  save(qc, projectId, opened(was, page, id));
  if (page !== "tickets") return;
  // Each project's ticket lists the poller and the Tickets page read, whatever their filters.
  const lists = new Map<string, Ticket[]>();
  for (const [k, d] of qc.getQueriesData<{ tickets: Ticket[] }>({ queryKey: ["tickets"] })) {
    const pid = String(k[1]);
    if (d?.tickets) lists.set(pid, [...(lists.get(pid) ?? []), ...d.tickets]);
  }
  for (const [pid, there] of lists) {
    if (pid === projectId) continue;
    const w = read(qc, pid);
    const same = sameTickets(gone as string[], lists.get(projectId) ?? [], there).filter((k) => w.unread.tickets.includes(k));
    if (same.length) save(qc, pid, same.reduce((s, k) => opened(s, "tickets", k), w));
  }
}

/** Reads the open projects' pull requests and tickets every minute: a new pull request, one of yours ready to merge or
 * commented, a new ticket in the Tickets list or one commented gets a red dot until opened, and pops a system
 * notification. Mounted once. */
export function useNews() {
  const qc = useQueryClient();
  const projects = (useProjects().data ?? []).filter((p) => !p.hidden);
  // The list the Tickets page shows (its own defaults).
  const [mine] = useStored("gnx.tickets.mine", true);
  const [sprint] = useStored("gnx.tickets.sprint", true);
  const [on] = useNotify();
  // A project with no Git host or an unreachable one is tried again less often.
  const poll = { refetchInterval: (q: { state: { status: string } }) => (q.state.status === "error" ? 10 * POLL : POLL), refetchIntervalInBackground: true };
  const prs = useQueries({ queries: projects.map((p) => ({ ...prsQuery(p.id), ...poll })) });
  const tickets = useQueries({ queries: projects.map((p) => ({ ...ticketsQuery(p.id, mine, sprint), ...poll })) });
  // The user's open pull requests, read in full to tell when one is ready to merge or commented.
  const own = projects.flatMap((p, i) => (prs[i]?.data?.items ?? []).filter((x) => x.mine && (x.state === "open" || x.state === "draft")).map((x) => ({ pid: p.id, pr: x })));
  const details = useQueries({ queries: own.map((o) => ({ ...prQuery(o.pid, o.pr.number), refetchInterval: 2 * POLL, refetchIntervalInBackground: true })) });

  useEffect(() => {
    // Read here, not from the render: StrictMode runs this twice before the saved value comes back as a prop.
    const view = qc.getQueryData<Config>(["config"])?.ui.view;
    if (!view) return;
    projects.forEach((p, i) => {
      const key = newsKey(p.id);
      const was = readSeen(saved.get(key) ?? view[key]);
      const mineHere = own.flatMap((o, j) => (o.pid === p.id ? [{ pr: o.pr, d: details[j] }] : []));
      // Only once the list and each one of them are read (or failed): one not read yet would read as newly ready next time.
      const ready = prs[i]?.data && mineHere.every((x) => x.d?.data || x.d?.isError) ? readyNow(was, mineHere.map((x) => ({ pr: x.pr, d: x.d?.data }))) : undefined;
      // shortcut: one of them never read holds back the comments of the others; tell each apart if a host keeps failing one.
      const talk = prs[i]?.data && mineHere.every((x) => x.d?.data) ? mineHere.map((x) => ({ pr: x.pr, at: prOthersCommentAt(x.d.data!) })) : undefined;
      const at = prs[i]?.data;
      // Mine also hides the Trello and Asana tickets of others, which the tracker sends.
      const list = tickets[i]?.data?.tickets.filter((t) => !mine || t.mine);
      const { seen, news } = step(was, { prs: prs[i]?.data?.items, ready, talk, repo: at && `${at.provider}:${at.repo.owner}/${at.repo.repo}`, tickets: list, partial: !!tickets[i]?.data?.errors?.length, filter: `${mine}/${sprint}` }, on);
      const s = stringifySeen(seen);
      saved.set(key, s);
      if (s !== view[key]) void saveView(qc, key, s);
      for (const n of news) announce(n.title, p.name);
    });
  });
}
