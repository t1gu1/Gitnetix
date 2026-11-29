import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type HTMLAttributes, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode, type RefObject } from "react";

import { isLocal, revealPath } from "../api/transport";
import type { Blame, Blobs, DiffLine, Hunk, LinePick } from "../api/types";
import { ago, plural } from "../lib/format";
import { code, useTokens } from "../lib/highlight";
import type { Token, Tokens } from "../lib/highlight.worker";
import { showKeys, useKeys } from "../lib/keys";
import { copyToClipboard, toast } from "../lib/toast";
import { Avatar } from "./Avatar";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { Icon } from "./Icon";
import { comparable, IMAGE_MODES, MARKDOWN, type ImageMode } from "./ImageDiff";
import { ErrorBox, FindBar, Modal, Seg, useFindKey } from "./ui";

const MARKER = /^(<<<<<<<|=======|>>>>>>>)/;

/** "full" is unified with the whole file as context (the hunks must be fetched that way). */
export type DiffMode = "unified" | "split" | "full";

/** Staging from the diff of one side of a WIP file. */
export interface Staging {
  /** The diff is the staged side: its lines get unstaged. */
  staged: boolean;
  busy: boolean;
  apply: (lines: LinePick[]) => Promise<unknown>;
  /** Unstaged side only: throws the lines away from the working tree. */
  discard?: (lines: LinePick[]) => Promise<unknown>;
}

/** A line of a diff: its hunk and place in it, its kind, its number in each version as the hunk counts them (an added
 * line's `old` is the next old line's, a removed line's `new` the next new line's) and its length. */
export interface DiffAt {
  hunk: number;
  i: number;
  kind: DiffLine["kind"];
  old: number;
  new: number;
  len: number;
}

/** Comments on the diff's lines (a pull request's). Pressing a line's number picks it to comment on; with `ranges`,
 * shift-click or a drag over the numbers takes in more lines of its hunk. */
export interface Review {
  ranges: boolean;
  /** The lines picked, first and last in diff order. */
  picked: { from: DiffAt; to: DiffAt } | null;
  onPick: (from: DiffAt, to: DiffAt) => void;
  /** What goes under a line: the comment being written when it ends the picked lines. */
  below: (at: DiffAt) => ReactNode;
  /** The conversations on a line, for the bubble left of its numbers: how many, whether all are resolved, whether the
   * picked one is among them. Without it the diff has no bubble column. */
  threads?: (at: DiffAt) => { count: number; resolved: boolean; on: boolean } | null;
  /** A press on a line's bubble, or a click on the code of a line with conversations. */
  onThreads?: (at: DiffAt) => void;
  /** Drawn beside the lines, scrolling with them. */
  margin?: ReactNode;
}

/** Past this many lines (or this much text) a diff waits for "Show anyway": drawing it all can freeze the app. */
const LARGE_LINES = 5000;
const LARGE_CHARS = 2_000_000;

/** A diff too big to draw unasked, with a button to draw it anyway. */
export function LargeDiff({ lines, onShow }: { lines: number; onShow: () => void }) {
  return (
    <div className="empty" style={{ fontFamily: "var(--sans)" }}>
      <p style={{ margin: "0 0 12px" }}>Large diff — {lines.toLocaleString()} lines. Drawing it can slow the app down.</p>
      <button className="btn btn-sm" onClick={onShow}>Show anyway</button>
    </div>
  );
}

/** Who last changed each line of the diff's new side, and of its old side (for removed lines); clicking a line's author
 * calls `onPick` with its commit. */
export interface Blamed {
  blame?: Blame;
  old?: Blame;
  onPick: (sha: string) => void;
}

/** How a file shows, for both the code view and the map's floating file: image comparison (with Code for an SVG), else
 *  the diff modes (Raw for an untouched file), with Preview for Markdown and Image for an SVG shown as code. */
export function FileModes(p: {
  path: string;
  blobs: Blobs | undefined;
  image: boolean;
  unchanged: boolean;
  imageMode: ImageMode;
  setImageMode: (m: ImageMode) => void;
  diffMode: DiffMode;
  setDiffMode: (m: DiffMode) => void;
  preview: boolean;
  setPreview: (on: boolean) => void;
  setSvgCode: (on: boolean) => void;
}) {
  const svg = /\.svg$/i.test(p.path);
  const markdown = MARKDOWN.test(p.path);
  if (p.image) {
    const compare = comparable(p.blobs);
    if (!compare && !svg) return null;
    return (
      <Seg<ImageMode | "code">
        value={p.imageMode}
        onChange={(v) => (v === "code" ? p.setSvgCode(true) : p.setImageMode(v))}
        label="Image comparison"
        options={[...(compare ? IMAGE_MODES : [{ value: p.imageMode, label: "Image" }]), ...(svg ? [{ value: "code" as const, label: "Code" }] : [])]}
      />
    );
  }
  if (p.unchanged && !markdown && !svg) return null;
  return (
    <Seg<DiffMode | "raw" | "preview" | "image">
      value={markdown && p.preview ? "preview" : p.unchanged ? "raw" : p.diffMode}
      onChange={(v) => {
        p.setPreview(v === "preview");
        if (v === "image") p.setSvgCode(false);
        else if (v !== "preview" && v !== "raw") p.setDiffMode(v);
      }}
      label="Diff mode"
      options={[
        ...(p.unchanged
          ? [{ value: "raw" as const, label: "Raw" }]
          : [
              { value: "split" as const, label: "Split" },
              { value: "unified" as const, label: "Unified" },
              { value: "full" as const, label: "Full" },
            ]),
        ...(markdown ? [{ value: "preview" as const, label: "Preview" }] : []),
        ...(svg ? [{ value: "image" as const, label: "Image" }] : []),
      ]}
    />
  );
}

