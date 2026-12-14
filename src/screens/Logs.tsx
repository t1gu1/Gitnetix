import { useEffect, useRef, useState } from "react";

import { useAction, useLog } from "../api/hooks";
import { isTauri } from "../api/transport";
import type { LogEntry } from "../api/types";
import { Icon } from "../components/Icon";
import { PageTools, SheetBox, SheetRow, tilde } from "../components/Sheet";
import { devVersion } from "../components/UpdatePrompt";
import { Seg } from "../components/ui";
import { locale, num, t } from "../i18n";
import { copyToClipboard } from "../lib/toast";

const line = (e: LogEntry) => `${new Date(e.at).toLocaleString()} ${e.error ? "ERROR " : ""}${e.text}`;
// Made once per language: the page shows up to 2,000 entries.
const times = new Map<string, Intl.DateTimeFormat>();
function time(at: string) {
  let f = times.get(locale());
  if (!f) times.set(locale(), (f = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit" })));
  return f.format(new Date(at));
}

/** An entry's text: a call's arguments faint ("Will attempt to x.y {…}"), an error's lines after its first faint too. */
function EntryText({ e }: { e: LogEntry }) {
  const [head, ...more] = e.text.split("\n");
  const call = !e.error && /^(Will attempt to \S+) (.+)$/s.exec(head);
  return (
    <span className="lgs-m">
      {call ? (
        <>
          {call[1]} <span className="faint">{call[2]}</span>
        </>
      ) : (
        head
      )}
      {more.length > 0 && <span className="faint">{`\n${more.join("\n")}`}</span>}
    </span>
  );
}

/** What the app tried and what failed since it started, to copy and share: this run's counts, the file every run goes to, then the entries, all or the errors, found by their text. */
export function LogsPane() {
  const log = useLog().data ?? [];
  const clear = useAction("log.clear", { invalidate: [["log"]] });
  const [only, setOnly] = useState<"all" | "errors">("all");
  const [find, setFind] = useState("");
  const errors = log.filter((e) => e.error).length;
  const term = find.trim().toLowerCase();
  const shown = log.filter((e) => (only === "all" || e.error) && (!term || e.text.toLowerCase().includes(term)));
  // The app's own version; a plain browser has no app to ask. A dev build shows the release tag it builds on.
  const [version, setVersion] = useState<string | null>(devVersion ?? null);
  // shortcut: the folder dirs picks (store.rs `data_dir`), wrong when GITNETIX_HOME moves it; ask the engine if that matters.
  const [file, setFile] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    if (!devVersion) import("@tauri-apps/api/app").then(({ getVersion }) => getVersion()).then(setVersion, () => {});
    import("@tauri-apps/api/path").then(({ configDir, join }) => configDir().then((d) => join(d, "gitnetix", "logs", "gitnetix.log"))).then(setFile, () => {});
  }, []);
  const box = useRef<HTMLDivElement>(null);
  // Follow new lines.
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown.length]);
  return (
    <div className="lgs">
      <div className="lgs-top">
        <section className="sheet-box" aria-label={t("This run")}>
          <header className="sheet-h">
            <h2 className="wtp-help" data-tip={t("Every action the app attempts and every error, since it started. Copy it to share with an agent.")} tabIndex={0}>
              {t("This run")}
            </h2>
            {log[0] && <span className="hint">{t("since {time}", { time: time(log[0].at) })}</span>}
            <PageTools>
              <button className="btn btn-sm" disabled={!log.length} onClick={() => copyToClipboard(log.map(line).join("\n"))}>
                <Icon name="copy" size={12} />
                {t("Copy all")}
              </button>
              <button className="btn btn-sm btn-ghost" disabled={!log.length} onClick={() => clear.mutate({})}>
                <Icon name="trash" size={12} />
                {t("Clear")}
              </button>
            </PageTools>
          </header>
          <div className="sheet-col">
            <p className="hint sheet-lab-tip">{t("Every action the app attempts and every error, since it started. Copy it to share with an agent.")}</p>
            <SheetRow label={t("Entries")}>
              <span className="sheet-v">{num(log.length)}</span>
            </SheetRow>
            <SheetRow label={t("Errors")}>
              <span className={`sheet-v${errors ? " lgs-err" : " none"}`}>{num(errors)}</span>
            </SheetRow>
            {version && (
              <SheetRow label={t("Version")}>
                <span className="sheet-v mono">
                  v{version}
                  {devVersion && " dev"}
                </span>
              </SheetRow>
            )}
          </div>
        </section>
        <SheetBox title={t("On disk")} sub={t("every run")}>
          <div className="sheet-col">
            <SheetRow label={t("File")} tip={file ? undefined : t("In Gitnetix's data folder on the computer")}>
              <span className="sheet-v mono" title={file ?? undefined}>
                {file ? tilde(file) : "logs/gitnetix.log"}
              </span>
              {file && (
                <button className="btn btn-ghost btn-icon btn-sm lgs-copy" aria-label={t("Copy the path")} data-tip={t("Copy the path")} onClick={() => copyToClipboard(file)}>
                  <Icon name="copy" size={12} />
                </button>
              )}
            </SheetRow>
            <SheetRow label={t("log file|Older")} tip={t("Past 5 MB the log moves to this file beside it and a new one starts")}>
              <span className="sheet-v mono">gitnetix.old.log</span>
            </SheetRow>
          </div>
        </SheetBox>
      </div>
      <section className="sheet-box lgs-entries" aria-label={t("Entries")}>
        <header className="sheet-h">
          <h2>{t("Entries")}</h2>
          <span className="hint">{t("newest last")}</span>
          <span className="sheet-aside">
            <Seg label={t("Show")} value={only} onChange={setOnly} options={[{ value: "all", label: t("entries|All") }, { value: "errors", label: t("Errors · {n}", { n: num(errors) }) }]} />
            <input className="input lgs-find" type="search" data-no-mic aria-label={t("Find in the entries")} placeholder={t("Find")} value={find} onChange={(e) => setFind(e.target.value)} />
          </span>
        </header>
        <div ref={box} className="lgs-lines" role="log">
          {shown.length ? (
            shown.map((e, i) => (
              <div key={i} className="lgs-l" data-error={e.error || undefined} data-done={e.text.startsWith("Done ") || undefined}>
                <span className="lgs-t">{time(e.at)}</span>
                <span className="lgs-lv">{e.error ? t("log level|Error") : t("log level|Info")}</span>
                <EntryText e={e} />
                <button className="btn btn-ghost btn-sm btn-icon lgs-l-copy" aria-label={t("Copy this entry")} data-tip={t("Copy this entry")} onClick={() => void copyToClipboard(line(e))}>
                  <Icon name="copy" size={13} />
                </button>
              </div>
            ))
          ) : (
            <p className="hint lgs-none">{log.length ? t("No entry matches.") : t("Nothing logged yet.")}</p>
          )}
        </div>
      </section>
    </div>
  );
}
