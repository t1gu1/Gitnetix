// The search over the project (screens/Search.tsx): what matches what is typed, how well, and opening it from anywhere.

/** `s` as the search compares it: no case, no accents. As long as `s.normalize()`, so a match's place holds there too. */
export function fold(s: string) {
  if (/^[\0-\x7f]*$/.test(s)) return s.toLowerCase();
  // A letter that can't lose its accent alone (a Korean syllable, which splits in letters) stays whole.
  const one = (c: string) => {
    const plain = c.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    return plain.length === 1 ? plain : c;
  };
  return s.normalize().split("").map(one).join("");
}

/** The words typed, folded: each has to be found, in any order. */
export const wordsOf = (query: string) => fold(query).split(/\s+/).filter(Boolean);

/** Whether `w` starts a word of `text` somewhere: "cards" in "feat/gift-cards". */
function startsWord(text: string, w: string) {
  for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + 1)) if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1])) return true;
  return false;
}

/** How well `words` match, 0 the best; -1 when one is missing. `name`: what the result is called; `rest`: what else finds it. Both folded. */
export function rank(words: string[], name: string, rest = "") {
  let sum = 0;
  for (const w of words) {
    if (name === w) continue;
    if (name.startsWith(w)) sum += 1;
    else if (startsWord(name, w)) sum += 2;
    else if (name.includes(w)) sum += 3;
    else if (rest.includes(w)) sum += 4;
    else return -1;
  }
  return sum;
}

/** The `items` that match, best first; as good as each other, they keep their order. */
export function search<T extends { name: string; rest?: string }>(items: T[], words: string[]): T[] {
  if (!words.length) return items;
  return items
    .map((x) => ({ x, r: rank(words, x.name, x.rest) }))
    .filter((m) => m.r >= 0)
    .sort((a, b) => a.r - b.r)
    .map((m) => m.x);
}

/** `s` in pieces, each with whether `words` are in it, to show what matched. */
export function pieces(s: string, words: string[]): { text: string; hit: boolean }[] {
  const text = s.normalize();
  const folded = fold(s);
  const hits: boolean[] = new Array(text.length).fill(false);
  for (const w of words) for (let i = folded.indexOf(w); i >= 0; i = folded.indexOf(w, i + 1)) hits.fill(true, i, i + w.length);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out.at(-1);
    if (last?.hit === hits[i]) last.text += text[i];
    else out.push({ text: text[i], hit: hits[i] });
  }
  return out;
}

let show: ((query: string) => void) | undefined;
/** Opens the search on `query`. Nothing while its window isn't mounted (the agent setup). */
export const openSearch = (query = "") => show?.(query);
/** The search's window, once mounted, says how to open it; returns what to call when it goes. */
export function onOpenSearch(open: (query: string) => void) {
  show = open;
  return () => {
    if (show === open) show = undefined;
  };
}
