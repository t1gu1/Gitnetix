import { useMemo, useState, type MouseEvent } from "react";

import { committed, droppedWorktree, patchOverview, patchWip, pushed, queryClient, settle, switchedOverview, useAction, useAgents, useAiOn, useBranchWork, useOverview, usePendingBranches, useProjectPrefs, useTagV } from "../api/hooks";
import { RpcError } from "../api/transport";
import type { BranchView, InProgress, MergeResult, Overview, PrFork, PrSummary, RenameResult, Stash, StashApplied } from "../api/types";
import { ContextMenu, type MenuItem } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { t, tn, tx } from "../i18n";
import { useNav } from "../lib/nav";
import { showRun, useLocks, useRebasing } from "../lib/rebaseRuns";
import { call, runTask, wtKey } from "../lib/tasks";
import { openNewTicket } from "../lib/newTicket";
import { copyToClipboard, toast } from "../lib/toast";
import { undoAction } from "../lib/undo";
import { publishName } from "./Publish";
import { openPrOf } from "./PullRequests";
import { useAiResolves } from "./Conflicts";
import { byHand, carryOn, clashToast, startRebase } from "./RebaseRun";
import { childrenOf } from "./UpdateChildren";

export type BranchDialog = "commit" | "resolve" | "merge" | "delete" | "rename" | "continue" | "reset" | "forcePush" | "publish" | "target" | "rebase" | "rebaseOnto" | "dropOnto" | "abortSwitch" | "abort" | "switchWip" | "pullWip" | "children";

export interface BranchTarget {
  view: BranchView;
  /** Branch it merges into / rebases onto ("" for the default branch). */
  base: string;
  /** How to show `base` (a release branch reads as its version). */
  baseLabel: string;
  /** The default branch: can't be deleted. */
  isDefault: boolean;
  /** Extra actions listed first in the menu (e.g. a shipped release's tag). */
  extra?: MenuItem[];
  /** Other branches it could merge into instead. */
  moveTo?: { branch: string; label: string }[];
  /** Any branch can be picked as its target instead (every branch but the default one). */
  pickTarget?: boolean;
  /** Opens the stashes made on the branch (none: it has none). */
  showStashes?: () => void;
  /** Newest stash made on the branch. */
  latestStash?: Stash;
}

export type Action = Exclude<MenuItem, "sep"> & { short?: string; /** Plain-text tooltip for the split button. */ tip?: string };

interface BranchMutation {
  mutate(vars: { projectId: string; branch: string }, opts: { onSuccess: () => void }): void;
}

/** After a target change: offer to rebase onto the new target (only checked-out work branches get rebased; a worktree's branch catches up by merging). */
export const offersRebase = (v?: BranchView) => !!v && v.role === "branch" && v.checkedOut && !v.worktree;

/** Each git action on a branch, by method, as its locked box says it while it runs ("Pushing…"). */
const work = (): Readonly<Record<string, string>> => ({
  "workspace.switch": t("Switching"),
  "worktrees.create": t("Adding a worktree"),
  "worktrees.remove": t("Deleting its worktree"),
  "branches.pull": t("Pulling"),
  "workspace.push": t("Pushing"),
  "branches.reset": t("Resetting"),
  "branches.sync": t("Syncing"),
  "branches.stash": t("Stashing"),
  "stashes.apply": t("Applying a stash"),
  "prs.create": t("Opening a PR"),
  "changelog.update": t("Writing the changelog"),
  "changelog.release": t("Writing the changelog"),
  "changelog.latest": t("Writing the changelog"),
  "branches.rename": t("Renaming"),
  "workspace.commit": t("Committing"),
  "branches.merge": t("Merging"),
  "branches.delete": t("Deleting"),
  "branches.publish": t("Publishing"),
  "workspace.rebase": t("Rebasing"),
  "workspace.rebaseContinue": t("Rebasing"),
  "conflicts.continue": t("Continuing"),
});

// The texts naming the operation a checkout is stopped in: one whole sentence per operation, as the words around it
// change with it in other languages.
const finishFirst = (op: InProgress) =>
  ({ rebase: t("Finish or abort the rebase first"), merge: t("Finish or abort the merge first"), "cherry-pick": t("Finish or abort the cherry-pick first"), revert: t("Finish or abort the revert first") })[op];
const finishFirstOn = (op: InProgress, branch: string) =>
  ({
    rebase: t("Finish or abort the rebase on {branch} first", { branch }),
    merge: t("Finish or abort the merge on {branch} first", { branch }),
    "cherry-pick": t("Finish or abort the cherry-pick on {branch} first", { branch }),
    revert: t("Finish or abort the revert on {branch} first", { branch }),
  })[op];
const inProgressHint = (op: InProgress) => ({ rebase: t("rebase in progress"), merge: t("merge in progress"), "cherry-pick": t("cherry-pick in progress"), revert: t("revert in progress") })[op];
const abortLabel = (op?: InProgress | null) =>
  op ? { rebase: t("Abort rebase…"), merge: t("Abort merge…"), "cherry-pick": t("Abort cherry-pick…"), revert: t("Abort revert…") }[op] : t("Abort operation…");
const carryOnLabel = (op?: InProgress | null) =>
  op ? { rebase: t("Continue rebase"), merge: t("Finish merge"), "cherry-pick": t("Continue cherry-pick"), revert: t("Continue revert") }[op] : t("Continue");
const abortedAndSwitched = (op: InProgress | null | undefined, branch: string) =>
  op
    ? {
        rebase: t("Aborted the rebase and switched to {branch}", { branch }),
        merge: t("Aborted the merge and switched to {branch}", { branch }),
        "cherry-pick": t("Aborted the cherry-pick and switched to {branch}", { branch }),
        revert: t("Aborted the revert and switched to {branch}", { branch }),
      }[op]
    : t("Aborted the operation and switched to {branch}", { branch });

/** Origin and local each have commits the other lacks (e.g. rebased): origin only takes it forced. */
const isDiverged = (v: BranchView) => !!v.upstream && v.upstreamAhead > 0 && v.upstreamBehind > 0;

/**
 * Commits on a branch, in whichever checkout it has: its staged files, or `all` its changes. An empty message lets AI write it.
 * The branch is pushed after when the project auto-pushes. Rejects when the commit fails (its error is shown already).
 */