/** `anyway` draws it whatever its size; until then a large diff shows `LargeDiff`, whose button calls `onAnyway`.
 * `root`: the checkout the file is in, when it is on disk, for the right-click menu's "Open in file explorer". */
export function DiffView({ path, root, hunks, mode, staging, blame, review, anyway, onAnyway }: { path: string; root?: string; hunks: Hunk[]; mode: DiffMode; staging?: Staging; blame?: Blamed; review?: Review; anyway: boolean; onAnyway: () => void }) {
  const size = useMemo(() => {
    let lines = 0;
    let chars = 0;
    for (const h of hunks) {
      lines += h.lines.length;
      for (const l of h.lines) chars += l.text.length;
    }
    return { lines, chars };
  }, [hunks]);
  if (!anyway && (size.lines > LARGE_LINES || size.chars > LARGE_CHARS)) return <LargeDiff lines={size.lines} onShow={onAnyway} />;
  return <Diff path={path} root={root} hunks={hunks} mode={mode} staging={staging} blame={blame} review={review} />;
}

function Diff({ path, root, hunks, mode, staging, blame, review }: { path: string; root?: string; hunks: Hunk[]; mode: DiffMode; staging?: Staging; blame?: Blamed; review?: Review }) {
  const shown = useTokens(path, hunks);
  const picking = usePicking(path, shown.hunks, staging);
  const reviewing = useReviewing(shown.hunks, review);
  const scroller = useRef<HTMLDivElement>(null);
  const [find, openFind] = useFind(scroller, [shown.hunks, shown.tokens, mode]);
  const keys = useKeys();
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const openMenu = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const sel = window.getSelection();
    const picked = sel && !sel.isCollapsed && sel.rangeCount && e.currentTarget.contains(sel.anchorNode) ? codeIn(e.currentTarget, sel.getRangeAt(0)) : "";
    const row = (e.target as Element).closest<HTMLElement>(".diff-row:not(.hunk), .diff-half:not(.hunk, .blank)");
    const line = row?.querySelector(".tx")?.textContent;
    // The line's number in the new version, the last one its row shows (a split row's right half); a removed line has none.
    const half = row?.classList.contains("diff-half") ? row.parentElement!.lastElementChild! : row;
    const num = row && !row.classList.contains("del") && [...half!.querySelectorAll(".ln")].at(-1)?.textContent;
    const items: MenuItem[] = [];
    if (picked) items.push({ id: "copy", label: "Copy", icon: "copy", run: () => copyToClipboard(picked) });
    if (line != null) items.push({ id: "line", label: "Copy line", icon: "copy", run: () => copyToClipboard(line) });
    items.push({ id: "path", label: "Copy file path", icon: "file", run: () => copyToClipboard(path) });
    if (num) items.push({ id: "ref", label: "Copy path and line", icon: "link", hint: <span className="mono">:{num}</span>, run: () => copyToClipboard(`${path}:${num}`) });
    items.push("sep", { id: "find", label: "Find in file", icon: "search", hint: showKeys(keys.find), run: openFind });
    if (isLocal && root) items.push({ id: "reveal", label: "Open in file explorer", icon: "folder", run: () => revealPath(`${root}/${path}`).catch((e) => toast(String(e), "error")) });
    setMenu({ x: e.clientX, y: e.clientY, items });
  };
  return (
    <>
      <Heatmapped scroller={scroller} hunks={shown.hunks} split={mode === "split"} onContextMenu={openMenu}>
        <Margined margin={review?.margin}>
          {mode === "split" ? (
            <Split hunks={shown.hunks} tokens={shown.tokens} picking={picking} reviewing={reviewing} />
          ) : (
            <Unified hunks={shown.hunks} tokens={shown.tokens} headers={mode === "unified"} picking={picking} reviewing={reviewing} />
          )}
        </Margined>
        {blame && <BlameMarks scroller={scroller} blamed={blame} drawn={[shown.hunks, mode]} />}
      </Heatmapped>
      {picking && picking.picked.size > 0 && <PickBar picking={picking} />}
      {picking?.discarding && <DiscardLines path={path} picking={picking} />}
      {find}
      {menu && <ContextMenu {...menu} label="Code" onClose={() => setMenu(null)} />}
    </>
  );
}

/** Ranges of `q` (lower case) in the code of each drawn line under `root`; a match may run across syntax color spans. */
function findRanges(root: HTMLElement, q: string): Range[] {
  const out: Range[] = [];
  for (const tx of root.querySelectorAll(".diff-row:not(.hunk) > .tx, .diff-half:not(.hunk) > .tx")) {
    const nodes: Text[] = [];
    const walk = document.createTreeWalker(tx, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) nodes.push(walk.currentNode as Text);
    // shortcut: assumes lower-casing keeps each character's length (not so for a few, like İ), fine for code.
    const text = nodes.map((n) => n.data).join("").toLowerCase();
    // The text node holding character `off` of the line, and where in it; an end may sit at a node's very end.
    const point = (off: number, end: boolean): [Text, number] => {
      for (const n of nodes) {
        if (off < n.length || (end && off === n.length)) return [n, off];
        off -= n.length;
      }
      return [nodes.at(-1)!, nodes.at(-1)!.length];
    };
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
      const r = document.createRange();
      r.setStart(...point(i, false));
      r.setEnd(...point(i + q.length, true));
      out.push(r);
    }
  }
  return out;
}

/** The lines with `margin` in a column on their right, both in the diff's scroll. The box stays when the margin goes:
 * swapping it for the bare lines would draw them again and lose the scroll. */
function Margined({ margin, children }: { margin?: ReactNode; children: ReactElement }) {
  return (
    <div className={margin ? "diff-margined" : undefined}>
      {children}
      {margin}
    </div>
  );
}

