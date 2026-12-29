import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import { useConfig, useProjects, useReorderProjects } from "../api/hooks";
import { t } from "../i18n";
import { PAGES, useNav } from "./nav";
import { openSearch } from "./search";
import { saveView } from "./stored";

// The app's keyboard shortcuts, listed and changed in Settings › Shortcuts. Each is saved on its own and stays empty until
// changed (or after Reset), so each computer keeps its own default: ⌘ on macOS, Ctrl elsewhere.

export const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** An input method (Japanese, Chinese) is composing: its Enter picks a word, not the action. WebKit sends that Enter with
 * `isComposing` already false but `keyCode` 229 (WebKit bug 165004). */
export const composing = (e: { nativeEvent: KeyboardEvent; keyCode: number }) => e.nativeEvent.isComposing || e.keyCode === 229;
const MODS = ["Ctrl", "Alt", "Shift", "Meta"] as const;
/** Modifiers always in this order, so a saved shortcut and a key press compare as strings. */
const combo = (on: boolean[], code: string) => [...MODS.filter((_, i) => on[i]), code].join("+");
/** `code` with ⌘ on macOS, Ctrl elsewhere. */
const mod = (code: string) => combo([!MAC, false, false, MAC], code);

export interface Shortcut {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keys: string;
}

// Labels and hints are getters: translated when a screen reads them, not when this module loads.
export const SHORTCUTS: Shortcut[] = [
  // ⌘⌥ on macOS, where ⌃← and ⌃→ switch desktops.
  { id: "nextProject", group: "Projects", get label() { return t("Next project"); }, keys: MAC ? "Alt+Meta+ArrowRight" : "Ctrl+ArrowRight" },
  { id: "prevProject", group: "Projects", get label() { return t("Previous project"); }, keys: MAC ? "Alt+Meta+ArrowLeft" : "Ctrl+ArrowLeft" },
  { id: "moveRight", group: "Projects", get label() { return t("Move project right"); }, keys: MAC ? "Alt+Shift+Meta+ArrowRight" : "Ctrl+Shift+ArrowRight" },
  { id: "moveLeft", group: "Projects", get label() { return t("Move project left"); }, keys: MAC ? "Alt+Shift+Meta+ArrowLeft" : "Ctrl+Shift+ArrowLeft" },
  // Ctrl on macOS too, where ⌘W closes the window.
  { id: "worktrees", group: "Projects", get label() { return t("Worktrees & agents"); }, get hint() { return t("Again to go back to the project"); }, keys: "Ctrl+KeyW" },
  ...PAGES.map((p, i) => ({ id: p.route.name, group: "Pages", get label() { return p.label; }, keys: mod(`Digit${i + 1}`) })),
  { id: "newBranch", group: "Actions", get label() { return t("New branch"); }, keys: mod("KeyN") },
  { id: "search", group: "Actions", get label() { return t("Search everywhere"); }, get hint() { return t("Branches, files and actions, from any page"); }, keys: mod("KeyK") },
  { id: "find", group: "Actions", get label() { return t("Find"); }, get hint() { return t("In the branches, the open diff, or the agent chat when it has the focus"); }, keys: mod("KeyF") },
  { id: "dictation", group: "Actions", get label() { return t("Voice dictation"); }, get hint() { return t("Again to put the words in"); }, keys: mod("KeyD") },
  { id: "settings", group: "Actions", get label() { return t("Settings"); }, keys: mod("Comma") },
  { id: "shortcuts", group: "Actions", get label() { return t("Keyboard shortcuts"); }, keys: mod("Slash") },
  { id: "zoomIn", group: "Window", get label() { return t("Zoom in"); }, keys: mod("Equal") },
  { id: "zoomOut", group: "Window", get label() { return t("Zoom out"); }, keys: mod("Minus") },
  { id: "zoomReset", group: "Window", get label() { return t("Reset zoom"); }, keys: mod("Digit0") },
];
export const DEFAULTS: Record<string, string> = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s.keys]));

/** Each shortcut group's name, by the group's id. */
export const groupNames = (): Record<string, string> => ({ Projects: t("Projects"), Pages: t("Pages"), Actions: t("Actions"), Window: t("Window") });

