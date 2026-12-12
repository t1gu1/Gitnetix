import type { BranchView, TeamMate } from "../api/types";
import { t, tn } from "../i18n";
import { ago } from "./format";

/** What others do on a branch, for its box and card. `name` and `email` give the avatar. */
export type TeamLine = { name: string; email?: string; text: string; tip: string; working: boolean };

/** A first name, else the GitHub login. */
const firstName = (name?: string | null, login = "") => name?.trim().split(/\s+/)[0] || login;
/** Whether ago() reads as a relative time ("10m ago", "just now"): under 30 days. Past that it gives a date, said "on 3/2/2026". */
const recent = (iso: string) => Date.now() - Date.parse(iso) < 30 * 86_400_000;
/** "Jules committed 10m ago", "you committed just now", or "on 3/2/2026" past a month. */
const committed = (who: string, you: boolean, iso: string) => {
  const when = ago(iso);
  if (recent(iso)) return you ? t("you committed {when}", { when }) : t("{name} committed {when}", { name: who, when });
  return you ? t("you committed on {date}", { date: when }) : t("{name} committed on {date}", { name: who, date: when });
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
    const text =
      names.length === 1
        ? t("{name} is working on this now", { name: names[0] })
        : names.length === 2
          ? t("{name} and {other} are working on this now", { name: names[0], other: names[1] })
          : tn(names.length - 1, "{name} and {n} other are working on this now", "{name} and {n} others are working on this now", { name: names[0] });
    const tip = [
      ...working.map((m) => t("{name} (@{login}): {agent} is working on {branch} now", { name: m.name || m.login, login: m.login, agent: m.agent!, branch: b.name })),
      t("What you push to it now may clash with their work."),
    ].join("\n");
    return { name: working[0].name || working[0].login, text, tip, working: true };
  }
  const commits: { name: string; email?: string; who: string; you: boolean; at: string; tip: string }[] = on
    .filter((m) => m.commitAt)
    .map((m) => {
      const v = { name: m.name || m.login, login: m.login, branch: b.name };
      const at = m.commitAt!;
      const tip = recent(at)
        ? t("{name} (@{login}) committed on {branch} {when}, said their Gitnetix. It may not be pushed yet.", { ...v, when: ago(at) })
        : t("{name} (@{login}) committed on {branch} on {date}, said their Gitnetix. It may not be pushed yet.", { ...v, date: ago(at) });
      return { name: m.name || m.login, who: firstName(m.name, m.login), you: false, at, tip };
    });
  if (b.role === "branch" && b.remote && !b.local && b.author) {
    const you = !!me && b.email.toLowerCase() === me;
    const tip = you ? t("The last commit on origin's {branch}, by you", { branch: b.name }) : t("The last commit on origin's {branch}, by {name}", { branch: b.name, name: b.author });
    commits.push({ name: b.author, email: b.email, who: firstName(b.author), you, at: b.date, tip });
  }
  const last = commits.sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0];
  return last && { name: last.name, email: last.email, text: committed(last.who, last.you, last.at), tip: last.tip, working: false };
}
