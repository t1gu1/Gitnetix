import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useAction, useFixVersions, useOverview, useProjectPrefs, useProjects, useTagV, useTicketActivity, useTicketAssignees, useTicketChoices, useTicketComments, useTicketFields, useTicketStatuses, useTicket, useTickets, useRuns } from "../api/hooks";
import { openExternal, rpc } from "../api/transport";
import type { BranchView, Choice, FieldOption, PrSummary, Suggestion, Ticket } from "../api/types";
import { MenuChoice } from "../components/AgentPicker";
import { Adf, type AdfNode } from "../components/Adf";
import { Avatar } from "../components/Avatar";
import { ContextMenu, SEARCH_ABOVE } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { PictureSource } from "../components/Picture";
import { Resizer, usePaneWidth } from "../components/Resizer";
import { CheckCriteria, UpdateTicket } from "../components/TicketAi";
import { TicketComments } from "../components/TicketComments";
import { TicketFiles } from "../components/TicketFiles";
import { ago, Busy, EmptyState, ErrorBox, Header, Markdown, MEDIA, MediaAsk, NewDot, PICTURES, releaseTagLabel, Seg, swipeProps } from "../components/ui";
import { list, num, t, tn, tx } from "../i18n";
import { lasted } from "../lib/format";
import { useNav } from "../lib/nav";
import { openNewTicket, TRACKERS as SRC } from "../lib/newTicket";
import { useStored } from "../lib/stored";
import { copyToClipboard, toast } from "../lib/toast";
import { composing } from "../lib/keys";
import { markOpened, useUnread } from "../lib/useNews";

/** Each status's name, in the list's order: the work under way first, then what waits, then what's done. */
const STATUS = (): Record<Ticket["status"], string> => ({
  progress: t("In progress"),
  review: t("In review"),
  ready: t("Ready to merge"),
  todo: t("To do"),
  done: t("ticket|Done"),
});
const PR_STATE = () => ({ open: t("pr|Open"), draft: t("pr|Draft"), merged: t("pr|Merged"), closed: t("pr|Closed") });
const ADD = "\0add";
/** The assignee of a ticket nobody has, as a value to compare: `assigneeName()` shows it. */
const NOBODY = "Unassigned";
const assigneeName = (name?: string) => (name && name !== NOBODY ? name : t("Unassigned"));
/** A status as a station ring: empty to do, filling up through review, green once ready or done. `tip`: its name on hover. */
const Ring = ({ status, tip }: { status?: Ticket["status"]; tip?: string }) => <span className="tk-ring" data-status={status ?? "todo"} data-tip={tip} aria-hidden="true" />;
const TicketRing = ({ t: tk }: { t: Ticket }) => <Ring status={tk.status} tip={tk.statusLabel || STATUS()[tk.status]} />;
/** How urgent a priority name is, as the engine ranks it (priority_rank in tickets/mod.rs): 0 the most, 4 the least, 5 none. */
function rankOf(name: string) {
  const n = name.trim().toLowerCase();
  if (!n || n === "none" || n === "no priority") return 5;
  const p = /(?:^|[^\p{L}\p{N}])p(\d+)(?=$|[^\p{L}\p{N}])/u.exec(n);
  if (p) return Math.min(4, Number(p[1]));
  const has = (words: string[]) => words.some((w) => n.includes(w));
  if (has(["urgent", "blocker", "critical", "highest", "critique", "bloquant", "très haute", "très élevée"])) return 0;
  if (has(["lowest", "trivial", "très basse", "très faible"])) return 4;
  if (has(["high", "major", "haute", "élevée"])) return 1;
  return has(["low", "minor", "basse", "faible", "mineur"]) ? 3 : 2;
}
/** A priority's mark: the alert icon when urgent, else bars filled by how urgent it is (none lit without one). */
const PrioMark = ({ rank }: { rank: number }) =>
  rank === 0 ? <Icon name="alert" size={11} /> : <span className="tk-bars" aria-hidden="true">{[1, 2, 3].map((b) => <i key={b} data-on={b <= 4 - rank || undefined} />)}</span>;
// Urgent red, high orange, medium a faint touch of yellow, the rest faint.
const prioClass = (rank: number) => `tk-prio ${["c-del", "tk-prio-high", "tk-prio-medium"][rank] ?? "faint"}`;
/** A ticket's priority: its mark and name; `bare` leaves the name to the tooltip. */
const Prio = ({ t: tk, bare }: { t: Ticket; bare?: boolean }) =>
  tk.priority ? (
    <span className={prioClass(tk.priorityRank)} data-tip={t("Priority · {priority}", { priority: tk.priority })}>
      <PrioMark rank={tk.priorityRank} />
      {bare ? <span className="sr-only">{tk.priority}</span> : tk.priority}
    </span>
  ) : null;
/** A priority option's mark in its menu, coloured as in the list. */
const PrioOption = ({ name }: { name: string }) => (
  <span className={prioClass(rankOf(name))} aria-hidden="true">
    <PrioMark rank={rankOf(name)} />
  </span>
);
/** Who has the ticket: their avatar (`picture`: the one they set in the tracker), the full name in its tooltip; a dashed
 * empty ring for nobody. `decorative`: the name shows beside it, so no tooltip. */
