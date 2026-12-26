import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { rpc } from "../api/transport";
import { t } from "../i18n";
import type { Kind } from "./kinds";
import { applyTheme, DEFAULT_THEME, resolveTheme } from "./themes";

export type Route =
  | { name: "home" }
  | { name: "workspace" }
  /** `section`: a settings page of the menu to open on (an id from settingGroups(): "git", "tools"…). */
  | { name: "menu"; section?: string }
  | { name: "notes" }
  | { name: "prs"; number?: number }
  | { name: "tickets"; key?: string }
  | { name: "analytics" }
  /** `key`: the row to select, a linked worktree's path or the id of an agent outside one. */
  | { name: "worktrees"; key?: string }
  | { name: "submodules" }
  | { name: "pair" };

/** The page tabs of a project, in their order. */
// Labels are getters: translated when a screen reads them, not when this module loads.
export const PAGES: { label: string; icon: string; route: Route }[] = [
  { get label() { return t("Workspace"); }, icon: "home", route: { name: "workspace" } },
  { get label() { return t("Pull requests"); }, icon: "pr", route: { name: "prs" } },
  { get label() { return t("Tickets"); }, icon: "ticket", route: { name: "tickets" } },
  { get label() { return t("Release notes"); }, icon: "tag", route: { name: "notes" } },
  { get label() { return t("Submodules"); }, icon: "box", route: { name: "submodules" } },
  { get label() { return t("Analytics"); }, icon: "chart", route: { name: "analytics" } },
];

/** Screens opened from a link, with no tab bar of their own: leaving them goes back to where the user came from. */
const DETOURS = new Set<Route["name"]>(["pair"]);

export interface NewItemDraft {
  release?: string;
  /** Branch to start from (and merge back into) when not in a release. */
  from?: string;
  /** Tag to start from instead ("Create a branch from here" on a shipped tag); merges into the default branch. */
  tag?: string;
  /** Commit to start at instead ("Create a branch from that commit" in a commit list); merges into `from`. `shipped`: a shipped release's commit. */
  at?: { sha: string; subject: string; shipped?: boolean };
  ticket?: string;
  description?: string;
  /** Its name, with a prefix (`feat/`) or not. */
  name?: string;
  /** A branch type, or "release" to cut a release instead. */
  kind?: Kind | "release";
}

/** A new branch dialog, open or minimized to its chip in the corner. Several can wait there at once; one at most is open. */
export interface NewItemEntry {
  id: number;
  draft: NewItemDraft;
  min: boolean;
}

interface Nav {
  route: Route;
  /** `{ name: "menu" }` opens the menu over the current screen; any other route closes it. */
  go: (r: Route) => void;
  /** Leave a detour screen (settings, AI setup…) for the page it was opened from. */
  back: () => void;
  menuOpen: boolean;
  /** The settings page the menu was opened on, if any. */
  menuSection?: string;
  /** How many times the menu was asked for: again while open (from the search), it starts over on the page asked. */
  menuAsks: number;
  closeMenu: () => void;
  projectId?: string;
  setProject: (id: string | undefined) => void;
  /** The worktrees view is on screen instead of the open project's page; `go({ name: "worktrees" })` opens it, `setProject` leaves it. */
  inWorktrees: boolean;
  theme: "dark" | "light";
  themePref: string;
  setThemePref: (t: string) => void;
  /** The new branch dialogs, oldest first. */
  newItems: NewItemEntry[];
  /** Opens one more; the open one, if any, minimizes. */
  openNewItem: (d?: NewItemDraft) => void;
  /** Minimizes dialog `id`, or (`min` false) brings it back open, minimizing the open one. */
  minimizeNewItem: (id: number, min: boolean) => void;
  closeNewItem: (id: number) => void;
  selectedBranch?: string;
  selectBranch: (b: string | undefined) => void;
  /** Drop `projectId`'s selection if it is one of these branches (deleted, merged away), for `to` if given. Reads the selection as it is now: safe from work that ends after the user moved on. */
  forgetBranches: (projectId: string, branches: string[], to?: string) => void;
}

/** Where one project was left: its page, open menu or dialog, selected branch. */
interface View {
  route: Route;
  menuOpen: boolean;
  menuSection?: string;
  menuAsks: number;
  newItems: NewItemEntry[];
  selectedBranch?: string;
  /** Page a detour screen goes back to. */
  returnTo: Route | null;
}

