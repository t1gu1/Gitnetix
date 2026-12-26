import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { skipToken, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { editedTicket, patchTicket, prsQuery, useAction, useAiOn, useFixVersions, useOpenPr, useOverview, usePendingBranches, useProjectPrefs, useProjects, useReadPrs, useRuns, useSending, useTagV, useTicket, useTicketActivity, useTicketAssignees, useTicketChoices, useTicketComments, useTicketFields, useTickets, useTicketStatuses } from "../api/hooks";
import { openExternal, rpc } from "../api/transport";
import type { BranchView, Choice, FieldOption, Suggestion, Ticket } from "../api/types";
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
import { AgentState, WorkLine, type LineStop } from "../components/WorkLine";
import { ago, Busy, EmptyState, Header, ListLoading, ListNote, Loading, Markdown, MEDIA, MediaAsk, NewDot, PICTURES, releaseTagLabel, Seg, swipeProps } from "../components/ui";
import { list, num, t, tn, tx } from "../i18n";
import { assigneeName, lasted, NOBODY } from "../lib/format";
import { composing } from "../lib/keys";
import { useFollow, useNav } from "../lib/nav";
import { isBug, openNewTicket, TRACKERS as SRC } from "../lib/newTicket";
import { usePick, useRowInView } from "../lib/pick";
import { prColor, prOfBranch, prRing, prStep, prWords } from "../lib/prStatus";
import { useStored } from "../lib/stored";
import { isDiverged, rankOf, sayStatus, ticketNext } from "../lib/ticketStatus";
import { copyToClipboard, toast } from "../lib/toast";
import { markOpened, useUnread } from "../lib/useNews";

/** Each status's name, in the list's order: the work under way first, then what waits, then what's done. */
const STATUS = (): Record<Ticket["status"], string> => ({
  progress: t("In progress"),
  review: t("In review"),
  ready: t("Ready to merge"),
  todo: t("To do"),
  done: t("ticket|Done"),
});
const statusOf = (x: Ticket) => sayStatus(x.source, x.statusLabel) || STATUS()[x.status];
const ADD = "\0add";
/** The By release group of the tickets that went out already. */
const SHIPPED = "\0shipped";
/** A ticket as the list picks it: two trackers can have the same key, so its connection goes first. */
const idOf = (x: Ticket) => `${x.conn} ${x.key}`;
/** Whether `x` is the ticket picked as `id`, by the list or by a link, which only knows its key. */
const isAt = (x: Ticket, id?: string) => idOf(x) === id || x.key === id;
/** A status as a station ring: empty to do, filling up through review, green once ready or done. `tip`: its name on hover. */
const Ring = ({ status, tip }: { status?: Ticket["status"]; tip?: string }) => <span className="tk-ring" data-status={status ?? "todo"} data-tip={tip} aria-hidden="true" />;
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
  const [place, setPlace] = useStored("gnx.tickets.place", "all");
  const [group, setGroup] = useStored<"release" | "status" | "person">("gnx.tickets.group", "status");
  // By person only with Everyone: Mine is all one person.
  const by = mine && group === "person" ? "status" : group;
  const [search, setSearch] = useStored("gnx.tickets.search", "");
  const [pane, setPane] = useState<"list" | "detail">(initial ? "detail" : "list");
  // Tickets being created from the New ticket dialog: each a row, then opened once its tracker has it.
  const { runs, shown: run, show } = useRuns<{ title: string; source: string; branch?: string }, { key: string }>("tickets.create", pid, !!initial, () => setPane("detail"));
  const making = runs.filter((r) => r.status === "pending");
  const listW = usePaneWidth("gnx.pane.tickets", 400, 280, 720);
  const setRel = useAction<unknown, { projectId: string; key: string; release: string }>("tickets.setRelease", {
    invalidate: [["overview", pid]],
    patch: (qc, v) => patchTicket(qc, pid, { key: v.key }, (x) => ({ ...x, release: v.release })),
  });
  const plan = (key: string, release: string) => setRel.mutate({ projectId: pid, key, release });
  // The releases AI suggested, by ticket: kept while another page shows, and there when it answers meanwhile.
  const suggestions = useQuery<Record<string, Suggestion>>({ queryKey: ["triage", pid], queryFn: skipToken }).data ?? {};
  const suggest = (s: Record<string, Suggestion>) => qc.setQueryData(["triage", pid], s);
  const triage = useAction<Suggestion[], { projectId: string; keys: string[] }>("tickets.triage", {
    patch: (qc, v, r) => qc.setQueryData(["triage", v.projectId], Object.fromEntries(r.map((s) => [s.key, s]))),
    success: (r) => (r.length ? tn(r.length, "AI suggested a release for {n} ticket", "AI suggested a release for {n} tickets") : t("Nothing to triage")),
  });
  const triaging = useSending("tickets.triage", { projectId: pid });
  const aiPlans = useAiOn("triage");

  const open = (ov?.releases ?? []).filter((r) => r.open);
  const all = q.data?.tickets ?? [];
  // Nothing to show: the page says why. Its toolbar stays, from what the trackers last said, as a filter can be what fails.
  const failed = !!q.error && !q.data;
  const known = q.data ?? qc.getQueriesData<NonNullable<typeof q.data>>({ queryKey: ["tickets", pid] }).find(([, d]) => d)?.[1];
  const term = search.trim().toLowerCase();
  // The trackers menu counts before the search, so a search finding nothing doesn't read as empty trackers.
  const counted = all.filter((x) => !mine || x.mine);
  const base = counted.filter((x) => !term || `${x.key} ${x.title}`.toLowerCase().includes(term));
  const places = [...new Set((known?.tickets ?? []).map((x) => x.place))].sort();
  const shown = !q.data || places.includes(place) ? place : "all";
  const visible = base.filter((x) => shown === "all" || x.place === shown);
  // News not opened yet has a red dot, and so does the tracker menu while the tracker picked hides one.
  const unread = useUnread(pid).tickets;
  const elsewhere = base.filter((x) => unread.includes(x.key) && !visible.includes(x));
  const newsIn = (place: string) => (elsewhere.some((x) => place === "all" || x.place === place) ? <NewDot /> : undefined);
  const order = Object.keys(STATUS()) as Ticket["status"][];
  const who = (x: Ticket) => x.assignee || NOBODY;
  const people = [...new Set(visible.map(who))].sort((a, b) => +(a === NOBODY) - +(b === NOBODY) || a.localeCompare(b));
  const releaseOf = (x: Ticket) => (open.some((r) => r.version === x.release) ? x.release : ov?.releases.some((r) => r.version === x.release) ? SHIPPED : "");
  const groupOf = (x: Ticket) => (by === "release" ? releaseOf(x) : by === "person" ? who(x) : x.status);
  const groups =
    by === "release"
      ? [...open.map((r) => ({ id: r.version, label: `${releaseTagLabel(r.tag)} · ${label(r.version)}` })), { id: "", label: t("Unplanned") }, { id: SHIPPED, label: t("ticket|Shipped") }]
      : by === "person"
        ? people.map((n) => ({ id: n, label: assigneeName(n) }))
        : order.map((s) => ({ id: s as string, label: STATUS()[s] }));
  // Grouped otherwise, tickets keep the status groups' order; the sort is stable, so the tracker's order holds within a status.
  const rows = by === "status" ? visible : [...visible].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  const grouped = groups
    .map((g) => {
      const items = rows.filter((x) => groupOf(x) === g.id);
      // With Everyone, a status or release group splits by who has each ticket, in the By person order.
      const subs = mine || by === "person" ? [{ who: "", items }] : people.map((n) => ({ who: n, items: items.filter((x) => who(x) === n) })).filter((s) => s.items.length);
      return { ...g, items, subs };
    })
    .filter((g) => g.items.length);
  const first = grouped[0]?.subs[0]?.items[0];
  const at = usePick(
    { key: `${mine}/${sprint}/${place}/${q.isPlaceholderData}`, first: first && idOf(first), listed: (id) => visible.some((x) => isAt(x, id)), there: (id) => all.some((x) => isAt(x, id)) },
    initial,
  );
  const choose = (id: string) => {
    at.pick(id);
    show(undefined);
    setPane("detail");
  };
  // Created now: picked like any other, as the run itself is forgotten after a while. It is known by its key alone, as one
  // a link leads to.
  if (run?.data) choose(run.data.key);
  const id = run?.status === "pending" ? undefined : at.id;
  const inView = useRowInView(id, !!q.data);
  const keyOf = (id?: string) => id?.slice(id.lastIndexOf(" ") + 1);
  const key = keyOf(id);
  // Creating a ticket leads here too, to see it created.
  useFollow((r) => (r.name === "tickets" && r.key ? choose(r.key) : making.length || setPane("list")));
  // One opened from elsewhere (a branch's key) may sit outside the filtered list: it is fetched on its own.
  const listed = all.find((x) => idOf(x) === id) ?? all.find((x) => x.key === id);
  const alone = useTicket(pid, listed ? undefined : key);
  const tk = listed ?? alone.data ?? undefined;
  // The ticket picked here (a click, a link, one just created) is opened: its dot goes, now or once it has one.
  const opened = keyOf(at.picked);
  const fresh = !!opened && unread.includes(opened);
  useEffect(() => {
    if (fresh) markOpened(qc, pid, "tickets", opened);
  }, [fresh, opened, pid]);
  // No tracker has it (a key read from a branch name can name nothing): say so rather than show another ticket.
  const missing = !!key && !listed && alone.data === null;
  const missingFrom = missing ? ov?.branches.find((b) => b.ticket === key && b.role === "branch" && b.local) : undefined;
  const unplanned = visible.filter((x) => !x.release && x.status !== "done");
  const suggested = unplanned.filter((x) => suggestions[x.key]);
  // Linear calls its sprints cycles; a Linear team with cycles off has none, so no toggle for it.
  const jira = known?.sources.includes("jira");
  const cycles = known?.cycles;
  const sprinted = !!(sprint && (jira || cycles));
  // Titles start at the same place on every row: the longest key sets the column, and an Asana gid, all alike, gives up its
  // end. One character over, as WebKitGTK sets a key a hair wider than its count of `ch`.
  const keyW = Math.min(14, Math.max(4, ...visible.map((x) => (x.source === "asana" ? 8 : x.key.length)))) + 1;
  // A ticket's branch in this project, for its agent, commits and changes.
  const branchOf = (x: Ticket) => (x.branch && (!x.branchProject || x.branchProject === pid) ? ov?.branches.find((b) => b.name === x.branch) : undefined);
  const settings = () => nav.go({ name: "menu", section: "tools" });
  // The open ticket's text, comments, files and dates are fetched on their own, so a sync refreshes them too.
  const sync = () => {
    q.refetch();
    for (const k of ["ticket", "ticketComments", "ticketFiles", "ticketActivity"]) qc.invalidateQueries({ queryKey: [k] });
  };
  const retry = (primary?: boolean) => (
    <button className={primary ? "btn btn-primary btn-md" : "btn btn-sm"} disabled={q.isFetching} onClick={sync}>
      <Busy on={q.isFetching}>{t("Retry")}</Busy>
    </button>
  );

  return (
    <>
      <Header
        title={t("Tickets")}
        sub={[ov?.project.name, shown === "all" ? "" : shown].filter(Boolean).join(" · ")}
        hideWide
        onBack={pane === "detail" && !failed ? () => setPane("list") : undefined}
        right={
          (pane === "list" || failed) && !!known?.sources.length && (
            <button className="btn btn-ghost btn-icon" aria-label={t("New ticket")} onClick={() => openNewTicket({ projectId: pid })}>
              <Icon name="plus" size={16} />
            </button>
          )
        }
      />
      {q.data?.sources.length === 0 ? (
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
      ) : (
        <>
          {/* The branch map's toolbar: the title, the filters, then search, sync, triage and the new ticket. In a narrow
              window the detail pane goes without it. */}
          <div className="map-bar tk-bar" data-detail={(pane === "detail" && !failed) || undefined}>
            <h2 className="map-title hide-narrow">{t("Tickets")}</h2>
            <MenuChoice
              className="select menu-select tk-trackers"
              label={t("Tracker")}
              value={shown}
              mark={newsIn("all")}
              options={[
                { value: "all", label: q.data ? t("All trackers · {n}", { n: num(counted.length) }) : t("All trackers"), mark: newsIn("all") },
                ...places.map((p) => ({ value: p, label: q.data ? `${p} · ${counted.filter((x) => x.place === p).length}` : p, mark: newsIn(p) })),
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
            <MenuChoice
              className="select menu-select tk-group"
              label={t("Group by")}
              value={by}
              onChange={(v) => setGroup(v as typeof group)}
              options={[{ value: "status", label: t("By status") }, { value: "release", label: t("By release") }, ...(mine ? [] : [{ value: "person", label: t("tickets|By person") }])]}
            />
            <div className="bar-end">
              <div className="pr-search">
                <Icon name="search" size={13} className="faint" />
                <label htmlFor="tk-q" className="sr-only">{t("Search tickets")}</label>
                <input id="tk-q" className="input" placeholder={t("Key or title")} value={search} onChange={(e) => setSearch(e.target.value, false)} onBlur={() => setSearch(search)} />
              </div>
              {unread.length > 0 && (
                <button className="btn btn-sm btn-icon" aria-label={t("Mark all as seen")} data-tip={tn(unread.length, "Mark all as seen: clears the red dots of {n} ticket", "Mark all as seen: clears the red dots of {n} tickets")} onClick={() => markOpened(qc, pid, "tickets")}>
                  <Icon name="check" size={14} />
                </button>
              )}
              <button className="btn btn-sm btn-icon" aria-label={t("Sync now")} data-tip={q.data?.syncedAt ? t("Sync now · synced {ago}", { ago: ago(q.data.syncedAt) }) : t("Sync now")} onClick={sync}>
                <Busy on={q.isFetching}><Icon name="refresh" size={14} /></Busy>
              </button>
              {aiPlans && unplanned.length > 0 && open.length > 0 && (
                <button
                  className="btn btn-sm"
                  aria-label={tn(unplanned.length, "Triage {n} unplanned with AI", "Triage {n} unplanned with AI")}
                  data-tip={tn(unplanned.length, "Ask AI which release the unplanned ticket belongs in", "Ask AI which release each of the {n} unplanned tickets belongs in")}
                  disabled={triaging}
                  onClick={() => triage.mutate({ projectId: pid, keys: unplanned.map((x) => x.key) })}
                >
                  <Busy on={triaging}><Icon name="sparkle" size={12} /></Busy>
                  <span>
                    <span className="hide-narrow">{tn(unplanned.length, "Triage {n} unplanned", "Triage {n} unplanned")}</span>
                    <span className="show-narrow">{tn(unplanned.length, "Triage {n}", "Triage {n}")}</span>
                  </span>
                </button>
              )}
              <button className="btn btn-sm hide-narrow" data-tip={t("AI writes a ticket from what you describe, after studying the code if you want")} onClick={() => openNewTicket({ projectId: pid })}>
                <Icon name="plus" size={12} />
                {t("New ticket")}
              </button>
            </div>
          </div>
          {/* A failed refresh keeps the list it already has. */}
          {failed ? (
            <EmptyState
              icon="ticket"
              title={t("Couldn't load tickets")}
              action={
                <div className="row wrap">
                  {retry(true)}
                  <button className="btn btn-md" onClick={settings}>{t("Open settings")}</button>
                </div>
              }
            >
              {q.error?.message}
            </EmptyState>
          ) : (
            <div className="body split">
              <section className="master" style={{ "--master-w": `${listW.width}px`, "--key-w": `${keyW}ch` } as CSSProperties} data-pane data-active={pane === "list"} aria-label={t("Ticket list")} aria-busy={q.isLoading || undefined}>
                <div ref={inView} className="scroll tk-list">
                  {q.error && <ListNote text={q.error.message}>{retry()}</ListNote>}
                  {q.data?.errors?.map((e) => (
                    <ListNote key={e.conn} text={e.message}>
                      <button className="btn btn-sm" onClick={settings}>{t("Open settings")}</button>
                    </ListNote>
                  ))}
                  {suggested.length > 0 && (
                    <ListNote icon="sparkle" text={tn(suggested.length, "AI suggested a release for {n} ticket", "AI suggested a release for {n} tickets")}>
                      <button className="btn btn-sm btn-ghost" onClick={() => suggest({})}>{t("Dismiss")}</button>
                      <button className="btn btn-sm" onClick={() => suggested.forEach((x) => plan(x.key, suggestions[x.key].release))}>{t("Accept all")}</button>
                    </ListNote>
                  )}
                  {q.isLoading && <ListLoading text={t("Syncing tickets…")} />}
                  {/* The filter just changed: the rows it had stay until the trackers answer. */}
                  {q.isPlaceholderData && <p className="tk-sync"><span className="spinner" />{t("Syncing tickets…")}</p>}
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
                                key={idOf(x)}
                                x={x}
                                active={x === listed}
                                fresh={unread.includes(x.key)}
                                branch={branchOf(x)}
                                suggestion={!x.release && suggestions[x.key] ? label(suggestions[x.key].release) : undefined}
                                onPick={() => choose(idOf(x))}
                              />
                            ))}
                          </Fragment>
                        ))}
                      </div>
                    </div>
                  ))}
                  {q.data && !q.isPlaceholderData && !grouped.length && !making.length && (
                    <div className="tk-none">
                      {all.length || mine || sprinted ? (
                        <>
                          <strong>{term ? t("No tickets match “{search}”.", { search: search.trim() }) : t("No tickets match these filters.")}</strong>
                          <p className="hint">{emptyHint(!!term, mine, sprinted, shown === "all" ? undefined : shown)}</p>
                          <div className="row wrap">
                            {term && <button className="btn btn-sm" onClick={() => setSearch("")}>{t("Clear search")}</button>}
                            {mine && <button className="btn btn-sm" onClick={() => setMine(false)}>{term ? t("Search everyone's tickets") : t("Show everyone's tickets")}</button>}
                            {sprinted && <button className="btn btn-sm" onClick={() => setSprint(false)}>{jira ? t("Show every sprint") : t("Show every cycle")}</button>}
                            {shown !== "all" && <button className="btn btn-sm" onClick={() => setPlace("all")}>{t("Show all trackers")}</button>}
                          </div>
                        </>
                      ) : (
                        <>
                          <p>{t("No open tickets from {trackers}. Check the query in its settings.", { trackers: list(q.data.sources.map((s) => SRC[s as keyof typeof SRC])) })}</p>
                          <div className="row">
                            <button className="btn btn-sm" onClick={settings}>{t("Open settings")}</button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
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
                    key={idOf(tk)}
                    t={tk}
                    home={tk.branchProject && tk.branchProject !== pid ? projects.find((p) => p.id === tk.branchProject)?.name : undefined}
                    branch={branchOf(tk)}
                    releases={open.map((r) => ({ version: r.version, branch: r.branch, tag: r.tag }))}
                    shipped={releaseOf(tk) === SHIPPED ? tk.release : undefined}
                    suggestion={tk.release ? undefined : suggestions[tk.key]}
                    onRelease={(v) => plan(tk.key, v)}
                    onDismiss={() => suggest(Object.fromEntries(Object.entries(suggestions).filter(([k]) => k !== tk.key)))}
                  />
                ) : alone.error ? (
                  <EmptyState
                    icon="ticket"
                    title={tx("Couldn't load ticket {key}", { key: <span className="mono">{key}</span> })}
                    action={
                      <button className="btn btn-md" disabled={alone.isFetching} onClick={() => alone.refetch()}>
                        <Busy on={alone.isFetching}>{t("Retry")}</Busy>
                      </button>
                    }
                  >
                    {alone.error.message}
                  </EmptyState>
                ) : alone.isLoading ? (
                  <Loading />
                ) : null}
              </main>
            </div>
          )}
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