const Assignee = ({ name, picture, decorative }: { name: string; picture?: string; decorative?: boolean }) =>
  name && name !== NOBODY ? (
    <Avatar name={name} picture={picture} size={18} decorative={decorative} />
  ) : (
    <span className="tk-nobody" {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": t("Unassigned"), "data-tip": t("Unassigned") })} />
  );
/** The assignee menu's option that leaves the ticket with nobody. */
const UNASSIGN = "\0nobody";
/** An agent on the ticket's branch: the working rainbow, or the warning dot while it waits. */
const AgentDot = ({ b }: { b?: BranchView }) =>
  b?.running ? <span className="pulse glow-dot" data-tip={t("An agent is working on its branch")} /> : b?.waiting ? <span className="pulse map-wait" data-tip={t("An agent waits for you on its branch")} /> : null;

export function Tickets({ initial }: { initial?: string }) {
  const nav = useNav();
  const qc = useQueryClient();
  const pid = nav.projectId!;
  const [mine, setMine] = useStored("gnx.tickets.mine", true);
  const [sprint, setSprint] = useStored("gnx.tickets.sprint", true);
  const q = useTickets(pid, mine, sprint);
  const ov = useOverview(pid).data;
  const { label } = useTagV(pid);
  const projects = useProjects().data ?? [];
  const home = (x: Ticket) => projects.find((p) => p.id === x.branchProject)?.name;
  const [place, setPlace] = useStored("gnx.tickets.place", "all");
  const [group, setGroup] = useStored<"release" | "status" | "person">("gnx.tickets.group", "status");
  // By person only with Everyone: Mine is all one person.
  const by = mine && group === "person" ? "status" : group;
  const [search, setSearch] = useStored("gnx.tickets.search", "");
  const [sel, setSel] = useState<string | undefined>(initial);
  const [pane, setPane] = useState<"list" | "detail">(initial ? "detail" : "list");
  // Tickets being created from the New ticket dialog: each a row, then opened once its tracker has it.
  const { runs, shown: run, show } = useRuns<{ title: string; source: string; branch?: string }, { key: string }>("tickets.create", pid, !!initial, () => setPane("detail"));
  const making = runs.filter((r) => r.status === "pending");
  const listW = usePaneWidth("gnx.pane.tickets", 400, 280, 720);
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion>>({});
  const setRel = useAction<unknown, { projectId: string; key: string; release: string }>("tickets.setRelease", {
    invalidate: [["overview", pid]],
    patch: (qc, v) => edited(qc, pid, v.key, (x) => ({ ...x, release: v.release })),
  });
  const triage = useAction<Suggestion[]>("tickets.triage", {
    success: (r) => (r.length ? tn(r.length, "AI suggested a release for {n} ticket", "AI suggested a release for {n} tickets") : t("Nothing to triage")),
  });

  const open = (ov?.releases ?? []).filter((r) => r.open);
  const all = q.data?.tickets ?? [];
  const term = search.trim().toLowerCase();
  const base = all.filter((t) => (!mine || t.mine) && (!term || `${t.key} ${t.title}`.toLowerCase().includes(term)));
  const places = [...new Set(all.map((x) => x.place))].sort();
  // The trackers menu counts before the search, so a search finding nothing doesn't read as empty trackers.
  const counted = all.filter((t) => !mine || t.mine);
  const shown = places.includes(place) ? place : "all";
  const visible = base.filter((t) => shown === "all" || t.place === shown);
  // News not opened yet has a red dot, and so does the tracker menu while the tracker picked hides one.
  const unread = useUnread(pid).tickets;
  const elsewhere = base.filter((t) => unread.includes(t.key) && !visible.includes(t));
  const newsIn = (place: string) => (elsewhere.some((t) => place === "all" || t.place === place) ? <NewDot /> : undefined);
  const order = Object.keys(STATUS()) as Ticket["status"][];
  const who = (t: Ticket) => t.assignee || NOBODY;
  const people = [...new Set(visible.map(who))].sort((a, b) => +(a === NOBODY) - +(b === NOBODY) || a.localeCompare(b));
  const groupOf = (t: Ticket) => (by === "release" ? (open.some((r) => r.version === t.release) ? t.release : "") : by === "person" ? who(t) : t.status);
  const groups =
    by === "release"
      ? [...open.map((r) => ({ id: r.version, label: `${releaseTagLabel(r.tag)} · ${label(r.version)}` })), { id: "", label: t("Unplanned") }]
      : by === "person"
        ? people.map((n) => ({ id: n, label: assigneeName(n) }))
        : order.map((s) => ({ id: s, label: STATUS()[s] }));
  // Each person's tickets in the status groups' order; the sort is stable, so the tracker's order holds within a status.
  const rows = by === "person" ? [...visible].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)) : visible;
  const grouped = groups
    .map((g) => {
      const items = rows.filter((t) => groupOf(t) === g.id);
      // With Everyone, a status or release group splits by who has each ticket, in the By person order.
      const subs = mine || by === "person" ? [{ who: "", items }] : people.map((n) => ({ who: n, items: items.filter((t) => who(t) === n) })).filter((s) => s.items.length);
      return { ...g, items, subs };
    })
    .filter((g) => g.items.length);
  // A ticket opened from elsewhere (a branch's key) may sit outside the filtered list: fetch it on its own.
  const key = run?.status === "pending" ? undefined : (run?.data?.key ?? sel);
  const listed = all.find((x) => x.key === key);
  const alone = useTicket(pid, listed ? undefined : key);
  // The ticket picked here (a click, a link) or just created is opened: its dot goes, now or once it has one.
  const fresh = !!key && unread.includes(key);
  useEffect(() => {
    if (fresh) markOpened(qc, pid, "tickets", key!);
  }, [fresh, key, pid]);
  // No tracker has it (a key read from a branch name can name nothing): say so rather than show another ticket.
  const missing = !!key && !listed && alone.data === null;
  const missingFrom = missing ? ov?.branches.find((b) => b.ticket === key && b.role === "branch" && b.local) : undefined;
  const tk = run?.status === "pending" || missing ? undefined : (listed ?? alone.data ?? (alone.isLoading ? undefined : visible[0]));
  const unplanned = visible.filter((x) => !x.release && x.status !== "done").length;
  // Linear calls its sprints cycles; a Linear team with cycles off has none, so no toggle for it.
  const jira = q.data?.sources.includes("jira");
  const cycles = q.data?.cycles;
  // Titles start at the same place on every row: the longest key sets the column, and a long Asana gid gives up its end.
  // One character over, as WebKitGTK sets a key a hair wider than its count of `ch`.
  const keyW = Math.min(14, Math.max(4, ...visible.map((x) => x.key.length))) + 1;
  // A ticket's branch in this project, for its agent, commits and changes.
  const here = (x: Ticket) => !!x.branch && (!x.branchProject || x.branchProject === pid);
  const branchOf = (x: Ticket) => (here(x) ? ov?.branches.find((b) => b.name === x.branch) : undefined);
  // Its pull request, from the list the Pull requests screen has loaded: asking the host from here could ask to sign in to it.
  const prs = qc.getQueryData<{ items: PrSummary[] }>(["prs", pid])?.items ?? [];
  const prOf = (x: Ticket) => {
    const found = here(x) ? prs.filter((p) => p.head === x.branch && !p.fork) : [];
    return found.find((p) => p.state === "open" || p.state === "draft") ?? found[0];
  };
  const settings = () => nav.go({ name: "menu", section: "tools" });

  if (q.isLoading)
    return (
      <>
        <Header title={t("Tickets")} hideWide />
        <div className="map-bar tk-bar">
          <h2 className="map-title hide-narrow">{t("Tickets")}</h2>
        </div>
        <div className="body split">
          <section className="master" style={{ "--master-w": `${listW.width}px` } as CSSProperties} data-pane data-active aria-label={t("Ticket list")} aria-busy="true">
            <p className="tk-sync"><span className="spinner" />{t("Syncing tickets…")}</p>
            {[78, 64, 70, 82, 58, 74, 66].map((w, i) => (
              <span key={i} className="tk-skel" aria-hidden="true"><i /><i /><i style={{ width: `${w}%` }} /></span>
            ))}
          </section>
          <main className="detail" data-pane />
        </div>
      </>
    );
  if (q.data && q.data.sources.length === 0)
    return (
      <>
        <Header title={t("Tickets")} sub={ov?.project.name} hideWide />
        <div className="map-bar tk-bar">
          <h2 className="map-title hide-narrow">{t("Tickets")}</h2>
          {ov && <span className="pr-where mono ellipsis hide-narrow">{ov.project.name}</span>}
        </div>
        <div className="empty-state">
          <span className="tk-mini" aria-hidden="true">
            {[t("Ticket"), t("Branch"), t("Pull request"), t("Release")].map((s, i) => (
              <span key={i}><span className="tk-stop" data-big={i === 3 || undefined} />{s}</span>
            ))}
          </span>
          <h2>{t("No ticket tracker connected")}</h2>
          <p>{t("Connect Jira, Trello, Asana or Linear, or sign in to GitHub under Git providers for the issues of a GitHub repository, to see tickets here, plan them into releases and start a branch from one.")}</p>
          <button className="btn btn-primary btn-md" onClick={settings}>{t("Connect a tracker")}</button>
        </div>
      </>
    );

  return (
    <>
      <Header
        title={t("Tickets")}
        sub={[ov?.project.name, shown === "all" ? "" : shown].filter(Boolean).join(" · ")}
        hideWide
        onBack={pane === "detail" ? () => setPane("list") : undefined}
      />
      {q.error ? (
        <div className="page" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div style={{ maxWidth: 480, textAlign: "center" }}>
            <ErrorBox error={q.error} />
            <div className="row" style={{ marginTop: 14, justifyContent: "center" }}>
              <button className="btn" onClick={() => q.refetch()}><Busy on={q.isFetching}>{t("Retry")}</Busy></button>
              <button className="btn btn-primary" onClick={settings}>{t("Open settings")}</button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* The branch map's toolbar: the title, the filters, then search, sync and triage. The narrow detail pane goes without it. */}
          <div className="map-bar tk-bar" data-detail={pane === "detail" || undefined}>
            <h2 className="map-title hide-narrow">{t("Tickets")}</h2>
            <MenuChoice
              className="select menu-select tk-trackers"
              label={t("Tracker")}
              value={shown}
              mark={newsIn("all")}
              options={[
                { value: "all", label: t("All trackers · {n}", { n: num(counted.length) }), mark: newsIn("all") },
                ...places.map((p) => ({ value: p, label: `${p} · ${counted.filter((x) => x.place === p).length}`, mark: newsIn(p) })),
                { value: ADD, label: t("Connect another tracker…") },
              ]}
              onChange={(v) => (v === ADD ? settings() : setPlace(v))}
            />
            <Seg<"mine" | "all">
              label={t("Whose tickets")}
              value={mine ? "mine" : "all"}
              onChange={(v) => setMine(v === "mine")}
              options={[{ value: "mine", label: t("tickets|Mine") }, { value: "all", label: t("tickets|Everyone") }]}
            />
            {(jira || cycles) && (
              <button
                className="map-toggle"
                aria-pressed={sprint}
                data-tip={jira && cycles ? t("Jira tickets in an open sprint and Linear issues in the active cycle; hides the other trackers") : jira ? t("Jira tickets in an open sprint; hides the other trackers") : t("Linear issues in the active cycle; hides the other trackers")}
                onClick={() => setSprint(!sprint)}
              >
                <span className="map-box" aria-hidden><Icon name="check" size={10} stroke={2.4} /></span>
                <span>{jira && cycles ? t("Active sprint or cycle") : jira ? t("Active sprint") : t("Active cycle")}</span>
              </button>
            )}
            <Seg
              label={t("Group by")}
              value={by}
              onChange={setGroup}
              options={[{ value: "status", label: t("By status") }, { value: "release", label: t("By release") }, ...(mine ? [] : [{ value: "person" as const, label: t("tickets|By person") }])]}
            />
            <span className="grow" />
            <div className="pr-search">
              <Icon name="search" size={13} className="faint" />
              <label htmlFor="tk-q" className="sr-only">{t("Search tickets")}</label>
              <input id="tk-q" className="input" placeholder={t("Search by key or title")} value={search} onChange={(e) => setSearch(e.target.value, false)} onBlur={() => setSearch(search)} />
            </div>
            {unread.length > 0 && (
              <button className="btn btn-sm btn-icon" aria-label={t("Mark all as seen")} data-tip={tn(unread.length, "Mark all as seen: clears the red dots of {n} ticket", "Mark all as seen: clears the red dots of {n} tickets")} onClick={() => markOpened(qc, pid, "tickets")}>
                <Icon name="check" size={14} />
              </button>
            )}
            <button className="btn btn-sm btn-icon" aria-label={t("Sync now")} data-tip={q.data?.syncedAt ? t("Sync now · synced {ago}", { ago: ago(q.data.syncedAt) }) : t("Sync now")} onClick={() => q.refetch()}>
              <Busy on={q.isFetching}><Icon name="refresh" size={14} /></Busy>
            </button>
            {unplanned > 0 && open.length > 0 && (
              <button
                className="btn btn-sm tk-triage"
                aria-label={tn(unplanned, "Triage {n} unplanned with AI", "Triage {n} unplanned with AI")}
                data-tip={tn(unplanned, "Ask AI which release the unplanned ticket belongs in", "Ask AI which release each of the {n} unplanned tickets belongs in")}
                disabled={triage.isPending}
                onClick={() => triage.mutate({ projectId: pid }, { onSuccess: (r) => setSuggestions(Object.fromEntries(r.map((s) => [s.key, s]))) })}
              >
                <Busy on={triage.isPending}><Icon name="sparkle" size={12} /></Busy>
                <span>
                  <span className="hide-narrow">{tn(unplanned, "Triage {n} unplanned", "Triage {n} unplanned")}</span>
                  <span className="show-narrow">{tn(unplanned, "Triage {n}", "Triage {n}")}</span>
                </span>
              </button>
            )}
            <button className="btn btn-sm" aria-label={t("New ticket")} data-tip={t("AI writes a ticket from what you describe, after studying the code if you want")} onClick={() => openNewTicket({ projectId: pid })}>
              <Icon name="plus" size={12} />
              <span className="hide-narrow">{t("New ticket")}</span>
            </button>
          </div>
          <div className="body split">
            <section className="master" style={{ "--master-w": `${listW.width}px`, "--key-w": `${keyW}ch` } as CSSProperties} data-pane data-active={pane === "list"} aria-label={t("Ticket list")}>
              <div className="scroll tk-list">
                {making.length > 0 && (
                  <div>
                    <div className="group-head">
                      <span>{t("tickets|Creating")}</span>
                      <span className="mono">{making.length}</span>
                    </div>
                    <div className="col" style={{ gap: 1 }}>
                      {making.map((r) => (
                        <button key={r.id} className="item-btn tk-row" aria-pressed={r.id === run?.id} onClick={() => { show(r.id); setPane("detail"); }}>
                          <span className="spinner" aria-hidden="true" />
                          <span className="mono tk-row-key faint">{t("New")}</span>
                          <span className="tk-row-title">{r.vars.title}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {grouped.map((g) => (
                  <div key={g.id || "none"}>
                    <div className="group-head" data-who={by === "person" || undefined}>
                      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {by === "person" && <Assignee name={g.id} picture={g.items[0]?.assigneeAvatar} decorative />}
                        {g.label}
                      </span>
                      <span className="mono">{g.items.length}</span>
                    </div>
                    <div className="col" style={{ gap: 1 }}>
                      {g.subs.map((s) => (
                        <Fragment key={s.who}>
                          {s.who && (
                            <div className="tk-who-head">
                              <Assignee name={s.who} picture={s.items[0]?.assigneeAvatar} decorative />
                              <span className="ellipsis">{assigneeName(s.who)}</span>
                              <span className="mono">{s.items.length}</span>
                            </div>
                          )}
                          {s.items.map((x) => (
                            <TicketRow
                              key={x.key}
                              x={x}
                              active={x.key === tk?.key}
                              fresh={unread.includes(x.key)}
                              branch={branchOf(x)}
                              suggested={!!suggestions[x.key] && !x.release}
                              onPick={() => {
                                setSel(x.key);
                                show(undefined);
                                setPane("detail");
                              }}
                            />
                          ))}
                        </Fragment>
                      ))}
                    </div>
                  </div>
                ))}
                {grouped.length === 0 &&
                  !making.length &&
                  (all.length ? (
                    <div className="tk-none">
                      <strong>{term ? t("No tickets match “{search}”.", { search: search.trim() }) : t("No tickets match these filters.")}</strong>
                      <p className="hint">{emptyHint(!!term, mine, !!(sprint && (jira || cycles)), shown === "all" ? undefined : shown)}</p>
                      <div className="row wrap">
                        {term && <button className="btn btn-sm" onClick={() => setSearch("")}>{t("Clear search")}</button>}
                        {mine && <button className="btn btn-sm" onClick={() => setMine(false)}>{term ? t("Search everyone's tickets") : t("Show everyone's tickets")}</button>}
                        {shown !== "all" && <button className="btn btn-sm" onClick={() => setPlace("all")}>{t("Show all trackers")}</button>}
                      </div>
                    </div>
                  ) : (
                    <div className="tk-none">
                      <p>{t("No open tickets from {trackers}. Check the query in its settings.", { trackers: list((q.data?.sources ?? []).map((s) => SRC[s as keyof typeof SRC])) })}</p>
                      <div className="row">
                        <button className="btn btn-sm" onClick={settings}>{t("Open settings")}</button>
                      </div>
                    </div>
                  ))}
              </div>
            </section>
            <Resizer pane={listW} label={t("Resize ticket list")} />
            <main className="detail tk-detail" data-pane data-active={pane === "detail"} {...swipeProps((dir) => dir < 0 && setPane("list"))}>
              {run?.status === "pending" ? (
                <EmptyState busy icon="ticket" title={t("Creating ticket")}>
                  <strong>{run.vars.title}</strong>
                  <br />
                  {run.vars.branch
                    ? tx("Gitnetix sends it to {tracker} and links it to {branch}. It opens here once created.", { tracker: SRC[run.vars.source as keyof typeof SRC] ?? run.vars.source, branch: <span className="mono">{run.vars.branch}</span> })
                    : t("Gitnetix sends it to {tracker}. It opens here once created.", { tracker: SRC[run.vars.source as keyof typeof SRC] ?? run.vars.source })}
                </EmptyState>
              ) : missing ? (
                <EmptyState
                  icon="ticket"
                  title={tx("Ticket {key} doesn't exist", { key: <span className="mono">{key}</span> })}
                  action={
                    <button className="btn btn-primary btn-md" onClick={() => openNewTicket({ projectId: pid, branch: missingFrom?.name })}>
                      {missingFrom ? t("Create ticket from branch…") : t("New ticket…")}
                    </button>
                  }
                >
                  {missingFrom ? (
                    tx("The ticket you tried to open is in none of your trackers, yet {branch} points to it. Want to create a ticket for this branch?", { branch: <span className="mono">{missingFrom.name}</span> })
                  ) : (
                    t("The ticket you tried to open is in none of your trackers. Want to create one?")
                  )}
                </EmptyState>
              ) : tk ? (
                <TicketDetail
                  t={tk}
                  home={home(tk)}
                  branch={branchOf(tk)}
                  pr={prOf(tk)}
                  releases={open.map((r) => ({ version: r.version, label: `${label(r.version)} · ${releaseTagLabel(r.tag)}`, branch: r.branch, tag: r.tag }))}
                  shipped={ov?.releases.find((r) => r.version === tk.release && !r.open)?.version}
                  suggestion={!tk.release ? suggestions[tk.key] : undefined}
                  onRelease={(v) => setRel.mutate({ projectId: pid, key: tk.key, release: v })}
                  onDismiss={() => {
                    const n = { ...suggestions };
                    delete n[tk.key];
                    setSuggestions(n);
                  }}
                />
              ) : visible.length ? (
                <EmptyState icon="ticket" title={t("No ticket selected")}>{t("Pick one from the list to see its details and start a branch from it.")}</EmptyState>
              ) : null}
            </main>
          </div>
        </>
      )}
    </>
  );
}

/** Why the filtered list shows nothing, a whole sentence per case: `search` when one is typed, `mine` with Mine on, `sprint`
 * with the active sprint or cycle on, `place` the tracker picked. */
function emptyHint(search: boolean, mine: boolean, sprint: boolean, place?: string) {
  if (search) {
    if (mine && sprint) return place ? t("Search reads keys and titles of your tickets in the active sprint or cycle in {place}.", { place }) : t("Search reads keys and titles of your tickets in the active sprint or cycle.");
    if (mine) return place ? t("Search reads keys and titles of your tickets in {place}.", { place }) : t("Search reads keys and titles of your tickets.");
    if (sprint) return place ? t("Search reads keys and titles in the active sprint or cycle in {place}.", { place }) : t("Search reads keys and titles in the active sprint or cycle.");
    return place ? t("Search reads keys and titles in {place}.", { place }) : t("Search reads keys and titles.");
  }
  if (mine && sprint) return place ? t("Nothing left of your tickets in the active sprint or cycle in {place}.", { place }) : t("Nothing left of your tickets in the active sprint or cycle.");
  if (mine) return place ? t("Nothing left of your tickets in {place}.", { place }) : t("Nothing left of your tickets.");
  if (sprint) return place ? t("Nothing left in the active sprint or cycle in {place}.", { place }) : t("Nothing left in the active sprint or cycle.");
  return place ? t("Nothing left in {place}.", { place }) : t("Nothing left.");
}

/** A row of the list: status ring, key, title, then priority. Who has it shows in the heading above. `fresh`: news not
 * opened yet, a red dot before the title. */
function TicketRow({ x, active, fresh, branch, suggested, onPick }: { x: Ticket; active: boolean; fresh: boolean; branch?: BranchView; suggested: boolean; onPick: () => void }) {
  return (
    <button className="item-btn tk-row" aria-pressed={active} onClick={onPick}>
      <TicketRing t={x} />
      <span className="mono tk-row-key">{x.key}</span>
      <span className="tk-row-title">
        {fresh && <NewDot tip={t("New ticket. Open it to clear the dot.")} />}
        <AgentDot b={branch} />
        {x.title}
      </span>
      <span className="sr-only">{x.statusLabel || STATUS()[x.status]}</span>
      {suggested && <Icon name="sparkle" size={11} className="c-acc" />}
      <Prio t={x} bare />
    </button>
  );
}

type Rel = { version: string; label: string; branch: string; tag: string };

/**
 * After a change to ticket `key`: `fn`'s new values at once, then the ticket read again from its tracker. Both go in the
 * project's lists and in the ticket's own cache, which holds a ticket opened from outside the filtered list. The lists are
 * not searched again: Jira's search lags a few seconds behind a change, and would put the old values back.
 */
const edited = (qc: QueryClient, pid: string | undefined, key: string, fn?: (x: Ticket) => Ticket) => {
  const put = (f: (x: Ticket) => Ticket) => {
    qc.setQueriesData<{ tickets: Ticket[] }>({ queryKey: ["tickets", pid] }, (d) => d && { ...d, tickets: d.tickets.map((x) => (x.key === key ? f(x) : x)) });
    qc.setQueriesData<Ticket | null>({ queryKey: ["ticket", pid] }, (x) => (x?.key === key ? f(x) : x));
  };
  if (fn) put(fn);
  // Reads started before the change would land with the old values.
  void qc.cancelQueries({ queryKey: ["tickets", pid] });
  void qc.cancelQueries({ queryKey: ["ticket", pid] });
  rpc<Ticket | null>("tickets.get", { projectId: pid, key }).then((fresh) => fresh && put(() => fresh), () => {});
};

/** The ticket as a page: its title and fields, then what it says, its files and comments; beside it, its way to a release. */
function TicketDetail({
  t: tk,
  home,
  branch,
  pr,
  releases,
  shipped,
  suggestion,
  onRelease,
  onDismiss,
}: {
  t: Ticket;
  home?: string;
  branch?: BranchView;
  pr?: PrSummary;
  releases: Rel[];
  shipped?: string;
  suggestion?: Suggestion;
  onRelease: (v: string) => void;
  onDismiss: () => void;
}) {
  const nav = useNav();
  const prefs = useProjectPrefs(nav.projectId);
  // Only GitHub's Markdown holds HTML; the other trackers' show their pictures, and any tag stays text.
  const github = tk.source === "github";
  const media = prefs.dialogs.prMedia;
  const comments = useTicketComments(tk);
  // Pictures behind the tracker's sign-in load through the app, once the project allows pictures.
  const pictures = useMemo(
    () => ({ key: `${tk.source}:${tk.conn}:${tk.id}`, load: (url: string) => rpc<string>("tickets.picture", { source: tk.source, conn: tk.conn, id: tk.id, url }) }),
    [tk.source, tk.conn, tk.id],
  );
  const hasPictures = (text: string, doc?: AdfNode) => (doc ? JSON.stringify(doc).includes('"type":"media') : (github ? MEDIA : PICTURES).test(text));
  const ask = <MediaAsk html={github} onShow={() => prefs.setDialogs({ prMedia: true })} />;
  const descHidden = !media && hasPictures(tk.description, tk.doc);
  const commentsHidden = !media && !descHidden && (comments.data ?? []).some((c) => [c, ...c.replies].some((r) => hasPictures(r.body, r.doc)));
  const statuses = useTicketStatuses(tk);
  const setStatus = useAction<unknown, { source: string; conn: string; id: string; to: string; name: string }>("tickets.setStatus", {
    success: t("Status changed"),
    patch: (qc, v) => edited(qc, nav.projectId, tk.key, (x) => ({ ...x, statusLabel: v.name })),
  });
  const fields = useTicketFields(tk);
  const f = fields.data;
  const nameOf = (list: FieldOption[] = [], id?: string) => list.find((o) => o.id === id)?.name;
  const setFields = useAction<unknown, Edit & { source: string; conn: string; id: string }>("tickets.setFields", {
    success: t("Saved in {tracker}", { tracker: SRC[tk.source] }),
    patch: (qc, v) =>
      edited(qc, nav.projectId, tk.key, (x) => ({
        ...x,
        priority: v.priority ? nameOf(f?.priorities, v.priority) ?? x.priority : x.priority,
        kind: v.kind ? nameOf(f?.types, v.kind) ?? x.kind : x.kind,
        labels: v.labels ? v.labels.map((id) => nameOf(f?.labels, id) ?? id) : x.labels,
        ...v.shown,
      })),
  });
  const assignees = useTicketAssignees(tk);
  const setAssignee = useAction<unknown, { source: string; conn: string; id: string; to: string; name: string }>("tickets.setAssignee", {
    success: t("Assignee changed"),
    patch: (qc, v) => edited(qc, nav.projectId, tk.key, (x) => ({ ...x, assignee: v.name })),
  });
  const edit = (e: Edit) => setFields.mutate({ source: tk.source, conn: tk.conn, id: tk.id, ...e });
  const busy = (k: keyof Edit) => (setFields.isPending && setFields.variables?.[k] !== undefined ? t("Saving…") : undefined);
  const rel = releases.find((r) => r.version === tk.release);
  const done = tk.criteria.filter((c) => c.done).length;
  const source = media ? pictures : null;
  const tracked = tk.source === "jira" || tk.source === "linear";
  const cycle = tk.source === "linear" ? t("Cycle") : t("Sprint");
  const parentText = tk.parentKey ? `${tk.parentKey} ${tk.parentTitle ?? ""}`.trim() : undefined;
  const parent = tk.parentKey ? (
    <>
      <span className="mono faint">{tk.parentKey}</span>
      <span className="ellipsis">{tk.parentTitle}</span>
    </>
  ) : (
    <span className="faint">{t("No parent")}</span>
  );
  const link = (href: string | undefined, title: string, text: ReactNode) =>
    href ? (
      <a className="ellipsis" href={href} title={title} onClick={(e) => { e.preventDefault(); openExternal(href); }}>{text}</a>
    ) : (
      <span className="faint">{t("None")}</span>
    );
  return (
    <div className="tk-page">
      <div className="tk-read">
        <div className="tk-col">
          <header className="tk-head">
            <h1>{tk.title}</h1>
            <div className="tk-open">
              <button className="btn btn-sm" data-tip={t("Rewrite its title and description, with AI or by hand")} onClick={() => nav.projectId && openNewTicket({ projectId: nav.projectId, edit: { key: tk.key, source: tk.source } })}>
                <Icon name="edit" size={11} />
                {t("Edit")}
              </button>
              {tk.url && (
                <>
                  <button className="btn btn-sm" onClick={() => openExternal(tk.url)}>
                    <Icon name="external" size={11} />
                    {t("Open in {tracker}", { tracker: SRC[tk.source] })}
                  </button>
                  <button className="btn btn-sm btn-icon" aria-label={t("Copy {tracker} link", { tracker: SRC[tk.source] })} data-tip={t("Copy {tracker} link", { tracker: SRC[tk.source] })} onClick={() => copyToClipboard(tk.url)}>
                    <Icon name="copy" size={12} />
                  </button>
                </>
              )}
            </div>
            <div className="tk-props">
              <span className="mono faint tk-key">{tk.key}</span>
              <FieldMenu
                id="tk-status"
                label={t("Status")}
                lead={<TicketRing t={tk} />}
                mark={(o) => <Ring status={o.status} />}
                current={tk.statusLabel || STATUS()[tk.status]}
                options={statuses.data ?? []}
                busy={setStatus.isPending ? t("Moving to {status}…", { status: setStatus.variables?.name ?? "" }) : undefined}
                onPick={(to) => setStatus.mutate({ source: tk.source, conn: tk.conn, id: tk.id, to, name: statuses.data?.find((o) => o.id === to)?.name ?? "" })}
              />
              {tracked && f?.priorities.length ? (
                <FieldMenu id="tk-priority" label={t("Priority")} lead={<Prio t={tk} bare />} mark={(o) => <PrioOption name={o.name} />} current={tk.priority || t("No priority")} options={f.priorities} busy={busy("priority")} onPick={(priority) => edit({ priority })} />
              ) : (
                <Prio t={tk} />
              )}
              {tk.source === "jira" && f?.types.length ? (
                <FieldMenu id="tk-type" label={t("Type")} current={tk.kind} options={f.types} busy={busy("kind")} onPick={(kind) => edit({ kind })} />
              ) : (
                <span className="tk-kind">{tk.kind}</span>
              )}
              {tk.source === "linear" && (
                <PickMany
                  id="tk-labels"
                  label={t("Labels")}
                  value={tk.labels ?? []}
                  options={f?.labels ?? []}
                  loading={fields.isLoading}
                  saving={!!busy("labels")}
                  none={t("No labels")}
                  empty={t("No labels in this team")}
                  search={t("Filter labels")}
                  missing={t("Couldn't find every label in Linear, nothing changed")}
                  onSave={(labels) => edit({ labels })}
                />
              )}
              <FieldMenu
                id="tk-assignee"
                label={t("Assignee")}
                lead={<Assignee name={tk.assignee} picture={tk.assigneeAvatar} decorative />}
                mark={(o) => <Assignee name={o.id === UNASSIGN ? NOBODY : o.name} decorative />}
                current={assigneeName(tk.assignee)}
                options={[...(assignees.data ?? []), { id: UNASSIGN, name: t("Unassigned") }]}
                busy={setAssignee.isPending ? (setAssignee.variables?.name === NOBODY ? t("Unassigning…") : t("Assigning to {name}…", { name: setAssignee.variables?.name ?? "" })) : undefined}
                onPick={(id) => setAssignee.mutate({ source: tk.source, conn: tk.conn, id: tk.id, to: id === UNASSIGN ? "" : id, name: assignees.data?.find((o) => o.id === id)?.name ?? NOBODY })}
              />
            </div>
          </header>
          <div className="tk-body">
            <section className="section tk-desc">
              <h2 className="sr-only">{t("Description")}</h2>
              {descHidden && ask}
              <PictureSource.Provider value={source}>
                {tk.doc ? (
                  <Adf doc={tk.doc} />
                ) : tk.description ? (
                  <Markdown text={tk.description} html={media && (github || "pictures")} breaks={github} />
                ) : (
                  <p className="muted" style={{ margin: 0 }}>{t("No description.")}</p>
                )}
              </PictureSource.Provider>
            </section>
            {tk.criteria.length > 0 && !tk.doc && (
              <section className="section">
                <h2>{t("Acceptance criteria")} <span className="mono">{t("{done} of {total}", { done, total: tk.criteria.length })}</span></h2>
                <ul className="tk-criteria">
                  {tk.criteria.map((c, i) => (
                    <li key={i}>
                      <span className="tk-ring" data-status={c.done ? "done" : "todo"} aria-hidden="true" />
                      <span className={c.done ? "muted" : ""}>{c.text}</span>
                      <span className="sr-only">{c.done ? t("(done)") : t("(not done)")}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <TicketFiles key={`${tk.source}:${tk.id}`} t={tk} pictures={media} />
            <PictureSource.Provider value={source}>
              <TicketComments t={tk} name={SRC[tk.source]} html={media && (github || "pictures")} ask={commentsHidden && ask} />
            </PictureSource.Provider>
          </div>
        </div>
      </div>
      <aside className="tk-side" aria-label={t("Work")}>
        <h2 className="label">{t("Work")}</h2>
        <WorkLine t={tk} home={home} branch={branch} pr={pr} rel={rel} shipped={shipped} suggestion={suggestion} onRelease={onRelease} onDismiss={onDismiss} />
        <dl className="tk-kvs">
          <div>
            <dt><label htmlFor="tk-rel">{t("Release")}</label></dt>
            <dd>
              <MenuChoice id="tk-rel" className="select menu-select" label={t("Release")} value={rel ? tk.release : ""} options={[...releases.map((r) => ({ value: r.version, label: r.label })), { value: "", label: t("Unplanned") }]} onChange={onRelease} />
            </dd>
          </div>
          {tk.source === "jira" && (
            <div>
              <dt><label htmlFor="tk-fix">{t("Fix versions")}</label></dt>
              <dd><FixVersions t={tk} /></dd>
            </div>
          )}
          {tracked && (tk.sprint || f?.sprint) && (
            <div>
              <dt><label htmlFor="tk-sprint">{cycle}</label></dt>
              <dd>
                {f?.sprint !== false ? (
                  <PickOne
                    t={tk}
                    kind="sprints"
                    id="tk-sprint"
                    label={cycle}
                    value={tk.sprint ?? ""}
                    current={tk.sprint ? <span className="ellipsis">{tk.sprint}</span> : <span className="faint">{tk.source === "linear" ? t("No cycle") : t("No sprint")}</span>}
                    tip={tk.sprint}
                    none={tk.source === "linear" ? t("No cycle") : t("Backlog, no sprint")}
                    empty={tk.source === "linear" ? t("No open cycles") : t("No open sprints")}
                    saving={!!busy("sprint")}
                    onPick={(c) => edit({ sprint: c?.id ?? "", shown: { sprint: c?.name ?? "" } })}
                  />
                ) : (
                  <span className="ellipsis">{tk.sprint}</span>
                )}
              </dd>
            </div>
          )}
          {tracked && (
            <div>
              <dt><label htmlFor="tk-parent">{t("ticket|Parent")}</label></dt>
              <dd className="tk-parent">
                {f?.parent !== false ? (
                  <PickOne
                    t={tk}
                    kind="parents"
                    id="tk-parent"
                    label={t("ticket|Parent")}
                    value={tk.parentKey ?? ""}
                    current={parent}
                    tip={parentText}
                    none={t("No parent")}
                    empty={t("No open issue can be its parent")}
                    saving={!!busy("parent")}
                    onPick={(c) => edit({ parent: c?.id ?? "", shown: { parentKey: c?.key ?? "", parentTitle: c?.name ?? "", parentUrl: "" } })}
                  />
                ) : (
                  <span className="menu-lead" data-tip={parentText} data-tip-overflow>{parent}</span>
                )}
                {tk.parentKey && tk.parentUrl && (
                  <button className="btn btn-sm btn-icon" aria-label={t("Open {name} in {tracker}", { name: tk.parentKey, tracker: SRC[tk.source] })} data-tip={t("Open {name} in {tracker}", { name: tk.parentKey, tracker: SRC[tk.source] })} onClick={() => openExternal(tk.parentUrl!)}>
                    <Icon name="external" size={12} />
                  </button>
                )}
              </dd>
            </div>
          )}
          {tk.source === "linear" && (
            <div>
              <dt>{t("Project")}</dt>
              <dd>{link(tk.projectName && tk.projectUrl, t("Open {name} in {tracker}", { name: tk.projectName ?? "", tracker: "Linear" }), tk.projectName)}</dd>
            </div>
          )}
          {tk.source === "jira" && (tk.timeEstimate || f?.estimate) && (
            <div>
              <dt><label htmlFor="tk-estimate">{t("Estimate")}</label></dt>
              <dd>{f?.estimate !== false ? <Estimate key={`${tk.key}:${tk.timeEstimate}`} value={tk.timeEstimate ?? ""} saving={!!busy("estimate")} onSave={(estimate) => edit({ estimate, shown: { timeEstimate: estimate } })} /> : tk.timeEstimate}</dd>
            </div>
          )}
          {tk.source === "jira" && (
            <div>
              <dt>{t("Time left")}</dt>
              <dd className={tk.timeRemaining ? "" : "faint"}>{tk.timeRemaining || t("Not estimated")}</dd>
            </div>
          )}
          <div>
            <dt>{t("Tracker")}</dt>
            <dd className="muted">{tk.whereLabel}</dd>
          </div>
        </dl>
      </aside>
    </div>
  );
}

/**
 * The ticket's way to a release, as stations down a line: the ticket, its branch, pull request, release and shipping.
 * White up to where it stands, the next station outlined, the ones after dashed; each holds what can be done there.
 */
function WorkLine({
  t: tk,
  home,
  branch,
  pr,
  rel,
  shipped,
  suggestion,
  onRelease,
  onDismiss,
}: {
  t: Ticket;
  home?: string;
  branch?: BranchView;
  pr?: PrSummary;
  rel?: Rel;
  shipped?: string;
  suggestion?: Suggestion;
  onRelease: (v: string) => void;
  onDismiss: () => void;
}) {
  const nav = useNav();
  const qc = useQueryClient();
  const { label } = useTagV(nav.projectId);
  const activity = useTicketActivity(tk).data;
  // The AI dialog open on the branch's work.
  const [ai, setAi] = useState<"check" | "update">();
  const bare = branch?.ahead === 0;
  const go = (then: () => void) => () => {
    if (tk.branchProject) nav.setProject(tk.branchProject);
    then();
  };
  const reached = [true, !!tk.branch, !!pr && pr.state !== "closed", !!shipped, !!shipped];
  const next = reached.indexOf(false);
  const stop = (i: number) => (next === -1 || i < next ? { "data-on": true } : i === next ? { "data-next": true } : { "data-later": true });
  const line = (i: number) => (next === -1 || i + 1 < next ? "on" : i + 1 > next ? "later" : undefined);
  const station = (i: number, name: string, body: ReactNode, big?: boolean) => (
    <li className="tk-stn" data-link={i < 4 ? line(i) : undefined}>
      <span className="tk-stop" {...stop(i)} data-big={big || undefined} />
      <div className="tk-stn-body">
        <span className="label" data-on={reached[i] || undefined}>{name}</span>
        {body}
      </div>
    </li>
  );
  const kind = /bug|fix/i.test(tk.kind) ? "fix" : "feat";
  const status = tk.statusLabel || STATUS()[tk.status];
  return (
    <ol className="tk-work">
      {station(
        0,
        t("Ticket"),
        <>
          <span className="tk-stn-text">
            {activity?.statusAt ? t("{status} {duration}", { status, duration: lasted(activity.statusAt) }) : status}
          </span>
          {activity?.createdAt && (
            <span className="tk-stn-meta">
              {activity.createdBy ? t("Opened {ago} by {author}", { ago: ago(activity.createdAt), author: activity.createdBy }) : t("Opened {ago}", { ago: ago(activity.createdAt) })}
            </span>
          )}
        </>,
      )}
      {station(
        1,
        t("Branch"),
        tk.branch ? (
          <>
            <span className="mono tk-stn-name">
              {tk.branch}
              {home && <span className="faint"> {t("in {project}", { project: home })}</span>}
            </span>
            {branch && (
              <span className="tk-stn-meta">
                {[tn(branch.ahead, "{n} commit", "{n} commits"), branch.wip > 0 && tn(branch.wip, "WIP {n} file", "WIP {n} files"), branch.parent && t("off {parent}", { parent: branch.parent })].filter(Boolean).join(" · ")}
              </span>
            )}
            {branch?.running ? (
              <span className="tk-stn-meta">
                <span className="pulse glow-dot" />
                <span className="glow-working"><span>{t("An agent is working on it")}</span></span>
              </span>
            ) : branch?.waiting ? (
              <span className="tk-stn-meta c-warn"><span className="pulse map-wait" />{t("An agent waits for you")}</span>
            ) : null}
            <span className="tk-stn-acts">
              <button className="btn btn-sm btn-primary" onClick={go(() => { nav.selectBranch(tk.branch!); nav.go({ name: "workspace" }); })}>{t("Go to branch")}</button>
            </span>
            <span className="tk-stn-acts">
              <button className="btn btn-sm" disabled={bare} data-tip={bare ? t("No commits on it yet") : t("AI reads the ticket and the branch's changes, and says which acceptance criteria they seem to meet")} onClick={() => setAi("check")}>
                <Icon name="sparkle" size={11} />
                {t("Check criteria")}
              </button>
              <button className="btn btn-sm" disabled={bare} data-tip={bare ? t("No commits on it yet") : t("AI brings the ticket up to date with the branch's work. You review it before it is saved")} onClick={() => setAi("update")}>
                <Icon name="sparkle" size={11} />
                {t("Update ticket")}
              </button>
            </span>
          </>
        ) : (
          <>
            <span className="tk-stn-text">{t("No branch yet")}</span>
            <span className="tk-stn-meta">{rel ? t("Branches off {branch}. AI names the branch from this ticket.", { branch: rel.branch }) : t("Pick a release first, or choose one when you start. AI names the branch from this ticket.")}</span>
            <span className="tk-stn-acts">
              <button className="btn btn-sm btn-primary" onClick={() => nav.openNewItem({ release: rel?.version, ticket: tk.key, description: tk.title, kind })}>
                <Icon name="plus" size={11} />
                {t("Start a branch")}
              </button>
            </span>
          </>
        ),
      )}
      {station(
        2,
        t("Pull request"),
        !tk.branch ? (
          <span className="tk-stn-meta faint">{t("Opens from the branch")}</span>
        ) : pr ? (
          <>
            <span className="tk-stn-text"><span className="mono">#{pr.number}</span> · {PR_STATE()[pr.state]}</span>
            <span className="tk-stn-acts">
              <button className="btn btn-sm" onClick={go(() => nav.go({ name: "prs", number: pr.number }))}>{t("view|Open pull request")}</button>
            </span>
          </>
        ) : (
          <span className="tk-stn-acts">
            <button className="btn btn-sm" onClick={go(() => nav.go({ name: "prs" }))}>{t("Pull requests")}</button>
          </span>
        ),
      )}
      {station(
        3,
        t("Release"),
        shipped ? (
          <span className="tk-stn-text">{label(shipped)}</span>
        ) : rel ? (
          <>
            <span className="tk-stn-num">
              {rel.version}
              <span className="tag">{releaseTagLabel(rel.tag)}</span>
            </span>
            <span className="tk-stn-meta mono">{rel.branch}</span>
          </>
        ) : suggestion ? (
          <div className="col note-box tk-suggest">
            <span className="row" style={{ gap: 6, fontWeight: 500 }}>
              <Icon name="sparkle" size={12} className="c-acc" />
              {suggestion.kind === "fix" ? t("Suggested: a fix in {release}", { release: label(suggestion.release) }) : t("Suggested: a feature in {release}", { release: label(suggestion.release) })}
            </span>
            <span className="muted">{suggestion.reason}</span>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn btn-sm" onClick={onDismiss}>{t("Dismiss")}</button>
              <button className="btn btn-sm btn-primary" onClick={() => onRelease(suggestion.release)}>{t("Accept")}</button>
            </div>
          </div>
        ) : (
          <span className="tk-stn-meta">{t("Unplanned · pick one below")}</span>
        ),
        true,
      )}
      {station(4, t("ticket|Shipped"), <span className={shipped ? "tk-stn-meta" : "tk-stn-meta faint"}>{shipped ? t("In {release}", { release: label(shipped) }) : t("Not yet")}</span>)}
      {ai && nav.projectId && tk.branch && (ai === "check" ? (
        <CheckCriteria t={tk} projectId={nav.projectId} tracker={SRC[tk.source]} wip={!!branch?.wip} onClose={() => setAi(undefined)} />
      ) : (
        <UpdateTicket t={tk} projectId={nav.projectId} tracker={SRC[tk.source]} wip={!!branch?.wip} onClose={() => setAi(undefined)} onSaved={(title) => edited(qc, nav.projectId, tk.key, (x) => ({ ...x, title }))} />
      ))}
    </ol>
  );
}

/** `shown`: what the ticket shows until the list comes back from the tracker; the engine ignores it. */
type Edit = { priority?: string; kind?: string; labels?: string[]; sprint?: string; parent?: string; estimate?: string; shown?: Partial<Ticket> };

/** A field's menu: its current value, then the others to switch to; `busy` stands in for the value while it saves. `lead`: its
 * mark (status ring, priority bars) inside the menu, before the value. */
type FieldOpt = { id: string; name: string; status?: Ticket["status"] };
/** `mark`: each other option's mark in the menu, as `lead` is the current value's. */
function FieldMenu({ id, label, lead, mark, current, options, busy, onPick }: { id: string; label: string; lead?: ReactNode; mark?: (o: FieldOpt) => ReactNode; current: string; options: FieldOpt[]; busy?: string; onPick: (id: string) => void }) {
  return (
    <MenuChoice
      id={id}
      lead={lead}
      className="select menu-select"
      label={label}
      value=""
      options={[{ value: "", label: busy ?? current, lead }, ...options.filter((o) => o.name !== current).map((o) => ({ value: o.id, label: o.name, lead: mark?.(o) }))]}
      onChange={(v) => v && onPick(v)}
    />
  );
}

/**
 * One sprint, cycle or parent, read when its menu opens, or none (`onPick()`). `value`: the name of the ticket's sprint
 * or its parent's key, to tick it; `current` shows it on the button, `tip` in full when the button cuts it.
 */
function PickOne(p: { t: Ticket; kind: "sprints" | "parents"; id: string; label: string; value: string; current: ReactNode; tip?: string; none: string; empty: string; saving: boolean; onPick: (c?: Choice) => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const q = useTicketChoices(p.t, p.kind, !!menu);
  const list = q.data ?? [];
  const tick = <Icon name="check" size={13} />;
  const note = (text: string) => ({ id: "note", label: text, icon: null, disabled: true, run: () => {} });
  return (
    <>
      <button
        id={p.id}
        className="select menu-select"
        aria-haspopup="menu"
        aria-label={p.label}
        data-tip={p.tip}
        data-tip-overflow
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.left, y: r.bottom + 2 });
        }}
      >
        <span className="menu-lead">{p.saving ? t("Saving…") : p.current}</span>
        <Icon name="chevronDown" size={10} />
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={p.label}
          search={list.length > SEARCH_ABOVE ? (p.kind === "parents" ? t("Filter by key or title") : t("Filter by name")) : undefined}
          onClose={() => setMenu(null)}
          items={
            q.isLoading
              ? [note(t("Loading…"))]
              : q.error
                ? [note(q.error.message)]
                : [
                    ...(list.length ? [] : [note(p.empty)]),
                    ...list.map((c) => {
                      const on = (c.key || c.name) === p.value;
                      return {
                        id: c.id,
                        label: c.key ? <span className="menu-lead"><span className="mono faint">{c.key}</span><span className="ellipsis">{c.name}</span></span> : c.name,
                        text: c.key ? `${c.key} ${c.name}` : c.name,
                        icon: null,
                        hint: on ? tick : c.note && <span className="faint">{c.note}</span>,
                        run: () => !on && p.onPick(c),
                      };
                    }),
                    "sep" as const,
                    { id: "\0none", label: p.none, icon: null, hint: !p.value && tick, run: () => p.value && p.onPick() },
                  ]
          }
        />
      )}
    </>
  );
}

/** The Jira original estimate as Jira writes it ("2d 4h"), saved on Enter or when it loses focus; Escape puts it back. */
function Estimate({ value, saving, onSave }: { value: string; saving: boolean; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const save = () => {
    const v = draft.trim();
    if (!v) setDraft(value);
    else if (v !== value) onSave(v);
  };
  return (
    <input
      id="tk-estimate"
      className="input"
      value={saving ? t("Saving…") : draft}
      disabled={saving}
      placeholder={t("Not estimated, e.g. 2d 4h")}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !composing(e)) e.currentTarget.blur();
        if (e.key === "Escape") setDraft(value);
      }}
    />
  );
}

type Pick = { id: string; name: string; label?: ReactNode; group?: string };

/**
 * Several of `options` toggled in a menu that stays open, saved when it closes; one per `group`, as Linear label groups allow.
 * `value`: the names the ticket lists; `none`: what the button shows without any.
 */
function PickMany(p: { id: string; label: string; value: string[]; options: Pick[]; loading: boolean; saving: boolean; none: string; empty: string; search: string; missing: string; onSave: (ids: string[]) => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const groupOf = (n: string) => p.options.find((o) => o.name === n)?.group;

  const close = () => {
    setMenu(null);
    if (draft.length === p.value.length && draft.every((n) => p.value.includes(n))) return;
    const ids = draft.map((n) => p.options.find((o) => o.name === n)?.id);
    // One missing from the list would be dropped from the ticket.
    if (ids.some((id) => !id)) return toast(p.missing, "error");
    p.onSave(ids as string[]);
  };
  const shown = (menu ? draft : p.value).join(", ");
  const toggle = (o: Pick) => setDraft((d) => (d.includes(o.name) ? d.filter((n) => n !== o.name) : [...d.filter((n) => !o.group || groupOf(n) !== o.group), o.name]));

  return (
    <>
      <button
        id={p.id}
        className="select menu-select"
        aria-haspopup="menu"
        aria-label={p.label}
        data-tip={shown}
        data-tip-overflow
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setDraft(p.value);
          setMenu({ x: r.left, y: r.bottom + 2 });
        }}
      >
        <span className="ellipsis">{p.saving ? t("Saving…") : shown || p.none}</span>
        <Icon name="chevronDown" size={10} />
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={p.label}
          search={p.options.length > SEARCH_ABOVE ? p.search : undefined}
          onClose={close}
          items={
            p.loading
              ? [{ id: "loading", label: t("Loading…"), icon: null, disabled: true, run: () => {} }]
              : p.options.length === 0
                ? [{ id: "none", label: p.empty, icon: null, disabled: true, run: () => {} }]
                : p.options.flatMap((o, i) => [
                    ...(o.group && o.group !== p.options[i - 1]?.group ? [{ heading: o.group }] : []),
                    { id: o.id, label: o.label ?? o.name, text: o.name, icon: null, keep: true, hint: draft.includes(o.name) && <Icon name="check" size={13} />, run: () => toggle(o) },
                  ])
          }
        />
      )}
    </>
  );
}

