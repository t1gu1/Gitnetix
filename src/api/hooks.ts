import { useCallback, useEffect, useRef, useState } from "react";
import { QueryClient, replaceEqualDeep, useMutation, useMutationState, useQueries, useQuery, useQueryClient, type MutateOptions } from "@tanstack/react-query";

import { agentFile } from "./agentFile";
import { base64, command, isLocal, localImage, rpc, RpcError, subscribe } from "./transport";
import type {
  AgentSession,
  AiCatalog,
  Analytics,
  Blame,
  Blobs,
  BranchTypes,
  BranchView,
  Choice,
  Commit,
  CommitPrefs,
  DayCommit,
  DialogPrefs,
  FieldOption,
  GenLangs,
  LogEntry,
  MapCommits,
  Config,
  ConflictFile,
  Conflicts,
  FileChange,
  FileCommit,
  Hunk,
  MergePrefs,
  ModelInfo,
  Overview,
  PrDetail,
  PrFork,
  Hook,
  HookRun,
  PrSummary,
  ProjectSummary,
  ReleaseCount,
  Route,
  Skill,
  SprintReport,
  Submodule,
  TeamMate,
  Template,
  StatusOption,
  Ticket,
  TicketActivity,
  TicketComment,
  TicketFile,
  TicketFields,
  Undoable,
  WeeklyReport,
  WorktreeView,
} from "./types";
import { list, t } from "../i18n";
import { limitLabel, questions, shownStatus } from "../lib/agentLog";
import { arriveAt, followEngine } from "../lib/arrive";
import { askFork } from "../lib/forkAsk";
import { askGitLogin } from "../lib/gitLogin";
import { askRoom } from "../lib/makeRoom";
import { DEFAULT_TYPES } from "../lib/kinds";
import { keepHints, rereadIn } from "../lib/prStatus";
import { dictationModel } from "../lib/dictation";
import { readNotify } from "../lib/news";
import { heard } from "../lib/rebaseRuns";
import { forget, sayIn, toast, type ToastAction } from "../lib/toast";
import { undoAction } from "../lib/undo";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 5_000 },
  },
});

/** The asks already told (`tell`), as `session:ask`: each status event lists them all, and each is told once. */
const told = new Set<string>();

/** News for the user: on the desktop a system notification while the window is behind, elsewhere a buzz and a toast
 * (of `title` only) while the page is open. None with System notifications off in Settings > Notifications. */
export function announce(title: string, body: string, kind: "info" | "error" = "info") {
  if (!readNotify(queryClient.getQueryData<Config>(["config"])?.ui.view).os) return;
  if (isLocal) return void command("notify", { title, body }).catch(() => {});
  navigator.vibrate?.([200, 100, 200]);
  toast(title, kind, kind === "error" ? undefined : 8000);
}

/** "Agent on feat/x is done", when a run needs the user. `detail`: the usage limit it hit, or the tool it asks to allow. */
function tell(qc: QueryClient, s: AgentSession | undefined, what: "done" | "failed" | "waiting" | "limited" | "answer" | "allow", detail = "") {
  if (!readNotify(qc.getQueryData<Config>(["config"])?.ui.view).agents) return;
  const project = qc.getQueryData<ProjectSummary[]>(["projects"])?.find((p) => p.id === s?.projectId)?.name ?? "";
  const v = { branch: s?.branch ?? "", limit: detail, tool: detail };
  // One whole sentence per case, without the branch when the session is unknown.
  const title =
    what === "done" ? (s ? t("Agent on {branch} is done", v) : t("Agent is done"))
    : what === "failed" ? (s ? t("Agent on {branch} failed", v) : t("Agent failed"))
    : what === "waiting" ? (s ? t("Agent on {branch} is waiting for you", v) : t("Agent is waiting for you"))
    : what === "limited" ? (s ? t("Agent on {branch} hit a usage limit · {limit}", v) : t("Agent hit a usage limit · {limit}", v))
    : what === "answer" ? (s ? t("Agent on {branch} is waiting for your answer", v) : t("Agent is waiting for your answer"))
    : (s ? t("Agent on {branch} is waiting for you to allow {tool}", v) : t("Agent is waiting for you to allow {tool}", v));
  announce(title, project, what === "failed" ? "error" : "info");
}

