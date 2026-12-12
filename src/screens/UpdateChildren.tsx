import { useState } from "react";

import { useAiOn } from "../api/hooks";
import type { BranchView, RebaseResult } from "../api/types";
import { Modal } from "../components/ui";
import { num, t, tn } from "../i18n";
import { useStored } from "../lib/stored";
import { call, runTask } from "../lib/tasks";

/** A branch under the one that moved, `depth` levels down (1: its own child). */
export interface Child {
  view: BranchView;
  depth: number;
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Local open branches under `name`, each one before the branches under it. Merged and shipped branches, ones only
 * on origin, ones the git host protects and ones an agent is working on are left out, with the branches under them; so is the default branch, filed
 * under a less advanced trunk for the map only (main under prod).
 */
export function childrenOf(branches: BranchView[], name: string, defaultBranch: string): Child[] {
  const out: Child[] = [];
  const seen = new Set([name, defaultBranch]);
  const walk = (parent: string, depth: number) => {
    for (const b of branches) {
      if (b.parent !== parent || seen.has(b.name)) continue;
      seen.add(b.name);
      if (!b.local || !b.exists || b.merged || b.shipped || b.running || b.protected) continue;
      out.push({ view: b, depth });
      walk(b.name, depth + 1);
    }
  };
  walk(name, 1);
  return out;
}

/**
 * Rebases each picked branch onto its parent, parents first, AI resolving the conflicts. A branch that fails stays as it
 * was, and so do the branches under it. With `push`, every branch rebased goes to origin when it has an upstream, forced
 * when it was there already, and so does `root` with `pushRoot`; a `root` the git host protects stays as origin has it. Runs in the background; the toast says how it went.
 */
function updateChildren(pid: string, root: BranchView, picked: Child[], push: boolean, pushRoot: boolean, labelOf: (b: string) => string) {
  const from = labelOf(root.name);
  void runTask({
    label: tn(picked.length, "Updating {n} branch under {branch}…", "Updating {n} branches under {branch}…", { branch: from }),
    conflictsIn: pid,
    invalidate: [["overview", pid], ["files", pid], ["diff", pid], ["commits", pid], ["worktrees"]],
    run: async (say) => {
      // Not updated, the branches under them skipped.
      const failed = new Map<string, string>();
      // Updated, with something left to know: a push refused, uncommitted changes that came back with conflicts.
      const notes: string[] = [];
      let updated = 0;
      const send = async (b: BranchView, force: boolean) => {
        if (!push || !b.upstream || b.protected) return;
        say(t("Pushing {branch}…", { branch: labelOf(b.name) }));
        await call("workspace.push", { projectId: pid, branch: b.name, force }).catch((e) => notes.push(t("{branch} not pushed: {error}.", { branch: labelOf(b.name), error: why(e) })));
      };
      // A work branch with no parent of its own sits under the one its history is closest to. Once that parent is
      // rebased, its commits are new ones and the branch would land elsewhere: pin it where it is first.
      const names = new Set(picked.map((c) => c.view.name));
      for (const { view: b } of picked) {
        if (b.role === "branch" && b.parent && names.has(b.parent)) await call("branches.setParent", { projectId: pid, branch: b.name, parent: b.parent });
      }
      // Rebased itself, not pushed since: only a force push replaces origin's copy.
      if (pushRoot) await send(root, root.rewritten);
      for (const { view: b } of picked) {
        const parent = b.parent ?? "";
        if (failed.has(parent)) {
          failed.set(b.name, t("skipped, {parent} was not updated", { parent: labelOf(parent) }));
          continue;
        }
        try {
          say(t("Rebasing {branch} onto {parent}…", { branch: labelOf(b.name), parent: labelOf(parent) }));
          const r = await call<RebaseResult>("workspace.rebase", { projectId: pid, branch: b.name, resolve: true });
          if (r.conflicts.length) {
            // Stopped in its checkout: put it back as it was.
            await call("workspace.abort", { projectId: pid, branch: b.name }).catch(() => undefined);
            const files = r.conflicts.join(", ");
            throw new Error(r.errors.length ? t("conflicts in {files} AI could not resolve ({errors})", { files, errors: r.errors.join("; ") }) : t("conflicts in {files} AI could not resolve", { files }));
          }
          if (r.aborted) throw new Error(t("the rebase was stopped"));
          if (r.stashConflicts.length) notes.push(t("{branch}: your uncommitted changes came back with conflicts in {files}.", { branch: labelOf(b.name), files: r.stashConflicts.join(", ") }));
          updated++;
          // Already on origin before the rebase: only a force push replaces it.
          await send(b, !!r.forcePushTo);
        } catch (e) {
          failed.set(b.name, why(e));
        }
      }
      const problems = [...[...failed].map(([b, w]) => t("{branch}: {reason}.", { branch: labelOf(b), reason: w })), ...notes];
      // An error toast stays until clicked: what went wrong isn't missed.
      if (problems.length) throw new Error(tn(updated, "Updated {n} branch under {branch}. {problems}", "Updated {n} branches under {branch}. {problems}", { branch: from, problems: problems.join(" ") }));
      return updated;
    },
    done: (n) =>
      !n
        ? t("The branches under {branch} were already up to date", { branch: from })
        : push
          ? tn(n, "Updated {n} branch under {branch}, pushed the ones on origin", "Updated {n} branches under {branch}, pushed the ones on origin", { branch: from })
          : tn(n, "Updated {n} branch under {branch}", "Updated {n} branches under {branch}", { branch: from }),
  });
}

/** `branch` just took in new commits: asks whether the branches under it take them in too. */
export function UpdateChildrenModal({ pid, branch, branches, defaultBranch, labelOf, onClose }: { pid: string; branch: string; branches: BranchView[]; defaultBranch: string; labelOf: (b: string) => string; onClose: () => void }) {
  const [kids] = useState(() => childrenOf(branches, branch, defaultBranch));
  const [picked, setPicked] = useState(() => new Set(kids.map((c) => c.view.name)));
  const [push, setPush] = useStored(`gnx.children.push.${pid}`, true);
  const ai = useAiOn("conflict");
  const root = branches.find((b) => b.name === branch);
  const from = labelOf(branch);
  // No parent of its own (the default branch, even filed under prod on the map): it was only pulled, nothing of it to push.
  const pushRoot = !!root?.parent && branch !== defaultBranch;
  const flip = (name: string) => {
    const next = new Set(picked);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setPicked(next);
  };
  return (
    <Modal
      title={t("Update the branches under {branch}?", { branch: from })}
      sub={t("{branch} has new commits", { branch: from })}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-md" autoFocus onClick={onClose}>{t("Not now")}</button>
          <button
            className="btn btn-md btn-primary"
            disabled={!picked.size || !root}
            onClick={() => {
              if (root) updateChildren(pid, root, kids.filter((c) => picked.has(c.view.name)), push, pushRoot, labelOf);
              onClose();
            }}
          >
            {tn(picked.size, "Update {n} branch", "Update {n} branches")}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, lineHeight: 1.55 }}>
        {t("Each branch is rebased onto its parent, top down, so the new commits reach every level.")}
      </p>
      <ul className="col" style={{ margin: 0, padding: 0, listStyle: "none", gap: 4 }}>
        {kids.map(({ view: b, depth }) => (
          <li key={b.name} style={{ paddingLeft: (depth - 1) * 18 }}>
            <label className="check">
              <input type="checkbox" checked={picked.has(b.name)} onChange={() => flip(b.name)} />
              <span className="mono ellipsis">{labelOf(b.name)}</span>
              {b.checkedOut && <span className="tag">{b.worktree ? t("worktree") : t("checked out")}</span>}
              {b.wip > 0 && <span className="c-warn" title={t("Uncommitted changes the update would touch stop it")}>{t("WIP {n}", { n: num(b.wip) })}</span>}
            </label>
          </li>
        ))}
      </ul>
      <label className="check">
        <input type="checkbox" checked={push} onChange={() => setPush(!push)} />
        <span>{pushRoot && !root?.protected ? t("Push the ones on origin, {branch} included", { branch: from }) : t("Push the ones on origin")}</span>
      </label>
      {pushRoot && root?.protected && (
        <label className="check" data-tip={t("{branch} is protected on the git host: changes reach it through a pull request", { branch: from })}>
          <input type="checkbox" checked={false} disabled />
          <span className="muted">{t("Push {branch} · protected", { branch: from })}</span>
        </label>
      )}
      {push && (
        <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>
          {t("A rebased branch already on origin is force pushed, releases included: anyone with work on it rebases it too. Origin refuses it if it has commits the branch never had, or if the host protects the branch.")}
        </p>
      )}
      <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>
        {ai
          ? t("AI resolves the conflicts it runs into. A branch it can't update stays as it was, and so do the branches under it.")
          : t("No AI is set up to resolve conflicts: a branch that conflicts stays as it was, and so do the branches under it.")}
      </p>
    </Modal>
  );
}
