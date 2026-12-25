import { useMemo, useSyncExternalStore } from "react";

import { queryClient } from "../api/hooks";
import { rpc, subscribe } from "../api/transport";
import type { CleanupResult, GitnetixEvent } from "../api/types";
import { tn } from "../i18n";
import { toast } from "./toast";
import { undoAction } from "./undo";

// Branch cleanups running in the background, as "<projectId> <section>". Kept outside any screen
// so they carry on, and stay shown, while the user is on another screen or project. Each holds
// the branches the engine has not got to yet.
let running: ReadonlyMap<string, ReadonlySet<string>> = new Map();
const listeners = new Set<() => void>();
const set = (next: ReadonlyMap<string, ReadonlySet<string>>) => {
  running = next;
  listeners.forEach((l) => l());
};
let unsubscribe: (() => void) | null = null;
const onStep = (e: GitnetixEvent) => {
  if (e.type !== "cleanupStep") return;
  const next = new Map(running);
  for (const [key, left] of running) {
    if (!key.startsWith(`${e.projectId} `) || !left.has(e.branch)) continue;
    const rest = new Set(left);
    rest.delete(e.branch);
    next.set(key, rest);
  }
  set(next);
};

export interface Cleanup {
  projectId: string;
  /** Shown in the toasts, so a cleanup finishing in another project still reads right. */
  projectName: string;
  /** Tree section locked meanwhile: "merged:<parent>" or "behind". */
  section: string;
  branches: string[];
  force?: boolean;
  remote: boolean;
  /** What the deleted branches were, for the toast. */
  what: "merged branch" | "release branch" | "branch";
  onDeleted?: (branches: string[]) => void;
}

export function startCleanup({ projectId, projectName, section, branches, force, remote, what, onDeleted }: Cleanup) {
  const key = `${projectId} ${section}`;
  if (running.has(key)) return;
  unsubscribe ??= subscribe(onStep);
  set(new Map(running).set(key, new Set(branches)));
  rpc<CleanupResult>("branches.cleanup", { projectId, branches, force, remote })
    .then((r) => {
      for (const k of [["overview", projectId], ["files", projectId], ["worktrees"]]) queryClient.invalidateQueries({ queryKey: k });
      const deleted = r.deleted.length;
      const project = projectName;
      if (deleted)
        toast(
          what === "merged branch"
            ? tn(deleted, "Deleted {n} merged branch in {project}", "Deleted {n} merged branches in {project}", { project })
            : what === "release branch"
              ? tn(deleted, "Deleted {n} release branch in {project}", "Deleted {n} release branches in {project}", { project })
              : tn(deleted, "Deleted {n} branch in {project}", "Deleted {n} branches in {project}", { project }),
          "ok",
          undefined,
          { action: undoAction(projectId, r.undo) },
        );
      const kept = r.skipped.length;
      if (kept) toast(tn(kept, "Kept {n} in {project}: {reasons}", "Kept {n} in {project}: {reasons}", { project, reasons: r.skipped.map((s) => `${s.branch} (${s.reason})`).join("; ") }), "error");
      onDeleted?.(r.deleted);
    })
    .catch((e: Error) => toast(e.message, "error"))
    .finally(() => {
      const next = new Map(running);
      next.delete(key);
      set(next);
      if (!next.size) {
        unsubscribe?.();
        unsubscribe = null;
      }
    });
}

/** How many branches a cleanup running on a section of `projectId`'s branch map has left; undefined when none runs. */
const watch = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Which of `projectId`'s sections have a cleanup running. Changes only when one starts or ends, not at each branch it
 *  deletes: the map reads it, and redrawing thousands of tiles per deleted branch froze it. */
export function useCleaning(projectId: string): (section: string) => boolean {
  const now = useSyncExternalStore(watch, () =>
    [...running.keys()]
      .filter((k) => k.startsWith(`${projectId} `))
      .map((k) => k.slice(projectId.length + 1))
      .join("\n"),
  );
  return useMemo(() => {
    const sections = new Set(now.split("\n"));
    return (section: string) => sections.has(section);
  }, [now]);
}

/** Branches `section`'s cleanup has left to delete, none while none runs: only what shows the count redraws. */
export function useCleanupLeft(projectId: string, section: string): number | undefined {
  return useSyncExternalStore(watch, () => running.get(`${projectId} ${section}`)?.size);
}
