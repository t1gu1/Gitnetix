import type { BranchView, TeamMate } from "../api/types";
import { ago } from "./format";

/** What others do on a branch, for its box and card. `name` and `email` give the avatar. */
export type TeamLine = { name: string; email?: string; text: string; tip: string; working: boolean };

/** A first name, else the GitHub login. */
const firstName = (name?: string | null, login = "") => name?.trim().split(/\s+/)[0] || login;
/** "10m ago", "just now", or "on 3/2/2026" past a month. */
const when = (iso: string) => {
  const a = ago(iso);
  return a.endsWith("ago") || a === "just now" ? a : `on ${a}`;
};

/**
 * Who works on a branch now, a sign to leave it alone: teammates whose agent works on it (Team plan, told by their Gitnetix). Else who committed on it
 * last: a teammate's Gitnetix tells commits not pushed yet, and a branch only on origin shows its last commit's author.
 */
export function teamLine(b: BranchView, mates: TeamMate[] | undefined, me: string): TeamLine | undefined {
  const on = (mates ?? []).filter((m) => m.branch === b.name);
  const working = on.filter((m) => m.agent);
  if (working.length) {
    const names = working.map((m) => firstName(m.name, m.login));
    const who = names.length === 1 ? `${names[0]} is` : names.length === 2 ? `${names[0]} and ${names[1]} are` : `${names[0]} and ${names.length - 1} others are`;
    const tip = [...working.map((m) => `${m.name || m.login} (@${m.login}): ${m.agent} is working on ${b.name} now`), "What you push to it now may clash with their work."].join("\n");
    return { name: working[0].name || working[0].login, text: `${who} working on this now`, tip, working: true };
  }
  const commits: { name: string; email?: string; who: string; at: string; tip: string }[] = on
    .filter((m) => m.commitAt)
    .map((m) => ({ name: m.name || m.login, who: firstName(m.name, m.login), at: m.commitAt!, tip: `${m.name || m.login} (@${m.login}) committed on ${b.name} ${when(m.commitAt!)}, said their Gitnetix. It may not be pushed yet.` }));
  if (b.role === "branch" && b.remote && !b.local && b.author) {
    const you = !!me && b.email.toLowerCase() === me;
    commits.push({ name: b.author, email: b.email, who: you ? "you" : firstName(b.author), at: b.date, tip: `The last commit on origin's ${b.name}, by ${you ? "you" : b.author}` });
  }
  const last = commits.sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0];
  return last && { name: last.name, email: last.email, text: `${last.who} committed ${when(last.at)}`, tip: last.tip, working: false };
}
