import { type CSSProperties, Fragment, type ReactNode, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { rpc } from "../api/transport";
import { Card, FigStrip, Key, niceMax, TipRow, ticks, tipAt, weekday, day as dayLabel } from "../components/Charts";
import { MenuChoice } from "../components/AgentPicker";
import { PageTools } from "../components/Sheet";
import { ErrorBox, Loading, Seg } from "../components/ui";
import { Icon } from "../components/Icon";
import { ago, plural } from "../lib/format";
import { list as listOf, locale, num, t, tn, tx } from "../i18n";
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
        <Seg label={t("Usage stats view")} value={tab} onChange={setTab} options={[{ value: "stats", label: t("Stats") }, { value: "errors", label: q.data ? t("Errors · {n}", { n: num(q.data.totals.errors) }) : t("Errors") }]} />
      </PageTools>
      <div className="row use-bar">
        <Seg label={t("Time range")} value={days} onChange={setDays} options={RANGES.map((d) => ({ value: d, label: d === "365" ? t("1 y") : t("{n} d", { n: d }) }))} />
        <Seg label={t("Count per")} value={by} onChange={setBy} options={[{ value: "day", label: t("Days") }, { value: "week", label: t("Weeks") }]} />
        <MenuChoice className="select menu-select use-pick" label={t("System")} value={os} options={[{ value: "", label: t("Every system") }, ...Object.entries(OS).map(([value, label]) => ({ value, label }))]} onChange={setOs} />
        {install && (
          <button className="btn btn-sm" data-tip={t("Show every install again")} onClick={() => setInstall(null)}>
            {tx("{id} only", { id: <span className="mono">{install.slice(0, 8)}</span> })}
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

/** A bucket's name: the day, or the week starting that Monday. */
const when = (d: string, by: By) => (by === "week" ? t("Week of {date}", { date: dayLabel(d) }) : weekday(d));
/** The CSV's first column: the day, or the Monday of the week. */
const bucket = (by: By) => (by === "week" ? t("Week of") : t("Day"));

function StatsTab({ s, f }: { s: Stats; f: Filters }) {
  const tot = s.totals;
  const vs = (now: number, before?: number) => (before === undefined ? {} : change(now, before, f.days));
  const [metric, setMetric] = useState<"users" | "opens" | "newUsers">("users");
  const series: Series[] = {
    users: [
      { kind: "s2", label: t("chart|returning"), n: (d: Day) => d.users - d.newUsers },
      { kind: "s1", label: t("chart|new"), n: (d: Day) => d.newUsers },
    ],
    opens: [{ kind: "s1", label: t("chart|starts"), n: (d: Day) => d.opens }],
    newUsers: [{ kind: "s1", label: t("chart|new"), n: (d: Day) => d.newUsers }],
  }[metric];
  const week = f.by === "week";
  const title = {
    users: week ? t("Installs per week") : t("Installs per day"),
    opens: week ? t("App starts per week") : t("App starts per day"),
    newUsers: week ? t("New installs per week") : t("New installs per day"),
  }[metric];
  return (
    <>
      <FigStrip
        items={[
          { label: t("Installs, {n} d", { n: f.days }), value: num(tot.window), ...vs(tot.window, s.prev?.window) },
          { label: t("Today"), value: num(tot.today), sub: tn(tot.week, "{n} in the last 7 days", "{n} in the last 7 days") },
          { label: t("installs|New"), value: num(tot.newUsers), ...vs(tot.newUsers, s.prev?.newUsers) },
          { label: t("installs|Returning"), value: num(tot.returning), ...vs(tot.returning, s.prev?.returning) },
          { label: t("App starts"), value: num(tot.opens), ...vs(tot.opens, s.prev?.opens) },
          { label: t("All time"), value: num(tot.allTime) },
        ]}
      />
      <Card
        title={title}
        hint={metric === "users" ? (week ? t("Each install counts once a week. New ones were first seen then.") : t("Each install counts once a day. New ones were first seen then.")) : metric === "opens" ? t("Each time Gitnetix starts.") : t("Installs first seen then.")}
        rows={[[bucket(f.by), t("Installs"), t("installs|New"), t("installs|Returning"), t("Starts")], ...s.days.map((d) => [d.day, d.users, d.newUsers, d.users - d.newUsers, d.opens])]}
        file={`gitnetix-usage-${f.days}d.csv`}
        right={
          <span className="row use-keys">
            {metric === "users" && (
              <>
                <Key kind="s2" label={t("installs|Returning")} />
                <Key kind="s1" label={t("installs|New")} />
              </>
            )}
            <Seg label={t("Chart shows")} value={metric} onChange={setMetric} options={[{ value: "users", label: t("Installs") }, { value: "opens", label: t("Starts") }, { value: "newUsers", label: t("installs|New") }]} />
          </span>
        }
      >
        <Bars days={s.days} by={f.by} series={series} label={title} extra={metric === "users" ? (d) => <span className="muted">{tn(d.opens, "{n} start", "{n} starts")}</span> : undefined} />
      </Card>
      <div className="use-grid">
        <Rows title={t("Systems")} hint={t("Installs on each")} head={[t("System"), t("Installs")]} file="gitnetix-usage-systems.csv" items={s.os.map((o) => ({ name: osName(o.os), n: o.users, tip: tn(o.users, "{n} install", "{n} installs") }))} />
        <Rows title={t("Screens")} hint={t("Screens and dialogs opened most")} head={[t("screen|Where"), t("Opened")]} file="gitnetix-usage-screens.csv" items={s.views.map(top)} />
        <Rows title={t("Actions")} hint={t("Clicks, starts and quits")} head={[t("Action"), t("Times")]} file="gitnetix-usage-actions.csv" items={s.actions.map(top)} />
      </div>
      <Card
        title={t("Latest events")}
        hint={f.install ? t("Install {id} only", { id: f.install.slice(0, 8) }) : t("Every install, newest first. Pick an install for its own.")}
        rows={[[t("When"), t("noun|Install"), t("System"), t("Version"), t("Action"), t("screen|Where")], ...s.recent.map((e) => [e.at, e.id, osName(e.os), e.version ?? null, e.action, e.view])]}
        file="gitnetix-usage-events.csv"
        table={false}
      >
        <div className="spr-table-wrap">
          <table className="table use-events">
            <thead>
              <tr>
                <th>{t("When")}</th>
                <th>{t("noun|Install")}</th>
                <th>{t("System")}</th>
                <th>{t("Version")}</th>
                <th>{t("Action")}</th>
                <th>{t("screen|Where")}</th>
              </tr>
            </thead>
            <tbody>
              {s.recent.map((e, i) => (
                <tr key={i}>
                  <td title={new Date(e.at).toLocaleString(locale())}>{ago(e.at)}</td>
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
          {!s.recent.length && <p className="hint">{t("Nothing yet.")}</p>}
        </div>
      </Card>
    </>
  );
}

const sorts = (): { value: ErrorSort; label: string }[] => [
  { value: "events", label: t("Most frequent") },
  { value: "users", label: t("Most installs") },
  { value: "last", label: t("sort|Latest") },
];

function ErrorsTab({ s, f }: { s: Stats; f: Filters }) {
  const [find, setFind] = useState("");
  const [sort, setSort] = useState<ErrorSort>("events");
  const [open, setOpen] = useState<string | null>(null);
  const tot = s.totals;
  const week = f.by === "week";
  const since = Date.now() - f.days * 24 * 3600_000;
  const isNew = (g: ErrorGroup) => Date.parse(g.firstEver) >= since;
  const shown = sortGroups(findGroups(s.errorGroups, find), sort);
  // The picked screen stays in the list while it has no error in this range.
  const views = f.view && !s.errorViews.some((v) => v.name === f.view) ? [{ name: f.view, n: 0 }, ...s.errorViews] : s.errorViews;
  return (
    <>
      <FigStrip
        items={[
          { label: t("Errors, {n} d", { n: f.days }), value: num(tot.errors), ...(s.prev ? change(tot.errors, s.prev.errors, f.days, false) : {}) },
          { label: t("Different errors"), value: num(s.errorTotals.kinds), sub: s.errorGroups.length < s.errorTotals.kinds ? tn(s.errorGroups.length, "The {n} most frequent below", "The {n} most frequent below") : undefined },
          { label: t("Installs hit"), value: num(s.errorTotals.users), sub: tot.window ? tn(tot.window, "{pct} of the {n} seen", "{pct} of the {n} seen", { pct: num(s.errorTotals.users / tot.window, { style: "percent" }) }) : undefined },
          { label: t("New errors"), value: num(s.errorTotals.new), sub: t("Never met before this range"), good: s.errorTotals.new ? false : undefined },
        ]}
      />
      <Card title={week ? t("Errors per week") : t("Errors per day")} hint={f.view ? t("On {screen} only", { screen: f.view }) : t("Every error met, on every screen.")} rows={[[bucket(f.by), t("Errors")], ...s.days.map((d) => [d.day, d.errors])]} file={`gitnetix-usage-errors-per-${f.by}-${f.days}d.csv`}>
        <Bars days={s.days} by={f.by} series={[{ kind: "s1", label: t("chart|errors"), n: (d) => d.errors }]} label={week ? t("Errors per week") : t("Errors per day")} />
      </Card>
      <Card
        title={t("Errors")}
        hint={f.install ? t("The same message counts on one row, most frequent first. Install {id} only. Without names, paths or code.", { id: f.install.slice(0, 8) }) : t("The same message counts on one row, most frequent first. Without names, paths or code.")}
        rows={[
          [t("Times"), t("Error"), t("Installs"), t("First"), t("Last"), t("First met by anyone"), t("Systems"), t("Screens"), t("Versions")],
          ...shown.map((g) => [g.events, g.error, g.users, g.first, g.last, g.firstEver || null, counts(g.os, t("unknown"), osName), counts(g.views, t("unknown")), counts(g.versions, t("unknown"))]),
        ]}
        file={`gitnetix-usage-errors-${f.days}d.csv`}
        table={false}
      >
        <div className="row use-bar">
          <input className="input use-find" type="search" data-no-mic aria-label={t("Find in the errors")} placeholder={t("Find in messages and screens")} value={find} onChange={(e) => setFind(e.target.value)} />
          <MenuChoice className="select menu-select use-pick" label={t("Screen")} value={f.view} options={[{ value: "", label: t("Every screen") }, ...views.map((v) => ({ value: v.name, label: v.name, hint: String(v.n) }))]} onChange={f.setView} />
          <Seg label={t("Sort")} value={sort} onChange={setSort} options={sorts()} />
        </div>
        <div className="spr-table-wrap">
          <table className="table use-errs">
            <thead>
              <tr>
                <th className="num">{t("Times")}</th>
                <th>{t("Error")}</th>
                <th className="num">{t("Installs")}</th>
                <th>{t("Last")}</th>
                <th>{t("First")}</th>
                <th aria-label={t("Copy")} />
              </tr>
            </thead>
            <tbody>
              {shown.map((g) => {
                const k = g.error ?? "";
                const on = open === k;
                return (
                  <Fragment key={k}>
                    <tr data-open={on || undefined}>
                      <td className="num use-err-n">{num(g.events)}</td>
                      <td className="use-err-msg">
                        <button className="use-err-open" aria-expanded={on} onClick={() => setOpen(on ? null : k)}>
                          <Icon name={on ? "chevronDown" : "chevronRight"} size={11} />
                          <span className="grow">
                            {g.error ?? <span className="muted">{t("(no message)")}</span>}
                            {isNew(g) && <span className="tag use-new">{t("error|New")}</span>}
                            <span className="hint">{where(g.views)}</span>
                          </span>
                        </button>
                      </td>
                      <td className="num">{g.users}</td>
                      <td title={new Date(g.last).toLocaleString(locale())}>{ago(g.last)}</td>
                      <td title={new Date(g.first).toLocaleString(locale())}>{ago(g.first)}</td>
                      <td>
                        <button className="btn btn-ghost btn-sm btn-icon" aria-label={t("Copy this error for an AI")} data-tip={t("Copy this error for an AI")} onClick={() => void copyToClipboard(errorReport(g))}>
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
          {!shown.length && <p className="hint">{s.errorGroups.length ? t("No error matches.") : t("No errors.")}</p>}
        </div>
      </Card>
    </>
  );
}

/** One error's breakdown: its count per day, its systems, screens and versions, and its latest events. */
function ErrorDetail({ g, s, f }: { g: ErrorGroup; s: Stats; f: Filters }) {
  const max = Math.max(1, ...g.days);
  const n = s.days.length;
  const span = f.by === "week" ? tn(n, "the last {n} week", "the last {n} weeks") : tn(n, "the last {n} day", "the last {n} days");
  return (
    <div className="use-detail">
      <div>
        <h3>{f.by === "week" ? t("Per week") : t("Per day")}</h3>
        <div className="use-spark" role="img" aria-label={t("{times} over {span}", { times: tn(g.events, "{n} time", "{n} times"), span })}>
          {g.days.map((k, i) => (
            <span key={i} data-tip={t("{when}: {times}", { when: when(s.days[i].day, f.by), times: tn(k, "{n} time", "{n} times") })} style={{ height: `${(k / max) * 100}%` }} />
          ))}
        </div>
      </div>
      <div className="use-break">
        <Breakdown title={t("Systems")} items={g.os} name={osName} />
        <Breakdown title={t("Screens")} items={g.views} />
        <Breakdown title={t("Versions")} items={g.versions} />
      </div>
      <table className="table use-events">
        <thead>
          <tr>
            <th>{t("sort|Latest")}</th>
            <th>{t("noun|Install")}</th>
            <th>{t("System")}</th>
            <th>{t("Version")}</th>
            <th>{t("screen|Where")}</th>
          </tr>
        </thead>
        <tbody>
          {g.latest.map((e, i) => (
            <tr key={i}>
              <td title={new Date(e.at).toLocaleString(locale())}>{ago(e.at)}</td>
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
              <span className="ellipsis">{c.name ? name(c.name) : <span className="muted">{t("Unknown")}</span>}</span>
              <span className="mono">{c.n}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">{t("Unknown")}</p>
      )}
    </div>
  );
}

function InstallButton({ id, f }: { id: string; f: Filters }) {
  return (
    <button className="btn btn-ghost btn-sm mono" aria-pressed={f.install === id} data-tip={t("Only this install's events and errors")} onClick={() => f.setInstall(f.install === id ? null : id)}>
      {id.slice(0, 8)}
    </button>
  );
}

/** "macOS (3), Linux (1)", a missing name as `unknown`. */
const counts = (cs: Count[], unknown: string, name = (s: string) => s) => cs.map((c) => `${c.name ? name(c.name) : unknown} (${c.n})`).join(", ");
/** Where an error was met: its main screen, and how many others. */
const where = (vs: Count[]) => {
  const named = vs.filter((v) => v.name);
  const others = named.length - 1;
  return !named.length ? "" : others ? tn(others, "{screen} and {n} other screen", "{screen} and {n} other screens", { screen: named[0].name }) : named[0].name;
};

/** One error as plain text an AI can read with no other context: what each field is, and what the app hid. English, like every text for AI. */
export const errorReport = (g: ErrorGroup) =>
  [
    "Users of Gitnetix (a desktop Git app: Tauri, a Rust engine, a React window) met this error.",
    `Error: ${g.error ?? "(no message)"}`,
    `Met ${plural(g.events, "time")} by ${plural(g.users, "install")} (anonymous random ids), from ${g.first} to ${g.last} (UTC).${g.firstEver ? ` First met by anyone: ${g.firstEver}.` : ""}`,
    `Where in the app: ${counts(g.views, "unknown") || "unknown"} (the screen, then any dialogs open over it, separated by " / ")`,
    `Systems: ${counts(g.os, "unknown", osName)}`,
    `App versions: ${counts(g.versions, "unknown") || "unknown"} ("dev" is a build of the source)`,
    "",
    'Before sending it, the app replaced the user\'s data in the message with "…": quoted names, paths, links, emails, @logins, #numbers and hashes.',
    '"<action> failed after <n>ms: <reason>" means the engine action <action> (an RPC in crates/core/src/rpc.rs) failed with <reason>. Any other message is the engine\'s own log line or an error in the window.',
  ].join("\n");

const top = (x: Top) => ({ name: x.name, n: x.events, tip: t("{name}: {times}, by {installs}", { name: x.name, times: tn(x.events, "{n} time", "{n} times"), installs: tn(x.users, "{n} install", "{n} installs") }) });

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
    <div className="chart spr-chart" role="group" aria-label={by === "week" ? tn(n, "{title}, the last {n} week", "{title}, the last {n} weeks", { title: label }) : tn(n, "{title}, the last {n} day", "{title}, the last {n} days", { title: label })}>
      <div className="chart-y">{ticks(max).map((t) => <span key={t.top} style={{ top: `${t.top}%` }}>{t.v}</span>)}</div>
      <div className="chart-plot spr-plot" style={{ gap: n <= 30 ? 4 : 1 }} onMouseLeave={() => setHd(-1)}>
        {ticks(max).map((t) => <div key={t.top} className="chart-grid" style={{ top: `${t.top}%` }} />)}
        {days.map((d, i) => (
          <div key={d.day} className="use-col" role="img" aria-label={t("{when}: {what}", { when: when(d.day, by), what: listOf(series.map((x) => `${num(x.n(d))} ${x.label}`)) })} onMouseEnter={() => setHd(i)}>
            {series.map((x) => x.n(d) > 0 && <span key={x.label} className={x.kind} style={{ height: `${(x.n(d) / max) * 100}%` }} />)}
          </div>
        ))}
        {hover && (
          <div className="chart-tip" style={tipAt(hd, n) as CSSProperties}>
            <strong>{when(hover.day, by)}</strong>
            {series.map((x) => <TipRow key={x.label} kind={x.kind} value={num(x.n(hover))} label={x.label} />)}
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
      right={items.length > 10 && <button className="btn btn-sm btn-ghost" onClick={() => setAll(!all)}>{all ? t("Top 10") : tn(items.length, "rows|All {n}", "rows|All {n}")}</button>}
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
        {!items.length && <p className="hint">{t("Nothing yet.")}</p>}
      </div>
    </Card>
  );
}
