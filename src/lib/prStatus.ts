import type { DiffLine, PrDetail, PrSummary } from "../api/types";
import { t } from "../i18n";

/** A pull request's status on the branch map: the colour and the label of its dot. */
export type PrTone = "ready" | "changes" | "fail" | "draft" | "pending";

/** The label of status `tone`, in the interface language. */
export const prToneLabel = (tone: PrTone) =>
  ({ ready: t("pr|Ready"), changes: t("Changes requested"), fail: t("pr|Failing"), draft: t("pr|Draft"), pending: t("pr|Pending") })[tone];

/** The status of `pr`. A conflict or a failed check comes first, then a request for changes, then a draft. Ready needs
 * one approval, every check to pass and no unresolved thread. Without the details, a draft shows as a draft and anything
 * else as pending. */
export function prTone(pr: PrSummary, detail?: PrDetail): PrTone {
  if (detail?.conflict || detail?.checks.some((c) => c.status === "fail")) return "fail";
  if (detail?.reviewers.some((r) => r.vote === "changes")) return "changes";
  if (pr.state === "draft") return "draft";
  if (
    detail &&
    detail.reviewers.some((r) => r.vote === "approve") &&
    detail.checks.every((c) => c.status === "pass") &&
    !detail.threads.some((t) => t.resolvable && !t.resolved)
  )
    return "ready";
  return "pending";
}

/** Whether a host's diff (3 lines of context) shows lines `from` to `to` of a hunk with the whole file as context: a
 * context line is there when a change is at most 3 lines away. Hosts take comments only on the lines their diff shows. */
export function hostShows(lines: DiffLine[], from: number, to: number): boolean {
  for (let i = from; i <= to; i++) if (!lines.slice(Math.max(0, i - 3), i + 4).some((l) => l.kind !== " ")) return false;
  return lines.length > to;
}