/** A row of the list: status ring, key, title, the release AI suggested, then priority. Who has it shows in the heading
 * above. `fresh`: news not opened yet, a red dot before the title. */
function TicketRow({ x, active, fresh, branch, suggestion, onPick }: { x: Ticket; active: boolean; fresh: boolean; branch?: BranchView; suggestion?: string; onPick: () => void }) {
  return (
    <button className="item-btn tk-row" aria-pressed={active} onClick={onPick}>
      <Ring status={x.status} tip={statusOf(x)} />
      <span className="mono tk-row-key">{x.key}</span>
      <span className="tk-row-title">
        {fresh && <NewDot tip={t("New ticket or comment. Open it to clear the dot.")} />}
        <AgentDot b={branch} />
        {x.title}
      </span>
      <span className="sr-only">{statusOf(x)}</span>
      {suggestion && (
        <span className="mono tk-row-plan" data-tip={t("AI suggests {release}. Open the ticket to see why.", { release: suggestion })}>
          <Icon name="sparkle" size={11} />
          {suggestion}
        </span>
      )}
      <Prio t={x} bare />
    </button>
  );
}

type Rel = { version: string; branch: string; tag: string };

/** The ticket as a page: its title and fields, then what it says, its files and comments; beside it, its way to a release
 * and the fields that plan it. */
