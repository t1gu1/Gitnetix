import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { prRefs, ticketsQuery, useAction, useAgents, useAiOn, useCommits, useOverview, usePendingBranches, usePr, usePrBlobs, usePrDiff, usePrFiles, useProjectPrefs, usePrs, useReadPrs, useRuns, useSending } from "../api/hooks";
import { openExternal, rpc, RpcError } from "../api/transport";
import type { Blobs, BranchView, Overview, PrComment, PrDetail, PrFork, PrSummary, PrThread } from "../api/types";
import { MenuChoice } from "../components/AgentPicker";
import { Avatar } from "../components/Avatar";
import { DiffView, FileModes, type DiffAt, type DiffMode, type Review } from "../components/DiffView";
import { Icon } from "../components/Icon";
import { dataUrl, decodeText, ImageDiff, isImage, MARKDOWN, useImageMode } from "../components/ImageDiff";
import { PictureSource } from "../components/Picture";
import { Resizer, usePaneWidth } from "../components/Resizer";
import { AddReaction } from "../components/TicketComments";
import { AgentState, WorkLine, type LineStop } from "../components/WorkLine";
import { TextArea, WriteBox } from "../components/WriteBox";
import { WriteOptions } from "../components/WriteOptions";
import { ago, Busy, EmptyState, ErrorBox, Header, ListLoading, ListNote, Loading, Markdown, MarkdownDoc, MEDIA, MediaAsk, Modal, NewDot, repoPath, Seg, swipeProps } from "../components/ui";
import { t, tn, tx } from "../i18n";
import { useDraft } from "../lib/drafts";
import { takeFocus, useFocusBack } from "../lib/focusBack";
import { useFollow, useNav } from "../lib/nav";
import { usePick, useRowInView } from "../lib/pick";
import { hostShows, mergeNext, openPrOf, PR_GROUPS, prColor, prGroup, prGroupLabel, prRing, prStep, prWords, type PrStep } from "../lib/prStatus";
import { useStored, useStoredFlag } from "../lib/stored";
import { agentKey, useHidden, wtKey } from "../lib/tasks";
import { copyToClipboard, toast } from "../lib/toast";
import { markOpened, useUnread } from "../lib/useNews";
import { FileList, fileOrder, useFold } from "./Workspace";
import { useStartOn } from "./Worktrees";

type View = "conversation" | "files";
/** Whose pull requests the list shows: the user's own, the ones asking for their review, everyone's. */
type Who = "mine" | "review" | "all";
type Shown = "open" | "closed";

/** The reactions Git hosts take, by the code the engine names them with. */
const REACTIONS: Record<string, string> = { "👍": "THUMBS_UP", "👎": "THUMBS_DOWN", "😄": "LAUGH", "🎉": "HOORAY", "😕": "CONFUSED", "❤️": "HEART", "🚀": "ROCKET", "👀": "EYES" };
const EVERY = Object.keys(REACTIONS);

/** What a Git host is called, and what it lets Gitnetix do with a pull request: what it can't do gets no control. */
interface Host {
  name: string;
  /** Opens a closed one again. */
  reopens: boolean;
  /** Takes its author's own vote. */
  authorVotes: boolean;
  /** Its API resolves conversations. */
  resolves: boolean;
  /** A comment can be on several lines. */
  ranges: boolean;
  /** Comments take a suggestion block, which the author applies in one click. */
  suggests: boolean;
  /** The reactions its comments take. */
  reacts: string[];
}
const HOSTS: Record<string, Host> = {
  github: { name: "GitHub", reopens: true, authorVotes: false, resolves: true, ranges: true, suggests: true, reacts: EVERY },
  gitlab: { name: "GitLab", reopens: true, authorVotes: true, resolves: true, ranges: true, suggests: true, reacts: EVERY },
  azure: { name: "Azure DevOps", reopens: true, authorVotes: true, resolves: true, ranges: true, suggests: false, reacts: ["👍"] },
  bitbucket: { name: "Bitbucket", reopens: false, authorVotes: true, resolves: true, ranges: false, suggests: false, reacts: [] },
  gitea: { name: "Gitea", reopens: true, authorVotes: false, resolves: false, ranges: false, suggests: false, reacts: EVERY },
};

/** The host the project's pull requests live on, from the cached list. */
const useHost = (pid: string) => HOSTS[usePrs(pid).data?.provider ?? ""] ?? HOSTS.github;

const isOpen = (p: PrSummary) => p.state === "open" || p.state === "draft";
/** Whether `p` waits for the user's review. A draft doesn't yet, even with them picked as a reviewer. */
const asksMe = (p: PrSummary) => p.state === "open" && p.reviewRequested;
/** Whether the list shows `p` with these filters. A review is only ever asked on an open one. */
const listed = (p: PrSummary, who: Who, shown: Shown) => (who === "review" ? p.reviewRequested && isOpen(p) : (who === "all" || p.mine) && isOpen(p) === (shown === "open"));

