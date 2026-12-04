import { type CSSProperties, Fragment, type ReactNode, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { rpc } from "../api/transport";
import { Card, FigStrip, Key, niceMax, TipRow, ticks, tipAt, weekday, day as dayLabel } from "../components/Charts";
import { MenuChoice } from "../components/AgentPicker";
import { PageTools } from "../components/Sheet";
import { ErrorBox, Loading, Seg } from "../components/ui";
import { Icon } from "../components/Icon";
import { ago, plural } from "../lib/format";
import { copyToClipboard } from "../lib/toast";
import { change, type Count, type Day, type ErrorGroup, type ErrorSort, findGroups, type ServerStats, sortGroups, type Stats, type Top, withGroups } from "../lib/usageStats";

const RANGES = ["7", "30", "90", "365"] as const;
type By = "day" | "week";
const OS: Record<string, string> = { linux: "Linux", macos: "macOS", windows: "Windows" };
const osName = (os: string) => OS[os] ?? os;

/** Settings, Usage stats: who uses Gitnetix and how, and the errors they meet, from the anonymous usage statistics. The server answers the app's creator only. */
export function UsageStats() {
  const [tab, setTab] = useState<"stats" | "errors">("stats");
  const [days, setDays] = useState<(typeof RANGES)[number]>("30");
  const [by, setBy] = useState<By>("day");
  const [os, setOs] = useState("");
  // One screen's errors, picked in the Errors tab.
  const [view, setView] = useState("");
  // One install's own events and errors, picked by its id in a list.
  const [install, setInstall] = useState<string | null>(null);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const q = useQuery({
    queryKey: ["usageStats", days, by, os, view, install, tz],
    queryFn: () => rpc<ServerStats>("usage.stats", { days: Number(days), tz, by, ...(os && { os }), ...(view && { view }), ...(install && { id: install }) }),
    select: withGroups,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const f: Filters = { days: Number(days), by, install, setInstall, view, setView };
  return (
    <div className="spr use" data-busy={q.isPlaceholderData || undefined}>
      <PageTools>
        <Seg label="Usage stats view" value={tab} onChange={setTab} options={[{ value: "stats", label: "Stats" }, { value: "errors", label: q.data ? `Errors · ${q.data.totals.errors.toLocaleString()}` : "Errors" }]} />
      </PageTools>
      <div className="row use-bar">
        <Seg label="Time range" value={days} onChange={setDays} options={RANGES.map((d) => ({ value: d, label: d === "365" ? "1 y" : `${d} d` }))} />
        <Seg label="Count per" value={by} onChange={setBy} options={[{ value: "day", label: "Days" }, { value: "week", label: "Weeks" }]} />
        <MenuChoice className="select menu-select use-pick" label="System" value={os} options={[{ value: "", label: "Every system" }, ...Object.entries(OS).map(([value, label]) => ({ value, label }))]} onChange={setOs} />
        {install && (
          <button className="btn btn-sm" data-tip="Show every install again" onClick={() => setInstall(null)}>
            <span className="mono">{install.slice(0, 8)}</span> only
            <Icon name="close" size={11} />
          </button>
        )}
      </div>
      {q.isPending ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : tab === "stats" ? <StatsTab s={q.data} f={f} /> : <ErrorsTab s={q.data} f={f} />}
    </div>
  );
}

interface Filters {
  days: number;
  by: By;
  install: string | null;
  setInstall: (id: string | null) => void;
  view: string;
  setView: (v: string) => void;
}

const per = (by: By) => (by === "week" ? "week" : "day");
/** A bucket's name: the day, or the week starting that Monday. */
const when = (d: string, by: By) => (by === "week" ? `Week of ${dayLabel(d)}` : weekday(d));

function StatsTab({ s, f }: { s: Stats; f: Filters }) {
  const t = s.totals;
  const vs = (now: number, before?: number) => (before === undefined ? {} : change(now, before, f.days));
  const [metric, setMetric] = useState<"users" | "opens" | "newUsers">("users");
  const series: Series[] = {
    users: [
      { kind: "s2", label: "returning", n: (d: Day) => d.users - d.newUsers },
      { kind: "s1", label: "new", n: (d: Day) => d.newUsers },
    ],
    opens: [{ kind: "s1", label: "starts", n: (d: Day) => d.opens }],
    newUsers: [{ kind: "s1", label: "new", n: (d: Day) => d.newUsers }],
  }[metric];
  const name = { users: "Installs", opens: "App starts", newUsers: "New installs" }[metric];
  return (
    <>
      <FigStrip
        items={[
          { label: `Installs, ${f.days} d`, value: String(t.window), ...vs(t.window, s.prev?.window) },
          { label: "Today", value: String(t.today), sub: `${t.week} in the last 7 days` },
          { label: "New", value: String(t.newUsers), ...vs(t.newUsers, s.prev?.newUsers) },
          { label: "Returning", value: String(t.returning), ...vs(t.returning, s.prev?.returning) },
          { label: "App starts", value: String(t.opens), ...vs(t.opens, s.prev?.opens) },
          { label: "All time", value: String(t.allTime) },
        ]}
      />
      <Card
        title={`${name} per ${per(f.by)}`}
        hint={metric === "users" ? `Each install counts once a ${per(f.by)}. New ones were first seen then.` : metric === "opens" ? "Each time Gitnetix starts." : "Installs first seen then."}
        rows={[[f.by === "week" ? "Week of" : "Day", "Installs", "New", "Returning", "Starts"], ...s.days.map((d) => [d.day, d.users, d.newUsers, d.users - d.newUsers, d.opens])]}
        file={`gitnetix-usage-${f.days}d.csv`}
        right={
          <span className="row use-keys">
            {metric === "users" && (
              <>
                <Key kind="s2" label="Returning" />
                <Key kind="s1" label="New" />
              </>
            )}
            <Seg label="Chart shows" value={metric} onChange={setMetric} options={[{ value: "users", label: "Installs" }, { value: "opens", label: "Starts" }, { value: "newUsers", label: "New" }]} />
          </span>
        }
      >
        <Bars days={s.days} by={f.by} series={series} label={name} extra={metric === "users" ? (d) => <span className="muted">{plural(d.opens, "start")}</span> : undefined} />
      </Card>
      <div className="use-grid">
        <Rows title="Systems" hint="Installs on each" head={["System", "Installs"]} file="gitnetix-usage-systems.csv" items={s.os.map((o) => ({ name: osName(o.os), n: o.users, tip: plural(o.users, "install") }))} />
        <Rows title="Screens" hint="Screens and dialogs opened most" head={["Where", "Opened"]} file="gitnetix-usage-screens.csv" items={s.views.map(top)} />
        <Rows title="Actions" hint="Clicks, starts and quits" head={["Action", "Times"]} file="gitnetix-usage-actions.csv" items={s.actions.map(top)} />
      </div>
      <Card
        title="Latest events"
        hint={f.install ? `Install ${f.install.slice(0, 8)} only` : "Every install, newest first. Pick an install for its own."}
        rows={[["When", "Install", "System", "Version", "Action", "Where"], ...s.recent.map((e) => [e.at, e.id, osName(e.os), e.version ?? null, e.action, e.view])]}
        file="gitnetix-usage-events.csv"
        table={false}
      >
        <div className="spr-table-wrap">
          <table className="table use-events">
            <thead>
              <tr>
                <th>When</th>
                <th>Install</th>
                <th>System</th>
                <th>Version</th>
                <th>Action</th>
                <th>Where</th>
              </tr>
            </thead>
            <tbody>
              {s.recent.map((e, i) => (
                <tr key={i}>
                  <td title={new Date(e.at).toLocaleString("en-US")}>{ago(e.at)}</td>
                  <td>
                    <InstallButton id={e.id} f={f} />
                  </td>
                  <td>{osName(e.os)}</td>
                  <td className="muted mono">{e.version ?? "—"}</td>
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

const SORTS: { value: ErrorSort; label: string }[] = [
  { value: "events", label: "Most frequent" },
  { value: "users", label: "Most installs" },
  { value: "last", label: "Latest" },
];

function ErrorsTab({ s, f }: { s: Stats; f: Filters }) {
  const [find, setFind] = useState("");
  const [sort, setSort] = useState<ErrorSort>("events");
  const [open, setOpen] = useState<string | null>(null);
  const t = s.totals;
  const since = Date.now() - f.days * 24 * 3600_000;
  const isNew = (g: ErrorGroup) => Date.parse(g.firstEver) >= since;
  const shown = sortGroups(findGroups(s.errorGroups, find), sort);
  // The picked screen stays in the list while it has no error in this range.
  const views = f.view && !s.errorViews.some((v) => v.name === f.view) ? [{ name: f.view, n: 0 }, ...s.errorViews] : s.errorViews;
  return (
    <>
      <FigStrip
        items={[
          { label: `Errors, ${f.days} d`, value: String(t.errors), ...(s.prev ? change(t.errors, s.prev.errors, f.days, false) : {}) },
          { label: "Different errors", value: String(s.errorTotals.kinds), sub: s.errorGroups.length < s.errorTotals.kinds ? `The ${s.errorGroups.length} most frequent below` : undefined },
          { label: "Installs hit", value: String(s.errorTotals.users), sub: t.window ? `${Math.round((s.errorTotals.users / t.window) * 100)} % of the ${t.window} seen` : undefined },
          { label: "New errors", value: String(s.errorTotals.new), sub: "Never met before this range", good: s.errorTotals.new ? false : undefined },
        ]}
      />
      <Card title={`Errors per ${per(f.by)}`} hint={f.view ? `On ${f.view} only` : "Every error met, on every screen."} rows={[[f.by === "week" ? "Week of" : "Day", "Errors"], ...s.days.map((d) => [d.day, d.errors])]} file={`gitnetix-usage-errors-per-${per(f.by)}-${f.days}d.csv`}>
        <Bars days={s.days} by={f.by} series={[{ kind: "s1", label: "errors", n: (d) => d.errors }]} label="Errors" />
      </Card>
      <Card
        title="Errors"
        hint={`The same message counts on one row, most frequent first${f.install ? `. Install ${f.install.slice(0, 8)} only` : ""}. Without names, paths or code.`}
        rows={[
          ["Times", "Error", "Installs", "First", "Last", "First met by anyone", "Systems", "Screens", "Versions"],
          ...shown.map((g) => [g.events, g.error, g.users, g.first, g.last, g.firstEver || null, list(g.os, osName), list(g.views), list(g.versions)]),
        ]}
        file={`gitnetix-usage-errors-${f.days}d.csv`}
        table={false}
      >
        <div className="row use-bar">
          <input className="input use-find" type="search" data-no-mic aria-label="Find in the errors" placeholder="Find in messages and screens" value={find} onChange={(e) => setFind(e.target.value)} />
          <MenuChoice className="select menu-select use-pick" label="Screen" value={f.view} options={[{ value: "", label: "Every screen" }, ...views.map((v) => ({ value: v.name, label: v.name, hint: String(v.n) }))]} onChange={f.setView} />
          <Seg label="Sort" value={sort} onChange={setSort} options={SORTS} />
        </div>
        <div className="spr-table-wrap">
          <table className="table use-errs">
            <thead>
              <tr>
                <th className="num">Times</th>
                <th>Error</th>
                <th className="num">Installs</th>
                <th>Last</th>
                <th>First</th>
                <th aria-label="Copy" />
              </tr>
            </thead>
            <tbody>
              {shown.map((g) => {
                const k = g.error ?? "";
                const on = open === k;
                return (
                  <Fragment key={k}>
                    <tr data-open={on || undefined}>
                      <td className="num use-err-n">{g.events.toLocaleString()}</td>
                      <td className="use-err-msg">
                        <button className="use-err-open" aria-expanded={on} onClick={() => setOpen(on ? null : k)}>
                          <Icon name={on ? "chevronDown" : "chevronRight"} size={11} />
                          <span className="grow">
                            {g.error ?? <span className="muted">(no message)</span>}
                            {isNew(g) && <span className="tag use-new">New</span>}
                            <span className="hint">{where(g.views)}</span>
                          </span>
                        </button>
                      </td>
                      <td className="num">{g.users}</td>
                      <td title={new Date(g.last).toLocaleString("en-US")}>{ago(g.last)}</td>
                      <td title={new Date(g.first).toLocaleString("en-US")}>{ago(g.first)}</td>
                      <td>
                        <button className="btn btn-ghost btn-sm btn-icon" aria-label="Copy this error for an AI" data-tip="Copy this error for an AI" onClick={() => void copyToClipboard(errorReport(g))}>
                          <Icon name="copy" size={13} />
                        </button>
                      </td>
                    </tr>
                    {on && (
                      <tr className="use-err-more">
                        <td colSpan={6}>
                          <ErrorDetail g={g} s={s} f={f} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {!shown.length && <p className="hint">{s.errorGroups.length ? "No error matches." : "No errors."}</p>}
        </div>
      </Card>
    </>
  );
}

/** One error's breakdown: its count per day, its systems, screens and versions, and its latest events. */
function ErrorDetail({ g, s, f }: { g: ErrorGroup; s: Stats; f: Filters }) {
  const max = Math.max(1, ...g.days);
  return (
    <div className="use-detail">
      <div>
        <h3>Per {per(f.by)}</h3>
        <div className="use-spark" role="img" aria-label={`${plural(g.events, "time")} over ${plural(s.days.length, per(f.by))}`}>
          {g.days.map((n, i) => (
            <span key={i} data-tip={`${when(s.days[i].day, f.by)}: ${plural(n, "time")}`} style={{ height: `${(n / max) * 100}%` }} />
          ))}
        </div>
      </div>
      <div className="use-break">
        <Breakdown title="Systems" items={g.os} name={osName} />
        <Breakdown title="Screens" items={g.views} />
        <Breakdown title="Versions" items={g.versions} />
      </div>
      <table className="table use-events">
        <thead>
          <tr>
            <th>Latest</th>
            <th>Install</th>
            <th>System</th>
            <th>Version</th>
            <th>Where</th>
          </tr>
        </thead>
        <tbody>
          {g.latest.map((e, i) => (
            <tr key={i}>
              <td title={new Date(e.at).toLocaleString("en-US")}>{ago(e.at)}</td>
              <td>
                <InstallButton id={e.id} f={f} />
              </td>
              <td>{osName(e.os)}</td>
              <td className="muted mono">{e.version ?? "—"}</td>
              <td className="muted">{e.view ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Breakdown({ title, items, name = (s) => s }: { title: string; items: Count[]; name?: (s: string) => string }) {
  return (
    <div>
      <h3>{title}</h3>
      {items.length ? (
        <ul>
          {items.map((c) => (
            <li key={c.name}>
              <span className="ellipsis">{c.name ? name(c.name) : <span className="muted">Unknown</span>}</span>
              <span className="mono">{c.n}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">Unknown</p>
      )}
    </div>
  );
}

function InstallButton({ id, f }: { id: string; f: Filters }) {
  return (
    <button className="btn btn-ghost btn-sm mono" aria-pressed={f.install === id} data-tip="Only this install's events and errors" onClick={() => f.setInstall(f.install === id ? null : id)}>
      {id.slice(0, 8)}
    </button>
  );
}

/** "Systems: macOS (3), Linux (1)", unknown ones last as "unknown". */
const list = (cs: Count[], name = (s: string) => s) => cs.map((c) => `${c.name ? name(c.name) : "unknown"} (${c.n})`).join(", ");
/** Where an error was met: its main screen, and how many others. */
const where = (vs: Count[]) => {
  const named = vs.filter((v) => v.name);
  return named.length ? `${named[0].name}${named.length > 1 ? ` and ${plural(named.length - 1, "other screen")}` : ""}` : "";
};

/** One error as plain text an AI can read with no other context: what each field is, and what the app hid. */
export const errorReport = (g: ErrorGroup) =>
  [
    "Users of Gitnetix (a desktop Git app: Tauri, a Rust engine, a React window) met this error.",
    `Error: ${g.error ?? "(no message)"}`,
    `Met ${plural(g.events, "time")} by ${plural(g.users, "install")} (anonymous random ids), from ${g.first} to ${g.last} (UTC).${g.firstEver ? ` First met by anyone: ${g.firstEver}.` : ""}`,
    `Where in the app: ${list(g.views) || "unknown"} (the screen, then any dialogs open over it, separated by " / ")`,
    `Systems: ${list(g.os, osName)}`,
    `App versions: ${list(g.versions) || "unknown"} ("dev" is a build of the source)`,
    "",
    'Before sending it, the app replaced the user\'s data in the message with "…": quoted names, paths, links, emails, @logins, #numbers and hashes.',
    '"<action> failed after <n>ms: <reason>" means the engine action <action> (an RPC in crates/core/src/rpc.rs) failed with <reason>. Any other message is the engine\'s own log line or an error in the window.',
  ].join("\n");

const top = (x: Top) => ({ name: x.name, n: x.events, tip: `${x.name}: ${plural(x.events, "time")}, by ${plural(x.users, "install")}` });

type Series = { kind: string; label: string; n: (d: Day) => number };

/** Bars per day or week: each series stacked from the base, a tooltip per bar. */
function Bars({ days, by, series, label, extra }: { days: Day[]; by: By; series: Series[]; label: string; extra?: (d: Day) => ReactNode }) {
  const [hd, setHd] = useState(-1);
  const n = days.length;
  const sum = (d: Day) => series.reduce((a, x) => a + x.n(d), 0);
  const max = niceMax(Math.max(1, ...days.map(sum)));
  const hover = hd >= 0 ? days[hd] : null;
  const labels = Math.min(n, 7);
  return (
    <div className="chart spr-chart" role="group" aria-label={`${label} per ${per(by)} over the last ${plural(n, per(by))}`}>
      <div className="chart-y">{ticks(max).map((t) => <span key={t.top} style={{ top: `${t.top}%` }}>{t.v}</span>)}</div>
      <div className="chart-plot spr-plot" style={{ gap: n <= 30 ? 4 : 1 }} onMouseLeave={() => setHd(-1)}>
        {ticks(max).map((t) => <div key={t.top} className="chart-grid" style={{ top: `${t.top}%` }} />)}
        {days.map((d, i) => (
          <div key={d.day} className="use-col" role="img" aria-label={`${when(d.day, by)}: ${series.map((x) => `${x.n(d)} ${x.label}`).join(", ")}`} onMouseEnter={() => setHd(i)}>
            {series.map((x) => x.n(d) > 0 && <span key={x.label} className={x.kind} style={{ height: `${(x.n(d) / max) * 100}%` }} />)}
          </div>
        ))}
        {hover && (
          <div className="chart-tip" style={tipAt(hd, n) as CSSProperties}>
            <strong>{when(hover.day, by)}</strong>
            {series.map((x) => <TipRow key={x.label} kind={x.kind} value={String(x.n(hover))} label={x.label} />)}
            {extra?.(hover)}
          </div>
        )}
      </div>
      <div className="chart-x">
        {Array.from({ length: labels }, (_, j) => {
          const idx = labels === 1 ? 0 : Math.round((j * (n - 1)) / (labels - 1));
          return (
            <span key={j} style={{ left: `${((idx + 0.5) / n) * 100}%`, transform: `translateX(${j === 0 ? "0" : j === labels - 1 ? "-100%" : "-50%"})` }}>
              {n <= 7 && by === "day" ? dayLabel(days[idx].day, { weekday: "short" }) : dayLabel(days[idx].day)}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** A ranked list: each name, its bar against the first, its count. The top 10, or all of them. */
function Rows({ title, hint, head, file, items }: { title: string; hint: string; head: [string, string]; file: string; items: { name: string; n: number; tip: string }[] }) {
  const [all, setAll] = useState(false);
  const max = Math.max(1, ...items.map((i) => i.n));
  return (
    <Card
      title={title}
      hint={hint}
      rows={[head, ...items.map((i) => [i.name, i.n])]}
      file={file}
      right={items.length > 10 && <button className="btn btn-sm btn-ghost" onClick={() => setAll(!all)}>{all ? "Top 10" : `All ${items.length}`}</button>}
    >
      <div className="use-rows">
        {(all ? items : items.slice(0, 10)).map((i) => (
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
