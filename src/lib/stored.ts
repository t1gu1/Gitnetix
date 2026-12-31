import { useEffect, useState } from "react";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";

import { useConfig } from "../api/hooks";
import { rpc } from "../api/transport";
import type { Config } from "../api/types";

/** Each key's last save: the next one waits for it, since two requests in flight can land in either order. */
const saving = new Map<string, Promise<void>>();

/** Saves view value `key` (see useStored), seen at once by every screen reading it. Resolves once stored. */
export function saveView(qc: QueryClient, key: string, s: string) {
  qc.setQueryData<Config>(["config"], (c) => c && { ...c, ui: { ...c.ui, view: { ...c.ui.view, [key]: s } } });
  const done = (saving.get(key) ?? Promise.resolve())
    .then(() => rpc("ui.setView", { key, value: s }))
    .then(
      () => {},
      () => {
        /* view state only: the screen still works, it just won't be restored */
      },
    );
  saving.set(key, done);
  return done;
}

/**
 * How a screen was left (pane width, collapsed section…), kept in the app's
 * config so it survives restarts. Reads fall back to `def` until the config
 * has loaded or when nothing is saved yet. `set(v, false)` updates the value
 * without saving it (e.g. mid-drag).
 */
export function useStored<T>(key: string, def: T, parse: (s: string) => T = JSON.parse, show: (v: T) => string = JSON.stringify) {
  const qc = useQueryClient();
  const cfg = useConfig().data;
  const saved = cfg?.ui.view?.[key];
  // Unsaved value, while a drag is under way.
  const [pending, setPending] = useState<{ key: string; value: T } | null>(null);
  const parsed = (s: string | undefined) => {
    if (s === undefined) return def;
    try {
      return parse(s);
    } catch {
      return def;
    }
  };
  const value = pending?.key === key ? pending.value : parsed(saved);

  const save = (s: string) => saveView(qc, key, s);

  // Values from before view state moved into the config: carry them over once.
  useEffect(() => {
    if (!cfg || saved !== undefined) return;
    try {
      const old = localStorage.getItem(key);
      if (old === null) return;
      localStorage.removeItem(key);
      save(old);
    } catch {
      /* storage blocked: nothing to carry over */
    }
  }, [cfg, key, saved]);

  const set = (next: T, persist = true) => {
    if (!persist) return setPending({ key, value: next });
    setPending(null);
    save(show(next));
  };
  return [value, set] as const;
}

const parseFlag = (s: string) => s === "1";
const showFlag = (v: boolean | null) => (v ? "1" : "0");

/** A boolean kept between sessions. */
export const useStoredFlag = (key: string) => useStored(key, false, parseFlag, showFlag);

/** Whether the branch map shows the project's name in its background: on until turned off in the settings. */
export const useMapName = () => useStored("gnx.map.name", true, parseFlag, showFlag);

/** A boolean that stays null until the viewer first sets it. */
export const useStoredChoice = (key: string) => useStored<boolean | null>(key, null, parseFlag, showFlag);

const parseList = (s: string) => {
  const v: unknown = JSON.parse(s);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};

/** A list of strings kept between sessions, empty until set. */
export const useStoredList = (key: string) => useStored<string[]>(key, [], parseList, JSON.stringify);