/** Ctrl+F (Cmd+F) over the drawn lines: every match marked, the current one stronger, and the arrows scroll from one to
 * the next. Matches are found again when `drawn` changes (the syntax colors redraw the lines' text). */
function useFind(scroller: RefObject<HTMLDivElement | null>, drawn: unknown[]): [ReactNode, () => void] {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [ranges, setRanges] = useState<Range[]>([]);
  const input = useRef<HTMLInputElement>(null);
  // Typing and the arrows bring the current match into view; lines redrawn under it don't.
  const jump = useRef(false);
  const show = () => {
    setOpen(true);
    // The bar is drawn once open: its field takes the focus after.
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  };
  useFindKey(show, true);
  useEffect(() => {
    const q = query.toLowerCase();
    setRanges(open && q && scroller.current ? findRanges(scroller.current, q) : []);
  }, [open, query, ...drawn]); // eslint-disable-line react-hooks/exhaustive-deps
  const i = ranges.length ? Math.min(at, ranges.length - 1) : -1;
  useEffect(() => {
    // Without the highlight API (older WebKit) the arrows still scroll to each match.
    if ("highlights" in CSS && i >= 0) {
      CSS.highlights.set("diff-find", new Highlight(...ranges));
      const current = new Highlight(ranges[i]);
      current.priority = 1;
      CSS.highlights.set("diff-find-at", current);
    }
    const row = i >= 0 && jump.current ? ranges[i].startContainer.parentElement?.closest(".diff-row, .diff-half") : null;
    if (row && scroller.current) {
      jump.current = false;
      const r = row.getBoundingClientRect();
      const v = scroller.current.getBoundingClientRect();
      if (r.top < v.top || r.bottom > v.bottom) row.scrollIntoView({ block: "center" });
    }
    return () => {
      if (!("highlights" in CSS)) return;
      CSS.highlights.delete("diff-find");
      CSS.highlights.delete("diff-find-at");
    };
  }, [ranges, i, scroller]);
  if (!open) return [null, show];
  return [
    <FindBar
      key="find"
      className="diff-find"
      label="Find in file"
      query={query}
      onQuery={(q) => {
        setQuery(q);
        setAt(0);
        jump.current = true;
      }}
      hits={query ? { i: Math.max(i, 0), n: ranges.length } : undefined}
      onStep={(back) => {
        if (!ranges.length) return;
        setAt((i + (back ? -1 : 1) + ranges.length) % ranges.length);
        jump.current = true;
      }}
      onClose={() => setOpen(false)}
      inputRef={input}
      escapeAnywhere
    />,
    show,
  ];
}

interface Picking {
  staging: Staging;
  /** Each line's pick by hunk, none for context lines. */
  lines: (LinePick | undefined)[][];
  picked: ReadonlyMap<string, LinePick>;
  /** Mouse handlers for a changed line's row. */
  row: (p: LinePick) => { onMouseDown: (e: MouseEvent<HTMLElement>) => void; onMouseEnter: (e: MouseEvent<HTMLElement>) => void };
  /** Stages or unstages `lines`, then lets go of every pick. */
  apply: (lines: LinePick[]) => void;
  clear: () => void;
  /** Lines waiting for their discard to be confirmed. */
  discarding: LinePick[] | null;
  askDiscard: (lines: LinePick[] | null) => void;
  /** Throws `lines` away (unstaged side only), then lets go of every pick. */
  discard: (lines: LinePick[]) => Promise<void>;
}

const keyOf = (p: LinePick) => p.kind + p.n;

/** Each line's pick by hunk: its kind, its number on its side and its text; none for context lines. */
function linePicks(hunks: Hunk[]): (LinePick | undefined)[][] {
  return hunks.map((h) => {
    let o = h.oldStart;
    let n = h.newStart;
    return h.lines.map((l) => {
      const p: LinePick | undefined = l.kind === "-" ? { kind: "-", n: o, text: l.text } : l.kind === "+" ? { kind: "+", n, text: l.text } : undefined;
      if (l.kind !== "+") o++;
      if (l.kind !== "-") n++;
      return p;
    });
  });
}

/** Changed lines picked in the gutter, when the diff can stage. A click toggles one and dragging on sets the lines it
 * passes the same way; shift-click picks the range from the line last clicked. A pick keeps its text, so it drops out
 * once its line changes. */
