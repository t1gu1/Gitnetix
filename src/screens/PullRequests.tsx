import { useMutationState, useQueryClient } from "@tanstack/react-query";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { prRefs, useAction, useAgents, useAiOn, useCommits, useOverview, usePendingBranches, usePr, usePrBlobs, usePrDiff, usePrFiles, useProjectPrefs, usePrs, useRuns } from "../api/hooks";
import { openExternal, rpc, RpcError } from "../api/transport";
import type { Blobs, BranchView, Overview, PrDetail, PrFork, PrSummary, PrThread } from "../api/types";
import { MenuChoice } from "../components/AgentPicker";
import { ContextMenu, type MenuItem } from "../components/ContextMenu";
import { Avatar } from "../components/Avatar";
import { DiffView, FileModes, type DiffAt, type DiffMode, type Review } from "../components/DiffView";
import { Icon } from "../components/Icon";
import { dataUrl, decodeText, ImageDiff, isImage, MARKDOWN, useImageMode } from "../components/ImageDiff";
import { PictureSource } from "../components/Picture";
import { Resizer, usePaneWidth } from "../components/Resizer";
import { WriteOptions } from "../components/WriteOptions";
import { ago, Busy, Empty, EmptyState, ErrorBox, Header, Loading, Markdown, MarkdownDoc, MEDIA, MediaAsk, Modal, NewDot, repoPath, Seg, swipeProps } from "../components/ui";
import { list, t, tn, tx } from "../i18n";
import { hostShows } from "../lib/prStatus";
import { useNav } from "../lib/nav";
import { useStored, useStoredFlag } from "../lib/stored";
import { agentKey, useHidden, wtKey } from "../lib/tasks";
import { copyToClipboard, toast } from "../lib/toast";
import { composing } from "../lib/keys";
import { markOpened, useUnread } from "../lib/useNews";
import { FileList, fileOrder, useFold } from "./Workspace";
import { useStartOn } from "./Worktrees";

type Tab = "open" | "review" | "closed";
type View = "conversation" | "files";
type Who = "mine" | "others" | "all";
const GROUPS: PrSummary["state"][] = ["open", "draft", "merged", "closed"];
const groupLabel = (s: PrSummary["state"]) => ({ open: t("prs|Open"), draft: t("prs|Draft"), merged: t("prs|Merged"), closed: t("prs|Closed") })[s];
const emojis = (): [string, string, string][] => [
  ["THUMBS_UP", "👍", t("Thumbs up")],
  ["THUMBS_DOWN", "👎", t("Thumbs down")],
  ["LAUGH", "😄", t("Laugh")],
  ["HOORAY", "🎉", t("Hooray")],
  ["HEART", "❤️", t("Heart")],
  ["ROCKET", "🚀", t("Rocket")],
];

const HOSTS: Record<string, string> = { github: "GitHub", azure: "Azure DevOps", gitlab: "GitLab", bitbucket: "Bitbucket", gitea: "Gitea" };

/** Name of the host the project's pull requests live on, from the cached list. */
function useHost(pid: string) {
  return HOSTS[usePrs(pid).data?.provider ?? ""] ?? "GitHub";
}

/** The open pull request already made from `branch` here. One from a fork is it only when it is the user's: other
 * people's forks have branches of every name. */
export const openPrOf = (items: PrSummary[] | undefined, branch?: string | null) =>
  items?.find((p) => p.head === branch && (p.state === "open" || p.state === "draft") && (!p.fork || p.mine));

