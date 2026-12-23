import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Update } from "@tauri-apps/plugin-updater";

import { queryClient } from "../api/hooks";
import { isLocal, openExternal, rpc } from "../api/transport";
import { locale, num, t, tn } from "../i18n";
import { useIdle } from "../lib/motion";
import { useNotify } from "../lib/useNews";
import { notes, releasesBetween, updateRequired, type ReleaseNote } from "../lib/releaseNotes";
import { progress, toast } from "../lib/toast";
import { Icon } from "./Icon";
import { ErrorBox, Markdown, Modal } from "./ui";

/** The version this app runs: a dev build keeps 0.1.0 in its config, so it goes by the newest release tag. */
export const devVersion = import.meta.env.DEV ? __DEV_TAG__?.replace(/^v/, "") : undefined;

/** The kill switch: the feed names a minimum version past this one, so the prompt can't be closed. */
const required = (u: Update) => updateRequired(u.rawJson, devVersion ?? u.currentVersion);

let show: (u: Update) => void = () => {};

const NEWER = ["newerRelease"];
const EVERY = 15 * 60_000;
// shortcut: the newest 100 releases only, enough for anyone under 100 releases behind; page through past that.
const RELEASES = "https://api.github.com/repos/t1gu1/Gitnetix/releases?per_page=100";
const ALL_RELEASES = "https://gitnetix.app/releases/";

const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { month: "short", day: "numeric", year: "numeric" });

/** Asks GitHub for a newer release. Null when this is the latest. */
async function newer(): Promise<Update | null> {
  const { check } = await import("@tauri-apps/plugin-updater");
  const u = await check();
  // The updater compares with 0.1.0 in a dev build: only a release past its tag is newer.
  return !u || (devVersion && u.version.localeCompare(devVersion, undefined, { numeric: true }) <= 0) ? null : u;
}

/** Asks GitHub for a newer release and, when there is one, opens the prompt to install it. Null when this is the latest. */
export async function checkUpdate(): Promise<Update | null> {
  const u = await newer();
  queryClient.setQueryData(NEWER, u);
  if (u) show(u);
  return u;
}

/** The newer release {@link UpdatePrompt} found, for the dots on the settings gear and the menu's update button; none
 * with Gitnetix updates off in Settings > Notifications. */
export function useNewerRelease() {
  const found = useQuery({ queryKey: NEWER, queryFn: newer, enabled: false }).data;
  return useNotify()[0].update ? found : undefined;
}

/** The phone page (app.gitnetix.app) has no updater, and one saved to the home screen can stay open for days on an old
 * build. Each build renames its script: reloads when the site's index.html names another one. False when it is the same. */
export async function updatePage(): Promise<boolean> {
  // no-cache: asks the site past GitHub Pages' 10 minutes of max-age, and stores the answer for the reload below.
  const res = await fetch("/", { cache: "no-cache" });
  const src = (d: Document) => d.querySelector('script[type="module"][src]')?.getAttribute("src");
  const next = res.ok ? src(new DOMParser().parseFromString(await res.text(), "text/html")) : null;
  // A Wi-Fi sign-in page answers too: never reload onto a page that is not this app.
  if (!next) throw new Error(`the site answered ${res.status} without the app`);
  if (next === src(document)) return false;
  location.reload();
  return true;
}

/** Settings' update button on the desktop app. */
export function CheckAndUpdate() {
  const [checking, setChecking] = useState(false);
  const newer = useNewerRelease();
  const check = () => {
    setChecking(true);
    checkUpdate()
      .then((u) => !u && toast(t("Gitnetix is up to date"), "ok"))
      .catch((e) => toast(t("Could not check for updates: {error}", { error: String(e) }), "error"))
      .finally(() => setChecking(false));
  };
  return (
    <button type="button" className="btn btn-ghost btn-sm" disabled={checking} onClick={check} data-tip={newer ? t("Gitnetix {version} is available", { version: newer.version }) : undefined}>
      {newer && !checking && <span className="update-dot" aria-hidden />}
      {checking ? t("Checking…") : t("Check and update")}
    </button>
  );
}

const COMPUTER_NEWER = ["computerNewer"];

/** Off the desktop: the newer release the computer this reaches would install (`app.newer`), for the dots on the Update
 * computer buttons. Asks every 15 minutes, paused while idle; none with Gitnetix updates off in Settings > Notifications,
 * or from a computer too old to tell. */
export function useComputerNewer() {
  const idle = useIdle();
  const found = useQuery({
    queryKey: COMPUTER_NEWER,
    queryFn: () => rpc<string | null>("app.newer"),
    enabled: !isLocal && !idle,
    staleTime: EVERY,
    refetchInterval: EVERY,
    retry: false,
  }).data;
  return useNotify()[0].update ? found : undefined;
}

/** Off the desktop: updates Gitnetix on the computer this reaches (`app.update`), which restarts by itself once installed. */
export function updateComputer() {
  const p = progress(t("Checking the computer for updates…"));
  rpc<string | null>("app.update").then(
    (v) => {
      queryClient.setQueryData(COMPUTER_NEWER, null);
      p.end(v ? t("Updating the computer to Gitnetix {version}. It restarts by itself.", { version: v }) : t("Gitnetix is up to date on the computer"));
    },
    (e) => p.end(t("Could not update the computer: {error}", { error: e instanceof Error ? e.message : String(e) }), "error"),
  );
}

