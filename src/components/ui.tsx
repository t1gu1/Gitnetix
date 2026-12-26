import { createElement, type CSSProperties, Fragment, memo, type ReactNode, type Ref, type RefObject, type TouchEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useProjectPrefs } from "../api/hooks";
import type { Hunk } from "../api/types";
import { FileLink, link } from "./Adf";
import { Icon } from "./Icon";
import { Picture, PictureSource } from "./Picture";
import { isPageRoute } from "./TopBar";
import { useFocusBack } from "../lib/focusBack";
import { useTokens } from "../lib/highlight";
import { comboOf, composing, MAC, useKeys } from "../lib/keys";
import { copyToClipboard, shownElsewhere } from "../lib/toast";
import { useNav } from "../lib/nav";
import { trackDialog } from "../lib/usage";
import { locale, NAMES, t, tn, useLang } from "../i18n";

export function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
  grid,
  cols,
  size,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  label: string;
  grid?: boolean;
  /** With `grid`, wraps the options onto rows of this many columns. */
  cols?: number;
  size?: "lg";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const selected = options.findIndex((o) => o.value === value);
  const thumb = useThumb(ref, selected, options.length, undefined, options.map((o) => o.value).join("\n"));
  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      className={`seg${grid ? " grid" : ""}${size ? " " + size : ""}`}
      style={grid && cols ? { gridAutoFlow: "row", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } : undefined}
      // Dragging across the control selects the option nearest the pointer, like a slider.
      // Touch captures the pressed button, whose click on release would undo the drag.
      onPointerDown={(e) => (e.target as Element).releasePointerCapture(e.pointerId)}
      onPointerMove={(e) => {
        if (!e.buttons) return;
        const away = (b: Element) => {
          const r = b.getBoundingClientRect();
          return Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right), Math.max(r.top - e.clientY, 0, e.clientY - r.bottom));
        };
        const btns = [...e.currentTarget.querySelectorAll(":scope > button")];
        const near = btns.reduce((a, b) => (away(b) < away(a) ? b : a));
        const next = options[btns.indexOf(near)].value;
        if (next !== value) onChange(next);
      }}
    >
      {/* The highlight sliding behind the buttons to the selected one. */}
      {thumb && <span className="seg-thumb" style={thumb} aria-hidden />}
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          data-top={grid && cols && i >= cols ? "" : undefined}
          data-row-start={grid && cols && i % cols === 0 ? "" : undefined}
        >
          {grid ? o.label : <FixedWidth>{o.label}</FixedWidth>}
        </button>
      ))}
    </div>
  );
}

/** Box of the `index`th button (or `sel` match) of `ref`, for a highlight that slides to it; again whenever one resizes (label change, wrap, shown after hidden).
 * `items`: what the buttons are, for lists whose order changes at the same length (a branch type put in first). */
export function useThumb(ref: RefObject<HTMLElement | null>, index: number, count: number, sel = ":scope > button", items = "") {
  const [thumb, setThumb] = useState<CSSProperties>();
  useLayoutEffect(() => {
    const el = ref.current!;
    const btns = el.querySelectorAll<HTMLElement>(sel);
    let last = "";
    // `resized`: follow at once instead of sliding, and only when the box really moved, since the observer also fires on its first observe.
    const place = (resized?: boolean) => {
      const b = btns[index];
      // Fractional box against `el`'s padding box: offset* round to whole px, which at page zoom spilled the highlight past the next option's divider.
      // Borders from the computed style: zoomed, they snap to device pixels (0.667px at 1.5) while clientLeft stays a whole 1.
      const r = b?.offsetWidth ? b.getBoundingClientRect() : undefined;
      const o = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const [w, h, x, y] = r ? [r.width, r.height, r.left - o.left - parseFloat(cs.borderLeftWidth) + el.scrollLeft, r.top - o.top - parseFloat(cs.borderTopWidth) + el.scrollTop] : [];
      const box = r ? [w, h, x, y].join() : "";
      if (resized && box === last) return;
      last = box;
      // Hidden (no box): no highlight, so it appears in place rather than sliding in when shown.
      setThumb(r ? { width: w, height: h, transform: `translate(${x}px, ${y}px)`, ...(resized && { transition: "none" }) } : undefined);
    };
    place();
    const ro = new ResizeObserver(() => place(true));
    // The container too: fixed-size items (mobile tab icons) move without resizing when it does.
    ro.observe(el);
    btns.forEach((b) => ro.observe(b));
    return () => ro.disconnect();
  }, [index, count, items]);
  return thumb;
}

/** The red dot of news: on a pull request or ticket not opened yet, and on each tab, filter and menu leading to one. */
export const NewDot = ({ tip }: { tip?: string }) => <span className="update-dot" role="img" aria-label={t("New")} data-tip={tip} />;

/** Reserves the width of the bold rendering so toggling the active weight doesn't resize the control. */
export function FixedWidth({ children }: { children: ReactNode }) {
  return (
    <span className="fixed-w">
      <span>{children}</span>
      <span className="fixed-w-ghost" aria-hidden>{children}</span>
    </span>
  );
}

