import { useEffect, useRef, useSyncExternalStore } from "react";

import { useAction, useProjects } from "../api/hooks";
import type { Mode } from "../screens/Workspace";
import { useNav } from "./nav";

/** What a toast, another page or the search asks a project's Workspace to show of `branch`. */
export type Ask = { branch: string } & (
  /** The files it is stopped on, to resolve by hand: `path`, else the first one. */
  | { show: "conflicts"; path?: string }
  /** `file` of its `mode` list full screen, with `path`'s history beside it, on commit `sha` if given. */
  | { show: "history"; mode: Mode; file: string; path: string; sha?: string }
  /** Itself, on the map. */
  | { show: "branch" }
  /** File `path` as it is there. */
  | { show: "file"; path: string }
);

// Kept outside any screen: the project's Workspace may not be on screen yet.
const asked = new Map<string, Ask>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
let go: ((pid: string, branch: string) => void) | undefined;
let page = () => "";
/** Where the user is: the page, the project, the branch, and whether they are typing. The same after some work: it may take them elsewhere. */
export const whereNow = () => `${page()} ${!!document.activeElement?.matches("input, textarea, [contenteditable]")}`;

/** Shows `ask` in project `pid`'s Workspace, whatever is on screen now. */
export function askWorkspace(pid: string, ask: Ask) {
  asked.set(pid, ask);
  go?.(pid, ask.branch);
  listeners.forEach((l) => l());
}

/** Opens a project, and its tab again when the user closed it. */
export function useOpenProject() {
  const nav = useNav();
  const projects = useProjects().data;
  const reopen = useAction("projects.setHidden", { invalidate: [["projects"], ["config"]] });
  return (id: string) => {
    if (projects?.some((p) => p.id === id && p.hidden)) reopen.mutate({ projectId: id, hidden: false });
    nav.setProject(id);
  };
}

/** Takes the user to the Workspace an ask is for. Mounted once, in the app shell. */
export function useAsksOpen() {
  const now = { nav: useNav(), open: useOpenProject() };
  const ref = useRef(now);
  ref.current = now;
  useEffect(() => {
    go = (pid, branch) => {
      const { nav, open } = ref.current;
      open(pid);
      nav.selectBranch(branch);
      nav.go({ name: "workspace" });
    };
    page = () => {
      const { nav } = ref.current;
      return `${nav.route.name} ${nav.projectId} ${nav.selectedBranch}`;
    };
    return () => {
      go = undefined;
      page = () => "";
    };
  }, []);
}

/** Runs `take` with what was asked of project `pid`, once its Workspace is on screen. */
export function useWorkspaceAsk(pid: string, take: (ask: Ask) => void) {
  const ask = useSyncExternalStore(subscribe, () => asked.get(pid));
  useEffect(() => {
    if (!ask || !asked.delete(pid)) return;
    take(ask);
  });
}