/** Keep the cache in sync with what the engine pushes. */
export function useEngineEvents() {
  const qc = useQueryClient();
  useEffect(
    () =>
      subscribe((e) => {
        switch (e.type) {
          case "dictationModel":
            dictationModel(e.done, e.total);
            break;
          case "overviewProgress":
            qc.setQueryData(["overviewProgress", e.projectId], { done: e.done, total: e.total });
            break;
          case "filesProgress":
            qc.setQueryData<FilesProgress | null>(["filesProgress", e.projectId], (prev) => filesProgressStep(prev, e.done, e.total, Date.now()));
            break;
          case "agentLine": {
            // A message of yours going out takes the queued ones with it.
            qc.setQueryData<AgentSession[]>(["agents"], (list) =>
              list?.map((s) => (s.id === e.sessionId ? { ...s, lines: [...s.lines.slice(-1999), e.line], queued: e.line.kind === "cmd" ? [] : s.queued } : s)),
            );
            // Its turn ended on questions while its background work goes on. Its status stays running then, so no status
            // event says it; a run that ends has no background work left by then.
            const s = e.line.kind === "wait" ? qc.getQueryData<AgentSession[]>(["agents"])?.find((x) => x.id === e.sessionId) : undefined;
            if (s?.status === "running" && s.tasks?.length && questions(s.lines).length) tell(qc, s, "waiting");
            break;
          }
          case "agentTasks":
            // Only the panel redraws: a workflow's progress comes up to once a second.
            qc.setQueryData<AgentSession[]>(["agents"], (list) => list?.map((s) => (s.id === e.sessionId ? { ...s, tasks: e.tasks } : s)));
            break;
          case "agentStatus": {
            // Tell the user when a run needs them (`tell`).
            const prev = qc.getQueryData<AgentSession[]>(["agents"])?.find((s) => s.id === e.sessionId);
            qc.setQueryData<AgentSession[]>(["agents"], (list) =>
              list?.map((s) => (s.id === e.sessionId ? { ...s, status: e.status } : s)),
            );
            qc.invalidateQueries({ queryKey: ["agents"] });
            qc.invalidateQueries({ queryKey: ["worktrees"] });
            qc.invalidateQueries({ queryKey: ["projects"] });
            // Its own project only, when known: every other project's overview would reload for nothing.
            qc.invalidateQueries({ queryKey: prev ? ["overview", prev.projectId] : ["overview"] });
            qc.invalidateQueries({ queryKey: prev ? ["files", prev.projectId] : ["files"] });
            if (prev?.status !== e.status && (e.status === "waiting" || e.status === "failed")) {
              if (e.status === "failed") tell(qc, prev, "failed");
              else {
                // Done when its merge options show, which takes the branch's fresh commits and WIP; held by a usage limit when the
                // fresh session has one. After the invalidation above, so these join its refetches.
                Promise.all([
                  qc.fetchQuery({ queryKey: ["agents"], queryFn: () => rpc<AgentSession[]>("agents.list"), staleTime: 0 }).catch(() => [] as AgentSession[]),
                  qc.fetchQuery({ queryKey: ["worktrees"], queryFn: () => rpc<WorktreeView[]>("worktrees.list"), staleTime: 0 }).catch(() => [] as WorktreeView[]),
                ]).then(([list, wts]) => {
                  const s = list.find((x) => x.id === e.sessionId) ?? (prev && { ...prev, status: e.status });
                  const shown = s && shownStatus(s, wts.find((w) => w.path === s.cwd));
                  const what = shown === "done" ? "done" : shown === "limited" && s?.limit ? "limited" : "waiting";
                  tell(qc, s, what, s?.limit ? limitLabel(s.limit) : "");
                });
              }
            } else if (e.status === "running") {
              // A question or a permission ask mid-run: its status stays running, and the event says its asks changed.
              qc.fetchQuery({ queryKey: ["agents"], queryFn: () => rpc<AgentSession[]>("agents.list"), staleTime: 0 }).then((list) => {
                const s = list.find((x) => x.id === e.sessionId);
                const fresh = s?.asks?.filter((a) => !told.has(`${s.id}:${a.id}`)) ?? [];
                for (const a of fresh) told.add(`${s!.id}:${a.id}`);
                if (fresh[0]) tell(qc, s, fresh[0].form !== undefined ? "answer" : "allow", fresh[0].tool);
              }, () => {});
            }
            break;
          }
          case "projectChanged":
            qc.invalidateQueries({ queryKey: ["overview", e.projectId] });
            qc.invalidateQueries({ queryKey: ["files", e.projectId] });
            qc.invalidateQueries({ queryKey: ["diff", e.projectId] });
            qc.invalidateQueries({ queryKey: ["blobs", e.projectId] });
            qc.invalidateQueries({ queryKey: ["conflicts", e.projectId] });
            qc.invalidateQueries({ queryKey: ["commits", e.projectId] });
            qc.invalidateQueries({ queryKey: ["blame", e.projectId] });
            qc.invalidateQueries({ queryKey: ["fileHistory", e.projectId] });
            qc.invalidateQueries({ queryKey: ["undo", e.projectId] });
            qc.invalidateQueries({ queryKey: ["worktrees"] });
            qc.invalidateQueries({ queryKey: ["projects"] });
            qc.invalidateQueries({ queryKey: ["submodules", e.projectId] });
            qc.invalidateQueries({ queryKey: ["submoduleFiles", e.projectId] });
            break;
          case "filesChanged":
            // A save moves no branch: only the uncommitted files, their diffs and previews, of that checkout when known.
            // Keys are [kind, project, branch, mode, …]: commit and stash sit at 4 and 5 in "files", at 6 and 7 in "diff" and "blobs";
            // "blame" has its commit at 5 and no stash.
            for (const [kind, commit, stash] of [["files", 4, 5], ["diff", 6, 7], ["blobs", 6, 7], ["blame", 5, 5]] as const) {
              qc.invalidateQueries({
                queryKey: e.branch ? [kind, e.projectId, e.branch, "wip"] : [kind, e.projectId],
                predicate: (q) => q.queryKey[3] === "wip" && !q.queryKey[commit] && !q.queryKey[stash],
              });
            }
            for (const kind of ["submoduleFiles", "conflicts"]) qc.invalidateQueries({ queryKey: e.branch ? [kind, e.projectId, e.branch] : [kind, e.projectId] });
            break;
          case "rebaseRun":
            heard(e.run);
            break;
          case "branchGone":
            // A fetch found branches deleted on origin: what moved to the branch they merge into, or why one stayed.
            toast(e.message, "info", 12_000);
            break;
          case "conflictResolving": {
            const text = t("Conflicts in {files}: resolving them with AI. This can take a few minutes; Menu › Logs shows progress.", { files: list(e.files) });
            // A merge running in the background says it in its own toast.
            if (!sayIn(e.projectId, text)) toast(text, "info", 12_000);
            break;
          }
          case "log":
            qc.setQueryData<LogEntry[]>(["log"], (l) => l && [...l.slice(-1999), e.entry]);
            break;
          case "hookRan":
            qc.invalidateQueries({ queryKey: ["hookRuns", e.projectId] });
            break;
          case "aiSignedOut":
            // Read by SignInPrompt.
            qc.setQueryData(["aiSignedOut"], e.provider);
            break;
          case "githubSignedOut":
            // Read by GitHubSignInPrompt. Each failed refresh sends it again: false (put off) stays false for the run.
            qc.setQueryData<boolean | null>(["githubSignedOut"], (v) => v !== false);
            break;
          case "remoteChanged":
            // A webhook fired (live updates): its pull requests and checks again, and on a push, origin's branches.
            qc.invalidateQueries({ queryKey: ["prs", e.projectId] });
            qc.invalidateQueries({ queryKey: ["pr", e.projectId] });
            if (e.event === "push") rpc("branches.autoFetch", { projectId: e.projectId, back: true }).catch(() => {});
            break;
          case "liveChanged":
            qc.invalidateQueries({ queryKey: ["live"] });
            // The phone card's On / Connecting.
            qc.invalidateQueries({ queryKey: ["phones"] });
            break;
          case "phonesChanged":
            qc.invalidateQueries({ queryKey: ["phones"] });
            break;
          case "keychainOpen":
            // The user allowed the keychain: what failed while the system asked them (pull requests, tickets…) reads again.
            qc.invalidateQueries({ predicate: (q) => q.state.error instanceof RpcError && q.state.error.code === "keychain_wait" });
            break;
          case "missed": {
            // The engine's events outran this window, or it slept: it may be on another profile now, else anything shown may be stale.
            const stale = () => void qc.invalidateQueries();
            followEngine(qc).then((moved) => moved || stale(), stale);
            break;
          }
          case "configChanged": {
            // Its profile first: refreshed with the rest, the new profile's config would land before its projects.
            const rest = () => {
              qc.invalidateQueries({ queryKey: ["projects"] });
              qc.invalidateQueries({ queryKey: ["ai"] });
            };
            followEngine(qc).then((moved) => moved || rest(), () => {
              qc.invalidateQueries({ queryKey: ["config"] });
              rest();
            });
            break;
          }
          case "profileSwitched":
            // Another Gitnetix on the same settings switched the app's profile, and the engine followed: so does this window.
            void arriveAt(qc, e.profile);
            break;
        }
      }),
    [qc],
  );
}

const MERGE_DEFAULTS: MergePrefs = { squash: false, squashMessage: "branch", rebase: false, deleteBranch: true, push: false, resolveConflicts: true };
const COMMIT_DEFAULTS: CommitPrefs = { autoPush: false };
const DIALOG_DEFAULTS: DialogPrefs = { finish: "merge", finishSwitch: true, newWorktree: false, newAgent: false, shipPush: true, shipChangelog: true, deleteOrigin: false, cleanupOrigin: true, prMedia: false };

const TYPES_DEFAULTS: BranchTypes = { list: DEFAULT_TYPES.map((id) => ({ id, pinned: false })), oneRow: false, tagV: null };

type PrefsPatch = { genLang?: GenLangs; genTemplate?: Record<string, string>; merge?: Partial<MergePrefs>; commit?: Partial<CommitPrefs>; dialogs?: Partial<DialogPrefs>; worktreeFiles?: string[]; worktreeLinks?: string[]; branchTypes?: Partial<BranchTypes>; agent?: Route; autoRebase?: boolean; agentId?: string; hooks?: Record<string, Hook> };

/** A project's remembered merge, commit and dialog options, agent, worktree files and links, and what AI writes its texts with.
 *  Changes show at once, then save. */
export function useProjectPrefs(projectId?: string) {
  const qc = useQueryClient();
  const project = useConfig().data?.projects.find((p) => p.id === projectId);
  const save = useMutation<unknown, Error, PrefsPatch>({
    mutationKey: ["prefs", projectId],
    mutationFn: (patch) => rpc("projects.setPrefs", { projectId, ...patch }),
    // A config read already on its way would land the list from before this change over it.
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: ["config"] });
      qc.setQueryData<Config>(["config"], (c) =>
        c && {
          ...c,
          projects: c.projects.map((p) =>
            p.id === projectId
              ? { ...p, genLang: { ...p.genLang, ...patch.genLang }, genTemplate: { ...p.genTemplate, ...patch.genTemplate }, merge: { ...MERGE_DEFAULTS, ...p.merge, ...patch.merge }, commit: { ...COMMIT_DEFAULTS, ...p.commit, ...patch.commit }, dialogs: { ...DIALOG_DEFAULTS, ...p.dialogs, ...patch.dialogs }, worktreeFiles: patch.worktreeFiles ?? p.worktreeFiles, worktreeLinks: patch.worktreeLinks ?? p.worktreeLinks, branchTypes: { ...TYPES_DEFAULTS, ...p.branchTypes, ...patch.branchTypes }, agent: patch.agent ?? p.agent, autoRebase: patch.autoRebase ?? p.autoRebase, hooks: patch.hooks ?? p.hooks }
              : p,
          ),
        },
      );
    },
    onError: (e) => toast(e.message, "error"),
    // Read back once the last change lands: earlier reads would undo the later changes still shown (a list moved row by row).
    onSettled: () => qc.isMutating({ mutationKey: ["prefs", projectId] }) <= 1 && qc.invalidateQueries({ queryKey: ["config"] }),
  });
  return {
    genLang: project?.genLang ?? {},
    genTemplate: project?.genTemplate ?? {},
    merge: { ...MERGE_DEFAULTS, ...project?.merge },
    commit: { ...COMMIT_DEFAULTS, ...project?.commit },
    dialogs: { ...DIALOG_DEFAULTS, ...project?.dialogs },
    worktreeFiles: project?.worktreeFiles ?? [],
    worktreeLinks: project?.worktreeLinks ?? [],
    branchTypes: { ...TYPES_DEFAULTS, ...project?.branchTypes },
    agent: project?.agent ?? {},
    autoRebase: !!project?.autoRebase,
    hooks: project?.hooks ?? {},
    setGenLang: (genLang: GenLangs, done?: () => void) => save.mutate({ genLang }, { onSuccess: done }),
    setGenTemplate: (genTemplate: Record<string, string>) => save.mutate({ genTemplate }),
    setMerge: (merge: Partial<MergePrefs>) => save.mutate({ merge }),
    setCommit: (commit: Partial<CommitPrefs>) => save.mutate({ commit }),
    setDialogs: (dialogs: Partial<DialogPrefs>) => save.mutate({ dialogs }),
    setWorktreeFiles: (worktreeFiles: string[]) => save.mutate({ worktreeFiles }),
    setWorktreeLinks: (worktreeLinks: string[]) => save.mutate({ worktreeLinks }),
    setBranchTypes: (branchTypes: Partial<BranchTypes>) => save.mutate({ branchTypes }),
    setAgent: (agent: Route) => save.mutate({ agent }),
    /** `agentId`: the agent whose chat it is ticked in, asked at once when it waits for you. */
    setAutoRebase: (autoRebase: boolean, agentId?: string) => save.mutate({ autoRebase, agentId }),
    setHooks: (hooks: Record<string, Hook>) => save.mutate({ hooks }),
  };
}