export function PullRequests({ initial }: { initial?: number }) {
  const nav = useNav();
  const pid = nav.projectId!;
  const qc = useQueryClient();
  const prs = usePrs(pid);
  const ov = useOverview(pid).data;
  // "others" was once a filter of its own; everyone's holds them.
  const [who, setWho] = useStored<Who>("gnx.prs.who", "mine", (s) => (s === "review" ? s : s === "all" || s === "others" ? "all" : "mine"), String);
  const [state, setState] = useState<Shown>("open");
  const [group, setGroup] = useStored<"status" | "person">("gnx.prs.group", "status");
  const [search, setSearch] = useStored("gnx.prs.search", "");
  const [pane, setPane] = useState<"list" | "detail">(initial ? "detail" : "list");
  // Pull requests opening here, from the New pull request button or a branch's menu: each a row, then picked once open.
  const { runs, shown: run, show } = useRuns<{ branch: string; base?: string }, PrSummary>("prs.create", pid, !!initial, () => setPane("detail"));
  const opening = runs.filter((r) => r.status === "pending");
  const aiWrites = useAiOn("pr");
  const listW = usePaneWidth("gnx.pane.prs", 400, 280, 720);
  const all = prs.data?.items ?? [];
  const fork = prs.data?.fork ?? undefined;
  const term = search.trim().toLowerCase();
  const items = all.filter((p) => !term || `#${p.number} ${p.title} ${p.head} ${p.author}`.toLowerCase().includes(term));
  // The open pull request's checks and reviews are fetched on their own, so a sync refreshes them too.
  const sync = () => {
    prs.refetch();
    qc.invalidateQueries({ queryKey: ["pr", pid] });
  };
  // Another repository's pull requests, numbered on their own: the list starts over, none of the old one stays picked or read.
  const move = useAction("projects.setPrefs");
  const pickRepo = (to: string) =>
    fork &&
    move.mutate(
      { projectId: pid, prRepo: { origin: fork.origin, to } },
      {
        onSuccess: () => {
          choose(undefined);
          for (const k of ["prs", "pr"]) qc.resetQueries({ queryKey: [k, pid] });
        },
      },
    );
  const list = items.filter((p) => listed(p, who, state));
  // News not opened yet has a red dot, and so does each filter that would bring a hidden one into view.
  const unread = useUnread(pid).prs;
  const hidden = items.filter((p) => unread.includes(p.number) && !list.includes(p));
  const news = (w: Who, s: Shown) => (w !== who || s !== state) && hidden.some((p) => listed(p, w, s));
  // The user's own are read in full for the news, so their rows say what they wait for whatever the host's list tells.
  const read = useReadPrs(pid, all.filter((p) => p.mine && isOpen(p)).map((p) => p.number), prs.dataUpdatedAt);
  const step = (p: PrSummary) => prStep(p, read.get(p.number));
  const groupOf = (p: PrSummary) => prGroup(p, step(p));
  // By person only when others' pull requests show: Mine is all one person.
  const by = who === "mine" ? "status" : group;
  const people = [...new Set(list.map((p) => p.author))].sort((a, b) => a.localeCompare(b));
  // Each person's pull requests in the status groups' order; the sort is stable, so the latest updated stay first within a status.
  const rows = by === "person" ? [...list].sort((a, b) => PR_GROUPS.indexOf(groupOf(a)) - PR_GROUPS.indexOf(groupOf(b))) : list;
  const grouped = (by === "person" ? people.map((n) => ({ id: n, label: n })) : PR_GROUPS.map((g) => ({ id: g as string, label: prGroupLabel(g) })))
    .map((g) => {
      const items = rows.filter((p) => (by === "person" ? p.author : groupOf(p)) === g.id);
      // With others' pull requests, a status group splits by author, in the By person order.
      const subs = who === "mine" || by === "person" ? [{ who: "", items }] : people.map((n) => ({ who: n, items: items.filter((p) => p.author === n) })).filter((s) => s.items.length);
      return { ...g, items, subs };
    })
    .filter((g) => g.items.length);
  const first = grouped[0]?.subs[0]?.items[0]?.number;
  const at = usePick({ key: `${who}/${state}`, first: first ? String(first) : undefined, listed: (n) => list.some((p) => p.number === +n), there: (n) => all.some((p) => p.number === +n) }, initial ? String(initial) : undefined);
  const choose = (n?: number) => {
    at.pick(n ? String(n) : undefined);
    show(undefined);
  };
  // Open now: picked like any other, as the run itself is forgotten after a while.
  if (run?.data) choose(run.data.number);
  const current = run?.status === "pending" ? undefined : at.id ? +at.id : undefined;
  const inView = useRowInView(current ?? run?.id, !!prs.data);
  const open = (n: number) => {
    choose(n);
    setPane("detail");
  };
  useFollow((r) => (r.name === "prs" && r.number ? open(r.number) : setPane("list")));
  // The pull request picked here, by a click or a link, is opened: its dot goes, now or once it has one.
  const picked = at.picked ? +at.picked : undefined;
  const fresh = picked !== undefined && unread.includes(picked);
  useEffect(() => {
    if (fresh) markOpened(qc, pid, "prs", picked);
  }, [fresh, picked, pid]);
  // Where each one goes is said only when they don't all go to the same branch.
  const routes = new Set(list.map((p) => p.base)).size > 1;
  const errCode = prs.error instanceof RpcError ? prs.error.code : undefined;
  const repo = prs.data && `${prs.data.repo.owner}/${prs.data.repo.repo}`;
  const host = HOSTS[prs.data?.provider ?? ""] ?? HOSTS.github;
  const providers = () => nav.go({ name: "menu", section: "git" });
  const retry = (primary?: boolean) => (
    <button className={primary ? "btn btn-primary btn-md" : "btn btn-sm"} disabled={prs.isFetching} onClick={sync}>
      <Busy on={prs.isFetching}>{t("Retry")}</Busy>
    </button>
  );

  return (
    <>
      <Header
        title={t("Pull requests")}
        sub={`${ov?.project.name ?? ""}${prs.data ? ` · ${host.name} ${repo}` : ""}`}
        hideWide
        onBack={pane === "detail" ? () => setPane("list") : undefined}
        right={pane === "list" && prs.data && <NewPr pid={pid} repo={repo} fork={fork} onOpened={open} narrow />}
      />
      {/* A failed refresh keeps the list it already has: the page shows the error only when it has nothing to show. */}
      {prs.error && !prs.data ? (
        <EmptyState
          icon="pr"
          title={errCode === "unsupported" ? t("Git provider not supported") : errCode === "not_connected" ? t("No Git provider connected") : t("Couldn't load pull requests")}
          action={
            errCode === "unsupported" || errCode === "not_connected" ? (
              <button className="btn btn-primary btn-md" onClick={providers}>{t("Open Git providers")}</button>
            ) : (
              <div className="row wrap">
                {retry(true)}
                <button className="btn btn-md" onClick={providers}>{t("Open Git providers")}</button>
              </div>
            )
          }
        >
          {prs.error.message}
        </EmptyState>
      ) : (
        <>
          {/* The branch map's toolbar: the title, the filters, then search, sync and the new pull request. In a narrow
              window the detail pane goes without it. */}
          <div className="map-bar pr-bar" data-detail={pane === "detail" || undefined}>
            <h2 className="map-title hide-narrow">{t("Pull requests")}</h2>
            {repo && <span className="pr-where pr-repo-name mono hide-narrow" data-tip={`${host.name} · ${repo}`}><span className="ellipsis">{host.name}</span> <span className="ellipsis">· {repo}</span></span>}
            <Seg<Who>
              label={t("Whose pull requests")}
              value={who}
              onChange={setWho}
              options={(["mine", "review", "all"] as Who[]).map((w) => ({
                value: w,
                label: (
                  <>
                    {w === "mine" ? t("prs|Mine") : w === "review" ? t("To review") : t("prs|Everyone")}
                    {prs.data && <> <span className="faint">{items.filter((p) => listed(p, w, state)).length}</span></>}
                    {news(w, state) && <NewDot />}
                  </>
                ),
              }))}
            />
            {who !== "review" && (
              <Seg<Shown>
                label={t("State")}
                value={state}
                onChange={setState}
                options={(["open", "closed"] as Shown[]).map((s) => ({ value: s, label: <>{s === "open" ? t("prs|Open") : t("prs|Closed")}{news(who, s) && <NewDot />}</> }))}
              />
            )}
            {who !== "mine" && (
              <MenuChoice className="select menu-select tk-group" label={t("Group by")} value={by} onChange={(v) => setGroup(v as typeof group)} options={[{ value: "status", label: t("By status") }, { value: "person", label: t("By person") }]} />
            )}
            <div className="bar-end">
              <div className="pr-search">
                <Icon name="search" size={13} className="faint" />
                <label htmlFor="pr-q" className="sr-only">{t("Search pull requests")}</label>
                <input id="pr-q" className="input" placeholder={t("Number, title, branch or author")} value={search} onChange={(e) => setSearch(e.target.value, false)} onBlur={() => setSearch(search)} />
              </div>
              {unread.length > 0 && (
                <button className="btn btn-sm btn-icon" aria-label={t("Mark all as seen")} data-tip={tn(unread.length, "Mark all as seen: clears the red dots of {n} pull request", "Mark all as seen: clears the red dots of {n} pull requests")} onClick={() => markOpened(qc, pid, "prs")}>
                  <Icon name="check" size={14} />
                </button>
              )}
              <button className="btn btn-sm btn-icon" aria-label={t("Sync now")} data-tip={prs.dataUpdatedAt ? t("Sync now · synced {ago}", { ago: ago(new Date(prs.dataUpdatedAt).toISOString()) }) : t("Sync now")} onClick={sync}>
                <Busy on={prs.isFetching}><Icon name="refresh" size={14} /></Busy>
              </button>
              <NewPr pid={pid} repo={repo} fork={fork} onOpened={open} />
            </div>
          </div>
          <div className="body split">
            <section aria-label={t("Pull request list")} aria-busy={prs.isLoading || undefined} className="master" style={{ "--master-w": `${listW.width}px` } as CSSProperties} data-pane data-active={pane === "list"}>
              {fork?.parent && (
                <div className="master-tools">
                  <ForkPick fork={fork} onPick={pickRepo} />
                </div>
              )}
              <div ref={inView} className="scroll pr-list">
                {prs.error && <ListNote text={prs.error.message}>{retry()}</ListNote>}
                {(prs.isLoading || move.isPending) && <ListLoading text={t("Reading pull requests…")} />}
                {opening.length > 0 && (
                  <div>
                    <div className="group-head">
                      <span>{t("pr|Opening")}</span>
                      <span className="mono">{opening.length}</span>
                    </div>
                    {opening.map((r) => (
                      <button key={r.id} className="item-btn pr-row" aria-pressed={r.id === run?.id} onClick={() => { show(r.id); setPane("detail"); }}>
                        <span className="spinner" aria-hidden="true" />
                        <span className="pr-row-line">
                          <span className="pr-row-title">{t("Opening pull request…")}</span>
                        </span>
                        <span className="pr-row-line">
                          <span className="mono pr-row-meta">
                            <span className="ellipsis">{r.vars.branch}{r.vars.base && <Into base={r.vars.base} />}</span>
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {!prs.isLoading && !move.isPending && !list.length && !opening.length && (
                  <div className="tk-none">
                    <strong>{term ? t("No pull requests match “{search}”.", { search: search.trim() }) : nothing(who, state)}</strong>
                    <div className="row wrap">
                      {term && <button className="btn btn-sm" onClick={() => setSearch("")}>{t("Clear search")}</button>}
                      {who !== "all" && items.some((p) => listed(p, "all", state)) && <button className="btn btn-sm" onClick={() => setWho("all")}>{t("Show everyone's pull requests")}</button>}
                    </div>
                  </div>
                )}
                {grouped.map((g) => (
                  <div key={g.id}>
                    <div className="group-head" data-who={by === "person" || undefined}>
                      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {by === "person" && <Avatar name={g.id} picture={g.items[0]?.authorAvatar} size={18} decorative />}
                        {g.label}
                      </span>
                      <span className="mono">{g.items.length}</span>
                    </div>
                    {g.subs.map((s) => (
                      <Fragment key={s.who}>
                        {s.who && (
                          <div className="pr-who-head">
                            <Avatar name={s.who} picture={s.items[0]?.authorAvatar} size={18} decorative />
                            <span className="ellipsis">{s.who}</span>
                            <span className="mono">{s.items.length}</span>
                          </div>
                        )}
                        {s.items.map((p) => (
                          <PrRow
                            key={p.number}
                            p={p}
                            d={read.get(p.number)}
                            step={step(p)}
                            who={who}
                            grouped={by === "status"}
                            route={routes}
                            active={p.number === current}
                            fresh={unread.includes(p.number)}
                            onPick={() => open(p.number)}
                          />
                        ))}
                      </Fragment>
                    ))}
                  </div>
                ))}
              </div>
            </section>
            <Resizer pane={listW} label={t("Resize pull request list")} />
            <main className="detail tk-detail" data-pane data-active={pane === "detail"} {...swipeProps((dir) => dir < 0 && setPane("list"))}>
              {run?.status === "pending" ? (
                <EmptyState busy icon="pr" title={t("Opening pull request")}>
                  <span className="mono">
                    {run.vars.branch}
                    {run.vars.base && ` → ${run.vars.base}`}
                  </span>
                  <br />
                  {aiWrites
                    ? t("Gitnetix pushes the branch, then AI writes the title and description from its commits. It shows here once {host} has it.", { host: host.name })
                    : t("Gitnetix pushes the branch. The pull request shows here once {host} has it.", { host: host.name })}
                </EmptyState>
              ) : current ? (
                <Detail key={current} pid={pid} number={current} listed={all.find((p) => p.number === current)} />
              ) : null}
            </main>
          </div>
        </>
      )}
    </>
  );
}

/** What the list says with nothing in it, before any search. */
const nothing = (who: Who, state: Shown) =>
  who === "review"
    ? t("No review is waiting for you.")
    : who === "mine"
      ? state === "open" ? t("You have no open pull requests.") : t("You have no closed pull requests.")
      : state === "open" ? t("No open pull requests.") : t("No closed pull requests.");

/** The branch a pull request goes to, after the one it comes from. */
const Into = ({ base }: { base: string }) => <> <span className="pr-arrow">→</span> {base}</>;

/** Where a GitHub fork's pull requests go: the repository it was forked from, or the fork itself. Asked until picked. */
function ForkPick({ fork, onPick }: { fork: PrFork; onPick: (to: string) => void }) {
  const to = fork.to ?? fork.origin;
  return (
    <div className="pr-repo">
      <span className="label" aria-hidden="true">{t("Pull requests on")}</span>
      <Seg<string>
        grid
        label={t("Pull requests on")}
        value={to}
        onChange={(r) => r !== to && onPick(r)}
        options={[fork.parent!, fork.origin].map((r) => ({ value: r, label: <span className="mono ellipsis" data-tip={r} data-tip-overflow>{r}</span> }))}
      />
      {!fork.to && <p className="hint">{t("{fork} is your fork of {parent}. Pick {parent} to open your pull requests there.", { fork: fork.origin, parent: fork.parent! })}</p>}
    </div>
  );
}

/** A row of the list: where it stands as a ring, its title and age, then its number and branch (with `route`, the one it
 * goes to) and what it waits for, left out when the filter or the group's heading (`grouped` by status) says it already.
 * Who opened it shows in the heading above. `fresh`: news not opened yet, a red dot before the title. */
function PrRow({ p, d, step, who, grouped, route, active, fresh, onPick }: { p: PrSummary; d?: PrDetail; step: PrStep; who: Who; grouped: boolean; route: boolean; active: boolean; fresh: boolean; onPick: () => void }) {
  const words = prWords(p, step, d);
  const ask = who !== "review" && asksMe(p);
  const quiet = !ask && (step === "open" || (who === "review" && step === "review") || (grouped && (step === "ready" || step === "draft" || step === "merged" || step === "closed")));
  return (
    <button className="item-btn pr-row" aria-pressed={active} onClick={onPick}>
      <span className="tk-ring" data-status={prRing(step)} data-tip={words} aria-hidden="true" />
      <span className="pr-row-line">
        <span className="pr-row-title">
          {fresh && <NewDot tip={!p.mine ? t("New pull request. Open it to clear the dot.") : step === "ready" ? t("Ready to merge. Open it to clear the dot.") : t("New comment. Open it to clear the dot.")} />}
          {p.title}
        </span>
        <span className="pr-row-age">{ago(p.updatedAt)}</span>
      </span>
      <span className="pr-row-line">
        <span className="mono pr-row-meta">
          <span>#{p.number}</span>
          {p.fork && <span className="tag">{t("repo|Fork")}</span>}
          <span className="ellipsis">{p.head}{route && <Into base={p.base} />}</span>
        </span>
        <span className={quiet ? "sr-only" : `pr-row-say ${ask ? "c-current" : (prColor(step) ?? "")}`}>{ask ? t("Waits for your review") : words}</span>
      </span>
    </button>
  );
}

/** The toolbar's button: opens the new pull request modal, then shows the pull request opening (its title and
 * description written by AI takes a while) until it opens. It names the branch at hand when that one has work to open. */
function NewPr({ pid, repo, fork, onOpened, narrow }: { pid: string; repo?: string; fork?: PrFork; onOpened: (n: number) => void; narrow?: boolean }) {
  const nav = useNav();
  const ov = useOverview(pid).data;
  const items = usePrs(pid).data?.items;
  const branch = nav.selectedBranch ?? ov?.currentBranch;
  const [asking, setAsking] = useState(false);
  const create = useAction<PrSummary>("prs.create", { invalidate: [["prs", pid]], success: (r) => (r.fork ? t("Forked {repo} and opened #{number}", { repo: repo ?? "", number: r.number }) : t("Opened #{number}", { number: r.number })) });
  // From the mutation cache, so it still shows after leaving the page and coming back.
  const creating = usePendingBranches("prs.create", pid).length > 0;
  const viaFork = !!fork && !fork.canPush;
  const aiWrites = useAiOn("pr");
  if (!ov) return null;
  const work = ov.branches.some((b) => b.name === branch && b.role === "branch" && b.ahead > 0) && !openPrOf(items, branch);
  return (
    <>
      <button
        className={narrow ? "btn btn-ghost btn-icon" : "btn btn-sm pr-new-btn hide-narrow"}
        aria-label={t("New pull request")}
        aria-disabled={creating || undefined}
        data-tip={creating ? undefined : aiWrites ? t("Pick its branches; AI writes its title and description") : t("New pull request")}
        onClick={() => !creating && setAsking(true)}
      >
        <Busy on={creating}><Icon name="plus" size={narrow ? 16 : 12} /></Busy>
        {!narrow && <span>{creating ? (viaFork ? t("Forking and pushing…") : t("Opening pull request…")) : t("New pull request")}</span>}
        {!narrow && !creating && work && <span className="pr-new-from mono ellipsis">{branch}</span>}
      </button>
      {asking && (
        <NewPrModal
          pid={pid}
          repo={repo}
          fork={fork}
          start={branch ?? ov.defaultBranch}
          onClose={() => setAsking(false)}
          onShow={(n) => {
            setAsking(false);
            onOpened(n);
          }}
          onCreate={(args) => {
            setAsking(false);
            create.mutate({ projectId: pid, ...args });
          }}
        />
      )}
    </>
  );
}

/** Branches to pick as a pull request's base or head: every branch here but `not`, the parent, default branch, releases
 * and the checked-out one noted. */
function branchOptions(ov: Overview, not: string | null, parent?: string | null) {
  return ov.branches
    .filter((b) => b.exists && b.name !== not)
    .map((b) => ({
      value: b.name,
      label: b.name,
      hint: b.name === parent ? t("parent") : b.name === ov.defaultBranch ? t("default") : b.role === "release" ? t("release") : b.checkedOut ? t("checked out") : undefined,
    }));
}

const COMMITS_SHOWN = 6;

/** A new pull request: the branch it comes from (the selected or checked-out one) and the one it merges into (its
 * parent), each one to change; on a fork of a repository you can push to, the repository it opens on. Under them, the
 * commits it would bring, or why it can't open. */
function NewPrModal({ pid, repo, fork, start, onClose, onShow, onCreate }: {
  pid: string;
  repo?: string;
  fork?: PrFork;
  start: string;
  onClose: () => void;
  onShow: (n: number) => void;
  onCreate: (args: { branch: string; base: string; to?: string }) => void;
}) {
  const ov = useOverview(pid).data!;
  const items = usePrs(pid).data?.items;
  const [from, setFrom] = useState(start);
  // Null: the From branch's parent, following it when From changes.
  const [picked, setPicked] = useState<string | null>(null);
  const bv = ov.branches.find((b) => b.name === from);
  const aiWrites = useAiOn("pr");
  const viaFork = !!fork && !fork.canPush;
  // Origin is your fork of a repository: the pull request opens there (to contribute) or in the fork itself.
  const repos = fork?.parent && fork.canPush ? { parent: fork.parent, origin: fork.origin } : null;
  const [on, setOn] = useState(fork?.to ?? fork?.origin ?? "");
  // The default branch has no base: through a fork, it goes to origin's copy of it.
  const to = picked ?? bv?.parent ?? ov.defaultBranch;
  const self = to === from;
  const commits = useCommits(pid, self ? undefined : from, 50, false, to);
  const already = openPrOf(items, from);
  // Without the row marking where it left its base.
  const list = (commits.data ?? []).filter((c) => !c.base);
  const blocked =
    self && !viaFork
      ? t("{branch} can't merge into itself: pick another branch to merge into.", { branch: from })
      : bv && !viaFork && (!bv.remote || bv.ahead - bv.upstreamAhead <= 0) && to === bv.parent
        ? t("Push commits to {branch} before opening a pull request.", { branch: from })
        : !self && commits.data && list.length === 0
          ? t("{branch} has no commits that {base} doesn't have.", { branch: from, base: to })
          : undefined;
  const how = viaFork
    ? t("You can't push to {repo}. This forks it to your GitHub account, pushes {branch} there and opens the pull request on {repo}.", { repo: repo ?? "", branch: from })
    : repos
      ? on === repos.parent
        ? t("Pushes {branch} to your fork {fork}, then opens the pull request on {parent}.", { branch: from, fork: repos.origin, parent: repos.parent })
        : t("Between two branches of your fork {fork}. {parent} sees nothing.", { fork: repos.origin, parent: repos.parent })
      : null;
  const ready = !already && !blocked && (self || !!commits.data);
  return (
    <Modal
      title={t("New pull request")}
      sub={aiWrites ? t("AI writes its title and description from the changes.") : t("Its title and description come from its commits.")}
      hint={<WriteOptions pid={pid} kind="pr" leave={onClose} />}
      onClose={onClose}
      focusSelf
      width={580}
      footer={
        <>
          <button className="btn btn-md btn-primary" disabled={!ready} onClick={() => onCreate({ branch: from, base: to, ...(repos && { to: on }) })}>
            <Icon name={viaFork ? "branch" : aiWrites ? "sparkle" : "pr"} size={13} />
            {viaFork ? t("Fork and open pull request") : t("Open pull request")}
          </button>
        </>
      }
    >
      <div className="pr-new">
        {repos && (
          <div className="field">
            <span className="flabel">{t("Open it on")}</span>
            <Seg<string>
              grid
              label={t("Open it on")}
              value={on}
              onChange={setOn}
              options={[
                { value: repos.parent, label: <span className="pr-on"><span className="mono ellipsis">{repos.parent}</span><small>{t("Contribute to the original")}</small></span> },
                { value: repos.origin, label: <span className="pr-on"><span className="mono ellipsis">{repos.origin}</span><small>{t("Your fork")}</small></span> },
              ]}
            />
          </div>
        )}
        {how && <p className="hint">{how}</p>}
        <div className="pr-from-to">
          <div className="field">
            <label htmlFor="pr-from">{t("pr|From")}</label>
            <MenuChoice
              id="pr-from"
              className="select menu-select mono"
              label={t("pr|From")}
              search={t("Filter branches")}
              value={from}
              options={branchOptions(ov, null)}
              onChange={(b) => {
                setFrom(b);
                setPicked(null);
              }}
            />
          </div>
          <span className="pr-arrow" aria-hidden="true">→</span>
          <div className="field">
            <label htmlFor="pr-to">{t("pr|To")}</label>
            {/* shortcut: on a fork, the branches listed are origin's, not those of the repository it opens on; list that one's from its host if they differ. */}
            <MenuChoice id="pr-to" className="select menu-select mono" label={t("pr|To")} search={t("Filter branches")} value={to} options={branchOptions(ov, viaFork ? null : from, bv?.parent)} onChange={setPicked} />
          </div>
        </div>
        {already ? (
          <div className="pr-already">
            <span>
              {tx("#{number} is already open from {branch} into {base}. Commits you push to it show there.", { number: already.number, branch: <span className="mono">{from}</span>, base: <span className="mono">{already.base}</span> })}
            </span>
            <button className="btn btn-sm" onClick={() => onShow(already.number)}>{t("Show #{number}", { number: already.number })}</button>
          </div>
        ) : blocked ? (
          <div className="err-box warn">{blocked}</div>
        ) : (
          !self && (
            <div className="pr-preview" aria-busy={commits.isFetching || undefined}>
              <div className="pr-preview-head">
                <span className="label">{commits.data ? tn(list.length, "{n} commit", "{n} commits") : t("Commits")}</span>
                {commits.isFetching && <span className="spinner" />}
              </div>
              {commits.error && <div style={{ padding: "8px 12px" }}><ErrorBox error={commits.error} /></div>}
              {list.slice(0, COMMITS_SHOWN).map((c) => (
                <div key={c.sha} className="pr-preview-row">
                  <span className="mono faint">{c.sha.slice(0, 7)}</span>
                  <span className="ellipsis">{c.subject}</span>
                  <span className="mono faint">{ago(c.date)}</span>
                </div>
              ))}
              {list.length > COMMITS_SHOWN && <span className="pr-preview-more">{tn(list.length - COMMITS_SHOWN, "and {n} more commit", "and {n} more commits")}</span>}
            </div>
          )
        )}
      </div>
    </Modal>
  );
}

/** The title and description being edited, and what they were when the edit began. */
interface Edit {
  title: string;
  body: string;
  was: { title: string; body: string };
}

/** The pull request as a page, laid out like a ticket's: what it is, where it stands and what comes next, then its
 * conversation with its way to its base beside it, or its files. Its host is slow to tell the details: `row`, what the
 * list says of it, stands in until then. */
function Detail({ pid, number, listed: row }: { pid: string; number: number; listed?: PrSummary }) {
  const nav = useNav();
  const qc = useQueryClient();
  const q = usePr(pid, number);
  const d = q.data;
  const pr = d ?? row;
  const host = useHost(pid);
  const prefs = useProjectPrefs(pid);
  const ov = useOverview(pid).data;
  const media = prefs.dialogs.prMedia;
  // Pictures behind the host's sign-in (private repository, GitLab or Gitea upload, Azure DevOps attachment) load through the app.
  const pictures = useMemo(() => ({ key: `pr:${pid}`, load: (url: string) => rpc<string>("prs.picture", { projectId: pid, url }) }), [pid]);
  const source = media ? pictures : null;
  const inv = [["pr", pid, number], ["prs", pid]];
  // Shown at once, in the list too, while the refetches come back.
  const become = (now: Partial<Pick<PrDetail, "state" | "title" | "body" | "base">>) => (qc: QueryClient) => {
    qc.setQueryData<PrDetail>(["pr", pid, number], (p) => p && { ...p, ...now });
    qc.setQueryData<{ items: PrSummary[] }>(["prs", pid], (l) => l && { ...l, items: l.items.map((p) => (p.number === number ? { ...p, ...now } : p)) });
  };
  // The branch map refreshes on its own: the merge fetches origin, which says the project changed.
  const merge = useAction("prs.merge", {
    invalidate: inv,
    patch: become({ state: "merged" }),
    success: t("Merged #{number}", { number }),
    // Refused for something that changed since it was read (new commits, a conflict, a rule): the page shows it.
    onError: () => void qc.invalidateQueries({ queryKey: ["pr", pid, number] }),
  });
  const merging = useSending("prs.merge", { projectId: pid, number });
  const ready = useAction("prs.ready", { invalidate: inv, patch: become({ state: "open" }), success: t("#{number} is ready for review", { number }) });
  const close = useAction<{ deleteError: string | null; undo?: string | null }>("prs.close", {
    invalidate: [...inv, ["overview", pid], ["files", pid], ["worktrees"]],
    patch: become({ state: "closed" }),
    success: (r) => (r.deleteError ? undefined : t("Closed #{number}", { number })),
  });
  const reopen = useAction("prs.close", { invalidate: inv, success: t("Reopened #{number}", { number }) });
  // Kept until saved or cancelled, whatever page or pull request is looked at meanwhile: found again, it leaves the focus be.
  const edit = useDraft<Edit>(draftKey(pr, "edit"));
  const [editing, setEditing] = useState(false);
  const update = useAction<unknown, { projectId: string; number: number; title: string; body: string }>("prs.update", {
    invalidate: inv,
    success: t("Saved to {host}", { host: host.name }),
    patch: (qc, v) => {
      // Typed in while it was being saved: still open, against what was saved.
      edit.setForm((f) => (f && (f.title.trim() !== v.title || f.body !== v.body) ? { ...f, was: { title: v.title, body: v.body } } : undefined));
      become({ title: v.title, body: v.body })(qc);
    },
  });
  const gen = useAction<{ title: string; body: string }>("prs.generate", { patch: (_qc, _v, r) => edit.setForm((f) => f && { ...f, title: r.title, body: r.body }) });
  const writing = useSending("prs.generate", { projectId: pid, branch: pr?.head });
  const retarget = useAction<unknown, { projectId: string; number: number; base: string }>("prs.retarget", { invalidate: inv, patch: (qc, v) => become({ base: v.base })(qc) });
  // The branch picked to merge into instead, asked about before it changes; and whether AI rewrites the text for it.
  const [target, setTarget] = useState<string | null>(null);
  const [rewrite, setRewrite] = useState(true);
  const aiWrites = useAiOn("pr");
  const aiResolves = useAiOn("conflict");
  // Open while a review waits to be sent, until told otherwise.
  const started = !!useDraft(draftKey(pr, "review")).text;
  const [reviewing, setReviewing] = useState<boolean>();
  const [confirmClose, setConfirmClose] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(false);
  // Checks not done yet when a merge was asked for: asked about first, not refused, as one can wait forever (an agreement nobody signs).
  const [early, setEarly] = useState(0);
  const [filter, setFilter] = useState<"all" | "open">("all");
  const [view, setView] = useState<View>("conversation");
  // A conversation to see in the code: the files view opens on its file and line.
  const [focus, setFocus] = useState<PrThread | null>(null);
  const files = usePrFiles(pid, d);

  const retry = (
    <button className="btn btn-sm" disabled={q.isFetching} onClick={() => q.refetch()}>
      <Busy on={q.isFetching}>{t("Retry")}</Busy>
    </button>
  );
  if (!pr) return q.error ? <EmptyState icon="pr" title={t("Couldn't load pull request")} action={retry}>{q.error.message}</EmptyState> : <Loading />;
  const open = isOpen(pr);
  const step = prStep(pr, d);
  const asked = asksMe(pr);
  const running = d?.checks.filter((c) => c.status === "run" || c.status === "wait").length ?? 0;
  const threads = d?.threads ?? [];
  const left = threads.filter((x) => x.resolvable && !x.resolved);
  // With the last one resolved, the filter has nothing left to hide.
  const only = filter === "open" && left.length > 0;
  const hidden = !!d && !media && (MEDIA.test(d.body) || d.threads.some((x) => x.comments.some((c) => MEDIA.test(c.body))));
  // Its branch here, when it is not a fork's: its commits, its agent, how far behind its base it is.
  const bv = pr.fork ? undefined : ov?.branches.find((b) => b.name === pr.head && b.exists);
  const show = (v: View, to: PrThread | null = null) => {
    setView(v);
    setFocus(to);
  };
  const goBranch = () => {
    nav.selectBranch(pr.head);
    nav.go({ name: "workspace" });
  };
  const startEdit = () => {
    if (!d) return;
    show("conversation");
    setEditing(true);
    edit.setForm((f) => f ?? { title: d.title, body: d.body, was: { title: d.title, body: d.body } });
  };
  const write = (base: string) => gen.mutate({ projectId: pid, branch: pr.head, base });
  const mergeNow = () => merge.mutate({ projectId: pid, number, head: d?.headSha });

  // One thing to do next, the page's loud button unless the user's own review is what it waits for, or is being written.
  const inReview = !!d && open && (reviewing ?? started);
  const loud = (on: boolean) => `btn btn-sm${on && !inReview ? " btn-primary" : ""}`;
  const next =
    step === "conflict" && bv ? (
      <button className={loud(!asked)} onClick={goBranch}>
        <Icon name={aiResolves ? "sparkle" : "edit"} size={12} />
        {aiResolves ? t("Resolve conflicts with AI") : t("Resolve conflicts")}
      </button>
    ) : pr.state === "draft" ? (
      <button className={loud(!asked && step === "draft")} disabled={!d || ready.isPending} onClick={() => ready.mutate({ projectId: pid, number })}>
        <Busy on={ready.isPending}>{null}</Busy>
        {t("Ready for review")}
      </button>
    ) : open ? (
      <button
        className={loud(!asked && !!d && mergeNext(d, step))}
        disabled={!d || merging || d.conflict}
        data-tip={d?.conflict ? t("Its conflicts with {base} must be resolved first", { base: pr.base }) : undefined}
        onClick={() => (running ? setEarly(running) : mergeNow())}
      >
        {merging && <span className="spinner" />}
        {merging ? t("Merging into {branch}…", { branch: pr.base }) : t("Merge into {branch}", { branch: pr.base })}
      </button>
    ) : pr.state === "closed" && host.reopens ? (
      <button className="btn btn-sm" disabled={reopen.isPending} onClick={() => reopen.mutate({ projectId: pid, number, reopen: true })}>
        <Busy on={reopen.isPending}>{null}</Busy>
        {t("Reopen")}
      </button>
    ) : null;

  return (
    <div className="tk-page pr-page" data-files={view === "files" || undefined}>
      <div className="tk-read">
        <div className="tk-col">
          <header className="tk-head">
            <div className="tk-head-top">
              <span className="mono tk-key">#{pr.number}</span>
              {pr.fork && <span className="tag" data-tip={t("Its branch lives in a fork")}>{t("repo|Fork")}</span>}
              <span className="pr-by">
                <span>
                  <Avatar name={pr.author} picture={pr.authorAvatar} size={18} decorative />
                  <span className="ellipsis">{pr.mine ? t("You") : pr.author}</span>
                </span>
                <span className="faint">{t("updated {ago}", { ago: ago(pr.updatedAt) })}</span>
              </span>
              <div className="tk-open">
                {open && (
                  <button className="btn btn-sm" aria-label={t("Edit title and description")} data-tip={t("Edit title and description")} disabled={!d || !!edit.form} onClick={startEdit}>
                    <Icon name="edit" size={12} />
                    <span>{t("Edit")}</span>
                  </button>
                )}
                <button className="btn btn-sm" aria-label={t("Open on {host}", { host: host.name })} onClick={() => openExternal(pr.url)}>
                  <Icon name="external" size={12} />
                  <span>{t("Open on {host}", { host: host.name })}</span>
                </button>
                <button className="btn btn-sm btn-icon" aria-label={t("Copy {host} link", { host: host.name })} data-tip={t("Copy {host} link", { host: host.name })} onClick={() => copyToClipboard(pr.url)}>
                  <Icon name="copy" size={13} />
                </button>
                {open && (
                  <button className="btn btn-sm btn-icon btn-danger" aria-label={t("Close pull request")} data-tip={t("Close pull request")} disabled={close.isPending} onClick={() => setConfirmClose(true)}>
                    <Icon name="prClosed" size={14} />
                  </button>
                )}
              </div>
            </div>
            <h1>{pr.title}</h1>
            <div className="pr-status">
              <span className="pr-say">
                <span className="tk-ring" data-status={prRing(step)} aria-hidden="true" />
                <span className={asked ? undefined : prColor(step)}>{asked ? t("Waits for your review") : prWords(pr, step, d)}</span>
              </span>
              <span className="pr-acts">
                {open && (
                  <button className={loud(asked)} aria-expanded={inReview} disabled={!d} onClick={() => setReviewing(!inReview)}>
                    {t("Review")}
                  </button>
                )}
                {next}
              </span>
            </div>
            {inReview && <ReviewForm pid={pid} d={d} focus={reviewing} onDone={() => setReviewing(false)} />}
          </header>

          {early > 0 && (
            <Modal
              title={t("Merge before the checks are done?")}
              onClose={() => setEarly(0)}
              footer={
                <>
                  <button className="btn btn-md" autoFocus onClick={() => setEarly(0)}>{t("Back")}</button>
                  <button
                    className="btn btn-md btn-primary"
                    onClick={() => {
                      setEarly(0);
                      mergeNow();
                    }}
                  >
                    {t("Merge anyway")}
                  </button>
                </>
              }
            >
              <p style={{ margin: 0, lineHeight: 1.55 }}>
                {tn(early, "{n} check is not done yet. {host} refuses the merge if that check is required.", "{n} checks are not done yet. {host} refuses the merge if one of them is required.", { host: host.name })}
              </p>
            </Modal>
          )}

          {confirmClose && (
            <Modal
              title={t("Close #{number}?", { number })}
              onClose={() => setConfirmClose(false)}
              footer={
                <>
                  <button className="btn btn-md" autoFocus onClick={() => setConfirmClose(false)}>
                    {t("Back")}
                  </button>
                  <button
                    className="btn btn-md btn-danger"
                    disabled={close.isPending}
                    onClick={() =>
                      close.mutate(
                        { projectId: pid, number, ...(deleteBranch && !pr.fork && { deleteBranch: pr.head }) },
                        {
                          onSuccess: (r) => {
                            if (r.deleteError) toast(t("Closed #{number}, but the branch was kept: {error}", { number, error: r.deleteError }), "error");
                            setConfirmClose(false);
                          },
                        },
                      )
                    }
                  >
                    {close.isPending && <span className="spinner" />}
                    {deleteBranch ? t("Close and delete branch") : t("Close without merging")}
                  </button>
                </>
              }
            >
              <p style={{ margin: 0, lineHeight: 1.55 }}>
                {deleteBranch
                  ? tx("Abandons the pull request on {host} and deletes {branch} here and on origin, with its worktree. You can undo the deletion for 30 days.", { host: host.name, branch: <span className="mono">{pr.head}</span> })
                  : host.reopens
                    ? tx("Abandons the pull request on {host}. The branch {branch} and its commits stay, and you can reopen it later.", { host: host.name, branch: <span className="mono">{pr.head}</span> })
                    : tx("Abandons the pull request on {host}, which can't reopen it. The branch {branch} and its commits stay: you can open a new one from it.", { host: host.name, branch: <span className="mono">{pr.head}</span> })}
              </p>
              {/* A fork's branch lives in the fork: one of that name here is someone else's work. */}
              {!pr.fork && (
                <label className="check" style={{ marginTop: 12 }}>
                  <input type="checkbox" checked={deleteBranch} onChange={() => setDeleteBranch(!deleteBranch)} />
                  <span>{tx("Also delete {branch}, locally and on origin", { branch: <span className="mono">{pr.head}</span> })}</span>
                </label>
              )}
            </Modal>
          )}

          {target && (
            <Modal
              title={t("Change #{number}'s target to {branch}?", { number, branch: target })}
              sub={tx("From {base} to {branch} on {host}.", { base: <span className="mono">{pr.base}</span>, branch: <span className="mono">{target}</span>, host: host.name })}
              onClose={() => setTarget(null)}
              focusSelf
              width={480}
              footer={
                <>
                  <button
                    className="btn btn-md btn-primary"
                    disabled={retarget.isPending}
                    onClick={() =>
                      retarget.mutate(
                        { projectId: pid, number, base: target },
                        {
                          onSuccess: () => {
                            toast(t("#{number} now merges into {branch}", { number, branch: target }));
                            // Rewritten into the editor: saved only once looked at.
                            if (rewrite && aiWrites && bv) {
                              startEdit();
                              write(target);
                            }
                            setTarget(null);
                          },
                        },
                      )
                    }
                  >
                    {retarget.isPending && <span className="spinner" />}
                    {t("Change target")}
                  </button>
                </>
              }
            >
              {aiWrites && bv && (
                <label className="check pr-rewrite">
                  <input type="checkbox" checked={rewrite} onChange={() => setRewrite(!rewrite)} />
                  <span>
                    {t("Rewrite the title and description with AI")}
                    <small>{t("They were written from the changes against {base}. You see the new ones before they are saved.", { base: pr.base })}</small>
                  </span>
                </label>
              )}
            </Modal>
          )}

          <div
            className="pr-tabs"
            role="tablist"
            aria-label={t("Show")}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              // There are two: either arrow goes to the other one.
              const other = e.currentTarget.querySelector<HTMLButtonElement>('[aria-selected="false"]');
              other?.focus();
              other?.click();
            }}
          >
            {(["conversation", "files"] as View[]).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => show(v)}>
                {v === "files" ? t("Files changed") : t("Conversation")}
                <span className="faint mono">{v === "files" ? (files.data?.length ?? "") : d ? threads.length : ""}</span>
              </button>
            ))}
          </div>

          {!d ? (
            <div className="tk-body" aria-busy={!q.error || undefined}>
              {q.error ? <ListNote text={q.error.message}>{retry}</ListNote> : <div className="pr-skel" aria-hidden="true">{[92, 84, 96, 58].map((w) => <i key={w} style={{ width: `${w}%` }} />)}</div>}
            </div>
          ) : view === "files" ? (
            <PictureSource.Provider value={source}>
              <PrFiles key={focus?.id} pid={pid} d={d} media={media} focus={focus} />
            </PictureSource.Provider>
          ) : (
            <div className="tk-body">
              <section className="section tk-desc">
                <h2 className="sr-only">{t("Description")}</h2>
                {edit.form ? (
                  <EditForm
                    pid={pid}
                    d={d}
                    edit={edit.form}
                    focus={editing}
                    writing={writing}
                    saving={update.isPending}
                    onWrite={aiWrites && bv ? () => write(d.base) : undefined}
                    onEdit={(e) => edit.setForm((f) => f && { ...f, ...e })}
                    onCancel={() => edit.setForm(undefined)}
                    onSave={(e) => update.mutate({ projectId: pid, number, title: e.title.trim(), body: e.body })}
                  />
                ) : (
                  <>
                    {hidden && <MediaAsk onShow={() => prefs.setDialogs({ prMedia: true })} />}
                    {d.body ? (
                      <PictureSource.Provider value={source}>
                        <Markdown text={d.body} html={media} breaks />
                      </PictureSource.Provider>
                    ) : (
                      <p className="muted" style={{ margin: 0 }}>{t("No description.")}</p>
                    )}
                  </>
                )}
              </section>
              <section className="section">
                <div className="row">
                  <h2>{t("Comments")}</h2>
                  <span className="grow" />
                  {left.length > 0 && left.length < threads.length && (
                    <Seg
                      label={t("Show")}
                      value={only ? "open" : "all"}
                      onChange={setFilter}
                      options={[{ value: "all", label: t("conversations|All") }, { value: "open", label: <>{t("Unresolved")} <span className="faint">{left.length}</span></> }]}
                    />
                  )}
                </div>
                {threads.length > 0 ? (
                  <div className="tk-threads">
                    <PictureSource.Provider value={source}>
                      {(only ? left : threads).map((x) => <ThreadView key={x.id} pid={pid} d={d} t={x} media={media} onShowCode={x.path ? () => show("files", x) : undefined} />)}
                    </PictureSource.Provider>
                  </div>
                ) : (
                  <span className="muted">{t("No comments yet.")}</span>
                )}
                <NewComment pid={pid} d={d} />
              </section>
            </div>
          )}
        </div>
      </div>
      {view === "conversation" && (
        <aside className="tk-side" aria-label={t("noun|Merge")}>
          <h2 className="label">{t("noun|Merge")}</h2>
          {d ? (
            <PrLine
              pid={pid}
              d={d}
              bv={bv}
              host={host}
              bases={open && ov ? branchOptions(ov, d.head, bv?.parent) : undefined}
              onBase={setTarget}
              onBranch={goBranch}
              onUnresolved={() => setFilter("open")}
            />
          ) : (
            !q.error && <div className="pr-skel" aria-hidden="true">{[38, 62, 46, 54].map((w) => <i key={w} style={{ width: `${w}%` }} />)}</div>
          )}
        </aside>
      )}
    </div>
  );
}

