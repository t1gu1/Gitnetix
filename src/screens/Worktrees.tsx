import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";

import { useAction, useAgents, useFiles, useOverview, usePendingBranches, useProjectPrefs, useProjects, useWorktrees } from "../api/hooks";
import { rpc } from "../api/transport";
import type { AgentSession, RebaseResult, WorktreeView } from "../api/types";
import { AgentInput, AgentLog, AutoRebase, RequestField, SubagentView, uploads, type Choice, type Upload } from "../components/AgentLog";
import { claudeWorktree, limitLabel, shownStatus, STATUS_SHOWN, subagents, subName, subState, tasksLabel, terminalHint, worktreeTask, yourTurn, type ShownStatus } from "../lib/agentLog";
import { draftOf, useDraft } from "../lib/drafts";
import { AgentPicker, MenuChoice, useAgentPick } from "../components/AgentPicker";
import { firstType, TypePicker, typeOfName, withType } from "../components/BranchTypes";
import { ContextMenu, type MenuItem } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { TicketStudyCard } from "../components/NewTicket";
import { Resizer, usePaneWidth } from "../components/Resizer";
import { ShellPane, TermTabs, useTermView } from "../components/Shell";
import { ago, Confirm, Empty, EmptyState, Header, Modal, Seg, swipeProps } from "../components/ui";
import { t, tn, tx } from "../i18n";
import { agentKey, call, runTask, useHidden, wtKey } from "../lib/tasks";
import { copyToClipboard } from "../lib/toast";
import { useNav } from "../lib/nav";
import { showRun, useLocks } from "../lib/rebaseRuns";
import { useStored } from "../lib/stored";
import { askWorkspace } from "../lib/workspaceAsk";
import { useBranchActions } from "./BranchMenu";
import { revealBranch } from "./BranchMap";
import { AbortModal } from "./AbortModal";
import { useAiResolves } from "./Conflicts";
import { carryOn, CARRYING_ON, startRebase } from "./RebaseRun";
import { clearSession, CloseWorktreeModal, DiscardWorktreeModal, fileKey, FinishWorktreeCard, MapDiff, mapFileOf, MergeModal, mergeTargets, TargetBranchModal, useFinishHandlers, useNow, usePrepareCommit, useReservedStart, type Mode } from "./Workspace";

type Filter = "all" | "running" | "needs";

interface Row {
  key: string;
  wt?: WorktreeView;
  agent?: AgentSession;
  projectId: string;
  projectName: string;
  branch: string;
  path: string;
  status: ShownStatus | "idle";
  /** A subagent of `child.session`, listed under its row (`parent`, its key): one at work, or one whose own worktree (`wt`) is still there. */
  child?: Child;
}

/** A subagent's row: its agent session, its task id and number, its name without the "Test:" that marks a test, and where it is. */
type Child = { session: AgentSession; parent?: string; id: string; n: number; test: boolean; name: string; state: "running" | "asking" | "done" | "failed" | "stopped" | "limited"; at?: number; doing?: string };

/** What a subagent's row says, its colour, and the status it is filtered by: whether it works, waits for you, or what is left of
 *  it once its agent is done too. */
function childWord(c: Child, wt: WorktreeView | undefined): [string, string, Row["status"]] {
  if (c.state === "running") return [t("Working"), "c-acc", "running"];
  if (c.state === "asking") return [t("Waiting for you"), "c-warn", "waiting"];
  if (c.state === "failed") return [t("Failed"), "c-del", "failed"];
  if (c.state === "limited") return c.session.limit ? [t("Limit hit · Waiting for the reset"), "c-warn", "limited"] : [t("Limit hit"), "c-warn", "stopped"];
  const ended = c.state === "stopped" ? t("Stopped") : t("Done");
  // Its agent may still use, rename or delete its worktree.
  if (c.session.status === "running" || c.session.status === "paused") return [ended, "faint", "stopped"];
  if (c.test) return [t("Test kept"), "faint", "done"];
  return wt && (wt.ahead > 0 || wt.wip > 0) ? [t("Ready to merge"), "c-add", "done"] : [ended, "faint", "stopped"];
}

/** `r.branch` as shown: a ticket study and a detached worktree have no branch name, their rows are named in words. `r.branch`
 *  keeps the English: drafts and terminals are keyed by it. */
const nameOf = (r: Row) => (r.agent?.study ? t("ticket study") : r.branch === "(detached)" ? t("(detached)") : r.branch);

// Statuses left out only show under "All".
const GROUP: Partial<Record<Row["status"], Exclude<Filter, "all">>> = {
  running: "running",
  waiting: "needs",
  limited: "needs",
  done: "needs",
  failed: "needs",
};

const match = (s: Row["status"], f: Filter) => f === "all" || GROUP[s] === f;

/** Show `r`'s branch selected in its project's workspace, scrolled into view on the map. */
function openInWorkspace(nav: ReturnType<typeof useNav>, r: Pick<Row, "projectId" | "branch">) {
  revealBranch(r.projectId, r.branch);
  nav.setProject(r.projectId);
  nav.selectBranch(r.branch);
  nav.go({ name: "workspace" });
}