/** `hideWide`: drop the row on wide windows, where the page tabs already name the page. */
export function Header({ title, sub, back = "back", right, onBack, hideWide }: { title: ReactNode; sub?: ReactNode; back?: "back" | "workspace" | "none"; right?: ReactNode; onBack?: () => void; hideWide?: boolean }) {
  const nav = useNav();
  // Page tabs replace history back; a page's onBack steps from detail to list, which only the narrow layout splits.
  const page = nav.projectId && isPageRoute(nav.route);
  if (page && !onBack) back = "none";
  return (
    <header className={page && hideWide ? "hdr show-narrow" : "hdr"}>
      {back !== "none" && (
        <button
          className={page ? "hdr-icon show-narrow" : "hdr-icon"}
          aria-label={back === "back" ? t("Back") : t("Back to workspace")}
          onClick={() => (onBack ? onBack() : back === "back" ? nav.back() : nav.go({ name: "workspace" }))}
        >
          <Icon name="back" size={16} />
        </button>
      )}
      <div className="hdr-title">
        <strong>{title}</strong>
        {sub && (
          <>
            <span className="faint">·</span>
            <span className="muted ellipsis">{sub}</span>
          </>
        )}
      </div>
      {right && <div className="hdr-tools">{right}</div>}
    </header>
  );
}

/** Hold time before a touch press counts as a long one; a shorter press is a tap or a scroll. */
export const LONG_PRESS = 400;

// One finger swipes at a time, so every swipe area can share the start point.
let swipeStart: { x: number; y: number } | null = null;

/** Touch handlers calling `onSwipe(1)` on a swipe to the left (next) and `onSwipe(-1)` on one to the right (back). */
export function swipeProps(onSwipe: (dir: 1 | -1) => void) {
  return {
    onTouchStart: (e: TouchEvent) => {
      // Leave horizontal swipes to content that scrolls sideways (diff lines, terminal).
      const sideways = (el: Element | null): boolean => !!el && el !== e.currentTarget && (el.scrollWidth > el.clientWidth + 1 || sideways(el.parentElement));
      swipeStart = e.touches.length === 1 && !sideways(e.target as Element) ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    },
    onTouchEnd: (e: TouchEvent) => {
      const s = swipeStart;
      swipeStart = null;
      if (!s) return;
      const dx = e.changedTouches[0].clientX - s.x;
      const dy = e.changedTouches[0].clientY - s.y;
      if (Math.abs(dx) >= 60 && Math.abs(dx) >= 2 * Math.abs(dy)) onSwipe(dx < 0 ? 1 : -1);
    },
  };
}