/** Keys the app keeps as they are: listed under the shortcuts, and refused for them. */
export const BUILT_IN: { label: string; hint?: string; keys: string }[] = [
  { get label() { return t("Commit"); }, get hint() { return t("In the commit message"); }, keys: mod("Enter") },
  // On macOS they are ⌘C, ⌘V and ⌘F, as everywhere there.
  ...(MAC
    ? []
    : [
        { get label() { return t("Copy in a terminal"); }, keys: "Ctrl+Shift+KeyC" },
        { get label() { return t("Paste in a terminal"); }, keys: "Ctrl+Shift+KeyV" },
        { get label() { return t("Find in a terminal"); }, keys: "Ctrl+Shift+KeyF" },
      ]),
  { get label() { return t("Close, or go back"); }, keys: "Escape" },
];

/** Dictation's keeps the name it had before this page, so keys set for it then stay. */
const storeKey = (id: string) => (id === "dictation" ? "gnx.dictation.keys" : `gnx.keys.${id}`);

/** Every shortcut's keys as set in `view`, by id. Default keys already given to another shortcut stay that one's: "" here. */
export function keysIn(view: Record<string, string> | undefined): Record<string, string> {
  const own = (id: string) => view?.[storeKey(id)] ?? "";
  return Object.fromEntries(SHORTCUTS.map((s) => [s.id, own(s.id) || (SHORTCUTS.some((x) => x.id !== s.id && own(x.id) === s.keys) ? "" : s.keys)]));
}

/** Every shortcut's keys as set now, by id. */
export function useKeys() {
  const view = useConfig().data?.ui.view;
  return useMemo(() => keysIn(view), [view]);
}

/** Saves a shortcut's keys; its default (or "") saves as empty, to follow the default of whichever computer opens it. */
export function useSetKeys() {
  const qc = useQueryClient();
  return (id: string, keys: string) => saveView(qc, storeKey(id), keys === DEFAULTS[id] ? "" : keys);
}

/** The name of what already has `keys`, but shortcut `id`: another shortcut or a built-in key, in the interface language. */
export const usedBy = (keys: string, id: string, now: Record<string, string>) =>
  SHORTCUTS.find((s) => s.id !== id && now[s.id] === keys)?.label ?? BUILT_IN.find((b) => b.keys === keys)?.label;

/** The pressed keys as a shortcut ("Ctrl+Shift+KeyM"), or null when they can't be one: it needs Ctrl, Alt or ⌘ plus a key
 *  that isn't a modifier. Letters go by what the layout prints on them (Ctrl+W is the W key on AZERTY too), the rest by place. */
export function comboOf(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.altKey || e.metaKey) || !e.code || /^(Control|Alt|Shift|Meta|OS)/.test(e.code)) return null;
  return combo([e.ctrlKey, e.altKey, e.shiftKey, e.metaKey], /^[a-z]$/i.test(e.key) ? `Key${e.key.toUpperCase()}` : e.code);
}

/** Which way this key moves in a text's history: Ctrl+Z back, Ctrl+Shift+Z or Ctrl+Y forward; ⌘Z and ⌘⇧Z on macOS. */
export function undoKey(e: KeyboardEvent) {
  const c = comboOf(e);
  if (c === mod("KeyZ")) return "undo";
  if (c === (MAC ? "Shift+Meta+KeyZ" : "Ctrl+Shift+KeyZ") || (!MAC && c === "Ctrl+KeyY")) return "redo";
}

const NAMES: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Escape: "Esc",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
  Equal: "=",
  Minus: "-",
};
const SYMBOLS: Record<string, string> = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Meta: "⌘" };

/** The names Windows and Linux keyboards print, in the interface language: "Strg" in German, "Maj" for Shift in French. */
const keyName = (k: string): string | undefined =>
  ({ Ctrl: t("key|Ctrl"), Alt: t("key|Alt"), Shift: t("key|Shift"), Meta: t("key|Super"), Escape: t("key|Esc"), Enter: t("key|Enter"), Backspace: t("key|Backspace"), Delete: t("key|Delete"), Space: t("key|Space"), Tab: t("key|Tab") })[k];