function usePicking(path: string, hunks: Hunk[], staging?: Staging): Picking | undefined {
  const lines = useMemo(() => linePicks(hunks), [hunks]);
  const order = useMemo(() => lines.flat().filter((p) => p !== undefined), [lines]);
  // Picks belong to one side of one file.
  const scope = `${staging?.staged}:${path}`;
  const [keys, setKeys] = useState({ scope, texts: new Map<string, string>() });
  if (keys.scope !== scope) setKeys({ scope, texts: new Map() });
  const picked = useMemo(() => {
    const m = new Map<string, LinePick>();
    if (keys.scope === scope) for (const p of order) if (keys.texts.get(keyOf(p)) === p.text) m.set(keyOf(p), p);
    return m;
  }, [order, keys, scope]);
  const set = (ps: LinePick[], on: boolean) =>
    setKeys((k) => {
      const texts = new Map(k.texts);
      for (const p of ps) {
        if (on) texts.set(keyOf(p), p.text);
        else texts.delete(keyOf(p));
      }
      return { ...k, texts };
    });
  const clear = () => setKeys((k) => ({ ...k, texts: new Map() }));
  // The lines from the one keyed `from` to `to`, in diff order.
  const between = (from: string, to: LinePick) => {
    const i = order.findIndex((p) => keyOf(p) === from);
    const j = order.indexOf(to);
    return i < 0 ? [to] : order.slice(Math.min(i, j), Math.max(i, j) + 1);
  };
  const [discarding, setDiscarding] = useState<LinePick[] | null>(null);
  const anchor = useRef("");
  // A drag under way: what it sets lines to, and the last line it passed.
  const drag = useRef<{ on: boolean; at: string } | null>(null);
  useEffect(() => {
    const end = () => (drag.current = null);
    window.addEventListener("mouseup", end);
    return () => window.removeEventListener("mouseup", end);
  }, []);
  // Escape lets go of the picks before it closes the diff.
  const any = picked.size > 0;
  useEffect(() => {
    if (!any) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target as HTMLElement).closest("input, textarea") || document.querySelector("[role=dialog], [role=menu], .diff-find")) return;
      e.stopImmediatePropagation();
      setKeys((k) => ({ ...k, texts: new Map() }));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [any]);
  if (!staging) return undefined;
  return {
    staging,
    lines,
    picked,
    // The gutter picks; the text stays selectable. A tap comes as a mouse press too, a swipe doesn't: it scrolls.
    row: (p) => ({
      onMouseDown: (e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest(".tx")) return;
        e.preventDefault();
        if (e.shiftKey && anchor.current) return set(between(anchor.current, p), true);
        const on = !picked.has(keyOf(p));
        set([p], on);
        anchor.current = keyOf(p);
        drag.current = { on, at: keyOf(p) };
      },
      onMouseEnter: (e) => {
        const d = drag.current;
        if (!d || !(e.buttons & 1)) return;
        // Lines a fast drag skipped over are passed too.
        set(between(d.at, p), d.on);
        d.at = keyOf(p);
      },
    }),
    apply: (ls) => void staging.apply(ls).then(clear, () => {}),
    clear,
    discarding,
    askDiscard: setDiscarding,
    discard: (ls) =>
      staging.discard!(ls).then(() => {
        clear();
        setDiscarding(null);
      }),
  };
}

/** Each line's place, kind, numbers and length, by hunk. */
function linesAt(hunks: Hunk[]): DiffAt[][] {
  return hunks.map((h, hunk) => {
    let old = h.oldStart;
    let n = h.newStart;
    return h.lines.map((l, i) => {
      const at: DiffAt = { hunk, i, kind: l.kind, old, new: n, len: l.text.length };
      if (l.kind !== "+") old++;
      if (l.kind !== "-") n++;
      return at;
    });
  });
}

interface Reviewing {
  review: Review;
  /** Each line's place and numbers, by hunk. */
  at: DiffAt[][];
  /** Class, line numbers (`data-o`, `data-n`, for what the margin lines up with) and mouse handlers of a line's row (a
   * half, in split mode). */
  row: (at: DiffAt) => { cls: string; props: HTMLAttributes<HTMLElement> & Record<`data-${string}`, number | undefined> };
}

/** Lines picked to comment on: a press on a line's numbers picks it; dragging on from there, or a shift-click after,
 * takes in the lines up to the one reached, within the hunk (a comment spans one hunk at most). The review hears of
 * the lines once the button is released: what it opens under them would shift the lines a drag is still crossing. */
function useReviewing(hunks: Hunk[], review?: Review): Reviewing | undefined {
  const at = useMemo(() => linesAt(hunks), [hunks]);
  // The lines a drag went over so far, while the button is down; the line last pressed without shift.
  const [dragged, setDragged] = useState<{ from: DiffAt; to: DiffAt } | null>(null);
  const drag = useRef<{ from: DiffAt; to: DiffAt } | null>(null);
  const anchor = useRef<DiffAt | null>(null);
  const live = useRef(review);
  live.current = review;
  useEffect(() => {
    anchor.current = null;
  }, [hunks]);
  useEffect(() => {
    const end = () => {
      const d = drag.current;
      drag.current = null;
      if (!d) return;
      setDragged(null);
      const [a, b] = d.from.i <= d.to.i ? [d.from, d.to] : [d.to, d.from];
      live.current?.onPick(a, b);
    };
    window.addEventListener("mouseup", end);
    return () => window.removeEventListener("mouseup", end);
  }, []);
  if (!review) return undefined;
  const go = (from: DiffAt, to: DiffAt) => {
    drag.current = { from, to };
    setDragged(from.i <= to.i ? { from, to } : { from: to, to: from });
  };
  const p = dragged ?? review.picked;
  return {
    review,
    at,
    row: (l) => {
      const talk = review.threads?.(l);
      return {
        cls: (p && l.hunk === p.from.hunk && l.i >= p.from.i && l.i <= p.to.i ? " noted" : "") + (talk ? (talk.on ? " talk-on" : " talked") : ""),
        props: {
          "data-o": l.kind !== "+" ? l.old : undefined,
          "data-n": l.kind !== "-" ? l.new : undefined,
          // The code of a line with conversations picks them, unless the click ended a text selection.
          onClick: (e) => {
            if (talk && (e.target as HTMLElement).closest(".tx") && window.getSelection()?.isCollapsed !== false) review.onThreads?.(l);
          },
          onMouseDown: (e) => {
            if (e.button !== 0 || !(e.target as HTMLElement).closest(".ln, .sg")) return;
            e.preventDefault();
            const extend = e.shiftKey && review.ranges && anchor.current?.hunk === l.hunk;
            if (!extend) anchor.current = l;
            go(extend ? anchor.current! : l, l);
          },
          onMouseEnter: (e) => {
            const d = drag.current;
            if (d && e.buttons & 1 && review.ranges && d.from.hunk === l.hunk) go(d.from, l);
          },
        },
      };
    },
  };
}

/** The bubble cell of a row when the review marks lines with conversations, last in the row but drawn in its first
 * column (app.css): empty on the other lines, so the numbers keep their column. `at` is left out where a split
 * row's other half shows the bubble. */
