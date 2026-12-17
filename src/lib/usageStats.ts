import { num, t } from "../i18n";

/** What the server counts from the installs' anonymous events (the back-end's GET /v1/usage/stats). */
export interface Top {
  name: string;
  events: number;
  users: number;
}
export interface Count {
  name: string;
  n: number;
}
/** A day, or with `by=week` the week starting that Monday. */
export interface Day {
  day: string;
  users: number;
  newUsers: number;
  opens: number;
  errors: number;
}
/** Installs seen in a period, new ones, ones seen on 2 days or more, app starts and errors. */
export interface Period {
  window: number;
  newUsers: number;
  returning: number;
  opens: number;
  errors: number;
}
/** One error event: the install, where and when. `version` is null for events sent before the app sent it. */
export interface Occurrence {
  id: string;
  os: string;
  at: string;
  view: string | null;
  version: string | null;
}
/** One error message (scrubbed of the user's data by the app, src/lib/usage.ts) and every time it was met in the range. */
export interface ErrorGroup {
  error: string | null;
  events: number;
  users: number;
  first: string;
  last: string;
  /** When anyone first met it, before the range too; "" when unknown. */
  firstEver: string;
  os: Count[];
  /** "" for events with no screen. */
  views: Count[];
  /** "" for events with no version. */
  versions: Count[];
  /** Its count in each of `Stats.days`. */
  days: number[];
  latest: Occurrence[];
}
export interface Stats {
  days: Day[];
  totals: Period & { allTime: number; today: number; week: number };
  /** The same figures for the period just before; absent from an older server. */
  prev?: Period;
  os: { os: string; users: number }[];
  views: Top[];
  actions: Top[];
  recent: { id: string; os: string; at: string; action: string; view: string | null; version?: string | null }[];
  errorGroups: ErrorGroup[];
  errorTotals: { kinds: number; users: number; new: number };
  errorViews: Count[];
}
/** What a server older than error groups (gitnetix-back-end 0.4.0) answers: the latest 50 errors, ungrouped. */
export type ServerStats = Omit<Stats, "days" | "totals" | "errorGroups" | "errorTotals" | "errorViews"> & {
  days: (Omit<Day, "errors"> & { errors?: number })[];
  totals: Stats["totals"] | Omit<Stats["totals"], "opens" | "errors">;
  errors: (Omit<Occurrence, "version"> & { error: string | null })[];
  errorGroups?: ErrorGroup[];
  errorTotals?: Stats["errorTotals"];
  errorViews?: Count[];
};

const tally = (names: string[]): Count[] => {
  const m = new Map<string, number>();
  for (const n of names) m.set(n, (m.get(n) ?? 0) + 1);
  return [...m].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
};

/** The server's answer with its errors grouped. An older server sends the latest 50 only: grouped here until it is updated. */
export function withGroups(s: ServerStats): Stats {
  if (s.errorGroups && s.errorTotals && s.errorViews && "errors" in s.totals) return s as Stats;
  const by = new Map<string | null, ServerStats["errors"]>();
  for (const e of s.errors) by.set(e.error, [...(by.get(e.error) ?? []), e]);
  // The app asks for days in its own time zone: en-CA gives the same YYYY-MM-DD.
  const local = (at: string) => new Date(at).toLocaleDateString("en-CA");
  const groups: ErrorGroup[] = [...by].map(([error, es]) => ({
    error,
    events: es.length,
    users: new Set(es.map((e) => e.id)).size,
    first: es[es.length - 1].at,
    last: es[0].at,
    firstEver: "",
    os: tally(es.map((e) => e.os)),
    views: tally(es.map((e) => e.view ?? "")),
    versions: [],
    days: s.days.map((d) => es.filter((e) => local(e.at) === d.day).length),
    latest: es.slice(0, 5).map((e) => ({ id: e.id, os: e.os, at: e.at, view: e.view, version: null })),
  }));
  return {
    ...s,
    days: s.days.map((d, i) => ({ ...d, errors: groups.reduce((n, g) => n + g.days[i], 0) })),
    totals: { opens: s.days.reduce((n, d) => n + d.opens, 0), errors: s.errors.length, ...s.totals },
    errorGroups: sortGroups(groups, "events"),
    errorTotals: { kinds: groups.length, users: new Set(s.errors.map((e) => e.id)).size, new: 0 },
    errorViews: tally(s.errors.flatMap((e) => (e.view ? [e.view] : []))),
  };
}

export type ErrorSort = "events" | "users" | "last";

/** Most frequent, most installs, or latest first; ties go to the most frequent, then the latest. */
export const sortGroups = (gs: ErrorGroup[], by: ErrorSort) =>
  [...gs].sort((a, b) => (by === "last" ? b.last.localeCompare(a.last) : b[by] - a[by] || b.events - a.events || b.last.localeCompare(a.last)));

/** The groups whose message or one of whose screens holds `q`, any case. */
export function findGroups(gs: ErrorGroup[], q: string) {
  const s = q.trim().toLowerCase();
  return s ? gs.filter((g) => (g.error ?? "").toLowerCase().includes(s) || g.views.some((v) => v.name.toLowerCase().includes(s))) : gs;
}

/** A figure against the period before: "+25% vs previous 30 d", and whether that is good news. A no-break space keeps "30 d" on one line. */
export function change(now: number, before: number, days: number, upGood = true): { sub: string; good?: boolean } {
  const year = days === 365;
  const d = now - before;
  if (!d) return { sub: year ? t("Same as the previous year") : t("Same as the previous {n}\u00a0d", { n: days }) };
  const good = d > 0 === upGood;
  if (!before) return { sub: year ? t("+{count} vs none the previous year", { count: num(now) }) : t("+{count} vs none the previous {n}\u00a0d", { count: num(now), n: days }), good };
  const pct = num(d / before, { style: "percent", signDisplay: "exceptZero" });
  return { sub: year ? t("{pct} vs previous year", { pct }) : t("{pct} vs previous {n}\u00a0d", { pct, n: days }), good };
}