/** A shortcut's keys as printed on the keyboard: ["Ctrl", "→"], or ["⌥", "⌘", "→"] on macOS. */
export function keyCaps(keys: string) {
  const parts = keys.split("+");
  const code = parts.pop()!;
  const key = (!MAC && keyName(code)) || NAMES[code] || code.replace(/^(Key|Digit|Numpad)/, "");
  return [...parts.map((m) => (MAC ? SYMBOLS[m] : (keyName(m) ?? m))), key];
}

/** How a shortcut reads on this computer: ⌘D on macOS, Ctrl+D elsewhere. */
export const showKeys = (keys: string) => keyCaps(keys).join(MAC ? "" : "+");

/** `tip`, which ends on a shortcut in brackets, without them when there is none: another one took its keys. */
export const keyTip = (tip: string) => tip.replace(/\s*[(（][)）]/, "");

/** What a shortcut doesn't work over, when it isn't any dialog or menu: the search opens from the settings too. */
const OVER: Record<string, string> = { search: "[role=dialog]:not(.menu-panel), [role=menu]" };

/** Keys that move the caret or edit text. */
const EDITING = /^(Arrow|Home|End|Page|Backspace|Delete|Enter|Tab|Space)/;

/** The shortcuts that move around the app: projects, worktrees, pages, new branch, search, settings. Find, dictation and zoom have their own. */
export function useAppKeys() {
  const nav = useNav();
  const projects = useProjects().data;
  const keys = useKeys();
  const saveOrder = useReorderProjects();
  useEffect(() => {
    const open = (projects ?? []).filter((p) => !p.hidden);
    const step = (d: number) => {
      const n = open.length;
      // The worktrees tab is left of every project: from it, next is the first one and previous the last.
      const i = nav.inWorktrees ? -1 : open.findIndex((p) => p.id === nav.projectId);
      const at = i < 0 ? (d > 0 ? -1 : n) : i;
      if (n) nav.setProject(open[(at + d + n) % n].id);
    };
    const actions: Record<string, () => void> = {
      nextProject: () => step(1),
      prevProject: () => step(-1),
      search: () => openSearch(),
      settings: () => nav.go({ name: "menu" }),
      shortcuts: () => nav.go({ name: "menu", section: "shortcuts" }),
    };
    // The rest work on the open project.
    const pid = nav.projectId;
    if (pid) {
      actions.worktrees = () => (nav.inWorktrees ? nav.setProject(pid) : nav.go({ name: "worktrees" }));
      actions.newBranch = () => nav.openNewItem();
      for (const p of PAGES) actions[p.route.name] = () => nav.go(p.route);
      // The open project's tab trades places with its neighbour; it stays put at either end, and in Worktrees, where no tab is current.
      const move = (d: number) => {
        const i = open.findIndex((p) => p.id === pid);
        if (nav.inWorktrees || i < 0 || !open[i + d]) return;
        const order = [...open];
        [order[i], order[i + d]] = [order[i + d], order[i]];
        saveOrder([...order, ...(projects ?? []).filter((p) => p.hidden)].map((p) => p.id));
      };
      actions.moveRight = () => move(1);
      actions.moveLeft = () => move(-1);
    }
    const onKey = (e: KeyboardEvent) => {
      const c = comboOf(e);
      const id = c && Object.keys(actions).find((a) => keys[a] === c);
      if (!id) return;
      const at = e.target as Element;
      if (at.closest?.("[data-keys-input]") || document.querySelector(OVER[id] ?? "[role=dialog], [role=menu]")) return;
      // Left to a text box or a terminal (its focus is a textarea) for the keys that move the caret, so Ctrl+→ jumps a word there
      // instead of changing project; and to a terminal for Ctrl or Alt with a letter (Ctrl+W deletes a word there).
      if (at.closest?.("input, textarea, select, [contenteditable]") && EDITING.test(e.code)) return;
      if (at.closest?.(".xterm") && /^(Ctrl|Alt)\+Key[A-Z]$/.test(c)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) actions[id]();
    };
    // Captured, to come before the terminal, which keeps the keys it takes.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [nav, projects, keys, saveOrder]);
}