function Bubble({ reviewing, at }: { reviewing?: Reviewing; at?: DiffAt }) {
  const review = reviewing?.review;
  if (!review?.threads) return null;
  const t = at && review.threads(at);
  return (
    <span className="bq">
      {t && (
        <button className={`bub${t.resolved ? " done" : ""}`} aria-pressed={t.on} aria-label={`${plural(t.count, "conversation")}${t.resolved ? ", resolved" : ""}`} onClick={() => review.onThreads?.(at)}>
          <Icon name={t.resolved ? "check" : "comment"} size={10} stroke={1.5} />
          {t.count > 1 && t.count}
        </button>
      )}
    </span>
  );
}

/** A row followed by what the review puts under its lines: a split row's two, once for an unchanged line (both halves). */
function withNotes(row: ReactElement, key: string, reviewing: Reviewing | undefined, a?: DiffAt, b?: DiffAt) {
  if (!reviewing) return row;
  const notes = (b === a ? [a] : [a, b]).flatMap((l) => (l ? [reviewing.review.below(l)] : [])).filter((n) => n != null && n !== false);
  if (!notes.length) return row;
  return (
    <Fragment key={key}>
      {row}
      {notes.map((n, i) => (
        <div key={i} className="diff-note">{n}</div>
      ))}
    </Fragment>
  );
}

/** Class and handlers of a line's row: a changed line can be picked when the diff can stage. */
function rowPick(picking: Picking | undefined, p: LinePick | undefined) {
  if (!picking || !p) return { cls: "", props: {} };
  return { cls: picking.picked.has(keyOf(p)) ? " pick picked" : " pick", props: picking.row(p) };
}

/** Picks a whole hunk to comment on, from its header: one click (or Enter) opens the comment box under its last line. */
function HunkComment({ reviewing, hunk }: { reviewing: Reviewing; hunk: number }) {
  const lines = reviewing.at[hunk];
  if (!lines?.length) return null;
  return (
    <button
      className="btn btn-ghost hunk-act"
      aria-label={`Comment on this hunk (${plural(lines.length, "line")})`}
      data-tip="Comment on every line of this hunk. To comment on some lines, drag over the line numbers"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={() => reviewing.review.onPick(lines[0], lines[lines.length - 1])}
    >
      <Icon name="comment" size={11} />
      Comment
    </button>
  );
}

/** What a hunk's header offers on its right: staging buttons, or a comment on the whole hunk. */
function hunkActs(picking: Picking | undefined, reviewing: Reviewing | undefined, hunk: number) {
  if (picking) return <HunkAction picking={picking} hunk={hunk} />;
  if (reviewing?.review.ranges)
    return (
      <span className="hunk-acts">
        <HunkComment reviewing={reviewing} hunk={hunk} />
      </span>
    );
  return null;
}

/** Stages, unstages or discards a whole hunk, from its header. */
function HunkAction({ picking, hunk }: { picking: Picking; hunk: number }) {
  const { staging } = picking;
  const what = staging.staged ? "Unstage" : "Stage";
  const lines = picking.lines[hunk].filter((p) => p !== undefined);
  return (
    <span className="hunk-acts">
      <button
        className="btn btn-ghost hunk-act"
        disabled={staging.busy}
        data-tip={`${what} this hunk. To ${what.toLowerCase()} only some lines, select them in the line numbers`}
        onClick={() => picking.apply(lines)}
      >
        <Icon name={staging.staged ? "minus" : "plus"} size={11} />
        {what} hunk
      </button>
      {staging.discard && (
        <button className="btn btn-ghost btn-act btn-danger hunk-act" disabled={staging.busy} aria-label="Discard hunk" data-tip="Discard this hunk" onClick={() => picking.askDiscard(lines)}>
          <Icon name="undo" size={11} />
        </button>
      )}
    </span>
  );
}

