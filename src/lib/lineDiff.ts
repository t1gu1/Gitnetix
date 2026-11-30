import type { MdDiff } from "../components/ui";

/** What changed from `before` to `after`, line by line, as the Markdown preview marks it: the lines of `after` that are
 *  new, and each run of removed lines at the line of `after` it stood before. Read as their longest common subsequence,
 *  so a moved line is removed in one place and added in the other. */
export function lineDiff(before: string, after: string): MdDiff {
  const a = before.replace(/\r/g, "").split("\n");
  const b = after.replace(/\r/g, "").split("\n");
  // common[i][j]: how many lines a[i..] and b[j..] share, in order.
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const diff: MdDiff = { added: new Set(), removed: [] };
  let cut: string[] = [];
  let i = 0;
  let j = 0;
  // Removed blank lines alone get no mark.
  const place = () => {
    if (cut.some((l) => l.trim())) diff.removed.push({ at: j, text: cut.join("\n").replace(/^\s*\n|\n\s*$/g, "") });
    cut = [];
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      place();
      i++;
      j++;
    } else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) {
      // A replaced line: what went first, so its mark sits on the line that took its place.
      cut.push(a[i++]);
    } else {
      place();
      diff.added.add(j++);
    }
  }
  place();
  return diff;
}
