import { useSyncExternalStore } from "react";

import type { GenLangs } from "../api/types";

export type TextKind = keyof GenLangs;

/** The text a call has AI write in the project's language, null when it writes none or says in which one. An existing
 *  ticket (`title`) is rewritten in its own. */
export function writes(method: string, p: Record<string, unknown>): TextKind | null {
  switch (method) {
    case "workspace.commitMessage": return "commit";
    case "workspace.commit": return String(p.message ?? "").trim() ? null : "commit";
    case "branches.merge": return p.squash && p.squashAi ? "commit" : null;
    case "prs.generate": return "pr";
    case "prs.create": return p.title == null ? "pr" : null;
    case "tickets.draft":
    case "tickets.study": return p.language || p.title != null ? null : "ticket";
    case "notes.generate": return p.language ? null : "release";
    default: return null;
  }
}

/** One project's language being asked for: `suggested`, its recent commits' when they tell. */
interface Ask {
  projectId: string;
  suggested: string | null;
  answer: Promise<boolean>;
  end: (ok: boolean) => void;
}

let asks: Ask[] = [];
const listeners = new Set<() => void>();
const set = (next: Ask[]) => {
  asks = next;
  listeners.forEach((l) => l());
};

/** Asks which language AI writes a project's texts in: true once picked and saved, false when closed. Texts asked for
 *  meanwhile share the one question; another project's waits its turn. */
export function askLanguage(projectId: string, suggested: string | null): Promise<boolean> {
  const open = asks.find((a) => a.projectId === projectId);
  if (open) return open.answer;
  let resolve!: (ok: boolean) => void;
  const answer = new Promise<boolean>((r) => (resolve = r));
  const end = (ok: boolean) => {
    set(asks.filter((a) => a.projectId !== projectId));
    resolve(ok);
  };
  set([...asks, { projectId, suggested, answer, end }]);
  return answer;
}

/** The question to show now. */
export const asked = (): Ask | undefined => asks[0];

export const useLanguageAsk = () =>
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, asked);
