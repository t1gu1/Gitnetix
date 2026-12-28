import { useState } from "react";

import { agentBlob } from "../api/agentFile";
import { queryClient } from "../api/hooks";
import { downloadAgentFile, downloadDataUrl, isLocal } from "../api/transport";
import { t } from "../i18n";
import { toast } from "../lib/toast";
import { Icon } from "./Icon";

/** Download button for file `path` that agent `session` was sent or shares (a sound, a video). The desktop app saves it in
 * Downloads. Elsewhere the browser downloads `url`, the page's copy, or without one the file, read from the computer first. */
export function SaveFile({ session, path, url }: { session: string; path: string; url?: string }) {
  const name = path.split(/[\\/]/).pop() ?? path;
  const [busy, setBusy] = useState(false);
  const failed = (e: unknown) => toast(t("Could not save {name}: {error}", { name, error: String(e) }), "error");
  const click = (href: string) => {
    const a = document.createElement("a");
    a.href = href;
    a.download = name;
    a.click();
  };
  const save = () => {
    if (!isLocal) {
      if (url) return click(url);
      setBusy(true);
      return void agentBlob(session, path)
        .then((b) => {
          const u = URL.createObjectURL(b);
          click(u);
          // The browser reads it after the click: a minute is plenty.
          setTimeout(() => URL.revokeObjectURL(u), 60_000);
        })
        .catch(failed)
        .finally(() => setBusy(false));
    }
    downloadAgentFile(session, path)
      .catch((e) => {
        // A file outside its attachments folder, read from disk, which the engine won't copy: the page's copy goes.
        const b64 = queryClient.getQueryData<string>(["agentFile", session, path]);
        return b64 ? downloadDataUrl(name, `data:application/octet-stream;base64,${b64}`) : Promise.reject(e);
      })
      .then((to) => toast(t("Saved to {path}", { path: to }), "ok"), failed);
  };
  return (
    <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={t("Download {name}", { name })} data-tip={isLocal ? t("Save to Downloads") : t("Download")} disabled={busy} onClick={save}>
      {busy ? <span className="spinner" /> : <Icon name="download" />}
    </button>
  );
}
