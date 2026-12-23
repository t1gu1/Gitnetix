import { queryClient } from "../api/hooks";
import { downloadAgentFile, downloadDataUrl, isLocal } from "../api/transport";
import { t } from "../i18n";
import { toast } from "../lib/toast";
import { Icon } from "./Icon";

/** Download button for file `path` that agent `session` was sent or shares (a sound, a video). The desktop app saves it in
 * Downloads. Elsewhere the browser downloads `url`, the page's copy, so the button waits for it. */
export function SaveFile({ session, path, url }: { session: string; path: string; url?: string }) {
  const name = path.split(/[\\/]/).pop() ?? path;
  const save = () => {
    if (!isLocal) {
      const a = document.createElement("a");
      a.href = url!;
      a.download = name;
      return a.click();
    }
    downloadAgentFile(session, path)
      .catch((e) => {
        // A file outside its attachments folder, read from disk, which the engine won't copy: the page's copy goes.
        const b64 = queryClient.getQueryData<string>(["agentFile", session, path]);
        return b64 ? downloadDataUrl(name, `data:application/octet-stream;base64,${b64}`) : Promise.reject(e);
      })
      .then((to) => toast(t("Saved to {path}", { path: to }), "ok"), (e) => toast(t("Could not save {name}: {error}", { name, error: String(e) }), "error"));
  };
  if (!isLocal && !url) return null;
  return (
    <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={t("Download {name}", { name })} data-tip={isLocal ? t("Save to Downloads") : t("Download")} onClick={save}>
      <Icon name="download" />
    </button>
  );
}
