import { useEffect, useRef, useState } from "react";

/** What a list's page shows beside it: row `id`, `picked` by the user or the first one standing in, under filters `key`. */
export interface Pick {
  key: string;
  id?: string;
  picked: boolean;
}

/** What `was` becomes with the list as it is now: `first` its first row, `listed` the ones it shows, `there` the ones it
 * could show. While the filters stay, so does the row on screen, wherever a refresh or a merge moves it; once they
 * change, it stays only if still listed. */
export function nextPick(was: Pick, now: { key: string; first?: string; listed: (id: string) => boolean; there: (id: string) => boolean }): Pick {
  const kept = was.key === now.key || (was.id !== undefined && now.listed(was.id)) ? was : { ...was, id: undefined, picked: false };
  const id = kept.picked || (kept.id !== undefined && now.there(kept.id)) ? kept.id : now.first;
  return kept.id === id && was.key === now.key ? was : { key: now.key, id, picked: kept.picked };
}

/** {@link nextPick} as the list changes. `picked` is the row the user (or `initial`, a link) picked; `pick()` lets it go. */
export function usePick(now: Parameters<typeof nextPick>[1], initial?: string) {
  const [at, set] = useState<Pick>({ key: now.key, id: initial, picked: initial !== undefined });
  const next = nextPick(at, now);
  if (next !== at) set(next);
  return { id: next.id, picked: next.picked ? next.id : undefined, pick: (id?: string) => set({ key: now.key, id, picked: id !== undefined }) };
}

/** The element of a list whose row `id` is on screen: the row comes into view in it, as a link can lead to one far down.
 * Once: effects run again when a hidden project shows again, and its list must stay where it was. */
export function useRowInView(id: string | number | undefined, loaded: boolean) {
  const list = useRef<HTMLDivElement>(null);
  const seen = useRef<typeof id>(undefined);
  useEffect(() => {
    const box = list.current;
    const row = box?.querySelector("[aria-pressed=true]");
    if (!box || !row || seen.current === id) return;
    seen.current = id;
    const r = row.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    // One out of sight lands in the middle, among its neighbours; one clicked at an edge only comes in whole.
    if (r.bottom <= b.top || r.top >= b.bottom) box.scrollTop += (r.top + r.bottom - b.top - b.bottom) / 2;
    else void row.scrollIntoView({ block: "nearest" });
  }, [id, loaded]);
  return list;
}