export function Worktrees({ route }: { route: { key?: string } }) {
  const nav = useNav();
  const initial = route.key;
  const wts = useWorktrees();
  const agents = useAgents();
  const projects = useProjects().data ?? [];
  const [filter, setFilter] = useState<Filter>("all");
  // Projects left out of the list; ones added later show.
  const [hiddenProjects, setHiddenProjects] = useStored<string[]>("gnx.worktrees.hidden", []);
  const off = projects.filter((p) => hiddenProjects.includes(p.id));
  const shown = projects.filter((p) => !hiddenProjects.includes(p.id));
  const [sel, setSel] = useState<string | undefined>(initial);
  const [pane, setPane] = useState<"list" | "detail">(initial ? "detail" : "list");
  // The view stays mounted between visits: a link to a row (a branch's worktree badge) still selects it.
  useEffect(() => {
    if (!initial) return;
    setSel(initial);
    setPane("detail");
  }, [route]); // eslint-disable-line react-hooks/exhaustive-deps
  const listW = usePaneWidth("gnx.pane.worktrees", 400, 280, 720);
  const openStart = useOpenStart();
  // Right-click or "…" selects the row and opens its actions: they and their modals live in its Detail.
  const [menu, setMenu] = useState<{ key: string; x: number; y: number; alignRight?: boolean } | null>(null);
  const openMenu = (r: Row, e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    // Keyboard-opened context menus report (0, 0): anchor to the element instead.
    const b = e.currentTarget.getBoundingClientRect();
    const fromKey = e.type === "contextmenu" && e.clientX === 0 && e.clientY === 0;
    setSel(r.key);
    if (e.type !== "contextmenu") setMenu({ key: r.key, x: b.right, y: b.bottom + 2, alignRight: true });
    else setMenu({ key: r.key, x: fromKey ? b.left : e.clientX, y: fromKey ? b.bottom + 2 : e.clientY });
  };

  const gone = useHidden();
  // One row per linked worktree; agents elsewhere (main checkout, removed directory) still show up. Under an agent's row, its
  // subagents at work and those whose own worktree is still there. Worktrees and sessions a background action is taking away
  // are gone from the click on.
  const all: Row[] = useMemo(() => {
    const sessions = agents.data ?? [];
    // The session behind each subagent, by its task id: its own worktree's folder names it (agentLog.ts worktreeTask).
    const ownerOf = new Map(sessions.flatMap((a) => [...subagents(a.lines).keys()].map((id) => [id, a] as const)));
    const kids: Row[] = [];
    const kid = (a: AgentSession, id: string, w?: WorktreeView) => {
      const { b, n } = subagents(a.lines).get(id)!;
      const state = (a.asks ?? []).some((q) => q.agent === id) ? "asking" : subState(b, a.status === "running" || a.status === "paused", a.tasks ?? []);
      const step = b.lines.filter((l) => l.kind === "run" || l.kind === "dim").at(-1)?.text.trim();
      const c: Child = { session: a, id, n, ...subName(b.info.description, w?.branch), state, at: b.lines.at(-1)?.at, doing: (a.tasks ?? []).find((t) => t.id === id)?.doing || step };
      const [, , status] = childWord(c, w);
      const projectName = w?.projectName ?? projects.find((p) => p.id === a.projectId)?.name ?? "?";
      // Keyed by the subagent, not its folder: its row stays put when its worktree shows up, and the map and the finish card link to it.
      kids.push({ key: `${a.id}:${id}`, wt: w, projectId: a.projectId, projectName, branch: w?.branch ?? c.name, path: w?.path ?? a.cwd, status, child: c });
    };
    const list: Row[] = [];
    for (const w of (wts.data ?? []).filter((w) => !w.main)) {
      const task = worktreeTask(w.path);
      const owner = task ? ownerOf.get(task) : undefined;
      if (owner && task) {
        kid(owner, task, w);
        continue;
      }
      const a = sessions.find((x) => x.cwd === w.path) ?? w.agent ?? undefined;
      list.push({ key: w.path, wt: w, agent: a, projectId: w.projectId, projectName: w.projectName, branch: a?.study ? "ticket study" : (w.branch ?? "(detached)"), path: w.path, status: a ? shownStatus(a, w) : "idle" });
    }
    for (const a of sessions) {
      if (!list.some((r) => r.agent?.id === a.id)) {
        const p = projects.find((x) => x.id === a.projectId);
        const w = wts.data?.find((x) => x.path === a.cwd);
        list.push({ key: a.id, wt: w, agent: a, projectId: a.projectId, projectName: p?.name ?? "?", branch: a.study ? "ticket study" : a.branch, path: a.cwd, status: shownStatus(a, w) });
      }
      // Those at work in the agent's own folder.
      if (a.status !== "running" && a.status !== "paused") continue;
      for (const [id, { b }] of subagents(a.lines)) {
        const asking = (a.asks ?? []).some((q) => q.agent === id);
        if ((asking || subState(b, true, a.tasks ?? []) === "running") && !kids.some((k) => k.child?.id === id)) kid(a, id);
      }
    }
    const shown = list.flatMap((r) => {
      const mine = kids.filter((k) => k.child!.session.id === r.agent?.id).sort((x, y) => x.child!.n - y.child!.n);
      for (const k of mine) k.child!.parent = r.key;
      return [r, ...mine];
    });
    return shown.filter((r) => !gone.has(wtKey(r.path)) && !(r.agent && gone.has(agentKey(r.agent.id))));
  }, [wts.data, agents.data, projects, gone]);
  // A hidden project's rows are gone, from the counts too. The one opened from elsewhere stays, its project with it.
  const rows = all.filter((r) => !hiddenProjects.includes(r.projectId) || r.key === initial);

  const cur = rows.find((r) => r.key === sel) ?? rows[0];
  // Projects with matching rows first; the rest sink to the bottom as bare headers.
  const groups = [...new Set([...shown.map((p) => p.name), ...rows.map((r) => r.projectName)])]
    // An agent's row stays above its subagents that match.
    .map((name) => ({ name, id: shown.find((p) => p.name === name)?.id, items: rows.filter((r) => r.projectName === name && (match(r.status, filter) || rows.some((k) => k.child?.parent === r.key && match(k.status, filter)))) }))
    .filter((g) => g.items.length || filter === "all")
    .sort((a, b) => +!a.items.length - +!b.items.length);
  const loading = wts.isLoading || agents.isLoading;
  // Until the fresh list lands (last time's may show meanwhile), the project names glint.
  const refreshing = loading || wts.isPlaceholderData;
  // A closed or merged worktree drops out: on narrow screens go back to the list, not into the next one.
  if (pane === "detail" && !refreshing && !rows.some((r) => r.key === sel)) setPane("list");

  return (
    <>
      <Header title={t("Worktrees & agents")} sub={off.length ? tn(projects.length, "{shown} of {n} project", "{shown} of {n} projects", { shown: shown.length }) : t("All projects")} hideWide onBack={pane === "detail" ? () => setPane("list") : undefined} />
      <div className="body split">
        <section className="master" style={{ "--master-w": `${listW.width}px` } as CSSProperties} data-pane data-active={pane === "list"} aria-label={t("Worktrees")}>
          <div className="master-tools">
            <div className="row" style={{ margin: 0, gap: 8, alignItems: "stretch" }}>
              <div className="grow" style={{ minWidth: 0 }}>
                <Seg<Filter>
                  grid
                  label={t("Filter")}
                  value={filter}
                  onChange={setFilter}
                  options={(["all", "running", "needs"] as Filter[]).map((f) => ({
                    value: f,
                    label: <>{{ all: t("worktrees|All"), running: t("agent|Running"), needs: t("Needs you") }[f]} <span className="faint">{rows.filter((r) => match(r.status, f)).length}</span></>,
                  }))}
                />
              </div>
              <ProjectFilter projects={projects} hidden={off.map((p) => p.id)} onChange={setHiddenProjects} />
            </div>
          </div>
          <div className="scroll" style={{ flex: "1 1 auto", paddingBottom: 12 }} aria-busy={refreshing || undefined}>
            {groups.map((g, i) => (
              // Loading, every project keeps a full header: the ones with worktrees don't grow when they arrive.
              <div key={g.name} className="wt-group" data-empty={(!loading && !g.items.length) || undefined}>
                <div className="wt-group-head">
                  {/* Not a spinner above the list: nothing moves when the glint stops. */}
                  <span className="ellipsis" data-glint={refreshing || undefined} style={{ "--i": i } as CSSProperties}>{g.name}</span>
                  {!loading && g.items.length > 0 && <span className="wt-count">{g.items.length}</span>}
                  <span className="grow" />
                  {!loading && !g.items.length && <span className="faint">{t("No worktrees")}</span>}
                  {g.id && (
                    <button className="btn btn-ghost btn-sm btn-icon" aria-label={t("New agent session in {project}", { project: g.name })} data-tip={t("New agent session")} onClick={() => openStart(g.id)}>
                      <Icon name="plus" size={14} />
                    </button>
                  )}
                </div>
                {g.items.map((r) => {
                  if (r.child) return <ChildRow key={r.key} r={r} c={r.child} last={g.items[g.items.indexOf(r) + 1]?.child?.parent !== r.child.parent} selected={r.key === cur?.key} onSelect={() => { setSel(r.key); setPane("detail"); }} onMenu={(e) => openMenu(r, e)} onShow={() => openInWorkspace(nav, r)} />;
                  const [shown, cls] = STATUS_SHOWN[r.status];
                  const label = r.status === "limited" && r.agent?.limit ? limitLabel(r.agent.limit) : shown;
                  // Waiting for you too, while its background work goes on.
                  const bg = r.agent?.status === "running" && r.agent.tasks?.length ? t("{tasks} in the background", { tasks: tasksLabel(r.agent.tasks) }) : "";
                  // A worktree Claude Code made whose session is not here (gone, or the CLI run outside the app).
                  const sub = !r.wt ? t("Directory removed") : bg || r.agent?.request.split("\n")[0] || (claudeWorktree(r.path) ? t("made by a Claude Code subagent") : "");
                  const name = nameOf(r);
                  const more = r.agent?.study ? t("More actions for ticket study") : t("More actions for {branch}", { branch: name });
                  const show = t("Show {branch} in the workspace", { branch: name });
                  return (
                    <div key={r.key} className="wt-item" onContextMenu={(e) => openMenu(r, e)}>
                      <button className="item-btn wt-row" aria-pressed={r.key === cur?.key} title={r.path} onClick={() => { setSel(r.key); setPane("detail"); }}>
                        <span className="row" style={{ gap: 8 }}>
                          {/* A ticket study has no branch: its row is named in words. */}
                          <span className={`${r.agent?.study ? "" : "mono "}ellipsis grow${r.wt ? "" : " faint"}`}>{name}</span>
                          {r.wt && (r.wt.additions > 0 || r.wt.deletions > 0) && (
                            <span className="mono wt-stat"><span className="c-add">+{r.wt.additions}</span> <span className="c-del">−{r.wt.deletions}</span></span>
                          )}
                        </span>
                        {r.wt?.base && (
                          <span className="row wt-base" style={{ gap: 6 }}>
                            <span className="faint ellipsis">{t("from {base}", { base: r.wt.base })}</span>
                            {r.wt.behind > 0 && (
                              <span className="c-warn mono" style={{ flex: "none" }} title={tn(r.wt.behind, "{base} has {n} commit that {branch} doesn't. Update or rebase to catch up.", "{base} has {n} commits that {branch} doesn't. Update or rebase to catch up.", { base: r.wt.base, branch: name })}>
                                ↓{r.wt.behind}
                              </span>
                            )}
                          </span>
                        )}
                        <span className="row wt-meta">
                          <span className={r.status === "running" ? "pulse glow-dot" : `wt-dot ${cls}`} />
                          <span className={r.status === "running" ? "glow-working" : cls} style={{ flex: "none" }}><span>{label}</span></span>
                          {sub && <span className="faint">·</span>}
                          <span className="faint ellipsis grow">{sub}</span>
                          {r.agent && <span className="faint" style={{ flex: "none" }}>{ago(r.agent.updatedAt)}</span>}
                        </span>
                      </button>
                      {/* Stacked like a branch's "+" over its "…"; alone (directory removed), the "…" takes the whole height. */}
                      <span className="tree-acts">
                        <span className="acts act-stack">
                          {r.wt && !r.agent?.study && (
                            <button className="act act-main" aria-label={show} data-tip={show} onClick={() => openInWorkspace(nav, r)}>
                              <Icon name="eye" size={14} />
                            </button>
                          )}
                          <button className="act act-main" aria-label={more} data-tip={more} aria-haspopup="menu" onClick={(e) => openMenu(r, e)}>
                            <Icon name="more" size={14} />
                          </button>
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            ))}
            {!loading && !groups.some((g) => g.items.length) && filter !== "all" && <Empty>{filter === "running" ? t("No agent running.") : t("Nothing waiting on you.")}</Empty>}
            {!loading && groups.length === 0 && filter === "all" && (
              off.length ? (
                <Empty>
                  {t("Every project is hidden.")}{" "}
                  <button className="btn btn-sm" onClick={() => setHiddenProjects([])}>{t("Show all projects")}</button>
                </Empty>
              ) : (
                <Empty>{t("Nothing here right now.")}</Empty>
              )
            )}
          </div>
          <div className="master-tools" style={{ borderBottom: 0, borderTop: "1px solid var(--line)" }}>
            <button className="btn btn-primary" style={{ height: 48, fontSize: 13.5 }} disabled={!projects.length} onClick={() => openStart(nav.projectId ?? cur?.projectId ?? projects[0]?.id)}>
              <Icon name="sparkle" size={13} />
              {t("New agent session")}
            </button>
          </div>
        </section>
        <Resizer pane={listW} label={t("Resize worktree list")} />
        <main className="detail wt-pane" data-pane data-active={pane === "detail"} {...swipeProps((dir) => dir < 0 && setPane("list"))}>
          {cur ? <Detail key={cur.key} r={cur} menu={menu?.key === cur.key ? menu : undefined} onMenuClose={() => setMenu(null)} onSelect={(key) => { setSel(key); setPane("detail"); }} /> : <EmptyState icon="layers" title={t("No worktree selected")}>{t("Pick one from the list, or start a new agent session to give a branch its own folder and agent.")}</EmptyState>}
        </main>
      </div>
    </>
  );
}

/** A subagent's row, under its agent's: its number and name, its branch when it has a worktree of its own, where it is. `last`: the
 *  agent's last one, where the line down from the agent's row ends. */
function ChildRow({ r, c, last, selected, onSelect, onMenu, onShow }: { r: Row; c: Child; last: boolean; selected: boolean; onSelect: () => void; onMenu: (e: MouseEvent<HTMLElement>) => void; onShow: () => void }) {
  const [word, cls] = childWord(c, r.wt);
  const running = c.state === "running";
  const w = r.wt;
  const more = t("More actions for subagent {n}", { n: c.n });
  const show = t("Show {branch} in the workspace", { branch: r.branch });
  const dot = <span className="faint">·</span>;
  return (
    <div className="wt-item wt-child" data-last={last || undefined} onContextMenu={onMenu}>
      <button className="item-btn wt-row" aria-pressed={selected} title={c.name} onClick={onSelect}>
        <span className="row" style={{ gap: 6 }}>
          <span className="wt-sub-n">{t("Subagent {n}", { n: c.n })}</span>
          {c.test && <span className="tag">{t("test")}</span>}
          <span className="ellipsis grow">{c.name || t("Subagent")}</span>
          {w && (w.additions > 0 || w.deletions > 0) && (
            <span className="mono wt-stat"><span className="c-add">+{w.additions}</span> <span className="c-del">−{w.deletions}</span></span>
          )}
        </span>
        <span className="row wt-base">
          {w ? <span className="mono faint ellipsis" title={w.path}>{w.branch ?? t("(detached)")}</span> : <span className="faint ellipsis">{t("Works in the agent's checkout")}</span>}
        </span>
        <span className="row wt-meta">
          <span className={running ? "pulse glow-dot" : `wt-dot ${cls}`} />
          <span className={running ? "glow-working" : cls} style={{ flex: "none" }}><span>{word}</span></span>
          {running && c.doing ? (
            <>
              {dot}
              <span className="faint ellipsis grow">{c.doing}</span>
            </>
          ) : (
            <>
              {w && w.ahead > 0 && <>{dot}<span className="faint" style={{ flex: "none" }}>{tn(w.ahead, "{n} commit", "{n} commits")}</span></>}
              {w && w.wip > 0 && <>{dot}<span className="faint ellipsis">{tn(w.wip, "{n} file uncommitted", "{n} files uncommitted")}</span></>}
              <span className="grow" />
              {c.at && <span className="faint" style={{ flex: "none" }}>{ago(new Date(c.at).toISOString())}</span>}
            </>
          )}
        </span>
      </button>
      <span className="tree-acts">
        <span className="acts act-stack">
          {w && (
            <button className="act act-main" aria-label={show} data-tip={show} onClick={onShow}>
              <Icon name="eye" size={14} />
            </button>
          )}
          <button className="act act-main" aria-label={more} data-tip={more} aria-haspopup="menu" onClick={onMenu}>
            <Icon name="more" size={14} />
          </button>
        </span>
      </span>
    </div>
  );
}

/** Dropdown picking the projects to list; unchecked ones (ids in `hidden`) are left out. Hidden with a single project. */
function ProjectFilter({ projects, hidden, onChange }: { projects: { id: string; name: string }[]; hidden: string[]; onChange: (hidden: string[]) => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  if (projects.length < 2 && !hidden.length) return null;
  return (
    <>
      {/* Same label filtered or not: a wider one cuts "Needs you" short. The accent border tells it is on. */}
      <button
        className="btn"
        style={{ flex: "none", height: "auto", fontSize: 12, ...(hidden.length && { borderColor: "var(--accent)", background: "var(--raised)" }) }}
        aria-haspopup="menu"
        aria-label={t("Filter by project")}
        data-tip={hidden.length ? tn(projects.length, "{shown} of {n} project shown", "{shown} of {n} projects shown", { shown: projects.length - hidden.length }) : t("Show only these projects")}
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          setMenu({ x: b.right, y: b.bottom + 2 });
        }}
      >
        {t("Projects")}
        <Icon name="chevronDown" size={10} />
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          alignRight
          label={t("Filter by project")}
          onClose={() => setMenu(null)}
          items={[
            { id: "all", label: t("All projects"), icon: null, checked: !hidden.length, keep: true, run: () => onChange(hidden.length ? [] : projects.map((p) => p.id)) },
            "sep",
            ...projects.map((p) => ({
              id: p.id,
              label: p.name,
              icon: null,
              checked: !hidden.includes(p.id),
              keep: true,
              run: () => onChange(hidden.includes(p.id) ? hidden.filter((x) => x !== p.id) : [...hidden, p.id]),
            })),
          ]}
        />
      )}
    </>
  );
}

function Detail({ r, menu, onMenuClose, onSelect }: { r: Row; menu?: { x: number; y: number; alignRight?: boolean }; onMenuClose: () => void; onSelect: (key: string) => void }) {
  const nav = useNav();
  const a = r.agent;
  // A subagent's row: its own work shows here, its agent's a click away.
  const child = r.child;
  const stopTask = useAction("agents.stopTask", { invalidate: [["agents"]] });
  const inv = [["agents"], ["worktrees"]];
  const pause = useAction("agents.pause", { invalidate: inv });
  const resume = useAction("agents.resume", { invalidate: inv });
  const stop = useAction("agents.stop", { invalidate: inv });
  const msg = useAction("agents.message", { invalidate: inv });
  const configure = useAction("agents.configure", { invalidate: inv });
  const start = useAction("agents.start", { invalidate: inv });
  const reserved = useReservedStart(r.projectId);
  const { text, setText, undo, files, setFiles } = useDraft(`${r.projectId}:${r.branch}`);
  const [picks, setPicks] = useState<Choice[]>([]);
  const actions = useBranchActions(r.projectId, () => {});
  const aiResolves = useAiResolves(r.projectId);
  const ov = useOverview(r.projectId);
  // Merging deletes the worktree at `cwd` once done; `stay` leaves the main checkout where it is.
  const [merging, setMerging] = useState<{ cwd: string; stay: boolean; into?: string } | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [targeting, setTargeting] = useState(false);
  const [closing, setClosing] = useState(false);
  // A file the agent's reply names, open over the page.
  const [fileAt, setFileAt] = useState<{ mode: Mode; file: string; preview?: boolean } | null>(null);
  const openFile = async (path: string) => {
    const at = await mapFileOf(r.projectId, r.branch, path);
    if (at) setFileAt(at);
    return !!at;
  };
  const finish = useFinishHandlers(r.projectId, actions.continueOn, (_, cwd, stay, into) => setMerging({ cwd, stay, into }));
  // A ticket study's throwaway checkout: no branch to finish or merge, its card creates the ticket.
  const study = a?.study;
  const isWorktree = !!r.wt && !r.wt.main && !study;
  const session = { projectId: r.projectId, branch: r.branch, cwd: r.path };
  // Commits like the Workspace commit box with an empty summary: AI writes the message, staged files only if any, else everything.
  const wip = useFiles(r.projectId, r.wt ? r.branch : undefined, "wip").data ?? [];
  const changed = new Set(wip.map((f) => f.path)).size;
  const staged = wip.filter((f) => f.staged).length;
  const commitInv = [["overview", r.projectId], ["files", r.projectId], ["diff", r.projectId], ["commits", r.projectId]];
  const commit = useAction<{ message: string; aiWritten: boolean }>("workspace.commit", {
    invalidate: commitInv,
    success: (c) => (c.aiWritten ? t("AI wrote: {message}", { message: c.message.split("\n")[0] }) : t("Committed: {message}", { message: c.message.split("\n")[0] })),
  });
  const push = useAction("workspace.push", { invalidate: commitInv, success: t("Pushed {branch}", { branch: r.branch }) });
  const view = ov.data?.branches.find((x) => x.name === r.branch);
  const base = view?.parent ?? "";
  // Done beside Send turns green once the agent is done, asking nothing: a good time to merge.
  const doneReady = isWorktree && !!a && shownStatus(a, view) === "done";
  usePrepareCommit(r.projectId, r.branch, doneReady);
  // Rebasing: asked, or AI carrying it (or a branch onto it) through. Nothing else touches the worktree meanwhile.
  const asked = usePendingBranches(CARRYING_ON, r.projectId).includes(r.branch);
  const lock = useLocks(r.projectId).get(r.branch);
  const rebasing = !!lock || asked;
  const wtOps = isWorktree && !rebasing;
  const [aborting, setAborting] = useState(false);
  // Already on origin: the rewritten commits go up forced (with lease: refused if origin has commits never pulled here).
  const afterRebase = (x?: RebaseResult) => x?.forcePushTo && !view?.protected && push.mutate({ projectId: r.projectId, branch: r.branch, force: true });
  const update = async () => {
    // Base caught up with origin first; local-only or diverged, it stays as is.
    await rpc("branches.pull", { projectId: r.projectId, branch: base }).catch(() => undefined);
    afterRebase(await startRebase(r.projectId, r.branch));
  };
  const [pick, setPick] = useAgentPick(r.projectId);
  const [termView, setTermView] = useTermView(r.projectId, r.branch, !!a || !!child, isWorktree);
  const busy = a?.status === "running" || a?.status === "paused";
  // A CLI run by hand in a terminal: shown here, driven there.
  const term = !!a?.terminal;
  // Stopping drops what was queued for the run's end: it comes back to the prompt box.
  const halt = (s: AgentSession) => stop.mutate({ id: s.id }, { onSuccess: () => setText((t) => [...s.queued, t].filter(Boolean).join("\n\n")) });
  const send = (up: Upload[], t: string) => {
    if (!t && !up.length) return;
    const done = {
      onSuccess: () => {
        setText("");
        setFiles([]);
        setPicks([]);
      },
    };
    if (a) msg.mutate({ id: a.id, text: t, files: up }, done);
    else if (reserved.is(r.wt?.branch ?? undefined)) reserved.offer({ request: t, files: up, pick, done: done.onSuccess });
    else start.mutate({ projectId: r.projectId, branch: r.wt?.branch ?? undefined, request: t, files: up, ...pick }, done);
  };
  // The git host refuses any push to a branch it protects: committed only.
  const commitPush = () => commit.mutate({ projectId: r.projectId, branch: r.branch, message: "", all: !staged }, { onSuccess: () => !view?.protected && push.mutate({ projectId: r.projectId, branch: r.branch }) });
  const retry = (id: string) => msg.mutate({ id, text: "The last run failed. Read the errors above, fix them and try again." });
  // The row's "…" / right-click menu: the terminal fills the pane, so these are the worktree's only action buttons.
  const items = ([
    child && (child.session.tasks ?? []).some((t) => t.id === child.id) && { id: "stopSub", label: t("Stop subagent"), icon: "stop", run: () => stopTask.mutate({ id: child.session.id, task: child.id }) },
    child?.parent && { id: "agent", label: t("Open its agent"), icon: "sparkle", run: () => onSelect(child.parent!) },
    a?.status === "waiting" && r.wt && !study && { id: "commit", label: view?.protected ? t("Commit changes") : t("Commit & Push changes"), icon: "sparkle", hint: String(staged || changed), disabled: !changed || commit.isPending || push.isPending, run: commitPush },
    a?.status === "failed" && { id: "retry", label: t("Fix and retry with AI"), icon: "sparkle", run: () => retry(a.id) },
    a?.status === "running" && !term && { id: "pause", label: t("verb|Pause"), icon: "pause", run: () => pause.mutate({ id: a.id }) },
    a?.status === "paused" && { id: "resume", label: t("verb|Resume"), icon: "play", run: () => resume.mutate({ id: a.id }) },
    busy && a && !term && { id: "stop", label: t("Stop agent"), icon: "stop", run: () => halt(a) },
    r.wt && !study && { id: "open", label: t("Open in workspace"), icon: "external", run: () => openInWorkspace(nav, r) },
    (!child || r.wt) && { id: "copyName", label: t("Copy workspace name"), icon: "copy", run: () => copyToClipboard(r.path.split(/[\\/]/).pop() ?? r.path) },
    a && !busy && !isWorktree && { id: "clear", label: study ? t("Discard study…") : t("Clear session…"), icon: "close", danger: true, run: () => setClearing(true) },
    isWorktree && "sep",
    wtOps && { id: "continue", label: t("Continue on branch"), icon: "swap", run: () => finish.continue(session, true) },
    isWorktree && lock && { id: "progress", label: t("Show rebase progress"), icon: "sparkle", run: () => showRun(lock.projectId, lock.branch) },
    wtOps && view?.conflict && view.inProgress === "rebase" && aiResolves.ai && { id: "conflicts", label: t("Resolve with AI"), icon: "sparkle", run: () => void startRebase(r.projectId, r.branch, { resume: true }).then(afterRebase) },
    wtOps && view?.conflict && { id: "resolve", label: t("Resolve by hand"), icon: "edit", run: () => askWorkspace(r.projectId, { show: "conflicts", branch: r.branch }) },
    wtOps && view?.inProgress && !view.conflict && { id: "carryOn", label: { rebase: t("Continue rebase"), merge: t("Finish merge"), "cherry-pick": t("Continue cherry-pick"), revert: t("Continue revert") }[view.inProgress], icon: "play", run: () => void carryOn(r.projectId, r.branch, view.inProgress!) },
    wtOps && view?.inProgress && { id: "abort", label: { rebase: t("Abort rebase…"), merge: t("Abort merge…"), "cherry-pick": t("Abort cherry-pick…"), revert: t("Abort revert…") }[view.inProgress], icon: "undo", danger: true, run: () => setAborting(true) },
    wtOps && view?.exists && r.branch !== ov.data?.defaultBranch && { id: "target", label: t("Change target branch…"), icon: "merged", run: () => setTargeting(true) },
    // Work branches only: shared ones (releases, dev) catch up by merging. Not under a working agent.
    wtOps && !view?.inProgress && view?.role === "branch" && !view.protected && !!base && {
      id: "rebase",
      label: tx("Rebase onto {parent}", { parent: <span className="mono">{base}</span> }),
      icon: "branch",
      hint: view.behind ? tn(view.behind, "{n} behind", "{n} behind") : undefined,
      disabled: busy || rebasing || push.isPending,
      why: busy ? (a?.status === "paused" ? t("The agent is paused. Stop it, or wait until it shows \"Waiting for you\".") : t("The agent is running. Stop it, or wait until it shows \"Waiting for you\".")) : rebasing ? t("A rebase is already running.") : t("Pushing. Wait for it to finish."),
      run: update,
    },
    wtOps && { id: "merge", label: t("Merge…"), icon: "merged", run: () => finish.merge(session, true) },
    wtOps && { id: "discard", label: t("Cancel and Delete all…"), icon: "trash", danger: true, run: () => setDiscarding(true) },
  ] as (MenuItem | false | undefined)[]).filter((x): x is MenuItem => !!x);
  return (
    <div className="detail-inner" style={{ flex: 1, minHeight: 0 }}>
      {/* Focusable, so a click in the chat puts the focus in it: Ctrl+F then searches the chat (data-find). */}
      <div className="col card term-max" tabIndex={-1} data-find={termView === "shell" || child ? undefined : ""} style={{ flex: "1 1 320px", minHeight: 280, gap: 0, overflow: "hidden", background: "var(--term)" }}>
        <div className="term-tabs">
          <TermTabs value={termView} onChange={setTermView} path={r.wt ? r.path : undefined} />
          <span className="grow" />
          <span className="hint row hide-narrow" style={{ padding: "0 14px" }}>{t("Keeps running when you switch project")}</span>
        </div>
        {termView === "shell" ? (
          <ShellPane projectId={r.projectId} path={r.wt ? r.path : undefined} />
        ) : child ? (
          <SubagentView
            s={child.session}
            id={child.id}
            n={child.n}
            parent={child.session.branch}
            onParent={child.parent ? () => onSelect(child.parent!) : undefined}
            actions={
              isWorktree &&
              child.state !== "running" &&
              child.state !== "asking" &&
              (child.session.status === "running" || child.session.status === "paused" ? (
                <p className="hint">{tx("The agent on {branch} is still working: it may still use, rename or delete this worktree. Its merge options show once the agent is done.", { branch: <span className="mono">{child.session.branch}</span> })}</p>
              ) : (
                <FinishWorktreeCard session={session} finish={finish} />
              ))
            }
          />
        ) : (
          <>
            <AgentLog lines={a?.lines ?? []} session={a?.id} cwd={a?.cwd} onOpenFile={openFile} projectId={r.projectId} provider={a ? a.ai?.provider : pick.provider} thinking={a?.status === "running" || msg.isPending || start.isPending || reserved.pending} working={busy} queued={a?.queued} onEditQueued={(q) => setText((t) => [q, t].filter(Boolean).join("\n\n"))} canSendNow={a?.ai?.provider === "claude" && !!a.resumeId} limit={a?.limit} cache={a?.cache} asks={a?.asks} tasks={a?.tasks} signIns={a?.signIns} onCancelLimit={a ? () => halt(a) : undefined} actions={a?.study && <TicketStudyCard session={a} />} picks={picks} onPicks={setPicks} empty={r.wt ? t("No agent session on this checkout.") : t("Directory removed.")} />
            <AgentInput
              id="wt-ask"
              label={t("Message the agent")}
              projectId={r.projectId}
              provider={a?.ai?.provider ?? pick.provider}
              value={text}
              onChange={setText}
              onUndo={undo}
              files={files}
              onFiles={setFiles}
              picks={picks}
              onPicks={setPicks}
              onSend={send}
              onStop={busy && a && !term ? () => halt(a) : undefined}
              // Not in the overview: no base to merge into.
              onDone={isWorktree && a && view && !busy ? () => setClosing(true) : undefined}
              doneReady={doneReady}
              log={a?.lines}
              disabled={(!a && !r.wt) || term}
              pending={msg.isPending || start.isPending || reserved.pending}
              picker={
                <>
                  {a?.ai ? <AgentPicker value={a.ai} onChange={(p) => configure.mutate({ id: a.id, ...p })} pid={r.projectId} compact /> : !a && r.wt && <AgentPicker value={pick} onChange={setPick} pid={r.projectId} compact perProject />}
                  {/* A ticket study has no branch of its own. */}
                  {(a || r.wt) && !study && !term && <AutoRebase pid={r.projectId} session={a?.id} />}
                </>
              }
              placeholder={term ? terminalHint(a!) : a?.status === "running" && yourTurn(a.lines) ? t("Reply to the agent… it answers now, its background work goes on") : busy ? t("Agent is working… a message now waits for it to finish") : a?.limit ? t("Stopped at a usage limit… a message continues the agent now") : study ? t("Message the agent on ticket study…") : a ? t("Message the agent on {branch}…", { branch: nameOf(r) }) : t("Start a session: describe what the agent should do…")}
            />
          </>
        )}
      </div>
      {closing && <CloseWorktreeModal session={session} finish={finish} onClose={() => setClosing(false)} />}
      {merging && (
        <MergeModal
          pid={r.projectId}
          branch={r.branch}
          base={merging.into ?? base}
          others={mergeTargets(ov.data?.branches ?? [], r.branch)}
          worktree={merging.cwd}
          stay={merging.stay}
          onClose={() => setMerging(null)}
        />
      )}
      {targeting && ov.data && (
        // This screen shows branch names as they are, releases included.
        <TargetBranchModal pid={r.projectId} branch={r.branch} branches={ov.data.branches} labelOf={(b) => b} onClose={() => setTargeting(false)} onTargeted={() => setTargeting(false)} />
      )}
      {fileAt && <FileOver pid={r.projectId} branch={r.branch} at={fileAt} onPick={(file) => setFileAt({ mode: fileAt.mode, file })} onClose={() => setFileAt(null)} />}
      {discarding && <DiscardWorktreeModal branch={r.branch} path={r.path} onClose={() => setDiscarding(false)} onConfirm={() => finish.discard(session)} />}
      {clearing && a && (
        <Confirm
          title={study ? t("Discard ticket study") : t("Clear agent session")}
          sub={<span className="mono">{nameOf(r)}</span>}
          action={study ? t("Discard study") : t("Clear session")}
          onBack={() => setClearing(false)}
          onConfirm={() => {
            clearSession(a);
            setClearing(false);
          }}
        >
          {study ? t("The agent stops if it is working, and its conversation is deleted, with its checkouts.") : t("The agent stops if it is working, and its conversation is deleted.")}
        </Confirm>
      )}
      {finish.modal}
      {reserved.modal}
      {aborting && <AbortModal pid={r.projectId} branch={r.branch} op={view?.inProgress} base={base} onBack={() => setAborting(false)} onDone={() => setAborting(false)} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} alignRight={menu.alignRight} label={study ? t("Actions for ticket study") : t("Actions for {branch}", { branch: nameOf(r) })} items={items} onClose={onMenuClose} />}
    </div>
  );
}

