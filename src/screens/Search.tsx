import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useAction, useConfig, useFiles, useOverview, useProjects, useTagV, useUndoables } from "../api/hooks";
import { Icon } from "../components/Icon";
import { t, tn } from "../i18n";
import { ago } from "../lib/format";
import { comboOf, composing, showKeys, useKeys } from "../lib/keys";
import { PAGES, useNav } from "../lib/nav";
import { fold, onOpenSearch, pieces, search, wordsOf } from "../lib/search";
import { branchKey, useHidden } from "../lib/tasks";
import { undo, undoLabel } from "../lib/undo";
import { trackDialog } from "../lib/usage";
import { askWorkspace, useOpenProject } from "../lib/workspaceAsk";
import { useMapLayout } from "./BranchMap";
import { agentReady } from "./Onboarding";
import { settingGroups } from "./Settings";
import { useOpenStart } from "./Worktrees";

/** Rows a group shows, and how many more each "+N more" adds. */
const FEW = 6;
const MORE = 50;
/** Before anything is typed, the operations to undo listed over the other actions. */
const LATEST_UNDO = 3;

interface Row {
  id: string;
  icon?: string;
  label: ReactNode;
  /** At its right. */
  aside?: ReactNode;
  /** The search stays open. */
  keep?: boolean;
  /** The user stays where they were: the focus goes back there. */
  stay?: boolean;
  run: () => void;
}

/** An action, found by `label` and `rest`; `keys`: its shortcut. */
interface Action {
  id: string;
  icon: string;
  label: string;
  aside?: string;
  keys?: string;
  rest?: string;
  stay?: boolean;
  run: () => void;
}

/** The search over the open project: its branches, the files of the one on screen, and what the app does. Mounted once, in the app shell. */
export function Search() {
  const [query, setQuery] = useState<string>();
  useEffect(() => onOpenSearch(setQuery), []);
  return query === undefined ? null : <Palette start={query} onClose={() => setQuery(undefined)} />;
}

/** `text` with what matched in bold. */
const Marked = ({ text, words }: { text: string; words: string[] }) => pieces(text, words).map((p, i) => (p.hit ? <b key={i}>{p.text}</b> : p.text));

