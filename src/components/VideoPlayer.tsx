import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { streamUrl } from "../api/agentFile";
import { useAgentFile } from "../api/hooks";
import { isTauri } from "../api/transport";
import { t } from "../i18n";
import { Icon } from "./Icon";
import { SaveFile } from "./SaveFile";

const MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

const ext = (path: string) => path.slice(path.lastIndexOf(".") + 1).toLowerCase();

export const isVideo = (path?: string) => !!path && ext(path) in MIME;

/** Video file `path` agent `session` was sent or shares, in the webview's own player. */
export function VideoPlayer({ session, path }: { session: string; path: string }) {
  const name = path.split(/[\\/]/).pop() ?? path;
  // Asked first, as in AudioPlayer: WebKitGTK without the GStreamer plugins for the format crashes its web process on a <video>.
  const playable = useMemo(() => document.createElement("video").canPlayType(MIME[ext(path)]) !== "", [path]);
  // On the phone page it plays while it loads, and the Linux app reads it from disk. Whole, as everywhere else, when that fails (an older engine, no service worker).
  const [stream, setStream] = useState(() => streamUrl(session, path));
  const file = useAgentFile(session, path, playable && !stream);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [full, setFull] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  // The Linux app turns WebKit's full screen off, as it aborts the app, and the player's button with it (src-tauri/src/lib.rs).
  const linuxApp = isTauri && "gtk" in document.documentElement.dataset;

  // Full screen: the player over everything (the top layer, the same <video>, still playing) and the window full screen,
  // unless it already was. Escape leaves both.
  useLayoutEffect(() => {
    if (!full) return;
    box.current?.showPopover();
    const win = import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const w = getCurrentWindow();
      if (await w.isFullscreen()) return;
      await w.setFullscreen(true);
      return w;
    });
    win.catch(() => {});
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setFull(false);
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      win.then((w) => w?.setFullscreen(false)).catch(() => {});
    };
  }, [full]);

  useEffect(() => {
    if (!file.data) return;
    // WebKitGTK 2.50 with the AppImage's GStreamer 1.20 reads a blob: video's first seconds back wrong after a seek there: grey
    // frames until the next keyframe. A data: URL it reads once, in order, and seeks right, up to 64 MiB. The CSP's media-src allows data:
    // for it (src-tauri/tauri.conf.json): without it the release build refuses the video and shows "Can't play".
    if ("gtk" in document.documentElement.dataset) return setUrl(`data:${MIME[ext(path)]};base64,${file.data}`);
    const u = URL.createObjectURL(new Blob([Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0))], { type: MIME[ext(path)] }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file.data, path]);

  if (file.isError) return <span className="ag-video faint">{t("Could not load {name}", { name })}</span>;
  // It can still be saved, to play it elsewhere.
  if (!playable || failed)
    return (
      <span className="ag-video">
        <span className="ag-video-bar">
          <span className="ellipsis faint">{t("Can't play {name}", { name })}</span>
          <SaveFile session={session} path={path} url={url} />
        </span>
      </span>
    );
  return (
    // Dropping `popover` takes it out of the top layer.
    <span ref={box} className="ag-video" role="group" aria-label={name} popover={full ? "manual" : undefined}>
      {stream ? (
        // "none" in the Linux app: see below.
        <video key="stream" src={stream} controls playsInline preload={linuxApp ? "none" : "metadata"} aria-label={name} onError={() => setStream(undefined)} />
      ) : url ? (
        // Loaded only on the first play, as in AudioPlayer: the AppImage's GStreamer holds a play back as long as the file sat loaded.
        <video src={url} controls preload="none" aria-label={name} onError={() => setFailed(true)} />
      ) : (
        <span className="spinner" />
      )}
      <span className="ag-video-bar">
        <span className="ellipsis">{name}</span>
        <SaveFile session={session} path={path} url={url} />
        {linuxApp && (stream || url) && (
          <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={full ? t("Exit full screen") : t("Full screen {name}", { name })} data-tip={full ? undefined : t("Full screen")} onClick={() => setFull(!full)}>
            <Icon name={full ? "minimize" : "maximize"} />
          </button>
        )}
      </span>
    </span>
  );
}
