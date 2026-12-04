import { useEffect } from "react";
import { type QueryClient, useQueries, useQueryClient } from "@tanstack/react-query";

import { announce, prQuery, prsQuery, ticketsQuery, useProjects } from "../api/hooks";
import type { Config } from "../api/types";
import { newsKey, type NewsPage, NONE, NOTIFY, notifyKey, opened, parseNotify, parseSeen, readSeen, step, stringifySeen } from "./news";
import { prTone } from "./prStatus";
import { saveView, useStored } from "./stored";

/** How often the lists are read again, the window behind or not. Own pull requests' details are read half as often. */
const POLL = 60_000;

/** What this window saved last, by key: a config read still on its way back must not bring old news back. */
const saved = new Map<string, string>();

/** The pull requests and tickets of project `projectId` told as news and not opened yet. */
export const useUnread = (projectId?: string) => useStored(newsKey(projectId ?? ""), NONE, parseSeen)[0].unread;

/** Settings > Notifications: which news is told, and where. */
export const useNotify = () => useStored(notifyKey, NOTIFY, parseNotify);

/** Takes the red dot off pull request or ticket `id` of project `projectId`, opened; no `id`: off all of the page's. */
export function markOpened(qc: QueryClient, projectId: string, page: NewsPage, id?: number | string) {
  const key = newsKey(projectId);
  const was = readSeen(saved.get(key) ?? qc.getQueryData<Config>(["config"])?.ui.view?.[key]);
  const ids = was.unread[page] as (number | string)[];
  if (id === undefined ? !ids.length : !ids.includes(id)) return;
  const s = stringifySeen(opened(was, page, id));
  saved.set(key, s);
  void saveView(qc, key, s);
}

/** Reads the open projects' pull requests and tickets every minute: a new pull request, one of yours ready to merge or
 * a new ticket in the Tickets list gets a red dot until opened, and pops a system notification. Mounted once. */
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
  // The user's open pull requests, read in full to tell when one is ready to merge.
  const own = projects.flatMap((p, i) => (prs[i]?.data?.items ?? []).filter((x) => x.mine && x.state === "open").map((x) => ({ pid: p.id, pr: x })));
  const details = useQueries({ queries: own.map((o) => ({ ...prQuery(o.pid, o.pr.number), refetchInterval: 2 * POLL, refetchIntervalInBackground: true })) });

  useEffect(() => {
    // Read here, not from the render: StrictMode runs this twice before the saved value comes back as a prop.
    const view = qc.getQueryData<Config>(["config"])?.ui.view;
    if (!view) return;
    projects.forEach((p, i) => {
      const mineHere = own.flatMap((o, j) => (o.pid === p.id ? [{ pr: o.pr, d: details[j] }] : []));
      // Only once the list and each one of them are read (or failed): one not read yet would read as newly ready next time.
      const ready = prs[i]?.data && mineHere.every((x) => x.d?.data || x.d?.isError) ? mineHere.filter((x) => x.d?.data && prTone(x.pr, x.d.data) === "ready").map((x) => x.pr) : undefined;
      const key = newsKey(p.id);
      // Mine also hides the Trello and Asana tickets of others, which the tracker sends.
      const list = tickets[i]?.data?.tickets.filter((t) => !mine || t.mine);
      const { seen, news } = step(readSeen(saved.get(key) ?? view[key]), { prs: prs[i]?.data?.items, ready, tickets: list, filter: `${mine}/${sprint}` }, on);
      const s = stringifySeen(seen);
      saved.set(key, s);
      if (s !== view[key]) void saveView(qc, key, s);
      for (const n of news) announce(n.title, p.name);
    });
  });
}