/** The project's hooks' last runs since the app started, by moment; read again each time one runs. */
export const useHookRuns = (projectId: string) => useQuery({ queryKey: ["hookRuns", projectId], queryFn: () => rpc<Record<string, HookRun>>("hooks.runs", { projectId }) });

// retryOnMount off: the Pair screen shown on a failed read mounts more readers, and one that read again would put the
// spinner back over that screen, unmount them, fail, and show it again, forever.
export const useConfig = () => useQuery({ queryKey: ["config"], queryFn: () => rpc<Config>("config.get"), retryOnMount: false });
export const useLog = () => useQuery({ queryKey: ["log"], queryFn: () => rpc<LogEntry[]>("log.get"), staleTime: Infinity });
export const useProjects = () => useQuery({ queryKey: ["projects"], queryFn: () => rpc<ProjectSummary[]>("projects.list") });

/** Saves the project tabs' order (every project's id, hidden ones too), shown at once. */
export function useReorderProjects() {
  const qc = useQueryClient();
  const reorder = useAction("projects.reorder", { invalidate: [["projects"], ["config"]] });
  return (ids: string[]) => {
    qc.setQueryData<ProjectSummary[]>(["projects"], (old) => old && ids.map((id) => old.find((p) => p.id === id)!).filter(Boolean));
    reorder.mutate({ ids }, { onError: () => qc.invalidateQueries({ queryKey: ["projects"] }) });
  };
}

/**
 * The overview right after switching to `branch`, or to `tag` (detached HEAD, `branch` null): it is the
 * checked-out one now and the uncommitted work came along. Counts and the rest wait for the engine's full answer, which can take a while on a big repository.
 */
export function switchedOverview(o: Overview, branch: string | null, tag?: string): Overview {
  const from = o.currentBranch;
  const wip = o.branches.find((b) => b.name === from && !b.worktree)?.wip ?? 0;
  const mark = (b: BranchView): BranchView =>
    b.name === branch ? { ...b, checkedOut: true, wip: b.wip + wip } : b.name === from && !b.worktree ? { ...b, checkedOut: false, wip: 0 } : b;
  return {
    ...o,
    currentBranch: branch,
    branches: o.branches.map(mark),
    releases: o.releases.map((r) => ({ ...r, checkedOut: !!tag && r.tagName === tag })),
  };
}

/** `o` with branch `name`'s view put through `f`. */
export function patchBranch(o: Overview, name: string, f: (b: BranchView) => BranchView): Overview {
  return { ...o, branches: o.branches.map((b) => (b.name === name ? f(b) : b)) };
}

/** Show at once what an action did to branch `name`; the refreshed overview replaces it. */
export const patchOverview = (qc: QueryClient, pid: string, name: string, f: (b: BranchView) => BranchView) =>
  qc.setQueryData<Overview>(["overview", pid], (o) => o && patchBranch(o, name, f));

/** Put what an action did in the cache once the reloads of `keys` started before it ended are cancelled: landing after, they would undo it. */
export async function settle(qc: QueryClient, keys: unknown[][], patch: () => void) {
  await Promise.all(keys.map((k) => qc.cancelQueries({ queryKey: k })));
  patch();
}

/** A branch once a commit lands on it: one more of its own and to push, so not merged any more. */
export const committed = (b: BranchView): BranchView => ({
  ...b,
  ahead: b.parent ? b.ahead + 1 : b.ahead,
  upstreamAhead: b.upstream ? b.upstreamAhead + 1 : b.upstreamAhead,
  merged: false,
  likelyMerged: false,
});

/** A branch once pushed: origin has all its commits (`force`: and nothing else). */
export const pushed = (b: BranchView, force = false): BranchView => ({
  ...b,
  upstream: b.upstream ?? `origin/${b.name}`,
  remote: true,
  upstreamAhead: 0,
  ...(force ? { upstreamBehind: 0, rewritten: false, upstreamRewritten: false } : {}),
});

/** The overview once branch `name` is deleted here (`remote`: from origin too). One origin keeps stays, origin-only. */
export function deletedOverview(o: Overview, name: string, remote: boolean): Overview {
  if (!remote && o.branches.some((b) => b.name === name && b.remote)) return patchBranch(o, name, (b) => ({ ...b, local: false, checkedOut: false, worktree: null, wip: 0 }));
  return { ...o, branches: o.branches.filter((b) => b.name !== name) };
}

/** Show at once that branch `name` is deleted (`remote`: from origin too); the refreshed overview replaces it. */
export const droppedBranch = (qc: QueryClient, pid: string, name: string, remote: boolean) =>
  settle(qc, [["overview", pid]], () => qc.setQueryData<Overview>(["overview", pid], (o) => o && deletedOverview(o, name, remote)));

/** Show at once that `branch`'s worktree at `path` is gone, its agent sessions with it; the refreshed lists replace this. */
export const droppedWorktree = (qc: QueryClient, pid: string, branch: string, path: string) =>
  settle(qc, [["worktrees"], ["worktreesSaved"], ["agents"], ["overview", pid]], () => {
    for (const k of [["worktrees"], ["worktreesSaved"]]) qc.setQueryData<WorktreeView[] | null>(k, (l) => l?.filter((w) => w.path !== path));
    qc.setQueryData<AgentSession[]>(["agents"], (l) => l?.filter((a) => a.cwd !== path));
    patchOverview(qc, pid, branch, (b) => (b.worktree === path ? { ...b, worktree: null, checkedOut: false, wip: 0 } : b));
  });

/** Cache key of a branch's uncommitted files, as `useFiles(pid, branch, "wip")` reads them. */
export const wipKey = (pid: string, branch: string) => ["files", pid, branch, "wip", undefined, undefined];

/** Show a branch's uncommitted files as `f` leaves them, and their count on its row, ahead of the refresh. */
export function patchWip(qc: QueryClient, pid: string, branch: string, f: (list: FileChange[]) => FileChange[]) {
  const left = f(qc.getQueryData<FileChange[]>(wipKey(pid, branch)) ?? []);
  qc.setQueryData(wipKey(pid, branch), left);
  const wip = new Set(left.map((x) => x.path)).size;
  patchOverview(qc, pid, branch, (b) => ({ ...b, wip }));
}

/** WIP files once `paths` (none: the whole side) move to the `staged` side. A partly staged file keeps one line. */
export function movedWip(list: FileChange[], paths: string[], staged: boolean): FileChange[] {
  const picked = new Set(paths);
  const moves = (f: FileChange) => !!f.staged !== staged && (!paths.length || picked.has(f.path));
  const moving = new Set(list.filter(moves).map((f) => f.path));
  return list.filter((f) => moves(f) || !(!!f.staged === staged && moving.has(f.path))).map((f) => (moves(f) ? { ...f, staged } : f));
}