export function useCommit(pid: string) {
  const inv = [["overview", pid], ["files", pid], ["diff", pid], ["commits", pid]];
  const commit = useAction<{ sha: string; message: string; aiWritten: boolean }, { projectId: string; branch: string; message: string; all: boolean }>("workspace.commit", {
    invalidate: inv,
    // The WIP list, badge and push count follow the commit at once instead of waiting for the full overview.
    patch: (qc, v) => {
      patchWip(qc, pid, v.branch, (l) => (v.all ? [] : l.filter((f) => !f.staged)));
      patchOverview(qc, pid, v.branch, committed);
    },
    success: (r) => {
      const message = r.message.split("\n")[0];
      return r.aiWritten ? t("AI wrote: {message}", { message }) : t("Committed: {message}", { message });
    },
  });
  const push = useAction<unknown, { projectId: string; branch: string }>("workspace.push", { invalidate: inv, patch: (qc, v) => patchOverview(qc, pid, v.branch, pushed), success: (_, v) => t("Pushed {branch}", { branch: v.branch }) });
  // Saved with the project, like the merge options.
  const autoPush = useProjectPrefs(pid).commit.autoPush;
  // mutateAsync, not mutate callbacks: those are dropped if the user switches branch before the commit ends.
  return (branch: string, message: string, all: boolean) =>
    commit.mutateAsync({ projectId: pid, branch, message, all }).then(() => {
      // Not to a branch the git host protects: it takes changes through a pull request.
      if (autoPush && !queryClient.getQueryData<Overview>(["overview", pid])?.branches.find((x) => x.name === branch)?.protected) push.mutate({ projectId: pid, branch });
    });
}

/**
 * Every branch action in one place: the context menu, and the primary
 * action the split button offers for the branch's role and state.
 */
