import { useSyncExternalStore } from "react";

import type { Ticket, TicketPlace, TicketStudy } from "../api/types";

/** Each tracker's name, by `Ticket["source"]`. */
export const TRACKERS: Record<Ticket["source"], string> = { jira: "Jira", trello: "Trello", asana: "Asana", linear: "Linear", github: "GitHub" };

/** What the new ticket dialog opens on: a request typed in it, a branch's work (the ticket then becomes the branch's),
 *  the draft a ticket study wrote, on its review step, or an existing ticket to rewrite. */
export interface TicketAsk {
  projectId: string;
  branch?: string;
  study?: { id: string; to: TicketStudy; title: string; body: string };
  /** A ticket its tracker refused: the dialog opens back on its review step with it. `place` as the dialog keys places. */
  draft?: { title: string; body: string; place: string; kind: string; version: string };
  /** An existing ticket to rewrite, and its tracker: the dialog saves its new title and description there instead. With
   *  `study`, the draft the ticket study wrote for it. */
  edit?: { key: string; source: Ticket["source"] };
}

let ask: TicketAsk | null = null;
const listeners = new Set<() => void>();
const set = (a: TicketAsk | null) => {
  ask = a;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const openNewTicket = (a: TicketAsk) => set(a);

export const useTicketAsk = () => useSyncExternalStore(subscribe, () => ask);

export const closeNewTicket = () => set(null);

/** The title and description of a ticket study's reply: its last ticket between a `[[TICKET]]` and an `[[END]]` line, laid out
 *  as the title's line, a blank line, then the description. None when the reply holds no ticket (a question, say). Like the
 *  engine's `split_ticket`. */
export function ticketDraft(reply: string): { title: string; body: string } | null {
  const at = reply.lastIndexOf("[[TICKET]]");
  if (at < 0) return null;
  let inner = reply.slice(at + "[[TICKET]]".length);
  const end = inner.indexOf("[[END]]");
  if (end >= 0) inner = inner.slice(0, end);
  inner = inner.trim();
  // A model that wraps it in a code fence anyway.
  if (inner.startsWith("```")) inner = inner.slice(inner.indexOf("\n") + 1).replace(/```\s*$/, "").trim();
  const nl = inner.indexOf("\n");
  const first = nl < 0 ? inner : inner.slice(0, nl);
  const title = first.replace(/^#+/, "").trim().replace(/^(Title|Titre|Titel|Título|タイトル|标题)\s*[:：]/, "").trim().replace(/^\*+|\*+$/g, "").trim();
  return title ? { title, body: nl < 0 ? "" : inner.slice(nl + 1).trim() } : null;
}

// The words below are what trackers name their kinds in the app's languages, as the engine's (tickets/mod.rs).
const FEATURE = /feature|story|enhancement|improvement|fonctionnalit|r[ée]cit|funktion|verbesserung|funci[oó]n|funcionalidad|historia|mejora|機能|改善|ストーリー|功能|改进|(?<!长篇)故事/i;
const BUG = /bug|bogue|défaut|defect|fehler|error|バグ|不具合|缺陷|故障/i;
const ISSUE = new RegExp(`${BUG.source}|issue|incident|incidencia`, "i");

/** A bug by its type: "Bug", "Bogue", "Fehler", or a GitHub issue labelled as one. */
export const isBug = (t: { kind: string }) => BUG.test(t.kind);

// A template's name and the tracker kinds its words point to, in the order the dialog lists them: "Feature" files as a
// Jira Story (Récit), "Bug / Issue" as a Bug.
const WORDS: [RegExp, RegExp][] = [
  [FEATURE, FEATURE],
  [ISSUE, ISSUE],
  [/task|chore|t[aâ]che|aufgabe|tarea|タスク|任务/i, /task|chore|t[aâ]che|aufgabe|tarea|タスク|任务|to.?do/i],
];

/** `items` with the ones `order` matches by name first, in its order; the rest keep theirs. */
function byWords<T extends { name: string }>(items: T[], order: RegExp[]): T[] {
  const rank = (name: string) => {
    const i = order.findIndex((r) => r.test(name));
    return i < 0 ? order.length : i;
  };
  return [...items].sort((a, b) => rank(a.name) - rank(b.name));
}

/** Ticket templates as the dialog lists them: Feature, Bug, Task, then the others. */
export const sortTemplates = <T extends { name: string }>(templates: T[]) => byWords(templates, WORDS.map(([t]) => t));

/** A place's kinds as the dialog lists them: Story, Bug, Task, Epic, then the tracker's order. */
export const sortKinds = <T extends { name: string }>(kinds: T[]) => byWords(kinds, [...WORDS.map(([, k]) => k), /epic|[ée]pique|épica|エピック|史诗|长篇故事/i]);

/** The kind a ticket written with `template` (its name) is filed as in `place`: the one of the same name, else the first its
 *  words point to, else none (Jira's first type, since Jira needs one). */
export function kindFor(template: string, place: TicketPlace | undefined): string {
  const kinds = place?.kinds ?? [];
  const same = kinds.find((k) => k.name.toLowerCase() === template.trim().toLowerCase());
  if (same) return same.id;
  for (const [t, k] of WORDS) {
    const hit = t.test(template) ? kinds.find((x) => k.test(x.name)) : undefined;
    if (hit) return hit.id;
  }
  return place?.kindRequired ? (kinds[0]?.id ?? "") : "";
}

/** The template a ticket filed as `kind` (an id of `place`) is written with: the one of the same name, else the first its
 *  words point to, else none. */
export function templateFor<T extends { name: string }>(kind: string, place: TicketPlace | undefined, templates: T[]): T | undefined {
  const name = place?.kinds.find((k) => k.id === kind)?.name.trim().toLowerCase();
  if (!name) return undefined;
  const words = WORDS.find(([, k]) => k.test(name));
  return templates.find((t) => t.name.trim().toLowerCase() === name) ?? (words && templates.find((t) => words[0].test(t.name)));
}
