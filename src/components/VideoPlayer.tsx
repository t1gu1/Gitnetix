import { useEffect, useMemo, useState } from "react";

import { useAgentFile } from "../api/hooks";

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
  const file = useAgentFile(session, path, playable);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!file.data) return;
    const u = URL.createObjectURL(new Blob([Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0))], { type: MIME[ext(path)] }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file.data, path]);

  if (file.isError) return <span className="ag-video faint">Could not load {name}</span>;
  if (!playable || failed) return <span className="ag-video faint">Can't play {name}</span>;
  return (
    <span className="ag-video" role="group" aria-label={name}>
      {url ? (
        // Loaded only on the first play, as in AudioPlayer: the AppImage's GStreamer holds a play back as long as the file sat loaded.
        <video src={url} controls preload="none" aria-label={name} onError={() => setFailed(true)} />
      ) : (
        <span className="spinner" />
      )}
      <span className="ellipsis">{name}</span>
    </span>
  );
}
