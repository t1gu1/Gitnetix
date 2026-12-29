import { useEffect, useSyncExternalStore } from "react";

import type { Attachment } from "../components/AgentLog";

/** What was typed and attached in an agent's prompt box, not sent yet; `form` holds a dialog's other fields. */
interface Draft {
  text: string;
  files: Attachment[];
  form?: object;
  /** How many times its text was set. */
  edits: number;
}

const EMPTY: Draft = { text: "", files: [], edits: 0 };
// This run's drafts; each is read from disk the first time its box shows.
const mem = new Map<string, Draft>();
// Every box showing a draft redraws when it changes.
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const changed = () => listeners.forEach((l) => l());

// IndexedDB, not the app config: files keep their contents, so a pasted screenshot is still there after a restart.
let db: Promise<IDBDatabase> | undefined;
function store(mode: IDBTransactionMode) {
  db ??= new Promise((ok, fail) => {
    const r = indexedDB.open("gnx-drafts", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("drafts");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
  return db.then((d) => d.transaction("drafts", mode).objectStore("drafts"));
}

const read = (s: IDBObjectStore, key: string) =>
  new Promise<unknown>((ok, fail) => {
    const r = s.get(key);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });

// Each part apart: a keystroke rewrites the text alone, not the attached images.
const PART = { text: "t", files: "f", form: "o" } as const;

async function load(key: string): Promise<Draft> {
  const s = await store("readonly");
  const [text, files, form] = await Promise.all([read(s, `t ${key}`), read(s, `f ${key}`), read(s, `o ${key}`)]);
  return { text: typeof text === "string" ? text : "", files: Array.isArray(files) ? files : [], form: form && typeof form === "object" ? form : undefined, edits: 0 };
}

// Empty text, no files or no form: nothing kept.
function save(k: string, v: unknown) {
  store("readwrite")
    .then((s) => (v === undefined || (v as { length?: number }).length === 0 ? s.delete(k) : s.put(v, k)))
    .catch(() => {
      /* drafts only: the box still works, it just forgets on restart */
    });
}

/** The texts Ctrl+Z goes back to and Ctrl+Shift+Z forward to, for this run only. `typed`: the last change added (1) or removed (-1)
 * one letter, at time `at`; 0 for any other change. */
const steps = new Map<string, { past: string[]; future: string[]; typed: number; at: number }>();

/** What going from `from` to `to` adds and removes, and where that ends in `to`. */
function change(from: string, to: string) {
  const short = Math.min(from.length, to.length);
  let start = 0;
  while (start < short && from[start] === to[start]) start++;
  let tail = 0;
  while (tail < short - start && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++;
  return { added: to.length - start - tail, removed: from.length - start - tail, end: to.length - tail };
}

/** Keeps `was` as a step before `text` takes its place. Letters typed, or erased, less than half a second apart are one step. */
function remember(key: string, was: string, text: string) {
  if (was === text) return;
  const { past, typed: before, at } = steps.get(key) ?? { past: [], typed: 0, at: 0 };
  const { added, removed } = change(was, text);
  const typed = added + removed === 1 ? added - removed : 0;
  const same = typed !== 0 && typed === before && Date.now() - at < 500;
  steps.set(key, { past: same ? past : [...past, was].slice(-100), future: [], typed, at: Date.now() });
}

/** The draft under `key` right now, read outside a render (work ending after its dialog closed). */
export const draftOf = (key: string): Draft | undefined => mem.get(key);

/** What changes the draft under `key`, from its box or once that box is gone: work ending later writes to the draft it was
 * started from. */
export function draftBox<F extends object = never>(key: string) {
  const now = () => mem.get(key) ?? EMPTY;
  const update = (next: Partial<Omit<Draft, "edits">>, undoing = false) => {
    const was = now();
    if (next.text !== undefined && !undoing) remember(key, was.text, next.text);
    mem.set(key, { ...was, ...next, edits: was.edits + ("text" in next ? 1 : 0) });
    for (const p of Object.keys(next) as (keyof typeof PART)[]) if (next[p] !== was[p]) save(`${PART[p]} ${key}`, next[p]);
    changed();
  };
  return {
    setText: (t: string | ((was: string) => string)) => update({ text: typeof t === "function" ? t(now().text) : t }),
    setFiles: (files: Attachment[]) => update({ files }),
    setForm: (form: F | undefined | ((was: F | undefined) => F | undefined)) => update({ form: typeof form === "function" ? form(now().form as F | undefined) : form }),
    /** Takes the text one step back, or forward again with `redo`, whoever changed it: typing, a past message, a send.
     * Answers where the caret goes, or nothing when no step is left. */
    undo: (redo = false) => {
      const s = steps.get(key);
      const text = (redo ? s?.future : s?.past)?.pop();
      if (!s || text === undefined) return;
      const was = now().text;
      (redo ? s.past : s.future).push(was);
      s.typed = 0;
      update({ text }, true);
      return change(was, text).end;
    },
    /** Takes out what was sent, `text` with its form and `files` files, but not what was typed or attached meanwhile. */
    sent: (text: string, files = 0) => update({ ...(now().text.trim() === text.trim() && { text: "", form: undefined }), ...(now().files.length === files && { files: [] }) }),
    /** What puts in a text that takes a while to write, unless the box was typed in, sent or cancelled meanwhile. */
    later: () => {
      const { edits } = now();
      return (text: string) => now().edits === edits && update({ text });
    },
  };
}

/** The draft under `key` (a project's branch, or a dialog): it stays when its box goes away, across pages, projects and restarts. */
export function useDraft<F extends object = never>(key: string) {
  const d = useSyncExternalStore(subscribe, () => mem.get(key)) ?? EMPTY;
  useEffect(() => {
    if (mem.has(key)) return;
    load(key).then(
      (loaded) => {
        // Typed into before it loaded: what was typed stays.
        if (mem.has(key)) return;
        mem.set(key, loaded);
        changed();
      },
      () => {},
    );
  }, [key]);
  // `key` as of this render: a send finishing after a branch switch clears the branch it was sent from.
  return { text: d.text, files: d.files, form: d.form as F | undefined, ...draftBox<F>(key) };
}