/** WIP files once `paths` (none: the whole side) are discarded: unstaged edits only, or with `staged` the files' every change. */
export function discardedWip(list: FileChange[], paths: string[], staged: boolean): FileChange[] {
  const picked = new Set(paths);
  const gone = new Set(list.filter((f) => !!f.staged === staged && (!paths.length || picked.has(f.path))).map((f) => f.path));
  return list.filter((f) => !gone.has(f.path) || (!staged && f.staged));
}

/** How far a long stage, unstage or discard has got, as the engine reports it every thousand files.
 * `left`: seconds to go at the pace since its first report, once there is a second of it. */
export type FilesProgress = { done: number; total: number; left?: number; since: { done: number; at: number } };

export function filesProgressStep(prev: FilesProgress | null | undefined, done: number, total: number, now: number): FilesProgress {
  const since = prev && prev.total === total && prev.done <= done ? prev.since : { done, at: now };
  const secs = (now - since.at) / 1000;
  const left = secs >= 1 && done > since.done ? ((total - done) * secs) / (done - since.done) : undefined;
  return { done, total, left, since };
}

export const useFilesProgress = (projectId: string) =>
  useQuery<FilesProgress | null>({ queryKey: ["filesProgress", projectId], queryFn: () => null, enabled: false, staleTime: Infinity }).data;

/** Forget the last run's progress before starting one, so its end doesn't show as this one's. */
export const resetFilesProgress = (qc: QueryClient, projectId: string) => qc.setQueryData(["filesProgress", projectId], null);

/** How far a long rebuild of the project's branches has got, as the engine reports it. */
export const useOverviewProgress = (projectId?: string) =>
  useQuery<{ done: number; total: number } | null>({ queryKey: ["overviewProgress", projectId], queryFn: () => null, enabled: false, staleTime: Infinity }).data;

export const useOverview = (projectId?: string) => {
  const qc = useQueryClient();
  // First look at a project: a quick answer (no counts or merge state yet) shows its
  // branches while the full one builds. Only asked until the full one has arrived once.
  const quick = useQuery({
    queryKey: ["overviewQuick", projectId],
    queryFn: () => rpc<Overview>("workspace.overview", { projectId, quick: true }),
    enabled: !!projectId && qc.getQueryData(["overview", projectId]) === undefined,
    staleTime: Infinity,
  });
  return useQuery({
    queryKey: ["overview", projectId],
    queryFn: () => rpc<Overview>("workspace.overview", { projectId }),
    enabled: !!projectId,
    placeholderData: quick.data,
  });
};

/** Version for a new release: the next one after the latest tag or release branch (`major`, `minor` = `next`, `patch` = `hotfix`). */
export const useSuggestedVersion = (projectId: string, kind: "next" | "hotfix" | "major" | "minor" | "patch", enabled: boolean) =>
  useQuery({
    queryKey: ["suggestVersion", projectId, kind],
    queryFn: () => rpc<{ version: string }>("releases.suggestVersion", { projectId, kind }),
    enabled,
    // Tags and releases change behind it: ask again each time the dialog opens, never show an old answer.
    staleTime: 0,
    gcTime: 0,
  });

/** `version` written as a tag, with the leading "v" or without, whether or not it came with one. */
export const withV = (v: boolean, version: string) => (v ? "v" : "") + version.replace(/^v/i, "");

/**
 * Whether the project's version tags start with "v": its saved choice, else what its tags already do.
 * `label` shows a version that way.
 */
export function useTagV(projectId?: string) {
  const prefs = useProjectPrefs(projectId);
  const detected = useOverview(projectId).data?.tagsUseV;
  const v = prefs.branchTypes.tagV ?? detected ?? true;
  return {
    v,
    setV: (tagV: boolean) => prefs.setBranchTypes({ tagV }),
    label: (version: string) => withV(v, version),
  };
}

/** What `undo.run` can take back in the project, newest first. */
export const useUndoables = (projectId?: string) =>
  useQuery({ queryKey: ["undo", projectId], queryFn: () => rpc<Undoable[]>("undo.list", { projectId }), enabled: !!projectId, staleTime: 0 });

/** `commit` lists that commit's files instead of the branch's, `stash` that stash's. */
export const useFiles = (projectId?: string, branch?: string, mode = "branch", commit?: string, stash?: string) =>
  useQuery({
    queryKey: ["files", projectId, branch, mode, commit, stash],
    queryFn: async () => {
      if (stash) return rpc<FileChange[]>("stashes.files", { projectId, sha: stash });
      const list = await rpc<FileChange[]>("workspace.files", { projectId, branch, mode, commit });
      if (mode === "wip" && !commit) syncWipCount(projectId!, branch!, list);
      return list;
    },
    // Uncommitted files refresh on the engine's filesChanged, sent when the checkout's files change.
    enabled: !!projectId && (!!branch || !!stash),
  });

/** The branch row's "WIP n" comes with the overview, which a save doesn't reload: take it from the list that just did. */
function syncWipCount(pid: string, branch: string, list: FileChange[]) {
  const n = new Set(list.map((f) => f.path)).size;
  const v = queryClient.getQueryData<Overview>(["overview", pid])?.branches.find((b) => b.name === branch);
  if (v?.checkedOut && v.wip !== n) patchOverview(queryClient, pid, branch, (b) => ({ ...b, wip: n }));
}

/** `full` keeps the whole file as context; `from` is the file's old path when `commit` renamed it. */
export const useDiff = (projectId?: string, branch?: string, mode = "branch", path?: string, staged?: boolean, commit?: string, stash?: string, full = false, from?: string) =>
  useQuery({
    queryKey: ["diff", projectId, branch, mode, path, staged, commit, stash, full, from],
    queryFn: () =>
      stash
        ? rpc<Hunk[]>("stashes.diff", { projectId, sha: stash, path, full })
        : rpc<Hunk[]>("workspace.diff", { projectId, branch, mode, path, staged, commit, full, from }),
    enabled: !!projectId && (!!branch || !!stash) && !!path,
  });

/** What `branch`'s checkout has in conflict, and the files resolved since that can go back to it. */
export const conflictsQuery = (projectId?: string, branch?: string) => ({
  queryKey: ["conflicts", projectId, branch],
  queryFn: () => rpc<Conflicts>("conflicts.list", { projectId, branch }),
});
export const useConflicts = (projectId?: string, branch?: string) => useQuery({ ...conflictsQuery(projectId, branch), enabled: !!projectId && !!branch });

/** Conflicted file `path`, to resolve by hand; null once it is no longer in conflict. */
export const useConflict = (projectId: string, branch: string, path: string) =>
  useQuery({
    queryKey: ["conflicts", projectId, branch, path],
    queryFn: () => rpc<ConflictFile | null>("conflicts.get", { projectId, branch, path }),
  });

/** Both versions of one file (image previews), picked like `useDiff`. */
export const useBlobs = (projectId?: string, branch?: string, mode = "branch", path?: string, staged?: boolean, commit?: string, stash?: string, enabled = true) =>
  useQuery({
    queryKey: ["blobs", projectId, branch, mode, path, staged, commit, stash],
    queryFn: () =>
      stash
        ? rpc<Blobs>("stashes.blobs", { projectId, sha: stash, path })
        : rpc<Blobs>("workspace.blobs", { projectId, branch, mode, path, staged, commit }),
    enabled: enabled && !!projectId && (!!branch || !!stash) && !!path,
  });

/** Who last changed each line of `path` on the new side of the diff `useDiff` shows with the same arguments, or its old side with
 * `old` (for removed lines; `path` is then the old name of a renamed file). */
export const useBlame = (projectId?: string, branch?: string, mode = "branch", path?: string, commit?: string, staged?: boolean, old = false, enabled = true) =>
  useQuery({
    queryKey: ["blame", projectId, branch, mode, path, commit, staged, old],
    queryFn: () => rpc<Blame>("workspace.blame", { projectId, branch, mode, path, commit, staged, old }),
    enabled: enabled && !!projectId && !!branch && !!path,
  });

