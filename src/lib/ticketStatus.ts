import type { BranchView, PrSummary, Ticket } from "../api/types";
import { t } from "../i18n";

/** How urgent a priority name is, as the engine ranks it (priority_rank in tickets/mod.rs): 0 the most, 4 the least, 5 none. */
export function rankOf(name: string) {
  const n = name.trim().toLowerCase();
  if (!n || n === "none" || n === "no priority") return 5;
  const p = /(?:^|[^\p{L}\p{N}])p(\d+)(?=$|[^\p{L}\p{N}])/u.exec(n);
  if (p) return Math.min(4, Number(p[1]));
  const has = (words: string[]) => words.some((w) => n.includes(w));
  if (has(["urgent", "blocker", "critical", "highest", "critique", "bloquant", "très haute", "très élevée", "dringend", "kritisch", "höchste", "sehr hoch", "crítica", "más alta", "muy alta", "最高", "緊急", "紧急"])) return 0;
  if (has(["lowest", "trivial", "très basse", "très faible", "niedrigste", "sehr niedrig", "más baja", "muy baja", "最低"])) return 4;
  if (has(["high", "major", "haute", "élevée", "hoch", "alta", "高"])) return 1;
  return has(["low", "minor", "basse", "faible", "mineur", "niedrig", "baja", "低"]) ? 3 : 2;
}

/** Status `name` as the page says it: its tracker's own word. Asana and GitHub have none for a ticket out of a section or
 * a board, so the engine's stands in, in the interface language. */
export const sayStatus = (source: Ticket["source"], name: string) =>
  (source === "asana" || source === "github" ? new Map([["Open", t("ticket|Open")], ["Closed", t("ticket|Closed")], ["Completed", t("ticket|Completed")]]).get(name) : undefined) ?? name;

/** Origin and local each have commits the other lacks (e.g. rebased): origin only takes it forced. */
export const isDiverged = (v: BranchView) => !!v.upstream && v.upstreamAhead > 0 && v.upstreamBehind > 0;

/** What a ticket's branch waits for, the page's loud button: a pull request to look at (`pr`) or to `open`, the ticket's
 * branch to `start`, or work to do on it. None once merged or shipped, nor on a `done` ticket with nothing left to merge.
 * `view`: the branch when it is here; `read`: its host's pull requests were read, so `pr` missing means there is none. */
export function ticketNext(x: { done: boolean; shipped: boolean; branch?: string | null; view?: BranchView; pr?: PrSummary; read: boolean }): "start" | "branch" | "open" | "pr" | undefined {
  const { view: v, pr } = x;
  if (pr && (pr.state === "open" || pr.state === "draft")) return "pr";
  if (x.shipped || pr?.state === "merged" || v?.merged) return undefined;
  if (x.read && v?.parent && v.ahead > 0 && !isDiverged(v)) return "open";
  if (x.done) return undefined;
  return x.branch ? "branch" : "start";
}
