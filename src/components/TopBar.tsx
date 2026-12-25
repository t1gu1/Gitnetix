import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";

import { useAction, useAgents, useConfig, useProjects, useReorderProjects } from "../api/hooks";
import { currentRelay, isLocal } from "../api/transport";
import type { ProjectSummary } from "../api/types";
import { t, tn } from "../i18n";
import { lastWorkIn } from "../lib/agentLog";
import { keyTip, showKeys, useKeys } from "../lib/keys";
import { animates } from "../lib/motion";
import { PAGES, useNav, type Route } from "../lib/nav";
import { newsKey, newsPages, readSeen } from "../lib/news";
import { openSearch } from "../lib/search";
import { useNotify, useUnread } from "../lib/useNews";
import { useComputerItems } from "../screens/Pair";
import { ContextMenu } from "./ContextMenu";
import { Icon } from "./Icon";
import { ProfileButton } from "./Profiles";
import { useComputerNewer, useNewerRelease } from "./UpdatePrompt";
import { FixedWidth, LONG_PRESS, useThumb } from "./ui";

/** Worktrees has its own square button next to the menu instead of a page tab. */
export const isPageRoute = (r: Route) =>
  r.name === "worktrees" || PAGES.some((p) => p.route.name === r.name);

/** Pointer travel before a press on a project tab becomes a drag; until then the tab stretches toward the pointer. */
const DRAG_THRESHOLD = 32;
/** Share of the pointer travel the tab stretches by before it snaps loose. */
const STRETCH = 0.6;
/** Distance from the bar's edge where a dragged tab scrolls the bar, and the scroll speed per pixel into it. */
const EDGE = 40;
const EDGE_SPEED = 0.3;

interface Drag {
  id: string;
  /** Press point, and where on the tab it was grabbed. */
  x0: number;
  ox: number;
  /** Tab box at press time. */
  top: number;
  w: number;
  h: number;
  /** Horizontal range the held tab may slide in (the project bar). */
  minLeft: number;
  maxLeft: number;
  /** Current pointer x. */
  x: number;
  index: number;
  /** Past the threshold: the tab has popped loose and follows the pointer. */
  active: boolean;
}

/** `list` with item `id` moved to `index` (counted without it). */
export function moveTo<T extends { id: string }>(
  list: T[],
  id: string,
  index: number,
): T[] {
  const item = list.find((x) => x.id === id);
  if (!item) return list;
  const rest = list.filter((x) => x.id !== id);
  return [...rest.slice(0, index), item, ...rest.slice(index)];
}