/** Newest `limit` commits of `branch` that changed `path`: raising it keeps the shorter list shown while the longer one loads. */
export const useFileHistory = (projectId?: string, branch?: string, path?: string, limit?: number) =>
  useQuery({
    queryKey: ["fileHistory", projectId, branch, path, limit],
    queryFn: () => rpc<FileCommit[]>("workspace.fileHistory", { projectId, branch, path, limit }),
    enabled: !!projectId && !!branch && !!path,
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === branch && prevQuery?.queryKey[3] === path ? prev : undefined),
  });

/** A file sent to agent `id`, base64 (image previews in its log); saved once, it never changes. On the desktop, a picture
 * a sound or a video its replies show from outside its attachments folder (a subagent's in /tmp), which the engine won't serve, reads from disk.
 * Elsewhere it comes in pieces, and stops when nothing shows it any more. */
export const useAgentFile = (id?: string, path?: string, enabled = true) =>
  useQuery({
    queryKey: ["agentFile", id, path],
    queryFn: ({ signal }) =>
      isLocal ? rpc<string>("agents.file", { id, path }).catch(async (e) => (/^([A-Za-z]:)?[\\/]/.test(path!) ? base64(await localImage(path!)) : Promise.reject(e))) : agentFile(id!, path!, signal),
    enabled: enabled && !!id && !!path,
    staleTime: Infinity,
  });

/** Where the players read sound or video `path` of agent `id`'s checkout from: a copy in its attachments folder, of the file
 * between snapshots `from` and `to` as in `useAgentDiff`, else as it is now. Asked again each time it opens. */
export const useAgentMedia = (id: string, path: string, from?: string, to?: string) =>
  useQuery({
    queryKey: ["agentMedia", id, path, from, to],
    queryFn: () => rpc<string>("agents.media", { id, path, from, to }),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

/** File `path` as a turn of agent `id` changed it: between snapshots `from` and `to` of its checkout, from a files line of its log;
 * `full` keeps the whole file as context. */
export const useAgentDiff = (id: string, from: string, to: string, path: string, enabled = true, full = false) =>
  useQuery({
    queryKey: ["agentDiff", id, from, to, path, full],
    queryFn: () => rpc<Hunk[]>("agents.diff", { id, from, to, path, full }),
    enabled,
    staleTime: Infinity,
  });

/** Both versions of `path` around that turn, base64, for an image's preview. */
export const useAgentBlobs = (id: string, from: string, to: string, path: string, enabled = true) =>
  useQuery({
    queryKey: ["agentBlobs", id, from, to, path],
    queryFn: () => rpc<Blobs>("agents.blobs", { id, from, to, path }),
    enabled,
    staleTime: Infinity,
  });

/**
 * Newest `limit` commits of `branch`: raising it keeps the shorter list shown while the longer one loads.
 * `unreleased`: the default branch's since its latest tag, the tagged commit last as `base`.
 */
export const useCommits = (projectId?: string, branch?: string, limit?: number, unreleased = false, base?: string | null) =>
  useQuery({
    queryKey: ["commits", projectId, branch, limit, unreleased, base],
    // `base`, the parent the map shows, saves the engine working it out again for every tile.
    queryFn: () => rpc<Commit[]>("workspace.commits", { projectId, branch, limit, unreleased, base: base ?? undefined }),
    enabled: !!projectId && !!branch,
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === branch ? prev : undefined),
  });

/** How many commits each of `tags` shipped, and the tag before it. Under "commits": a tag moved or made in between counts again. */
export const useReleaseCounts = (projectId: string, tags: string[]) =>
  useQuery({
    queryKey: ["commits", projectId, "releaseCounts", tags],
    queryFn: () => rpc<Record<string, ReleaseCount>>("releases.counts", { projectId, tags }),
    enabled: tags.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: (prev) => prev,
  });

/** Every list the branch map shows, for its search: by tile, since `base` (none: the default branch, since its latest tag), and by shipped tag. */
export const useMapCommits = (projectId: string, branches: { name: string; base: string | null }[], tags: string[], enabled: boolean) =>
  useQuery({
    queryKey: ["commits", projectId, "map", branches, tags],
    queryFn: () => rpc<MapCommits>("map.commits", { projectId, branches, tags }),
    enabled: enabled && branches.length + tags.length > 0,
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });
/** Which of `branches` (as `useMapCommits` takes them) hold the commit whose SHA starts with `sha`, since their base. */
export const useCommitBranches = (projectId: string, sha: string, branches: { name: string; base: string | null }[]) =>
  useQuery({
    queryKey: ["commits", projectId, "map", "sha", sha, branches],
    queryFn: () => rpc<string[]>("map.commitBranches", { projectId, sha, branches }),
    enabled: !!sha && branches.length > 0,
    staleTime: 60_000,
  });

const releaseCommits = (projectId: string, tag: string, limit: number) => ({
  queryKey: ["commits", projectId, `tag:${tag}`, limit],
  queryFn: () => rpc<Commit[]>("releases.commits", { projectId, tag, limit }),
  staleTime: 5 * 60_000,
});

/** Newest `limit` commits tag `tag` shipped. */
export const useReleaseCommits = (projectId: string, tag: string, limit: number) =>
  useQuery({ ...releaseCommits(projectId, tag, limit), placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === `tag:${tag}` ? prev : undefined) });

/** [`useReleaseCommits`] of several tags (the same queries), by tag. */
export const useReleaseCommitLists = (projectId: string, lists: { tag: string; n: number }[]) =>
  useQueries({ queries: lists.map((l) => releaseCommits(projectId, l.tag, l.n)), combine: (rs) => new Map(lists.map((l, i) => [l.tag, rs[i].data])) });

// When this window last looked at each project's origin, and whether it was focused since.
const lastLook = new Map<string, number>();
let focused = false;

/** Every 5 s while someone uses the window (the caller turns it off while idle), ask origin for its tips and fetch only when they moved.
 *  The engine asks origin less often the longer it stays unchanged, up to once a minute; coming back (the window focused, or
 *  its looks paused over 15 s: idle, hidden) tells it to ask at once.
 *  A fetch sends projectChanged, which reloads the overview. After a failure (offline, signed out) once a minute, quietly: it runs unasked. */