/** Without `onClose` it stays up (no close button): while what it started is still running. */
/** `actions` stand in the head, before the close button. */
/** `minimize`: closing (Escape, a click outside, its button) only tucks it away, the work it shows going on. */
/** `onDismiss`: what Escape and a click outside do instead of `onClose`. `ref`: the dialog's box. */
/** `route`: the operation drawn under the title (a `Route`). `hint`: a short note at the footer's left, before its buttons. */
/** `height`: a fixed one (the screen's caps it), for content that streams in: the footer stays put. */
/** `sheet`: on phones it docks at the bottom, full width, its buttons within thumb reach. */
export function Modal({ title, sub, route, hint, onClose, onDismiss, children, footer, width, height, actions, minimize, sheet, focusSelf, ref }: { title: ReactNode; sub?: ReactNode; route?: ReactNode; hint?: ReactNode; onClose?: () => void; onDismiss?: () => void; children: ReactNode; footer?: ReactNode; width?: number; height?: number; actions?: ReactNode; minimize?: boolean; sheet?: boolean; focusSelf?: boolean; ref?: Ref<HTMLDivElement> }) {
  // Usage statistics: the dialog's title, as it first showed, without the user's data.
  useEffect(() => trackDialog(title), []); // eslint-disable-line react-hooks/exhaustive-deps
  const scrim = useRef<HTMLDivElement>(null);
  useFocusBack();
  // `focusSelf`: no field takes the focus on open, the dialog does: Ctrl/⌘+Enter and Tab work in it, and Enter doesn't press the button behind it.
  useEffect(() => {
    if (focusSelf) (scrim.current?.firstElementChild as HTMLElement | null)?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // A menu open over it closes alone, and so does a dialog open over it (a file previewed over a subagent's view).
    const k = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("[role=menu]") && [...document.querySelectorAll(".modal-scrim:not(.fly-scrim)")].at(-1) === scrim.current && (onDismiss ?? onClose)?.();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, onDismiss]);
  return createPortal(
    <div ref={scrim} className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && (onDismiss ?? onClose)?.()}>
      <div
        ref={ref}
        className={sheet ? "modal modal-sheet" : "modal"}
        role="dialog"
        aria-modal="true"
        tabIndex={focusSelf ? -1 : undefined}
        style={width || height ? { width, height } : undefined}
        onKeyDown={(e) => {
          // Ctrl/⌘+Enter confirms with the footer's primary, unless a field in the dialog took the key (a prompt sending it).
          if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.defaultPrevented || composing(e)) return;
          const go = e.currentTarget.querySelector<HTMLButtonElement>(".modal-foot .btn-primary:not(:disabled)");
          if (!go) return;
          e.preventDefault();
          go.click();
        }}
      >
        <div className="modal-head">
          <div className="col" style={{ gap: 3 }}>
            <h1>{title}</h1>
            {sub && <span className="muted" style={{ fontSize: 12 }}>{sub}</span>}
          </div>
          {actions && <div className="modal-actions">{actions}</div>}
          {onClose && (
            <button className="btn btn-ghost btn-icon" aria-label={minimize ? t("Minimize") : t("Close")} data-tip={minimize ? t("Minimize · it carries on, back from the chip in the corner") : undefined} onClick={onClose}>
              <Icon name={minimize ? "minus" : "close"} />
            </button>
          )}
          {route}
        </div>
        <div className="modal-body">{children}</div>
        {footer && (
          <div className="modal-foot">
            {hint && <span className="modal-hint">{hint}</span>}
            <div className="modal-btns">{footer}</div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** The footer hint for Ctrl/⌘+Enter, which presses the dialog's primary: "Ctrl ↵ create". */
export function EnterHint({ verb }: { verb: string }) {
  return (
    <span className="enter-hint">
      <kbd>{MAC ? "⌘" : t("key|Ctrl")}</kbd> <kbd>↵</kbd> {verb}
    </span>
  );
}

/** An operation as a route: `from` at a station, a hairline (with `label` on it), `to` at its station. `to` is hollow while it
 *  doesn't exist yet (`make`), red with its line when it is thrown away (`lose`); `wait` dashes the line: not happening yet. */
export function Route({ from, to, label, make, lose, wait }: { from: ReactNode; to: ReactNode; label?: ReactNode; make?: boolean; lose?: boolean; wait?: boolean }) {
  return (
    <div className="route" data-make={make || undefined} data-lose={lose || undefined} data-wait={wait || undefined}>
      <span className="route-name mono ellipsis">{from}</span>
      <i className="route-stop" />
      <span className="route-line">{label && <span>{label}</span>}</span>
      <i className="route-stop route-to" />
      <span className="route-name route-to mono ellipsis">{to}</span>
    </div>
  );
}

/** What an action does, stop by stop in the order it runs: a square for a fixed step, a checkbox for an optional one (`onToggle`).
 *  `aside`: a note at the right. `children` after the label: what the stop opens when on (its options). */
export function Stop({ label, on = true, onToggle, disabled, tip, aside, children }: { label: ReactNode; on?: boolean; onToggle?: () => void; disabled?: boolean; tip?: string; aside?: ReactNode; children?: ReactNode }) {
  return (
    <li className="stop" data-off={!on || undefined}>
      {onToggle ? (
        <label className="check" data-tip={tip}>
          <input type="checkbox" checked={on} disabled={disabled} onChange={onToggle} />
          <span>{label}</span>
        </label>
      ) : (
        <span className="stop-fixed">
          <span>{label}</span>
        </span>
      )}
      {aside && <span className="stop-aside">{aside}</span>}
      {on && children && <div className="stop-more">{children}</div>}
    </li>
  );
}

/** Asks before an action that cannot be undone. Focus starts on Back, so a stray Enter throws nothing away. */
export function Confirm({ title, sub, action, busy, onConfirm, onBack, children }: { title: ReactNode; sub?: ReactNode; action: ReactNode; busy?: boolean; onConfirm: () => void; onBack: () => void; children: ReactNode }) {
  return (
    <Modal
      title={title}
      sub={sub}
      hint={t("This cannot be undone.")}
      onClose={() => !busy && onBack()}
      footer={
        <>
          <button className="btn btn-md" autoFocus disabled={busy} onClick={onBack}>{t("Back")}</button>
          <button className="btn btn-md btn-danger" disabled={busy} onClick={onConfirm}>
            {busy && <span className="spinner" />}
            {action}
          </button>
        </>
      }
    >
      <p style={{ margin: 0, lineHeight: 1.55 }}>{children}</p>
    </Modal>
  );
}

export function Busy({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <span className="spinner" aria-label={t("Working")} /> : <>{children}</>;
}

export function ErrorBox({ error }: { error: unknown }) {
  const msg = !error ? "" : error instanceof Error ? error.message : String(error);
  // The action that failed left it in a toast too, which would outlive the dialog.
  useEffect(() => shownElsewhere(msg), [msg, error]);
  return error ? <div className="err-box">{msg}</div> : null;
}

/** Calls `open` on the find shortcut (Ctrl+F, Cmd+F on macOS), outside a terminal (its Ctrl+F is the shell's) and with no dialog or menu up.
 * A `capture` one runs first and keeps the key to itself: the diff's find wins over the branches'. A panel marked
 * `data-find` (the agent chat) keeps the key while the focus is in it: only the find of the pane `own` in it runs then. */
export function useFindKey(open: () => void, capture = false, own?: RefObject<HTMLElement | null>) {
  const run = useRef(open);
  run.current = open;
  const keys = useKeys().find;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (comboOf(e) !== keys) return;
      if ((e.target as HTMLElement).closest?.(".xterm") || document.querySelector("[role=dialog], [role=menu]")) return;
      const panel = (e.target as HTMLElement).closest?.("[data-find]");
      if (own ? !own.current || !panel?.contains(own.current) : panel) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      run.current();
    };
    window.addEventListener("keydown", onKey, capture);
    return () => window.removeEventListener("keydown", onKey, capture);
  }, [capture, keys, own]);
}

/** Ranges of `q` (lower case) in the text of each element `texts` selects under `root`; a match may run across the
 * element's spans (syntax colors, bold). */
