import { t } from "../i18n";

/** Branch types offered when creating a feature/fix. `id` is the branch prefix (`feat/login`). */
export const KINDS = [
  { id: "feat", aliases: ["feature", "features"] },
  { id: "fix", aliases: ["bugfix", "bug", "hotfix"] },
  { id: "refactor", aliases: ["refacto", "refractor"] },
  { id: "perf", aliases: ["performance"] },
  { id: "style", aliases: ["styles"] },
  { id: "test", aliases: ["tests"] },
  { id: "docs", aliases: ["doc"] },
  { id: "chore", aliases: [] },
  { id: "ci", aliases: [] },
  { id: "a11y", aliases: ["accessibility"] },
  { id: "build", aliases: ["deps"] },
  { id: "poc", aliases: ["spike"] },
] as const;

export type Kind = (typeof KINDS)[number]["id"];

/** A project's branch types until changed: two rows of six, Release in Build's slot, Build just past them. The backend's DEFAULT_BRANCH_TYPES: keep the two in step. */
export const DEFAULT_TYPES = ["feat", "fix", "refactor", "perf", "style", "test", "docs", "chore", "ci", "a11y", "poc", "release", "build"];

/** Maps a prefix like `feature` or `Feat` to its kind, or null when it is not a known type. */
export function kindOf(prefix: string): Kind | null {
  const p = prefix.trim().toLowerCase();
  const k = KINDS.find((k) => k.id === p || (k.aliases as readonly string[]).includes(p));
  return k ? k.id : null;
}

/** Kind implied by a branch name's prefix (`feature/x` → feat), or null. */
export function kindOfBranch(name: string): Kind | null {
  const i = name.indexOf("/");
  return i > 0 ? kindOf(name.slice(0, i)) : null;
}

/** Keeps a prefix the user typed (`feature/x`, `wip/x`); otherwise prefixes with the chosen kind. */
export function withPrefix(name: string, kind: string): string {
  const n = name.trim();
  if (!n) return "";
  return n.includes("/") ? n : `${kind}/${n}`;
}

/**
 * Starts the part after the prefix with the ticket key and an underscore (`feat/ATL-212_login`); a key already there is not repeated.
 * Preview of the backend's `with_ticket`, which applies it again on create: keep the two in step.
 */
export function withTicket(branch: string, ticket: string): string {
  const t = ticket.trim().replace(/\s/g, "-").replace(/[^A-Za-z0-9._-]/g, "").replace(/^[-_.]+|[-_.]+$/g, "");
  if (!branch || !t) return branch;
  const i = branch.indexOf("/") + 1;
  let rest = branch.slice(i);
  if (rest.toLowerCase() === t.toLowerCase()) return `${branch.slice(0, i)}${t}`;
  if (rest.toLowerCase().startsWith(t.toLowerCase()) && /^[-_]/.test(rest.slice(t.length))) rest = rest.slice(t.length + 1);
  return `${branch.slice(0, i)}${t}_${rest}`;
}

/**
 * A branch type's label (`feat` → Feature) and the new-branch dialog's title and buttons for it, each a whole string:
 * other languages change the sentence with the noun's gender. A type of the user's own (`wip`) shows its prefix.
 */
export function kindTexts(k: string) {
  const texts = (label: string, title: string, create: string, createAgent: string) => ({ label, title, create, createAgent });
  switch (k) {
    case "feat": return texts(t("branch type|Feature"), t("New feature"), t("Create feature"), t("Create feature and start agent"));
    case "fix": return texts(t("branch type|Fix"), t("New fix"), t("Create fix"), t("Create fix and start agent"));
    case "refactor": return texts(t("branch type|Refactor"), t("New refactor"), t("Create refactor"), t("Create refactor and start agent"));
    case "perf": return texts(t("branch type|Perf"), t("New perf change"), t("Create perf change"), t("Create perf change and start agent"));
    case "style": return texts(t("branch type|Style"), t("New style change"), t("Create style change"), t("Create style change and start agent"));
    case "test": return texts(t("branch type|Test"), t("New test"), t("Create test"), t("Create test and start agent"));
    case "docs": return texts(t("branch type|Docs"), t("New docs change"), t("Create docs change"), t("Create docs change and start agent"));
    case "chore": return texts(t("branch type|Chore"), t("New chore"), t("Create chore"), t("Create chore and start agent"));
    case "ci": return texts(t("branch type|CI"), t("New CI change"), t("Create CI change"), t("Create CI change and start agent"));
    case "a11y": return texts(t("branch type|A11y"), t("New a11y change"), t("Create a11y change"), t("Create a11y change and start agent"));
    case "build": return texts(t("branch type|Build"), t("New build change"), t("Create build change"), t("Create build change and start agent"));
    case "poc": return texts(t("branch type|POC"), t("New POC"), t("Create POC"), t("Create POC and start agent"));
    default: {
      const kind = k.charAt(0).toUpperCase() + k.slice(1);
      return texts(kind, t("New {kind} branch", { kind: k }), t("Create {kind} branch", { kind: k }), t("Create {kind} branch and start agent", { kind: k }));
    }
  }
}
