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
import { lasted, plural } from "../lib/format";
import { useNav } from "../lib/nav";
import { openNewTicket, TRACKERS as SRC } from "../lib/newTicket";
import { useStored } from "../lib/stored";
import { copyToClipboard, toast } from "../lib/toast";
import { composing } from "../lib/keys";
import { markOpened, useUnread } from "../lib/useNews";

/** Each status's name, in the list's order: the work under way first, then what waits, then what's done. */
const STATUS: Record<Ticket["status"], string> = {
  progress: "In progress",
  review: "In review",
  ready: "Ready to merge",
  todo: "To do",
  done: "Done",
};
const PR_STATE = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };
const ADD = "\0add";
const NOBODY = "Unassigned";
/** A status as a station ring: empty to do, filling up through review, green once ready or done. `tip`: its name on hover. */
const Ring = ({ status, tip }: { status?: Ticket["status"]; tip?: string }) => <span className="tk-ring" data-status={status ?? "todo"} data-tip={tip} aria-hidden="true" />;
const TicketRing = ({ t }: { t: Ticket }) => <Ring status={t.status} tip={t.statusLabel || STATUS[t.status]} />;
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
const Prio = ({ t, bare }: { t: Ticket; bare?: boolean }) =>
  t.priority ? (
    <span className={prioClass(t.priorityRank)} data-tip={`Priority · ${t.priority}`}>
      <PrioMark rank={t.priorityRank} />
      {bare ? <span className="sr-only">{t.priority}</span> : t.priority}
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
    <span className="tk-nobody" {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": NOBODY, "data-tip": NOBODY })} />
  );
/** The assignee menu's option that leaves the ticket with nobody. */
const UNASSIGN = "\0nobody";
/** An agent on the ticket's branch: the working rainbow, or the warning dot while it waits. */
const AgentDot = ({ b }: { b?: BranchView }) =>
  b?.running ? <span className="pulse glow-dot" data-tip="An agent is working on its branch" /> : b?.waiting ? <span className="pulse map-wait" data-tip="An agent waits for you on its branch" /> : null;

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
    success: (r) => (r.length ? `AI suggested a release for ${plural(r.length, "ticket")}` : "Nothing to triage"),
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
  const order = Object.keys(STATUS) as Ticket["status"][];
  const who = (t: Ticket) => t.assignee || NOBODY;
  const people = [...new Set(visible.map(who))].sort((a, b) => +(a === NOBODY) - +(b === NOBODY) || a.localeCompare(b));
  const groupOf = (t: Ticket) => (by === "release" ? (open.some((r) => r.version === t.release) ? t.release : "") : by === "person" ? who(t) : t.status);
  const groups =
    by === "release"
      ? [...open.map((r) => ({ id: r.version, label: `${releaseTagLabel(r.tag)} · ${label(r.version)}` })), { id: "", label: "Unplanned" }]
      : by === "person"
        ? people.map((n) => ({ id: n, label: n }))
        : order.map((s) => ({ id: s, label: STATUS[s] }));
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
  const t = run?.status === "pending" || missing ? undefined : (listed ?? alone.data ?? (alone.isLoading ? undefined : visible[0]));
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
        <Header title="Tickets" hideWide />
        <div className="map-bar tk-bar">
          <h2 className="map-title hide-narrow">Tickets</h2>
        </div>
        <div className="body split">
          <section className="master" style={{ "--master-w": `${listW.width}px` } as CSSProperties} data-pane data-active aria-label="Ticket list" aria-busy="true">
            <p className="tk-sync"><span className="spinner" />Syncing tickets…</p>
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
        <Header title="Tickets" sub={ov?.project.name} hideWide />
        <div className="map-bar tk-bar">
          <h2 className="map-title hide-narrow">Tickets</h2>
          {ov && <span className="pr-where mono ellipsis hide-narrow">{ov.project.name}</span>}
        </div>
        <div className="empty-state">
          <span className="tk-mini" aria-hidden="true">
            {["Ticket", "Branch", "Pull request", "Release"].map((s) => (
              <span key={s}><span className="tk-stop" data-big={s === "Release" || undefined} />{s}</span>
            ))}
          </span>
          <h2>No ticket tracker connected</h2>
          <p>Connect Jira, Trello, Asana or Linear, or sign in to GitHub under Git providers for the issues of a GitHub repository, to see tickets here, plan them into releases and start a branch from one.</p>
          <button className="btn btn-primary btn-md" onClick={settings}>Connect a tracker</button>
        </div>
      </>
    );

  return (
    <>
      <Header
        title="Tickets"
        sub={[ov?.project.name, shown === "all" ? "" : shown].filter(Boolean).join(" · ")}
        hideWide
        onBack={pane === "detail" ? () => setPane("list") : undefined}
      />
      {q.error ? (
        <div className="page" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div style={{ maxWidth: 480, textAlign: "center" }}>
            <ErrorBox error={q.error} />
            <div className="row" style={{ marginTop: 14, justifyContent: "center" }}>
              <button className="btn" onClick={() => q.refetch()}><Busy on={q.isFetching}>Retry</Busy></button>
              <button className="btn btn-primary" onClick={settings}>Open settings</button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* The branch map's toolbar: the title, the filters, then search, sync and triage. The narrow detail pane goes without it. */}
          <div className="map-bar tk-bar" data-detail={pane === "detail" || undefined}>
            <h2 className="map-title hide-narrow">Tickets</h2>
            <MenuChoice
              className="select menu-select tk-trackers"
              label="Tracker"
              value={shown}
              mark={newsIn("all")}
              options={[
                { value: "all", label: `All trackers · ${counted.length}`, mark: newsIn("all") },
                ...places.map((p) => ({ value: p, label: `${p} · ${counted.filter((x) => x.place === p).length}`, mark: newsIn(p) })),
                { value: ADD, label: "Connect another tracker…" },
              ]}
              onChange={(v) => (v === ADD ? settings() : setPlace(v))}
            />
            <Seg<"mine" | "all">
              label="Whose tickets"
              value={mine ? "mine" : "all"}
              onChange={(v) => setMine(v === "mine")}
              options={[{ value: "mine", label: "Mine" }, { value: "all", label: "Everyone" }]}
            />
            {(jira || cycles) && (
              <button
                className="map-toggle"
                aria-pressed={sprint}
                data-tip={`${jira && cycles ? "Jira tickets in an open sprint and Linear issues in the active cycle" : jira ? "Jira tickets in an open sprint" : "Linear issues in the active cycle"}; hides the other trackers`}
                onClick={() => setSprint(!sprint)}
              >
                <span className="map-box" aria-hidden><Icon name="check" size={10} stroke={2.4} /></span>
                <span>{jira && cycles ? "Active sprint or cycle" : jira ? "Active sprint" : "Active cycle"}</span>
              </button>
            )}
            <Seg
              label="Group by"
              value={by}
              onChange={setGroup}
              options={[{ value: "status", label: "By status" }, { value: "release", label: "By release" }, ...(mine ? [] : [{ value: "person" as const, label: "By person" }])]}
            />
            <span className="grow" />
            <div className="pr-search">
              <Icon name="search" size={13} className="faint" />
              <label htmlFor="tk-q" className="sr-only">Search tickets</label>
              <input id="tk-q" className="input" placeholder="Search by key or title" value={search} onChange={(e) => setSearch(e.target.value, false)} onBlur={() => setSearch(search)} />
            </div>
            {unread.length > 0 && (
              <button className="btn btn-sm btn-icon" aria-label="Mark all as seen" data-tip={`Mark all as seen: clears the red dots of ${plural(unread.length, "ticket")}`} onClick={() => markOpened(qc, pid, "tickets")}>
                <Icon name="check" size={14} />
              </button>
            )}
            <button className="btn btn-sm btn-icon" aria-label="Sync now" data-tip={q.data?.syncedAt ? `Sync now · synced ${ago(q.data.syncedAt)}` : "Sync now"} onClick={() => q.refetch()}>
              <Busy on={q.isFetching}><Icon name="refresh" size={14} /></Busy>
            </button>
            {unplanned > 0 && open.length > 0 && (
              <button
                className="btn btn-sm tk-triage"
                aria-label={`Triage ${unplanned} unplanned with AI`}
                data-tip={`Ask AI which release each of the ${plural(unplanned, "unplanned ticket")} belongs in`}
                disabled={triage.isPending}
                onClick={() => triage.mutate({ projectId: pid }, { onSuccess: (r) => setSuggestions(Object.fromEntries(r.map((s) => [s.key, s]))) })}
              >
                <Busy on={triage.isPending}><Icon name="sparkle" size={12} /></Busy>
                <span>
                  Triage {unplanned}
                  <span className="hide-narrow"> unplanned</span>
                </span>
              </button>
            )}
            <button className="btn btn-sm" aria-label="New ticket" data-tip="AI writes a ticket from what you describe, after studying the code if you want" onClick={() => openNewTicket({ projectId: pid })}>
              <Icon name="plus" size={12} />
              <span className="hide-narrow">New ticket</span>
            </button>
          </div>
          <div className="body split">
            <section className="master" style={{ "--master-w": `${listW.width}px`, "--key-w": `${keyW}ch` } as CSSProperties} data-pane data-active={pane === "list"} aria-label="Ticket list">
              <div className="scroll tk-list">
                {making.length > 0 && (
                  <div>
                    <div className="group-head">
                      <span>Creating</span>
                      <span className="mono">{making.length}</span>
                    </div>
                    <div className="col" style={{ gap: 1 }}>
                      {making.map((r) => (
                        <button key={r.id} className="item-btn tk-row" aria-pressed={r.id === run?.id} onClick={() => { show(r.id); setPane("detail"); }}>
                          <span className="spinner" aria-hidden="true" />
                          <span className="mono tk-row-key faint">New</span>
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
                              <span className="ellipsis">{s.who}</span>
                              <span className="mono">{s.items.length}</span>
                            </div>
                          )}
                          {s.items.map((x) => (
                            <TicketRow
                              key={x.key}
                              x={x}
                              active={x.key === t?.key}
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
                      <strong>{term ? `No tickets match “${search.trim()}”.` : "No tickets match these filters."}</strong>
                      <p className="hint">
                        {term ? "Search reads keys and titles" : "Nothing left"}
                        {mine ? " of your tickets" : ""}
                        {sprint && (jira || cycles) ? " in the active sprint or cycle" : ""}
                        {shown !== "all" ? ` in ${shown}` : ""}.
                      </p>
                      <div className="row wrap">
                        {term && <button className="btn btn-sm" onClick={() => setSearch("")}>Clear search</button>}
                        {mine && <button className="btn btn-sm" onClick={() => setMine(false)}>{term ? "Search everyone's tickets" : "Show everyone's tickets"}</button>}
                        {shown !== "all" && <button className="btn btn-sm" onClick={() => setPlace("all")}>Show all trackers</button>}
                      </div>
                    </div>
                  ) : (
                    <div className="tk-none">
                      <p>No open tickets from {(q.data?.sources ?? []).map((s) => SRC[s as keyof typeof SRC]).join(", ")}. Check the query in its settings.</p>
                      <div className="row">
                        <button className="btn btn-sm" onClick={settings}>Open settings</button>
                      </div>
                    </div>
                  ))}
              </div>
            </section>
            <Resizer pane={listW} label="Resize ticket list" />
            <main className="detail tk-detail" data-pane data-active={pane === "detail"} {...swipeProps((dir) => dir < 0 && setPane("list"))}>
              {run?.status === "pending" ? (
                <EmptyState busy icon="ticket" title="Creating ticket">
                  <strong>{run.vars.title}</strong>
                  <br />
                  Gitnetix sends it to {SRC[run.vars.source as keyof typeof SRC] ?? run.vars.source}
                  {run.vars.branch && <> and links it to <span className="mono">{run.vars.branch}</span></>}. It opens here once created.
                </EmptyState>
              ) : missing ? (
                <EmptyState
                  icon="ticket"
                  title={<>Ticket <span className="mono">{key}</span> doesn't exist</>}
                  action={
                    <button className="btn btn-primary btn-md" onClick={() => openNewTicket({ projectId: pid, branch: missingFrom?.name })}>
                      {missingFrom ? "Create ticket from branch…" : "New ticket…"}
                    </button>
                  }
                >
                  {missingFrom ? (
                    <>The ticket you tried to open is in none of your trackers, yet <span className="mono">{missingFrom.name}</span> points to it. Want to create a ticket for this branch?</>
                  ) : (
                    <>The ticket you tried to open is in none of your trackers. Want to create one?</>
                  )}
                </EmptyState>
              ) : t ? (
                <TicketDetail
                  t={t}
                  home={home(t)}
                  branch={branchOf(t)}
                  pr={prOf(t)}
                  releases={open.map((r) => ({ version: r.version, label: `${label(r.version)} · ${releaseTagLabel(r.tag)}`, branch: r.branch, tag: r.tag }))}
                  shipped={ov?.releases.find((r) => r.version === t.release && !r.open)?.version}
                  suggestion={!t.release ? suggestions[t.key] : undefined}
                  onRelease={(v) => setRel.mutate({ projectId: pid, key: t.key, release: v })}
                  onDismiss={() => {
                    const n = { ...suggestions };
                    delete n[t.key];
                    setSuggestions(n);
                  }}
                />
              ) : visible.length ? (
                <EmptyState icon="ticket" title="No ticket selected">Pick one from the list to see its details and start a branch from it.</EmptyState>
              ) : null}
            </main>
          </div>
        </>
      )}
    </>
  );
}

/** A row of the list: status ring, key, title, then priority. Who has it shows in the heading above. `fresh`: news not
 * opened yet, a red dot before the title. */
function TicketRow({ x, active, fresh, branch, suggested, onPick }: { x: Ticket; active: boolean; fresh: boolean; branch?: BranchView; suggested: boolean; onPick: () => void }) {
  return (
    <button className="item-btn tk-row" aria-pressed={active} onClick={onPick}>
      <TicketRing t={x} />
      <span className="mono tk-row-key">{x.key}</span>
      <span className="tk-row-title">
        {fresh && <NewDot tip="New ticket. Open it to clear the dot." />}
        <AgentDot b={branch} />
        {x.title}
      </span>
      <span className="sr-only">{x.statusLabel || STATUS[x.status]}</span>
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
  t,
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
  const github = t.source === "github";
  const media = prefs.dialogs.prMedia;
  const comments = useTicketComments(t);
  // Pictures behind the tracker's sign-in load through the app, once the project allows pictures.
  const pictures = useMemo(
    () => ({ key: `${t.source}:${t.conn}:${t.id}`, load: (url: string) => rpc<string>("tickets.picture", { source: t.source, conn: t.conn, id: t.id, url }) }),
    [t.source, t.conn, t.id],
  );
  const hasPictures = (text: string, doc?: AdfNode) => (doc ? JSON.stringify(doc).includes('"type":"media') : (github ? MEDIA : PICTURES).test(text));
  const ask = <MediaAsk html={github} onShow={() => prefs.setDialogs({ prMedia: true })} />;
  const descHidden = !media && hasPictures(t.description, t.doc);
  const commentsHidden = !media && !descHidden && (comments.data ?? []).some((c) => [c, ...c.replies].some((r) => hasPictures(r.body, r.doc)));
  const statuses = useTicketStatuses(t);
  const setStatus = useAction<unknown, { source: string; conn: string; id: string; to: string; name: string }>("tickets.setStatus", {
    success: "Status changed",
    patch: (qc, v) => edited(qc, nav.projectId, t.key, (x) => ({ ...x, statusLabel: v.name })),
  });
  const fields = useTicketFields(t);
  const f = fields.data;
  const nameOf = (list: FieldOption[] = [], id?: string) => list.find((o) => o.id === id)?.name;
  const setFields = useAction<unknown, Edit & { source: string; conn: string; id: string }>("tickets.setFields", {
    success: `Saved in ${SRC[t.source]}`,
    patch: (qc, v) =>
      edited(qc, nav.projectId, t.key, (x) => ({
        ...x,
        priority: v.priority ? nameOf(f?.priorities, v.priority) ?? x.priority : x.priority,
        kind: v.kind ? nameOf(f?.types, v.kind) ?? x.kind : x.kind,
        labels: v.labels ? v.labels.map((id) => nameOf(f?.labels, id) ?? id) : x.labels,
        ...v.shown,
      })),
  });
  const assignees = useTicketAssignees(t);
  const setAssignee = useAction<unknown, { source: string; conn: string; id: string; to: string; name: string }>("tickets.setAssignee", {
    success: "Assignee changed",
    patch: (qc, v) => edited(qc, nav.projectId, t.key, (x) => ({ ...x, assignee: v.name })),
  });
  const edit = (e: Edit) => setFields.mutate({ source: t.source, conn: t.conn, id: t.id, ...e });
  const busy = (k: keyof Edit) => (setFields.isPending && setFields.variables?.[k] !== undefined ? "Saving…" : undefined);
  const rel = releases.find((r) => r.version === t.release);
  const done = t.criteria.filter((c) => c.done).length;
  const source = media ? pictures : null;
  const tracked = t.source === "jira" || t.source === "linear";
  const cycle = t.source === "linear" ? "Cycle" : "Sprint";
  const parentText = t.parentKey ? `${t.parentKey} ${t.parentTitle ?? ""}`.trim() : undefined;
  const parent = t.parentKey ? (
    <>
      <span className="mono faint">{t.parentKey}</span>
      <span className="ellipsis">{t.parentTitle}</span>
    </>
  ) : (
    <span className="faint">No parent</span>
  );
  const link = (href: string | undefined, title: string, text: ReactNode) =>
    href ? (
      <a className="ellipsis" href={href} title={title} onClick={(e) => { e.preventDefault(); openExternal(href); }}>{text}</a>
    ) : (
      <span className="faint">None</span>
    );
  return (
    <div className="tk-page">
      <div className="tk-read">
        <div className="tk-col">
          <header className="tk-head">
            <h1>{t.title}</h1>
            <div className="tk-open">
              <button className="btn btn-sm" data-tip="Rewrite its title and description, with AI or by hand" onClick={() => nav.projectId && openNewTicket({ projectId: nav.projectId, edit: { key: t.key, source: t.source } })}>
                <Icon name="edit" size={11} />
                Edit
              </button>
              {t.url && (
                <>
                  <button className="btn btn-sm" onClick={() => openExternal(t.url)}>
                    <Icon name="external" size={11} />
                    Open in {SRC[t.source]}
                  </button>
                  <button className="btn btn-sm btn-icon" aria-label={`Copy ${SRC[t.source]} link`} data-tip={`Copy ${SRC[t.source]} link`} onClick={() => copyToClipboard(t.url)}>
                    <Icon name="copy" size={12} />
                  </button>
                </>
              )}
            </div>
            <div className="tk-props">
              <span className="mono faint tk-key">{t.key}</span>
              <FieldMenu
                id="tk-status"
                label="Status"
                lead={<TicketRing t={t} />}
                mark={(o) => <Ring status={o.status} />}
                current={t.statusLabel || STATUS[t.status]}
                options={statuses.data ?? []}
                busy={setStatus.isPending ? `Moving to ${setStatus.variables?.name}…` : undefined}
                onPick={(to) => setStatus.mutate({ source: t.source, conn: t.conn, id: t.id, to, name: statuses.data?.find((o) => o.id === to)?.name ?? "" })}
              />
              {tracked && f?.priorities.length ? (
                <FieldMenu id="tk-priority" label="Priority" lead={<Prio t={t} bare />} mark={(o) => <PrioOption name={o.name} />} current={t.priority || "No priority"} options={f.priorities} busy={busy("priority")} onPick={(priority) => edit({ priority })} />
              ) : (
                <Prio t={t} />
              )}
              {t.source === "jira" && f?.types.length ? (
                <FieldMenu id="tk-type" label="Type" current={t.kind} options={f.types} busy={busy("kind")} onPick={(kind) => edit({ kind })} />
              ) : (
                <span className="tk-kind">{t.kind}</span>
              )}
              {t.source === "linear" && (
                <PickMany
                  id="tk-labels"
                  label="Labels"
                  value={t.labels ?? []}
                  options={f?.labels ?? []}
                  loading={fields.isLoading}
                  saving={!!busy("labels")}
                  empty="No labels in this team"
                  search="Filter labels"
                  missing="Couldn't find every label in Linear, nothing changed"
                  onSave={(labels) => edit({ labels })}
                />
              )}
              <FieldMenu
                id="tk-assignee"
                label="Assignee"
                lead={<Assignee name={t.assignee} picture={t.assigneeAvatar} decorative />}
                mark={(o) => <Assignee name={o.name} decorative />}
                current={t.assignee || NOBODY}
                options={[...(assignees.data ?? []), { id: UNASSIGN, name: NOBODY }]}
                busy={setAssignee.isPending ? `Assigning to ${setAssignee.variables?.name}…` : undefined}
                onPick={(id) => setAssignee.mutate({ source: t.source, conn: t.conn, id: t.id, to: id === UNASSIGN ? "" : id, name: assignees.data?.find((o) => o.id === id)?.name ?? NOBODY })}
              />
            </div>
          </header>
          <div className="tk-body">
            <section className="section tk-desc">
              <h2 className="sr-only">Description</h2>
              {descHidden && ask}
              <PictureSource.Provider value={source}>
                {t.doc ? (
                  <Adf doc={t.doc} />
                ) : t.description ? (
                  <Markdown text={t.description} html={media && (github || "pictures")} breaks={github} />
                ) : (
                  <p className="muted" style={{ margin: 0 }}>No description.</p>
                )}
              </PictureSource.Provider>
            </section>
            {t.criteria.length > 0 && !t.doc && (
              <section className="section">
                <h2>Acceptance criteria <span className="mono">{done} of {t.criteria.length}</span></h2>
                <ul className="tk-criteria">
                  {t.criteria.map((c, i) => (
                    <li key={i}>
                      <span className="tk-ring" data-status={c.done ? "done" : "todo"} aria-hidden="true" />
                      <span className={c.done ? "muted" : ""}>{c.text}</span>
                      <span className="sr-only">{c.done ? "(done)" : "(not done)"}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <TicketFiles key={`${t.source}:${t.id}`} t={t} pictures={media} />
            <PictureSource.Provider value={source}>
              <TicketComments t={t} name={SRC[t.source]} html={media && (github || "pictures")} ask={commentsHidden && ask} />
            </PictureSource.Provider>
          </div>
        </div>
      </div>
      <aside className="tk-side" aria-label="Work">
        <h2 className="label">Work</h2>
        <WorkLine t={t} home={home} branch={branch} pr={pr} rel={rel} shipped={shipped} suggestion={suggestion} onRelease={onRelease} onDismiss={onDismiss} />
        <dl className="tk-kvs">
          <div>
            <dt><label htmlFor="tk-rel">Release</label></dt>
            <dd>
              <MenuChoice id="tk-rel" className="select menu-select" label="Release" value={rel ? t.release : ""} options={[...releases.map((r) => ({ value: r.version, label: r.label })), { value: "", label: "Unplanned" }]} onChange={onRelease} />
            </dd>
          </div>
          {t.source === "jira" && (
            <div>
              <dt><label htmlFor="tk-fix">Fix versions</label></dt>
              <dd><FixVersions t={t} /></dd>
            </div>
          )}
          {tracked && (t.sprint || f?.sprint) && (
            <div>
              <dt><label htmlFor="tk-sprint">{cycle}</label></dt>
              <dd>
                {f?.sprint !== false ? (
                  <PickOne
                    t={t}
                    kind="sprints"
                    id="tk-sprint"
                    label={cycle}
                    value={t.sprint ?? ""}
                    current={t.sprint ? <span className="ellipsis">{t.sprint}</span> : <span className="faint">No {cycle.toLowerCase()}</span>}
                    tip={t.sprint}
                    none={t.source === "linear" ? "No cycle" : "Backlog, no sprint"}
                    empty={`No open ${cycle.toLowerCase()}s`}
                    saving={!!busy("sprint")}
                    onPick={(c) => edit({ sprint: c?.id ?? "", shown: { sprint: c?.name ?? "" } })}
                  />
                ) : (
                  <span className="ellipsis">{t.sprint}</span>
                )}
              </dd>
            </div>
          )}
          {tracked && (
            <div>
              <dt><label htmlFor="tk-parent">Parent</label></dt>
              <dd className="tk-parent">
                {f?.parent !== false ? (
                  <PickOne
                    t={t}
                    kind="parents"
                    id="tk-parent"
                    label="Parent"
                    value={t.parentKey ?? ""}
                    current={parent}
                    tip={parentText}
                    none="No parent"
                    empty="No open issue can be its parent"
                    saving={!!busy("parent")}
                    onPick={(c) => edit({ parent: c?.id ?? "", shown: { parentKey: c?.key ?? "", parentTitle: c?.name ?? "", parentUrl: "" } })}
                  />
                ) : (
                  <span className="menu-lead" data-tip={parentText} data-tip-overflow>{parent}</span>
                )}
                {t.parentKey && t.parentUrl && (
                  <button className="btn btn-sm btn-icon" aria-label={`Open ${t.parentKey} in ${SRC[t.source]}`} data-tip={`Open ${t.parentKey} in ${SRC[t.source]}`} onClick={() => openExternal(t.parentUrl!)}>
                    <Icon name="external" size={12} />
                  </button>
                )}
              </dd>
            </div>
          )}
          {t.source === "linear" && (
            <div>
              <dt>Project</dt>
              <dd>{link(t.projectName && t.projectUrl, `Open ${t.projectName} in Linear`, t.projectName)}</dd>
            </div>
          )}
          {t.source === "jira" && (t.timeEstimate || f?.estimate) && (
            <div>
              <dt><label htmlFor="tk-estimate">Estimate</label></dt>
              <dd>{f?.estimate !== false ? <Estimate key={`${t.key}:${t.timeEstimate}`} value={t.timeEstimate ?? ""} saving={!!busy("estimate")} onSave={(estimate) => edit({ estimate, shown: { timeEstimate: estimate } })} /> : t.timeEstimate}</dd>
            </div>
          )}
          {t.source === "jira" && (
            <div>
              <dt>Time left</dt>
              <dd className={t.timeRemaining ? "" : "faint"}>{t.timeRemaining || "Not estimated"}</dd>
            </div>
          )}
          <div>
            <dt>Tracker</dt>
            <dd className="muted">{t.whereLabel}</dd>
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
  t,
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
  const activity = useTicketActivity(t).data;
  // The AI dialog open on the branch's work.
  const [ai, setAi] = useState<"check" | "update">();
  const bare = branch?.ahead === 0;
  const go = (then: () => void) => () => {
    if (t.branchProject) nav.setProject(t.branchProject);
    then();
  };
  const reached = [true, !!t.branch, !!pr && pr.state !== "closed", !!shipped, !!shipped];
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
  const kind = /bug|fix/i.test(t.kind) ? "fix" : "feat";
  return (
    <ol className="tk-work">
      {station(
        0,
        "Ticket",
        <>
          <span className="tk-stn-text">
            {t.statusLabel || STATUS[t.status]}
            {activity?.statusAt && ` ${lasted(activity.statusAt)}`}
          </span>
          {activity?.createdAt && (
            <span className="tk-stn-meta">
              Opened {ago(activity.createdAt)}
              {activity.createdBy && ` by ${activity.createdBy}`}
            </span>
          )}
        </>,
      )}
      {station(
        1,
        "Branch",
        t.branch ? (
          <>
            <span className="mono tk-stn-name">
              {t.branch}
              {home && <span className="faint"> in {home}</span>}
            </span>
            {branch && (
              <span className="tk-stn-meta">
                {[plural(branch.ahead, "commit"), branch.wip > 0 && `WIP ${plural(branch.wip, "file")}`, branch.parent && `off ${branch.parent}`].filter(Boolean).join(" · ")}
              </span>
            )}
            {branch?.running ? (
              <span className="tk-stn-meta">
                <span className="pulse glow-dot" />
                <span className="glow-working"><span>An agent is working on it</span></span>
              </span>
            ) : branch?.waiting ? (
              <span className="tk-stn-meta c-warn"><span className="pulse map-wait" />An agent waits for you</span>
            ) : null}
            <span className="tk-stn-acts">
              <button className="btn btn-sm btn-primary" onClick={go(() => { nav.selectBranch(t.branch!); nav.go({ name: "workspace" }); })}>Go to branch</button>
            </span>
            <span className="tk-stn-acts">
              <button className="btn btn-sm" disabled={bare} data-tip={bare ? "No commits on it yet" : "AI reads the ticket and the branch's changes, and says which acceptance criteria they seem to meet"} onClick={() => setAi("check")}>
                <Icon name="sparkle" size={11} />
                Check criteria
              </button>
              <button className="btn btn-sm" disabled={bare} data-tip={bare ? "No commits on it yet" : "AI brings the ticket up to date with the branch's work. You review it before it is saved"} onClick={() => setAi("update")}>
                <Icon name="sparkle" size={11} />
                Update ticket
              </button>
            </span>
          </>
        ) : (
          <>
            <span className="tk-stn-text">No branch yet</span>
            <span className="tk-stn-meta">{rel ? `Branches off ${rel.branch}. AI names the branch from this ticket.` : "Pick a release first, or choose one when you start. AI names the branch from this ticket."}</span>
            <span className="tk-stn-acts">
              <button className="btn btn-sm btn-primary" onClick={() => nav.openNewItem({ release: rel?.version, ticket: t.key, description: t.title, kind })}>
                <Icon name="plus" size={11} />
                Start a branch
              </button>
            </span>
          </>
        ),
      )}
      {station(
        2,
        "Pull request",
        !t.branch ? (
          <span className="tk-stn-meta faint">Opens from the branch</span>
        ) : pr ? (
          <>
            <span className="tk-stn-text"><span className="mono">#{pr.number}</span> · {PR_STATE[pr.state]}</span>
            <span className="tk-stn-acts">
              <button className="btn btn-sm" onClick={go(() => nav.go({ name: "prs", number: pr.number }))}>Open pull request</button>
            </span>
          </>
        ) : (
          <span className="tk-stn-acts">
            <button className="btn btn-sm" onClick={go(() => nav.go({ name: "prs" }))}>Pull requests</button>
          </span>
        ),
      )}
      {station(
        3,
        "Release",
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
              Suggested: {suggestion.kind === "fix" ? "a fix" : "a feature"} in {label(suggestion.release)}
            </span>
            <span className="muted">{suggestion.reason}</span>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn btn-sm" onClick={onDismiss}>Dismiss</button>
              <button className="btn btn-sm btn-primary" onClick={() => onRelease(suggestion.release)}>Accept</button>
            </div>
          </div>
        ) : (
          <span className="tk-stn-meta">Unplanned · pick one below</span>
        ),
        true,
      )}
      {station(4, "Shipped", <span className={shipped ? "tk-stn-meta" : "tk-stn-meta faint"}>{shipped ? `In ${label(shipped)}` : "Not yet"}</span>)}
      {ai && nav.projectId && t.branch && (ai === "check" ? (
        <CheckCriteria t={t} projectId={nav.projectId} tracker={SRC[t.source]} wip={!!branch?.wip} onClose={() => setAi(undefined)} />
      ) : (
        <UpdateTicket t={t} projectId={nav.projectId} tracker={SRC[t.source]} wip={!!branch?.wip} onClose={() => setAi(undefined)} onSaved={(title) => edited(qc, nav.projectId, t.key, (x) => ({ ...x, title }))} />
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
        <span className="menu-lead">{p.saving ? "Saving…" : p.current}</span>
        <Icon name="chevronDown" size={10} />
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={p.label}
          search={list.length > SEARCH_ABOVE ? `Filter by ${p.kind === "parents" ? "key or title" : "name"}` : undefined}
          onClose={() => setMenu(null)}
          items={
            q.isLoading
              ? [note("Loading…")]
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
      value={saving ? "Saving…" : draft}
      disabled={saving}
      placeholder="Not estimated, e.g. 2d 4h"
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
 * `value`: the names the ticket lists.
 */
function PickMany(p: { id: string; label: string; value: string[]; options: Pick[]; loading: boolean; saving: boolean; empty: string; search: string; missing: string; onSave: (ids: string[]) => void }) {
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
        <span className="ellipsis">{p.saving ? "Saving…" : shown || `No ${p.label.toLowerCase()}`}</span>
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
              ? [{ id: "loading", label: "Loading…", icon: null, disabled: true, run: () => {} }]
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
function FixVersions({ t }: { t: Ticket }) {
  const nav = useNav();
  const versions = useFixVersions(t);
  const save = useAction<unknown, { id: string; key: string; versions: string[] }>("jira.setFixVersions", {
    invalidate: [["overview", nav.projectId]],
    success: "Fix versions changed",
    patch: (qc, v) => edited(qc, nav.projectId, t.key, (x) => ({ ...x, fixVersions: v.versions.map((id) => versions.data?.find((o) => o.id === id)?.name ?? id) })),
  });
  const fix = t.fixVersions ?? [];
  // Archived versions only when the ticket still has them, as in Jira.
  const offered = (versions.data ?? []).filter((v) => !v.archived || fix.includes(v.name));
  return (
    <PickMany
      id="tk-fix"
      label="Fix versions"
      value={fix}
      options={offered.map((v) => ({ id: v.id, name: v.name, label: v.released ? `${v.name} (released)` : v.name }))}
      loading={versions.isLoading}
      saving={save.isPending}
      empty="No versions in this project"
      search="Filter versions"
      missing="Couldn't find every fix version in the project, nothing changed"
      onSave={(ids) => save.mutate({ id: t.conn, key: t.key, versions: ids })}
    />
  );
}