export function findRanges(root: HTMLElement, q: string, texts: string): Range[] {
  const out: Range[] = [];
  for (const tx of root.querySelectorAll(texts)) {
    const nodes: Text[] = [];
    const walk = document.createTreeWalker(tx, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) nodes.push(walk.currentNode as Text);
    // shortcut: assumes lower-casing keeps each character's length (not so for a few, like İ), fine for code and chat.
    const text = nodes.map((n) => n.data).join("").toLowerCase();
    // The text node holding character `off` of the element, and where in it; an end may sit at a node's very end.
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

/** A find bar: the text, which match of how many, previous / next and close. Enter steps forward, Shift+Enter back; Escape
 * closes it from inside it, or from anywhere with `escapeAnywhere` (no dialog or menu up). */
export function FindBar({
  className,
  label,
  query,
  onQuery,
  hits,
  onStep,
  onClose,
  inputRef,
  icon,
  escapeAnywhere,
  filters,
}: {
  className: string;
  label: string;
  query: string;
  onQuery: (q: string) => void;
  hits?: { i: number; n: number };
  onStep: (back: boolean) => void;
  onClose: () => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  icon?: ReactNode;
  escapeAnywhere?: boolean;
  /** What the search looks through, right of the box. */
  filters?: ReactNode;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!escapeAnywhere) return;
    const onKey = (e: KeyboardEvent) => {
      // A panel with its own find (the agent chat) keeps Escape while the focus is in it.
      if (e.key !== "Escape" || document.querySelector("[role=dialog], [role=menu]") || (e.target as HTMLElement).closest?.("[data-find]")) return;
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [escapeAnywhere]);
  return (
    <div className={`find-bar ${className}`} role="search" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onClose())}>
      {icon}
      <input
        ref={inputRef}
        className="input"
        autoFocus
        aria-label={label}
        placeholder={label}
        data-no-mic
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => e.key === "Enter" && !composing(e) && (e.preventDefault(), onStep(e.shiftKey))}
      />
      {filters}
      <span className="faint find-count">{query && hits ? (hits.n ? `${hits.i + 1}/${hits.n}` : "0/0") : ""}</span>
      <button type="button" className="btn btn-sm btn-icon" aria-label={t("Previous match")} data-tip={t("Previous (Shift+Enter)")} disabled={hits?.n === 0} onClick={() => onStep(true)}>
        <Icon name="chevronUp" size={12} />
      </button>
      <button type="button" className="btn btn-sm btn-icon" aria-label={t("Next match")} data-tip={t("Next (Enter)")} disabled={hits?.n === 0} onClick={() => onStep(false)}>
        <Icon name="chevronDown" size={12} />
      </button>
      <button type="button" className="btn btn-sm btn-icon" aria-label={t("Close find")} data-tip={t("Close (Esc)")} onClick={onClose}>
        <Icon name="close" size={11} />
      </button>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/** A whole pane with nothing to show yet: icon, title, a line of help and the action that fills it. */
/** A page's placeholder; `busy` while what it waits for is being made (a pull request opening), a spinner in place of the icon. */
export function EmptyState({ icon, title, children, action, busy }: { icon: string; title: ReactNode; children?: ReactNode; action?: ReactNode; busy?: boolean }) {
  return (
    <div className="empty-state" aria-busy={busy || undefined}>
      <span className="empty-state-icon" aria-hidden="true">
        {busy ? <span className="spinner" /> : <Icon name={icon} size={22} />}
      </span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** A word over a list's rows, then what to do about it: something it couldn't read, or with `icon`, something else. */
export const ListNote = ({ text, icon, children }: { text: string; icon?: string; children?: ReactNode }) => (
  <div className="list-note" role="status">
    <Icon name={icon ?? "alert"} size={13} className={icon ? undefined : "c-warn"} />
    <span>{text}</span>
    {children}
  </div>
);

/** A list's first load: what it waits for, then grey bars where its rows will be. */
export const ListLoading = ({ text }: { text: string }) => (
  <>
    <p className="tk-sync"><span className="spinner" />{text}</p>
    {[78, 64, 70, 82, 58, 74, 66].map((w, i) => (
      <span key={i} className="tk-skel" aria-hidden="true"><i /><i /><i style={{ width: `${w}%` }} /></span>
    ))}
  </>
);

export function Loading() {
  return (
    <div className="empty">
      <span className="spinner" />
    </div>
  );
}

/** The languages AI writes in, by their own names. */
export const LANGS = Object.entries(NAMES).map(([value, label]) => ({ value, label }));

// Getters: a label is translated when a screen reads it, not when this module loads.
/** What commit messages, pull requests and tickets can be written in: Spoken follows the last voice dictation. */
export const WRITE_LANGS = [...LANGS, { value: "spoken", get label() { return t("Spoken"); } }];

/** Release notes can also follow the template: one version per language it asks for. */
export const RELEASE_LANGS = [...LANGS, { value: "template", get label() { return t("Template base"); } }];

/** `options` for a project's language `value`, with the row that shows while none is picked: AI's first text there asks. */
export const orAsked = (options: { value: string; label: string }[], value: string | undefined) => (value ? options : [{ value: "", label: t("Asked the first time") }, ...options]);

/** Languages to pick one of, as cards. `hint`: a few words on one of them. */
export function LangCards({ value, options, onChange, hint }: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; hint?: { on: string; text: string } | null | "" }) {
  return (
    <div role="radiogroup" aria-label={t("Language")} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 8 }}>
      {options.map((l) => (
        <button key={l.value} type="button" className="radio-card" role="radio" aria-checked={l.value === value} onClick={() => onChange(l.value)}>
          <span className="radio-dot" />
          <span className="grow" lang={l.value}>{l.label}</span>
          {hint && hint.on === l.value && <span className="faint" style={{ fontSize: 12 }}>{hint.text}</span>}
        </button>
      ))}
    </div>
  );
}

const tagLabel = (): Record<string, string> => ({ next: t("release|Next"), hotfix: t("Hotfix"), released: t("Released") });

export function releaseTagLabel(tag: string) {
  return tagLabel()[tag] ?? tag;
}

export function initials(name: string) {
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export function ago(iso?: string | null) {
  if (!iso) return "";
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return "";
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 45) return t("just now");
  if (s < 3600) return t("{n} min ago", { n: Math.round(s / 60) });
  if (s < 86400) return t("{n} h ago", { n: Math.round(s / 3600) });
  if (s < 86400 * 2) return t("yesterday");
  if (s < 86400 * 30) return tn(Math.round(s / 86400), "{n} day ago", "{n} days ago");
  return new Date(at).toLocaleDateString(locale(), { month: "short", day: "numeric", year: "numeric" });
}

