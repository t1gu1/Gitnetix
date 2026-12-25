import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { useAuthors, useConfig, useTeamActivity } from "../api/hooks";
import { rpc } from "../api/transport";
import type { UserProfile } from "../api/types";
import { useNav } from "../lib/nav";
import { useStoredFlag } from "../lib/stored";

/** Profile setting, edited with the profile: show authors' Gravatar pictures instead of initials. */
export const GRAVATAR_KEY = "gnx.avatar.gravatar";

const hashes = new Map<string, Promise<string>>();

/** Gravatar's SHA-256 of the trimmed, lowercased email. */
function gravatarHash(email: string) {
  const key = email.trim().toLowerCase();
  let h = hashes.get(key);
  if (!h) {
    h = crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(key))
      .then((b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join(""));
    hashes.set(key, h);
  }
  return h;
}

/** First letters of the first and last names, or the first two letters of a single name. */
function initials(name: string) {
  const words = name.trim().split(/\s+/);
  const two = words.length > 1 ? [...words[0]][0] + [...words[words.length - 1]][0] : [...words[0]].slice(0, 2).join("");
  return two.toUpperCase();
}

/** What an avatar `size` px wide shows: always two initials. From 22px they keep the 11px text floor; a smaller disc
 * sets them at half its size, under the floor, so both still fit. */
function face(name: string, size: number) {
  return { text: initials(name), fontSize: Math.max(Math.round(size * 0.42), Math.min(11, size / 2)) };
}

/** `email`'s Gravatar picture, `size` px wide: null without an email or until its hash is known. It fails to load when none is set. */
export function useGravatar(email: string | undefined, size: number) {
  const [src, setSrc] = useState<string | null>(null);
  // No crypto.subtle outside a secure context: no picture.
  const want = !!email && !!globalThis.crypto?.subtle;
  useEffect(() => {
    setSrc(null);
    if (!want) return;
    let live = true;
    gravatarHash(email!).then((h) => live && setSrc(`https://gravatar.com/avatar/${h}?s=${size * 2}&d=404`), () => {});
    return () => {
      live = false;
    };
  }, [want, email, size]);
  return src;
}

/** Whether two names or emails are the same, whatever their case and surrounding spaces. */
const same = (a?: string, b?: string) => !!a && a.trim().toLowerCase() === b?.trim().toLowerCase();

/** The name and email Git commits with where a profile leaves its identity empty. */
export const gitIdentityQuery = { queryKey: ["gitIdentity"], queryFn: () => rpc<{ name: string; email: string }>("git.identity"), staleTime: Infinity };
export const useGitIdentity = () => useQuery(gitIdentityQuery).data;

/**
 * The round picture of a person, the one avatar of the app: their Gravatar, else their two initials.
 * One neutral disc for everyone. `name` and `email`: an author, assignee or reviewer. Their Gravatar shows when the profile
 * turns authors' Gravatars on; yours always, like your profile's, found by name too when only a name is known.
 * Known by name only, the first picture that loads: their Gitnetix account's (a teammate), `picture` (the tracker's),
 * then the Gravatar of the email they commit with in the open project. Full name in the tooltip; `decorative` when it shows beside it anyway.
 * `profile`: a profile's, drawn from the identity it commits with, always with its Gravatar.
 * It sits beside the profile's name or in a labelled button, so it stays out of the accessibility tree.
 */
export function Avatar({ profile, picture, size = 16, decorative, ...person }: { name?: string; email?: string; picture?: string; profile?: Pick<UserProfile, "name" | "git">; size?: number; decorative?: boolean }) {
  const [gravatar] = useStoredFlag(GRAVATAR_KEY);
  const cfg = useConfig().data;
  const fromGit = useGitIdentity();
  const { projectId } = useNav();
  const named = !profile && !!person.name;
  // A name alone (a ticket's assignee, a sprint's person) that is one of your Git names takes its email: your picture shows there too.
  const yours = named && !person.email ? [...(cfg?.userProfiles ?? []).map((p) => p.git), fromGit].find((g) => !!g?.email && same(g.name, person.name)) : undefined;
  // Someone else's name alone: the email they commit with here, for their Gravatar.
  const unknown = named && !person.email && !yours;
  const committed = useAuthors(projectId, unknown && gravatar)?.get((person.name ?? "").trim().toLowerCase());
  // A teammate's picture on their Gitnetix account.
  const team = useTeamActivity(named ? projectId : undefined).data?.find((m) => same(m.name ?? "", person.name) || same(m.login, person.name))?.avatarUrl;
  // Left empty, a profile commits with Git's own identity. Unknown (a profile on the account): its name alone.
  const id = profile ? profile.git && (profile.git.name || profile.git.email ? profile.git : fromGit) : { name: person.name, email: person.email || yours?.email || (unknown ? committed : undefined) };
  const name = id?.name || profile?.name || "";
  const email = id?.email || undefined;
  // Your own commits and names wear the Gravatar your profile's avatar already asks for.
  const mine = !!yours || (!!email && same(email, cfg?.profiles[0]?.email));
  const grav = useGravatar(profile || gravatar || mine ? email : undefined, size);
  // A tracker's picture can be a Gravatar link too (Jira's): it follows the same setting.
  const tracker = picture?.startsWith("https://secure.gravatar.com/") && !gravatar && !mine ? undefined : picture;
  // The first picture that loads, in that order; none, the initials.
  const [failed, setFailed] = useState<string[]>([]);
  const pic = [team, tracker, grav].find((u): u is string => !!u && !failed.includes(u));
  // A profile's disc keeps its place while the form's names are still empty.
  if (!name && !profile) return null;
  const f = face(name, size);
  return (
    <span
      className="user-avatar"
      {...(decorative || profile ? { "aria-hidden": true } : { "data-tip": name, "aria-label": name, role: "img" })}
      style={{ width: size, height: size, fontSize: f.fontSize }}
    >
      {pic ? <img src={pic} alt="" width={size} height={size} onError={() => setFailed((f) => [...f, pic])} /> : <span>{f.text}</span>}
    </span>
  );
}