export function useBranchActions(pid: string, openDialog: (d: BranchDialog, branch: string, onto?: string) => void) {
  const nav = useNav();
  const inv = [["overview", pid], ["files", pid], ["diff", pid], ["commits", pid]];
  const sw = useAction<{ conflicts: string[] }, { projectId: string; branch: string; abort?: boolean; wip?: "stash" | "carry" }>("workspace.switch", {
    invalidate: inv,
    // The map follows the checkout at once instead of waiting for the full overview.
    patch: (qc, v) => qc.setQueryData<Overview>(["overview", pid], (o) => o && switchedOverview(o, v.branch)),
    // Uncommitted changes in the way: ask whether they come along or wait in a stash.
    onError: (e, v) => {
      if (!(e instanceof RpcError && e.code === "would_overwrite")) return false;
      openDialog("switchWip", v.branch);
      return true;
    },
  });
  const wt = useAction<{ path: string }, { projectId: string; branch: string }>("worktrees.create", { invalidate: [...inv, ["worktrees"]], success: (r) => t("Worktree at {path}", { path: r.path }) });
  // Pull, push and stash show on the row at once; counts against the parent wait for the overview.
  const pull = useAction<{ output: string; conflicts: string[] }, { projectId: string; branch: string; wip?: "stash" | "carry" }>("branches.pull", {
    invalidate: inv,
    patch: (qc, v) => patchOverview(qc, pid, v.branch, (b) => ({ ...b, upstreamBehind: 0 })),
    // Uncommitted changes in the way: ask whether they stay or wait in a stash.
    onError: (e, v) => {
      if (!(e instanceof RpcError && e.code === "would_overwrite")) return byHand(e, "branches.pull", v, pid, v.branch);
      openDialog("pullWip", v.branch);
      return true;
    },
  });
  const push = useAction<{ output: string }, { projectId: string; branch: string }>("workspace.push", { invalidate: inv, patch: (qc, v) => patchOverview(qc, pid, v.branch, pushed) });
  // The suggested reset: no dialog, the server refuses it if the branch has gained commits of its own since, and puts uncommitted changes back on top.
  const reset = useAction<{ conflicts: string[]; undo?: string | null }, { projectId: string; branch: string; safe: boolean }>("branches.reset", {
    invalidate: inv,
    patch: (qc, v) => patchOverview(qc, pid, v.branch, (b) => ({ ...b, upstreamAhead: 0, upstreamBehind: 0, upstreamRewritten: false })),
  });
  const sync = useAction<MergeResult, { projectId: string; branch: string }>("branches.sync", { invalidate: inv, onError: (e, v) => byHand(e, "branches.sync", v, pid, v.branch) });
  const stash = useAction<unknown, { projectId: string; branch: string }>("branches.stash", {
    invalidate: inv,
    patch: (qc, v) => {
      patchWip(qc, pid, v.branch, () => []);
      patchOverview(qc, pid, v.branch, (b) => ({ ...b, stashes: b.stashes + 1 }));
    },
  });
  const unstash = useAction<StashApplied, { projectId: string; branch: string; sha: string; pop: boolean }>("stashes.apply", {
    invalidate: inv,
    success: (r) => (r.conflicts.length ? undefined : t("Popped the latest stash")),
  });
  // Opening one where the user can't push forks origin first: the head then lives in their fork.
  const pr = useAction<PrSummary, { projectId: string; branch: string }>("prs.create", { invalidate: [["prs", pid]], success: (r) => (r.fork ? t("Forked origin and opened PR #{number}", { number: r.number }) : t("Opened PR #{number}", { number: r.number })) });
  // Known once the Pull requests page has asked GitHub: a fork to go through, and the pull requests already open.
  const prs = queryClient.getQueryData<{ items: PrSummary[]; fork?: PrFork | null }>(["prs", pid]);
  const viaFork = prs?.fork?.canPush === false;
  const changelog = useAction<{ message: string }, { projectId: string; branch: string }>("changelog.update", { invalidate: inv, success: (r) => r.message });
  const commit = useCommit(pid);
  // AI writes commit messages: committing everything takes one click. Else the message is written in the branch's uncommitted work.
  const aiCommit = useAiOn("commit");
  const stampChangelog = useAction<{ message: string }, { projectId: string; branch: string; version: string }>("changelog.release", { invalidate: inv, success: (r) => r.message });
  const latestChangelog = useAction<{ message: string }, { projectId: string; branch: string }>("changelog.latest", { invalidate: inv, success: (r) => r.message });
  const ov = useOverview(pid).data;
  const hasChangelog = !!ov?.hasChangelog;
  const { label } = useTagV(pid);
  // Changelog entries are written by the AI that writes release notes.
  const canChangelog = useAiOn("release") && hasChangelog;
  const aiResolves = useAiResolves(pid);
  const move = useAction("branches.setParent", { invalidate: inv });
  const follow = useAction<RenameResult, { projectId: string; branch: string; name: string }>("branches.rename", { invalidate: [...inv, ["worktrees"], ["agents"]] });
  const [menu, setMenu] = useState<{ x: number; y: number; alignRight: boolean; t: BranchTarget } | null>(null);
  // Worktrees whose agent is still at work: finishing them would pull the folder out from under it.
  const working = useAgents((l) => l.filter((a) => a.status === "running" || a.status === "paused").map((a) => a.cwd)).data;

  // Every git action running on a branch, wherever it was started (the commit box's auto push, merges and deletes in the
  // background), with what it reads as: it locks the branch's box on the map, spins its buttons and empties its menu.
  const busy = useBranchWork(pid, work());
  // A switch rewrites the main checkout: the branch it leaves waits for git too.
  const switching = usePendingBranches("workspace.switch", pid);
  const leaving = switching.length ? ov?.currentBranch : undefined;
  if (leaving && !busy.has(leaving)) busy.set(leaving, work()["workspace.switch"]);
  // Its worktree going or its checkout switching ("Continue on branch"): nothing else touches it until git is done.
  const moving = new Set([...usePendingBranches("worktrees.remove", pid), ...switching, leaving]);
  // Branches AI is rebasing: nothing else touches them, or their checkout, until it is done. Nor the branches they go onto.
  const rebasing = useRebasing(pid);
  const locks = useLocks(pid);
  const inMain = [...rebasing.keys()].find((b) => !ov?.branches.find((x) => x.name === b)?.worktree);
  const run = (m: BranchMutation, branch: string, ok: string) => m.mutate({ projectId: pid, branch }, { onSuccess: () => toast(ok, "ok") });
  /** `b` just took in new commits: offer to carry them down to the branches under it. */
  const offerChildren = (b: string) => ov && childrenOf(ov.branches, b, ov.defaultBranch).length > 0 && openDialog("children", b);
  // Git refuses to switch in the middle of a rebase, merge…: ask to abort it first. One AI is carrying through is left alone.
  const switchOrAsk = (b: string, ok: string) =>
    inMain ? toast(t("AI is rebasing {branch} in this checkout: wait for it to finish, or abort it", { branch: inMain }), "error") : ov?.inProgress ? openDialog("abortSwitch", b) : run(sw, b, ok);
  const abortAndSwitch = (b: string) => sw.mutate({ projectId: pid, branch: b, abort: true }, { onSuccess: () => toast(abortedAndSwitched(ov?.inProgress, b), "ok") });
  /** Switches with the uncommitted changes git refused to switch with: carried along, or left in a stash. */
  const switchWith = (b: string, wip: "stash" | "carry") =>
    sw.mutate(
      { projectId: pid, branch: b, wip },
      {
        onSuccess: (r) =>
          r.conflicts.length
            ? clashToast(pid, b, tn(r.conflicts.length, "Switched to {branch} with {n} conflict: resolve them in the WIP files. The stash is kept.", "Switched to {branch} with {n} conflicts: resolve them in the WIP files. The stash is kept.", { branch: b }))
            : toast(wip === "carry" ? t("Switched to {branch}, your changes came along", { branch: b }) : t("Stashed your changes, switched to {branch}", { branch: b }), "ok"),
      },
    );
  /** Pulls with the uncommitted changes git refused to pull with: kept on the pulled branch, or left in a stash. */
  const pullWith = (b: string, wip: "stash" | "carry") =>
    pull.mutate(
      { projectId: pid, branch: b, wip },
      {
        onSuccess: (r) => {
          if (r.conflicts.length) clashToast(pid, b, tn(r.conflicts.length, "Pulled {branch} with {n} conflict: resolve them in the WIP files. The stash is kept.", "Pulled {branch} with {n} conflicts: resolve them in the WIP files. The stash is kept.", { branch: b }));
          else toast(wip === "carry" ? t("Pulled {branch}, your changes are back on top", { branch: b }) : t("Stashed your changes, pulled {branch}", { branch: b }), "ok");
          // Git only stops a pull that brings commits: the branch moved.
          offerChildren(b);
        },
      },
    );
  /** Deletes the worktree (refused with uncommitted changes there), then checks its branch out here. In the background: its row goes at once. */
  const continueOn = (branch: string, path: string) => {
    // Mid rebase, merge… here: the worktree still goes, then the abort dialog asks.
    const ask = !!ov?.inProgress;
    void runTask({
      label: t("Deleting the worktree of {branch}…", { branch }),
      hide: [wtKey(path)],
      invalidate: [...inv, ["worktrees"], ["agents"]],
      run: async (say) => {
        // `branch` only marks the row busy; the worktree is found by its path.
        await call("worktrees.remove", { projectId: pid, branch, path });
        await droppedWorktree(queryClient, pid, branch, path);
        if (ask) return false;
        say(t("Switching to {branch}…", { branch }));
        await call("workspace.switch", { projectId: pid, branch }).catch((e: Error) => {
          throw new Error(t("Worktree deleted, but switching to {branch} failed: {error}", { branch, error: e.message }));
        });
        await settle(queryClient, [["overview", pid]], () => queryClient.setQueryData<Overview>(["overview", pid], (o) => o && switchedOverview(o, branch)));
        return true;
      },
      done: (switched) => (switched ? t("Worktree deleted, continuing on {branch}", { branch }) : t("Deleted the worktree of {branch}", { branch })),
    }).then((switched) => switched === false && openDialog("abortSwitch", branch));
  };

  // The branch checked out here: any other branch can be the one it gets rebased onto, unless AI is rebasing it already.
  const cur = (!inMain && ov?.currentBranch) || undefined;
  // By name: every tile of the map builds its actions, and a scan of thousands of branches each time made a redraw seconds long.
  const byName = useMemo(() => new Map((ov?.branches ?? []).map((y) => [y.name, y])), [ov?.branches]);
  /** A release branch reads as its version. */
  const labelOf = (name: string) => {
    const x = byName.get(name);
    return x?.role === "release" && x.release ? label(x.release) : name;
  };

  const all = (bt: BranchTarget) => {
    const v = bt.view;
    const b = v.name;
    const parent = bt.baseLabel;
    const originOnly = v.remote && !v.local;
    const diverged = isDiverged(v);
    const openPr = openPrOf(prs?.items, b);
    // A worktree's branch merges as its session ends: uncommitted changes count (committed or discarded first), then the worktree goes.
    const agentBusy = !!v.worktree && !!working?.includes(v.worktree);
    const toMerge = v.ahead || (v.worktree ? v.wip : 0);
    // Protected on the git host (branch protection, a ruleset): changes reach it through a pull request, never pushed or merged in from here.
    const locked = (x: string) => t("{branch} is protected on the git host: changes reach it through a pull request", { branch: labelOf(x) });
    const baseLocked = !!bt.base && !!byName.get(bt.base)?.protected;
    return {
      switch: {
        id: "switch",
        label: originOnly ? t("Check out from origin") : t("Switch to branch"),
        short: originOnly ? t("Check out") : t("Switch"),
        tip: originOnly ? t("Only on origin: create a local {branch} that tracks it and switch to it", { branch: b }) : t("Check out {branch}", { branch: b }),
        icon: "swap",
        run: () => switchOrAsk(b, t("Switched to {branch}", { branch: b })),
      },
      continue: {
        id: "continue",
        label: t("Continue on branch & delete worktree"),
        short: t("Continue"),
        tip: t("Delete the worktree of {branch} and check {branch} out here. Uncommitted changes there get committed or discarded first", { branch: b }),
        icon: "swap",
        warn: true,
        run: () => openDialog("continue", b),
      },
      worktree: { id: "worktree", label: t("Open in worktree"), tip: t("Open {branch} in its own worktree", { branch: b }), icon: "layers", run: () => wt.mutate({ projectId: pid, branch: b }) },
      pull: {
        id: "pull",
        label: v.upstream ? tx("Pull from {upstream}", { upstream: <span className="mono">{v.upstream}</span> }) : t("Pull"),
        short: v.upstreamBehind ? tn(v.upstreamBehind, "Pull {n}", "Pull {n}") : t("Pull"),
        tip: !v.upstream ? t("No upstream to pull from") : v.upstreamBehind ? tn(v.upstreamBehind, "Pull {n} commit from {upstream}", "Pull {n} commits from {upstream}", { upstream: v.upstream }) : t("Pull from {upstream}", { upstream: v.upstream }),
        icon: "refresh",
        hint: v.upstreamBehind ? `↓${v.upstreamBehind}` : undefined,
        disabled: !v.upstream,
        run: () =>
          pull.mutate(
            { projectId: pid, branch: b },
            {
              onSuccess: () => {
                toast(t("Pulled {branch}", { branch: b }), "ok");
                if (v.upstreamBehind) offerChildren(b);
              },
            },
          ),
      },
      reset: {
        id: "reset",
        label: tx("Reset to {upstream}…", { upstream: <span className="mono">{v.upstream}</span> }),
        tip: t("Move {branch} to where {upstream} is, dropping what differs locally", { branch: b, upstream: v.upstream ?? "" }),
        icon: "undo",
        danger: true,
        run: () => openDialog("reset", b),
      },
      push: {
        id: "push",
        label: v.upstream ? t("Push") : t("Publish to origin"),
        short: !v.upstream ? t("Publish") : v.upstreamAhead ? tn(v.upstreamAhead, "Push {n}", "Push {n}") : t("Push"),
        tip: v.protected ? locked(b) : !v.upstream ? t("Publish {branch} to origin", { branch: b }) : v.upstreamAhead ? tn(v.upstreamAhead, "Push {n} commit to {upstream}", "Push {n} commits to {upstream}", { upstream: v.upstream }) : t("Push to {upstream}", { upstream: v.upstream }),
        icon: "push",
        hint: v.protected ? t("protected") : v.upstreamAhead ? `↑${v.upstreamAhead}` : undefined,
        disabled: v.protected,
        why: locked(b),
        run: () => run(push, b, v.upstream ? t("Pushed {branch}", { branch: b }) : t("Published {branch}", { branch: b })),
      },
      forcePush: {
        id: "forcePush",
        label: tx("Force push to {upstream}", { upstream: <span className="mono">{v.upstream}</span> }),
        short: t("Force push"),
        tip: v.rewritten
          ? t("{branch} was rewritten (rebased, reset): replace {upstream} with {branch}. Refused if origin has commits that were never on {branch}", { branch: b, upstream: v.upstream ?? "" })
          : t("Replace {upstream} with {branch}. Refused if origin has commits that were never on {branch}", { branch: b, upstream: v.upstream ?? "" }),
        icon: "push",
        hint: diverged ? `↑${v.upstreamAhead} ↓${v.upstreamBehind}` : undefined,
        danger: true,
        run: () => openDialog("forcePush", b),
      },
      commit: {
        id: "commit",
        label: t("Stage & commit all"),
        tip: !v.checkedOut
          ? t("Check out {branch} to commit its changes", { branch: b })
          : v.inProgress
            ? finishFirst(v.inProgress)
            : !v.wip
              ? t("No uncommitted changes")
              : aiCommit
                ? tn(v.wip, "Stage the {n} uncommitted file on {branch} and commit them. AI writes the message", "Stage the {n} uncommitted files on {branch} and commit them. AI writes the message", { branch: b })
                : tn(v.wip, "Stage the {n} uncommitted file on {branch} and commit them, with a message you write", "Stage the {n} uncommitted files on {branch} and commit them, with a message you write", { branch: b }),
        icon: aiCommit ? "sparkle" : "commit",
        hint: !v.checkedOut ? t("check out first") : v.inProgress ? inProgressHint(v.inProgress) : v.wip ? tn(v.wip, "{n} file", "{n} files") : t("nothing to commit"),
        disabled: !v.checkedOut || !v.wip || !!v.inProgress || locks.has(b),
        run: () => (aiCommit ? void commit(b, "", true).catch(() => {}) : openDialog("commit", b)),
      },
      stash: {
        id: "stash",
        label: t("Stash changes"),
        tip: !v.checkedOut
          ? t("Check out {branch} to stash its changes", { branch: b })
          : v.wip
            ? tn(v.wip, "Set aside {n} uncommitted file on {branch}", "Set aside {n} uncommitted files on {branch}", { branch: b })
            : t("No uncommitted changes"),
        icon: "stash",
        hint: v.checkedOut ? (v.wip ? tn(v.wip, "{n} file", "{n} files") : t("nothing to stash")) : t("check out first"),
        disabled: !v.checkedOut || !v.wip,
        run: () => run(stash, b, t("Stashed changes on {branch}", { branch: b })),
      },
      unstash: {
        id: "unstash",
        label: t("Pop latest stash"),
        tip: bt.latestStash ? t("Put back “{message}” and drop the stash", { message: bt.latestStash.message }) : t("No stash made on {branch}", { branch: b }),
        icon: "unstash",
        hint: bt.latestStash?.message,
        disabled: !bt.latestStash,
        run: () =>
          bt.latestStash &&
          unstash.mutate(
            { projectId: pid, branch: b, sha: bt.latestStash.sha, pop: true },
            {
              onSuccess: (r) =>
                r.conflicts.length > 0 && clashToast(pid, b, tn(r.conflicts.length, "Popped with {n} conflict: resolve them in the WIP files. The stash is kept.", "Popped with {n} conflicts: resolve them in the WIP files. The stash is kept.")),
            },
          ),
      },
      rebase: {
        id: "rebase",
        label: tx("Rebase onto {parent}", { parent: <span className="mono">{parent}</span> }),
        short: t("Rebase"),
        tip: !v.checkedOut
          ? t("Check out {branch} to rebase it", { branch: b })
          : v.behind
            ? tn(v.behind, "Replay {branch} on top of {parent} ({n} commit behind)", "Replay {branch} on top of {parent} ({n} commits behind)", { branch: b, parent })
            : t("Rebase onto {parent}", { parent }),
        icon: "branch",
        hint: v.checkedOut ? (v.behind ? tn(v.behind, "{n} behind", "{n} behind") : undefined) : t("check out first"),
        disabled: !v.checkedOut || !bt.base,
        run: () => void startRebase(pid, b),
      },
      rebaseActive: {
        id: "rebaseActive",
        label: tx("Rebase {branch} onto {onto}…", { branch: <span className="mono">{cur && labelOf(cur)}</span>, onto: <span className="mono">{labelOf(b)}</span> }),
        tip: ov?.inProgress ? finishFirst(ov.inProgress) : t("Replay the commits of {branch} on top of {onto}. Its target stays as it is", { branch: cur ?? "", onto: labelOf(b) }),
        icon: "branch",
        hint: ov?.inProgress ? inProgressHint(ov.inProgress) : undefined,
        disabled: !!ov?.inProgress,
        run: () => cur && openDialog("rebaseOnto", cur, b),
      },
      // The other way: this branch onto the checked-out one, in its own checkout or a throwaway one.
      rebaseOntoActive: {
        id: "rebaseOntoActive",
        label: tx("Rebase {branch} onto {onto}…", { branch: <span className="mono">{labelOf(b)}</span>, onto: <span className="mono">{cur && labelOf(cur)}</span> }),
        tip: v.inProgress
          ? finishFirstOn(v.inProgress, b)
          : agentBusy
            ? t("Wait until the agent working on {branch} finishes", { branch: b })
            : t("Replay the commits of {branch} on top of {onto}. Its target stays as it is", { branch: labelOf(b), onto: cur ?? "" }),
        icon: "branch",
        hint: v.inProgress ? inProgressHint(v.inProgress) : agentBusy ? t("agent working") : undefined,
        disabled: !!v.inProgress || agentBusy,
        run: () => cur && openDialog("rebaseOnto", b, cur),
      },
      rebasePick: {
        id: "rebasePick",
        label: t("Rebase onto a specific branch…"),
        tip: ov?.inProgress ? finishFirst(ov.inProgress) : t("Pick a branch to replay the commits of {branch} on top of. Its target stays as it is", { branch: b }),
        icon: "branch",
        hint: ov?.inProgress ? inProgressHint(ov.inProgress) : undefined,
        disabled: !!ov?.inProgress,
        run: () => openDialog("rebaseOnto", b),
      },
      // Releases and trunks catch up the way work branches do: rebased onto the parent, asked first, then force pushed.
      update: {
        id: "update",
        label: tx("Rebase onto {parent}…", { parent: <span className="mono">{parent}</span> }),
        short: t("Update"),
        tip: v.protected
          ? locked(b)
          : !v.behind
            ? t("{branch} already has everything in {parent}", { branch: b, parent })
            : !aiResolves.ai
              ? v.upstream
                ? tn(v.behind, "Rebase {branch} onto the {n} new commit of {parent}, then force push it", "Rebase {branch} onto the {n} new commits of {parent}, then force push it", { branch: b, parent })
                : tn(v.behind, "Rebase {branch} onto the {n} new commit of {parent}", "Rebase {branch} onto the {n} new commits of {parent}", { branch: b, parent })
              : v.upstream
                ? tn(v.behind, "Rebase {branch} onto the {n} new commit of {parent}, AI resolving the conflicts, then force push it", "Rebase {branch} onto the {n} new commits of {parent}, AI resolving the conflicts, then force push it", { branch: b, parent })
                : tn(v.behind, "Rebase {branch} onto the {n} new commit of {parent}, AI resolving the conflicts", "Rebase {branch} onto the {n} new commits of {parent}, AI resolving the conflicts", { branch: b, parent }),
        icon: "refresh",
        hint: v.protected ? t("protected") : v.behind ? `↓${v.behind}` : undefined,
        disabled: !bt.base || !v.behind || v.protected,
        why: v.protected ? locked(b) : undefined,
        run: () => openDialog("rebaseOnto", b, bt.base),
      },
      sync: {
        id: "sync",
        label: tx("Merge {parent} into this", { parent: <span className="mono">{parent}</span> }),
        short: t("Update"),
        tip: v.protected ? locked(b) : v.behind ? tn(v.behind, "Merge the {n} new commit from {parent} into {branch}", "Merge the {n} new commits from {parent} into {branch}", { parent, branch: b }) : t("{branch} already has everything in {parent}", { branch: b, parent }),
        icon: "refresh",
        hint: v.protected ? t("protected") : v.behind ? `↓${v.behind}` : undefined,
        disabled: !bt.base || !v.behind || v.protected,
        why: v.protected ? locked(b) : undefined,
        run: () =>
          sync.mutate(
            { projectId: pid, branch: b },
            {
              onSuccess: (r) => {
                toast(t("{branch} is up to date with {parent}", { branch: b, parent }), "ok");
                if (!r.alreadyMerged) offerChildren(b);
              },
            },
          ),
      },
      merge: {
        id: "merge",
        label: v.worktree ? tx("Finish and merge into {parent}…", { parent: <span className="mono">{parent}</span> }) : tx("Merge into {parent}…", { parent: <span className="mono">{parent}</span> }),
        short: v.worktree ? t("Finish and merge") : t("Merge"),
        tip: baseLocked
          ? locked(bt.base)
          : agentBusy
          ? t("The agent is still working in the worktree of {branch}", { branch: b })
          : !toMerge
            ? t("Nothing to merge into {parent}", { parent })
            : v.worktree
              ? t("Merge {branch} into {parent}, then delete its worktree. Uncommitted changes get committed or discarded first", { branch: b, parent })
              : tn(v.ahead, "Merge {n} commit into {parent}", "Merge {n} commits into {parent}", { parent }),
        icon: "merged",
        hint: baseLocked ? t("protected") : agentBusy ? t("agent working") : !toMerge ? t("nothing to merge") : v.ahead ? tn(v.ahead, "{n} commit", "{n} commits") : tn(v.wip, "{n} file", "{n} files"),
        disabled: !bt.base || !toMerge || agentBusy || baseLocked,
        why: baseLocked ? locked(bt.base) : undefined,
        run: () => openDialog("merge", b),
      },
      conflicts: {
        id: "conflicts",
        label: t("Resolve with AI"),
        short: t("Resolve"),
        tip: t("AI resolves the conflicts with {parent} and carries the rebase through every commit", { parent }),
        icon: "sparkle",
        run: () => void startRebase(pid, b, { resume: true }),
      },
      resolve: {
        id: "resolve",
        label: t("Resolve by hand"),
        short: t("Resolve"),
        tip: t("Show the files of {branch} in conflict and choose what stays", { branch: b }),
        icon: "edit",
        run: () => openDialog("resolve", b),
      },
      carryOn: {
        id: "carryOn",
        label: carryOnLabel(v.inProgress),
        short: v.inProgress === "merge" ? t("Finish merge") : t("Continue"),
        tip: t("No conflict is left on {branch}", { branch: b }),
        icon: "play",
        run: () => v.inProgress && void carryOn(pid, b, v.inProgress),
      },
      progress: {
        id: "progress",
        label: t("Show rebase progress"),
        short: t("Progress"),
        tip: locks.get(b) && t("Rebase & conflict resolving is running: AI is rebasing {branch}. Show how far it is", { branch: locks.get(b)?.branch ?? "" }),
        icon: "sparkle",
        run: () => {
          const r = locks.get(b);
          if (r) showRun(r.projectId, r.branch);
        },
      },
      abort: { id: "abort", label: abortLabel(v.inProgress), icon: "undo", danger: true, run: () => openDialog("abort", b) },
      pr: {
        id: "pr",
        label: openPr
          ? t("Show pull request #{number}", { number: openPr.number })
          : viaFork
            ? tx("Fork and open pull request into {parent}", { parent: <span className="mono">{parent}</span> })
            : tx("Open pull request into {parent}", { parent: <span className="mono">{parent}</span> }),
        icon: "pr",
        hint: !openPr && diverged ? t("force push first") : undefined,
        // Origin has a different history: the PR would show it, and pushing first is refused.
        disabled: !openPr && (!bt.base || diverged),
        // A new one shows opening on the Pull requests page, which picks it once open.
        run: () => {
          if (!openPr) pr.mutate({ projectId: pid, branch: b });
          nav.go({ name: "prs", number: openPr?.number });
        },
      },
      // An open release takes new work as a feature or fix in it; any other branch just starts one off itself.
      create: {
        id: "create",
        label: t("Create a branch from here"),
        tip: t("Create a branch from here"),
        icon: "plus",
        run: () => nav.openNewItem(v.role === "release" && v.release ? { release: v.release } : { from: b }),
      },
      changelog: {
        id: "changelog",
        label: t("Update changelog"),
        tip:
          bt.base && v.ahead
            ? t("AI adds what {branch} changes over {parent} to the Unreleased section of CHANGELOG.md, committed on {branch}", { branch: b, parent })
            : t("AI adds what {branch} changes since its latest tag to the Unreleased section of CHANGELOG.md, committed on {branch}", { branch: b }),
        icon: "sparkle",
        run: () => changelog.mutate({ projectId: pid, branch: b }),
      },
      stampChangelog: {
        id: "stampChangelog",
        label: t("Move unreleased changelog into {version}", { version: v.release ? label(v.release) : "" }),
        tip: t("Rename the Unreleased section of CHANGELOG.md to {version}, dated today, committed on {branch}. When {version} already has entries, AI merges both, highlights first", { version: v.release ?? "", branch: b }),
        icon: "tag",
        run: () => v.release && stampChangelog.mutate({ projectId: pid, branch: b, version: v.release }),
      },
      latestChangelog: {
        id: "latestChangelog",
        label: t("Add unreleased changelog to {version}", { version: ov?.changelogVersion ? label(ov.changelogVersion) : "" }),
        tip: t("Merge the Unreleased section of CHANGELOG.md into {version}, committed on {branch}. AI combines it with the entries already there, highlights first", { version: ov?.changelogVersion ?? "", branch: b }),
        icon: "tag",
        run: () => latestChangelog.mutate({ projectId: pid, branch: b }),
      },
      publish: {
        id: "publish",
        label: `${publishName(hasChangelog)}…`,
        tip: v.inProgress
          ? finishFirst(v.inProgress)
          : busy.has(b)
            ? t("Wait for what is running on {branch} to finish", { branch: b })
            : hasChangelog
            ? t("Turn the Unreleased section of CHANGELOG.md into a version dated today, tag the tip of {branch} with it, and push {branch} and the tag to origin", { branch: b })
            : t("Tag the tip of {branch} with a version and push {branch} and the tag to origin", { branch: b }),
        icon: "ship",
        hint: v.inProgress ? inProgressHint(v.inProgress) : undefined,
        // A publish still running on it (its dialog closed): a second one would race it.
        disabled: !!v.inProgress || busy.has(b),
        run: () => openDialog("publish", b),
      },
      copy: { id: "copy", label: t("Copy branch name"), icon: "edit", run: () => copyToClipboard(b) },
      // `worktree` is the folder path; its last segment is the workspace name.
      copyWorkspace: { id: "copyWorkspace", label: t("Copy workspace name"), icon: "copy", run: () => v.worktree && copyToClipboard(v.worktree.split(/[\\/]/).pop() ?? v.worktree) },
      rename: {
        id: "rename",
        label: v.role === "release" ? t("Rename release…") : t("Rename branch…"),
        tip:
          v.role === "release"
            ? t("Give {version} another version, its branch and planned work along", { version: v.release ?? "" })
            : v.remote
              ? t("Rename {branch}, on origin too for everyone", { branch: b })
              : t("Rename {branch}", { branch: b }),
        icon: "edit",
        run: () => openDialog("rename", b),
      },
      follow: {
        id: "follow",
        label: tx("Follow rename to {name}", { name: <span className="mono">{v.renamedTo}</span> }),
        short: t("Follow rename"),
        tip: t("{upstream} is gone and origin/{name} is at the same commit: rename {branch} to {name} and track it", { upstream: v.upstream ?? "", name: v.renamedTo ?? "", branch: b }),
        icon: "swap",
        warn: true,
        run: () => v.renamedTo && follow.mutate({ projectId: pid, branch: b, name: v.renamedTo }, {
              onSuccess: (r) => {
                if (nav.selectedBranch === b) nav.selectBranch(v.renamedTo!);
                toast(t("Renamed {branch} to {name}", { branch: b, name: v.renamedTo ?? "" }), "ok");
                if (r.changelogError) toast(t("Renamed, but committing CHANGELOG.md failed: {error}", { error: r.changelogError }), "error");
              },
            }),
      },
      // The key can come from the branch name alone: the Tickets screen offers to create a ticket when no tracker has it.
      ticket: { id: "ticket", label: t("Show or create ticket"), hint: <span className="mono">{v.ticket}</span>, tip: t("Open {ticket}, or create a ticket for {branch} if no tracker has it", { ticket: v.ticket ?? "", branch: b }), icon: "ticket", run: () => v.ticket && nav.go({ name: "tickets", key: v.ticket }) },
      newTicket: { id: "newTicket", label: t("Create ticket from branch…"), tip: t("AI writes a ticket from the work on {branch}, and {branch} gets it", { branch: b }), icon: "ticket", run: () => openNewTicket({ projectId: pid, branch: b }) },
      delete: {
        id: "delete",
        label: v.exists ? t("Delete branch…") : t("Forget branch…"),
        short: v.exists ? t("Delete") : t("Forget"),
        tip: !v.exists
          ? t("{branch} no longer exists: remove it from the list", { branch: b })
          : originOnly
            ? t("Delete {branch} on origin", { branch: b })
            : v.merged && !v.likelyMerged
              ? t("{branch} is merged into {parent}: delete the local branch", { branch: b, parent })
              : t("Delete {branch}", { branch: b }),
        icon: "trash",
        danger: true,
        run: () => openDialog("delete", b),
      },
    } satisfies Record<string, Action>;
  };

  const items = (bt: BranchTarget): MenuItem[] => {
    const a = all(bt);
    const v = bt.view;
    if (!v.exists) return [a.delete];
    // Nothing that would touch it until AI is done rebasing it, or rebasing a branch onto it; the run's window offers the abort.
    if (locks.has(v.name)) return [a.progress, "sep", a.copy];
    if (moving.has(v.name) || busy.has(v.name)) return [a.copy];
    const list: MenuItem[] = bt.extra?.length ? [...bt.extra, "sep"] : [];
    // AI carries a rebase through; the other operations, and uncommitted changes put back, are resolved by hand.
    if (v.conflict && v.inProgress === "rebase" && aiResolves.ai) list.push(a.conflicts);
    if (v.conflict) list.push(a.resolve);
    else if (v.inProgress) list.push(a.carryOn);
    if (v.inProgress) list.push(a.abort);
    if (v.conflict || v.inProgress) list.push("sep");
    if (v.renamedTo) list.push(a.follow, "sep");
    if (!v.checkedOut) list.push(a.switch, a.worktree);
    else if (v.worktree) list.push(a.continue);
    list.push(a.create, "sep");
    if (v.local) {
      list.push(a.pull);
      // Out of step with origin: offer to throw away the local side.
      if (v.upstream && (v.upstreamAhead || v.upstreamBehind)) list.push(a.reset);
      // Rewritten (rebased, reset): origin refuses a plain push.
      if (!v.rewritten || v.protected) list.push(a.push);
      // Work branches can replace origin's copy; shared ones only once rewritten here.
      if (!v.protected && v.upstream && (v.rewritten || (v.role === "branch" && v.upstreamAhead))) list.push(a.forcePush);
      if (v.checkedOut) list.push(a.commit, a.stash);
      if (v.checkedOut && bt.latestStash) list.push(a.unstash);
      if (bt.base) {
        list.push("sep");
        // Releases and trunks rebase through the dialog (Update) or merge; work branches rebase in their checkout; worktrees merge.
        if (v.role === "branch" && !v.worktree) list.push(a.rebase);
        if (v.role !== "branch") list.push(a.update);
        list.push(a.sync);
        list.push(a.merge);
      }
    }
    // Rebase the checked-out branch onto this one, or this one onto it; on the checked-out branch itself, onto one picked.
    if (cur) {
      // Joins the rebase group; otherwise starts its own.
      if (v.local && !bt.base) list.push("sep");
      if (v.name === cur) list.push(a.rebasePick);
      else {
        list.push(a.rebaseActive);
        // Only a local branch has commits here to replay.
        if (v.local) list.push(a.rebaseOntoActive);
      }
    }
    if (v.local && hasChangelog && v.role === "release" && v.release) list.push(a.stampChangelog);
    if (v.local && hasChangelog && v.name === ov?.defaultBranch && ov.changelogVersion) list.push(a.latestChangelog);
    if (bt.moveTo?.length || bt.pickTarget) {
      list.push("sep");
      for (const m of bt.moveTo ?? []) {
        list.push({ id: `move-${m.branch}`, label: tx("Target {branch}", { branch: <span className="mono">{m.label}</span> }), icon: "merged", run: () => move.mutate({ projectId: pid, branch: v.name, parent: m.branch }, { onSuccess: () => offersRebase(v) && openDialog("rebase", v.name, m.branch) }) });
      }
      if (bt.pickTarget) list.push({ id: "move-any", label: t("Target a specific branch…"), icon: "merged", run: () => openDialog("target", v.name) });
    }
    list.push("sep");
    if (v.ticket) list.push(a.ticket);
    else if (v.role === "branch" && v.local) list.push(a.newTicket);
    // A worktree's branch ends by merging or deleting it, not through a PR.
    if (bt.base && !v.worktree) list.push(a.pr);
    if (bt.showStashes) list.push({ id: "stashes", label: t("Show stashes"), icon: "stash", hint: v.stashes ? String(v.stashes) : undefined, run: bt.showStashes });
    if (v.local && canChangelog) list.push(a.changelog);
    // The only way to tag a branch, a worktree's too: it is tagged where it stands.
    // Open on a protected branch too: an admin the git host lets through publishes from main.
    if (v.local) list.push(a.publish);
    list.push(a.copy);
    if (v.worktree) list.push(a.copyWorkspace);
    // Shipped releases keep their branch's name.
    if (!bt.isDefault && !v.shipped) list.push(a.rename);
    // Any branch but the default one, unless the git host protects it.
    if (!bt.isDefault && !v.protected) list.push("sep", a.delete);
    return list;
  };

  /** What the user most likely wants next for this branch. */
  const primary = (bt: BranchTarget): Action => {
    const a = all(bt);
    const v = bt.view;
    if (!v.exists) return a.delete;
    if (locks.has(v.name)) return a.progress;
    // AI only when the project leaves conflicts to it.
    if (v.conflict) return v.inProgress === "rebase" && aiResolves.auto ? a.conflicts : a.resolve;
    if (v.inProgress) return a.carryOn;
    // A rebased work branch: pulling would bring the old commits back, so suggest replacing origin's copy.
    const forcePush = v.role === "branch" && !v.protected && v.rewritten;
    // Origin moved on and the branch has no commits of its own: take origin's copy as is, uncommitted changes put back on top.
    const takeOrigin = v.local && !v.renamedTo && !forcePush && v.upstreamBehind > 0 && (!v.upstreamAhead || v.upstreamRewritten) && !v.inProgress && !v.running;
    // Uncommitted work comes first: committed before anything moves the branch. Not while an agent still works there.
    if (v.wip > 0 && v.checkedOut && !v.inProgress && !v.running && !takeOrigin) return a.commit;
    if (!v.local) return a.switch;
    if (v.renamedTo) return a.follow;
    if (forcePush) return a.forcePush;
    if (takeOrigin)
      return {
        ...a.reset,
        label: tx("Reset to {upstream}", { upstream: <span className="mono">{v.upstream}</span> }),
        short: t("Reset to origin"),
        tip: v.wip
          ? t("Reset {branch} to {upstream}: it has nothing of its own to lose. Your uncommitted changes are set aside and put back on top", { branch: v.name, upstream: v.upstream ?? "" })
          : t("Reset {branch} to {upstream}: it has nothing of its own to lose", { branch: v.name, upstream: v.upstream ?? "" }),
        danger: false,
        run: () =>
          reset.mutate(
            { projectId: pid, branch: v.name, safe: true },
            {
              onSuccess: (r) =>
                r.conflicts.length
                  ? clashToast(pid, v.name, tn(r.conflicts.length, "Reset {branch} to {upstream} with {n} conflict: resolve them in the WIP files. The stash is kept.", "Reset {branch} to {upstream} with {n} conflicts: resolve them in the WIP files. The stash is kept.", { branch: v.name, upstream: v.upstream ?? "" }))
                  : toast(v.wip ? t("Reset {branch} to {upstream}, your changes are back on top", { branch: v.name, upstream: v.upstream ?? "" }) : t("Reset {branch} to {upstream}", { branch: v.name, upstream: v.upstream ?? "" }), "ok", undefined, { action: undoAction(pid, r.undo) }),
            },
          ),
      };
    if (v.upstreamBehind > 0) return a.pull;
    const needsPush = v.upstreamAhead > 0 || (!v.upstream && v.ahead > 0);
    // Into a protected base, work goes through a pull request.
    const merge = byName.get(bt.base)?.protected ? a.pr : a.merge;
    if (v.role !== "branch") {
      // Releases and trunks catch up with the base by a rebase, no checkout needed; a protected one through a pull request.
      if (v.behind > 0 && bt.base && !v.protected) return a.update;
      if (needsPush) return a.push;
      // Nothing to pull or push: like work branches, suggest merging what is ahead into the base.
      if (bt.base && v.ahead > 0) return merge;
      if (!v.checkedOut) return a.switch;
      return v.upstream ? a.pull : a.push;
    }
    if (v.merged && !v.likelyMerged && !v.checkedOut && !v.protected) return a.delete;
    if (!v.checkedOut) return a.switch;
    if (v.worktree) return a.continue;
    if (needsPush) return a.push;
    if (v.behind > 0) return a.rebase;
    if (v.ahead > 0) return merge;
    return v.upstream ? a.pull : a.push;
  };

  const openMenu = (t: BranchTarget, e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    // Keyboard-opened context menus report (0, 0): anchor to the element instead.
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const fromKey = e.type === "contextmenu" && e.clientX === 0 && e.clientY === 0;
    if (e.type !== "contextmenu") setMenu({ x: r.right, y: r.bottom + 2, alignRight: true, t });
    else setMenu({ x: fromKey ? r.left : e.clientX, y: fromKey ? r.bottom + 2 : e.clientY, alignRight: false, t });
  };

  const switchTo = (b: string) => switchOrAsk(b, t("Switched to {branch}", { branch: b }));

  /** Start a new branch off this one; gone branches have nothing to start from. */
  const create = (t: BranchTarget): Action | undefined => (t.view.exists ? all(t).create : undefined);

  const menuEl = menu && <ContextMenu x={menu.x} y={menu.y} alignRight={menu.alignRight} label={t("Actions for {branch}", { branch: menu.t.view.name })} items={items(menu.t)} onClose={() => setMenu(null)} />;

  /** One action of the menu, for a button of its own. */
  const action = (t: BranchTarget, id: "stash" | "pr" | "merge"): Action => all(t)[id];

  /** Ask before replaying `b` on top of `onto`. */
  const askRebase = (b: string, onto: string) => openDialog("rebaseOnto", b, onto);
  /** `b` dropped on `onto` on the map: ask before rebasing it there, `onto` its target from now on. */
  const askMove = (b: string, onto: string) => openDialog("dropOnto", b, onto);

  return { primary, create, action, openMenu, menuEl, busy, rebasing, locks, switchTo, continueOn, abortAndSwitch, switchWith, pullWith, askRebase, askMove };
}

