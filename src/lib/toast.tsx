import { useSyncExternalStore } from "react";

import { copyText, isLocal } from "../api/transport";
import { Icon } from "../components/Icon";
import { t } from "../i18n";

type Kind = "info" | "ok" | "error" | "busy";
export interface Toast {
  id: number;
  text: string;
  kind: Kind;
  /** A busy toast's project: the engine's news about the work running there shows in it. */
  projectId?: string;
  /** Playing its exit animation, removed right after. */
  leaving?: boolean;
  action?: ToastAction;
  /** What it is about, so that it goes once that moves on (`forget`). */
  of?: string;
}
/** A toast's button. Pressed, the toast goes. */
export interface ToastAction {
  label: string;
  run: () => void;
}

let toasts: Toast[] = [];
/** The toasts on screen, the oldest first. */
export const shown = () => toasts;
let next = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
/** Length of the .toast[data-leaving] animation. */
const LEAVE_MS = 220;
// An error stays until clicked: it may come while the user looks elsewhere, and says what to do next.
const shownFor = (kind: Kind) => (kind === "error" ? Infinity : 4000);
/** With a button: long enough to read it and reach for it. */
const ACTION_MS = 12_000;
/** Errors on screen at once: past it, the oldest goes. */
const MAX_ERRORS = 4;

function dismiss(id: number) {
  if (!toasts.some((t) => t.id === id && !t.leaving)) return;
  toasts = toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  emit();
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  }, LEAVE_MS);
}

/** Dismisses `id` in `ms`, but not under the pointer or the focus. */
function dismissIn(id: number, ms: number) {
  if (Number.isFinite(ms)) setTimeout(() => (document.querySelector(`[data-toast="${id}"]:is(:hover, :focus-within)`) ? dismissIn(id, 1000) : dismiss(id)), ms);
}

function edit(id: number, change: Partial<Toast>) {
  toasts = toasts.map((t) => (t.id === id ? { ...t, ...change } : t));
  emit();
}

/** `list` with room for one more error, `text`: the same one already there goes, then the oldest. */
export function makeRoom(list: Toast[], text: string): Toast[] {
  const left = list.filter((t) => t.kind !== "error" || t.text !== text);
  const errors = left.filter((t) => t.kind === "error");
  const out = errors.slice(0, Math.max(0, errors.length + 1 - MAX_ERRORS));
  return left.filter((t) => !out.includes(t));
}

/** `ms` Infinity: it stays until clicked. `of`: what it is about, for an error what failed: trying it again takes it away (`forget`). */
export function toast(text: string, kind: Exclude<Kind, "busy"> = "info", ms?: number, { action, of }: { action?: ToastAction; of?: string } = {}) {
  const id = next++;
  toasts = [...(kind === "error" ? makeRoom(toasts, text) : toasts), { id, text, kind, action, of }];
  emit();
  dismissIn(id, ms ?? (action && kind !== "error" ? ACTION_MS : shownFor(kind)));
}

/** `of` is tried again, or moved on: what was said about it goes, not the work under way. */
export function forget(of: string) {
  for (const t of toasts) if (t.kind !== "busy" && t.of === of) dismiss(t.id);
}

/** An error the page itself shows: no toast repeats it. */
export function shownElsewhere(text: string) {
  if (!text || !toasts.some((t) => t.kind === "error" && t.text === text)) return;
  toasts = toasts.filter((t) => t.kind !== "error" || t.text !== text);
  emit();
}

/**
 * A toast with a spinner, kept while work runs: `say` changes its text, `end` turns it into how it went
 * (no text: it just goes), with a button if there is one. The error the same work left before goes.
 */
export function progress(text: string, projectId?: string) {
  const id = next++;
  forget(text);
  toasts = [...toasts, { id, text, kind: "busy", projectId, of: text }];
  emit();
  return {
    say: (t: string) => edit(id, { text: t }),
    end: (t?: string, kind: "ok" | "error" = "ok", action?: ToastAction) => {
      if (!t) return dismiss(id);
      if (kind === "error") toasts = makeRoom(toasts, t);
      // Done, it stays when the same work runs again: its button takes back this run, not the next.
      edit(id, { text: t, kind, action, of: kind === "error" ? text : undefined });
      dismissIn(id, action && kind === "ok" ? ACTION_MS : shownFor(kind));
    },
  };
}

/** Show `text` in the busy toast of the work running in `projectId`; false when there is none. */
export function sayIn(projectId: string, text: string) {
  const t = toasts.filter((x) => x.kind === "busy" && x.projectId === projectId).pop();
  if (t) edit(t.id, { text });
  return !!t;
}

/** Puts `text` on the clipboard, without a toast. The desktop app writes it itself: WebKitGTK takes a write only while a
 * click is handled, so one made after a wait (a sign-in code, dictated words) did nothing. */
export function writeClipboard(text: string): Promise<void> {
  if (isLocal) return copyText(text);
  return navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error(t("this page can't reach the clipboard")));
}

/** Puts `text` on the clipboard and says how it went: `said`, for `ms`, when it's there. True when it's there. */
export function copyToClipboard(text: string, said = t("Copied"), ms?: number) {
  return writeClipboard(text).then(
    () => (toast(said, "ok", ms), true),
    (e) => (toast(t("Could not copy: {error}", { error: e instanceof Error ? e.message : String(e) }), "error"), false),
  );
}

export function Toasts() {
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    shown,
  );
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((x) => (
        // A busy toast stays until its work is done. A click that ends a text selection keeps it: an error's text gets copied.
        <div key={x.id} data-toast={x.id} className={`toast ${x.kind}`} data-leaving={x.leaving || undefined} onClick={() => x.kind !== "busy" && window.getSelection()?.isCollapsed !== false && dismiss(x.id)}>
          {x.kind === "busy" ? <span className="spinner" /> : x.kind !== "info" && <Icon name={x.kind === "ok" ? "check" : "alert"} size={13} stroke={2} />}
          <span className="toast-text">{x.text}</span>
          {x.action && (
            <button
              className="btn btn-sm"
              onClick={(e) => {
                e.stopPropagation();
                // Pressed again on its way out: done already.
                if (!x.leaving) x.action!.run();
                dismiss(x.id);
              }}
            >
              {x.action.label}
            </button>
          )}
          {x.kind === "error" && (
            <button
              className="btn btn-icon btn-sm"
              aria-label={t("Close")}
              onClick={(e) => {
                e.stopPropagation();
                dismiss(x.id);
              }}
            >
              <Icon name="close" size={11} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
