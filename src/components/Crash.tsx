import { Component, type ReactNode, useEffect, useState } from "react";
import type { Update } from "@tauri-apps/plugin-updater";

import { isPhoneApp } from "../api/transport";
import { t, useLang } from "../i18n";
import { trackError } from "../lib/usage";
import { checkUpdate, updatePage } from "./UpdatePrompt";
import { ErrorBox } from "./ui";

/** Around the whole app: an error while drawing shows here, not a blank window. The update prompt is inside the app,
 * so this one offers the newer release that may fix it, or else the app could never update itself again. */
export class Crash extends Component<{ children: ReactNode }, { error?: unknown }> {
  state: { error?: unknown } = {};
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidCatch(error: unknown) {
    trackError(error);
  }
  render() {
    return this.state.error === undefined ? this.props.children : <Crashed error={this.state.error} />;
  }
}

function Crashed({ error }: { error: unknown }) {
  // Outside the app's root, which re-renders the rest when the language loads or changes.
  useLang();
  const [update, setUpdate] = useState<Update | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  useEffect(() => {
    // The phone page reloads onto a newer build by itself. A browser has no updater: the check fails, nothing shows.
    (isPhoneApp ? updatePage().then(() => null) : checkUpdate()).then(setUpdate, () => {});
  }, []);
  const install = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await update!.downloadAndInstall();
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      setFailed(e);
      setBusy(false);
    }
  };
  return (
    <div className="empty" style={{ maxWidth: 640, margin: "12vh auto 0", display: "grid", gap: 14, fontFamily: "var(--sans)" }}>
      <strong style={{ color: "var(--fg)", fontSize: 15 }}>{t("Gitnetix could not show this window")}</strong>
      <ErrorBox error={error} />
      {update && (
        <>
          <span>{t("Gitnetix {version} is out and may fix this.", { version: update.version })}</span>
          <button type="button" className="btn btn-primary btn-md" style={{ justifySelf: "center" }} disabled={busy} onClick={install}>
            {busy ? t("Downloading…") : t("Update and restart")}
          </button>
        </>
      )}
      <ErrorBox error={failed} />
    </div>
  );
}