/** What to do with the selected lines, floating over the foot of the diff. */
function PickBar({ picking }: { picking: Picking }) {
  const { staging, picked } = picking;
  return (
    <div className="diff-picks" role="toolbar" aria-label="Selected lines">
      <span>{plural(picked.size, "line")} selected</span>
      <button className="btn btn-sm btn-primary" disabled={staging.busy} onClick={() => picking.apply([...picked.values()])}>
        {staging.busy ? <span className="spinner" /> : <Icon name={staging.staged ? "minus" : "plus"} size={12} />}
        {staging.staged ? "Unstage" : "Stage"}
      </button>
      {staging.discard && (
        <button className="btn btn-ghost btn-act btn-danger" disabled={staging.busy} aria-label="Discard selected lines" data-tip="Discard lines" onClick={() => picking.askDiscard([...picked.values()])}>
          <Icon name="undo" size={12} />
        </button>
      )}
      <button className="btn btn-ghost btn-act" aria-label="Clear selection" data-tip="Clear selection (Esc)" onClick={picking.clear}>
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}

/** Asks before throwing lines away, like discarding whole files. */
function DiscardLines({ path, picking }: { path: string; picking: Picking }) {
  const [error, setError] = useState<unknown>();
  const lines = picking.discarding ?? [];
  return (
    <Modal
      title={`Discard ${plural(lines.length, "unstaged line")}`}
      sub={<span className="mono">{path}</span>}
      onClose={() => picking.askDiscard(null)}
      hint="This cannot be undone."
      footer={
        <>
          <button className="btn btn-md" autoFocus onClick={() => picking.askDiscard(null)}>
            Back
          </button>
          <button className="btn btn-md btn-danger" disabled={picking.staging.busy} onClick={() => picking.discard(lines).catch(setError)}>
          {picking.staging.busy && <span className="spinner" />}
          Discard
          </button>
        </>
      }
    >
      <p style={{ margin: 0, lineHeight: 1.55 }}>
        Throws away the selected edits — staged changes are kept, and an untracked file left with no lines is deleted.
      </p>
      <ErrorBox error={error} />
    </Modal>
  );
}

function Unified({ hunks, tokens, headers = true, picking, reviewing }: { hunks: Hunk[]; tokens: Tokens | undefined; headers?: boolean; picking?: Picking; reviewing?: Reviewing }) {
  const rows: ReactElement[] = [];
  hunks.forEach((h, hi) => {
    if (headers)
      rows.push(
        <div key={`h${hi}`} className="diff-row hunk">
          <span className="ln" />
          <span className="ln" />
          <span className="sg" />
          {picking || reviewing?.review.ranges ? (
            <span className="tx hunk-tx">
              <span>{h.header}</span>
              {hunkActs(picking, reviewing, hi)}
            </span>
          ) : (
            <span className="tx">{h.header}</span>
          )}
          <Bubble reviewing={reviewing} />
        </div>,
      );
    let o = h.oldStart;
    let n = h.newStart;
    h.lines.forEach((l, li) => {
      const cls = l.kind === "+" ? "add" : l.kind === "-" ? "del" : "";
      const marker = MARKER.test(l.text) ? " marker" : "";
      const pick = rowPick(picking, picking?.lines[hi][li]);
      const at = reviewing?.at[hi][li];
      const note = at && reviewing.row(at);
      const row = (
        <div key={`${hi}-${li}`} className={`diff-row ${cls}${marker}${pick.cls}${note ? note.cls : ""}`} {...pick.props} {...note?.props}>
          <span className="ln">{l.kind === "+" ? "" : o}</span>
          <span className="ln">{l.kind === "-" ? "" : n}</span>
          <span className="sg">{l.kind === " " ? "" : l.kind === "-" ? "−" : "+"}</span>
          <span className="tx">{code(l.text, tokens?.[hi][li])}</span>
          <Bubble reviewing={reviewing} at={at} />
        </div>
      );
      rows.push(withNotes(row, `${hi}-${li}`, reviewing, at));
      if (l.kind !== "+") o++;
      if (l.kind !== "-") n++;
    });
  });
  return <div className={`diff-u${picking ? " picking" : ""}${reviewing ? " reviewing" : ""}${reviewing?.review.threads ? " bubbles" : ""}`} style={lnWidth(hunks)}>{chunked(rows)}</div>;
}

/** Digits of the diff's highest line number (its last hunk's end), as `--ln`: on a narrow screen the number columns fit just that. */
function lnWidth(hunks: Hunk[]): CSSProperties {
  const h = hunks.at(-1);
  const end = (skip: string, start: number) => (h ? start + h.lines.filter((l) => l.kind !== skip).length - 1 : 1);
  return { "--ln": String(Math.max(end("+", h?.oldStart ?? 1), end("-", h?.newStart ?? 1), 1)).length } as CSSProperties;
}

const CHUNK = 200;

/** Rows in blocks of about CHUNK lines the browser skips laying out while off screen, so big files open fast. */
function chunked(rows: ReactElement[]) {
  const out: ReactElement[] = [];
  for (let i = 0, start = 0, n = 0; i < rows.length; i++) {
    n++;
    if (n < CHUNK && i < rows.length - 1) continue;
    // Rows are 20px (the .diff line-height) until wrapped; `auto` keeps the real size once seen.
    out.push(<div key={start} className="diff-chunk" style={{ containIntrinsicBlockSize: `auto ${n * 20}px` }}>{rows.slice(start, i + 1)}</div>);
    start = i + 1;
    n = 0;
  }
  return out;
}

const UNCOMMITTED = /^0+$/;
/** A line of code: a unified row, or one half of a split row. */
const LINE = ".diff-row:not(.hunk), .diff-half:not(.hunk)";
/** shortcut: selecting more runs than this marks only the first ones; draw only the visible ones if whole-file selections need them all. */
const MAX_MARKS = 300;

/** The number a line's author goes over: its new one, or its old one on a removed line (blamed in the old version). In a
 * split row the left half's number counts only for a removed line; the right half's stands for the others. */
function blameCell(el: Element): { cell: HTMLElement; old: boolean } | undefined {
  const num = (half: Element | undefined, sel: string) => {
    const c = half?.querySelector<HTMLElement>(sel);
    return c?.textContent ? c : undefined;
  };
  if (el.classList.contains("diff-row")) {
    const n = num(el, ":scope > .ln + .ln");
    const o = num(el, ":scope > .ln");
    return n ? { cell: n, old: false } : o && { cell: o, old: true };
  }
  const [left, right] = el.parentElement!.children;
  const del = left.classList.contains("del") ? num(left, ":scope > .ln") : undefined;
  const n = num(right, ":scope > .ln");
  return del && (el === left || !n) ? { cell: del, old: true } : n && { cell: n, old: false };
}

interface BlameMark {
  sha: string;
  top: number;
  left: number;
  width: number;
}

/** The author of the line under the pointer, and of the selected lines (once per run of lines from one commit), drawn over
 * the line's number (beside it on a line that can be staged). Clicking one opens its commit. Lines not committed yet get none. */
function BlameMarks({ scroller, blamed: { blame, old, onPick }, drawn }: { scroller: RefObject<HTMLDivElement | null>; blamed: Blamed; drawn: unknown[] }) {
  const byId = useMemo(() => new Map([...(blame?.commits ?? []), ...(old?.commits ?? [])].map((c) => [c.sha, c])), [blame, old]);
  // Each line's run in its side's blame, by its number - 1.
  const runOf = useMemo(() => {
    const of = (b?: Blame) => b?.runs.flatMap(([, n], i) => Array<number>(n).fill(i)) ?? [];
    return { new: of(blame), old: of(old) };
  }, [blame, old]);
  const [marks, setMarks] = useState<BlameMark[]>([]);
  useEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    // The pointer may already rest on a line: the blame loads after it got there, and redrawn lines keep it.
    let hovered = sc.querySelector(".diff-row:not(.hunk):hover, .diff-half:not(.hunk):hover");
    // What was drawn last: a caret moving in a text box elsewhere fires selectionchange too.
    let drawnKey = "";
    const draw = () => {
      for (const el of sc.querySelectorAll("[data-blamed]")) el.removeAttribute("data-blamed");
      const box = sc.getBoundingClientRect();
      const out: BlameMark[] = [];
      let lastRun = "";
      const mark = (line: Element, once: boolean) => {
        const spot = blameCell(line);
        if (!spot) return;
        const { cell } = spot;
        const side = spot.old ? old : blame;
        const run = runOf[spot.old ? "old" : "new"][Number(cell.textContent) - 1];
        const sha = side && run !== undefined ? side.runs[run][0] : "";
        const key = `${spot.old}:${run}`;
        if (!sha || UNCOMMITTED.test(sha) || !byId.has(sha) || (once && key === lastRun) || cell.dataset.blamed !== undefined) return;
        lastRun = key;
        // A line that can be staged keeps its number clickable (clicking and dragging there picks lines): the author goes
        // left of it, clear of a picked line's bar.
        const beside = cell.parentElement!.classList.contains("pick");
        cell.dataset.blamed = beside ? "beside" : "";
        const r = cell.getBoundingClientRect();
        out.push({ sha, top: r.top - box.top + sc.scrollTop, left: r.left - box.left + (beside ? 4 : 0), width: beside ? 20 : r.width });
      };
      const sel = getSelection();
      const range = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
      if (range?.intersectsNode(sc))
        for (const line of sc.querySelectorAll(LINE)) {
          if (out.length >= MAX_MARKS) break;
          if (range.intersectsNode(line)) mark(line, true);
        }
      if (hovered?.isConnected) mark(hovered, false);
      const key = JSON.stringify(out);
      if (key !== drawnKey) setMarks(out);
      drawnKey = key;
    };
    const over = (e: Event) => {
      const t = e.target as Element;
      if (t.closest(".blame-ic")) return;
      const line = t.closest(LINE);
      if (line === hovered) return;
      hovered = line;
      draw();
    };
    const leave = () => {
      hovered = null;
      draw();
    };
    draw();
    sc.addEventListener("pointerover", over);
    sc.addEventListener("pointerleave", leave);
    document.addEventListener("selectionchange", draw);
    const ro = new ResizeObserver(draw);
    ro.observe(sc);
    return () => {
      sc.removeEventListener("pointerover", over);
      sc.removeEventListener("pointerleave", leave);
      document.removeEventListener("selectionchange", draw);
      ro.disconnect();
      for (const el of sc.querySelectorAll("[data-blamed]")) el.removeAttribute("data-blamed");
    };
  }, [scroller, blame, old, byId, runOf, ...drawn]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="blame-marks">
      {marks.map((m) => {
        const c = byId.get(m.sha)!;
        return (
          <button
            key={m.top}
            className="blame-ic"
            style={{ top: m.top, left: m.left, width: m.width }}
            aria-label={`${c.subject}, by ${c.author}: show in file history`}
            data-tip={`${c.subject}\n${c.author} · ${m.sha.slice(0, 7)} · ${ago(c.date)}\nShow in file history`}
            // Keeps the text selection, whose marks would go with it before the click.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(m.sha)}
          >
            <Avatar name={c.author} email={c.email} size={16} />
          </button>
        );
      })}
    </div>
  );
}