/** Jira fix versions, toggled in a menu that stays open and saved when it closes. */
function FixVersions({ t: tk }: { t: Ticket }) {
  const nav = useNav();
  const versions = useFixVersions(tk);
  const save = useAction<unknown, { id: string; key: string; versions: string[] }>("jira.setFixVersions", {
    invalidate: [["overview", nav.projectId]],
    success: t("Fix versions changed"),
    patch: (qc, v) => edited(qc, nav.projectId, tk.key, (x) => ({ ...x, fixVersions: v.versions.map((id) => versions.data?.find((o) => o.id === id)?.name ?? id) })),
  });
  const fix = tk.fixVersions ?? [];
  // Archived versions only when the ticket still has them, as in Jira.
  const offered = (versions.data ?? []).filter((v) => !v.archived || fix.includes(v.name));
  return (
    <PickMany
      id="tk-fix"
      label={t("Fix versions")}
      value={fix}
      options={offered.map((v) => ({ id: v.id, name: v.name, label: v.released ? t("{version} (released)", { version: v.name }) : v.name }))}
      loading={versions.isLoading}
      saving={save.isPending}
      none={t("No fix versions")}
      empty={t("No versions in this project")}
      search={t("Filter versions")}
      missing={t("Couldn't find every fix version in the project, nothing changed")}
      onSave={(ids) => save.mutate({ id: tk.conn, key: tk.key, versions: ids })}
    />
  );
}
