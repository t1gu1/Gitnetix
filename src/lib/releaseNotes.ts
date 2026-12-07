// The Gitnetix releases the update prompt lists: GitHub's, between the installed version and the new one.

export type GitHubRelease = { tag_name: string; published_at: string | null; body: string | null; draft: boolean; prerelease: boolean };
export type ReleaseNote = { version: string; date?: string; body: string };

const order = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** A release body without the compare link GitHub ends each one with. */
export const notes = (body?: string | null) => (body ?? "").replace(/^\*\*Full Changelog\*\*.*$/m, "").trim();

/** The published releases after `from` up to `to`, newest first. Tags are "v0.36.7" or "0.37.0". */
export function releasesBetween(list: GitHubRelease[], from: string, to: string): ReleaseNote[] {
  return list
    .filter((r) => !r.draft && !r.prerelease)
    .map((r) => ({ version: r.tag_name.replace(/^v/, ""), date: r.published_at ?? undefined, body: notes(r.body) }))
    .filter((r) => order(r.version, from) > 0 && order(r.version, to) <= 0)
    .sort((a, b) => order(b.version, a.version));
}

/** True when the updater feed's `minimum_version`, set by the Kill switch workflow, is past `current`: that version must update. */
export function updateRequired(feed: Record<string, unknown>, current: string): boolean {
  const min = typeof feed.minimum_version === "string" ? feed.minimum_version.trim().replace(/^v/, "") : "";
  return !!min && order(current, min) < 0;
}