// A link's text can be a picture: [![alt](src)](href).
// Every span has a length cap: a comment of nothing but `[`, `**` or backticks, never closed, makes each opener scan the
// rest of the text, and the time grows with the square of its length (65 000 `[` took 2 s, `[a](` repeated far longer).
const INLINE = /(`[^`]{1,2000}`)|\*\*(.{1,2000}?)\*\*|~~(.{1,2000}?)~~|(!?)\[(!\[[^\]]{0,500}\]\([^)\s]{1,2000}(?:\s[^)]{0,2000})?\)|[^\]]{0,500})\]\(([^)\s]{1,2000})(?:\s[^)]{0,2000})?\)|((?:https?|file):\/\/[^\s<>)]{0,2000}[^\s<>).,;:!?])|(?<![\w*])[*_](?![\s*_])(.{1,2000}?)[*_](?![\w*])/g;
const PICTURE = /^!\[([^\]]*)\]\(([^)\s]+)/;
const TAG = /<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>/i;
// Code spans first, so a tag inside one stays text.
const CODE_OR_TAG = new RegExp(`(\`[^\`]+\`)|${TAG.source}`, "gi");

/** Inline Markdown: `code`, **bold**, *italic*, ~~strike~~ and links. With `html`, also pictures and GitHub's inline HTML. */
export function inline(s: string, key?: string, html: Media = false): ReactNode {
  if (html === true && TAG.test(s)) {
    // Tags stay raw, the Markdown between them becomes parts the HTML holds.
    const parts: Part[] = [];
    let last = 0;
    for (const m of s.matchAll(CODE_OR_TAG)) {
      parts.push(inline(s.slice(last, m.index), undefined, true), m[1] ? <code>{m[1].slice(1, -1)}</code> : { raw: m[0] });
      last = m.index + m[0].length;
    }
    parts.push(inline(s.slice(last), undefined, true));
    return <span key={key}>{weave(parts, "")}</span>;
  }
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of s.matchAll(INLINE)) {
    out.push(s.slice(last, m.index));
    const [, code, bold, strike, bang, label, href, url, em] = m;
    const j = m.index;
    if (code) out.push(<FileLink key={j} to={code.slice(1, -1)} code><code>{code.slice(1, -1)}</code></FileLink>);
    else if (bold) out.push(<strong key={j}>{inline(bold, undefined, html)}</strong>);
    else if (strike) out.push(<s key={j}>{inline(strike, undefined, html)}</s>);
    else if (href && bang && html) out.push(<Fragment key={j}>{picture({ src: href, alt: label })}</Fragment>);
    else if (href) {
      const pic = PICTURE.exec(label);
      // Without `html` a linked picture shows its alt text, not a second link inside the first.
      const body = pic ? (html ? picture({ src: pic[2], alt: pic[1] }) : pic[1] || href) : label ? inline(label, undefined, html) : href;
      out.push(<Fragment key={j}>{link(href, body)}</Fragment>);
    } else if (url) out.push(<Fragment key={j}>{link(url, url)}</Fragment>);
    else out.push(<em key={j}>{inline(em, undefined, html)}</em>);
    last = j + m[0].length;
  }
  out.push(s.slice(last));
  return <span key={key}>{out}</span>;
}

/** A picture from the web, or one the screen's host loads with the sign-in; see `Picture`. */
function picture({ src, ...rest }: { src: string | null; alt?: string; [attr: string]: unknown }) {
  return src ? createElement(Picture, { ...rest, src }) : (rest.alt as string) || null;
}

/** Raw HTML, or a Markdown part already made into React. */
type Part = ReactNode | { raw: string };
const isRaw = (p: Part): p is { raw: string } => typeof p === "object" && p !== null && "raw" in p;

// The tags GitHub keeps in Markdown, without its form inputs. Any other tag is left out and what it holds is still
// read through this list, as GitHub does: an unclosed <math> must not hide the rest.
const TAGS = new Set("a abbr b bdo blockquote br caption cite code dd del details dfn div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p picture pre q rp rt ruby s samp small span strong sub summary sup table tbody td tfoot th thead time tr ul var wbr".split(" "));
// Dropped with everything in them (the tagfilter already makes most of them text).
const DROP = new Set(["script", "style", "template"]);
// The attributes kept, by their React name. No style, class, id or event handler.
const ATTRS = new Map(Object.entries({ align: "align", alt: "alt", title: "title", width: "width", height: "height", colspan: "colSpan", rowspan: "rowSpan", start: "start", dir: "dir", lang: "lang" }));
const TABLE_PARTS = new Set(["TABLE", "THEAD", "TBODY", "TFOOT", "TR"]);
// GFM's tagfilter: these show as text, as on GitHub. Read as tags, an unclosed <style> would swallow the rest.
const TAGFILTER = /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?![\w-]))/gi;

/** Raw HTML and Markdown parts read as one document, so a <details> opened in one part holds the next ones, then rebuilt
 * as React from the tags and attributes GitHub allows. Never set as innerHTML. */