/** On launch, asks to install a newer release published on GitHub; `checkUpdate` asks again on demand.
 *  Then checks again every 15 minutes, only the dots telling of a find, unless the kill switch requires it: then the
 *  prompt opens on any check, past the Notifications setting, and can't be closed. */
export function UpdatePrompt() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const idle = useIdle();
  const [{ update: tellUpdate }] = useNotify();
  // Paused while idle or hidden, as the animations; back from idle past 15 minutes, it checks at once and the 15 minutes start over.
  // A required update stops it. Any other find doesn't, so a kill switch turned on later still reaches an app left open.
  const found = useQuery({
    queryKey: NEWER,
    queryFn: newer,
    enabled: (q) => isLocal && !import.meta.env.DEV && !idle && !(q.state.data && required(q.state.data)),
    staleTime: EVERY,
    refetchInterval: EVERY,
    retry: false,
  });
  // Only the launch check opens the prompt, or any check of a required update; offline, the next launch tries again.
  const launched = useRef(false);
  useEffect(() => {
    if (found.isPending) return;
    const first = !launched.current;
    launched.current = true;
    // Off in Settings > Notifications: Check and update still opens it.
    if (found.data && (required(found.data) || (first && tellUpdate))) setUpdate(found.data);
  }, [found.data, found.isPending]);

  useEffect(() => {
    show = setUpdate;
  }, []);

  const from = devVersion ?? update?.currentVersion ?? "";
  const between = useQuery({
    queryKey: ["releasesBetween", from, update?.version],
    queryFn: async () => {
      const res = await fetch(RELEASES, { headers: { Accept: "application/vnd.github+json" } });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      return releasesBetween(await res.json(), from, update!.version);
    },
    enabled: !!update,
    staleTime: Infinity,
    retry: false,
  });

  if (!update) return null;

  // Until GitHub answers (or when it can't), and while its list lags behind the updater's feed, the feed's notes stand in for the newest.
  const list = between.data ?? [];
  const shown: ReleaseNote[] = list[0]?.version === update.version ? list : [{ version: update.version, body: notes(update.body) }, ...list];

  const install = async () => {
    setError(null);
    setProgress(0);
    let total = 0;
    let done = 0;
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        else if (e.event === "Progress") {
          done += e.data.chunkLength;
          if (total) setProgress(Math.min(99, Math.round((done / total) * 100)));
        }
      });
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      setError(e);
      setProgress(null);
    }
  };

  const busy = progress !== null;
  const close = () => !busy && setUpdate(null);
  const must = required(update);
  const v = { version: from };
  const behind = shown.length;
  // One whole sentence per case: a dev build or a release, past the kill switch or not, how far behind once GitHub answers.
  const sub = devVersion
    ? between.data
      ? must
        ? tn(behind, "You have a dev build of {version}, which no longer works, {n} release behind", "You have a dev build of {version}, which no longer works, {n} releases behind", v)
        : tn(behind, "You have a dev build of {version}, {n} release behind", "You have a dev build of {version}, {n} releases behind", v)
      : must
        ? t("You have a dev build of {version}, which no longer works", v)
        : t("You have a dev build of {version}", v)
    : between.data
      ? must
        ? tn(behind, "You have {version}, which no longer works, {n} release behind", "You have {version}, which no longer works, {n} releases behind", v)
        : tn(behind, "You have {version}, {n} release behind", "You have {version}, {n} releases behind", v)
      : must
        ? t("You have {version}, which no longer works", v)
        : t("You have {version}", v);

  return (
    <Modal
      title={must ? t("Update to Gitnetix {version} to keep using it", { version: update.version }) : t("Gitnetix {version} is available", { version: update.version })}
      sub={sub}
      // No close button, Escape or click outside: the app stays blocked until it updates.
      onClose={must ? undefined : close}
      width={920}
      height={820}
      footer={
        <>
          <button className="btn btn-primary btn-md" disabled={busy} onClick={install}>
            {busy ? t("Downloading… {percent}", { percent: num(progress / 100, { style: "percent" }) }) : t("Update and restart")}
          </button>
        </>
      }
    >
      <ErrorBox error={error} />
      {/* The releases as stations on a line, as on the website's releases page: the newest lit on top, yours at the end. */}
      <ol className="upd-line">
        {shown.map((r, i) => (
          <li key={r.version}>
            <div className="upd-meta">
              <i className="upd-stop" data-on={i === 0 || undefined} />
              <span className="upd-ver">{r.version}</span>
              {r.date && <time dateTime={r.date}>{day(r.date)}</time>}
              {i === 0 && <span className="tag inv">{t("release|Latest")}</span>}
            </div>
            {r.body ? <Markdown text={r.body} /> : <span className="muted">{t("No notes for this release.")}</span>}
          </li>
        ))}
        <li className="upd-yours">
          <div className="upd-meta">
            <i className="upd-stop" />
            <span className="upd-ver">{from}</span>
            <span className="tag">{t("release|Yours")}</span>
          </div>
          <button type="button" className="btn btn-md" onClick={() => void openExternal(ALL_RELEASES)}>
            {t("See all releases")} <Icon name="external" />
          </button>
        </li>
      </ol>
    </Modal>
  );
}
