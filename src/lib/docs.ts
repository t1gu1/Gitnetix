/** A Markdown file, which the Docs view lists. */
const DOC = /\.(md|markdown|mdx)$/i;
const README = /(^|\/)readme\.(md|markdown|mdx)$/i;

export interface DocGroup {
  /** "READMEs", "Project" (the root's other files), or a folder's path ending in "/". */
  name: string;
  paths: string[];
}

const byPath = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

/** The Markdown files among `paths`, grouped for the Docs view: every README first (the root's on top, then by depth), then
 * the root's other files, then each folder's in name order. Files under a hidden folder (.github, .claude…) are left out:
 * they hold tool settings and agent prompts, not the project's docs. */
export function docGroups(paths: string[]): DocGroup[] {
  const docs = [...new Set(paths)].filter((p) => DOC.test(p) && !p.split("/").slice(0, -1).some((d) => d.startsWith(".")));
  const depth = (p: string) => p.split("/").length;
  const readmes = docs.filter((p) => README.test(p)).sort((a, b) => depth(a) - depth(b) || byPath(a, b));
  const folders = new Map<string, string[]>();
  for (const p of docs.filter((p) => !README.test(p)).sort(byPath)) {
    const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "";
    folders.set(dir, [...(folders.get(dir) ?? []), p]);
  }
  const groups: DocGroup[] = [];
  if (readmes.length) groups.push({ name: "READMEs", paths: readmes });
  for (const dir of [...folders.keys()].sort(byPath)) groups.push({ name: dir || "Project", paths: folders.get(dir)! });
  return groups;
}

export interface Heading {
  depth: number;
  text: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;

/** A heading's words as the page shows them: no link targets, code ticks or emphasis marks. */
const plainText = (s: string) =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|\*|_|~~)(\S(?:.*?\S)?)\1/g, "$2")
    .trim();

/** The `##` and `###` headings of Markdown `text`, in order, skipping those inside code blocks: the "On this page" list. */
export function outline(text: string): Heading[] {
  const out: Heading[] = [];
  let fence = "";
  for (const line of text.split("\n")) {
    const f = FENCE.exec(line)?.[1];
    if (f && (!fence || (f[0] === fence[0] && f.length >= fence.length))) {
      fence = fence ? "" : f;
      continue;
    }
    const h = !fence && HEADING.exec(line);
    if (h && (h[1].length === 2 || h[1].length === 3)) out.push({ depth: h[1].length, text: plainText(h[2]) });
  }
  return out;
}