function weave(parts: Part[], sep: string): ReactNode {
  // A per-read token: a <gnx-md> written in the text itself is no placeholder.
  const token = Math.random().toString(36).slice(2);
  const src = parts.map((p, n) => (isRaw(p) ? p.raw.replace(TAGFILTER, "&lt;") : `<gnx-md n="${n}" t="${token}"></gnx-md>`)).join(sep);
  // A DOMParser document is inert: no script runs and no picture loads while it is read.
  const body = new DOMParser().parseFromString(src, "text/html").body;
  const tree = (n: Node): ReactNode => {
    if (n.nodeType === Node.TEXT_NODE) return TABLE_PARTS.has(n.parentNode!.nodeName) && !n.nodeValue!.trim() ? null : n.nodeValue;
    if (n.nodeType !== Node.ELEMENT_NODE) return null;
    const el = n as Element;
    const tag = el.localName;
    if (tag === "gnx-md" && el.getAttribute("t") === token) return parts[Number(el.getAttribute("n"))] as ReactNode;
    if (DROP.has(tag)) return null;
    const kids = Array.from(el.childNodes, tree);
    if (!TAGS.has(tag)) return createElement(Fragment, null, ...kids);
    if (tag === "a") return link(el.getAttribute("href"), createElement(Fragment, null, ...kids));
    const props: Record<string, unknown> = {};
    for (const a of Array.from(el.attributes)) if (ATTRS.has(a.name)) props[ATTRS.get(a.name)!] = a.value;
    if (tag === "img") return picture({ ...props, src: el.getAttribute("src") });
    if (tag === "details") props.open = el.hasAttribute("open");
    return createElement(tag, props, ...kids);
  };
  return createElement(Fragment, null, ...Array.from(body.childNodes, tree));
}

const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const BLOCK = /^(#{1,6}\s|```|\s*[-*]\s|\s*\d+[.)]\s|>|\s*\||\s*(-{3,}|\*{3,})\s*$)/;
// GitHub's HTML blocks, up to the next blank line: a line opening or closing one of these tags (it also ends a
// paragraph), or a line that is one tag alone.
const HTML_BLOCK = /^ {0,3}<\/?(address|article|aside|blockquote|center|dd|details|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)(\s|\/?>|$)/i;
const HTML_LINE = new RegExp(`^ {0,3}${TAG.source}\\s*$`, "i");
/** A list item's line: its indent, then its bullet or number. */
const LIST_ITEM = /^(\s*)([-*]|\d+[.)])\s+/;

/** `kids`: the lists nested in it. */
const item = (t: string, j: number, html: Media, className?: string, notch?: ReactNode, kids?: ReactNode[]) => {
  const task = /^\[([ xX])\]\s+(.*)$/.exec(t);
  return (
    <li key={j} className={className}>
      {notch}
      {task ? <><input type="checkbox" checked={task[1] !== " "} disabled aria-readonly /> {inline(task[2], undefined, html)}</> : inline(t, undefined, html)}
      {kids}
    </li>
  );
};

/** A fenced code block under its language and a copy button, in syntax colors once the worker sends them. The rows
 *  `added` picks are tinted green, `notches` (by row) mark what was removed above them. */
function CodeBlock({ lang, text, added, notches }: { lang: string; text: string; added?: (row: number) => boolean; notches?: ReactNode[] }) {
  const hunks = useMemo(() => [{ header: "", oldStart: 1, newStart: 1, lines: text.split("\n").map((t) => ({ kind: " " as const, text: t })) }], [text]);
  // The text the colors are for: a reply still coming keeps the colored previous version until the new colors land.
  const shown = useTokens(`code.${lang}`, hunks);
  const rows = shown.hunks[0].lines;
  return (
    <div className="code-block">
      <div className="code-head">
        <span className="ellipsis">{lang || t("code")}</span>
        <button type="button" className="btn btn-ghost code-copy" aria-label={t("Copy the code")} data-tip={t("Copy")} onClick={() => copyToClipboard(text)}>
          <Icon name="copy" size={12} />
        </button>
      </div>
      <pre className="pre">
        {rows.map((r, j) => {
          // Not `code()`: its colour swatches would take "#1234" in a log for a colour.
          const row = shown.tokens?.[0]?.[j]?.map(([t, cls], k) => (cls ? <span key={k} className={cls}>{t}</span> : t)) ?? r.text;
          const end = j < rows.length - 1 && "\n";
          // A block, so the tint spans the whole row; its line break inside it, else it adds an empty row.
          return added?.(j) ? <span key={j} className="md-add">{notches?.[j]}{row}{end}</span> : <Fragment key={j}>{notches?.[j]}{row}{end}</Fragment>;
        })}
      </pre>
    </div>
  );
}

