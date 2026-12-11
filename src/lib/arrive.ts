import type { QueryClient } from "@tanstack/react-query";

import { rpc } from "../api/transport";
import type { Config, ProjectSummary, UserProfile } from "../api/types";

/** The profile the app opens on after a switch, greeted once by ProfileSplash (which clears it). `menu`: the settings
 * were open, open them again. */
export const arrival: { next: { profile: UserProfile; menu: boolean } | null } = { next: null };

/** The profile this window is moving to, while it does. */
let movingTo: string | null = null;

/** Once the engine is on `p`: drop all that was on screen, the other profile's, and start over on `p` (App keys the
 * screens by profile). The switch's reply and the engine's event can both ask for it: the second does nothing. */
export async function arriveAt(qc: QueryClient, p: UserProfile, menu = false) {
  if (movingTo === p.id) {
    if (menu && arrival.next) arrival.next.menu = true;
    return;
  }
  movingTo = p.id;
  arrival.next = { profile: p, menu };
  try {
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "config" });
    // Its project tabs then show with the first frame instead of popping in.
    await qc.prefetchQuery({ queryKey: ["projects"], queryFn: () => rpc<ProjectSummary[]>("projects.list") });
    await qc.refetchQueries({ queryKey: ["config"] });
  } finally {
    movingTo = null;
  }
}

/** On `configChanged` or `missed`: when the engine is on another profile than this window (switched from another window
 * on the same engine, such as the phone, or while this one slept), start over on it. Read outside the cache first: cached,
 * the new profile would remount the screens on the old one's projects, whose ids the engine no longer knows. Resolves
 * whether the window moved, or is moving; when not, the config read is cached. */
export async function followEngine(qc: QueryClient): Promise<boolean> {
  const c = await rpc<Config>("config.get");
  // A move under way refetches all this itself.
  if (movingTo) return true;
  const shown = qc.getQueryData<Config>(["config"])?.activeProfile;
  const p = c.userProfiles.find((x) => x.id === c.activeProfile);
  if (!shown || !p || p.id === shown) {
    qc.setQueryData(["config"], c);
    return false;
  }
  await arriveAt(qc, p);
  return true;
}