export function PullRequests({ initial }: { initial?: number }) {
  const nav = useNav();
  const pid = nav.projectId!;
  const qc = useQueryClient();
  const prs = usePrs(pid);
  const ov = useOverview(pid).data;
  const [tab, setTab] = useState<Tab>("open");
  const [who, setWho] = useStored<Who>("gnx.prs.who", "mine", (s) => (s === "others" || s === "all" ? s : "mine"), String);
  const [group, setGroup] = useStored<"status" | "person">("gnx.prs.group", "status");
  const [search, setSearch] = useStored("gnx.prs.search", "");
  const [sel, setSel] = useState<number | undefined>(initial);
  const [pane, setPane] = useState<"list" | "detail">(initial ? "detail" : "list");
  // Pull requests opening here, from the New pull request button or a branch's menu: each a row, then picked once open.
  const { runs, shown, show } = useRuns<{ branch: string; base?: string }, PrSummary>("prs.create", pid, !!initial, () => setPane("detail"));
  const opening = runs.filter((r) => r.status === "pending");
  const aiWrites = useAiOn("pr");
  const listW = usePaneWidth("gnx.pane.prs", 380, 280, 720);
  const all = prs.data?.items ?? [];
  const fork = prs.data?.fork ?? undefined;
  const term = search.trim().toLowerCase();
  const items = all.filter((p) => !term || `#${p.number} ${p.title} ${p.head} ${p.author}`.toLowerCase().includes(term));
  // The open pull request's checks and reviews are fetched on their own, so a sync refreshes them too.
  const sync = () => {
    prs.refetch();
    qc.invalidateQueries({ queryKey: ["pr", pid] });
  };
  // Another repository's pull requests: the list starts over, none of the old one stays picked.
  const pick = useAction("projects.setPrefs", { invalidate: [["pr", pid]] });
  const pickRepo = (to: string) =>
    fork &&
    pick.mutate(
      { projectId: pid, prRepo: { origin: fork.origin, to } },
      {
        onSuccess: () => {
          choose(undefined);
          qc.resetQueries({ queryKey: ["prs", pid] });
        },
      },
    );
  // Review requests are always on someone else's pull requests, so the author filter skips them.
  const inTab = (p: PrSummary, t: Tab, w = who) =>
    t === "review"
      ? p.reviewRequested && p.state !== "merged" && p.state !== "closed"
      : (w === "all" || p.mine === (w === "mine")) && (t === "closed" ? p.state === "merged" || p.state === "closed" : p.state === "open" || p.state === "draft");
  const list = items.filter((p) => inTab(p, tab));
  // News not opened yet has a red dot, and so does each filter that would bring a hidden one into view.
  const unread = useUnread(pid).prs;
  const hidden = items.filter((p) => unread.includes(p.number) && !list.includes(p));
  const tabNews = (t: Tab) => t !== tab && hidden.some((p) => inTab(p, t, "all"));
  const whoNews = (w: Who) => w !== who && hidden.some((p) => inTab(p, tab, w));
  // The pull request picked here, by a click or a link, is opened: its dot goes, now or once it has one.
  const fresh = !!sel && unread.includes(sel);
  useEffect(() => {
    if (fresh) markOpened(qc, pid, "prs", sel!);
  }, [fresh, sel, pid]);
  // By person only when others' pull requests show: Mine is all one person.
  const onlyMine = tab !== "review" && who === "mine";
  const by = onlyMine ? "status" : group;
  const people = [...new Set(list.map((p) => p.author))].sort((a, b) => a.localeCompare(b));
  // Each person's pull requests in the status groups' order; the sort is stable, so the latest updated stay first within a status.
  const rows = by === "person" ? [...list].sort((a, b) => GROUPS.indexOf(a.state) - GROUPS.indexOf(b.state)) : list;
  const grouped = (by === "person" ? people.map((n) => ({ id: n, label: n })) : GROUPS.map((s) => ({ id: s, label: groupLabel(s) })))
    .map((g) => {
      const items = rows.filter((p) => (by === "person" ? p.author : p.state) === g.id);
      // With others' pull requests, a status group splits by author, in the By person order.
      const subs = onlyMine || by === "person" ? [{ who: "", items }] : people.map((n) => ({ who: n, items: items.filter((p) => p.author === n) })).filter((s) => s.items.length);
      return { ...g, items, subs };
    })
    .filter((g) => g.items.length);
  const current = shown?.status === "pending" ? undefined : (shown?.data?.number ?? sel ?? list[0]?.number);
  const errCode = prs.error instanceof RpcError ? prs.error.code : undefined;
  const repo = prs.data && `${prs.data.repo.owner}/${prs.data.repo.repo}`;
  const host = HOSTS[prs.data?.provider ?? ""] ?? "GitHub";
  const choose = (n?: number) => {
    setSel(n);
    show(undefined);
  };
  const opened = (n: number) => {
    choose(n);
    setPane("detail");
  };

  return (
    <>
      <Header title={t("Pull requests")} sub={`${ov?.project.name ?? ""}${prs.data ? ` · ${host} ${repo}` : ""}`} hideWide onBack={pane === "detail" ? () => setPane("list") : undefined} />
      {/* A failed refresh keeps the list it already has: the page shows the error only when it has nothing to show. */}
      {prs.error && !prs.data ? (
        <EmptyState
          icon="pr"
          title={errCode === "unsupported" ? t("Git provider not supported") : errCode === "not_connected" ? t("No Git provider connected") : t("Couldn't load pull requests")}
          action={<button className="btn btn-primary btn-md" onClick={() => nav.go({ name: "menu", section: "git" })}>{t("Open Git providers")}</button>}
        >
          {prs.error.message}
        </EmptyState>
      ) : (
        <>
          {/* The branch map's toolbar: the title, the filters, then search, sync and the new pull request. In a narrow
              window the detail pane goes without it. */}
          <div className="map-bar pr-bar" data-detail={pane === "detail" || undefined}>
            <h2 className="map-title hide-narrow">{t("Pull requests")}</h2>
            {repo && <span className="pr-where mono ellipsis hide-narrow">{host} · {repo}</span>}
            <Seg<Tab>
              label={t("Filter")}
              value={tab}
              onChange={(t) => { setTab(t); choose(undefined); }}
              options={(["open", "review", "closed"] as Tab[]).map((v) => ({
                value: v,
                label: <>{v === "open" ? t("prs|Open") : v === "review" ? t("To review") : t("prs|Closed")} <span className="faint">{items.filter((p) => inTab(p, v)).length}</span>{tabNews(v) && <NewDot />}</>,
              }))}
            />
            {tab !== "review" && (
              <Seg<Who>
                label={t("Author")}
                value={who}
                onChange={(w) => { setWho(w); choose(undefined); }}
                options={(["mine", "others", "all"] as Who[]).map((w) => ({ value: w, label: <>{w === "mine" ? t("Mine") : w === "others" ? t("Others") : t("prs|All")}{whoNews(w) && <NewDot />}</> }))}
              />
            )}
            <Seg
              label={t("Group by")}
              value={by}
              onChange={setGroup}
              options={[{ value: "status", label: t("By status") }, ...(onlyMine ? [] : [{ value: "person" as const, label: t("By person") }])]}
            />
            <span className="grow" />
            <div className="pr-search">
              <Icon name="search" size={13} className="faint" />
              <label htmlFor="pr-q" className="sr-only">{t("Search pull requests")}</label>
              <input id="pr-q" className="input" placeholder={t("Search by number, title, branch or author")} value={search} onChange={(e) => setSearch(e.target.value, false)} onBlur={() => setSearch(search)} />
            </div>
            {unread.length > 0 && (
              <button className="btn btn-sm btn-icon" aria-label={t("Mark all as seen")} data-tip={tn(unread.length, "Mark all as seen: clears the red dots of {n} pull request", "Mark all as seen: clears the red dots of {n} pull requests")} onClick={() => markOpened(qc, pid, "prs")}>
                <Icon name="check" size={14} />
              </button>
            )}
            <button className="btn btn-sm btn-icon" aria-label={t("Sync now")} data-tip={prs.dataUpdatedAt ? t("Sync now · synced {ago}", { ago: ago(new Date(prs.dataUpdatedAt).toISOString()) }) : t("Sync now")} onClick={sync}>
              <Busy on={prs.isFetching}><Icon name="refresh" size={14} /></Busy>
            </button>
            <NewPr pid={pid} repo={repo} fork={fork} onOpened={opened} />
          </div>
          <div className="body split">
            <section aria-label={t("Pull request list")} className="master" style={{ "--master-w": `${listW.width}px` } as CSSProperties} data-pane data-active={pane === "list"}>
              {fork?.parent && (
                <div className="master-tools">
                  <ForkPick fork={fork} onPick={pickRepo} />
                </div>
              )}
              <div className="scroll pr-list">
                {(prs.isLoading || pick.isPending) && <Loading />}
                {opening.length > 0 && (
                  <div>
                    <div className="group-head">
                      <span>{t("pr|Opening")}</span>
                      <span className="mono">{opening.length}</span>
                    </div>
                    <div className="col" style={{ gap: 2 }}>
                      {opening.map((r) => (
                        <button key={r.id} className="item-btn pr-row" aria-pressed={r.id === shown?.id} onClick={() => { show(r.id); setPane("detail"); }}>
                          <span className="spinner" aria-hidden="true" />
                          <span className="pr-row-text">
                            <span className="pr-row-title">{t("Opening pull request…")}</span>
                            <span className="pr-row-meta">
                              <span>{t("You")}</span>
                              <span className="mono pr-row-route">
                                {r.vars.branch}
                                {r.vars.base && <> <span className="pr-arrow">→</span> {r.vars.base}</>}
                              </span>
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {!prs.isLoading && !pick.isPending && list.length === 0 && !opening.length && <Empty>{term && all.length ? t("No pull requests match this search.") : t("Nothing here.")}</Empty>}
                {grouped.map((g) => (
                  <div key={g.id}>
                    <div className="group-head" data-who={by === "person" || undefined}>
                      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {by === "person" && <Avatar name={g.id} picture={g.items[0]?.authorAvatar} size={18} decorative />}
                        {g.label}
                      </span>
                      <span className="mono">{g.items.length}</span>
                    </div>
                    <div className="col" style={{ gap: 2 }}>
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
                            <PrRow key={p.number} p={p} base={ov?.defaultBranch} active={p.number === current} fresh={unread.includes(p.number)} onPick={() => opened(p.number)} />
                          ))}
                        </Fragment>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <div className="pr-legend" aria-hidden="true">
                <span className="label">{t("Legend")}</span>
                <span className="pr-legend-keys">
                  {(tab === "closed" ? (["merged", "closed"] as const) : (["open", "draft"] as const)).map((s) => (
                    <span key={s}><span className="pr-ring" data-state={s} />{groupLabel(s)}</span>
                  ))}
                </span>
              </div>
            </section>
            <Resizer pane={listW} label={t("Resize pull request list")} />
            <main className="detail" data-pane data-active={pane === "detail"} {...swipeProps((dir) => dir < 0 && setPane("list"))}>
              {shown?.status === "pending" ? (
                <EmptyState busy icon="pr" title={t("Opening pull request")}>
                  <span className="mono">
                    {shown.vars.branch}
                    {shown.vars.base && ` → ${shown.vars.base}`}
                  </span>
                  <br />
                  {aiWrites
                    ? t("Gitnetix pushes the branch, then AI writes the title and description from its commits. It shows here once {host} has it.", { host })
                    : t("Gitnetix pushes the branch. The pull request shows here once {host} has it.", { host })}
                </EmptyState>
              ) : current ? <Detail key={current} pid={pid} number={current} /> : <EmptyState icon="pr" title={t("No pull request selected")}>{t("Pick one from the list to read its description, checks and reviews.")}</EmptyState>}
            </main>
          </div>
        </>
      )}
    </>
  );
}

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

/** A row of the list: its state as a station ring, the title, then number and branch (and its base, when it is not the
 * default branch). Who opened it shows in the heading above. `fresh`: news not opened yet, a red dot before the title. */
function PrRow({ p, base, active, fresh, onPick }: { p: PrSummary; base?: string; active: boolean; fresh: boolean; onPick: () => void }) {
  return (
    <button className="item-btn pr-row" aria-pressed={active} onClick={onPick}>
      <span className="pr-ring" data-state={p.state} />
      <span className="pr-row-text">
        <span className="pr-row-title">
          {fresh && <NewDot tip={p.mine ? t("Ready to merge. Open it to clear the dot.") : t("New pull request. Open it to clear the dot.")} />}
          {p.title}
        </span>
        <span className="pr-row-meta">
          <span className="mono">#{p.number}</span>
          {p.fork && <span className="tag">{t("repo|Fork")}</span>}
          <span className="mono pr-row-route">
            {p.head}
            {p.base !== base && <> <span className="pr-arrow">→</span> {p.base}</>}
          </span>
        </span>
      </span>
      <span className="pr-row-age">{ago(p.updatedAt)}</span>
    </button>
  );
}

/** The toolbar's button: opens the new pull request modal, then shows the pull request opening (its title and
 * description written by AI takes a while) until it opens. */
function NewPr({ pid, repo, fork, onOpened }: { pid: string; repo?: string; fork?: PrFork; onOpened: (n: number) => void }) {
  const nav = useNav();
  const ov = useOverview(pid).data;
  const branch = nav.selectedBranch ?? ov?.currentBranch;
  const [asking, setAsking] = useState(false);
  const create = useAction<PrSummary>("prs.create", { invalidate: [["prs", pid]], success: (r) => (r.fork ? t("Forked {repo} and opened #{number}", { repo: repo ?? "", number: r.number }) : t("Opened #{number}", { number: r.number })) });
  // From the mutation cache, so it still shows after leaving the page and coming back.
  const creating = usePendingBranches("prs.create", pid).length > 0;
  const viaFork = !!fork && !fork.canPush;
  const aiWrites = useAiOn("pr");
  if (!ov) return null;
  return (
    <>
      <button
        className="btn btn-sm btn-primary pr-new-btn"
        aria-disabled={creating || undefined}
        data-tip={creating || !aiWrites ? undefined : t("Pick its branches; AI writes its title and description")}
        onClick={() => !creating && setAsking(true)}
      >
        <Busy on={creating}><Icon name={viaFork ? "branch" : aiWrites ? "sparkle" : "pr"} size={13} /></Busy>
        <span>{creating ? (viaFork ? t("Forking and pushing…") : t("Opening pull request…")) : t("New pull request")}</span>
        {!creating && branch && <span className="pr-new-from mono ellipsis">{branch}</span>}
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

function Detail({ pid, number }: { pid: string; number: number }) {
  const nav = useNav();
  const q = usePr(pid, number);
  const host = useHost(pid);
  const prefs = useProjectPrefs(pid);
  const ov = useOverview(pid).data;
  const media = prefs.dialogs.prMedia;
  // Pictures behind the host's sign-in (private repository, GitLab or Gitea upload, Azure DevOps attachment) load through the app.
  const pictures = useMemo(() => ({ key: `pr:${pid}`, load: (url: string) => rpc<string>("prs.picture", { projectId: pid, url }) }), [pid]);
  const source = media ? pictures : null;
  const inv = [["pr", pid, number], ["prs", pid]];
  // The branch map refreshes on its own: the merge fetches origin, which says the project changed.
  const merge = useAction("prs.merge", {
    invalidate: inv,
    // Shows it merged at once (out of the open list), while the refetches come back.
    patch: (qc) => {
      qc.setQueryData<PrDetail>(["pr", pid, number], (p) => p && { ...p, state: "merged" });
      qc.setQueryData<{ items: PrSummary[] }>(["prs", pid], (l) => l && { ...l, items: l.items.map((p) => (p.number === number ? { ...p, state: "merged" } : p)) });
    },
    success: t("Merged #{number}", { number }),
  });
  // From the mutation cache, so it still shows after picking another pull request and coming back.
  const merging = useMutationState({
    filters: { mutationKey: ["prs.merge"], status: "pending" },
    select: (m) => m.state.variables as { projectId?: string; number?: number } | undefined,
  }).some((v) => v?.projectId === pid && v.number === number);
  const update = useAction("prs.update", { invalidate: inv, success: t("Saved to {host}", { host }) });
  const close = useAction<{ deleteError: string | null; undo?: string | null }>("prs.close", {
    invalidate: [...inv, ["overview", pid], ["files", pid], ["worktrees"]],
    success: (r) => (r.deleteError ? undefined : t("Closed #{number}", { number })),
  });
  const reopen = useAction("prs.close", { invalidate: inv, success: t("Reopened #{number}", { number }) });
  const gen = useAction<{ title: string; body: string }>("prs.generate");
  const move = useAction("prs.retarget", { invalidate: inv });
  // The branch picked to merge into instead, asked about before it changes; and whether AI rewrites the text for it.
  const [retarget, setRetarget] = useState<string | null>(null);
  // The ⋯ menu of a narrow pane, under its button.
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const [rewrite, setRewrite] = useState(true);
  const aiWrites = useAiOn("pr");
  const aiResolves = useAiOn("conflict");
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(false);
  const [filter, setFilter] = useState<"all" | "open">("all");
  const [view, setView] = useState<View>("conversation");
  // A conversation to see in the code: the files view opens on its file and line.
  const [focus, setFocus] = useState<PrThread | null>(null);
  const files = usePrFiles(pid, q.data);

  if (q.isLoading) return <Loading />;
  if (q.error && !q.data) return <EmptyState icon="pr" title={t("Couldn't load pull request")}>{q.error.message}</EmptyState>;
  const d = q.data!;
  const open = d.state === "open" || d.state === "draft";
  const pending = d.checks.filter((c) => c.status === "run" || c.status === "wait").length;
  const unresolved = d.threads.filter((t) => t.resolvable && !t.resolved).length;
  const threads = filter === "open" ? d.threads.filter((t) => t.resolvable && !t.resolved) : d.threads;
  const hidden = !media && (MEDIA.test(d.body) || d.threads.some((t) => t.comments.some((c) => MEDIA.test(c.body))));
  // A short description sits above the conversation, a long one beside it, each half the pane.
  // shortcut: counts characters and lines, not the drawn height; measure it if short ones still look lost beside the talk.
  const short = !(media && MEDIA.test(d.body)) && d.body.length < 400 && d.body.split("\n").length <= 6;
  // Its branch here, when it is not a fork's: its type and how far behind its base it is.
  const bv = d.fork ? undefined : ov?.branches.find((b) => b.name === d.head);
  const startEdit = () => {
    setTitle(d.title);
    setBody(d.body);
    setEditing(true);
  };
  const showCode = (t: PrThread) => {
    setFocus(t);
    setView("files");
  };

  // What moves it on, at the end of its line: merge it, resolve its conflicts, or reopen it.
  const action =
    open && !d.conflict && d.state !== "draft" ? (
      <button className="btn btn-primary btn-sm" disabled={merging || pending > 0} onClick={() => merge.mutate({ projectId: pid, number })}>
        {merging && <span className="spinner" />}
        {merging ? t("Merging into {branch}…", { branch: d.base }) : t("Merge into {branch}", { branch: d.base })}
      </button>
    ) : open && d.conflict ? (
      <button
        className="btn btn-primary btn-sm"
        onClick={() => {
          nav.selectBranch(d.head);
          nav.go({ name: "workspace" });
        }}
      >
        <Icon name={aiResolves ? "sparkle" : "edit"} size={12} />
        {aiResolves ? t("Resolve conflicts with AI") : t("Resolve conflicts")}
      </button>
    ) : d.state === "closed" ? (
      <button className="btn btn-primary btn-sm" disabled={reopen.isPending} onClick={() => reopen.mutate({ projectId: pid, number, reopen: true })}>
        {reopen.isPending && <span className="spinner" />}
        {t("Reopen")}
      </button>
    ) : null;

  return (
    <div className="detail-inner pr-detail">
      <header className="pr-strip">
        <div className="pr-strip-top">
          {editing ? (
            <div className="field grow">
              <label htmlFor="pr-title">{t("Title")}</label>
              <input id="pr-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
          ) : (
            <div className="pr-title">
              <h1>{d.title}</h1>
              {open && (
                <button className="btn btn-ghost btn-icon btn-sm pr-wide" aria-label={t("Edit title and description")} onClick={startEdit}>
                  <Icon name="edit" size={13} />
                </button>
              )}
            </div>
          )}
          <div className="pr-meta">
            <span className="mono faint">#{d.number}</span>
            <span className="pr-meta-by">
              <Avatar name={d.author} picture={d.authorAvatar} size={16} />
              {d.mine ? t("Opened by you · updated {ago}", { ago: ago(d.updatedAt) }) : t("Opened by {author} · updated {ago}", { author: d.author, ago: ago(d.updatedAt) })}
            </span>
            {d.fork && <span className="tag" data-tip={t("Its branch lives in a fork")}>{t("repo|Fork")}</span>}
          </div>
          <span className="grow" />
          <div className="pr-actions">
            {open && (
              <button className="btn btn-sm" aria-expanded={reviewOpen} onClick={() => setReviewOpen(!reviewOpen)}>{t("Review")}</button>
            )}
            {open && aiWrites && (
              <span className="split-btn">
                <button
                  className="btn btn-sm split-main"
                  disabled={gen.isPending}
                  onClick={() =>
                    gen.mutate(
                      { projectId: pid, branch: d.head, base: d.base },
                      {
                        onSuccess: (r) => {
                          setTitle(r.title);
                          setBody(r.body);
                          setEditing(true);
                        },
                      },
                    )
                  }
                >
                  <Busy on={gen.isPending}><Icon name="sparkle" size={12} /></Busy>
                  {t("Rewrite with AI")}
                </button>
                <WriteOptions pid={pid} kind="pr" attached />
              </span>
            )}
            <button className="btn btn-sm pr-wide" onClick={() => openExternal(d.url)}>
              <Icon name="external" size={12} />
              {t("Open on {host}", { host })}
            </button>
            <button className="btn btn-sm btn-icon pr-wide" aria-label={t("Copy {host} link", { host })} data-tip={t("Copy {host} link", { host })} onClick={() => copyToClipboard(d.url)}>
              <Icon name="copy" size={13} />
            </button>
            {open && (
              <button className="btn btn-sm btn-icon btn-danger pr-wide" aria-label={t("Close pull request")} data-tip={t("Close pull request")} disabled={close.isPending} onClick={() => setConfirmClose(true)}>
                <Icon name="prClosed" size={14} />
              </button>
            )}
            {/* Narrow, the rest goes in a menu. */}
            <button
              className="btn btn-sm btn-icon pr-narrow"
              aria-label={t("More actions")}
              aria-haspopup="menu"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setMore({ x: r.right, y: r.bottom + 2 });
              }}
            >
              <Icon name="more" size={14} />
            </button>
            {more && (
              <ContextMenu
                x={more.x}
                y={more.y}
                alignRight
                label={t("More actions")}
                onClose={() => setMore(null)}
                items={[
                  { id: "open", label: t("Open on {host}", { host }), icon: "external", run: () => openExternal(d.url) },
                  { id: "copy", label: t("Copy {host} link", { host }), icon: "copy", run: () => copyToClipboard(d.url) },
                  ...(open
                    ? ([
                        { id: "edit", label: t("Edit title and description"), icon: "edit", run: startEdit },
                        "sep",
                        { id: "close", label: t("Close pull request"), icon: "prClosed", danger: true, disabled: close.isPending, run: () => setConfirmClose(true) },
                      ] as MenuItem[])
                    : []),
                ]}
              />
            )}
          </div>
        </div>
        <PrLine
          d={d}
          bv={bv}
          host={host}
          action={action}
          bases={open && ov ? branchOptions(ov, d.head, bv?.parent) : undefined}
          onBase={setRetarget}
          onUnresolved={() => {
            setView("conversation");
            setFocus(null);
            setFilter("open");
          }}
        />
      </header>

      {confirmClose && (
        <Modal
          title={t("Close #{number}?", { number })}
          onClose={() => setConfirmClose(false)}
          footer={
            <>
              <button className="btn btn-md" autoFocus onClick={() => setConfirmClose(false)}>
                {t("Back")}
              </button>
              <button className="btn btn-md btn-danger" disabled={close.isPending} onClick={() =>
                  close.mutate(
                    { projectId: pid, number, ...(deleteBranch && !d.fork && { deleteBranch: d.head }) },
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
              ? tx("Abandons the pull request on {host} and deletes {branch} here and on origin, with its worktree. You can undo the deletion for 30 days.", { host, branch: <span className="mono">{d.head}</span> })
              : tx("Abandons the pull request on {host}. The branch {branch} and its commits stay, and you can reopen it later.", { host, branch: <span className="mono">{d.head}</span> })}
          </p>
          {/* A fork's branch lives in the fork: one of that name here is someone else's work. */}
          {!d.fork && (
            <label className="check" style={{ marginTop: 12 }}>
              <input type="checkbox" checked={deleteBranch} onChange={() => setDeleteBranch(!deleteBranch)} />
              <span>{tx("Also delete {branch}, locally and on origin", { branch: <span className="mono">{d.head}</span> })}</span>
            </label>
          )}
        </Modal>
      )}

      {retarget && (
        <Modal
          title={t("Change #{number}'s target to {branch}?", { number, branch: retarget })}
          sub={tx("From {base} to {branch} on {host}.", { base: <span className="mono">{d.base}</span>, branch: <span className="mono">{retarget}</span>, host })}
          onClose={() => setRetarget(null)}
          width={480}
          footer={
            <>
              <button
                className="btn btn-md btn-primary"
                disabled={move.isPending}
                onClick={() =>
                  move.mutate(
                    { projectId: pid, number, base: retarget },
                    {
                      onSuccess: () => {
                        toast(t("#{number} now merges into {branch}", { number, branch: retarget }));
                        // Rewritten into the editor: saved only once looked at.
                        if (rewrite && aiWrites)
                          gen.mutate(
                            { projectId: pid, branch: d.head, base: retarget },
                            {
                              onSuccess: (r) => {
                                setTitle(r.title);
                                setBody(r.body);
                                setEditing(true);
                              },
                            },
                          );
                        setRetarget(null);
                      },
                    },
                  )
                }
              >
                {move.isPending && <span className="spinner" />}
                {t("Change target")}
              </button>
            </>
          }
        >
          {aiWrites && (
            <label className="check pr-rewrite">
              <input type="checkbox" checked={rewrite} onChange={() => setRewrite(!rewrite)} />
              <span>
                {t("Rewrite the title and description with AI")}
                <small>{t("They were written from the changes against {base}. You see the new ones before they are saved.", { base: d.base })}</small>
              </span>
            </label>
          )}
        </Modal>
      )}

      {reviewOpen && (
        <div className="pr-review">
          <ReviewForm pid={pid} d={d} onDone={() => setReviewOpen(false)} />
        </div>
      )}

      <div className="pr-tabs" role="tablist" aria-label={t("Show")}>
        {(["conversation", "files"] as View[]).map((v) => (
          <button
            key={v}
            role="tab"
            aria-selected={view === v}
            onClick={() => {
              setView(v);
              setFocus(null);
            }}
          >
            <Icon name={v === "files" ? "file" : "comment"} size={13} />
            {v === "files" ? t("Files changed") : t("Conversation")}
            <span className="faint mono">{v === "files" ? (files.data?.length ?? "") : d.threads.length}</span>
          </button>
        ))}
      </div>

      {view === "files" && (
        <PictureSource.Provider value={source}>
          <PrFiles key={focus?.id} pid={pid} d={d} media={media} focus={focus} />
        </PictureSource.Provider>
      )}

      {view === "conversation" && (
        <div className="pr-conv" data-stacked={short || undefined}>
          <section className="pr-desc" aria-label={t("Description")}>
            <div className="pr-sec-head">
              <h2>{t("Description")}</h2>
              <span className="grow" />
              {open && !editing && (
                <button className="btn btn-sm btn-ghost" onClick={startEdit}>
                  <Icon name="edit" size={12} />
                  {t("Edit")}
                </button>
              )}
            </div>
            {hidden && !editing && <MediaAsk onShow={() => prefs.setDialogs({ prMedia: true })} />}
            {editing ? (
              <div className="col">
                <label htmlFor="pr-body" className="sr-only">{t("Description")}</label>
                <textarea id="pr-body" className="textarea mono" rows={14} style={{ fontSize: 12.5 }} value={body} onChange={(e) => setBody(e.target.value)} />
                <div className="row wrap">
                  <span className="grow" />
                  <button className="btn" onClick={() => setEditing(false)}>{t("Cancel")}</button>
                  <button className="btn btn-primary" disabled={!title.trim() || update.isPending} onClick={() => update.mutate({ projectId: pid, number, title, body }, { onSuccess: () => setEditing(false) })}>
                    {t("Save to {host}", { host })}
                  </button>
                </div>
              </div>
            ) : d.body ? (
              <div className="pr-body">
                <PictureSource.Provider value={source}>
                  <Markdown text={d.body} html={media} breaks />
                </PictureSource.Provider>
              </div>
            ) : (
              <span className="muted">{t("No description.")}</span>
            )}
          </section>

          <section className="pr-talk" aria-label={t("Conversation")}>
            <div className="pr-sec-head">
              <h2>{t("Conversation")}</h2>
              <span className="hint">{d.threads.length ? tn(unresolved, "{n} unresolved of {total}", "{n} unresolved of {total}", { total: d.threads.length }) : ""}</span>
              <span className="grow" />
              <Seg label={t("Show")} value={filter} onChange={setFilter} options={[{ value: "all", label: t("conversations|All") }, { value: "open", label: t("Unresolved") }]} />
            </div>
            {threads.length > 0 && (
              <div className="pr-rail">
                <PictureSource.Provider value={source}>
                  {threads.map((t) => (
                    <div key={t.id} className="pr-rail-item" data-open={(t.resolvable && !t.resolved) || undefined}>
                      <ThreadView pid={pid} number={number} t={t} media={media} branch={agentBranch(d)} onShowCode={t.path ? () => showCode(t) : undefined} />
                    </div>
                  ))}
                </PictureSource.Provider>
              </div>
            )}
            {threads.length === 0 && <span className="muted">{d.threads.length === 0 ? t("No comments yet.") : t("Every conversation is resolved.")}</span>}
            <div className="pr-talk-new">
              <NewComment pid={pid} number={number} />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

const CHECK_ORDER = { fail: 0, run: 1, wait: 2, pass: 3 };
const checkWord = (s: keyof typeof CHECK_ORDER) => ({ pass: t("check|Passed"), fail: t("check|Failed"), run: t("check|Running"), wait: t("check|Waiting") })[s];
const voteWord = (v: PrDetail["reviewers"][number]["vote"]) =>
  ({ approve: t("Approved"), changes: t("Changes requested"), comment: t("Commented"), pending: t("Review requested") })[v];
/** Checks listed before "Show all": the failing and running ones come first. */
const CHECKS_SHOWN = 6;

type Gate = { key: "checks" | "review" | "talk"; label: string; value: ReactNode; state: "pass" | "fail" | "wait"; running?: boolean };

/** The pull request as a line of the branch map: its branch's box, a station for each gate it passes (checks, review,
 * conversations), then its base. The route runs solid up to the first gate not passed. Checks and Review open what
 * they hold, Conversations shows the unresolved ones. After the base: what holds it back, and `action`. */
function PrLine({ d, bv, host, action, bases, onBase, onUnresolved }: {
  d: PrDetail;
  bv?: BranchView;
  host: string;
  action: ReactNode;
  /** Branches it can merge into instead: its base then opens them to pick from, while it is open. */
  bases?: { value: string; label: string; hint?: string }[];
  onBase: (base: string) => void;
  onUnresolved: () => void;
}) {
  const [pop, setPop] = useState<"checks" | "review" | null>(null);
  const [all, setAll] = useState(false);
  const line = useRef<HTMLDivElement>(null);
  // Closed by a press anywhere else or Escape, like a menu.
  useEffect(() => {
    if (!pop) return;
    const down = (e: PointerEvent) => !line.current?.contains(e.target as Node) && setPop(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setPop(null);
    document.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
    };
  }, [pop]);
  const count = (s: string) => d.checks.filter((c) => c.status === s).length;
  const [passed, failing, pending] = [count("pass"), count("fail"), count("run") + count("wait")];
  const approvals = d.reviewers.filter((r) => r.vote === "approve").length;
  const asked = d.reviewers.filter((r) => r.vote === "changes").map((r) => r.login);
  const unresolved = d.threads.filter((t) => t.resolvable && !t.resolved).length;
  const checks = [...d.checks].sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status]);
  const sentence =
    d.state === "merged"
      ? t("Merged into {base}.", { base: d.base })
      : d.state === "closed"
        ? t("Closed without merging.")
        : d.conflict
          ? t("Conflicts with {base}: resolve them on {branch} to merge it.", { base: d.base, branch: d.head })
          : failing
            ? tn(failing, "{n} check failing.", "{n} checks failing.")
            : pending
              ? tn(pending, "Merge waits for {n} check still running.", "Merge waits for {n} checks still running.")
              : d.state === "draft"
                ? t("A draft: mark it ready for review on {host} to merge it.", { host })
                : asked.length
                  ? tn(asked.length, "{names} asked for changes.", "{names} asked for changes.", { names: list(asked) })
                  : approvals
                    ? t("Ready to merge into {base}.", { base: d.base })
                    : d.reviewers.length
                      ? t("Waiting for a review.")
                      : t("No review asked for yet.");
  const gates: Gate[] = [
    ...(d.checks.length
      ? [{ key: "checks", label: t("Checks"), value: <>{passed}<small>/{d.checks.length}</small></>, state: failing ? "fail" : pending ? "wait" : "pass", running: pending > 0 } as Gate]
      : []),
    { key: "review", label: t("noun|Review"), value: <>{approvals}<small>/{d.reviewers.length}</small></>, state: asked.length ? "fail" : approvals ? "pass" : "wait" },
    { key: "talk", label: t("Unresolved"), value: unresolved, state: unresolved ? "wait" : "pass" },
  ];
  const merged = d.state === "merged";
  const shut = d.state === "closed";
  // How far the route runs: through every gate passed in a row (all of them once merged, none once closed).
  const reach = merged ? gates.length : shut ? -1 : (gates.findIndex((g) => g.state !== "pass") + 1 || gates.length + 1) - 1;
  const seg = (i: number) => <span className="pr-seg" data-on={(i <= reach && !shut) || undefined} />;
  const kind = bv?.role === "branch" && bv.kind;
  return (
    <div className="pr-line" ref={line}>
      <span className="pr-line-head">
        <span className="pr-line-box" data-draft={d.state === "draft" || undefined}>
          {kind && <span className="map-kind">{kind}</span>}
          <span className="mono ellipsis" data-tip={d.head} data-tip-overflow>{kind ? bv.short : d.head}</span>
        </span>
        {bv && bv.parent === d.base && bv.behind > 0 && (
          <span className="pr-chip mono" data-tip={tn(bv.behind, "{n} commit of {base} not in {branch} yet", "{n} commits of {base} not in {branch} yet", { base: d.base, branch: d.head })}>
            <span className="c-del">↓{bv.behind}</span>
          </span>
        )}
      </span>
      {gates.map((g, i) => (
        <Fragment key={g.key}>
          {seg(i)}
          <span className="pr-gate-wrap">
            <button
              className="pr-gate"
              aria-expanded={g.key === "talk" ? undefined : pop === g.key}
              aria-label={g.key === "talk" ? tn(unresolved, "{n} unresolved conversation, show it", "{n} unresolved conversations, show them") : undefined}
              onClick={() => (g.key === "talk" ? onUnresolved() : setPop(pop === g.key ? null : g.key))}
            >
              <span className="pr-stn" data-state={g.state === "pass" ? "pass" : g.state === "fail" ? "fail" : i === reach ? "now" : undefined} />
              <span className="label">{g.label}</span>
              <b>{g.value}</b>
              {g.running && <span className="pulse pr-check-dot run" />}
            </button>
            {pop === "checks" && g.key === "checks" && (
              <div className="pr-pop" role="group" aria-label={t("Checks")}>
                <ul className="pr-status-list">
                  {(all ? checks : checks.slice(0, CHECKS_SHOWN)).map((c, i) => {
                    const row = (
                      <>
                        <span className={`pulse pr-check-dot ${c.status}`} />
                        <span className="grow ellipsis">{c.name}</span>
                        <span className={c.status === "fail" ? "c-del" : "muted"}>{checkWord(c.status)}</span>
                        {c.url && <Icon name="external" size={11} className="faint" />}
                      </>
                    );
                    return <li key={i}>{c.url ? <button className="pr-status-row" data-tip={t("Open its logs")} onClick={() => openExternal(c.url!)}>{row}</button> : <div className="pr-status-row">{row}</div>}</li>;
                  })}
                </ul>
                {checks.length > CHECKS_SHOWN && (
                  <button className="btn btn-sm" aria-expanded={all} onClick={() => setAll(!all)}>
                    {all ? t("Show fewer") : tn(checks.length, "Show all {n}", "Show all {n}")}
                  </button>
                )}
              </div>
            )}
            {pop === "review" && g.key === "review" && (
              <div className="pr-pop" role="group" aria-label={t("Reviewers")}>
                {d.reviewers.length === 0 ? (
                  <span className="hint">{t("No reviewers yet.")}</span>
                ) : (
                  <ul className="pr-status-list">
                    {d.reviewers.map((r) => (
                      <li key={r.login} className="pr-status-row">
                        <Avatar name={r.login} size={18} />
                        <span className="grow ellipsis">{r.login}</span>
                        <span className={r.vote === "changes" ? "c-warn" : r.vote === "approve" ? "c-current" : "faint"}>
                          {r.vote === "approve" && <Icon name="check" size={11} />}
                          {voteWord(r.vote)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </span>
        </Fragment>
      ))}
      {seg(gates.length)}
      <span className="pr-line-base">
        <span className="pr-stn" data-main data-state={merged ? "pass" : undefined} />
        {bases ? (
          <MenuChoice className="pr-base-pick" label={t("Merges into {base}: change it", { base: d.base })} search={t("Filter branches")} value={d.base} options={bases} onChange={(b) => b !== d.base && onBase(b)} />
        ) : (
          d.base
        )}
      </span>
      <span className="pr-line-say">{sentence}</span>
      {action}
    </div>
  );
}

/** The lines picked in the open file, first and last in diff order, and the comment being written on them. */
interface Note {
  path: string;
  /** The commits the diff was drawn at, `base...head`: once the pull request moves on, the lines no longer stand. */
  drawn: string;
  from: DiffAt;
  to: DiffAt;
  text: string;
}

/** Hosts whose comments take a suggestion block, which the author applies in one click. */
const SUGGESTS = ["GitHub", "GitLab"];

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
  // Bitbucket's and Gitea's APIs put a comment on one line only.
  const ranges = host === "GitHub" || host === "GitLab" || host === "Azure DevOps";
  const qc = useQueryClient();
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
  const [note, setNote] = useState<Note | null>(null);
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
  const post = useAction("prs.lineComment", { invalidate: [["pr", pid, d.number]], success: t("Comment posted to {host}", { host }) });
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
  const picked = note && file && note.path === file.path && note.drawn === at ? { from: note.from, to: note.to } : null;
  // A suggestion replaces lines of the head: both ends of the picked lines must be there (lines removed in between
  // are left out).
  const suggestion =
    picked && SUGGESTS.includes(host) && picked.from.kind !== "-" && picked.to.kind !== "-"
      ? () => {
          const lines = diff.data?.[picked.from.hunk]?.lines.slice(picked.from.i, picked.to.i + 1).filter((l) => l.kind !== "-");
          return lines?.length ? suggestionBlock(host, lines.map((l) => l.text)) : null;
        }
      : undefined;
  // Only the comment box sends, and it shows only while the lines stand at `d`'s commits.
  const send = () => {
    if (!note || !file || !note.text.trim()) return;
    const pos = (a: DiffAt) => ({ kind: a.kind, old: a.old, new: a.new });
    const one = note.from.hunk === note.to.hunk && note.from.i === note.to.i;
    post.mutate(
      { projectId: pid, number: d.number, path: file.path, from: file.from, head: d.headSha, start: one ? undefined : pos(note.from), end: pos(note.to), endLen: note.to.len, body: note.text },
      {
        onSuccess: () => setNote(null),
        // A push since the diff loaded: the pull request comes back with its new head, and its diff with it.
        onError: () => void qc.invalidateQueries({ queryKey: ["pr", pid, d.number] }),
      },
    );
  };
  const review: Review = {
    ranges,
    picked,
    onPick: (from, to) => {
      if (!file) return;
      if (mode === "full" && !hostShows(diff.data?.[from.hunk]?.lines ?? [], from.i, to.i)) return toast(t("{host} takes comments only on lines near a change, the ones Unified shows.", { host }));
      setNote((n) => ({ path: file.path, drawn: at, from, to, text: n?.path === file.path ? n.text : "" }));
    },
    below: (at) =>
      note &&
      picked &&
      picked.to.hunk === at.hunk &&
      picked.to.i === at.i && (
        <div className="col">
          <NoteForm host={host} note={note} ranges={ranges} busy={post.isPending} suggestion={suggestion} onText={(text) => setNote({ ...note, text })} onCancel={() => setNote(null)} onSend={send} />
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
    margin: wide && !hidden && placed.length > 0 && <PrMargin pid={pid} number={d.number} threads={placed} active={active} media={media} mode={mode} branch={agentBranch(d)} onPick={(id) => pick(id)} />,
  };

  if (!d.headSha) return <EmptyState icon="pr" title={t("Couldn't read the changes")}>{t("{host} named no head commit for this pull request.", { host })}</EmptyState>;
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
            onPick={(f) => { setSel(f.path); setAnyway(false); setActive(null); }}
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
                ? ranges
                  ? t("Click or drag line numbers near a change to comment")
                  : t("Click line numbers near a change to comment")
                : ranges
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
        {elsewhere.length > 0 && (
          <div className="pr-elsewhere">
            {elsewhere.map((t) => <ThreadView key={t.id} pid={pid} number={d.number} t={t} media={media} branch={agentBranch(d)} />)}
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
            number={d.number}
            t={shown}
            media={media}
            branch={agentBranch(d)}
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
function PrMargin({ pid, number, threads, active, media, mode, branch, onPick }: { pid: string; number: number; threads: PrThread[]; active: string | null; media: boolean; mode: string; branch?: string; onPick: (id: string) => void }) {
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
            {on || t.resolved ? <ThreadView pid={pid} number={number} t={t} media={media} branch={branch} inline expand={on} /> : <ThreadCard t={t} media={media} onOpen={() => onPick(t.id)} />}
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
    <article id={`pr-thread-${th.id}`} className="thread pr-card" onClick={onOpen}>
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
function PrThreadPane({ pid, number, t: th, media, branch, count, prev, next, onClose }: { pid: string; number: number; t: PrThread; media: boolean; branch?: string; count: string | null; prev?: () => void; next?: () => void; onClose: () => void }) {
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
        <ThreadView key={th.id} pid={pid} number={number} t={th} media={media} branch={branch} expand />
      </div>
    </section>
  );
}

/** The comment being written on the picked lines, under the last one. `suggestion` gives the block "Suggest change"
 * puts in, when the host takes one on these lines. */
function NoteForm({
  host,
  note,
  ranges,
  busy,
  suggestion,
  onText,
  onCancel,
  onSend,
}: {
  host: string;
  note: Note;
  ranges: boolean;
  busy: boolean;
  suggestion?: () => string | null;
  onText: (text: string) => void;
  onCancel: () => void;
  onSend: () => void;
}) {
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
    const [before, after] = [note.text.slice(0, el.selectionStart), note.text.slice(el.selectionEnd)];
    const head = before + (before && !before.endsWith("\n") ? "\n" : "");
    onText(head + block + (after && !after.startsWith("\n") ? "\n" : "") + after);
    const caret = head.length + block.lastIndexOf("\n");
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };
  return (
    <div ref={box} className="note-form">
      <label htmlFor="pr-note" className="sr-only">{what}</label>
      <textarea
        ref={area}
        id="pr-note"
        className="textarea"
        // Tall enough to show a suggestion's code, up to 14 lines.
        rows={Math.min(14, Math.max(3, note.text.split("\n").length))}
        autoFocus
        placeholder={`${what}…`}
        value={note.text}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !composing(e)) {
            e.preventDefault();
            onSend();
          } else if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <div className="row wrap" style={{ margin: 0, gap: 6 }}>
        {suggestion && (
          <button className="btn btn-sm" data-tip={t("Put in the picked lines as a change the author can apply on {host}", { host })} onClick={suggest}>
            <Icon name="suggest" size={12} />
            {t("Suggest change")}
          </button>
        )}
        <span className="hint grow">
          {lines} · {ranges ? t("shift-click or drag line numbers for more") : t("{host} comments on one line at a time", { host })}
        </span>
        <button className="btn btn-sm" onClick={onCancel}>{t("Cancel")}</button>
        <button className="btn btn-sm btn-primary" disabled={!note.text.trim() || busy} onClick={onSend}>
          <Busy on={busy}>{null}</Busy>
          {t("Comment")}
        </button>
      </div>
    </div>
  );
}

function ReviewForm({ pid, d, onDone }: { pid: string; d: PrDetail; onDone: () => void }) {
  const host = useHost(pid);
  // GitHub and Gitea refuse votes from a PR's author; the others take them.
  const authorOnly = d.mine && (host === "GitHub" || host === "Gitea");
  const opts: [string, string, string][] = authorOnly
    ? [["comment", t("Comment"), t("General feedback, no explicit approval.")]]
    : [
        ["comment", t("Comment"), t("General feedback, no explicit approval.")],
        ["approve", t("Approve"), t("Ready to merge.")],
        ["changes", t("Request changes"), t("Must be addressed before merging.")],
      ];
  const [vote, setVote] = useState(opts[0][0]);
  const [text, setText] = useState("");
  const submit = useAction("prs.review", { invalidate: [["pr", pid, d.number]], success: t("Review posted to {host}", { host }) });
  const draft = useAction<{ text: string }>("prs.draftReview");
  return (
    <section aria-label={t("Submit review")} className="col card" style={{ padding: 16, gap: 12 }}>
      {/* Not a .section, so the h2's browser margins and .row's 10px margin are reset here. */}
      <div className="row wrap" style={{ margin: "0 0 4px", alignItems: "baseline", rowGap: 2 }}>
        <h2 className="grow" style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{t("Submit review")}</h2>
        <span className="hint">{host === "GitHub" || host === "Gitea" ? t("Posted to {host} as a review", { host }) : t("Posted to {host} as your vote and a comment", { host })}</span>
      </div>
      <div className="field">
        <label htmlFor="pr-review-text">{t("Summary")} <span className="faint" style={{ fontWeight: 400 }}>{t("optional")}</span></label>
        <textarea id="pr-review-text" className="textarea" rows={3} placeholder={t("Overall feedback for the author…")} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <fieldset className="col" style={{ margin: 0, padding: 0, border: 0, gap: 6 }}>
        <legend className="muted" style={{ fontSize: 12, fontWeight: 500, padding: "0 0 6px" }}>{t("Review type")}</legend>
        {opts.map(([v, label, s]) => (
          <button key={v} type="button" className="radio-card" aria-pressed={vote === v} onClick={() => setVote(v)}>
            <span className="radio-dot" />
            <span className="col" style={{ gap: 2 }}>
              <span style={{ fontWeight: 500 }}>{label}</span>
              <span className="muted" style={{ fontSize: 12 }}>{s}</span>
            </span>
          </button>
        ))}
      </fieldset>
      {authorOnly && <span className="hint">{t("You opened this pull request, so {host} only lets you comment on it.", { host })}</span>}
      <div className="row wrap" style={{ margin: 0 }}>
        <button className="btn" disabled={draft.isPending} onClick={() => draft.mutate({ projectId: pid, number: d.number }, { onSuccess: (r) => setText(r.text) })}>
          <Busy on={draft.isPending}><Icon name="sparkle" size={12} className="c-acc" /></Busy>
          {t("Draft with AI")}
        </button>
        <span className="grow" />
        <button className="btn" onClick={onDone}>{t("Cancel")}</button>
        <button className="btn btn-primary" disabled={submit.isPending || (vote === "comment" && !text.trim())} onClick={() => submit.mutate({ projectId: pid, number: d.number, vote, body: text }, { onSuccess: onDone })}>
          {t("Submit review")}
        </button>
      </div>
    </section>
  );
}

/** `inline`: drawn beside its line, so without its file and code. `expand` opens it even when resolved (resolved ones
 * start folded). `onShowCode` opens it in the files view. */
/** The branch an agent can make a conversation's change on: none for a closed or merged pull request, or a fork's (its branch isn't here). */
const agentBranch = (d: PrDetail) => ((d.state === "open" || d.state === "draft") && !d.fork ? d.head : undefined);

/** What a new agent gets to make the change conversation `t` of pull request `number` settled on: where, the code, and who said what. */
function threadRequest(t: PrThread, number: number): string {
  const at = t.path ? ` on ${t.path}${t.line ? `:${t.line}` : ""}` : "";
  const fence = "```";
  const code = t.snippet.length ? `\n\n${fence}diff\n${t.snippet.join("\n")}\n${fence}` : "";
  const talk = t.comments.map((c) => `${c.author}: ${c.body}`).join("\n\n");
  return `Make the change agreed on in this review conversation of pull request #${number}${at}.${code}\n\n${talk}`;
}

function ThreadView({ pid, number, t: th, media, branch, inline, expand, onShowCode }: { pid: string; number: number; t: PrThread; media: boolean; branch?: string; inline?: boolean; expand?: boolean; onShowCode?: () => void }) {
  const host = useHost(pid);
  // Azure DevOps comments only take likes, Bitbucket's none.
  const emoji = host === "Azure DevOps" ? emojis().slice(0, 1) : host === "Bitbucket" ? [] : emojis();
  // Gitea's API can't resolve a conversation.
  const resolvable = th.resolvable && host !== "Gitea";
  const [open, setOpen] = useState(expand || !th.resolved);
  const [draft, setDraft] = useState("");
  const [picker, setPicker] = useState<string | null>(null);
  useEffect(() => setOpen(expand || !th.resolved), [th.resolved, expand]);
  const inv = [["pr", pid, number]];
  const reply = useAction("prs.reply", { invalidate: inv });
  const comment = useAction("prs.comment", { invalidate: inv });
  const resolve = useAction("prs.resolve", { invalidate: inv });
  const react = useAction("prs.react", { invalidate: inv });
  const save = useAction("prs.editComment", { invalidate: inv });
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const ai = useAction<{ text: string }>("prs.draftReply");
  const improve = useAction<{ text: string }>("prs.draftReply");
  const startOn = useStartOn();
  // The agent already working on the branch gets the request instead: a second one would edit the same files.
  const hidden = useHidden();
  const session = useAgents((l) => (branch ? l.find((a) => a.projectId === pid && a.branch === branch && !hidden.has(agentKey(a.id)) && !hidden.has(wtKey(a.cwd)))?.id : undefined)).data;
  const tell = useAction("agents.message", { invalidate: [["agents"]], success: t("Sent to the agent on {branch}", { branch: branch ?? "" }) });
  const first = th.comments[0];
  const file = th.path ? `${th.path}${th.line ? `:${th.line}` : ""}` : null;

  if (!open) {
    return (
      <article id={`pr-thread-${th.id}`} className="thread row" style={{ padding: "8px 14px", gap: 10 }}>
        <span className="tag">{t("Resolved")}</span>
        {file && !inline && <span className="mono faint" style={{ fontSize: 11.5 }}>{file}</span>}
        <span className="ellipsis grow muted">{first ? `${first.author}: ${first.body}` : ""}</span>
        <button className="btn btn-sm" onClick={() => setOpen(true)}>{t("Show")}</button>
      </article>
    );
  }
  const send = () => {
    const text = draft.trim();
    if (!text) return;
    const done = { onSuccess: () => setDraft("") };
    if (th.resolvable && first?.databaseId) reply.mutate({ projectId: pid, number, threadId: th.id, commentId: first.databaseId, body: text }, done);
    else comment.mutate({ projectId: pid, number, body: text }, done);
  };
  return (
    <article id={`pr-thread-${th.id}`} className="thread">
      {file && !inline && (
        <>
          <div className="thread-file">
            <Icon name="file" size={12} />
            <span className="grow ellipsis">{file}</span>
            {th.outdated && <span className="tag">{t("Outdated")}</span>}
            {onShowCode && (
              <button className="btn btn-ghost btn-sm" onClick={onShowCode}>
                <Icon name="file" size={11} />
                {t("Show in code")}
              </button>
            )}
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
      {th.comments.map((c) => (
        <div key={c.id} className="comment">
          <Avatar name={c.author} size={28} />
          <div className="col grow" style={{ gap: 6, minWidth: 0 }}>
            <div className="row" style={{ gap: 8 }}>
              <span style={{ fontWeight: 500 }}>{c.author}</span>
              {th.review && (
                <span className={`tag ${th.review === "changes" ? "c-warn" : ""}`}>
                  {{ approve: t("Approved"), changes: t("Requested changes"), comment: t("Reviewed") }[th.review]}
                </span>
              )}
              <span className="faint grow" style={{ fontSize: 12 }}>{ago(c.createdAt)}</span>
              {c.canEdit && editing?.id !== c.id && (
                <button className="btn btn-ghost btn-icon btn-sm" aria-label={t("Edit comment")} onClick={() => setEditing({ id: c.id, text: c.body })}>
                  <Icon name="edit" size={12} />
                </button>
              )}
            </div>
            {editing?.id === c.id ? (
              <div className="col" style={{ gap: 6 }}>
                <label htmlFor={`edit-${c.id}`} className="sr-only">{t("Edit comment")}</label>
                <textarea id={`edit-${c.id}`} className="textarea" rows={3} autoFocus value={editing.text} onChange={(e) => setEditing({ id: c.id, text: e.target.value })} />
                <div className="row" style={{ gap: 6 }}>
                  <button
                    className="btn btn-sm"
                    disabled={!editing.text.trim() || improve.isPending}
                    title={t("Fix spelling and grammar and smooth the wording")}
                    onClick={() =>
                      improve.mutate(
                        { projectId: pid, number, threadId: th.id, draft: editing.text, editing: c.id },
                        { onSuccess: (r) => setEditing((e) => (e?.id === c.id ? { id: c.id, text: r.text } : e)) },
                      )
                    }
                  >
                    <Busy on={improve.isPending}><Icon name="sparkle" size={11} className="c-acc" /></Busy>
                    {t("Improve")}
                  </button>
                  <span className="grow" />
                  <button className="btn btn-sm" onClick={() => setEditing(null)}>{t("Cancel")}</button>
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={!editing.text.trim() || editing.text === c.body || save.isPending}
                    onClick={() => save.mutate({ projectId: pid, commentId: c.id, body: editing.text }, { onSuccess: () => setEditing(null) })}
                  >
                    <Busy on={save.isPending}>{null}</Busy>
                    {t("Save")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="comment-body"><Markdown text={c.body} html={media} breaks /></div>
            )}
            <div className="row wrap" style={{ gap: 6, position: "relative" }}>
              {/* Labels name the emoji, which screen readers say in the user's language; content is the host's code. */}
              {c.reactions.map((r) => (
                <button key={r.content} className="reaction" aria-pressed={r.mine} aria-label={r.mine ? t("{reaction} {count}, you reacted", { reaction: r.emoji, count: r.count }) : `${r.emoji} ${r.count}`} onClick={() => react.mutate({ projectId: pid, subjectId: c.id, content: r.content, add: !r.mine })}>
                  <span>{r.emoji}</span>
                  <span>{r.count}</span>
                </button>
              ))}
              {emoji.length > 0 && (
                <button className="reaction" aria-label={t("Add reaction")} aria-expanded={picker === c.id} onClick={() => setPicker(picker === c.id ? null : c.id)}>
                  <Icon name="smile" size={13} stroke={1.3} />
                </button>
              )}
              {picker === c.id && (
                <div role="group" aria-label={t("Pick a reaction")} className="row card" style={{ gap: 2, padding: 4 }}>
                  {emoji.map(([content, e, label]) => (
                    <button key={content} className="btn btn-ghost btn-sm" aria-label={label} onClick={() => { react.mutate({ projectId: pid, subjectId: c.id, content, add: true }); setPicker(null); }}>
                      {e}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ))}
      <div className="col" style={{ padding: "10px 14px 14px", borderTop: "1px solid var(--line)" }}>
        <label htmlFor={`reply-${th.id}`} className="sr-only">{t("noun|Reply")}</label>
        <textarea id={`reply-${th.id}`} className="textarea" rows={2} placeholder={t("Reply…")} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <div className="row wrap">
          <button
            className="btn btn-sm"
            disabled={ai.isPending}
            title={draft.trim() ? t("Fix spelling and grammar and smooth the wording of your reply") : undefined}
            onClick={() => ai.mutate({ projectId: pid, number, threadId: th.id, draft }, { onSuccess: (r) => setDraft(r.text) })}
          >
            <Busy on={ai.isPending}><Icon name="sparkle" size={11} className="c-acc" /></Busy>
            {draft.trim() ? t("Improve reply") : t("Draft reply")}
          </button>
          {branch && session && (
            <button className="btn btn-sm" disabled={tell.isPending} data-tip={t("Sends this conversation to the agent on {branch}", { branch })} onClick={() => tell.mutate({ id: session, text: threadRequest(th, number), files: [] })}>
              <Busy on={tell.isPending}><Icon name="send" size={11} /></Busy>
              {t("Send to agent")}
            </button>
          )}
          {branch && !session && (
            <button className="btn btn-sm" data-tip={t("New agent session on {branch}, with this conversation as its request", { branch })} onClick={() => startOn(pid, branch, threadRequest(th, number))}>
              <Icon name="play" size={11} />
              {t("Start agent")}
            </button>
          )}
          <span className="grow" />
          {resolvable && !th.resolved && (
            <button className="btn btn-sm" onClick={() => resolve.mutate({ projectId: pid, threadId: th.id, resolved: true })}>
              <Icon name="check" size={11} />
              {t("Resolve")}
            </button>
          )}
          {th.resolved && (
            <>
              <button className="btn btn-sm" onClick={() => setOpen(false)}>{t("Hide")}</button>
              {resolvable && <button className="btn btn-sm" onClick={() => resolve.mutate({ projectId: pid, threadId: th.id, resolved: false })}>{t("Reopen")}</button>}
            </>
          )}
          <button className="btn btn-sm btn-primary" disabled={!draft.trim() || reply.isPending || comment.isPending} onClick={send}>{t("Reply")}</button>
        </div>
      </div>
    </article>
  );
}

function NewComment({ pid, number }: { pid: string; number: number }) {
  const [text, setText] = useState("");
  const comment = useAction("prs.comment", { invalidate: [["pr", pid, number]] });
  return (
    <div className="col" style={{ marginTop: 10 }}>
      <label htmlFor="pr-new-comment" className="sr-only">{t("New comment")}</label>
      <textarea id="pr-new-comment" className="textarea" rows={3} placeholder={t("Leave a comment on this pull request…")} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="btn btn-primary" disabled={!text.trim() || comment.isPending} onClick={() => comment.mutate({ projectId: pid, number, body: text }, { onSuccess: () => setText("") })}>
          {t("Comment")}
        </button>
      </div>
    </div>
  );
}