/** The new agent session, one for the whole app, as it was left: open or minimized to a chip, and what was picked. Its request and files are the draft's text and files. */
interface Session {
  min: boolean;
  pid: string;
  // Each session gets its own worktree (made by the backend if needed); the default branch is reserved.
  branch?: string;
  // "new": branch off `from` into a fresh worktree; the default branch can be the base.
  mode?: "existing" | "new";
  from?: string;
  name?: string;
  kind?: string;
  ticket?: string;
}
// Kept like the prompt boxes' drafts: it outlives page changes and restarts.
const START = "new agent session";

/** `s` brought back open on project `pid` (none: its own). Another project drops the branch picks, like picking it in the modal; the request stays. */
const reopen = (s: Session, pid?: string): Session =>
  !pid || pid === s.pid ? { ...s, min: false } : { ...s, min: false, pid, branch: undefined, from: undefined, mode: undefined, ticket: undefined };

/** Opens the new agent session modal on existing `branch` of project `pid`, `request` typed in. It takes the place of a session left open or minimized. */
export function useStartOn() {
  const d = useDraft<Session>(START);
  return (pid: string, branch: string, request: string) => {
    d.setForm({ min: false, pid, mode: "existing", branch });
    d.setText(request);
    d.setFiles([]);
  };
}