/** Key of the view shown while no project is open. */
const NONE = "";
/** Key of the worktrees & agents view: a tab of its own beside the projects, so opening it leaves their pages as they were. */
export const WORKTREES = "\0worktrees";
const freshView = (key: string): View => ({ route: key === WORKTREES ? { name: "worktrees" } : key ? { name: "workspace" } : { name: "home" }, menuOpen: false, menuAsks: 0, newItems: [], returnTo: null });
let lastNewItem = 0;

const Ctx = createContext<Nav | null>(null);
const ViewsCtx = createContext<{ views: Record<string, View>; base: Nav } | null>(null);

function systemTheme(): "dark" | "light" {
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function NavProvider({ children, initialProject, initialTheme }: { children: ReactNode; initialProject?: string; initialTheme?: string }) {
  const [projectId, setProjectId] = useState<string | undefined>(initialProject);
  const [views, setViews] = useState<Record<string, View>>(() => ({ [initialProject ?? NONE]: freshView(initialProject ?? NONE) }));
  const [themePref, setThemePrefState] = useState(initialTheme ?? DEFAULT_THEME);
  const [sys, setSys] = useState(systemTheme());
  // Read by work that finishes after the user moved on (e.g. a background cleanup), and by
  // calls made right after `setProject` in the same handler, which act on the new project.
  const projectRef = useRef(projectId);
  const viewsRef = useRef(views);
  const [worktrees, setWorktrees] = useState(false);
  const worktreesRef = useRef(worktrees);
  const showWorktrees = useCallback((on: boolean) => {
    worktreesRef.current = on;
    setWorktrees(on);
  }, []);
  /** Key of the view on screen: the worktrees one while open, else the open project's. */
  const shownKey = useCallback(() => (worktreesRef.current ? WORKTREES : (projectRef.current ?? NONE)), []);

  useEffect(() => {
    const m = matchMedia("(prefers-color-scheme: light)");
    const h = () => setSys(systemTheme());
    m.addEventListener("change", h);
    return () => m.removeEventListener("change", h);
  }, []);

  const shown = resolveTheme(themePref, sys);
  const theme = shown.light ? "light" : "dark";
  useEffect(() => applyTheme(shown), [shown]);

  /** Change the view of the open project (or of `key`). */
  const update = useCallback((f: (v: View) => View, key = projectRef.current ?? NONE) => {
    const next = { ...viewsRef.current, [key]: f(viewsRef.current[key] ?? freshView(key)) };
    viewsRef.current = next;
    setViews(next);
  }, []);

  const setProject = useCallback(
    (id: string | undefined) => {
      projectRef.current = id;
      setProjectId(id);
      // Back on the project's page, as it was left.
      showWorktrees(false);
      const left = viewsRef.current[id ?? NONE];
      if (!left) update((v) => v, id ?? NONE);
      // Left on the import page ("+" in the tab bar) for another project: reopen the page "+" was pressed on, not the import page.
      else if (id && left.route.name === "home") update((v) => ({ ...v, route: v.returnTo ?? { name: "workspace" }, returnTo: null }), id);
      if (id) rpc("ui.set", { lastProject: id }).catch(() => {});
    },
    [update, showWorktrees],
  );

  const go = useCallback(
    (r: Route) => {
      // Worktrees keeps its menu and detours (settings…) in its own view; any other page is the open project's.
      const wt = r.name === "worktrees" || (worktreesRef.current && (r.name === "menu" || DETOURS.has(r.name)));
      if (wt && !worktreesRef.current) update((v) => ({ ...v, menuOpen: false }));
      showWorktrees(wt);
      update((v) => {
        if (r.name === "menu") return { ...v, menuOpen: true, menuSection: r.section, menuAsks: v.menuAsks + 1 };
        return { ...v, menuOpen: false, route: r, returnTo: DETOURS.has(v.route.name) ? v.returnTo : v.route };
      }, shownKey());
    },
    [update, showWorktrees, shownKey],
  );
  const back = useCallback(() => {
    const v = viewsRef.current[shownKey()];
    go(v?.returnTo ?? (projectRef.current ? { name: "workspace" } : { name: "home" }));
  }, [go, shownKey]);
  const closeMenu = useCallback(() => update((v) => ({ ...v, menuOpen: false }), shownKey()), [update, shownKey]);
  const openNewItem = useCallback(
    (d?: NewItemDraft) => update((v) => ({ ...v, newItems: [...v.newItems.map((e) => ({ ...e, min: true })), { id: ++lastNewItem, draft: d ?? {}, min: false }] })),
    [update],
  );
  // Last in the list either way: minimized, its chip lands on top of the others, which stay where they are.
  const minimizeNewItem = useCallback(
    (id: number, min: boolean) =>
      update((v) => {
        const e = v.newItems.find((x) => x.id === id);
        const rest = v.newItems.filter((x) => x.id !== id).map((x) => (min ? x : { ...x, min: true }));
        return e ? { ...v, newItems: [...rest, { ...e, min }] } : v;
      }),
    [update],
  );
  const closeNewItem = useCallback((id: number) => update((v) => ({ ...v, newItems: v.newItems.filter((e) => e.id !== id) })), [update]);
  const selectBranch = useCallback((b: string | undefined) => update((v) => ({ ...v, selectedBranch: b })), [update]);
  const forgetBranches = useCallback(
    (id: string, branches: string[], to?: string) => update((v) => (v.selectedBranch && branches.includes(v.selectedBranch) ? { ...v, selectedBranch: to } : v), id),
    [update],
  );

  const setThemePref = useCallback((t: string) => {
    setThemePrefState(t);
    rpc("ui.set", { theme: t }).catch(() => {});
  }, []);

  const base = useMemo<Nav>(() => {
    const v = views[projectId ?? NONE] ?? freshView(projectId ?? NONE);
    const shown = worktrees ? (views[WORKTREES] ?? freshView(WORKTREES)) : v;
    return {
      route: shown.route,
      go,
      back,
      menuOpen: shown.menuOpen,
      menuSection: shown.menuSection,
      menuAsks: shown.menuAsks,
      closeMenu,
      projectId,
      setProject,
      inWorktrees: worktrees,
      theme,
      themePref,
      setThemePref,
      newItems: v.newItems,
      openNewItem,
      minimizeNewItem,
      closeNewItem,
      selectedBranch: v.selectedBranch,
      selectBranch,
      forgetBranches,
    };
  }, [views, projectId, worktrees, go, back, closeMenu, setProject, theme, themePref, setThemePref, openNewItem, minimizeNewItem, closeNewItem, selectBranch, forgetBranches]);
  const all = useMemo(() => ({ views, base }), [views, base]);
  return (
    <ViewsCtx.Provider value={all}>
      <Ctx.Provider value={base}>{children}</Ctx.Provider>
    </ViewsCtx.Provider>
  );
}

/** Keys of the projects whose view has been opened this session ("" for no project). */
export function useVisited() {
  const v = useContext(ViewsCtx);
  if (!v) throw new Error("useVisited outside NavProvider");
  return Object.keys(v.views);
}

/**
 * Show `children` as project `projectKey` was left ("" for no project): its own page,
 * menu, dialog and selection, even while another project is the open one. Actions still
 * go to the open project, which is the only one whose screens can be used.
 */
export function ProjectView({ projectKey, children }: { projectKey: string; children: ReactNode }) {
  const all = useContext(ViewsCtx);
  if (!all) throw new Error("ProjectView outside NavProvider");
  const { views, base } = all;
  const v = views[projectKey] ?? freshView(projectKey);
  const value = useMemo<Nav>(
    // The worktrees view works on the open project (its new session's default, its links).
    () => ({ ...base, projectId: projectKey === WORKTREES ? base.projectId : projectKey || undefined, route: v.route, menuOpen: v.menuOpen, menuSection: v.menuSection, menuAsks: v.menuAsks, newItems: v.newItems, selectedBranch: v.selectedBranch }),
    [base, projectKey, v],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useNav() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useNav outside NavProvider");
  return v;
}

/** Runs `open` when a link leads to the page already on screen, which stays as it is otherwise: each `go` is a new route. */
export function useFollow(open: (r: Route) => void) {
  const { route } = useNav();
  const [at, follow] = useState(route);
  if (route === at) return;
  follow(route);
  open(route);
}