export const useAutoFetch = (projectId?: string, enabled = true) => {
  const q = useQuery({
    queryKey: ["autoFetch", projectId],
    queryFn: () => {
      const key = projectId ?? "";
      const back = focused || Date.now() - (lastLook.get(key) ?? 0) > 15_000;
      focused = false;
      lastLook.set(key, Date.now());
      return rpc<boolean>("branches.autoFetch", { projectId, back });
    },
    enabled: enabled && !!projectId,
    staleTime: 4_000,
    retry: false,
    refetchInterval: (q) => (q.state.status === "error" ? 60_000 : 5_000),
  });
  const { refetch } = q;
  const on = enabled && !!projectId;
  useEffect(() => {
    if (!on) return;
    const back = () => {
      focused = true;
      void refetch();
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [on, refetch]);
  return q;
};

/** `select` picks the part shown: the caller then redraws when that part changes, not on every line any agent logs. */
export const useAgents = <T = AgentSession[]>(select?: (list: AgentSession[]) => T) =>
  useQuery({ queryKey: ["agents"], queryFn: () => rpc<AgentSession[]>("agents.list"), select });

export const useWorktrees = () => {
  const qc = useQueryClient();
  // The list as last built, kept on disk (agents left out): shows at once, even after a restart,
  // while the fresh one builds. Only asked until that has arrived once.
  const saved = useQuery({
    queryKey: ["worktreesSaved"],
    queryFn: () => rpc<WorktreeView[] | null>("worktrees.list", { cached: true }),
    enabled: qc.getQueryData(["worktrees"]) === undefined,
    staleTime: Infinity,
  });
  return useQuery({
    queryKey: ["worktrees"],
    queryFn: () => rpc<WorktreeView[]>("worktrees.list"),
    refetchInterval: 10_000,
    placeholderData: saved.data ?? undefined,
  });
};

/** What teammates do on the project's branches (Team plan): asked every minute while shown. Empty off a Team's list. */
export const useTeamActivity = (projectId?: string) =>
  useQuery({ queryKey: ["team", projectId], queryFn: () => rpc<TeamMate[]>("team.activity", { projectId }), enabled: !!projectId, refetchInterval: 60_000, staleTime: 30_000, retry: false });

/** Commit authors' emails by lowercased name, the newest email of each name: to find the Gravatar of a person known by name only. */
const byName = (l: { name: string; email: string }[]) => new Map([...l].reverse().map((a) => [a.name.trim().toLowerCase(), a.email]));
export const useAuthors = (projectId: string | undefined, enabled: boolean) =>
  useQuery({ queryKey: ["authors", projectId], queryFn: () => rpc<{ name: string; email: string }[]>("project.authors", { projectId }), enabled: enabled && !!projectId, staleTime: 10 * 60_000, select: byName }).data;

export const useSubmodules = (projectId?: string) =>
  useQuery({
    queryKey: ["submodules", projectId],
    queryFn: () => rpc<Submodule[]>("submodules.list", { projectId }),
    enabled: !!projectId,
    refetchInterval: 15_000,
  });

/** Uncommitted files inside the submodule at `path` of the branch's checkout, and the branch checked out there (null = detached). */
export const useSubmoduleFiles = (projectId: string, branch: string, path: string) =>
  useQuery({
    queryKey: ["submoduleFiles", projectId, branch, path],
    queryFn: () => rpc<{ branch: string | null; files: FileChange[] }>("submodules.files", { projectId, branch, path }),
  });

export const useAiCatalog = () => useQuery({ queryKey: ["ai"], queryFn: () => rpc<AiCatalog>("ai.catalog") });

/** The provider's models with the efforts each takes. Copilot's come from its CLI, for the signed-in account. */
/** Skills of the agent CLI (`provider`, else the one agents use) for the project, asked once `enabled`; `prefix` is what a name is typed after. */
export const useSkills = (projectId?: string, provider?: string, enabled = true) =>
  useQuery({ queryKey: ["ai", "skills", projectId, provider], queryFn: () => rpc<{ prefix: string; skills: Skill[] }>("ai.skills", { projectId, provider }), enabled: enabled && !!projectId, staleTime: 30_000 });

export const useAiModels = (id?: string) =>
  useQuery({ queryKey: ["ai", "models", id], queryFn: () => rpc<ModelInfo[]>("ai.models", { id }), enabled: !!id, retry: false });

/** Whether AI can run `task`: same lookup the backend does, its route's provider else the default. True while loading. */
export function useAiOn(task: string): boolean {
  const ai = useAiCatalog().data;
  const provider = ai && (ai.routing[task]?.provider || ai.defaultProvider);
  return !ai || !!ai.providers.find((p) => p.info.id === provider)?.conf;
}

export const useTemplates = () =>
  useQuery({
    queryKey: ["templates"],
    queryFn: () =>
      rpc<{
        templates: Template[];
        kinds: { id: string; label: string; globals: boolean; variables: { name: string; hint: string }[] }[];
        /** What enterprises share: used before your own on `projects` (their names), the projects of their lists here. */
        team: { by: string; projects: string[]; projectIds: string[]; templates: Template[] }[];
      }>("templates.list"),
  });

/**
 * The project's templates for `kind`, and the one AI uses, picked as the engine does (`template` in app.rs): the project's
 * own pick, else the default (`usual`), an enterprise's before the user's.
 */
export function useProjectTemplates(kind: string, pid: string) {
  const { genTemplate } = useProjectPrefs(pid);
  const all = useTemplates().data;
  const fits = (l: Template[]) => l.filter((x) => x.kind === kind && (x.scope === "all" || x.scope === pid));
  const first = (l: Template[]) => l.find((x) => x.isDefault) ?? l[0];
  const team = fits((all?.team ?? []).filter((x) => x.projectIds.includes(pid)).flatMap((x) => x.templates));
  const own = fits(all?.templates ?? []).filter((x) => !team.some((s) => s.id === x.id));
  const usual = first(team) ?? first(own);
  return { team, own, usual, template: [...team, ...own].find((x) => x.id === genTemplate[kind]) ?? usual };
}

/** A pull request read that failed on the network gets one more try; a missing or unsupported provider fails at once. */
const retryNetwork = (n: number, e: Error) => n < 1 && e instanceof RpcError && e.code === "http";

interface PrList {
  provider: string;
  repo: { owner: string; repo: string };
  items: PrSummary[];
  fork?: PrFork | null;
}

/** The `prs.list` query, also read by the news poller (`useNews`). */
export const prsQuery = (projectId?: string) => ({
  queryKey: ["prs", projectId],
  queryFn: () => rpc<PrList>("prs.list", { projectId }),
  enabled: !!projectId,
  retry: retryNetwork,
  structuralSharing: (was: unknown, now: unknown) => replaceEqualDeep(was, { ...(now as PrList), items: keepHints((was as PrList | undefined)?.items, (now as PrList).items) }),
});

export const usePrs = (projectId?: string) => useQuery(prsQuery(projectId));

/** The `prs.get` query, also read by the news poller (`useNews`). */
export const prQuery = (projectId?: string, number?: number) => ({
  queryKey: ["pr", projectId, number],
  queryFn: () => rpc<PrDetail>("prs.get", { projectId, number }),
  enabled: !!projectId && !!number,
  retry: retryNetwork,
});

/** Opens a pull request of a branch into its parent, pushing the branch first. Where the user can't push, origin is forked
 * and the head lives in their fork. */
export const useOpenPr = (projectId: string) =>
  useAction<PrSummary, { projectId: string; branch: string }>("prs.create", { invalidate: [["prs", projectId]], success: (r) => (r.fork ? t("Forked origin and opened PR #{number}", { number: r.number }) : t("Opened PR #{number}", { number: r.number })) });

/** The pull request on screen, read again as it moves at its host (see `rereadIn`). */
export const usePr = (projectId?: string, number?: number) => useQuery({ ...prQuery(projectId, number), refetchInterval: (q) => rereadIn(q.state.data) });

/** [`usePr`] of several pull requests (the same queries), by number. */
export const usePrDetails = (projectId: string | undefined, numbers: number[]) =>
  useQueries({
    queries: numbers.map((number) => prQuery(projectId, number)),
    combine: (rs) => new Map(numbers.map((n, i) => [n, rs[i].data])),
  });

/** The details of pull requests `numbers` already read, by number, asking their host nothing: only the ones about as
 * recent as their list, read at `since`. The news poller reads the user's own every 2 minutes. */
export const useReadPrs = (projectId: string | undefined, numbers: number[], since: number) =>
  useQueries({
    queries: numbers.map((number) => ({ ...prQuery(projectId, number), enabled: false })),
    combine: (rs) => new Map(rs.flatMap((r, i): [number, PrDetail][] => (r.data && r.dataUpdatedAt > since - 150_000 ? [[numbers[i], r.data]] : []))),
  });

/** What `prs.files` and `prs.diff` need of a pull request: its branches and the commits its host diffs. */
export const prRefs = (pr: PrDetail) => ({ number: pr.number, base: pr.base, head: pr.head, baseSha: pr.baseSha, headSha: pr.headSha });

/** The files pull request `pr` changes, read from the clone (which fetches its commits first when missing). Keyed by
 * those commits, it never goes stale: a push gives the pull request a new head. */
export const usePrFiles = (projectId?: string, pr?: PrDetail) =>
  useQuery({
    queryKey: ["prFiles", projectId, pr?.number, pr?.baseSha, pr?.headSha],
    queryFn: () => rpc<FileChange[]>("prs.files", { projectId, ...prRefs(pr!) }),
    enabled: !!projectId && !!pr?.headSha,
    staleTime: Infinity,
    retry: false,
  });

/** One file's diff in pull request `pr`, as its host draws it; `full` keeps the whole file. */
export const usePrDiff = (projectId?: string, pr?: PrDetail, file?: FileChange, full = false, enabled = true) =>
  useQuery({
    queryKey: ["prDiff", projectId, pr?.number, pr?.baseSha, pr?.headSha, file?.path, file?.from, full],
    queryFn: () => rpc<Hunk[]>("prs.diff", { projectId, ...prRefs(pr!), path: file!.path, from: file!.from, full }),
    enabled: enabled && !!projectId && !!pr?.headSha && !!file,
    staleTime: Infinity,
    retry: false,
  });

/** Both versions of `path` in pull request `pr`, base64, for an image's or a Markdown file's preview. */
export const usePrBlobs = (projectId?: string, pr?: PrDetail, path?: string, enabled = true) =>
  useQuery({
    queryKey: ["prBlobs", projectId, pr?.number, pr?.baseSha, pr?.headSha, path],
    queryFn: () => rpc<Blobs>("prs.blobs", { projectId, ...prRefs(pr!), path }),
    enabled: enabled && !!projectId && !!pr?.headSha && !!path,
    staleTime: Infinity,
    retry: false,
  });

/** The ticket with key `key`, from the project's trackers; null when none has it. */
export const useTicket = (projectId?: string, key?: string) =>
  useQuery({
    queryKey: ["ticket", projectId, key],
    queryFn: () => rpc<Ticket | null>("tickets.get", { projectId, key }),
    enabled: !!projectId && !!key,
    retry: false,
    staleTime: 5 * 60_000,
  });

interface TicketList {
  sources: string[];
  cycles?: boolean;
  tickets: Ticket[];
  /** The trackers that couldn't be read, `conn` as their tickets have it. */
  errors?: { conn: string; message: string }[];
  syncedAt?: string;
}

/** The tickets of `now`, with those `was` had from each tracker that couldn't be read this time, where they were: the list
 * keeps them, as it keeps them all when none could. */
function keepUnread(was: TicketList | undefined, now: TicketList) {
  const here = new Set(now.tickets.map((x) => x.conn));
  const kept = was?.tickets.filter((x) => !here.has(x.conn) && now.errors?.some((e) => e.conn === x.conn));
  if (!was || !kept?.length) return now.tickets;
  const order = [...new Set(was.tickets.map((x) => x.conn))];
  return [...now.tickets, ...kept].sort((a, b) => order.indexOf(a.conn) - order.indexOf(b.conn));
}

/** The `tickets.list` query, also read by the news poller (`useNews`). */
export const ticketsQuery = (projectId?: string, mine = false, sprint = false) => ({
  queryKey: ["tickets", projectId, mine, sprint],
  queryFn: () => rpc<TicketList>("tickets.list", { projectId, mine, sprint }),
  enabled: !!projectId,
  retry: false,
  staleTime: 60_000,
  structuralSharing: (was: unknown, now: unknown) => replaceEqualDeep(was, { ...(now as TicketList), tickets: keepUnread(was as TicketList | undefined, now as TicketList) }),
});

export const useTickets = (projectId?: string, mine = false, sprint = false) =>
  useQuery({
    ...ticketsQuery(projectId, mine, sprint),
    // Toggling a filter keeps the list on screen while it refetches.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === projectId ? prev : undefined),
  });

/** How many times each ticket was changed here, by project and key. */
const changes = new Map<string, number>();

/** Gives ticket `at` (its key, and its connection when another could have the same key) `fn`'s new values, in the
 * project's lists and in the ticket's own cache, which holds one opened from outside the filtered list. */
export function patchTicket(qc: QueryClient, pid: string | undefined, at: { key: string; conn?: string }, fn: (x: Ticket) => Ticket) {
  const id = `${pid} ${at.key}`;
  changes.set(id, (changes.get(id) ?? 0) + 1);
  const one = (x: Ticket) => (x.key === at.key && (at.conn === undefined || x.conn === at.conn) ? fn(x) : x);
  qc.setQueriesData<{ tickets: Ticket[] }>({ queryKey: ["tickets", pid] }, (d) => d && { ...d, tickets: d.tickets.map(one) });
  qc.setQueriesData<Ticket | null>({ queryKey: ["ticket", pid] }, (x) => x && one(x));
  // Reads started before the change would land with the old values. One with nothing to show yet goes on.
  for (const k of ["tickets", "ticket"]) void qc.cancelQueries({ queryKey: [k, pid], predicate: (x) => x.state.data !== undefined });
}

/** [`patchTicket`] after a change its tracker took, then the ticket read again from it. The lists are not searched again:
 * Jira's search lags a few seconds behind a change, and would put the old values back. */
export function editedTicket(qc: QueryClient, pid: string | undefined, at: { key: string; conn?: string }, fn: (x: Ticket) => Ticket) {
  patchTicket(qc, pid, at, fn);
  const id = `${pid} ${at.key}`;
  const read = async (): Promise<void> => {
    const n = changes.get(id);
    const fresh = await rpc<Ticket | null>("tickets.get", { projectId: pid, key: at.key });
    // Changed again meanwhile (its release picked): this answer would undo it.
    if (changes.get(id) !== n) return read();
    if (fresh) patchTicket(qc, pid, fresh, () => fresh);
  };
  read().catch(() => {});
}

export const useTicketStatuses = (t?: Ticket) =>
  useQuery({
    queryKey: ["ticketStatuses", t?.source, t?.conn, t?.id, t?.statusLabel],
    queryFn: () => rpc<StatusOption[]>("tickets.statuses", { source: t!.source, conn: t!.conn, id: t!.id }),
    enabled: !!t?.id,
    retry: false,
    staleTime: 60_000,
  });

export const useTicketFields = (t?: Ticket) =>
  useQuery({
    queryKey: ["ticketFields", t?.source, t?.conn, t?.id],
    queryFn: () => rpc<TicketFields>("tickets.fields", { source: t!.source, conn: t!.conn, id: t!.id }),
    enabled: !!t?.id && (t.source === "jira" || t.source === "linear"),
    retry: false,
    staleTime: 60_000,
  });

/** The sprints or cycles the ticket can move to, or the issues it can go under; read once `on` (its menu opened). */
export const useTicketChoices = (t: Ticket, kind: "sprints" | "parents", on: boolean) =>
  useQuery({
    queryKey: ["ticketChoices", kind, t.source, t.conn, t.id],
    queryFn: () => rpc<Choice[]>(`tickets.${kind}`, { source: t.source, conn: t.conn, id: t.id }),
    enabled: on,
    retry: false,
    staleTime: 60_000,
  });

/** Who the ticket can be assigned to, by name. */
export const useTicketAssignees = (t?: Ticket) =>
  useQuery({
    queryKey: ["ticketAssignees", t?.source, t?.conn, t?.id],
    queryFn: () => rpc<FieldOption[]>("tickets.assignees", { source: t!.source, conn: t!.conn, id: t!.id }),
    enabled: !!t?.id,
    retry: false,
    staleTime: 5 * 60_000,
  });

export const useTicketComments = (t?: Ticket) =>
  useQuery({
    queryKey: ["ticketComments", t?.source, t?.conn, t?.id],
    queryFn: () => rpc<TicketComment[]>("tickets.comments", { source: t!.source, conn: t!.conn, id: t!.id }),
    enabled: !!t?.id,
    retry: false,
    staleTime: 60_000,
  });

/** When the ticket was opened and by whom, and since when it has had its status; read again when its status changes. */
export const useTicketActivity = (t?: Ticket) =>
  useQuery({
    queryKey: ["ticketActivity", t?.source, t?.conn, t?.id, t?.statusLabel],
    queryFn: () => rpc<TicketActivity>("tickets.activity", { source: t!.source, conn: t!.conn, id: t!.id }),
    enabled: !!t?.id,
    retry: false,
    staleTime: 60_000,
  });

export const useTicketFiles = (t: Ticket) =>
  useQuery({
    queryKey: ["ticketFiles", t.source, t.conn, t.id],
    queryFn: () => rpc<TicketFile[]>("tickets.files", { source: t.source, conn: t.conn, id: t.id }),
    retry: false,
    staleTime: 60_000,
  });

/** File `f` of ticket `t`, as a data: URL. */
export const useTicketFile = (t: Ticket, f?: TicketFile, enabled = true) =>
  useQuery({
    queryKey: ["ticketFile", t.source, t.conn, t.id, f?.id],
    queryFn: () => rpc<string>("tickets.file", { source: t.source, conn: t.conn, id: t.id, file: f!.id }),
    enabled: enabled && !!f,
    retry: false,
    staleTime: Infinity,
  });

/** The versions of `t`'s Jira project; `key` is a ticket's key or the project's own. */
export const useFixVersions = (t?: Pick<Ticket, "source" | "conn" | "key">) =>
  useQuery({
    queryKey: ["fixVersions", t?.conn, t?.key],
    queryFn: () => rpc<{ id: string; name: string; released: boolean; archived: boolean }[]>("jira.versions", { id: t!.conn, key: t!.key }),
    enabled: t?.source === "jira",
    retry: false,
    staleTime: 60_000,
  });

/** Stats over `projectIds` (an empty list means every project), counting the people of `emails` (empty: everyone). */
export const useAnalytics = (projectIds: string[], days: number, emails: string[]) =>
  useQuery({
    queryKey: ["analytics", [...projectIds].sort(), days, [...emails].sort()],
    queryFn: () => rpc<Analytics>("analytics.get", { projectIds, days, emails }),
    staleTime: 60_000,
    // Other projects, days or people keep the charts (and the people to pick from) on screen while they load.
    placeholderData: (prev) => prev,
  });

/** Commits the people of `emails` (empty: anyone) authored on `date` over `projectIds`, with the branch each was made on. */
export const useAnalyticsDay = (projectIds: string[], date: string, emails: string[]) =>
  useQuery({
    queryKey: ["analyticsDay", [...projectIds].sort(), date, [...emails].sort()],
    queryFn: () => rpc<DayCommit[]>("analytics.day", { projectIds, date, emails }),
    staleTime: 60_000,
  });

/**
 * Jira sprint stats over `projectIds` (empty = every project): the last `count` sprints of each board, counting the
 * tickets of `assignees` (empty: everyone's). The backend reuses Jira's answers of the last 5 minutes, so picking
 * other people is quick; `sync()` asks Jira again.
 */
export function useSprints(projectIds: string[], count: number, assignees: string[], enabled: boolean) {
  const fresh = useRef(false);
  const q = useQuery({
    queryKey: ["sprints", [...projectIds].sort(), count, [...assignees].sort()],
    queryFn: () => {
      const f = fresh.current;
      fresh.current = false;
      return rpc<SprintReport>("analytics.sprints", { projectIds, count, assignees, fresh: f });
    },
    enabled,
    retry: false,
    staleTime: 5 * 60_000,
    // Other projects, another sprint count or other people keep the charts on screen while they load.
    placeholderData: (prev) => prev,
  });
  const sync = () => {
    fresh.current = true;
    return q.refetch();
  };
  return [q, sync] as const;
}

/** Tickets done per week over `projectIds` (empty = every project), from every tracker they show. */
export const useWeekly = (projectIds: string[], weeks: number, enabled: boolean) =>
  useQuery({
    queryKey: ["weekly", [...projectIds].sort(), weeks],
    queryFn: () => rpc<WeeklyReport>("analytics.weekly", { projectIds, weeks }),
    enabled,
    retry: false,
    staleTime: 5 * 60_000,
    placeholderData: (prev) => prev,
  });

/** Branches of a project a method (or any of several) is running on right now, wherever it was started. */
export function usePendingBranches(method: string | string[], projectId: string): string[] {
  const methods = ([] as string[]).concat(method);
  const vars = useMutationState({
    filters: { status: "pending", predicate: (m) => methods.includes(m.options.mutationKey?.[0] as string) },
    select: (m) => m.state.variables as { projectId?: string; branch?: string } | undefined,
  });
  return vars.flatMap((v) => (v?.projectId === projectId && v.branch ? [v.branch] : []));
}

/** Branches of a project something in `verbs` is running on right now, wherever it was started, each with what it reads as
 *  (`verbs[method]`). The branch a merge goes `into` counts too: git writes there. */
export function useBranchWork(projectId: string, verbs: Readonly<Record<string, string>>): Map<string, string> {
  const vars = useMutationState({
    filters: { status: "pending", predicate: (m) => Object.hasOwn(verbs, m.options.mutationKey?.[0] as string) },
    select: (m) => {
      const v = m.state.variables as { projectId?: string; branch?: string; into?: string } | undefined;
      return { method: m.options.mutationKey?.[0] as string, projectId: v?.projectId, branch: v?.branch, into: v?.into };
    },
  });
  const work = new Map<string, string>();
  for (const v of vars) if (v.projectId === projectId) for (const b of [v.branch, v.into]) if (b && !work.has(b)) work.set(b, verbs[v.method]);
  return work;
}

/**
 * The runs of `method` on a project (a pull request opening, a ticket being created), wherever started, oldest first, with
 * their answer once done; a finished one stays a few minutes. `shown` is the one the page shows: the newest running when
 * the page opened (unless `skip`, the page opened on something else), then each one started while it shows, which also
 * calls `onStart`. `show` picks one, or none.
 */
export function useRuns<V, T>(method: string, projectId: string, skip: boolean, onStart: () => void) {
  const runs = useMutationState({
    filters: { mutationKey: [method], predicate: (m) => (m.state.variables as { projectId?: string } | undefined)?.projectId === projectId },
    select: (m) => ({ id: m.mutationId, status: m.state.status, vars: m.state.variables as V, data: m.state.data as T | undefined }),
  });
  const last = runs.at(-1)?.id ?? 0;
  const [seen, setSeen] = useState(last);
  const [shown, show] = useState(skip ? undefined : runs.filter((r) => r.status === "pending").at(-1)?.id);
  if (last > seen) {
    setSeen(last);
    show(last);
    onStart();
  }
  return { runs, shown: runs.find((r) => r.id === shown), show };
}

/** Branches this window is still merging into `into`; a merge whose target the engine works out counts too. */
export function usePendingMerges(projectId: string, into: string): string[] {
  const vars = useMutationState({
    filters: { status: "pending", mutationKey: ["branches.merge"] },
    select: (m) => m.state.variables as { projectId?: string; branch?: string; into?: string } | undefined,
  });
  return vars.flatMap((v) => (v?.projectId === projectId && v.branch && (!v.into || v.into === into) ? [v.branch] : []));
}

/** Whether `method` is still at work on `vars`, wherever it was started: a page left and opened again must not send twice. */
export function useSending(method: string, vars: Record<string, unknown>) {
  const all = useMutationState({ filters: { status: "pending", mutationKey: [method] }, select: (m) => m.state.variables as Record<string, unknown> | undefined });
  return all.some((v) => Object.entries(vars).every(([k, x]) => v?.[k] === x));
}

/** Names an action on a branch, a file or an agent, for the error it leaves: run again, that error goes. */
const tried = (method: string, v: Record<string, unknown>) => [method, v.projectId, v.branch, v.path, v.id].join(" ");

/**
 * Fire an RPC from a button: shows errors as toasts and refreshes the
 * given query keys afterwards.
 */
export function useAction<T = unknown, V extends Record<string, unknown> = Record<string, unknown>>(
  method: string,
  opts: {
    invalidate?: unknown[][];
    success?: string | ((r: T, vars: V) => string | undefined);
    /** Updates the cache with what is already known, so it shows before the invalidated queries come back. */
    patch?: (qc: QueryClient, vars: V, r: T) => void;
    /** Handles an error itself (returns true): no toast then. Or gives its toast a button. */
    onError?: (e: Error, vars: V) => boolean | ToastAction | undefined;
  } = {},
) {
  const qc = useQueryClient();
  // The options each run was started with, so the run after a Git login calls back the same code.
  const started = useRef(new WeakMap<V, MutateOptions<T, Error, V>>());
  const m = useMutation<T, Error, V>({
    // Keyed by method so other screens can tell it is running (e.g. a push started from the commit box).
    mutationKey: [method],
    mutationFn: (vars) => rpc<T>(method, vars),
    onMutate: (vars) => forget(tried(method, vars)),
    onSuccess: async (r, vars) => {
      const { patch } = opts;
      if (patch) await settle(qc, opts.invalidate ?? [], () => patch(qc, vars, r));
      for (const k of opts.invalidate ?? []) qc.invalidateQueries({ queryKey: k });
      const msg = typeof opts.success === "function" ? opts.success(r, vars) : opts.success;
      // What it did can be taken back: the engine answers how.
      if (msg) toast(msg, "ok", undefined, { action: undoAction(String(vars.projectId), (r as { undo?: string | null } | null)?.undo) });
    },
    // A host asking git for a login: the user gives one, then this runs again. Asked before the caller's own handling.
    // GitHub refusing a push to someone else's project: the user can push it to their fork instead.
    // The account's 5 computers on the relay: the user removes one, then this runs again.
    onError: (e, vars) => {
      if (askGitLogin(e, () => mutate(vars, started.current.get(vars))) || askRoom(e, () => mutate(vars, started.current.get(vars))) || askFork(e, vars)) return;
      const own = opts.onError?.(e, vars);
      if (own !== true) toast(e.message, "error", undefined, { action: own || undefined, of: tried(method, vars) });
    },
  });
  const mutate = useCallback(
    (vars: V, o?: MutateOptions<T, Error, V>) => {
      if (o) started.current.set(vars, o);
      m.mutate(vars, o);
    },
    [m.mutate],
  );
  return { ...m, mutate };
}