interface Half {
  num: string;
  sign: string;
  text: string;
  toks?: Token[] | null;
  cls: string;
  pick?: LinePick;
  /** The line, when the diff takes comments. */
  at?: DiffAt;
  /** On the right of a hunk's header row: that hunk. */
  hunk?: number;
}

const empty: Half = { num: "", sign: "", text: "", cls: "blank" };

function Split({ hunks, tokens, picking, reviewing }: { hunks: Hunk[]; tokens: Tokens | undefined; picking?: Picking; reviewing?: Reviewing }) {
  const rows: [Half, Half][] = [];
  hunks.forEach((h, hi) => {
    rows.push([{ num: "", sign: "", text: h.header, cls: "hunk" }, { num: "", sign: "", text: "", cls: "hunk", hunk: hi }]);
    let o = h.oldStart;
    let n = h.newStart;
    let dels: Half[] = [];
    let adds: Half[] = [];
    const flush = () => {
      const m = Math.max(dels.length, adds.length);
      for (let i = 0; i < m; i++) rows.push([dels[i] ?? empty, adds[i] ?? empty]);
      dels = [];
      adds = [];
    };
    h.lines.forEach((l, li) => {
      const toks = tokens?.[hi][li];
      const pick = picking?.lines[hi][li];
      const at = reviewing?.at[hi][li];
      if (l.kind === "-") dels.push({ num: String(o++), sign: "−", text: l.text, toks, cls: "del", pick, at });
      else if (l.kind === "+") adds.push({ num: String(n++), sign: "+", text: l.text, toks, cls: "add", pick, at });
      else {
        flush();
        rows.push([
          { num: String(o++), sign: "", text: l.text, toks, cls: "", at },
          { num: String(n++), sign: "", text: l.text, toks, cls: "", at },
        ]);
      }
    });
    flush();
  });
  return (
    <div className={`diff-split${picking ? " picking" : ""}${reviewing ? " reviewing" : ""}${reviewing?.review.threads ? " bubbles" : ""}`} style={lnWidth(hunks)}>
      {chunked(rows.map(([l, r], i) => {
        const row = (
          <div key={i} className="diff-split-row">
            {[l, r].map((x, j) => {
              const pick = rowPick(picking, x.pick);
              const note = x.at && reviewing?.row(x.at);
              return (
                <div key={j} className={`diff-half ${x.cls}${pick.cls}${note ? note.cls : ""}`} {...pick.props} {...note?.props}>
                  <span className="ln">{x.num}</span>
                  <span className="sg">{x.sign}</span>
                  {(picking || reviewing?.review.ranges) && x.hunk !== undefined ? (
                    <span className="tx hunk-tx">
                      <span />
                      {hunkActs(picking, reviewing, x.hunk)}
                    </span>
                  ) : (
                    <span className="tx">{code(x.text, x.toks)}</span>
                  )}
                  {/* An unchanged line's bubble goes on its new half only. */}
                  <Bubble reviewing={reviewing} at={x.cls || j === 1 ? x.at : undefined} />
                </div>
              );
            })}
          </div>
        );
        return withNotes(row, String(i), reviewing, l.at, r.at);
      }))}
    </div>
  );
}

