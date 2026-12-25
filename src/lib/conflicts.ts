import type { ConflictBlock } from "../api/types";

// What is typed in a file's conflicts and not used yet (screens/Conflicts.tsx): kept by what each conflict holds, as their
// places and numbers change with every choice.

/** What is typed, by the key of its conflict. */
export type Typed = Record<string, string>;

/** A key for each conflict: how many before it hold the same lines, then those lines. */
export function blockKeys(blocks: Pick<ConflictBlock, "current" | "incoming">[]) {
  const seen = new Map<string, number>();
  return blocks.map((b) => {
    const lines = JSON.stringify([b.current, b.incoming]);
    const n = seen.get(lines) ?? 0;
    seen.set(lines, n + 1);
    return `${n}:${lines}`;
  });
}

/** `typed` with `text` for the conflict `key`, or without it; undefined once nothing is left. */
export function retyped(typed: Typed | undefined, key: string, text?: string): Typed | undefined {
  const { [key]: _, ...rest } = typed ?? {};
  const now = text === undefined ? rest : { ...rest, [key]: text };
  return Object.keys(now).length ? now : undefined;
}

/** `typed` once the conflict `key` is settled: its text goes, and the next ones holding the same lines each count one less before them. */
export function settled(typed: Typed | undefined, key: string): Typed | undefined {
  const cut = (k: string) => [Number(k.slice(0, k.indexOf(":"))), k.slice(k.indexOf(":"))] as const;
  const [gone, lines] = cut(key);
  let now: Typed | undefined;
  for (const [k, text] of Object.entries(typed ?? {})) {
    const [n, same] = cut(k);
    if (k !== key) now = retyped(now, same === lines && n > gone ? `${n - 1}${lines}` : k, text);
  }
  return now;
}