function TicketDetail({
  t: tk,
  home,
  branch,
  releases,
  shipped,
  suggestion,
  onRelease,
  onDismiss,
}: {
  t: Ticket;
  /** The other project its branch is in. */
  home?: string;
  branch?: BranchView;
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
  const jira = tk.source === "jira";
  const linear = tk.source === "linear";
  const tracker = SRC[tk.source];
  const media = prefs.dialogs.prMedia;
  const comments = useTicketComments(tk);
  // Someone commented since: the list hears of it before the comments are read again.
  const heard = useRef(tk.othersCommentAt);
  useEffect(() => {
    if (heard.current === tk.othersCommentAt) return;
    heard.current = tk.othersCommentAt;
    void comments.refetch();
  }, [tk.othersCommentAt]); // eslint-disable-line react-hooks/exhaustive-deps
  // Pictures behind the tracker's sign-in load through the app, once the project allows pictures.
  const pictures = useMemo(
    () => ({ key: `${tk.source}:${tk.conn}:${tk.id}`, load: (url: string) => rpc<string>("tickets.picture", { source: tk.source, conn: tk.conn, id: tk.id, url }) }),
    [tk.source, tk.conn, tk.id],
  );
  const hasPictures = (text: string, doc?: AdfNode) => (doc ? JSON.stringify(doc).includes('"type":"media') : (github ? MEDIA : PICTURES).test(text));
  const ask = <MediaAsk html={github} onShow={() => prefs.setDialogs({ prMedia: true })} />;
  const descHidden = !media && hasPictures(tk.description, tk.doc);
  const commentsHidden = !media && !descHidden && (comments.data ?? []).some((c) => [c, ...c.replies].some((r) => hasPictures(r.body, r.doc)));
  const edited = (qc: QueryClient, fn: (x: Ticket) => Ticket) => editedTicket(qc, nav.projectId, tk, fn);
  const statuses = useTicketStatuses(tk);
  const setStatus = useAction<unknown, { source: string; conn: string; id: string; to: string; name: string }>("tickets.setStatus", {
    success: t("Status changed"),
    patch: (qc, v) => edited(qc, (x) => ({ ...x, statusLabel: v.name, status: statuses.data?.find((o) => o.id === v.to)?.status ?? x.status })),
  });
  const fields = useTicketFields(tk);
  const f = fields.data;
  const nameOf = (list: FieldOption[] = [], id?: string) => list.find((o) => o.id === id)?.name;
  const setFields = useAction<unknown, Edit & { source: string; conn: string; id: string }>("tickets.setFields", {
    success: t("Saved in {tracker}", { tracker }),
    patch: (qc, v) =>
      edited(qc, (x) => {
        const priority = v.priority ? (nameOf(f?.priorities, v.priority) ?? x.priority) : x.priority;
        return {
          ...x,
          priority,
          priorityRank: v.priority ? rankOf(priority ?? "") : x.priorityRank,
          kind: v.kind ? (nameOf(f?.types, v.kind) ?? x.kind) : x.kind,
          labels: v.labels ? v.labels.map((id) => nameOf(f?.labels, id) ?? id) : x.labels,
          ...v.shown,
        };
      }),
  });
  const assignees = useTicketAssignees(tk);
  const setAssignee = useAction<unknown, { source: string; conn: string; id: string; to: string; name: string }>("tickets.setAssignee", {
    success: t("Assignee changed"),
    patch: (qc, v) => edited(qc, (x) => ({ ...x, assignee: v.name, assigneeAvatar: undefined })),
  });
  const here = { source: tk.source, conn: tk.conn, id: tk.id };
  const edit = (e: Edit) => setFields.mutate({ ...here, ...e });
  const busy = (k: keyof Edit) => (setFields.isPending && setFields.variables?.[k] !== undefined ? t("Saving…") : undefined);
  const done = tk.criteria.filter((c) => c.done).length;
  const source = media ? pictures : null;
  const tracked = jira || linear;
  const cycle = linear ? t("Cycle") : t("Sprint");
  const parentText = tk.parentKey ? `${tk.parentKey} ${tk.parentTitle ?? ""}`.trim() : undefined;
  const parent = tk.parentKey ? (
    <>
      <span className="mono faint">{tk.parentKey}</span>
      <span className="ellipsis">{tk.parentTitle}</span>
    </>
  ) : (
    <span className="faint">{t("No parent")}</span>
  );
  // What its tracker files it under: each field with a value or one to pick, its label naming the control when there is one.
  const rows: { name: string; id?: string; body: ReactNode; className?: string }[] = [];
  if (jira) rows.push({ name: t("Fix versions"), id: "tk-fix", body: <FixVersions t={tk} /> });
  if (github && tk.fixVersions?.length) rows.push({ name: t("Milestone"), body: tk.fixVersions.join(", ") });
  if (tracked && (tk.sprint || f?.sprint))
    rows.push({
      name: cycle,
      id: f?.sprint !== false ? "tk-sprint" : undefined,
      body:
        f?.sprint !== false ? (
          <PickOne
            t={tk}
            kind="sprints"
            id="tk-sprint"
            label={cycle}
            value={tk.sprint ?? ""}
            current={tk.sprint ? <span className="ellipsis">{tk.sprint}</span> : <span className="faint">{linear ? t("No cycle") : t("No sprint")}</span>}
            tip={tk.sprint}
            none={linear ? t("No cycle") : t("Backlog, no sprint")}
            empty={linear ? t("No open cycles") : t("No open sprints")}
            saving={!!busy("sprint")}
            onPick={(c) => edit({ sprint: c?.id ?? "", shown: { sprint: c?.name ?? "" } })}
          />
        ) : (
          tk.sprint
        ),
    });
  if (tracked && (tk.parentKey || f?.parent !== false))
    rows.push({
      name: t("ticket|Parent"),
      id: f?.parent !== false ? "tk-parent" : undefined,
      className: "tk-parent",
      body: (
        <>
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
            <button className="btn btn-sm btn-icon" aria-label={t("Open {name} in {tracker}", { name: tk.parentKey, tracker })} data-tip={t("Open {name} in {tracker}", { name: tk.parentKey, tracker })} onClick={() => openExternal(tk.parentUrl!)}>
              <Icon name="external" size={12} />
            </button>
          )}
        </>
      ),
    });
  if (linear && tk.projectName)
    rows.push({
      name: t("Project"),
      body: tk.projectUrl ? (
        <a href={tk.projectUrl} title={t("Open {name} in {tracker}", { name: tk.projectName, tracker })} onClick={(e) => { e.preventDefault(); openExternal(tk.projectUrl!); }}>{tk.projectName}</a>
      ) : (
        tk.projectName
      ),
    });
  if (jira && (tk.timeEstimate || f?.estimate))
    rows.push({
      name: t("Estimate"),
      id: f?.estimate !== false ? "tk-estimate" : undefined,
      body: f?.estimate !== false ? <Estimate key={tk.timeEstimate} value={tk.timeEstimate ?? ""} saving={!!busy("estimate")} onSave={(estimate) => edit({ estimate, shown: { timeEstimate: estimate } })} /> : tk.timeEstimate,
    });
  if (jira && tk.timeRemaining) rows.push({ name: t("Time left"), body: tk.timeRemaining });
  // Linear's are picked under the title.
  if (!linear && tk.labels?.length) rows.push({ name: t("Labels"), body: tk.labels.join(", ") });
  return (
    <div className="tk-page">
      <div className="tk-read">
        <div className="tk-col">
          <header className="tk-head">
            <div className="tk-head-top">
              <span className="mono tk-key">{tk.key}</span>
              <span className="ellipsis">{tk.whereLabel}</span>
              <div className="tk-open">
                <button className="btn btn-sm" aria-label={t("Edit title and description")} data-tip={t("Rewrite its title and description, with AI or by hand")} onClick={() => nav.projectId && openNewTicket({ projectId: nav.projectId, edit: { key: tk.key, source: tk.source } })}>
                  <Icon name="edit" size={12} />
                  <span>{t("Edit")}</span>
                </button>
                {tk.url && (
                  <>
                    <button className="btn btn-sm" aria-label={t("Open in {tracker}", { tracker })} onClick={() => openExternal(tk.url)}>
                      <Icon name="external" size={12} />
                      <span>{t("Open in {tracker}", { tracker })}</span>
                    </button>
                    <button className="btn btn-sm btn-icon" aria-label={t("Copy {tracker} link", { tracker })} data-tip={t("Copy {tracker} link", { tracker })} onClick={() => copyToClipboard(tk.url)}>
                      <Icon name="copy" size={13} />
                    </button>
                  </>
                )}
              </div>
            </div>
            <h1>{tk.title}</h1>
            <div className="tk-props">
              <FieldMenu
                id="tk-status"
                label={t("Status")}
                lead={<Ring status={tk.status} />}
                mark={(o) => <Ring status={o.status} />}
                current={statusOf(tk)}
                options={(statuses.data ?? []).map((o) => ({ ...o, name: sayStatus(tk.source, o.name) }))}
                busy={setStatus.isPending ? t("Moving to {status}…", { status: sayStatus(tk.source, setStatus.variables?.name ?? "") }) : undefined}
                onPick={(to) => setStatus.mutate({ ...here, to, name: statuses.data?.find((o) => o.id === to)?.name ?? "" })}
              />
              <FieldMenu
                id="tk-assignee"
                label={t("Assignee")}
                lead={<Assignee name={tk.assignee} picture={tk.assigneeAvatar} decorative />}
                mark={(o) => <Assignee name={o.id === UNASSIGN ? NOBODY : o.name} decorative />}
                current={assigneeName(tk.assignee)}
                options={[...(assignees.data ?? []), { id: UNASSIGN, name: t("Unassigned") }]}
                busy={setAssignee.isPending ? (setAssignee.variables?.name === NOBODY ? t("Unassigning…") : t("Assigning to {name}…", { name: setAssignee.variables?.name ?? "" })) : undefined}
                onPick={(id) => setAssignee.mutate({ ...here, to: id === UNASSIGN ? "" : id, name: assignees.data?.find((o) => o.id === id)?.name ?? NOBODY })}
              />
              {tracked && f?.priorities.length ? (
                <FieldMenu id="tk-priority" label={t("Priority")} lead={<Prio t={tk} bare />} mark={(o) => <PrioOption name={o.name} />} current={tk.priority || t("No priority")} options={f.priorities} busy={busy("priority")} onPick={(priority) => edit({ priority })} />
              ) : (
                <Prio t={tk} />
              )}
              {/* Every Trello card is a card, every Asana task a task: only Jira and GitHub have types to tell. */}
              {jira && f?.types.length ? (
                <FieldMenu id="tk-type" label={t("Type")} current={tk.kind} options={f.types} busy={busy("kind")} onPick={(kind) => edit({ kind })} />
              ) : (
                (jira || (github && tk.kind !== "Issue")) && <span className="tk-kind">{tk.kind}</span>
              )}
              {linear && (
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
            <TicketFiles t={tk} pictures={media} />
            <PictureSource.Provider value={source}>
              <TicketComments t={tk} name={tracker} html={media && (github || "pictures")} ask={commentsHidden && ask} />
            </PictureSource.Provider>
          </div>
        </div>
      </div>
      <aside className="tk-side" aria-label={t("Work")}>
        <h2 className="label">{t("Work")}</h2>
        <TicketLine t={tk} home={home} branch={branch} releases={releases} shipped={shipped} suggestion={suggestion} onRelease={onRelease} onDismiss={onDismiss} />
        {rows.length > 0 && (
          <dl className="tk-kvs">
            {rows.map((r) => (
              <div key={r.name}>
                <dt>{r.id ? <label htmlFor={r.id}>{r.name}</label> : r.name}</dt>
                <dd className={r.className}>{r.body}</dd>
              </div>
            ))}
          </dl>
        )}
      </aside>
    </div>
  );
}

/** The ticket's way to a release, as stations down a line: the ticket, its branch, its pull request, then the release it
 * ships in. What comes next along it is the page's loud button. */
function TicketLine({
  t: tk,
  home,
  branch,
  releases,
  shipped,
  suggestion,
  onRelease,
  onDismiss,
}: {
  t: Ticket;
  home?: string;
  branch?: BranchView;
  releases: Rel[];
  shipped?: string;
  suggestion?: Suggestion;
  onRelease: (v: string) => void;
  onDismiss: () => void;
}) {
  const nav = useNav();
  const { label } = useTagV(nav.projectId);
  const activity = useTicketActivity(tk).data;
  // Its pull request, from the lists the app already reads: asking the host from here could ask to sign in to it.
  const pid = tk.branchProject ?? nav.projectId!;
  const prs = useQuery({ ...prsQuery(pid), enabled: false });
  const pr = tk.branch ? prOfBranch(prs.data?.items, tk.branch) : undefined;
  const read = useReadPrs(pid, pr ? [pr.number] : [], prs.dataUpdatedAt);
  const d = pr && read.get(pr.number);
  const step = pr && prStep(pr, d);
  const openPr = useOpenPr(pid);
  const opening = usePendingBranches("prs.create", pid).includes(tk.branch ?? "");
  const aiChecks = useAiOn("criteria");
  const aiWrites = useAiOn("ticket");
  // The AI dialog open on the branch's work.
  const [ai, setAi] = useState<"check" | "update">();
  const rel = releases.find((r) => r.version === tk.release);
  const next = ticketNext({ done: tk.status === "done", shipped: !!shipped, branch: tk.branch, view: branch, pr, read: !!prs.data });
  const loud = (what: typeof next) => `btn btn-sm${next === what ? " btn-primary" : ""}`;
  const go = (then: () => void) => () => {
    if (tk.branchProject) nav.setProject(tk.branchProject);
    then();
  };
  // Nothing on it yet for AI to read; one in another project isn't known here.
  const bare = branch?.ahead === 0;
  // None is open for it, and it holds work: one can be.
  const canOpen = !!prs.data && !!branch?.parent && branch.ahead > 0 && !branch.merged && (!pr || pr.state === "closed");
  const status = statusOf(tk);
  const stops: LineStop[] = [];

  stops.push({
    key: "ticket",
    name: t("Ticket"),
    at: "on",
    body: (
      <>
        <span className="tk-stn-text">{activity?.statusAt ? t("{status} {duration}", { status, duration: lasted(activity.statusAt) }) : status}</span>
        {activity?.createdAt && (
          <span className="tk-stn-meta">
            {activity.createdBy ? t("Opened {ago} by {author}", { ago: ago(activity.createdAt), author: activity.createdBy }) : t("Opened {ago}", { ago: ago(activity.createdAt) })}
          </span>
        )}
      </>
    ),
  });
  // Shipped with its branch gone, it has nothing left to say of them.
  if (tk.branch || !shipped) {
    stops.push({
      key: "branch",
      name: t("Branch"),
      at: tk.branch ? "on" : undefined,
      body: tk.branch ? (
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
          <AgentState b={branch} />
          <span className="tk-stn-acts">
            <button className={loud("branch")} onClick={go(() => { nav.selectBranch(tk.branch!); nav.go({ name: "workspace" }); })}>{t("Go to branch")}</button>
          </span>
          <span className="tk-stn-acts">
            {!bare && aiChecks && (
              <button className="btn btn-sm btn-ghost" data-tip={t("AI reads the ticket and the branch's changes, and says which acceptance criteria they seem to meet")} onClick={() => setAi("check")}>
                <Icon name="sparkle" size={11} />
                {t("Check criteria")}
              </button>
            )}
            {!bare && aiWrites && (
              <button className="btn btn-sm btn-ghost" data-tip={t("AI brings the ticket up to date with the branch's work. You review it before it is saved")} onClick={() => setAi("update")}>
                <Icon name="sparkle" size={11} />
                {t("Update ticket")}
              </button>
            )}
          </span>
        </>
      ) : (
        <>
          <span className="tk-stn-text">{t("No branch yet")}</span>
          {rel && <span className="tk-stn-meta">{tx("Branches off {branch}", { branch: <span className="mono">{rel.branch}</span> })}</span>}
          <span className="tk-stn-acts">
            <button className={loud("start")} onClick={() => nav.openNewItem({ release: rel?.version, ticket: tk.key, description: tk.title, kind: isBug(tk) || /fix/i.test(tk.kind) ? "fix" : "feat" })}>
              <Icon name="plus" size={11} />
              {t("Start a branch")}
            </button>
          </span>
        </>
      ),
    });
    const ring = step && prRing(step);
    stops.push({
      key: "pr",
      name: t("Pull request"),
      at: step === "merged" || (!pr && branch?.merged) ? "on" : ring === "missing" ? "fail" : ring === "warn" ? "warn" : undefined,
      body: (
        <>
          {pr ? (
            <span className="tk-stn-text"><span className="mono">#{pr.number}</span> · <span className={prColor(step!)}>{prWords(pr, step!, d)}</span></span>
          ) : branch?.merged ? (
            <span className="tk-stn-meta">{t("Merged into {branch}", { branch: branch.parent ?? "" })}</span>
          ) : (
            !canOpen && !(tk.branch && !prs.data) && <span className="tk-stn-meta faint">{t("Opens from the branch")}</span>
          )}
          {(pr || canOpen || (tk.branch && !prs.data)) && (
            <span className="tk-stn-acts">
              {canOpen && (
                <button className={loud("open")} disabled={opening || isDiverged(branch)} data-tip={isDiverged(branch) ? t("Origin has another history of it: force push the branch first") : undefined} onClick={go(() => { openPr.mutate({ projectId: pid, branch: tk.branch! }); nav.go({ name: "prs" }); })}>
                  <Busy on={opening}>{null}</Busy>
                  <span className="ellipsis">{tx("Open pull request into {parent}", { parent: <span className="mono">{branch.parent}</span> })}</span>
                </button>
              )}
              {pr ? (
                <button className={loud("pr")} onClick={go(() => nav.go({ name: "prs", number: pr.number }))}>{t("Show pull request")}</button>
              ) : (
                !canOpen && <button className="btn btn-sm" onClick={go(() => nav.go({ name: "prs" }))}>{t("Pull requests")}</button>
              )}
            </span>
          )}
        </>
      ),
    });
  }
  // A project with no release open has none to plan it into.
  if (shipped || releases.length)
    stops.push({
      key: "release",
      name: t("Release"),
      at: shipped ? "on" : undefined,
      body: shipped ? (
        <span className="tk-stn-text">{t("Shipped in {release}", { release: label(shipped) })}</span>
      ) : (
        <>
          <MenuChoice
            className={rel ? "tk-rel" : "select menu-select tk-rel-none"}
            label={t("Release")}
            value={rel?.version ?? ""}
            mark={rel && <span className="tag">{releaseTagLabel(rel.tag)}</span>}
            options={[...releases.map((r) => ({ value: r.version, label: r.version, hint: releaseTagLabel(r.tag) })), { value: "", label: t("Unplanned") }]}
            onChange={onRelease}
          />
          {suggestion && !rel && (
            <div className="col note-box tk-suggest">
              <span className="row" style={{ gap: 6, fontWeight: 500 }}>
                <Icon name="sparkle" size={12} />
                {suggestion.kind === "fix" ? t("Suggested: a fix in {release}", { release: label(suggestion.release) }) : t("Suggested: a feature in {release}", { release: label(suggestion.release) })}
              </span>
              <span className="muted">{suggestion.reason}</span>
              <div className="row" style={{ justifyContent: "flex-end" }}>
                <button className="btn btn-sm btn-ghost" onClick={onDismiss}>{t("Dismiss")}</button>
                <button className="btn btn-sm" onClick={() => onRelease(suggestion.release)}>{t("Accept")}</button>
              </div>
            </div>
          )}
        </>
      ),
    });
  stops[stops.length - 1].big = true;
  return (
    <>
      <WorkLine stops={stops} />
      {ai && nav.projectId && tk.branch && (ai === "check" ? (
        <CheckCriteria t={tk} projectId={nav.projectId} tracker={SRC[tk.source]} wip={!!branch?.wip} onClose={() => setAi(undefined)} />
      ) : (
        <UpdateTicket t={tk} projectId={nav.projectId} tracker={SRC[tk.source]} wip={!!branch?.wip} onClose={() => setAi(undefined)} />
      ))}
    </>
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
    patch: (qc, v) => editedTicket(qc, nav.projectId, tk, (x) => ({ ...x, fixVersions: v.versions.map((id) => versions.data?.find((o) => o.id === id)?.name ?? id) })),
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
      none={t("version|None")}
      empty={t("No versions in this project")}
      search={t("Filter versions")}
      missing={t("Couldn't find every fix version in the project, nothing changed")}
      onSave={(ids) => save.mutate({ id: tk.conn, key: tk.key, versions: ids })}
    />
  );
}
