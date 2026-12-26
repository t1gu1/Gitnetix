import type { DiffLine, PrDetail, PrHint, PrSummary } from "../api/types";
import { t, tn } from "../i18n";

/** A pull request's status on the branch map: the colour and the label of its dot. */
export type PrTone = "ready" | "changes" | "fail" | "draft" | "pending";

/** The label of status `tone`, in the interface language. */
export const prToneLabel = (tone: PrTone) =>
  ({ ready: t("pr|Ready"), changes: t("Changes requested"), fail: t("pr|Failing"), draft: t("pr|Draft"), pending: t("pr|Pending") })[tone];

/** What a pull request waits for first, or where it ended. `approved`: nothing known holds it back, but its host didn't
 * say everything; `open`: its host said nothing. */
export type PrStep = "merged" | "closed" | "conflict" | "checks" | "changes" | "draft" | "threads" | "running" | "behind" | "rules" | "review" | "approved" | "ready" | "open";

const openThreads = (d: PrDetail) => d.threads.filter((x) => x.resolvable && !x.resolved).length;
const checksAt = (d: PrDetail, ...at: PrDetail["checks"][number]["status"][]) => d.checks.filter((c) => at.includes(c.status)).length;

/** What the pull request's details say of what its list says in short. */
const hintOf = (d: PrDetail): PrHint => ({
  conflict: d.conflict || (d.mergeable == null ? undefined : false),
  checks: checksAt(d, "fail") ? "fail" : checksAt(d, "run", "wait") ? "run" : d.checksUnread ? undefined : d.checks.length ? "pass" : "none",
  review: d.reviewers.some((r) => r.vote === "changes") ? "changes" : d.reviewers.some((r) => r.vote === "approve") ? "approve" : "none",
  unresolved: openThreads(d) > 0,
  blocked: d.blocked,
});

/** What `pr` waits for, from its details when read, else from what its host's list says. What its author must fix comes
 * first, then what they left open, then what others owe it. Ready needs an approval, no conflict, no check left to pass,
 * no conversation left to resolve, each of them known, and its host not holding it back. */
export function prStep(pr: PrSummary, d?: PrDetail): PrStep {
  if (pr.state === "merged" || pr.state === "closed") return pr.state;
  const h = d ? hintOf(d) : (pr.hint ?? {});
  if (h.conflict) return "conflict";
  if (h.checks === "fail") return "checks";
  if (h.review === "changes") return "changes";
  if (pr.state === "draft") return "draft";
  if (h.unresolved || h.blocked === "threads") return "threads";
  if (h.checks === "run" || h.blocked === "checks") return "running";
  if (h.blocked === "behind" || h.blocked === "rules") return h.blocked;
  if (h.review === "none" || h.blocked === "review") return "review";
  if (h.review === undefined) return "open";
  return h.checks !== undefined && h.unresolved !== undefined && h.conflict !== undefined ? "ready" : "approved";
}

/** `now` with, for the open ones their host said nothing of in time, what it said of them the read before `was`: their rows
 * would change group for a minute and come back. Once only: after that, the list shows what it knows. */
export function keepHints(was: PrSummary[] | undefined, now: PrSummary[]): PrSummary[] {
  const said = new Map(was?.filter((p) => p.hint && !p.hintKept).map((p) => [p.number, p]));
  return now.map((p) => {
    const last = p.hint ? undefined : said.get(p.number);
    return last && last.state === p.state && last.updatedAt === p.updatedAt ? { ...p, hint: last.hint, hintKept: true } : p;
  });
}

/** The status of `pr` on the branch map. Without its details nor a word from its host's list, a draft shows as a draft
 * and anything else as pending. */
export function prTone(pr: PrSummary, d?: PrDetail): PrTone {
  const step = prStep(pr, d);
  if (step === "conflict" || step === "checks") return "fail";
  return step === "changes" || step === "draft" || step === "ready" ? step : "pending";
}

/** The list's groups, in its order: what can merge, what its author has to fix, what waits for checks or people, drafts. */
export const PR_GROUPS = ["ready", "work", "wait", "draft", "merged", "closed"] as const;
export type PrGroup = (typeof PR_GROUPS)[number];
export const prGroupLabel = (g: PrGroup) =>
  ({ ready: t("prs|Ready to merge"), work: t("prs|Needs work"), wait: t("prs|Waiting"), draft: t("prs|Draft"), merged: t("prs|Merged"), closed: t("prs|Closed") })[g];