/** Opens the new agent session modal on project `pid`, on its existing `branch` if given. A session left open or minimized
 *  comes back with its request, otherwise a new one. */
export function useOpenStart() {
  const d = useDraft<Session>(START);
  return (pid?: string, branch?: string) => {
    const s: Session = d.form ? reopen(d.form, pid) : { pid: pid ?? "", min: false };
    // Its ticket was for the branch picked before.
    d.setForm(branch ? { ...s, mode: "existing", branch, ticket: branch === s.branch ? s.ticket : undefined } : s);
  };
}

/** The new agent session modal, or its chip while minimized. Mounted once, in the app shell. */
export function StartSession() {
  const nav = useNav();
  const d = useDraft<Session>(START);
  const s = d.form;
  if (!s) return null;
  const close = () => {
    d.setForm(undefined);
    d.setText("");
    d.setFiles([]);
  };
  return s.min ? (
    <button className="btn start-chip" onClick={() => d.setForm(reopen(s, nav.projectId))}>
      <Icon name="sparkle" size={13} />
      {t("New agent session")}
    </button>
  ) : (
    <StartModal onClose={close} onMinimize={() => d.setForm({ ...s, min: true })} />
  );
}

function StartModal({ onClose, onMinimize }: { onClose: () => void; onMinimize: () => void }) {
  const projects = useProjects().data ?? [];
  const d = useDraft<Session>(START);
  const s = d.form ?? { min: false, pid: "" };
  const set = (p: Partial<Session>) => d.setForm({ ...s, ...p });
  const { pid, branch: picked = "", mode: pickedMode, from: pickedFrom = "", name = "", ticket: typedTicket } = s;
  const { branchTypes } = useProjectPrefs(pid);
  // The type clicked while listed (another project may not have it), unless the name starts with one.
  const kind = typeOfName(branchTypes.list, name, s.kind && branchTypes.list.some((t) => t.id === s.kind) ? s.kind : firstType(branchTypes.list));
  // Files for the agent, like in its prompt box: picked, pasted, or dropped anywhere on the modal.
  const { text: request, setText: setRequest, files, setFiles } = d;
  const [pick, setPick] = useAgentPick(pid);
  const ov = useOverview(pid).data;
  const all = (ov?.branches ?? []).filter((b) => b.exists);
  const branches = all.filter((b) => b.name !== ov?.defaultBranch);
  // The checked-out branch is the one picked until another is.
  const current = all.find((b) => b.name === ov?.currentBranch);
  const branch = branches.find((b) => b.name === picked)?.name ?? branches.find((b) => b === current)?.name ?? branches[0]?.name ?? "";
  // Checked out on a trunk (main, master, dev) or release branch: offer a new branch off it.
  const on = current?.role !== "branch" ? current : undefined;
  const mode = pickedMode ?? (on || (ov && !branches.length) ? "new" : "existing");
  const from = all.find((b) => b.name === pickedFrom)?.name ?? on?.name ?? ov?.defaultBranch ?? "";
  const fresh = mode === "new";
  // An existing branch shows the ticket it already carries (linked, or a key in its name) until one is typed.
  const ticket = typedTicket ?? (fresh ? "" : (branches.find((b) => b.name === branch)?.ticket ?? ""));
  const label = (b: { name: string; local: boolean }) => (b.local ? b.name : `${b.name} (origin)`);
  const ready = !!pid && !!(fresh ? from : branch) && !!request.trim();
  // Closes at once: AI naming the branch takes seconds. A start that fails comes back as the chip, request kept.
  const go = async () => {
    onClose();
    const r = await runTask({
      label: t("Starting agent session…"),
      // Config: a prefix used for the first time joined the project's branch types.
      invalidate: [["overview", pid], ["agents"], ["worktrees"], ["config"]],
      run: async () => {
        const up = await uploads(files);
        return fresh
          ? // Empty name: the backend names the branch from the request.
            call<{ branch: string }>("items.create", { projectId: pid, from, kind, description: request, branchName: name.trim() || undefined, ticket: ticket.trim() || undefined, where: "worktree", startAgent: true, files: up, ...pick })
          : call<{ branch: string }>("agents.start", { projectId: pid, branch, request, ticket: ticket.trim() || undefined, files: up, ...pick });
      },
      done: (r) => t("Agent started on {branch}", { branch: r.branch }),
    });
    // Unless another session was opened meanwhile.
    if (!r && !draftOf(START)?.form) {
      d.setForm({ ...s, min: true });
      d.setText(request);
      d.setFiles(files);
    }
  };
  return (
    <Modal
      title={t("New agent session")}
      width={760}
      actions={
        <button className="btn btn-ghost btn-icon" aria-label={t("Minimize")} data-tip={t("Minimize · comes back from the chip in the corner")} onClick={onMinimize}>
          <Icon name="minus" />
        </button>
      }
      sub={fresh ? from && tx("Runs in a new worktree on a branch off {branch}", { branch: <strong className="c-acc">{from}</strong> }) : branch && tx("Runs in its own worktree on {branch}", { branch: <strong className="c-acc">{branch}</strong> })}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-primary btn-md" disabled={!ready} onClick={go}>
            <Icon name="play" size={12} />
            {t("verb|Start")}
          </button>
        </>
      }
    >
      <Seg<"existing" | "new"> grid label={t("Branch")} value={mode} onChange={(m) => set({ mode: m })} options={[{ value: "existing", label: t("Existing branch") }, { value: "new", label: t("New branch") }]} />
      {/* Wraps on a phone: the ticket and agent go to a second line instead of squeezing the project and branch away. */}
      <div className="row" style={{ gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
        {/* Set shares, twice as much for the branch: a long picked name gets cut instead of squeezing the project. */}
        <div className="field" style={{ flex: "1 1 0", minWidth: 90 }}>
          <span>{t("Project")}</span>
          <MenuChoice className="select menu-select glow-name" label={t("Project")} value={pid} options={projects.map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => set({ pid: v, branch: undefined, from: undefined, mode: undefined, ticket: undefined })} />
        </div>
        <div className="field" style={{ flex: "2 1 0", minWidth: 150 }}>
          <span>{fresh ? t("Branches off") : t("Branch")}</span>
          <MenuChoice
            className="select menu-select glow-name"
            label={fresh ? t("Branches off") : t("Branch")}
            search={t("Filter branches")}
            value={fresh ? from : branch}
            options={(fresh ? all : branches).map((b) => ({ value: b.name, label: label(b) }))}
            onChange={(v) => set(fresh ? { from: v } : { branch: v })}
          />
        </div>
        {/* Linked to the branch: the agent gets the ticket's content from Jira, Trello, Asana or Linear. */}
        <div className="field" style={{ flex: "0 1 110px", minWidth: 0 }}>
          <label htmlFor="ag-ticket">{t("Ticket")} <span className="faint" style={{ fontWeight: 400 }}>{t("optional")}</span></label>
          <input id="ag-ticket" className="input mono" placeholder="ATL-212" value={ticket} onChange={(e) => set({ ticket: e.target.value })} />
        </div>
        <div className="field" style={{ flex: "0 1 auto", minWidth: 0 }}>
          <span>{t("Agent")}</span>
          <AgentPicker value={pick} onChange={setPick} pid={pid} perProject={!!pid} />
        </div>
      </div>
      {fresh && <TypePicker pid={pid} release={false} value={kind} onChange={(k) => set({ kind: k, name: withType(name, k) })} />}
      {fresh && (
        <div className="field">
          <label htmlFor="ag-name">{t("Branch name")} <span className="faint" style={{ fontWeight: 400 }}>{t("optional")}</span></label>
          <input
            id="ag-name"
            className="input mono"
            placeholder={t("Leave empty to name it from the request")}
            value={name}
            // Git names can't hold spaces: each one becomes a dash as you type.
            onChange={(e) => set({ name: e.target.value.replace(/\s/g, "-") })}
          />
        </div>
      )}
      {ov && !fresh && !branches.length && <p className="hint c-del">{t("{branch} is reserved: create a new branch to start an agent session.", { branch: ov.defaultBranch })}</p>}
      {!fresh && branch && branch === ov?.currentBranch && (
        <p className="hint">{t("{branch} is checked out in the main checkout: it is switched off it first, which needs no uncommitted changes there.", { branch })}</p>
      )}
      <RequestField value={request} onChange={setRequest} files={files} onFiles={setFiles} onSubmit={() => ready && go()} projectId={pid} provider={pick.provider} />
    </Modal>
  );
}

/** The map's file view over the page, for a file an agent named: no map here. Esc, its close button or a click beside it closes it. */
export function FileOver({ pid, branch, at, onPick, onClose }: { pid: string; branch: string; at: { mode: Mode; file: string; preview?: boolean }; onPick: (file: string) => void; onClose: () => void }) {
  // History lives in the Workspace's full-screen branch: the file opens there.
  const history = (path: string, sha?: string) => {
    onClose();
    askWorkspace(pid, { show: "history", branch, mode: at.mode, file: at.file, path, sha });
  };
  const open = useNow(at.file.slice(2));
  const still = () => open.current === at.file.slice(2);
  return createPortal(
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <MapDiff pid={pid} branch={branch} mode={at.mode} file={at.file} startPreview={at.preview} onPick={(f) => still() && onPick(fileKey(f))} onHistory={history} onClose={() => still() && onClose()} />
    </div>,
    document.body,
  );
}