/** Project tabs plus the page tabs, shown above the workspace and every tool page. */
export function TopBar() {
  const nav = useNav();
  const projects = useProjects();
  const runningAll =
    useAgents((l) => l.filter((a) => a.status === "running").length).data ??
    0;
  const hide = useAction("projects.setHidden", {
    invalidate: [["projects"], ["config"]],
  });
  const open = (projects.data ?? []).filter((p) => !p.hidden);
  // Projects an agent of another one is at work in, from one of their worktrees.
  // shortcut: knows worktrees by the name Gitnetix gives them (`<parent>/<name>.<branch>`, app.rs worktree_path), so one made elsewhere is missed.
  const visited =
    useAgents((l) =>
      open
        .filter((p) =>
          l.some(
            (a) =>
              a.status === "running" &&
              a.projectId !== p.id &&
              lastWorkIn(a.lines, `${p.path.replace(/[\\/][^\\/]+[\\/]?$/, "")}/${p.name}.`, true),
          ),
        )
        .map((p) => p.id),
    ).data ?? [];
  const working = (p: ProjectSummary) =>
    p.runningAgents > 0 || visited.includes(p.id);
  const keys = useKeys();
  const newer = useNewerRelease();
  const unread = useUnread(nav.projectId);
  // Settings > Notifications can keep the dots inside the pages.
  const [{ tabs: tabDots }] = useNotify();
  // Projects with a pull request or ticket not opened yet: a red dot on their tab, but the open one's page tabs have it.
  const view = useConfig().data?.ui.view;
  const newsIn = useMemo(() => new Set(Object.keys(view ?? {}).filter((k) => k.startsWith(newsKey("")) && newsPages(readSeen(view![k]).unread).length).map((k) => k.slice(newsKey("").length))), [view]);

  // Tabs are reordered with pointer events: HTML5 drag-and-drop clashes with the webview's folder drop.
  const saveOrder = useReorderProjects();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [landed, setLanded] = useState<string>();
  const tabs = useRef(new Map<string, HTMLElement>());
  const bar = useRef<HTMLElement>(null);
  // Touch: a swipe scrolls the bar natively and a tap clicks; only a long press picks the tab up.
  const touch = useRef(false);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  const cancelHold = () => clearTimeout(hold.current);
  const shown = drag?.active ? moveTo(open, drag.id, drag.index) : open;
  const pagesBar = useRef<HTMLElement>(null);
  // Worktrees is a tab of its own: while it is on, no project tab is the current one and their page tabs hide.
  const wt = nav.inWorktrees;
  const dotOn = (id: string) => tabDots && newsIn.has(id) && (wt || id !== nav.projectId);
  const page = PAGES.findIndex((p) => p.route.name === nav.route.name);
  const ink = useThumb(pagesBar, page, PAGES.length);
  // On a narrow window the page bar scrolls: keep the current page's tab in sight.
  useEffect(() => {
    pagesBar.current?.querySelectorAll(".tab-page")[page]?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: animates("seg") ? "smooth" : "auto" });
  }, [page]);
  const dragging = !!drag?.active;

  // A held tab blocks the native scroll so the finger moves the tab instead of the bar.
  useEffect(() => {
    const el = bar.current;
    const block = (e: TouchEvent) => held.current && e.preventDefault();
    el?.addEventListener("touchmove", block, { passive: false });
    return () => el?.removeEventListener("touchmove", block);
  }, []);

  // Keep the grabbing cursor wherever the pointer goes during a drag.
  useEffect(() => {
    document.body.classList.toggle("dragging-tab", dragging);
    return () => document.body.classList.remove("dragging-tab");
  }, [dragging]);

  /** Slot for the dragged tab: how many other tabs sit left of the pointer. */
  const indexAt = (id: string, x: number) =>
    open.filter((p) => {
      const r = p.id !== id && tabs.current.get(p.id)?.getBoundingClientRect();
      return r && r.left + r.width / 2 < x;
    }).length;

  const onDragMove = (e: PointerEvent) => {
    if (!drag) return;
    // A release the page never got (focus lost, a menu or another window took the mouse) leaves the bar holding the
    // capture while moves come with no button down: hand it back, which ends the drag, or end it if it is already gone.
    if (!(e.buttons & 1)) {
      const el = e.currentTarget;
      return el.hasPointerCapture(e.pointerId) ? el.releasePointerCapture(e.pointerId) : onDragEnd();
    }
    const x = e.clientX;
    if (!drag.active && Math.abs(x - drag.x0) < DRAG_THRESHOLD)
      return setDrag({ ...drag, x });
    setDrag({ ...drag, x, index: indexAt(drag.id, x), active: true });
  };

  // Near an edge the bar scrolls under the held tab, faster the closer the pointer, even while it stays still.
  const dragX = drag?.active ? drag.x : null;
  useEffect(() => {
    if (dragX === null) return;
    let raf = 0;
    const tick = () => {
      const el = bar.current!;
      const b = el.getBoundingClientRect();
      const into =
        dragX < b.left + EDGE
          ? dragX - b.left - EDGE
          : Math.max(0, dragX - b.right + EDGE);
      const step = Math.max(-EDGE, Math.min(EDGE, into)) * EDGE_SPEED;
      const before = el.scrollLeft;
      el.scrollLeft += step;
      if (el.scrollLeft === before) return;
      setDrag((d) => d && { ...d, index: indexAt(d.id, dragX) });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [dragX]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Rubber-band pull toward the pointer while pressed; springs back (CSS transition) once released or dragging. */
  const stretch = (id: string): CSSProperties | undefined => {
    if (
      !drag ||
      drag.id !== id ||
      drag.active ||
      drag.x === drag.x0 ||
      !animates("tabs")
    )
      return undefined;
    const pull = (drag.x - drag.x0) * STRETCH;
    const k = Math.abs(pull) / (tabs.current.get(id)?.offsetWidth || 100);
    return {
      transform: `translateX(${pull / 2}px) scale(${1 + k}, ${1 - k * 0.25})`,
      transition: "none",
      zIndex: 1,
      background: "var(--raised)",
    };
  };

  const startDrag = (
    id: string,
    pointerId: number,
    x: number,
    active: boolean,
  ) => {
    bar.current!.setPointerCapture(pointerId);
    const r = tabs.current.get(id)!.getBoundingClientRect();
    const b = bar.current!.getBoundingClientRect();
    setDrag({
      id,
      x0: x,
      x,
      ox: x - r.left,
      top: r.top,
      w: r.width,
      h: r.height,
      minLeft: b.left,
      maxLeft: b.right - r.width,
      index: open.findIndex((p) => p.id === id),
      active,
    });
  };

  const onDragEnd = () => {
    held.current = false;
    if (drag && !drag.active) {
      // Captured on the bar, so the button gets no click: a press released over its tab opens it.
      const r = tabs.current.get(drag.id)?.getBoundingClientRect();
      if (r && drag.x >= r.left && drag.x <= r.right) nav.setProject(drag.id);
    }
    if (drag?.active) {
      setLanded(drag.id);
      setTimeout(() => setLanded(undefined), 400);
      const ids = [
        ...shown,
        ...(projects.data ?? []).filter((p) => p.hidden),
      ].map((p) => p.id);
      if (ids.join() !== (projects.data ?? []).map((p) => p.id).join()) saveOrder(ids);
    }
    setDrag(null);
  };

  const close = (id: string) => {
    hide.mutate(
      { projectId: id, hidden: true },
      {
        onSuccess: () => {
          if (id !== nav.projectId) return;
          const i = open.findIndex((p) => p.id === id);
          const next = open[i + 1] ?? open[i - 1];
          nav.setProject(next?.id);
          if (!next) nav.go({ name: "home" });
          else if (wt) nav.go({ name: "worktrees" });
        },
      },
    );
  };

  return (
    <>
      <header className="hdr">
        <button
          className={`hdr-icon hide-narrow${runningAll > 0 ? " glow-working" : ""}`}
          aria-label={t("Worktrees & agents")}
          data-tip={keyTip(runningAll > 0 ? tn(runningAll, "Worktrees & agents, {n} running ({keys})", "Worktrees & agents, {n} running ({keys})", { keys: showKeys(keys.worktrees) }) : t("Worktrees & agents ({keys})", { keys: showKeys(keys.worktrees) }))}
          aria-current={wt ? "page" : undefined}
          onClick={() => nav.go({ name: "worktrees" })}
        >
          <Icon name="layers" size={18} />
        </button>
        <nav
          ref={bar}
          aria-label={t("Projects")}
          className="tabs-projects"
          // Pointer capture lives on the bar, not the tab: reordering moves the tab's DOM node, which would drop
          // capture mid-drag. Capture keeps events coming outside the window; losing it (release, cancel) ends the drag.
          onPointerMove={onDragMove}
          onLostPointerCapture={onDragEnd}
        >
          {shown.map((p) => (
            <div
              key={p.id}
              ref={(el) =>
                void (el
                  ? tabs.current.set(p.id, el)
                  : tabs.current.delete(p.id))
              }
              className="tab-project"
              data-active={(!wt && p.id === nav.projectId) || undefined}
              data-dragging={(drag?.active && drag.id === p.id) || undefined}
              data-landed={landed === p.id || undefined}
              style={stretch(p.id)}
            >
              <button
                className="tab-project-open"
                aria-pressed={!wt && p.id === nav.projectId}
                aria-label={dotOn(p.id) ? t("{project}, something new", { project: p.name }) : undefined}
                title={t("Drag to reorder, or {left} and {right}", { left: showKeys(keys.moveLeft), right: showKeys(keys.moveRight) })}
                onPointerDown={(e) => {
                  touch.current = e.pointerType === "touch";
                  if (e.button !== 0) return;
                  if (!touch.current)
                    return startDrag(p.id, e.pointerId, e.clientX, false);
                  const { pointerId, clientX } = e;
                  cancelHold();
                  hold.current = setTimeout(() => {
                    held.current = true;
                    startDrag(p.id, pointerId, clientX, true);
                    navigator.vibrate?.(10);
                  }, LONG_PRESS);
                }}
                // A scroll cancels the pointer; lifting before the hold time is a tap.
                onPointerUp={cancelHold}
                onPointerCancel={cancelHold}
                onContextMenu={(e) => touch.current && e.preventDefault()}
                // Mouse clicks are handled on release (onDragEnd); this covers keyboard and touch.
                onClick={(e) =>
                  (e.detail === 0 || touch.current) && nav.setProject(p.id)
                }
              >
                {working(p) && (
                  <span
                    className="pulse glow-dot"
                    title={
                      p.runningAgents > 0
                        ? t("AI task running")
                        : t("An agent of another project is working in one of its worktrees")
                    }
                  />
                )}
                <FixedWidth>{p.name}</FixedWidth>
                {dotOn(p.id) && <span className="update-dot" aria-hidden />}
              </button>
              <button
                className="tab-project-close"
                aria-label={t("Close {project}", { project: p.name })}
                title={t("Close tab (project stays saved)")}
                disabled={hide.isPending}
                onClick={() => close(p.id)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
          {drag?.active && (
            <DragGhost
              drag={drag}
              project={open.find((p) => p.id === drag.id)}
              active={!wt && drag.id === nav.projectId}
              working={open.some((p) => p.id === drag.id && working(p))}
            />
          )}
          <button
            className="btn btn-ghost btn-icon"
            style={{ height: "auto", width: 42, flex: "none", border: 0, borderRight: "1px solid var(--line)", borderRadius: 0 }}
            aria-label={t("Add project")}
            onClick={() => nav.go({ name: "home" })}
          >
            <Icon name="plus" />
          </button>
        </nav>
        <div className="hdr-tools">
          <button className="hdr-gear" aria-label={t("Search everywhere")} data-tip={keyTip(t("Search branches, files and actions ({keys})", { keys: showKeys(keys.search) }))} onClick={() => openSearch()}>
            <Icon name="search" size={16} />
          </button>
          {!isLocal && <ComputerButton />}
          <button
            className="hdr-gear hide-narrow"
            aria-label={newer ? t("Settings, update available") : t("Settings")}
            data-tip={keyTip(newer ? t("Settings ({keys}). Gitnetix {version} is available", { keys: showKeys(keys.settings), version: newer.version }) : t("Settings ({keys})", { keys: showKeys(keys.settings) }))}
            onClick={() => nav.go({ name: "menu" })}
          >
            <Icon name="gear" size={16} />
            {newer && <span className="update-dot" aria-hidden />}
          </button>
          <ProfileButton />
        </div>
      </header>
      <nav ref={pagesBar} aria-label={t("Pages")} className="tabs-pages" hidden={wt}>
        {/* The accent underline, sliding from the previous page's tab to the new one. */}
        {ink && <span className="tabs-ink" style={ink} aria-hidden />}
        {PAGES.map((p) => {
          const active = nav.route.name === p.route.name;
          // Not on the page shown: its rows have their own dots.
          const n = tabDots && !active && (p.route.name === "prs" || p.route.name === "tickets") ? unread[p.route.name].length : 0;
          const news = n > 0;
          return (
            <button
              key={p.label}
              className="tab-page"
              aria-current={active ? "page" : undefined}
              aria-label={news ? (p.route.name === "prs" ? t("Pull requests, something new") : t("Tickets, something new")) : undefined}
              data-tip={news ? (p.route.name === "prs" ? tn(n, "New: {n} pull request, marked with a red dot", "New: {n} pull requests, marked with a red dot") : tn(n, "New: {n} ticket, marked with a red dot", "New: {n} tickets, marked with a red dot")) : undefined}
              onClick={() => nav.go(p.route)}
            >
              <Icon name={p.icon} size={14} />
              <FixedWidth>{p.label}</FixedWidth>
              {news && <span className="update-dot" aria-hidden />}
            </button>
          );
        })}
      </nav>
    </>
  );
}

/** Off the desktop, on a screen wide enough to hide the More tab: the computers to switch to, update and pair, as in More. */
function ComputerButton() {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const items = useComputerItems();
  const newer = useComputerNewer();
  const relay = currentRelay();
  return (
    <>
      <button
        className="hdr-gear hide-narrow"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        aria-label={
          relay
            ? newer
              ? t("Computer, connected to {computer}, Gitnetix {version} available", { computer: relay, version: newer })
              : t("Computer, connected to {computer}", { computer: relay })
            : newer
              ? t("Computer, connected to your desktop, Gitnetix {version} available", { version: newer })
              : t("Computer, connected to your desktop")
        }
        data-tip={menu ? undefined : relay ? t("Connected to {computer}. Switch computer, update or pair", { computer: relay }) : t("Connected to your desktop. Switch computer, update or pair")}
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          setMenu({ x: b.right - 6, y: b.bottom + 4 });
        }}
      >
        <Icon name="swap" size={16} />
        {newer && <span className="update-dot" aria-hidden />}
      </button>
      {menu && <ContextMenu {...menu} alignRight label={t("Computers")} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}

/** The tab held in the hand while dragging: slides along the bar only, its slot stays as a placeholder. */
function DragGhost({
  drag,
  project,
  active,
  working,
}: {
  drag: Drag;
  project?: ProjectSummary;
  active: boolean;
  working: boolean;
}) {
  if (!project) return null;
  const left = Math.min(
    Math.max(drag.x - drag.ox, drag.minLeft),
    Math.max(drag.minLeft, drag.maxLeft),
  );
  const style: CSSProperties = {
    left,
    top: drag.top,
    width: drag.w,
    height: drag.h,
  };
  return createPortal(
    <div
      className="tab-project tab-ghost"
      data-active={active || undefined}
      style={style}
      aria-hidden
    >
      <span className="tab-project-open">
        {working && <span className="pulse glow-dot" />}
        <FixedWidth>{project.name}</FixedWidth>
      </span>
      <span className="tab-project-close">
        <Icon name="close" size={12} />
      </span>
    </div>,
    document.body,
  );
}
