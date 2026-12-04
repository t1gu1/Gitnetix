import { type CSSProperties, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { rpc } from "../api/transport";
import { Card, FigStrip, Key, niceMax, TipRow, ticks, tipAt, weekday, day as dayLabel } from "../components/Charts";
import { PageTools } from "../components/Sheet";
import { ErrorBox, Loading, Seg } from "../components/ui";
import { Icon } from "../components/Icon";
import { ago, plural } from "../lib/format";
import { copyToClipboard } from "../lib/toast";

/** What the server counts from the installs' anonymous events (the back-end's GET /v1/usage/stats). */
interface Top {
  name: string;
  events: number;
  users: number;
}
interface Stats {
  days: { day: string; users: number; newUsers: number; opens: number }[];
  totals: { allTime: number; today: number; week: number; window: number; newUsers: number; returning: number };
  os: { os: string; users: number }[];
  views: Top[];
  actions: Top[];
  recent: { id: string; os: string; at: string; action: string; view: string | null }[];
  /** The latest errors met in the time range, scrubbed of the user's data by the app (src/lib/usage.ts). */
  errors: { id: string; os: string; at: string; view: string | null; error: string | null }[];
}

const RANGES = ["7", "30", "90"] as const;
const OS: Record<string, string> = { linux: "Linux", macos: "macOS", windows: "Windows" };
const osName = (os: string) => OS[os] ?? os;

/** Settings, Usage stats: who uses Gitnetix and how, from the anonymous usage statistics. The server answers the app's creator only. */
export function UsageStats() {
  const [days, setDays] = useState<(typeof RANGES)[number]>("30");
  // One install's own events in the latest list, picked by its id there.
  const [install, setInstall] = useState<string | null>(null);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const q = useQuery({
    queryKey: ["usageStats", days, install, tz],
    queryFn: () => rpc<Stats>("usage.stats", { days: Number(days), tz, ...(install && { id: install }) }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  return (
    <div className="spr use" data-busy={q.isPlaceholderData || undefined}>
      <PageTools>
        <Seg label="Time range" value={days} onChange={setDays} options={RANGES.map((d) => ({ value: d, label: `${d} d` }))} />
      </PageTools>
      {q.isPending ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : <Body s={q.data} days={Number(days)} install={install} setInstall={setInstall} />}
    </div>
  );
}

function Body({ s, days, install, setInstall }: { s: Stats; days: number; install: string | null; setInstall: (id: string | null) => void }) {
  const t = s.totals;
  return (
    <>
      <FigStrip
        items={[
          { label: `Installs, ${days} d`, value: String(t.window), sub: `${t.week} in the last 7 days` },
          { label: "Today", value: String(t.today) },
          { label: "New", value: String(t.newUsers), sub: `first seen in ${days} d` },
          { label: "Returning", value: String(t.returning), sub: "seen on 2 days or more" },
          { label: "All time", value: String(t.allTime) },
        ]}
      />
      <Card
        title="Installs per day"
        hint="Each install counts once a day. New ones were first seen that day."
        rows={[["Day", "Installs", "New", "Returning", "Starts"], ...s.days.map((d) => [d.day, d.users, d.newUsers, d.users - d.newUsers, d.opens])]}
        file={`gitnetix-usage-${days}d.csv`}
        right={
          <span className="row use-keys">
            <Key kind="s2" label="Returning" />
            <Key kind="s1" label="New" />
          </span>
        }
      >
        <Daily days={s.days} />
      </Card>
      <div className="use-grid">
        <Rows title="Systems" hint="Installs on each" head={["System", "Installs"]} file="gitnetix-usage-systems.csv" items={s.os.map((o) => ({ name: osName(o.os), n: o.users, tip: plural(o.users, "install") }))} />
        <Rows title="Screens" hint="Screens and dialogs opened most" head={["Where", "Opened"]} file="gitnetix-usage-screens.csv" items={s.views.map(top)} />
        <Rows title="Actions" hint="Clicks, starts and quits" head={["Action", "Times"]} file="gitnetix-usage-actions.csv" items={s.actions.map(top)} />
      </div>
      <Card
        title="Errors"
        hint={install ? `Install ${install.slice(0, 8)} only` : `The latest met in ${days} d, without names, paths or code. Pick an install for its own.`}
        rows={[["When", "Install", "System", "Where", "Error"], ...s.errors.map((e) => [e.at, e.id, osName(e.os), e.view, e.error])]}
        file={`gitnetix-usage-errors-${days}d.csv`}
        table={false}
        right={install && <button className="btn btn-sm btn-ghost" onClick={() => setInstall(null)}>Every install</button>}
      >
        <div className="spr-table-wrap">
          <table className="table use-events">
            <thead>
              <tr>
                <th>When</th>
                <th>Install</th>
                <th>System</th>
                <th>Where</th>
                <th>Error</th>
                <th aria-label="Copy" />
              </tr>
            </thead>
            <tbody>
              {s.errors.map((e, i) => (
                <tr key={i}>
                  <td title={new Date(e.at).toLocaleString("en-US")}>{ago(e.at)}</td>
                  <td>
                    <button className="btn btn-ghost btn-sm mono" aria-pressed={install === e.id} data-tip="Only this install's events" onClick={() => setInstall(install === e.id ? null : e.id)}>
                      {e.id.slice(0, 8)}
                    </button>
                  </td>
                  <td>{osName(e.os)}</td>
                  <td className="muted">{e.view ?? "—"}</td>
                  <td style={{ whiteSpace: "normal" }}>{e.error ?? "—"}</td>
                  <td>
                    <button className="btn btn-ghost btn-sm btn-icon" aria-label="Copy this error for an AI" data-tip="Copy this error for an AI" onClick={() => void copyToClipboard(errorReport(e))}>
                      <Icon name="copy" size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!s.errors.length && <p className="hint">No errors.</p>}
        </div>
      </Card>
      <Card
        title="Latest events"
        hint={install ? `Install ${install.slice(0, 8)} only` : "Every install, newest first. Pick an install for its own."}
        rows={[["When", "Install", "System", "Action", "Where"], ...s.recent.map((e) => [e.at, e.id, osName(e.os), e.action, e.view])]}
        file="gitnetix-usage-events.csv"
        table={false}
        right={install && <button className="btn btn-sm btn-ghost" onClick={() => setInstall(null)}>Every install</button>}
      >
        <div className="spr-table-wrap">
          <table className="table use-events">
            <thead>
              <tr>
                <th>When</th>
                <th>Install</th>
                <th>System</th>
                <th>Action</th>
                <th>Where</th>
              </tr>
            </thead>
            <tbody>
              {s.recent.map((e, i) => (
                <tr key={i}>
                  <td title={new Date(e.at).toLocaleString("en-US")}>{ago(e.at)}</td>
                  <td>
                    <button className="btn btn-ghost btn-sm mono" aria-pressed={install === e.id} data-tip="Only this install's events" onClick={() => setInstall(install === e.id ? null : e.id)}>
                      {e.id.slice(0, 8)}
                    </button>
                  </td>
                  <td>{osName(e.os)}</td>
                  <td>{e.action}</td>
                  <td className="muted">{e.view ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!s.recent.length && <p className="hint">Nothing yet.</p>}
        </div>
      </Card>
    </>
  );
}

/** One error as plain text an AI can read with no other context: what each field is, and what the app hid. */
export const errorReport = (e: Stats["errors"][number]) =>
  [
    "A user of Gitnetix (a desktop Git app: Tauri, a Rust engine, a React window) met this error.",
    `Error: ${e.error ?? "(no message)"}`,
    `Where in the app: ${e.view ?? "unknown"} (the screen, then any dialogs open over it, separated by " / ")`,
    `When: ${e.at} (UTC)`,
    `System: ${osName(e.os)}`,
    `Install: ${e.id} (an anonymous random id, one per install)`,
    "",
    'Before sending it, the app replaced the user\'s data in the message with "…": quoted names, paths, links, emails, @logins, #numbers and hashes.',
    '"<action> failed after <n>ms: <reason>" means the engine action <action> (an RPC in crates/core/src/rpc.rs) failed with <reason>. Any other message is the engine\'s own log line or an error in the window.',
  ].join("\n");

const top = (x: Top) => ({ name: x.name, n: x.events, tip: `${x.name}: ${plural(x.events, "time")}, by ${plural(x.users, "install")}` });

/** Installs per day: returning ones at the base, new ones on top, a tooltip per day. */
function Daily({ days }: { days: Stats["days"] }) {
  const [hd, setHd] = useState(-1);
  const n = days.length;
  const max = niceMax(Math.max(1, ...days.map((d) => d.users)));
  const hover = hd >= 0 ? days[hd] : null;
  const labels = Math.min(n, 7);
  return (
    <div className="chart spr-chart" role="group" aria-label={`Installs per day over the last ${plural(n, "day")}`}>
      <div className="chart-y">{ticks(max).map((t) => <span key={t.top} style={{ top: `${t.top}%` }}>{t.v}</span>)}</div>
      <div className="chart-plot spr-plot" style={{ gap: n <= 30 ? 4 : 1 }} onMouseLeave={() => setHd(-1)}>
        {ticks(max).map((t) => <div key={t.top} className="chart-grid" style={{ top: `${t.top}%` }} />)}
        {days.map((d, i) => {
          const back = d.users - d.newUsers;
          return (
            <div key={d.day} className="use-col" role="img" aria-label={`${weekday(d.day)}: ${plural(d.users, "install")}, ${d.newUsers} new`} onMouseEnter={() => setHd(i)}>
              {back > 0 && <span className="s2" style={{ height: `${(back / max) * 100}%` }} />}
              {d.newUsers > 0 && <span className="s1" style={{ height: `${(d.newUsers / max) * 100}%` }} />}
            </div>
          );
        })}
        {hover && (
          <div className="chart-tip" style={tipAt(hd, n) as CSSProperties}>
            <strong>{weekday(hover.day)}</strong>
            <TipRow kind="s2" value={String(hover.users - hover.newUsers)} label="returning" />
            <TipRow kind="s1" value={String(hover.newUsers)} label="new" />
            <span className="muted">{plural(hover.opens, "start")}</span>
          </div>
        )}
      </div>
      <div className="chart-x">
        {Array.from({ length: labels }, (_, j) => {
          const idx = labels === 1 ? 0 : Math.round((j * (n - 1)) / (labels - 1));
          return (
            <span key={j} style={{ left: `${((idx + 0.5) / n) * 100}%`, transform: `translateX(${j === 0 ? "0" : j === labels - 1 ? "-100%" : "-50%"})` }}>
              {n <= 7 ? dayLabel(days[idx].day, { weekday: "short" }) : dayLabel(days[idx].day)}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** A ranked list: each name, its bar against the first, its count. */
function Rows({ title, hint, head, file, items }: { title: string; hint: string; head: [string, string]; file: string; items: { name: string; n: number; tip: string }[] }) {
  const max = Math.max(1, ...items.map((i) => i.n));
  return (
    <Card title={title} hint={hint} rows={[head, ...items.map((i) => [i.name, i.n])]} file={file}>
      <div className="use-rows">
        {items.map((i) => (
          <div key={i.name} className="ana-row" data-tip={i.tip}>
            <span className="ana-row-l ellipsis">{i.name}</span>
            <span className="ana-track">
              <span className="ana-fill" style={{ "--w": i.n / max } as CSSProperties} />
            </span>
            <span className="ana-n">{i.n}</span>
          </div>
        ))}
        {!items.length && <p className="hint">Nothing yet.</p>}
      </div>
    </Card>
  );
}