/** The group of `pr`, at `step`. A draft stays with the drafts, whatever its checks say. */
export function prGroup(pr: PrSummary, step: PrStep): PrGroup {
  if (step === "merged" || step === "closed") return step;
  if (pr.state === "draft") return "draft";
  if (step === "ready") return "ready";
  return step === "conflict" || step === "checks" || step === "changes" || step === "threads" ? "work" : "wait";
}

/** Where `pr` stands, at `step`, in the few words a list row has room for. `d`: its details, to count from. */
export function prWords(pr: PrSummary, step: PrStep, d?: PrDetail): string {
  const failing = d ? checksAt(d, "fail") : 0;
  const open = d ? openThreads(d) : 0;
  switch (step) {
    case "merged": return t("pr|Merged");
    case "closed": return t("pr|Closed");
    case "conflict": return t("pr|Conflicts");
    case "checks": return failing ? tn(failing, "{n} check failing", "{n} checks failing") : t("Checks failing");
    case "changes": return t("Changes requested");
    case "draft": return t("pr|Draft");
    case "threads": return open ? tn(open, "{n} unresolved conversation", "{n} unresolved conversations") : t("Unresolved conversations");
    // None runs yet: they wait for a machine, or for someone to let them.
    case "running": return (d ? checksAt(d, "run") : pr.hint?.checks === "run") ? t("Checks running") : t("Checks waiting");
    case "behind": return t("Behind {base}", { base: pr.base });
    case "rules": return t("Held back by a rule");
    case "review": return d && !d.reviewers.length && d.blocked !== "review" ? t("No review asked for") : t("Not approved yet");
    case "approved": return t("pr|Approved");
    case "ready": return t("pr|Ready to merge");
    case "open": return t("pr|Open");
  }
}

/** The mark of `step`, one of the status rings' (`.tk-ring`): red when something fails, amber when its author has an answer to
 * give, filling up while it waits, green once ready. */
export const prRing = (step: PrStep) =>
  ({ merged: "done", closed: "closed", conflict: "missing", checks: "missing", changes: "warn", threads: "warn", draft: "unclear", running: "progress", behind: "review", rules: "review", review: "review", approved: "review", ready: "ready", open: "todo" })[step];

/** The colour of the words saying `step`: only what fails and what its author has to answer have one. */
export const prColor = (step: PrStep) => (prRing(step) === "missing" ? "c-del" : prRing(step) === "warn" ? "c-warn" : undefined);

/** Whether merging `d` is what comes next: it is ready, or nobody was asked to review it and nothing says they must. */
export const mergeNext = (d: PrDetail, step: PrStep) => step === "ready" || (step === "review" && d.blocked !== "review" && !d.reviewers.length);

/** How soon to read `d` again while it is on screen, in ms: soon while its host works out its conflicts or its checks run,
 * now and then for what others do to it. Never once merged or closed. */
export function rereadIn(d?: PrDetail): number | false {
  if (!d || d.state === "merged" || d.state === "closed") return false;
  if (d.mergeable == null) return 15_000;
  return checksAt(d, "run", "wait") ? 30_000 : 120_000;
}

/** The open pull request already made from `branch` here. One from a fork is it only when it is the user's: other
 * people's forks have branches of every name. */
export const openPrOf = (items: PrSummary[] | undefined, branch?: string | null) =>
  items?.find((p) => p.head === branch && (p.state === "open" || p.state === "draft") && (!p.fork || p.mine));

/** The pull request of `branch` here: the open one, else the latest merged or closed. */
export const prOfBranch = (items: PrSummary[] | undefined, branch?: string | null) => openPrOf(items, branch) ?? items?.find((p) => p.head === branch && (!p.fork || p.mine));

/** Whether a host's diff (3 lines of context) shows lines `from` to `to` of a hunk with the whole file as context: a
 * context line is there when a change is at most 3 lines away. Hosts take comments only on the lines their diff shows. */
export function hostShows(lines: DiffLine[], from: number, to: number): boolean {
  for (let i = from; i <= to; i++) if (!lines.slice(Math.max(0, i - 3), i + 4).some((l) => l.kind !== " ")) return false;
  return lines.length > to;
}