export type BranchActions = ReturnType<typeof useBranchActions>;

/**
 * Icon-only actions filling the row's height: the primary action for the branch's state,
 * then a "+" to start a branch off it stacked over a "…" with every action.
 */
export function BranchSplit({ t: bt, actions }: { t: BranchTarget; actions: BranchActions }) {
  const p = actions.primary(bt);
  const add = actions.create(bt);
  // AI rebasing it: the button spins, still there to show how far it is. Rebasing a branch onto it: a lock.
  const rebasing = actions.rebasing.has(bt.view.name);
  const held = actions.locks.has(bt.view.name) && !rebasing;
  const busy = actions.busy.has(bt.view.name) && !rebasing;
  const spin = busy || rebasing;
  const tip = p.tip ?? (typeof p.label === "string" ? p.label : undefined);
  const more = t("More actions for {branch}", { branch: bt.view.name });
  // Commits waiting to go to origin: the Push button shakes now and then so they aren't forgotten.
  const v = bt.view;
  const nudge = p.id === "push" && !busy && !p.disabled && (v.upstreamAhead > 0 || (!v.upstream && v.ahead > 0));
  return (
    <span className="acts" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <button className={`act act-main${p.danger ? " btn-danger" : p.warn ? " act-warn" : ""}${nudge ? " act-nudge" : ""}`} disabled={p.disabled || busy} aria-label={tip} data-tip={tip} onClick={p.run}>
        {spin ? <span className="spinner" /> : <Icon name={held ? "lock" : (p.icon ?? "check")} size={16} />}
      </button>
      <span className="act-stack">
        {add && (
          <button className="act" aria-label={add.tip} data-tip={add.tip} onClick={add.run}>
            <Icon name="plus" size={14} />
          </button>
        )}
        <button className="act" aria-label={more} data-tip={more} aria-haspopup="menu" onClick={(e) => actions.openMenu(bt, e)}>
          <Icon name="more" size={14} />
        </button>
      </span>
    </span>
  );
}