// A picture or HTML in Markdown, hidden until the project allows them.
export const MEDIA = /!\[[^\]]*\]\(|<\/?[a-z][\w-]*[\s/>]/i;
export const PICTURES = /!\[[^\]]*\]\(/;

/** What Markdown loads: nothing, pictures only (trackers whose Markdown has no HTML), or pictures and GitHub's HTML. */
export type Media = boolean | "pictures";

/** Asks before a pull request's or ticket's pictures load; `onShow` remembers it for the project. */
export function MediaAsk({ onShow, html = true }: { onShow: () => void; html?: boolean }) {
  return (
    <div className="row media-ask">
      <Icon name="image" size={14} className="faint" />
      <span className="grow">{html ? t("Pictures and HTML are hidden.") : t("Pictures are hidden.")} {t("Pictures load from the sites that host them, which see your IP address.")}</span>
      <button className="btn btn-sm" onClick={onShow}>{t("Show for this project")}</button>
    </div>
  );
}

// A picture in Markdown or an <img>.
const ANY_PICTURE = /!\[[^\]]*\]\(|<img\s/i;

/** A Markdown file's diff, by line of its new text from 0: the lines added, and each text removed just before line `at`. */
export type MdDiff = { added: Set<number>; removed: { at: number; text: string }[] };

/** What `hunks` changed in a Markdown file. None for a new or deleted file: all green, or one notch holding it all,
 *  would show nothing. */
function mdDiff(hunks: Hunk[] | undefined): MdDiff | undefined {
  const all = (kind: string) => hunks!.every((h) => h.lines.every((l) => l.kind === kind));
  if (!hunks?.length || all("+") || all("-")) return undefined;
  const diff: MdDiff = { added: new Set(), removed: [] };
  for (const h of hunks) {
    // "+4,0": no line on the new side, the removed ones sat after line 4.
    let n = h.newStart - (/ \+\d+,0 /.test(h.header) ? 0 : 1);
    h.lines.forEach((l, k) => {
      if (l.kind !== "-") {
        if (l.kind === "+") diff.added.add(n);
        n++;
      } else if (h.lines[k - 1]?.kind === "-") diff.removed[diff.removed.length - 1].text += `\n${l.text}`;
      else diff.removed.push({ at: n, text: l.text });
    });
  }
  // Blank lines around a removed text show nothing; removed blank lines alone get no notch.
  diff.removed = diff.removed.map((c) => ({ ...c, text: c.text.replace(/^\s*\n|\n\s*$/g, "") })).filter((c) => c.text.trim());
  return diff;
}

/** A Markdown file rendered, its own pictures loaded by `load` (`id` tells apart two files' pictures of the same name).
 * Like a pull request's, none show until project `pid` allows them. What `hunks` (its diff) added is tinted green, a red
 * notch in the margin marks what it removed. */
export function MarkdownDoc({ pid, id, text, load, hunks }: { pid: string; id: string; text: string; load: (src: string) => Promise<string>; hunks?: Hunk[] }) {
  const prefs = useProjectPrefs(pid);
  // `id` names everything `load` reads from.
  const pictures = useMemo(() => ({ key: id, hidden: !prefs.dialogs.prMedia, load }), [id, prefs.dialogs.prMedia]); // eslint-disable-line react-hooks/exhaustive-deps
  const diff = useMemo(() => mdDiff(hunks), [hunks]);
  // Relative: the notches of removed text line up in its left padding.
  return (
    <article style={{ position: "relative", maxWidth: "var(--md-width, 760px)", margin: "0 auto", padding: "24px 24px 48px", fontFamily: "var(--sans)", fontSize: 14, lineHeight: 1.6 }}>
      {!prefs.dialogs.prMedia && ANY_PICTURE.test(text) && <MediaAsk html={false} onShow={() => prefs.setDialogs({ prMedia: true })} />}
      <PictureSource.Provider value={pictures}>
        <Markdown text={text} html diff={diff} />
      </PictureSource.Provider>
    </article>
  );
}

/** Where a picture link of the Markdown file at `file` points in the repository: next to the file, or from the root with
 * a leading "/", as on GitHub. Undefined for a web link or one that climbs out of the repository. */
export function repoPath(file: string, src: string): string | undefined {
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(src)) return undefined;
  let link = src.replace(/[?#].*$/, "");
  try {
    link = decodeURIComponent(link);
  } catch {
    // A stray "%" stays as written.
  }
  const parts = link.startsWith("/") ? [] : file.split("/").slice(0, -1);
  for (const p of link.split("/")) {
    if (p === "..") {
      if (!parts.pop()) return undefined;
    } else if (p && p !== ".") parts.push(p);
  }
  return parts.join("/") || undefined;
}

const COMMENT = /<!--[\s\S]*?-->/g;
const newlines = (s: string) => s.split("\n").length - 1;

/** A line of `src` as a line of `src` once its comments are dropped: a comment over several lines joins them. */
function commentless(src: string): (n: number) => number {
  // The lines a comment joins to the one above.
  const joined: number[] = [];
  for (const m of src.matchAll(COMMENT)) {
    const at = newlines(src.slice(0, m.index));
    for (let j = 1; j <= newlines(m[0]); j++) joined.push(at + j);
  }
  return (n) => n - joined.filter((j) => j <= n).length;
}

const CUT_LINES = 12;

/** A red notch in the margin where the texts `cut` were removed; they show in its tooltip, on hover or keyboard focus. */
function Notch({ cut }: { cut: string[] }) {
  const lines = cut.join("\n\n").split("\n");
  const text = lines.length > CUT_LINES ? `${lines.slice(0, CUT_LINES).join("\n")}\n… ${tn(lines.length - CUT_LINES, "{n} more line", "{n} more lines")}` : lines.join("\n");
  return <button type="button" className="md-del" data-tip={text} aria-label={t("Removed: {text}", { text })} />;
}

/** `html`: pictures and the HTML GitHub allows, which load from the web, so only where the user allowed them;
 * `"pictures"` keeps any HTML as text.
 * `breaks`: a line break in a paragraph stays one, as in GitHub's pull requests and comments.
 * `diff`: what changed in `text`. Blocks with an added line are tinted green; a removed text gets a notch in the next
 * block that can hold one. */
// Memo: an agent log redraws every reply when a line arrives; only new text is parsed again.
export const Markdown = memo(function Markdown({ text, html = false, breaks = false, diff }: { text: string; html?: Media; breaks?: boolean; diff?: MdDiff }) {
  // Redrawn on a language change: its code blocks and notches hold interface text.
  useLang();
  const blocks: Part[] = [];
  const src = text.replace(/\r/g, "");
  // PR templates leave <!-- hints --> behind.
  const lines = src.replace(COMMENT, "").split("\n");
  const at = diff ? commentless(src) : (n: number) => n;
  const added = new Set(diff ? [...diff.added].map(at) : []);
  const removed = (diff?.removed ?? []).map((c) => ({ ...c, at: at(c.at) }));
  // The class of the block made of lines `from` to `to`, when one of them was added.
  const add = (from: number, to = from + 1) => {
    for (let k = from; k < to; k++) if (added.has(k)) return "md-add";
  };
  // The removed texts before line `to` not placed yet; blocks take them in order.
  let placed = 0;
  const take = (to: number) => {
    const from = placed;
    while (placed < removed.length && removed[placed].at < to) placed++;
    return removed.slice(from, placed);
  };
  const cut = (to: number) => {
    const c = take(to);
    return c.length > 0 && <Notch cut={c.map((x) => x.text)} />;
  };
  let i = 0;
  // The list whose first item is line `i`, the items indented under an item nested in it; `i` ends past it. An item of
  // the other kind (bullets, numbers) at its depth, or one further left, starts another list.
  const list = (): ReactNode => {
    const first = LIST_ITEM.exec(lines[i])!;
    const depth = first[1].length;
    const ordered = /\d/.test(first[2]);
    const items: { at: number; text: string; className?: string; notch: ReactNode; kids: ReactNode[] }[] = [];
    while (i < lines.length) {
      const m = LIST_ITEM.exec(lines[i]);
      if (!m || m[1].length < depth) break;
      if (m[1].length > depth) {
        items[items.length - 1].kids.push(list());
        continue;
      }
      if (/\d/.test(m[2]) !== ordered) break;
      const at = i++;
      items.push({ at, text: lines[at].slice(m[0].length), className: add(at), notch: cut(at + 1), kids: [] });
    }
    const lis = items.map((x) => item(x.text, x.at, html, x.className, x.notch, x.kids));
    return ordered ? <ol key={i}>{lis}</ol> : <ul key={i}>{lis}</ul>;
  };
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) {
      i++;
      continue;
    }
    // A link reference (a destination, then maybe a quoted title), or the [//]: # (comment) trick: GitHub shows neither.
    // "[WARN]: disk almost full" is no reference, and stays text.
    if (/^ {0,3}\[[^\]]+\]:\s*(?:<[^>]*>|\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/.test(l)) {
      i++;
      continue;
    }
    if (html === true && (HTML_BLOCK.test(l) || HTML_LINE.test(l))) {
      // shortcut: an added HTML block is not tinted (its tags may open in one block and close in another); wrap it if missed.
      const raw: string[] = [];
      while (i < lines.length && lines[i].trim()) raw.push(lines[i++]);
      blocks.push({ raw: raw.join("\n") });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) {
      blocks.push(createElement(`h${h[1].length}`, { key: i, className: add(i) }, cut(i + 1), inline(h[2], "h", html)));
      i++;
      continue;
    }
    if (l.startsWith("```")) {
      const lang = l.slice(3).trim().split(/\s/)[0];
      const code: string[] = [];
      const s = ++i;
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      i++;
      blocks.push(<CodeBlock key={i} lang={lang} text={code.join("\n")} added={(j) => added.has(s + j)} notches={code.map((_, j) => cut(s + j + 1))} />);
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) {
      blocks.push(<hr key={i} />);
      i++;
      continue;
    }
    if (l.startsWith(">")) {
      const quote: string[] = [];
      const s = i;
      while (i < lines.length && lines[i].startsWith(">")) quote.push(lines[i++].replace(/^>\s?/, ""));
      const inner = diff && { added: new Set([...added].map((k) => k - s)), removed: take(i).map((c) => ({ ...c, at: c.at - s })) };
      blocks.push(<blockquote key={i}><Markdown text={quote.join("\n")} html={html} breaks={breaks} diff={inner} /></blockquote>);
      continue;
    }
    if (l.trim().startsWith("|") && TABLE_SEP.test(lines[i + 1] ?? "")) {
      const head = cells(l);
      const s = i;
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]));
      blocks.push(
        <div key={i} className="adf-table">
          <table>
            <thead><tr className={add(s)}>{head.map((c, j) => <th key={j}>{j === 0 && cut(s + 1)}{inline(c, undefined, html)}</th>)}</tr></thead>
            <tbody>
              {rows.map((r, k) => {
                const notch = cut(s + 3 + k);
                return <tr key={k} className={add(s + 2 + k)}>{head.map((_, j) => <td key={j}>{j === 0 && notch}{inline(r[j] ?? "", undefined, html)}</td>)}</tr>;
              })}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (LIST_ITEM.test(l)) {
      blocks.push(list());
      continue;
    }
    // The first line goes in whatever it starts: a "|" row with no "|---|" under it is no table, and would loop forever.
    const s = i;
    const para: string[] = [lines[i++]];
    while (i < lines.length && lines[i].trim() && !BLOCK.test(lines[i]) && !(html === true && HTML_BLOCK.test(lines[i]))) para.push(lines[i++]);
    blocks.push(<p key={i} className={add(s, i)}>{cut(i)}{breaks ? para.map((t, k) => <Fragment key={k}>{k > 0 && <br />}{inline(t, undefined, html)}</Fragment>) : inline(para.join(" "), "p", html)}</p>);
  }
  // Removed at the very end: after the last block.
  const end = cut(Infinity);
  if (end) blocks.push(<div key="end">{end}</div>);
  return <div className="md">{blocks.some(isRaw) ? weave(blocks, "\n") : (blocks as ReactNode[])}</div>;
});