/** Copying a selection of diff rows puts only their code on the clipboard: see `codeIn`. */
function copyCode(e: ClipboardEvent<HTMLDivElement>) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return;
  const text = codeIn(e.currentTarget, sel.getRangeAt(0));
  if (!text) return;
  e.clipboardData.setData("text/plain", text);
  e.preventDefault();
}

/** The code of the diff rows under `root` that `range` selects: no line numbers, signs or hunk headers. In split mode
 * only the column the selection started in, so old and new lines don't interleave. Empty when it holds no code. */
function codeIn(root: Element, range: Range) {
  const half = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest(".diff-half");
  const start = half(range.startContainer);
  const side = start?.parentElement ? [...start.parentElement.children].indexOf(start) : -1;
  const lines: string[] = [];
  root.querySelectorAll<HTMLElement>(".diff-row:not(.hunk) > .tx, .diff-half:not(.hunk, .blank) > .tx").forEach((tx) => {
    if (!range.intersectsNode(tx)) return;
    const h = tx.parentElement!;
    if (side >= 0 && h.classList.contains("diff-half") && [...h.parentElement!.children].indexOf(h) !== side) return;
    const part = document.createRange();
    part.selectNodeContents(tx);
    if (tx.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
    if (tx.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
    lines.push(part.toString());
  });
  return lines.join("\n");
}

interface Mark {
  kind: "add" | "del";
  top: number;
  height: number;
}

/** A diff view beside a heatmap of its changes that also scrolls it. In split mode removals
 * sit on the bar's left half and additions on its right, like the columns. */
function Heatmapped({ scroller, hunks, split, onContextMenu, children }: { scroller: RefObject<HTMLDivElement | null>; hunks: Hunk[]; split: boolean; onContextMenu: (e: MouseEvent<HTMLDivElement>) => void; children: ReactNode }) {
  const id = useId();
  const [marks, setMarks] = useState<Mark[]>([]);
  const [view, setView] = useState({ top: 0, height: 1 });

  // Marks come from the rendered rows (wrapped lines are taller), as fractions of the content.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const total = el.scrollHeight || 1;
      // Rows sit inside contained chunks, so offsetTop would be chunk-relative.
      const origin = el.getBoundingClientRect().top - el.scrollTop;
      const out: Mark[] = [];
      // Split rows can hold a removal and an addition, so each kind merges on its own.
      const last: Partial<Record<Mark["kind"], Mark>> = {};
      el.querySelectorAll<HTMLElement>(".diff-row.add, .diff-row.del, .diff-half.add, .diff-half.del").forEach((r) => {
        const kind = r.classList.contains("add") ? "add" : "del";
        const box = r.getBoundingClientRect();
        const top = (box.top - origin) / total;
        const height = box.height / total;
        const prev = last[kind];
        if (prev && Math.abs(prev.top + prev.height - top) < 1e-6) prev.height += height;
        else out.push((last[kind] = { kind, top, height }));
      });
      setMarks(out);
      setView({ top: el.scrollTop / total, height: el.clientHeight / total });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // Conversations opening under lines make the content taller, not the view.
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [hunks, split]);
  const onScroll = () => {
    const el = scroller.current!;
    setView({ top: el.scrollTop / el.scrollHeight, height: el.clientHeight / el.scrollHeight });
  };

  // The bar is the scrollbar: dragging the view band keeps the grab point under the
  // pointer; pressing elsewhere first centres the view there.
  const grab = useRef(0);
  const frac = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return (e.clientY - r.top) / r.height;
  };
  const seek = (e: PointerEvent<HTMLDivElement>) => {
    const el = scroller.current!;
    el.scrollTop = (frac(e) - grab.current) * el.scrollHeight;
  };

  return (
    <div className="diff-pane">
      <div ref={scroller} id={id} className="diff-pane-scroll" onScroll={onScroll} onCopy={copyCode} onContextMenu={onContextMenu}>
        {children}
      </div>
      <div
        className={`diff-heatmap${split ? " split" : ""}`}
        role="scrollbar"
        aria-controls={id}
        aria-orientation="vertical"
        aria-valuenow={Math.round((view.top / Math.max(1 - view.height, 1e-6)) * 100)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const f = frac(e);
          grab.current = f >= view.top && f <= view.top + view.height ? f - view.top : view.height / 2;
          seek(e);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && seek(e)}
        onWheel={(e) => (scroller.current!.scrollTop += e.deltaY)}
      >
        {marks.map((m, i) => (
          <span key={i} className={`hm ${m.kind}`} style={{ top: `${m.top * 100}%`, height: `${m.height * 100}%` }} />
        ))}
        {view.height < 1 && <span className="hm-view" style={{ top: `${view.top * 100}%`, height: `${view.height * 100}%` }} />}
      </div>
    </div>
  );
}