/** The title and description, to change together and save at once on the host. `onWrite` has AI write them again from the
 * branch's changes. */
function EditForm({ pid, d, edit, focus, writing, saving, onWrite, onEdit, onCancel, onSave }: { pid: string; d: PrDetail; edit: Edit; focus: boolean; writing: boolean; saving: boolean; onWrite?: () => void; onEdit: (e: Partial<Edit>) => void; onCancel: () => void; onSave: (e: Edit) => void }) {
  const host = useHost(pid);
  useFocusBack();
  const moved = d.title !== edit.was.title || d.body !== edit.was.body;
  return (
    <div className="pr-edit" aria-busy={writing || undefined}>
      <div className="field">
        <label htmlFor="pr-title">{t("Title")}</label>
        <input id="pr-title" className="input" autoFocus={focus} value={edit.title} disabled={writing} onChange={(e) => onEdit({ title: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="pr-body">{t("Description")}</label>
        <TextArea id="pr-body" className="mono" rows={14} value={edit.body} disabled={writing} onChange={(e) => onEdit({ body: e.target.value })} />
      </div>
      {moved && <p className="hint c-warn">{t("It changed on {host} since you started. Saving replaces that version.", { host: host.name })}</p>}
      <div className="row wrap">
        {onWrite && (
          <span className="split-btn">
            <button className="btn btn-sm split-main" disabled={writing} onClick={onWrite}>
              <Busy on={writing}><Icon name="sparkle" size={12} /></Busy>
              {t("Rewrite with AI")}
            </button>
            <WriteOptions pid={pid} kind="pr" attached />
          </span>
        )}
        <span className="write-end">
          <button className="btn btn-sm btn-ghost" onClick={onCancel}>{t("Cancel")}</button>
          <button className="btn btn-sm btn-primary" disabled={!edit.title.trim() || writing || saving || (!moved && edit.title === d.title && edit.body === d.body)} onClick={() => onSave(edit)}>
            <Busy on={saving}>{null}</Busy>
            {t("Save to {host}", { host: host.name })}
          </button>
        </span>
      </div>
    </div>
  );
}

const CHECK_ORDER = { fail: 0, run: 1, wait: 2, pass: 3 };
const checkWord = (s: keyof typeof CHECK_ORDER) => ({ pass: t("check|Passed"), fail: t("check|Failed"), run: t("check|Running"), wait: t("check|Waiting") })[s];
const voteWord = (v: PrDetail["reviewers"][number]["vote"]) =>
  ({ approve: t("Approved"), changes: t("Changes requested"), comment: t("Commented"), pending: t("Review requested") })[v];

/** Why the host holds the merge back, though nothing conflicts. */
const held = (why: NonNullable<PrDetail["blocked"]>, host: string, base: string) =>
  ({
    behind: t("{host} wants the branch up to date with {base} first.", { host, base }),
    checks: t("{host} waits for checks to pass first.", { host }),
    review: t("{host} asks for an approval first.", { host }),
    threads: t("{host} wants every conversation resolved first.", { host }),
    rules: t("A rule of {host} holds it back. Open it there to see which one.", { host }),
  })[why];

/** The pull request's way to its base, as stations down a line like a ticket's: its ticket, its branch, what its host
 * checks, who reviews it, the conversations, then the branch it merges into. One nothing asks for has no station. */
function PrLine({ pid, d, bv, host, bases, onBase, onBranch, onUnresolved }: {
  pid: string;
  d: PrDetail;
  bv?: BranchView;
  host: Host;
  /** Branches it can merge into instead, while it is open. */
  bases?: { value: string; label: string; hint?: string }[];
  onBase: (base: string) => void;
  onBranch: () => void;
  onUnresolved: () => void;
}) {
  const nav = useNav();
  const merged = d.state === "merged";
  const open = isOpen(d);
  const failing = d.checks.some((c) => c.status === "fail");
  const pending = d.checks.some((c) => c.status !== "pass");
  const changes = d.reviewers.some((r) => r.vote === "changes");
  const approved = d.reviewers.some((r) => r.vote === "approve");
  const talks = d.threads.filter((x) => x.resolvable);
  const left = talks.filter((x) => !x.resolved).length;
  const ticket = useListedTicket(pid, bv?.ticket);
  const stops: LineStop[] = [];
  // Merged, it went all the way, whatever was left on it.
  const stop = (key: string, name: string, at: LineStop["at"], body: ReactNode, big?: boolean) => stops.push({ key, name, at: merged ? "on" : at, big, body });

  if (bv?.ticket)
    stop(
      "ticket",
      t("Ticket"),
      "on",
      <>
        <span className="tk-stn-text"><span className="mono faint">{bv.ticket}</span> {ticket?.title}</span>
        <span className="tk-stn-acts">
          <button className="btn btn-sm" onClick={() => nav.go({ name: "tickets", key: bv.ticket! })}>{t("Show ticket")}</button>
        </span>
      </>,
    );
  stop(
    "branch",
    t("Branch"),
    d.conflict ? "fail" : d.blocked === "behind" ? "warn" : "on",
    <>
      <span className="mono tk-stn-name">{d.head}</span>
      {d.fork && <span className="tk-stn-meta">{t("Its branch lives in a fork")}</span>}
      {open && bv && bv.parent === d.base && (
        <span className="tk-stn-meta">
          {[tn(bv.ahead, "{n} commit", "{n} commits"), bv.behind > 0 && tn(bv.behind, "{n} commit behind {base}", "{n} commits behind {base}", { base: d.base })].filter(Boolean).join(" · ")}
        </span>
      )}
      {open && !!bv?.upstreamAhead && <span className="tk-stn-meta c-warn">{tn(bv.upstreamAhead, "{n} commit not pushed yet", "{n} commits not pushed yet")}</span>}
      {open && d.conflict && <span className="tk-stn-meta c-del">{t("Conflicts with {base}", { base: d.base })}</span>}
      {open && d.blocked === "behind" && <span className="tk-stn-meta">{held(d.blocked, host.name, d.base)}</span>}
      <AgentState b={bv} />
      {bv && (
        <span className="tk-stn-acts">
          <button className="btn btn-sm" onClick={onBranch}>{t("Go to branch")}</button>
        </span>
      )}
    </>,
  );
  const unread = open && !!d.checksUnread;
  if (d.checks.length || d.blocked === "checks" || unread)
    stop(
      "checks",
      t("Checks"),
      failing ? "fail" : pending || unread || !d.checks.length ? undefined : "on",
      <>
        {(d.checks.length > 0 || !unread) && <Checks checks={d.checks} />}
        {unread && <span className="tk-stn-meta">{t("Some checks could not be read. Open the pull request on {host} to see them.", { host: host.name })}</span>}
      </>,
    );
  if (d.reviewers.length || d.blocked === "review")
    stop(
      "review",
      t("noun|Review"),
      changes ? "warn" : approved && d.blocked !== "review" ? "on" : undefined,
      <>
        {open && !changes && (d.blocked === "review" || !approved) && (
          <span className="tk-stn-meta">{d.blocked !== "review" ? t("Waiting for a review") : approved ? t("Waiting for another approval") : t("Waiting for an approval")}</span>
        )}
        {d.reviewers.length > 0 && (
          <ul className="pr-rows">
            {d.reviewers.map((r) => (
              <li key={r.login} className="pr-line-row">
                <Avatar name={r.login} size={18} decorative />
                <span className="grow ellipsis">{r.login}</span>
                <span className={r.vote === "changes" ? "c-warn" : r.vote === "approve" ? "c-current" : "faint"}>
                  {r.vote === "approve" && <Icon name="check" size={11} />}
                  {voteWord(r.vote)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </>,
    );
  if (talks.length)
    stop(
      "talks",
      t("Conversations"),
      left ? "warn" : "on",
      left ? (
        <>
          <span className="tk-stn-text">{tn(left, "{n} left to resolve", "{n} left to resolve")}</span>
          {left < d.threads.length && (
            <span className="tk-stn-acts">
              <button className="btn btn-sm" onClick={onUnresolved}>{t("Show only these")}</button>
            </span>
          )}
        </>
      ) : (
        <span className="tk-stn-meta">{t("All resolved")}</span>
      ),
    );
  stop(
    "base",
    merged ? t("pr|Merged into") : t("pr|Merges into"),
    undefined,
    <>
      {bases ? (
        <MenuChoice className="pr-base-pick" label={t("Merges into {base}: change it", { base: d.base })} search={t("Filter branches")} value={d.base} options={bases} onChange={(b) => b !== d.base && onBase(b)} />
      ) : (
        <span className="mono tk-stn-name">{d.base}</span>
      )}
      {d.state === "closed" && <span className="tk-stn-meta">{t("Closed without merging.")}</span>}
      {open && d.blocked && d.blocked !== "behind" && <span className="tk-stn-meta">{held(d.blocked, host.name, d.base)}</span>}
    </>,
    true,
  );
  return <WorkLine stops={stops} />;
}

/** Ticket `key`, from the list the Tickets page shows: its tracker is asked nothing from here. */
function useListedTicket(pid: string, key?: string | null) {
  const [mine] = useStored("gnx.tickets.mine", true);
  const [sprint] = useStored("gnx.tickets.sprint", true);
  return useQuery({ ...ticketsQuery(pid, mine, sprint), enabled: false }).data?.tickets.find((x) => x.key === key);
}

/** The checks in short, then the ones that failed or are not done; the ones that passed once asked. */
function Checks({ checks }: { checks: PrDetail["checks"] }) {
  const [all, setAll] = useState(false);
  const sorted = [...checks].sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status]);
  const rows = all ? sorted : sorted.filter((c) => c.status !== "pass");
  const total = checks.length;
  const [failing, running, waiting] = (["fail", "run", "wait"] as const).map((s) => checks.filter((c) => c.status === s).length);
  return (
    <>
      <span className={failing ? "tk-stn-text c-del" : "tk-stn-text"}>
        {!total
          ? t("Waiting for its first check")
          : failing
            ? tn(failing, "{n} of {total} failing", "{n} of {total} failing", { total })
            : running
              ? tn(running, "{n} of {total} running", "{n} of {total} running", { total })
              : waiting
                ? tn(waiting, "{n} of {total} waiting", "{n} of {total} waiting", { total })
                : tn(total, "{n} passed", "{n} passed")}
      </span>
      {rows.length > 0 && (
        <ul className="pr-rows">
          {rows.map((c, i) => {
            const row = (
              <>
                <span className={`pulse pr-check-dot ${c.status}`} />
                <span className="grow ellipsis" data-tip={c.name} data-tip-overflow>{c.name}</span>
                <span className={c.status === "fail" ? "c-del" : "muted"}>{checkWord(c.status)}</span>
                {c.url && <Icon name="external" size={11} className="faint" />}
              </>
            );
            return <li key={i}>{c.url ? <button className="pr-line-row" data-tip={t("Open its logs")} onClick={() => openExternal(c.url!)}>{row}</button> : <div className="pr-line-row">{row}</div>}</li>;
          })}
        </ul>
      )}
      {(all || rows.length < total) && (
        <span className="tk-stn-acts">
          <button className="btn btn-sm" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? t("Show fewer") : tn(total, "Show all {n}", "Show all {n}")}
          </button>
        </span>
      )}
    </>
  );
}

/** The lines a comment is being written on, first and last in diff order. */
interface Note {
  /** The commits the diff was drawn at, `base...head`: once the pull request moves on, the lines no longer stand. */
  drawn: string;
  from: DiffAt;
  to: DiffAt;
}
/** Where what is written on pull request `pr` waits to be sent, across pages and restarts. By its address: a fork and its
 * parent both have a #7. A line comment has one a file. */
const draftKey = (pr: PrSummary | undefined, what: string) => `pr:${pr?.url}:${what}`;

/** A suggestion block holding `lines`, the current text of the lines a comment is on: the change starts as them, to
 * edit. GitLab counts the lines it replaces up from the commented one, the last. The fence outgrows any run of
 * backticks in the code. */
function suggestionBlock(host: string, lines: string[]): string {
  const ticks = Math.max(2, ...lines.flatMap((l) => (l.match(/`+/g) ?? []).map((m) => m.length)));
  const fence = "`".repeat(ticks + 1);
  const info = host === "GitLab" ? `suggestion:-${lines.length - 1}+0` : "suggestion";
  return `${fence}${info}\n${lines.join("\n")}\n${fence}`;
}

const NO_THREADS: PrThread[] = [];

/** A conversation's line in a file's diff, in the version it numbers: `o12` in the base, `n12` in the head. */
const lineKey = (t: PrThread) => `${t.old ? "o" : "n"}${t.line}`;

/** The selector of a conversation's line among the diff's rows (DiffView numbers them `data-o`, `data-n`). */
const rowOf = (t: PrThread) => `[data-${t.old ? "o" : "n"}="${t.line}"]`;

/** Below this width the code pane has no room for the conversations' margin: a conversation opens over the code. */
const MARGIN_ROOM = 760;

/** The pull request's changed files and the diff of one, its conversations in a margin beside their lines (over the
 * code, one at a time, when the pane is narrow). Pressing a line number starts a comment there; on hosts that take
 * ranges, shift-click or a drag takes in more lines. The diff modes are the code view's: Full shows the whole file, a
 * Markdown file has Preview, a picture shows as one (its conversations above it). */
function PrFiles({ pid, d, media, focus }: { pid: string; d: PrDetail; media: boolean; focus: PrThread | null }) {
  const host = useHost(pid);
  const files = usePrFiles(pid, d);
  const list = files.data ?? [];
  const [sel, setSel] = useState(focus?.path ?? undefined);
  // The same list or tree as the code view's files.
  const [asTree, setAsTree] = useStoredFlag("gnx.files.tree");
  const [fold, toggleFold] = useFold(String(d.number));
  const file = list.find((f) => f.path === sel) ?? fileOrder(list, asTree)[0];
  const listW = usePaneWidth("gnx.pane.prFiles", 280, 200, 640);
  const [mode, setMode] = useStored<DiffMode>("gnx.prs.diff", "unified", (s) => (s === "split" || s === "full" ? s : "unified"), String);
  const diff = usePrDiff(pid, d, file, mode === "full");
  const [preview, setPreview] = useState(false);
  const [svgCode, setSvgCode] = useState(false);
  const [imageMode, setImageMode] = useImageMode();
  const image = isImage(file?.path) && !(/\.svg$/i.test(file?.path ?? "") && svgCode);
  const markdown = MARKDOWN.test(file?.path ?? "");
  const blobs = usePrBlobs(pid, d, file?.path, image || (markdown && preview));
  const text = markdown && preview && blobs.data ? decodeText(blobs.data.new ?? blobs.data.old) : undefined;
  const showPreview = typeof text === "string";
  // The diff's lines are on screen: its conversations go beside them, else above the picture or the preview.
  const lines = !image && !showPreview;
  const [anyway, setAnyway] = useState(false);
  const draft = useDraft<Note>(draftKey(d, `note:${file?.path}`));
  // Lines picked here, to write on at once; a comment found again leaves the focus be.
  const [writing, setWriting] = useState(false);
  const drop = () => {
    draft.setText("");
    draft.setForm(undefined);
  };
  // "Collapse all": the margin hidden, for every pull request.
  const [hidden, setHidden] = useStoredFlag("gnx.prs.marginHidden");
  const [active, setActive] = useState<string | null>(focus?.id ?? null);
  const [wide, setWide] = useState(true);
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWide(e.contentRect.width >= MARGIN_ROOM));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const byFile = useMemo(() => {
    const m = new Map<string, PrThread[]>();
    for (const t of d.threads) if (t.path) m.set(t.path, [...(m.get(t.path) ?? []), t]);
    return m;
  }, [d.threads]);
  const here = (file && byFile.get(file.path)) || NO_THREADS;
  const onLines = useMemo(() => {
    const m = new Map<string, PrThread[]>();
    for (const t of here) if (t.line != null && !t.outdated) m.set(lineKey(t), [...(m.get(lineKey(t)) ?? []), t]);
    return m;
  }, [here]);
  // Lines the diff draws, in its order, so the conversations on others (outdated, or out of its hunks) show above it.
  const drawn = useMemo(() => {
    const order = new Map<string, number>();
    for (const h of diff.data ?? []) {
      let [o, n] = [h.oldStart, h.newStart];
      for (const l of h.lines) {
        if (l.kind !== "+") order.set(`o${o++}`, order.size);
        if (l.kind !== "-") order.set(`n${n++}`, order.size);
      }
    }
    return order;
  }, [diff.data]);
  // The conversations on drawn lines, in the diff's order: the margin's cards, and what the arrows step through.
  const placed = useMemo(
    () => (lines ? here.filter((t) => t.line != null && !t.outdated && drawn.has(lineKey(t))).sort((a, b) => drawn.get(lineKey(a))! - drawn.get(lineKey(b))!) : []),
    [here, drawn, lines],
  );
  const elsewhere = diff.data ? here.filter((t) => !placed.includes(t)) : [];
  // The conversation picked (in the conversation list, or with the arrows), brought into view once its file's diff is
  // drawn: its line, or its own box above the diff.
  const [toFocus, setToFocus] = useState(focus?.id);
  useEffect(() => {
    if (!toFocus || !diff.data) return;
    const t = placed.find((x) => x.id === toFocus);
    const el = t ? document.querySelector(`.pr-code ${rowOf(t)}`) : document.getElementById(`pr-thread-${toFocus}`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    // Again once the lines above it are laid out: off screen they only had an estimated height.
    requestAnimationFrame(() => el.scrollIntoView({ block: "center" }));
    setToFocus(undefined);
  }, [toFocus, diff.data, anyway, placed]);

  /** Opens a conversation: in the margin, which a collapsed margin comes back for (and stays), or over the code when
   * the pane is narrow. `scroll` brings its line into view. */
  const pick = (id: string | null, scroll = false) => {
    setActive(id);
    if (id && wide && hidden) setHidden(false);
    if (id && scroll) setToFocus(id);
  };
  // The arrows step through the open conversations, from the picked one.
  const from = placed.findIndex((t) => t.id === active);
  const next = placed.slice(from + 1).find((t) => !t.resolved);
  const prev = [...(from < 0 ? placed : placed.slice(0, from))].reverse().find((t) => !t.resolved);
  const open = placed.filter((t) => !t.resolved);
  const shown = wide ? undefined : placed.find((t) => t.id === active);
  const lineThreads = (at: DiffAt) => [...(at.kind !== "+" ? (onLines.get(`o${at.old}`) ?? []) : []), ...(at.kind !== "-" ? (onLines.get(`n${at.new}`) ?? []) : [])];

  // Full numbers its lines in one hunk, Unified and Split in several: a pick made in one doesn't stand in the other.
  const at = `${d.baseSha}...${d.headSha}${mode === "full" ? " full" : ""}`;
  const picked = draft.form?.drawn === at ? draft.form : null;
  // A suggestion replaces lines of the head: both ends of the picked lines must be there (lines removed in between
  // are left out).
  const suggestion =
    picked && host.suggests && picked.from.kind !== "-" && picked.to.kind !== "-"
      ? () => {
          const lines = diff.data?.[picked.from.hunk]?.lines.slice(picked.from.i, picked.to.i + 1).filter((l) => l.kind !== "-");
          return lines?.length ? suggestionBlock(host.name, lines.map((l) => l.text)) : null;
        }
      : undefined;
  const review: Review = {
    ranges: host.ranges,
    picked,
    onPick: (from, to) => {
      if (!file) return;
      if (mode === "full" && !hostShows(diff.data?.[from.hunk]?.lines ?? [], from.i, to.i)) return toast(t("{host} takes comments only on lines near a change, the ones Unified shows.", { host: host.name }));
      draft.setForm({ drawn: at, from, to });
      setWriting(true);
    },
    below: (at) =>
      file &&
      picked?.to.hunk === at.hunk &&
      picked.to.i === at.i && (
        <div className="col">
          <NoteForm key={file.path} pid={pid} d={d} path={file.path} from={file.from} note={picked} focus={writing} suggestion={suggestion} />
        </div>
      ),
    threads: placed.length
      ? (at) => {
          const ts = lineThreads(at);
          return ts.length ? { count: ts.length, resolved: ts.every((t) => t.resolved), on: ts.some((t) => t.id === active) } : null;
        }
      : undefined,
    onThreads: (at) => {
      const ts = lineThreads(at);
      // Pressed again, the picked conversation's line lets it go.
      if (ts.some((t) => t.id === active)) pick(null);
      else pick((ts.find((t) => !t.resolved) ?? ts[0])?.id ?? null);
    },
    margin: wide && !hidden && placed.length > 0 && <PrMargin pid={pid} d={d} threads={placed} active={active} media={media} mode={mode} onPick={(id) => pick(id)} />,
  };

  if (!d.headSha) return <EmptyState icon="pr" title={t("Couldn't read the changes")}>{t("{host} named no head commit for this pull request.", { host: host.name })}</EmptyState>;
  if (files.isLoading) return <Loading />;
  if (files.error) return <EmptyState icon="pr" title={t("Couldn't read the changes")}>{files.error.message}</EmptyState>;
  if (!file) return <EmptyState icon="pr" title={t("No changes")}>{t("This pull request changes no files.")}</EmptyState>;
  const cut = file.path.lastIndexOf("/");
  return (
    <section className="pr-files" aria-label={t("Files changed")} style={{ "--files-w": `${listW.width}px` } as CSSProperties}>
      <nav className="pr-files-list" aria-label={t("Changed files")}>
        <div className="pr-files-head">
          {asTree && (
            <button
              className="btn btn-sm btn-icon"
              aria-label={fold.closed ? t("Expand all folders") : t("Collapse all folders")}
              data-tip={fold.closed ? t("Expand all") : t("Collapse all")}
              aria-expanded={!fold.closed}
              onClick={toggleFold}
            >
              <Icon name="chevronDown" size={12} className="chev" />
            </button>
          )}
          <button className="btn btn-sm btn-icon" aria-label={asTree ? t("Show files as a list") : t("Show files as a tree")} data-tip={asTree ? t("List view") : t("Tree view")} onClick={() => setAsTree(!asTree)}>
            <Icon name={asTree ? "menu" : "folder"} size={12} />
          </button>
        </div>
        <ul className="scroll">
          <FileList
            key={fold.n}
            list={list}
            current={file}
            tree={asTree}
            allClosed={fold.closed}
            onPick={(f) => { setSel(f.path); setAnyway(false); setActive(null); setWriting(false); }}
            badge={(f) => {
              const n = byFile.get(f.path)?.length ?? 0;
              return n > 0 && (
                <span className="pr-file-threads" aria-label={tn(n, "{n} conversation", "{n} conversations")}>
                  <Icon name="comment" size={11} />
                  {n}
                </span>
              );
            }}
          />
        </ul>
      </nav>
      <Resizer pane={listW} label={t("Resize the changed files list")} />
      <div className="pr-code" ref={measure}>
        <div className="code-file pr-code-bar">
          <span className="code-path mono ellipsis grow" data-tip={file.from ? `${file.from} → ${file.path}` : file.path} data-tip-overflow>
            {file.from && <span className="faint">{file.from} → </span>}
            <span className="faint">{file.path.slice(0, cut + 1)}</span>
            <b>{file.path.slice(cut + 1)}</b>
          </span>
          {lines && (
            <span className="hint ellipsis hide-narrow">
              {mode === "full"
                ? host.ranges
                  ? t("Click or drag line numbers near a change to comment")
                  : t("Click line numbers near a change to comment")
                : host.ranges
                  ? t("Click or drag line numbers, or a hunk's Comment, to comment")
                  : t("Click a line number to comment")}
            </span>
          )}
          {placed.length > 0 && (
            <>
              <StepButtons prev={prev && (() => pick(prev.id, true))} next={next && (() => pick(next.id, true))} />
              {wide && (
                <button className="btn btn-sm" onClick={() => { setHidden(!hidden); setActive(null); }}>
                  {hidden ? t("Expand all") : t("Collapse all")}
                </button>
              )}
            </>
          )}
          <FileModes path={file.path} blobs={blobs.data} image={image} unchanged={false} diffMode={mode} setDiffMode={setMode} {...{ imageMode, setImageMode, preview, setPreview, setSvgCode }} />
        </div>
        {draft.text.trim() && !picked && lines && diff.data && (
          <ListNote text={t("A comment on this file waits to be sent. Pick its lines again to finish it.")}>
            <button className="btn btn-sm" onClick={drop}>{t("comment|Discard")}</button>
          </ListNote>
        )}
        {elsewhere.length > 0 && (
          <div className="pr-elsewhere">
            {elsewhere.map((t) => <ThreadView key={t.id} pid={pid} d={d} t={t} media={media} />)}
          </div>
        )}
        <div className="diff">
          {(diff.isLoading || blobs.isLoading) && <Loading />}
          {diff.error && <div style={{ padding: 16 }}><ErrorBox error={diff.error} /></div>}
          {blobs.error && <div style={{ padding: 16 }}><ErrorBox error={blobs.error} /></div>}
          {image && blobs.data && <ImageDiff key={file.path} path={file.path} blobs={blobs.data} mode={imageMode} />}
          {showPreview && <MarkdownDoc pid={pid} id={`pr:${JSON.stringify([pid, d.number, d.headSha, file.path])}`} text={text} load={(src) => prPicture(pid, d, file.path, src)} hunks={diff.data} />}
          {lines && diff.data && diff.data.length > 0 && <DiffView path={file.path} hunks={diff.data} mode={mode} review={review} anyway={anyway} onAnyway={() => setAnyway(true)} />}
          {lines && diff.data && diff.data.length === 0 && (
            <div className="empty" style={{ fontFamily: "var(--sans)" }}>{file.from ? t("Renamed from {path}, no other changes.", { path: file.from }) : t("Binary file, or no changes to its text.")}</div>
          )}
        </div>
        {shown && (
          <PrThreadPane
            pid={pid}
            d={d}
            t={shown}
            media={media}
            count={open.includes(shown) ? `${open.indexOf(shown) + 1} / ${open.length}` : null}
            prev={prev && (() => pick(prev.id, true))}
            next={next && (() => pick(next.id, true))}
            onClose={() => setActive(null)}
          />
        )}
      </div>
    </section>
  );
}

/** A picture the Markdown file at `file` links to, from pull request `d`'s head, as a data URL. */
async function prPicture(pid: string, d: PrDetail, file: string, src: string) {
  const pic = repoPath(file, src);
  if (!pic || !isImage(pic)) throw new Error(t("Not a picture of the repository"));
  const b = await rpc<Blobs>("prs.blobs", { projectId: pid, ...prRefs(d), path: pic });
  const b64 = b.new ?? b.old;
  if (!b64) throw new Error(t("Picture not found"));
  return dataUrl(pic, b64);
}

/** Up and down through a file's open conversations; an arrow with none that way is off. */
function StepButtons({ prev, next }: { prev?: () => void; next?: () => void }) {
  return (
    <>
      <button className="btn btn-ghost btn-icon btn-sm" aria-label={t("Previous conversation")} data-tip={t("Previous conversation")} disabled={!prev} onClick={prev}>
        <Icon name="chevronUp" size={14} />
      </button>
      <button className="btn btn-ghost btn-icon btn-sm" aria-label={t("Next conversation")} data-tip={t("Next conversation")} disabled={!next} onClick={next}>
        <Icon name="chevronDown" size={14} />
      </button>
    </>
  );
}

/** The conversations on a file's drawn lines, in a margin beside the diff, each level with its line where it can be:
 * the picked one open, the others as their first lines, the resolved ones folded. A card that would cover the one above
 * moves down; the picked one keeps its line and moves the ones above it up. `mode` redraws the lines it lines up with. */
function PrMargin({ pid, d, threads, active, media, mode, onPick }: { pid: string; d: PrDetail; threads: PrThread[]; active: string | null; media: boolean; mode: string; onPick: (id: string) => void }) {
  const rail = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = rail.current;
    const lines = el?.previousElementSibling;
    if (!el || !lines) return;
    const place = () => {
      const cards = [...el.children] as HTMLElement[];
      const origin = el.getBoundingClientRect().top;
      const want = cards.map((c) => (lines.querySelector(c.dataset.row!)?.getBoundingClientRect().top ?? origin) - origin);
      const h = cards.map((c) => c.offsetHeight);
      const gap = 8;
      // Each card at its line or under the one before; the picked one at its line, the ones above moving up only when
      // they would cover it, the ones below it after it. No room above it: all from the top down instead.
      const down = (from: number, tops: number[]) => {
        for (let i = from; i < cards.length; i++) tops[i] = Math.max(want[i], i ? tops[i - 1] + h[i - 1] + gap : 0);
        return tops;
      };
      const on = cards.findIndex((c) => c.dataset.on);
      let tops = down(0, [...want]);
      if (on >= 0) {
        tops[on] = want[on];
        down(on + 1, tops);
        for (let i = on - 1; i >= 0; i--) tops[i] = Math.min(tops[i], tops[i + 1] - h[i] - gap);
        if (tops[0] < 0) tops = down(0, [...want]);
      }
      cards.forEach((c, i) => (c.style.top = `${tops[i]}px`));
      el.style.minHeight = cards.length ? `${tops[cards.length - 1] + h[cards.length - 1] + gap}px` : "";
    };
    place();
    // Again when lines wrap or get laid out, and when a card opens, folds or grows.
    const ro = new ResizeObserver(place);
    ro.observe(lines);
    for (const c of el.children) ro.observe(c);
    return () => ro.disconnect();
  }, [threads, active, mode]);
  // The picked card comes into view, its line beside it.
  useEffect(() => {
    rail.current?.querySelector("[data-on]")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <aside ref={rail} className="pr-margin" aria-label={t("Conversations")}>
      {threads.map((t) => {
        const on = t.id === active;
        return (
          <div key={t.id} className={`pr-mcard${on ? " on" : ""}`} data-row={rowOf(t)} data-on={on || undefined}>
            {on || t.resolved ? <ThreadView pid={pid} d={d} t={t} media={media} inline expand={on} /> : <ThreadCard t={t} media={media} onOpen={() => onPick(t.id)} />}
          </div>
        );
      })}
    </aside>
  );
}

/** A conversation in the margin until picked: who started it, when, the start of what they wrote, how many replies. */
function ThreadCard({ t: th, media, onOpen }: { t: PrThread; media: boolean; onOpen: () => void }) {
  const first = th.comments[0];
  const replies = th.comments.length - 1;
  return (
    <article id={`pr-thread-${th.id}`} className="tk-thread pr-card" onClick={onOpen}>
      <button className="pr-card-head" aria-label={first ? t("Open the conversation started by {author}", { author: first.author }) : t("Open the conversation")}>
        {first && <Avatar name={first.author} size={18} decorative />}
        <span className="ellipsis" style={{ fontWeight: 500 }}>{first?.author}</span>
        <span className="faint grow" style={{ fontSize: 12 }}>{first ? ago(first.createdAt) : ""}</span>
      </button>
      {first && (
        <div className="pr-card-body">
          <Markdown text={first.body} html={media} breaks />
        </div>
      )}
      {replies > 0 && (
        <span className="pr-card-foot">
          <Icon name="comment" size={11} />
          {tn(replies, "{n} reply", "{n} replies")}
        </span>
      )}
    </article>
  );
}

/** A conversation over the code pane when the pane has no room for the margin (the whole screen on a phone): the
 * lines it is on, its comments, the reply box kept at the bottom. Back, or Escape, returns to the diff where it was. */
function PrThreadPane({ pid, d, t: th, media, count, prev, next, onClose }: { pid: string; d: PrDetail; t: PrThread; media: boolean; count: string | null; prev?: () => void; next?: () => void; onClose: () => void }) {
  useEffect(() => {
    // Not from a box being typed in: Escape there would throw its text away.
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as HTMLElement).closest("textarea, input")) onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <section className="pr-thread-pane" aria-label={t("Conversation")}>
      <header className="hdr">
        <button className="hdr-icon" aria-label={t("Back to the code")} onClick={onClose}>
          <Icon name="back" size={16} />
        </button>
        <div className="hdr-title">
          <strong>{t("Conversation")}</strong>
          {count && <span className="muted mono">{count}</span>}
        </div>
        <div className="hdr-tools">
          <StepButtons prev={prev} next={next} />
        </div>
      </header>
      <div className="pr-thread-pane-body">
        <ThreadView key={th.id} pid={pid} d={d} t={th} media={media} expand />
      </div>
    </section>
  );
}

/** The comment being written on the picked lines, under the last one. `from`: the file's old path when renamed. `focus`:
 * its lines were just picked. `suggestion` gives the block "Suggest change" puts in, when the host takes one on these lines. */
function NoteForm({ pid, d, path, from, note, focus, suggestion }: { pid: string; d: PrDetail; path: string; from?: string | null; note: Note; focus: boolean; suggestion?: () => string | null }) {
  const host = useHost(pid);
  const qc = useQueryClient();
  const draft = useDraft<Note>(draftKey(d, `note:${path}`));
  const drop = () => {
    draft.setText("");
    draft.setForm(undefined);
  };
  const post = useAction<unknown, { body: string } & Record<string, unknown>>("prs.lineComment", {
    invalidate: [["pr", pid, d.number]],
    success: t("Comment posted to {host}", { host: host.name }),
    patch: (_qc, v) => draft.sent(v.body),
    // A push since the diff loaded: the pull request comes back with its new head, and its diff with it.
    onError: () => void qc.invalidateQueries({ queryKey: ["pr", pid, d.number] }),
  });
  const sending = useSending("prs.lineComment", { projectId: pid, number: d.number, path });
  const num = (a: DiffAt) => (a.kind === "-" ? a.old : a.new);
  const one = note.from.hunk === note.to.hunk && note.from.i === note.to.i;
  const at = num(note.to);
  // Each case whole: the comment box's label, and the lines alone, which start the hint under it.
  const [what, lines] = one
    ? note.to.kind === "-"
      ? [t("Comment on removed line {line}", { line: at }), t("Removed line {line}", { line: at })]
      : [t("Comment on line {line}", { line: at }), t("Line {line}", { line: at })]
    : [t("Comment on lines {from} to {to}", { from: num(note.from), to: at }), t("Lines {from} to {to}", { from: num(note.from), to: at })];
  // Opened under lines near the bottom of the view: brought in whole, buttons too.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const area = useRef<HTMLTextAreaElement>(null);
  // The block goes where the caret is (over a selection), on lines of its own; the caret then ends its code, to edit.
  const suggest = () => {
    const block = suggestion?.();
    const el = area.current;
    if (!block || !el) return;
    const [before, after] = [draft.text.slice(0, el.selectionStart), draft.text.slice(el.selectionEnd)];
    const head = before + (before && !before.endsWith("\n") ? "\n" : "");
    draft.setText(head + block + (after && !after.startsWith("\n") ? "\n" : "") + after);
    const caret = head.length + block.lastIndexOf("\n");
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };
  const pos = (a: DiffAt) => ({ kind: a.kind, old: a.old, new: a.new });
  return (
    <div ref={box} className="note-form">
      <WriteBox
        id="pr-note"
        label={what}
        placeholder={`${what}…`}
        text={draft.text}
        onText={draft.setText}
        field={area}
        autoFocus={focus}
        tools={
          suggestion && (
            <button type="button" className="btn btn-sm btn-ghost" data-tip={t("Put in the picked lines as a change the author can apply on {host}", { host: host.name })} onClick={suggest}>
              <Icon name="suggest" size={12} />
              {t("Suggest change")}
            </button>
          )
        }
        hint={`${lines} · ${host.ranges ? t("shift-click or drag line numbers for more") : t("{host} comments on one line at a time", { host: host.name })}`}
        send={t("Comment")}
        ready={!!draft.text.trim()}
        busy={sending}
        onSend={() => post.mutate({ projectId: pid, number: d.number, path, from, head: d.headSha, start: one ? undefined : pos(note.from), end: pos(note.to), endLen: note.to.len, body: draft.text })}
        onCancel={drop}
      />
    </div>
  );
}

/** The user's review: what it says of the pull request, and its text. Kept until sent. `focus`: just opened, to write in. */
function ReviewForm({ pid, d, focus, onDone }: { pid: string; d: PrDetail; focus?: boolean; onDone: () => void }) {
  const host = useHost(pid);
  type Vote = "comment" | "approve" | "changes";
  const draft = useDraft<{ vote: Vote }>(draftKey(d, "review"));
  const only = d.mine && !host.authorVotes;
  const vote = only ? "comment" : (draft.form?.vote ?? "comment");
  const submit = useAction<unknown, { body: string } & Record<string, unknown>>("prs.review", {
    invalidate: [["pr", pid, d.number], ["prs", pid]],
    success: t("Review posted to {host}", { host: host.name }),
    patch: (_qc, v) => draft.sent(v.body),
  });
  const sending = useSending("prs.review", { projectId: pid, number: d.number });
  const fill = useRef<(text: string) => void>(undefined);
  const ai = useAction<{ text: string }>("prs.draftReview", { patch: (_qc, _v, r) => fill.current?.(r.text) });
  const writing = useSending("prs.draftReview", { projectId: pid, number: d.number });
  const aiWrites = useAiOn("pr");
  useFocusBack();
  return (
    <section className="pr-review" aria-label={t("Submit review")}>
      <div className="pr-review-kind">
        {!only && (
          <Seg<Vote>
            label={t("Review type")}
            value={vote}
            onChange={(v) => draft.setForm({ vote: v })}
            options={[
              { value: "comment", label: t("Comment") },
              { value: "approve", label: t("Approve") },
              { value: "changes", label: t("Request changes") },
            ]}
          />
        )}
        <span className="hint">
          {only
            ? t("You opened this pull request, so {host} only lets you comment on it.", { host: host.name })
            : vote === "comment"
              ? t("General feedback, no explicit approval.")
              : vote === "approve"
                ? t("Ready to merge. A text is optional.")
                : t("Must be addressed before merging. Say what has to change.")}
        </span>
      </div>
      <WriteBox
        id="pr-review-text"
        label={t("Summary")}
        placeholder={t("Overall feedback for the author…")}
        text={draft.text}
        onText={draft.setText}
        autoFocus={focus}
        tools={
          aiWrites && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={writing}
              onClick={() => {
                fill.current = draft.later();
                ai.mutate({ projectId: pid, number: d.number });
              }}
            >
              <Busy on={writing}><Icon name="sparkle" size={12} /></Busy>
              {t("Draft with AI")}
            </button>
          )
        }
        send={t("Submit review")}
        // Hosts refuse a comment or a request for changes that says nothing.
        ready={vote === "approve" || !!draft.text.trim()}
        busy={sending}
        onSend={() => submit.mutate({ projectId: pid, number: d.number, vote, body: draft.text.trim() }, { onSuccess: onDone })}
        onCancel={() => {
          draft.setText("");
          draft.setForm(undefined);
          onDone();
        }}
      />
    </section>
  );
}

/** The branch an agent can make a conversation's change on: none for a closed or merged pull request, or a fork's (its branch isn't here). */
const agentBranch = (d: PrDetail) => (isOpen(d) && !d.fork ? d.head : undefined);

/** What a new agent gets to make the change conversation `t` of pull request `number` settled on: where, the code, and who said what. */
function threadRequest(t: PrThread, number: number): string {
  const at = t.path ? ` on ${t.path}${t.line ? `:${t.line}` : ""}` : "";
  const fence = "```";
  const code = t.snippet.length ? `\n\n${fence}diff\n${t.snippet.join("\n")}\n${fence}` : "";
  const talk = t.comments.map((c) => `${c.author}: ${c.body}`).join("\n\n");
  return `Make the change agreed on in this review conversation of pull request #${number}${at}.${code}\n\n${talk}`;
}

/** Hands conversation `th` to an agent on the pull request's branch: the one at work there, as a second would edit the same
 * files, else a new one. `bare`: its icon alone. */
function ToAgent({ pid, d, t: th, bare }: { pid: string; d: PrDetail; t: PrThread; bare?: boolean }) {
  const branch = agentBranch(d);
  const startOn = useStartOn();
  const hidden = useHidden();
  const session = useAgents((l) => (branch ? l.find((a) => a.projectId === pid && a.branch === branch && !hidden.has(agentKey(a.id)) && !hidden.has(wtKey(a.cwd)))?.id : undefined)).data;
  const tell = useAction("agents.message", { invalidate: [["agents"]], success: t("Sent to the agent on {branch}", { branch: branch ?? "" }) });
  if (!branch) return null;
  const label = session ? t("Send to agent") : t("Start agent");
  return (
    <button
      type="button"
      className={`btn btn-sm btn-ghost pr-agent${bare ? " btn-icon" : ""}`}
      aria-label={label}
      data-tip={session ? t("Sends this conversation to the agent on {branch}", { branch }) : t("New agent session on {branch}, with this conversation as its request", { branch })}
      disabled={tell.isPending}
      onClick={() => (session ? tell.mutate({ id: session, text: threadRequest(th, d.number), files: [] }) : startOn(pid, branch, threadRequest(th, d.number)))}
    >
      <Busy on={tell.isPending}><Icon name={session ? "send" : "play"} size={12} /></Busy>
      {!bare && <span>{label}</span>}
    </button>
  );
}

/** Has AI improve what is typed, or, with nothing yet, write a reply to conversation `t`. `box.later` gives what puts its
 * answer in. `editing`: the comment being rewritten. */
function DraftReply({ pid, number, t: th, box, editing }: { pid: string; number: number; t: PrThread; box: { text: string; later: () => (s: string) => void }; editing?: string }) {
  const fill = useRef<(text: string) => void>(undefined);
  const ai = useAction<{ text: string }>("prs.draftReply", { patch: (_qc, _v, r) => fill.current?.(r.text) });
  const sent = useSending("prs.draftReply", { projectId: pid, number, threadId: th.id, editing });
  const busy = sent || ai.isPending;
  const on = useAiOn("pr");
  const typed = !!box.text.trim();
  if (!on) return null;
  return (
    <button
      type="button"
      className="btn btn-sm btn-ghost"
      disabled={busy}
      data-tip={typed ? t("Fix spelling and grammar and smooth the wording") : undefined}
      onClick={() => {
        fill.current = box.later();
        ai.mutate({ projectId: pid, number, threadId: th.id, draft: box.text, editing });
      }}
    >
      <Busy on={busy}><Icon name="sparkle" size={12} /></Busy>
      {typed ? t("Improve") : t("Draft reply")}
    </button>
  );
}

/** A conversation, boxed like a ticket's: the code it is on, who said what, then Reply as its last row. `inline`: drawn
 * beside its line, so without its file and code. A resolved one is a single line until opened; `expand` opens it from the
 * start. `onShowCode` opens it in the files view. */
function ThreadView({ pid, d, t: th, media, inline, expand, onShowCode }: { pid: string; d: PrDetail; t: PrThread; media: boolean; inline?: boolean; expand?: boolean; onShowCode?: () => void }) {
  const host = useHost(pid);
  const [open, setOpen] = useState(expand || !th.resolved);
  useEffect(() => setOpen(expand || !th.resolved), [th.resolved, expand]);
  // Undefined until a reply opens, then false once it closed: its button, drawn again, takes the focus back.
  const [writing, setWriting] = useState<boolean>();
  const draft = useDraft(draftKey(d, `reply:${th.id}`));
  const inv = [["pr", pid, d.number]];
  const reply = useAction<unknown, { body: string } & Record<string, unknown>>("prs.reply", {
    invalidate: inv,
    patch: (_qc, v) => {
      draft.sent(v.body);
      setWriting(false);
    },
  });
  const sending = useSending("prs.reply", { projectId: pid, number: d.number, threadId: th.id });
  const resolve = useAction<unknown, { projectId: string; threadId: string; resolved: boolean }>("prs.resolve", {
    invalidate: inv,
    patch: (qc, v) => qc.setQueryData<PrDetail>(["pr", pid, d.number], (p) => p && { ...p, threads: p.threads.map((x) => (x.id === v.threadId ? { ...x, resolved: v.resolved } : x)) }),
  });
  const first = th.comments[0];
  const file = th.path ? `${th.path}${th.line ? `:${th.line}` : ""}` : null;

  if (!open)
    return (
      <article id={`pr-thread-${th.id}`} className="tk-thread pr-folded">
        <Icon name="check" size={12} className="faint" />
        <span className="faint">{t("Resolved")}</span>
        {file && !inline && <span className="mono faint ellipsis">{file}</span>}
        <span className="ellipsis grow muted">{first ? `${first.author}: ${first.body}` : ""}</span>
        <button className="btn btn-sm btn-ghost" onClick={() => setOpen(true)}>{t("Show")}</button>
      </article>
    );
  // A general comment takes no reply of its own: the box under the comments answers it.
  const replies = th.resolvable && !!first?.databaseId;
  const typing = writing || !!draft.text;
  const name = first?.author.split(/\s+/)[0] ?? "";
  return (
    <article id={`pr-thread-${th.id}`} className="tk-thread" data-writing={typing || undefined}>
      {file && !inline && (
        <>
          <div className="thread-file">
            <Icon name="file" size={12} />
            <span className="grow ellipsis" data-tip={file} data-tip-overflow>{file}</span>
            {th.outdated && <span className="tag">{t("Outdated")}</span>}
            {onShowCode && <button className="btn btn-ghost btn-sm" onClick={onShowCode}>{t("Show in code")}</button>}
          </div>
          {th.snippet.length > 0 && (
            <div className="snippet">
              {th.snippet.map((l, i) => (
                <div key={i} className={l.startsWith("+") ? "c-add" : l.startsWith("-") ? "c-del" : "muted"}>{l}</div>
              ))}
            </div>
          )}
        </>
      )}
      <div className="tk-thread-in">
        {first && <Said pid={pid} d={d} t={th} c={first} media={media} rail={th.comments.length > 1} acts={!replies && !first.mine && <ToAgent pid={pid} d={d} t={th} bare />} />}
        {th.comments.length > 1 && (
          <div className="tk-replies">
            {th.comments.slice(1).map((c) => <Said key={c.id} pid={pid} d={d} t={th} c={c} media={media} reply />)}
          </div>
        )}
      </div>
      {replies &&
        (typing ? (
          <WriteBox
            id={`pr-reply-${th.id}`}
            label={t("Reply to {name}", { name })}
            placeholder={t("Reply to {name}…", { name })}
            rows={2}
            text={draft.text}
            onText={draft.setText}
            autoFocus={writing}
            tools={<DraftReply pid={pid} number={d.number} t={th} box={draft} />}
            send={t("Reply")}
            ready={!!draft.text.trim()}
            busy={sending}
            onSend={() => reply.mutate({ projectId: pid, number: d.number, threadId: th.id, commentId: first.databaseId, body: draft.text.trim() })}
            onCancel={() => {
              draft.setText("");
              setWriting(false);
            }}
          />
        ) : (
          <div className="tk-reply-row">
            <button type="button" className="tk-reply-open" ref={writing === false ? takeFocus : undefined} aria-label={t("Reply to {name}", { name })} onClick={() => setWriting(true)}>
              <Icon name="undo" size={13} />
              <span className="ellipsis hide-narrow">{t("Reply to {name}…", { name })}</span>
              <span className="show-narrow">{t("Reply")}</span>
            </button>
            <ToAgent pid={pid} d={d} t={th} />
            {th.resolved && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOpen(false)}>{t("Hide")}</button>}
            {host.resolves && (
              <button type="button" className="btn btn-sm btn-ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ projectId: pid, threadId: th.id, resolved: !th.resolved })}>
                <Busy on={resolve.isPending}>{!th.resolved && <Icon name="check" size={12} />}</Busy>
                {th.resolved ? t("Reopen") : t("Resolve")}
              </button>
            )}
          </div>
        ))}
    </article>
  );
}

/** One comment of a conversation, as on a ticket: who wrote it and when, what it says, its reactions; `acts` at the end of
 * its head. One the host lets the user change is edited in place. */
function Said({ pid, d, t: th, c, media, rail, reply, acts }: { pid: string; d: PrDetail; t: PrThread; c: PrComment; media: boolean; rail?: boolean; reply?: boolean; acts?: ReactNode }) {
  const host = useHost(pid);
  const inv = [["pr", pid, d.number]];
  const react = useAction("prs.react", { invalidate: inv });
  // Being rewritten while it has a form, so that its text can be emptied.
  const edit = useDraft<object>(draftKey(d, `said:${c.id}`));
  // Undefined until the edit button is pressed, then false once done: that button, drawn again, takes the focus back.
  const [editing, setEditing] = useState<boolean>();
  const saving = useSending("prs.editComment", { projectId: pid, commentId: c.id });
  const save = useAction<unknown, { projectId: string; commentId: string; body: string }>("prs.editComment", {
    invalidate: inv,
    patch: (qc, v) => {
      edit.sent(v.body);
      setEditing(false);
      const said = (x: PrComment) => (x.id === v.commentId ? { ...x, body: v.body } : x);
      qc.setQueryData<PrDetail>(["pr", pid, d.number], (p) => p && { ...p, threads: p.threads.map((x) => (x.id === th.id ? { ...x, comments: x.comments.map(said) } : x)) });
    },
  });
  const add = host.reacts.length > 0 && (
    <AddReaction only={host.reacts} onPick={(e) => !c.reactions.some((r) => r.mine && r.content === REACTIONS[e]) && react.mutate({ projectId: pid, subjectId: c.id, content: REACTIONS[e], add: true })} />
  );
  return (
    <div className={reply ? "tk-cm tk-reply" : "tk-cm"} data-rail={rail || undefined}>
      <Avatar name={c.author} size={reply ? 24 : 28} decorative />
      <div className="tk-cm-main">
        <div className="tk-cm-head">
          <span className="tk-cm-who">
            <span className="tk-cm-name ellipsis">{c.author}</span>
            {!reply && th.review && (
              <span className={`tag ${th.review === "changes" ? "c-warn" : ""}`}>{{ approve: t("Approved"), changes: t("Requested changes"), comment: t("Reviewed") }[th.review]}</span>
            )}
            <span className="faint">{ago(c.createdAt)}</span>
          </span>
          <span className="tk-cm-acts">
            {!c.reactions.length && add}
            {c.canEdit && !edit.form && (
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                ref={editing === false ? takeFocus : undefined}
                aria-label={t("Edit comment")}
                data-tip={t("Edit comment")}
                onClick={() => {
                  edit.setText(c.body);
                  edit.setForm({});
                  setEditing(true);
                }}
              >
                <Icon name="edit" size={12} />
              </button>
            )}
          </span>
          {acts}
        </div>
        {edit.form ? (
          <WriteBox
            id={`pr-edit-${c.id}`}
            label={t("Edit comment")}
            placeholder={t("Edit comment")}
            text={edit.text}
            onText={edit.setText}
            autoFocus={editing}
            tools={!!edit.text.trim() && <DraftReply pid={pid} number={d.number} t={th} box={edit} editing={c.id} />}
            send={t("Save")}
            ready={!!edit.text.trim() && edit.text !== c.body}
            busy={saving}
            onSend={() => save.mutate({ projectId: pid, commentId: c.id, body: edit.text })}
            onCancel={() => {
              edit.sent(edit.text);
              setEditing(false);
            }}
          />
        ) : (
          <div className="comment-body"><Markdown text={c.body} html={media} breaks /></div>
        )}
        {c.reactions.length > 0 && (
          <div className="tk-rx">
            {/* Labels name the emoji, which screen readers say in the user's language; content is the host's code. */}
            {c.reactions.map((r) => (
              <button key={r.content} type="button" className="reaction" aria-pressed={r.mine} aria-label={r.mine ? t("{emoji} {count}, you reacted", { emoji: r.emoji, count: r.count }) : `${r.emoji} ${r.count}`} disabled={!host.reacts.some((e) => REACTIONS[e] === r.content)} onClick={() => react.mutate({ projectId: pid, subjectId: c.id, content: r.content, add: !r.mine })}>
                <span className="tk-emoji">{r.emoji}</span>
                <span>{r.count}</span>
              </button>
            ))}
            {add}
          </div>
        )}
      </div>
    </div>
  );
}

/** A comment on the pull request as a whole, under the others. AI drafts an answer to the last one somebody else left there. */
function NewComment({ pid, d }: { pid: string; d: PrDetail }) {
  const draft = useDraft(draftKey(d, "talk"));
  const post = useAction<unknown, { body: string } & Record<string, unknown>>("prs.comment", { invalidate: [["pr", pid, d.number]], patch: (_qc, v) => draft.sent(v.body) });
  const sending = useSending("prs.comment", { projectId: pid, number: d.number });
  const last = d.threads.filter((x) => !x.resolvable).at(-1);
  const theirs = last?.comments.at(-1)?.mine === false ? last : undefined;
  // What improves a text needs a conversation to read it against: any will do once there is one.
  const about = draft.text.trim() ? (theirs ?? d.threads.at(-1)) : theirs;
  return (
    <WriteBox
      id="pr-new-comment"
      label={t("New comment")}
      placeholder={t("Leave a comment on this pull request…")}
      text={draft.text}
      onText={draft.setText}
      tools={about && <DraftReply pid={pid} number={d.number} t={about} box={draft} />}
      send={t("Comment")}
      ready={!!draft.text.trim()}
      busy={sending}
      onSend={() => post.mutate({ projectId: pid, number: d.number, body: draft.text.trim() })}
    />
  );
}