function Palette({ start, onClose }: { start: string; onClose: () => void }) {
  const nav = useNav();
  const pid = nav.projectId;
  const [query, setQuery] = useState(start);
  const typed = query.trim();
  const words = wordsOf(query);
  // How many rows each group shows, past the first few.
  const [shown, setShown] = useState<Record<string, number>>({});
  const [on, setOn] = useState<string>();
  // Where the focus goes back to, unless a row takes the user elsewhere.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Opened on a query: typing replaces it.
    field.current?.select();
    return trackDialog(t("Search everywhere"));
  }, []);

  const keys = useKeys();
  const cfg = useConfig().data;
  const projects = useProjects().data ?? [];
  const ov = useOverview(pid);
  const o = ov.data;
  const layout = useMapLayout(o);
  const leaving = useHidden();
  const { v, label: versionLabel } = useTagV(pid);
  const openStart = useOpenStart();
  const fetchOrigin = useAction("branches.fetch", { invalidate: [["overview", pid]], success: () => t("Fetched origin") });
  const openProject = useOpenProject();
  const undoables = useUndoables(pid).data ?? [];

  // The ones worked on last first.
  const branches = useMemo(
    () =>
      (o?.branches ?? [])
        .map((b) => {
          const version = b.role === "release" && b.release ? versionLabel(b.release) : "";
          const who = [b.ticket, version, b.author].filter(Boolean).join(" · ");
          return { b, who, at: Date.parse(b.date) || 0, name: fold(b.name), rest: fold(`${who} ${b.email}`) };
        })
        .sort((x, y) => y.at - x.at),
    [o, v], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // The files of the branch the Workspace is on. As good as each other, the shortest name is the nearest to what is typed.
  const of = [nav.selectedBranch, o?.currentBranch, o?.defaultBranch].find((n) => o?.branches.some((b) => b.name === n && b.exists)) ?? undefined;
  const listed = useFiles(pid, of, "project");
  const files = useMemo(
    () => (listed.data ?? []).map(({ path }) => ({ path, name: fold(path.slice(path.lastIndexOf("/") + 1)), rest: fold(path) })).sort((a, b) => a.name.length - b.name.length),
    [listed.data],
  );

  const foundBranches = search(branches, words).filter(({ b }) => !pid || !leaving.has(branchKey(pid, b.name)));
  // A big project has tens of thousands: not again on each move through the rows.
  const foundFiles = useMemo(() => (typed ? search(files, words) : []), [files, query]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (branch: string, ask: { show: "branch" } | { show: "file"; path: string }) => pid && askWorkspace(pid, { branch, ...ask });

  const undos: Action[] = undoables.map((u) => ({
    id: `undo:${u.id}`,
    icon: "undo",
    label: undoLabel(u),
    aside: u.branches.length > 1 ? `${u.branches.join(", ")} · ${ago(u.at)}` : ago(u.at),
    rest: u.branches.join(" "),
    stay: true,
    run: () => pid && void undo(pid, u.id),
  }));
  const agents = !!cfg && agentReady(cfg);
  // Those with their tab closed last: they open again, as from the home page.
  const others = projects.filter((p) => p.id !== pid).sort((a, b) => Number(!!a.hidden) - Number(!!b.hidden));
  const settings = t("Settings");
  const actions: Action[] = [
    ...(typed ? undos : undos.slice(0, LATEST_UNDO)),
    ...(pid
      ? [
          { id: "newBranch", icon: "plus", label: t("New branch"), keys: keys.newBranch, run: () => nav.openNewItem() },
          ...(agents ? [{ id: "newAgent", icon: "sparkle", label: t("New agent session"), run: () => openStart(pid) }] : []),
          ...(o?.remote ? [{ id: "fetch", icon: "refresh", label: t("Fetch origin"), stay: true, run: () => fetchOrigin.mutate({ projectId: pid }) }] : []),
          { id: "worktrees", icon: "layers", label: t("Worktrees & agents"), keys: keys.worktrees, run: () => nav.go({ name: "worktrees" }) },
          ...PAGES.map((p) => ({ id: p.route.name, icon: p.icon, label: p.label, keys: keys[p.route.name], run: () => nav.go(p.route) })),
        ]
      : []),
    ...others.map((p) => ({ id: `project:${p.id}`, icon: "folder", label: t("Open {project}", { project: p.name }), run: () => openProject(p.id) })),
    { id: "addProject", icon: "plus", label: t("Add project"), run: () => nav.go({ name: "home" }) },
    { id: "settings", icon: "gear", label: settings, keys: keys.settings, run: () => nav.go({ name: "menu" }) },
    ...settingGroups().flatMap(([, items]) => items.map(([id, label, icon]) => ({ id: `settings:${id}`, icon, label, aside: settings, rest: settings, run: () => nav.go({ name: "menu", section: id }) }))),
  ];
  const foundActions = search(actions.map((a) => ({ a, name: fold(a.label), rest: fold(a.rest ?? "") })), words).map((x) => x.a);

  /** The first rows of `found`, then how many are left. */
  const cut = <T,>(group: string, found: T[], row: (x: T) => Row): Row[] => {
    const n = shown[group] ?? FEW;
    const left = found.length - n;
    const rows = found.slice(0, n).map(row);
    if (left <= 0) return rows;
    const more = () => {
      setShown({ ...shown, [group]: n + MORE });
      setOn(row(found[n]).id);
    };
    return [...rows, { id: `more:${group}`, label: <span className="faint">{tn(left, "+{n} more", "+{n} more")}</span>, keep: true, run: more }];
  };
  const branchRows = cut("branches", foundBranches, ({ b, who }) => {
    const filter = layout?.hiddenBy(b);
    return {
      id: `branch:${b.name}`,
      icon: "branch",
      label: <span className="mono ellipsis"><Marked text={b.name} words={words} /></span>,
      aside: (
        <>
          <span className="ellipsis"><Marked text={who} words={words} /></span>
          {filter && <span className="srch-off">{t("hidden by the filter “{filter}”", { filter })}</span>}
        </>
      ),
      run: () => go(b.name, { show: "branch" }),
    };
  });
  const fileRows = cut("files", foundFiles, ({ path }) => ({
    id: `file:${path}`,
    icon: "file",
    // Too long, it loses its start: the name is at the end.
    label: <span className="mono srch-path"><bdi dir="ltr"><Marked text={path} words={words} /></bdi></span>,
    run: () => of && go(of, { show: "file", path }),
  }));
  const actionRows = cut("actions", foundActions, (a) => ({
    id: a.id,
    icon: a.icon,
    label: <span className="ellipsis"><Marked text={a.label} words={words} /></span>,
    aside: a.keys ? <kbd>{showKeys(a.keys)}</kbd> : a.aside && <span className="ellipsis">{a.aside}</span>,
    stay: a.stay,
    run: a.run,
  }));
  // What typing a name asks for, after what it finds.
  if (pid && typed && !o?.branches.some((b) => b.name === typed)) {
    const name = typed.replace(/\s+/g, "-");
    actionRows.push({ id: "create", icon: "plus", label: <span className="ellipsis">{t("Create a branch “{name}”", { name })}</span>, run: () => nav.openNewItem({ name }) });
  }
  const best = foundBranches[0]?.b;
  if (pid && typed && agents && best?.exists && best.name !== o?.defaultBranch)
    actionRows.push({ id: "agent", icon: "sparkle", label: <span className="ellipsis">{t("Start an agent on {branch}", { branch: best.name })}</span>, run: () => openStart(pid, best.name) });

  const groups: { id: string; title: string; aside?: ReactNode; rows: Row[] }[] = [
    { id: "branches", title: t("Branches"), rows: branchRows },
    { id: "files", title: t("Files"), aside: listed.isLoading ? <span className="spinner" /> : <span className="mono ellipsis">{of}</span>, rows: fileRows },
    { id: "actions", title: t("Actions"), rows: actionRows },
  ].filter((g) => g.rows.length || (g.id === "files" && typed && listed.isLoading));
  const rows = groups.flatMap((g) => g.rows);
  const at = Math.max(0, rows.findIndex((r) => r.id === on));
  const active = rows[at]?.id;
  // Braces: browsers whose scrollIntoView returns a promise would hand React that as the cleanup.
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const leave = () => {
    onClose();
    opener?.focus();
  };
  const pick = (r: Row) => {
    if (r.stay) leave();
    else if (!r.keep) onClose();
    r.run();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (composing(e)) return;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step) rows.length && setOn(rows[(at + step + rows.length) % rows.length].id);
    else if (e.key === "Enter") rows[at] && pick(rows[at]);
    else if (e.key === "Escape" || comboOf(e.nativeEvent) === keys.search) leave();
    // The field is all there is to focus here.
    else if (e.key !== "Tab") return;
    e.preventDefault();
    e.stopPropagation();
  };

  return createPortal(
    <div className="modal-scrim srch-scrim" onMouseDown={(e) => e.target === e.currentTarget && leave()}>
      <div className="modal srch" role="dialog" aria-modal="true" aria-label={t("Search everywhere")} onKeyDown={onKeyDown}>
        <div className="srch-head">
          <Icon name="search" size={16} />
          <input
            ref={field}
            className="srch-input"
            autoFocus
            data-no-mic
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls="srch-list"
            aria-autocomplete="list"
            aria-activedescendant={active && `srch-${at}`}
            aria-label={t("Search branches, files and actions")}
            placeholder={t("Search branches, files and actions")}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOn(undefined);
              setShown({});
            }}
          />
          <button className="btn btn-ghost btn-sm" aria-label={t("Close")} onClick={leave}>
            <Icon name="close" size={14} />
            <kbd className="hide-narrow">{t("key|Esc")}</kbd>
          </button>
        </div>
        {/* A press keeps the focus in the field. */}
        <div ref={list} id="srch-list" className="srch-list" role="listbox" aria-label={t("Results")} onMouseDown={(e) => e.preventDefault()}>
          {typed && !foundBranches.length && !foundFiles.length && !ov.isLoading && !listed.isLoading && <p className="srch-none">{t("No branch or file matches “{query}”.", { query: typed })}</p>}
          {groups.map((g) => (
            <div key={g.id} role="group" aria-labelledby={`srch-${g.id}`}>
              <div className="srch-title">
                <span id={`srch-${g.id}`} className="label">{g.title}</span>
                {g.aside}
              </div>
              {g.rows.map((r) => {
                const i = rows.indexOf(r);
                return (
                  <div
                    key={r.id}
                    id={`srch-${i}`}
                    className="srch-row"
                    role="option"
                    aria-selected={i === at}
                    // Not on enter: rows moving under a still pointer as the user types would take the selection.
                    onMouseMove={() => active !== r.id && setOn(r.id)}
                    onClick={() => pick(r)}
                  >
                    {r.icon && <Icon name={r.icon} size={14} className="faint" />}
                    <span className="srch-label">{r.label}</span>
                    {r.aside && <span className="srch-aside">{r.aside}</span>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
