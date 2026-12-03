import { useEffect } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";

import { announce, prQuery, prsQuery, ticketsQuery, useProjects } from "../api/hooks";
import type { Config } from "../api/types";
import { useNav } from "./nav";
import { newsKey, NONE, parseSeen, readSeen, step } from "./news";
import { prTone } from "./prStatus";
import { saveView, useStored } from "./stored";

/** How often the lists are read again, the window behind or not. Own pull requests' details are read half as often. */
const POLL = 60_000;

/** What this window saved last, by key: a config read still on its way back must not bring old news back. */
const saved = new Map<string, string>();

/** The pages of project `projectId` with news not looked at yet. */
export const useUnread = (projectId?: string) => useStored(newsKey(projectId ?? ""), NONE, parseSeen)[0].unread;

/** Reads the open projects' pull requests and tickets every minute: a new pull request, one of yours ready to merge or
 * a new ticket in the Tickets list puts a dot on that page's tab and pops a system notification. Mounted once. */
export function useNews() {
  const qc = useQueryClient();
  const nav = useNav();
  const projects = (useProjects().data ?? []).filter((p) => !p.hidden);
  // The list the Tickets page shows (its own defaults).
  const [mine] = useStored("gnx.tickets.mine", true);
  const [sprint] = useStored("gnx.tickets.sprint", true);
  // A project with no Git host or an unreachable one is tried again less often.
  const poll = { refetchInterval: (q: { state: { status: string } }) => (q.state.status === "error" ? 10 * POLL : POLL), refetchIntervalInBackground: true };
  const prs = useQueries({ queries: projects.map((p) => ({ ...prsQuery(p.id), ...poll })) });
  const tickets = useQueries({ queries: projects.map((p) => ({ ...ticketsQuery(p.id, mine, sprint), ...poll })) });
  // The user's open pull requests, read in full to tell when one is ready to merge.
  const own = projects.flatMap((p, i) => (prs[i]?.data?.items ?? []).filter((x) => x.mine && x.state === "open").map((x) => ({ pid: p.id, pr: x })));
  const details = useQueries({ queries: own.map((o) => ({ ...prQuery(o.pid, o.pr.number), refetchInterval: 2 * POLL, refetchIntervalInBackground: true })) });
  const here = nav.inWorktrees ? undefined : nav.route.name;

  useEffect(() => {
    // Read here, not from the render: StrictMode runs this twice before the saved value comes back as a prop.
    const view = qc.getQueryData<Config>(["config"])?.ui.view;
    if (!view) return;
    projects.forEach((p, i) => {
      const mineHere = own.flatMap((o, j) => (o.pid === p.id ? [{ pr: o.pr, d: details[j] }] : []));
      // Only once the list and each one of them are read (or failed): one not read yet would read as newly ready next time.
      const ready = prs[i]?.data && mineHere.every((x) => x.d?.data || x.d?.isError) ? mineHere.filter((x) => x.d?.data && prTone(x.pr, x.d.data) === "ready").map((x) => x.pr) : undefined;
      const key = newsKey(p.id);
      const shown = p.id === nav.projectId && (here === "prs" || here === "tickets") ? here : undefined;
      const { seen, news } = step(readSeen(saved.get(key) ?? view[key]), { prs: prs[i]?.data?.items, ready, tickets: tickets[i]?.data?.tickets, filter: `${mine}/${sprint}` }, shown);
      const s = JSON.stringify(seen);
      saved.set(key, s);
      if (s !== view[key]) void saveView(qc, key, s);
      for (const n of news) announce(n.title, p.name);
    });
  });
}
